const fs = require('fs/promises')
const Path = require('path')
const { createHash } = require('crypto')
const semver = require('semver')
const Database = require('../Database')
const Manager = require('../managers/PluginManager')
const { PluginError } = require('./PluginError')
const { RegistryNetwork, safeURL } = require('./RegistryNetwork')
const Schema = require('./RegistrySchema')
const { LIMITS } = require('./PluginArchive')
const ABS_VERSION = semver.coerce(require('../../package.json').version).version
const fail = (code, message) => new PluginError(code, message)
const equalPermissions = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
function compatibility(release, platform = `${process.platform}-${process.arch}`) {
  if (release.apiVersion !== '1') return 'Unsupported SDK API version'
  if (!semver.satisfies(ABS_VERSION, release.absVersion)) return 'Incompatible Audiobookshelf version'
  if (platform !== 'linux-x64') return 'Community sandbox unsupported on this platform until validated (Linux x64 only)'
  if (!release.platforms.includes(platform)) return 'Plugin does not support this platform'
  return null
}
class PluginRegistry {
  constructor(options = {}) {
    this.network = options.network || new RegistryNetwork()
    this.database = options.database || Database
    this.managerOverride = options.manager
    this.availability = options.availability || (() => require('./runtime/SandboxRuntime').availability())
    this.ledgerQueue = Promise.resolve()
    this.requests = 0
  }
  get manager() { return this.managerOverride || Manager }
  source() {
    if (process.env.ALLOW_PLUGINS !== '1') throw fail('FEATURE_DISABLED', 'Plugins are globally disabled')
    if (process.env.ABS_PLUGIN_REGISTRY !== '1') throw fail('REGISTRY_DISABLED', 'Community registry is an opt-in preview; administrator configuration is required')
    const url = safeURL(process.env.ABS_PLUGIN_REGISTRY_URL, 'registry')
    const parts = url.pathname.split('/')
    return { url: url.href, identity: `github:${parts[1].toLowerCase()}/${parts[2].toLowerCase()}`, reference: parts[3] }
  }
  assertAdmin(actor) { this.manager.packageManager.assertAdmin(actor); this.source() }
  get ledgerPath() { return Path.resolve(global.MetadataPath, '.plugin-registry', 'revocations.json') }
  async ledger(operation) {
    const result = this.ledgerQueue.then(async () => {
      let saved = {}
      try {
        const stat = await fs.stat(this.ledgerPath)
        if (stat.size > 3 * 1024 * 1024) throw new Error('Ledger too large')
        saved = JSON.parse(await fs.readFile(this.ledgerPath, 'utf8'))
        if (!saved || Array.isArray(saved) || typeof saved !== 'object' || Object.entries(saved).some(([hash, reason]) => !Schema.SHA.test(hash) || typeof reason !== 'string' || reason.length > 1000)) throw new Error('Invalid ledger')
      } catch (error) { if (error.code !== 'ENOENT') throw fail('REGISTRY_RECOVERY_REQUIRED', 'Invalid local revocation ledger; community operations refused') }
      return operation(saved)
    })
    this.ledgerQueue = result.catch(() => {})
    return result
  }
  async remember(feed) {
    return this.ledger(async saved => {
      const revoked = [...feed.revocations, ...feed.plugins.flatMap(plugin => plugin.versions.filter(release => release.status === 'revoked').map(release => ({ sha256: release.sha256, reason: 'Version revoked by registry moderators' })))]
      let changed = false
      for (const entry of revoked) if (!Object.hasOwn(saved, entry.sha256)) { saved[entry.sha256] = entry.reason; changed = true }
      if (Object.keys(saved).length > 2048) throw fail('REGISTRY_RECOVERY_REQUIRED', 'Local revocation ledger limit reached; review before continuing')
      if (changed) {
        await fs.mkdir(Path.dirname(this.ledgerPath), { recursive: true, mode: 0o700 })
        const temporary = `${this.ledgerPath}.tmp`
        const serialized = JSON.stringify(saved)
        if (Buffer.byteLength(serialized) > 3 * 1024 * 1024) throw fail('REGISTRY_RECOVERY_REQUIRED', 'Revocation ledger byte limit reached; review before continuing')
        const file = await fs.open(temporary, 'w', 0o600)
        try { await file.writeFile(serialized); await file.sync() } finally { await file.close() }
        await fs.rename(temporary, this.ledgerPath)
      }
      return saved
    })
  }
  async fetch() {
    const source = this.source()
    if (this.requests >= 2) throw fail('PACKAGE_BUSY', 'Too many registry requests; try again')
    this.requests++
    try {
      const bytes = await this.network.download(source.url, 'registry', 512 * 1024)
      let feed
      try { feed = Schema.validate(JSON.parse(bytes.toString('utf8'))) }
      catch (error) { if (error instanceof PluginError) throw error; throw fail('INVALID_REGISTRY', 'Malformed registry JSON') }
      return { feed, source, revoked: await this.remember(feed) }
    } finally { this.requests-- }
  }
  origin(source, plugin, release) {
    return { source: source.identity, publisher: plugin.publisher.github, repository: plugin.repository, pluginId: plugin.id, version: release.version, sha256: release.sha256 }
  }
  matches(a, b) { return a?.source === b?.source && a?.publisher === b?.publisher && a?.repository === b?.repository && a?.pluginId === b?.pluginId }
  async enforceRevocations(revoked) {
    const records = await this.database.pluginModel.findAll()
    for (const record of records) {
      const origin = record.extraData?.package?.registry
      if (!origin || !Object.hasOwn(revoked, origin.sha256)) continue
      const plugin = this.manager.getPluginDataById(record.id)
      if (plugin && (plugin.desiredEnabled || plugin.status === 'enabled')) await this.manager.setEnabled(plugin, false)
      if (record.reload) await record.reload()
      await record.update({ extraData: { ...record.extraData, enabled: false, package: { ...record.extraData.package, registry: { ...origin, revoked: true } } } })
      if (plugin) { plugin.error = 'Community package has been revoked; remove it or review a non-revoked update'; plugin.lastError = { error: plugin.error, code: 'PACKAGE_REVOKED' } }
    }
  }
  async browse(actor, query = {}) {
    this.assertAdmin(actor)
    if (Object.keys(query).some(key => !['q', 'filter'].includes(key)) || (query.q !== undefined && (typeof query.q !== 'string' || query.q.length > 100)) || (query.filter !== undefined && !['all', 'compatible', 'updates', 'installed'].includes(query.filter))) throw fail('INVALID_ARGUMENT', 'Invalid registry search/filter')
    const { feed, source, revoked } = await this.fetch()
    await this.enforceRevocations(revoked)
    const records = await this.database.pluginModel.findAll()
    let sandbox
    try { sandbox = await this.availability() } catch (error) { sandbox = { available: false, error: error.message } }
    const q = (query.q || '').toLowerCase()
    const plugins = feed.plugins.map(plugin => {
      const known = records.find(record => record.id === plugin.id)
      const record = known?.extraData?.package?.removed === true ? null : known
      const bound = !known || this.matches(known.extraData?.package?.registry, this.origin(source, plugin, plugin.versions[0]))
      const versions = [...plugin.versions].sort((a, b) => semver.rcompare(a.version, b.version)).map(release => {
        const reason = Object.hasOwn(revoked, release.sha256) ? 'Package revoked' : plugin.status === 'delisted' ? 'Plugin delisted' : compatibility(release)
        return { ...release, compatible: !reason, reason }
      })
      const latest = versions.find(version => version.compatible)
      const updateAvailable = !!(record && bound && latest && semver.gt(latest.version, record.version))
      return { ...plugin, versions, installedVersion: record?.version || null, identityConflict: !bound, updateAvailable, availableVersion: latest?.version || null }
    }).filter(plugin => `${plugin.name} ${plugin.description} ${plugin.publisher.github} ${plugin.publisher.displayName}`.toLowerCase().includes(q))
      .filter(plugin => !query.filter || query.filter === 'all' || (query.filter === 'compatible' ? plugin.availableVersion : query.filter === 'updates' ? plugin.updateAvailable : plugin.installedVersion))
    return { schemaVersion: 1, revision: feed.revision, source: source.identity, plugins, sandbox, platform: `${process.platform}-${process.arch}`, signing: 'Checksums bind bytes to registry metadata; publisher signatures/attestations are not verified in this preview.' }
  }
  release(snapshot, id, version, installation = true) {
    const plugin = snapshot.feed.plugins.find(plugin => plugin.id === id)
    const release = plugin?.versions.find(release => release.version === version)
    if (!plugin || !release) throw fail('NOT_FOUND', 'Registry version is not available')
    if (Object.hasOwn(snapshot.revoked, release.sha256)) throw fail('PACKAGE_REVOKED', 'Package revoked by registry moderators')
    if (installation && plugin.status !== 'listed') throw fail('PACKAGE_DELISTED', 'Plugin is delisted; new installations/updates refused')
    const reason = compatibility(release)
    if (reason) throw fail('REGISTRY_INCOMPATIBLE', reason)
    return { plugin, release }
  }
  async inspect(actor, id, version) {
    this.assertAdmin(actor)
    if (typeof id !== 'string' || !Schema.UUID.test(id) || typeof version !== 'string' || !semver.valid(version)) throw fail('INVALID_ARGUMENT', 'Select a valid plugin ID and version')
    const snapshot = await this.fetch(), { plugin, release } = this.release(snapshot, id, version)
    await this.availability()
    const origin = this.origin(snapshot.source, plugin, release)
    const record = await this.database.pluginModel.findByPk(id)
    if (record && !this.matches(record.extraData?.package?.registry, origin)) throw fail('REGISTRY_IDENTITY_CONFLICT', 'A registry entry cannot take over an unrelated local plugin')
    const releaseUpload = this.manager.packageManager.reserveUpload(actor)
    let review
    try {
      const bytes = await this.network.download(release.url, 'package', LIMITS.archive)
      if (createHash('sha256').update(bytes).digest('hex') !== release.sha256) throw fail('PACKAGE_CHECKSUM_MISMATCH', 'Downloaded ZIP does not match registry SHA-256')
      review = await this.manager.packageManager.inspect(bytes, actor, record && record.extraData?.package?.removed !== true ? id : null)
      const manifest = review.manifest
      if (manifest.id !== id || manifest.name !== plugin.name || manifest.version !== version || manifest.apiVersion !== release.apiVersion || manifest.runtime !== 'sandbox' || !equalPermissions(manifest.permissions, release.permissions)) throw fail('REGISTRY_MANIFEST_MISMATCH', 'Downloaded manifest does not match the reviewed registry identity, version, runtime or permissions')
      const stage = this.manager.packageManager.stageFor(review.token, actor)
      stage.registry = origin
      const report = { ...origin, publisherName: plugin.publisher.displayName, revision: snapshot.feed.revision }
      return { ...review, registry: report }
    } catch (error) {
      if (review) await this.manager.packageManager.cancel(review.token, actor).catch(() => {})
      throw error
    } finally { releaseUpload() }
  }
  async assertNotRevoked(origin) {
    if (origin.revoked) throw fail('PACKAGE_REVOKED', 'Installed community package was revoked')
    const known = await this.ledger(saved => saved)
    if (Object.hasOwn(known, origin.sha256)) throw fail('PACKAGE_REVOKED', 'Package is in the local revocation ledger')
  }
  async verify(origin, manifest, record, installation = true) {
    await this.assertNotRevoked(origin)
    const snapshot = await this.fetch(), { plugin, release } = this.release(snapshot, origin.pluginId, origin.version, installation)
    if (!this.matches(origin, this.origin(snapshot.source, plugin, release)) || release.sha256 !== origin.sha256 || manifest.id !== plugin.id || manifest.name !== plugin.name || manifest.version !== release.version || manifest.apiVersion !== release.apiVersion || manifest.runtime !== 'sandbox' || !equalPermissions(manifest.permissions, release.permissions)) throw fail('REGISTRY_IDENTITY_CONFLICT', 'Registry identity or package approval changed; inspect the package again')
    const existing = record?.extraData?.package?.registry
    if (installation && record && !this.matches(existing, origin)) throw fail('REGISTRY_IDENTITY_CONFLICT', 'Installed publisher identity changed during inspection')
    await this.availability()
  }
}
const registry = new PluginRegistry()
module.exports = registry
module.exports.PluginRegistry = PluginRegistry
module.exports.compatibility = compatibility
