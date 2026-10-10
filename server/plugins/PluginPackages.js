const fs = require('fs/promises')
const Path = require('path')
const { randomBytes } = require('crypto')
const semver = require('semver')
const Logger = require('../Logger')
const Archive = require('./PluginArchive')
const Runtimes = require('./runtime')
const { PluginError } = require('./PluginError')
const fail = (code, message, details) => new PluginError(code, message, details)
const permissions = manifest => manifest.apiVersion ? manifest.permissions || [] : ['legacy.internal']
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
const safeName = name => typeof name === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)
const fields = manifest => (manifest.config?.formFields || []).map(field => [field.name, field.type]).sort((a, b) => a[0].localeCompare(b[0]))
const compatible = (a, b) => JSON.stringify(fields(a)) === JSON.stringify(fields(b))
async function exists(path) { try { await fs.lstat(path); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error } }
function flushModules(root) {
  const prefix = `${Path.resolve(root)}${Path.sep}`
  for (const path of Object.keys(require.cache)) if (path.startsWith(prefix)) delete require.cache[path]
}
class PluginPackages {
  constructor(manager, database) {
    this.manager = manager
    this.database = database
    this.queue = Promise.resolve()
    this.stages = new Map()
    this.activeUploads = 0
  }
  get root() { return Path.resolve(global.MetadataPath, '.plugin-packages') }
  get pluginsRoot() { return Path.resolve(this.manager.pluginMetadataPath) }
  assertAdmin(actor) {
    if (process.env.ALLOW_PLUGINS !== '1') throw fail('FEATURE_DISABLED', 'Plugins are globally disabled')
    if (!actor?.isAdminOrUp || actor.isActive === false || typeof actor.id !== 'string' || !actor.id) throw fail('PERMISSION_DENIED', 'Active administrator access is required')
  }
  canManage(plugin) {
    return !!plugin && typeof plugin.entryPath === 'string' && safeName(plugin.manifest.name) && Path.dirname(plugin.entryPath) === Path.join(this.pluginsRoot, plugin.manifest.name)
  }
  async ensure() {
    if (this.initialRoot !== this.root) {
      this.initialRoot = this.root
      this.closed = false
      this.stages.clear()
      this.initializing = this.initialize()
    }
    await this.initializing
    if (this.closed) throw fail('PACKAGE_BUSY', 'Plugin package management is stopping')
  }
  async start() {
    this.initialRoot = null
    this.closed = false
    await this.ensure()
  }
  async initialize() {
    await fs.mkdir(this.pluginsRoot, { recursive: true })
    await fs.mkdir(Path.join(this.root, 'transactions'), { recursive: true, mode: 0o700 })
    await fs.mkdir(Path.join(this.root, 'staging'), { recursive: true, mode: 0o700 })
    const journals = []
    for (const token of await fs.readdir(Path.join(this.root, 'transactions'))) {
      if (!/^[a-f0-9]{48}$/.test(token)) throw fail('PACKAGE_RECOVERY_REQUIRED', 'Unexpected package transaction; refusing plugin startup')
      const directory = Path.join(this.root, 'transactions', token)
      if (!(await exists(Path.join(directory, 'journal.json'))) && !(await exists(Path.join(directory, 'previous')))) { await fs.rm(directory, { recursive: true, force: true }); continue }
      const journal = JSON.parse(await fs.readFile(Path.join(directory, 'journal.json'), 'utf8'))
      if (!safeName(journal.name) || typeof journal.id !== 'string' || !['install', 'update', 'uninstall'].includes(journal.operation)) throw fail('PACKAGE_RECOVERY_REQUIRED', 'Invalid package recovery journal')
      journals.push({ token, directory, journal })
    }
    // Recover interrupted operations before deciding which committed backup is still referenced.
    for (const { directory, journal } of journals.filter(entry => entry.journal.phase !== 'committed')) {
      await this.restore(directory, journal)
      await fs.rm(directory, { recursive: true, force: true })
    }
    for (const { token, directory, journal } of journals.filter(entry => entry.journal.phase === 'committed')) {
      const record = await this.database.pluginModel.findByPk(journal.id)
      if (record?.extraData?.package?.rollbackToken === token && await exists(Path.join(directory, 'previous'))) continue
      await fs.rm(directory, { recursive: true, force: true })
    }
    // Staged uploads are deliberately invalidated across server restart.
    for (const token of await fs.readdir(Path.join(this.root, 'staging'))) await fs.rm(Path.join(this.root, 'staging', token), { recursive: true, force: true })
    clearInterval(this.expiryTimer)
    this.expiryTimer = setInterval(() => this.serialize(() => this.prune()).catch(() => {}), 60000)
    this.expiryTimer.unref()
  }
  reserveUpload(actor) {
    this.assertAdmin(actor)
    if (this.closed || this.activeUploads >= 2) throw fail('PACKAGE_BUSY', 'Too many concurrent plugin uploads; try again')
    this.activeUploads++
    let released = false
    return () => { if (!released) { released = true; this.activeUploads-- } }
  }
  serialize(operation) {
    const result = this.queue.then(operation)
    this.queue = result.catch(() => {})
    return result
  }
  async prune() {
    for (const [token, stage] of this.stages) if (stage.expiresAt < Date.now()) {
      this.stages.delete(token)
      await fs.rm(stage.directory, { recursive: true, force: true })
    }
  }
  async inspect(buffer, actor, updateId = null) {
    this.assertAdmin(actor)
    await this.ensure()
    return this.serialize(async () => {
      await this.prune()
      if (this.closed || this.stages.size >= 8) throw fail('PACKAGE_BUSY', 'Too many staged packages; cancel an inspection or try later')
      const token = randomBytes(24).toString('hex'), directory = Path.join(this.root, 'staging', token), payload = Path.join(directory, 'payload')
      try {
        await Archive.extract(buffer, payload)
        let bundle = payload
        if (!(await exists(Path.join(bundle, 'manifest.json')))) {
          const names = await fs.readdir(bundle)
          if (names.length !== 1 || !(await fs.lstat(Path.join(bundle, names[0]))).isDirectory()) throw fail('INVALID_PACKAGE', 'ZIP must contain one plugin, with manifest.json and index.js at its root')
          bundle = Path.join(bundle, names[0])
        }
        const manifestPath = Path.join(bundle, 'manifest.json')
        if ((await fs.stat(manifestPath)).size > 65536) throw fail('INVALID_PACKAGE', 'Manifest exceeds 64 KiB')
        let manifest
        try { manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) } catch (error) { throw fail('INVALID_PACKAGE', 'Malformed plugin manifest') }
        const errors = this.manager.validateManifest(manifest, bundle)
        if (errors.length) throw fail('INVALID_PACKAGE', errors.join('; '))
        if (!safeName(manifest.name)) throw fail('INVALID_PACKAGE', 'Package name must use lowercase letters, digits, hyphens or underscores (maximum 64 characters)')
        if (new Set(manifest.permissions || []).size !== (manifest.permissions || []).length) throw fail('INVALID_PACKAGE', 'Duplicate manifest permissions')
        const entry = await fs.lstat(Path.join(bundle, 'index.js')).catch(() => null)
        if (!entry?.isFile() || !entry.size) throw fail('INVALID_PACKAGE', 'Plugin requires a nonempty regular index.js entrypoint')
        const record = await this.database.pluginModel.findByPk(manifest.id)
        const current = this.manager.getPluginDataById(manifest.id)
        if (updateId) {
          if (manifest.id !== updateId || !record || !current || !this.canManage(current)) throw fail('PACKAGE_CONFLICT', 'Update must match an installed local plugin ID')
          if (manifest.name !== current.manifest.name || manifest.apiVersion !== current.manifest.apiVersion) throw fail('PACKAGE_CONFLICT', 'Updates must preserve plugin name and SDK API version')
          if (!semver.gt(manifest.version, record.version)) throw fail('PACKAGE_CONFLICT', 'Update version must be newer than the installed version')
        } else if (current || (record && record.extraData?.package?.removed !== true)) throw fail('PACKAGE_CONFLICT', 'Plugin ID is already installed; use Update')
        const target = Path.join(this.pluginsRoot, manifest.name)
        if (!updateId && await exists(target)) throw fail('PACKAGE_CONFLICT', 'Plugin directory already exists')
        const duplicateName = this.manager.plugins.find(plugin => plugin.manifest.name === manifest.name && plugin.id !== manifest.id)
        if (duplicateName) throw fail('PACKAGE_CONFLICT', 'Plugin name is already installed')
        const requestedPermissions = permissions(manifest), priorManifest = current?.manifest || record?.extraData?.package?.lastManifest
        const approved = record?.extraData?.package?.permissions || (current ? permissions(current.manifest) : [])
        const stage = { token, directory, bundle, actorId: actor.id, manifest, digest: await Archive.digest(bundle), updateId, expiresAt: Date.now() + 15 * 60000, baseVersion: record?.version || null, baseDigest: current ? await Archive.digest(Path.dirname(current.entryPath)) : null }
        this.stages.set(token, stage)
        return { token, manifest, digest: stage.digest, runtime: Runtimes.selection({ manifest }), requestedPermissions, addedPermissions: requestedPermissions.filter(permission => !approved.includes(permission)), previouslyApprovedPermissions: approved, configCompatible: !priorManifest || compatible(priorManifest, manifest), operation: updateId ? 'update' : 'install', currentVersion: record?.version || null, expiresAt: new Date(stage.expiresAt).toISOString() }
      } catch (error) {
        await fs.rm(directory, { recursive: true, force: true })
        throw error instanceof PluginError ? error : fail('INVALID_PACKAGE', 'Malformed or unreadable plugin package')
      }
    })
  }
  stageFor(token, actor) {
    const stage = this.stages.get(token)
    if (!stage || stage.actorId !== actor.id || stage.expiresAt < Date.now()) throw fail('NOT_FOUND', 'Package inspection expired or belongs to another administrator')
    return stage
  }
  async cancel(token, actor) {
    this.assertAdmin(actor); await this.ensure()
    return this.serialize(async () => {
      const stage = this.stageFor(token, actor)
      this.stages.delete(token)
      await fs.rm(stage.directory, { recursive: true, force: true })
    })
  }
  async writeJournal(directory, journal) {
    const temporary = Path.join(directory, 'journal.tmp')
    const file = await fs.open(temporary, 'w', 0o600)
    try { await file.writeFile(JSON.stringify(journal)); await file.sync() } finally { await file.close() }
    await fs.rename(temporary, Path.join(directory, 'journal.json'))
  }
  async begin(operation, name, record, hadFiles) {
    const directory = Path.join(this.root, 'transactions', randomBytes(24).toString('hex'))
    await fs.mkdir(directory, { mode: 0o700 })
    const journal = { operation, name, id: record?.id, before: record ? record.toJSON() : null, hadFiles, phase: 'prepared' }
    return { directory, journal }
  }
  async restore(directory, journal) {
    const target = Path.join(this.pluginsRoot, journal.name), previous = Path.join(directory, 'previous')
    if (await exists(previous)) {
      await fs.rm(target, { recursive: true, force: true })
      await fs.rename(previous, target)
    } else if (!journal.hadFiles && await exists(target)) {
      const manifest = JSON.parse(await fs.readFile(Path.join(target, 'manifest.json'), 'utf8'))
      if (manifest.id !== journal.id) throw fail('PACKAGE_RECOVERY_REQUIRED', 'Package target changed during recovery; refusing removal')
      await fs.rm(target, { recursive: true, force: true })
    }
    const record = await this.database.pluginModel.findByPk(journal.id)
    if (journal.before) {
      const { createdAt, updatedAt, ...before } = journal.before
      // Interrupted transactions never automatically activate executable code.
      before.extraData = { ...before.extraData, enabled: false }
      if (record) await record.update(before)
      else await this.database.pluginModel.create(before)
    } else if (record) await record.destroy()
    flushModules(target)
  }
  async commit(token, actor, options) {
    this.assertAdmin(actor); await this.ensure()
    return this.serialize(async () => {
      if (this.closed) throw fail('PACKAGE_BUSY', 'Package management is stopping')
      const stage = this.stageFor(token, actor), manifest = stage.manifest
      if (options?.trusted !== true || !Array.isArray(options.approvedPermissions) || !same(options.approvedPermissions, permissions(manifest))) throw fail('TRUST_REQUIRED', 'Explicit trust approval and approval of every requested permission are required')
      if (await Archive.digest(stage.bundle) !== stage.digest) throw fail('PACKAGE_CONFLICT', 'Staged package changed; inspect the ZIP again')
      let record = await this.database.pluginModel.findByPk(manifest.id)
      const old = this.manager.getPluginDataById(manifest.id)
      const target = Path.join(this.pluginsRoot, manifest.name)
      if (stage.updateId) {
        if (!old || !this.canManage(old) || record?.version !== stage.baseVersion || await Archive.digest(target) !== stage.baseDigest) throw fail('PACKAGE_CONFLICT', 'Installed plugin changed since inspection')
        if (!compatible(old.manifest, manifest) && options.resetConfig !== true) throw fail('CONFIG_INCOMPATIBLE', 'Configuration fields changed; explicitly choose Reset configuration to update')
      } else if (old || (record && record.extraData?.package?.removed !== true) || await exists(target)) throw fail('PACKAGE_CONFLICT', 'Plugin ID or directory is already installed')
      if (Runtimes.selection({ manifest }) === 'sandbox') await require('./runtime/SandboxRuntime').availability()
      if (stage.registry) await require('./PluginRegistry').verify(stage.registry, manifest, record)
      const wasEnabled = old?.status === 'enabled' || old?.desiredEnabled === true
      let transaction, incoming
      if (old) old.packageBusy = true
      try {
        if (old) {
          const stopped = await this.manager.setEnabled(old, false, true, true)
          if (stopped !== true) throw fail('CLEANUP_FAILED', stopped.error)
        }
        if (record) await record.reload()
        if (old && await Archive.digest(target) !== stage.baseDigest) throw fail('PACKAGE_CONFLICT', 'Installed files changed during shutdown; inspect the ZIP again')
        transaction = await this.begin(stage.updateId ? 'update' : 'install', manifest.name, record, !!old)
        transaction.journal.id = manifest.id
        transaction.journal.previousDigest = stage.baseDigest
        await this.writeJournal(transaction.directory, transaction.journal)
        if (old) await fs.rename(target, Path.join(transaction.directory, 'previous'))
        await fs.rename(stage.bundle, target)
        transaction.journal.phase = 'files'; await this.writeJournal(transaction.directory, transaction.journal)
        flushModules(target)
        const profile = { rollbackToken: old ? Path.basename(transaction.directory) : null, managed: true, approved: true, permissions: permissions(manifest), digest: stage.digest, runtime: Runtimes.selection({ manifest }), installedAt: new Date().toISOString(), approvedBy: actor.id, lastManifest: manifest, removed: false, ...(stage.registry ? { registry: stage.registry } : {}) }
        const values = { name: manifest.name, version: manifest.version, isMissing: false, config: options.resetConfig ? {} : record?.config || {}, extraData: { ...record?.extraData, enabled: false, package: profile } }
        if (record) await record.update(values)
        else record = await this.database.pluginModel.create({ id: manifest.id, ...values })
        incoming = await this.manager.loadPlugin(manifest.name, target)
        if (!incoming) throw fail('INVALID_PACKAGE', 'Installed package failed validation')
        incoming.instance = record; incoming.packageBusy = true
        this.manager.plugins = this.manager.plugins.filter(plugin => plugin.id !== manifest.id)
        this.manager.plugins.push(incoming)
        if (stage.updateId && wasEnabled) {
          const enabled = await this.manager.setEnabled(incoming, true, true, true)
          if (enabled !== true) throw fail('UPDATE_FAILED', enabled.error)
          if (incoming.onConfigSave && options.resetConfig !== true) {
            const saved = await this.manager.onConfigSave(incoming, record.config || {}, actor, true)
            if (saved !== true) throw fail('UPDATE_FAILED', saved.error)
          }
        }
        transaction.journal.phase = 'committed'; await this.writeJournal(transaction.directory, transaction.journal)
        this.stages.delete(token)
        await fs.rm(stage.directory, { recursive: true, force: true })
        if (!old) await fs.rm(transaction.directory, { recursive: true, force: true })
        await this.discardBackup(transaction.journal.before?.extraData?.package?.rollbackToken, manifest.id)
        Logger.info(`[PluginPackages] ${stage.updateId ? 'Updated' : 'Installed'} ${manifest.name}`, { id: manifest.id, version: manifest.version, administratorId: actor.id })
        return { success: true, id: manifest.id, version: manifest.version, status: incoming.status, message: stage.rollback ? 'Plugin rolled back.' : stage.updateId ? 'Plugin updated.' : 'Plugin installed and disabled. Enable it when ready.' }
      } catch (error) {
        if (!transaction) throw error
        if (transaction.journal.phase === 'committed') throw fail('PACKAGE_CLEANUP_FAILED', 'Package committed but temporary file cleanup failed; restart ABS to retry cleanup')
        if (incoming) await this.manager.setEnabled(incoming, false, true, true)
        try { await this.restore(transaction.directory, transaction.journal) } catch (rollbackError) {
          if (incoming) { incoming.cleanupFailed = true; incoming.status = 'error'; incoming.error = 'Rollback needs recovery; restart ABS after repairing storage' }
          throw fail('ROLLBACK_FAILED', 'Package rollback could not finish; recovery journal was retained. Repair storage and restart ABS')
        }
        this.manager.plugins = this.manager.plugins.filter(plugin => plugin.id !== manifest.id)
        let restored
        if (old) {
          restored = await this.manager.loadPlugin(old.manifest.name, target)
          if (restored) {
            restored.instance = await this.database.pluginModel.findByPk(manifest.id)
            restored.packageBusy = true
            this.manager.plugins.push(restored)
            if (incoming?.cleanupFailed && incoming.execution?.kind === 'in-process') {
              restored.cleanupFailed = true; restored.status = 'error'; restored.error = 'Update cleanup failed; restart ABS before enabling the restored plugin'
            } else if (wasEnabled) await this.manager.setEnabled(restored, true, true, true)
          }
        }
        this.stages.delete(token)
        await fs.rm(stage.directory, { recursive: true, force: true })
        await fs.rm(transaction.directory, { recursive: true, force: true })
        if (restored) restored.packageBusy = false
        throw fail('UPDATE_ROLLED_BACK', `Package change failed and was rolled back: ${error.message}`, { restoredVersion: transaction.journal.before?.version || null, status: restored?.status || 'disabled' })
      } finally {
        if (old) old.packageBusy = false
        if (incoming) incoming.packageBusy = false
      }
    })
  }
  async discardBackup(token, id) {
    if (!token) return
    if (!/^[a-f0-9]{48}$/.test(token)) throw fail('PACKAGE_RECOVERY_REQUIRED', 'Invalid rollback reference')
    const directory = Path.join(this.root, 'transactions', token)
    if (!(await exists(directory))) return
    const journal = JSON.parse(await fs.readFile(Path.join(directory, 'journal.json'), 'utf8'))
    if (journal.id !== id || journal.phase !== 'committed') throw fail('PACKAGE_RECOVERY_REQUIRED', 'Invalid rollback owner')
    await fs.rm(directory, { recursive: true, force: true })
  }
  async inspectRollback(id, actor) {
    this.assertAdmin(actor); await this.ensure()
    return this.serialize(async () => {
      await this.prune()
      if (this.closed || this.stages.size >= 8) throw fail('PACKAGE_BUSY', 'Package inspection limit reached')
      const record = await this.database.pluginModel.findByPk(id), current = this.manager.getPluginDataById(id)
      const previousToken = record?.extraData?.package?.rollbackToken
      if (!current || !this.canManage(current) || !previousToken || !/^[a-f0-9]{48}$/.test(previousToken)) throw fail('NOT_FOUND', 'No previous plugin version is available')
      const previousDirectory = Path.join(this.root, 'transactions', previousToken)
      const journal = JSON.parse(await fs.readFile(Path.join(previousDirectory, 'journal.json'), 'utf8'))
      if (journal.id !== id || journal.phase !== 'committed') throw fail('PACKAGE_CONFLICT', 'Rollback backup does not match this plugin')
      const previous = Path.join(previousDirectory, 'previous')
      const manifest = JSON.parse(await fs.readFile(Path.join(previous, 'manifest.json'), 'utf8'))
      if (manifest.id !== id || manifest.name !== current.manifest.name || manifest.apiVersion !== current.manifest.apiVersion || this.manager.validateManifest(manifest, previous).length) throw fail('PACKAGE_CONFLICT', 'Previous manifest is not compatible')
      const digest = await Archive.digest(previous)
      if (!journal.previousDigest || digest !== journal.previousDigest) throw fail('PACKAGE_CONFLICT', 'Rollback backup changed')
      const token = randomBytes(24).toString('hex'), directory = Path.join(this.root, 'staging', token), bundle = Path.join(directory, 'bundle')
      await fs.mkdir(directory, { mode: 0o700 })
      try {
        await fs.cp(previous, bundle, { recursive: true })
        const approved = record.extraData?.package?.permissions || [], requestedPermissions = permissions(manifest)
        const priorRegistry = journal.before?.extraData?.package?.registry
        if (priorRegistry) await require('./PluginRegistry').verify(priorRegistry, manifest, null, false)
        const stage = { ...(priorRegistry ? { registry: priorRegistry } : {}), token, directory, bundle, actorId: actor.id, manifest, digest, updateId: id, rollback: true, expiresAt: Date.now() + 15 * 60000, baseVersion: record.version, baseDigest: await Archive.digest(Path.dirname(current.entryPath)) }
        this.stages.set(token, stage)
        return { ...(priorRegistry ? { registry: priorRegistry } : {}), token, manifest, digest, runtime: Runtimes.selection({ manifest }), requestedPermissions, addedPermissions: requestedPermissions.filter(permission => !approved.includes(permission)), previouslyApprovedPermissions: approved, configCompatible: compatible(current.manifest, manifest), operation: 'rollback', currentVersion: record.version, expiresAt: new Date(stage.expiresAt).toISOString() }
      } catch (error) { await fs.rm(directory, { recursive: true, force: true }); throw error }
    })
  }
  async verify(plugin) {
    const approval = plugin.instance.extraData?.package
    if (!approval?.managed) return
    if (approval.registry) await require('./PluginRegistry').verify(approval.registry, plugin.manifest, plugin.instance, false)
    if (!approval.approved || !same(approval.permissions || [], permissions(plugin.manifest)) || approval.runtime !== Runtimes.selection(plugin) || !this.canManage(plugin) || await Archive.digest(Path.dirname(plugin.entryPath)) !== approval.digest) throw fail('TRUST_REQUIRED', 'Managed plugin changed or its runtime is no longer approved; install a reviewed package before enabling')
  }
  async uninstall(id, actor, retainConfig) {
    this.assertAdmin(actor); await this.ensure()
    if (typeof retainConfig !== 'boolean') throw fail('INVALID_ARGUMENT', 'retainConfig must be an explicit boolean')
    return this.serialize(async () => {
      const plugin = this.manager.getPluginDataById(id), record = await this.database.pluginModel.findByPk(id)
      if (!record) throw fail('NOT_FOUND', 'Plugin not found')
      if (plugin && !this.canManage(plugin)) throw fail('MANAGED_PATH_REQUIRED', 'Only plugins in the local managed directory can be removed')
      if (!plugin && record.extraData?.package?.removed !== true) throw fail('MANAGED_PATH_REQUIRED', 'Missing manually-installed plugin must be restored before managed removal')
      let transaction
      if (plugin) plugin.packageBusy = true
      try {
        if (plugin) {
          const stopped = await this.manager.setEnabled(plugin, false, true, true)
          if (stopped !== true) throw fail('CLEANUP_FAILED', stopped.error)
          await record.reload()
          const root = await fs.lstat(Path.dirname(plugin.entryPath))
          if (!root.isDirectory() || root.isSymbolicLink()) throw fail('MANAGED_PATH_REQUIRED', 'Plugin root must be a real managed directory')
        }
        transaction = await this.begin('uninstall', plugin?.manifest.name || record.name, record, !!plugin)
        await this.writeJournal(transaction.directory, transaction.journal)
        if (plugin) await fs.rename(Path.dirname(plugin.entryPath), Path.join(transaction.directory, 'previous'))
        if (retainConfig) await record.update({ isMissing: true, extraData: { ...record.extraData, enabled: false, package: { ...record.extraData?.package, managed: true, approved: false, removed: true, rollbackToken: null, lastManifest: plugin?.manifest || record.extraData?.package?.lastManifest } } })
        else await record.destroy()
        transaction.journal.phase = 'committed'; await this.writeJournal(transaction.directory, transaction.journal)
        this.manager.plugins = this.manager.plugins.filter(entry => entry.id !== id)
        flushModules(Path.join(this.pluginsRoot, transaction.journal.name))
        await fs.rm(transaction.directory, { recursive: true, force: true })
        await this.discardBackup(transaction.journal.before?.extraData?.package?.rollbackToken, id)
        Logger.info(`[PluginPackages] Uninstalled ${transaction.journal.name}`, { id, administratorId: actor.id, retainedConfig: retainConfig })
        return { success: true, retainedConfig: retainConfig }
      } catch (error) {
        if (transaction && transaction.journal.phase !== 'committed') { await this.restore(transaction.directory, transaction.journal); await fs.rm(transaction.directory, { recursive: true, force: true }) }
        throw error
      } finally { if (plugin) plugin.packageBusy = false }
    })
  }
  async stop() {
    this.closed = true
    clearInterval(this.expiryTimer)
    await this.queue
    for (const stage of this.stages.values()) await fs.rm(stage.directory, { recursive: true, force: true })
    this.stages.clear()
  }
}
module.exports = PluginPackages
