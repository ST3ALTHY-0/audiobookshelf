const Path = require('path')
const Logger = require('../Logger')
const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const TaskManager = require('../managers/TaskManager')
const ShareManager = require('../managers/ShareManager')
const RssFeedManager = require('../managers/RssFeedManager')
const PodcastManager = require('../managers/PodcastManager')
const fsExtra = require('../libs/fsExtra')
const { isUUID } = require('../utils')
const semver = require('semver')
const SDK = require('../plugins/PluginSDK')
const Runtimes = require('../plugins/runtime')
const { PluginError, reportError } = require('../plugins/PluginError')

/**
 * @typedef PluginContext
 * @property {import('../Logger')} Logger
 * @property {import('../Database')} Database
 * @property {import('../SocketAuthority')} SocketAuthority
 * @property {import('../managers/TaskManager')} TaskManager
 * @property {import('../models/Plugin')} pluginInstance
 * @property {import('../managers/ShareManager')} ShareManager
 * @property {import('../managers/RssFeedManager')} RssFeedManager
 * @property {import('../managers/PodcastManager')} PodcastManager
 * @property {Function} onDispose
 */

/**
 * @typedef PluginData
 * @property {string} id
 * @property {Object} manifest
 * @property {import('../models/Plugin')} instance
 * @property {Function} init
 * @property {Function} onAction
 * @property {Function} onConfigSave
 */

class PluginManager {
  constructor() {
    /** @type {PluginData[]} */
    this.plugins = []
  }

  get packageManager() {
    if (!this._packages) this._packages = new (require('../plugins/PluginPackages'))(this, Database)
    return this._packages
  }

  get pluginMetadataPath() {
    return Path.posix.join(global.MetadataPath, 'plugins')
  }

  get pluginManifests() {
    return this.plugins.filter((plugin) => plugin.status === 'enabled').map((plugin) => plugin.manifest)
  }

  /**
   *
   * @param {import('../models/Plugin')} pluginInstance
   * @returns {PluginContext}
   */
  getPluginContext(pluginInstance, actor = null) {
    const plugin = this.getPluginDataById(pluginInstance.id)
    const context = SDK.createContext(plugin, plugin.runtime, actor)
    if (plugin.manifest.apiVersion === SDK.API_VERSION) return context
    return SDK.aliasContext(context, {
      ...context,
      Logger,
      Database,
      SocketAuthority,
      TaskManager,
      finder: require('../finders/BookFinder'),
      pluginInstance,
      ShareManager,
      RssFeedManager,
      PodcastManager,
      onDispose: context.lifecycle.onCleanup
    })
  }

  /**
   *
   * @param {string} id
   * @returns {PluginData}
   */
  getPluginDataById(id) {
    return this.plugins.find((plugin) => plugin.manifest.id === id)
  }

  /**
   * Validate manifest JSON against schema
   * @param {Object} manifest - The manifest object
   * @param {string} pluginPath - The plugin path for logging
   * @returns {Array<string>} - Array of validation errors (empty if valid)
   */
  validateManifest(manifest, pluginPath) {
    const errors = []

    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      errors.push('Manifest is not an object')
      return errors
    }

    if (manifest.apiVersion !== undefined && manifest.apiVersion !== SDK.API_VERSION) errors.push(`Unsupported apiVersion ${manifest.apiVersion}; supported: ${SDK.API_VERSION}`)
    if (manifest.apiVersion !== undefined && !Array.isArray(manifest.permissions)) errors.push('SDK manifests require a permissions array')
    if (manifest.permissions !== undefined && (!Array.isArray(manifest.permissions) || manifest.permissions.some((permission) => !SDK.PERMISSIONS.includes(permission)))) errors.push('Unknown SDK permission')

    if (manifest.runtime !== undefined && !['in-process', 'process', 'container', 'sandbox'].includes(manifest.runtime)) errors.push('Unknown plugin runtime')
    if (manifest.runtime && manifest.runtime !== 'in-process' && manifest.apiVersion !== SDK.API_VERSION) errors.push('Process/container runtimes require SDK v1')

    // Validate id (UUID)
    if (!manifest.id) {
      errors.push('Manifest missing required field: id')
    } else if (!isUUID(manifest.id)) {
      errors.push(`Invalid plugin ID: "${manifest.id}" is not a valid UUID`)
    }

    // Validate name
    if (!manifest.name || typeof manifest.name !== 'string') {
      errors.push('Manifest missing required field: name (must be a string)')
    }

    // Validate version (semver)
    if (!manifest.version) {
      errors.push('Manifest missing required field: version')
    } else if (typeof manifest.version !== 'string' || !semver.valid(manifest.version)) {
      errors.push(`Invalid plugin version: "${manifest.version}" is not valid semver`)
    }

    const validateFields = (fields) => {
      if (!Array.isArray(fields)) return errors.push('formFields must be an array')
      const names = new Set()
      for (const field of fields) {
        if (!field || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field.name) || names.has(field.name)) {
          errors.push('Form field names must be unique identifiers')
        }
        names.add(field?.name)
        if (!['text', 'password', 'url', 'number', 'checkbox'].includes(field?.type)) errors.push('Unsupported form field type')
        if (typeof field?.label !== 'string') errors.push('Form fields require a label')
      }
    }
    if (manifest.config?.formFields) validateFields(manifest.config.formFields)
    if (manifest.extensions !== undefined && !Array.isArray(manifest.extensions)) {
      errors.push('extensions must be an array')
    } else {
      const names = new Set()
      for (const extension of manifest.extensions || []) {
        if (!extension || typeof extension.name !== 'string' || !extension.name || names.has(extension.name)) errors.push('Extension names must be unique strings')
        names.add(extension?.name)
        if (extension?.target !== 'item.detail.actions' || typeof extension?.label !== 'string') errors.push('Unsupported extension target or missing label')
        if (extension?.mediaTypes !== undefined && (!Array.isArray(extension.mediaTypes) || extension.mediaTypes.some((type) => !['book', 'podcast'].includes(type)))) errors.push('Invalid mediaTypes restriction')
        if (extension?.restrictToAccountTypes !== undefined && (!Array.isArray(extension.restrictToAccountTypes) || extension.restrictToAccountTypes.some((type) => !['root', 'admin', 'user', 'guest'].includes(type)))) errors.push('Invalid account restriction')
        if (extension?.prompt?.formFields) validateFields(extension.prompt.formFields)
      }
    }
    return errors
  }

  /**
   * Validate and load a plugin from a directory
   *
   * @param {string} dirname
   * @param {string} pluginPath
   * @returns {Promise<PluginData|null>}
   */
  async loadPlugin(dirname, pluginPath) {
    try {
      const pluginFiles = await fsExtra.readdir(pluginPath, { withFileTypes: true }).then((files) => files.filter((file) => !file.isDirectory()))

      if (!pluginFiles.length) {
        Logger.error(`[PluginManager] No files found in plugin ${pluginPath}`)
        return null
      }

      const manifestFile = pluginFiles.find((file) => file.name === 'manifest.json')
      if (!manifestFile) {
        Logger.error(`[PluginManager] No manifest found for plugin ${pluginPath}`)
        return null
      }

      const indexFile = pluginFiles.find((file) => file.name === 'index.js')
      if (!indexFile) {
        Logger.error(`[PluginManager] No index file found for plugin ${pluginPath}`)
        return null
      }

      let manifestJson = null
      try {
        manifestJson = await fsExtra.readFile(Path.join(pluginPath, manifestFile.name), 'utf8').then((data) => JSON.parse(data))
      } catch (error) {
        Logger.error(`[PluginManager] Error parsing manifest file for plugin ${pluginPath}: ${error.message}`)
        return null
      }

      // Validate manifest JSON against schema
      const validationErrors = this.validateManifest(manifestJson, pluginPath)
      if (validationErrors.length > 0) {
        Logger.error(`[PluginManager] Manifest validation failed for plugin ${pluginPath}:`)
        validationErrors.forEach((error) => Logger.error(`  - ${error}`))
        return null
      }

      // Enforce plugin name to be the same as the directory name
      // This ensures plugins are identifiable in the file system
      if (dirname !== manifestJson.name) {
        Logger.error(`[PluginManager] Plugin directory name "${dirname}" does not match manifest name "${manifestJson.name}"`)
        return null
      }

      // Discovery reads data only. Do not execute disabled plugin modules.
      return {
        id: manifestJson.id,
        manifest: manifestJson,
        entryPath: Path.resolve(pluginPath, indexFile.name),
        status: 'disabled',
        error: null,
        cleanups: [],
        queue: Promise.resolve()
      }
    } catch (error) {
      Logger.error(`[PluginManager] Unexpected error loading plugin ${pluginPath}: ${error.message}`)
      return null
    }
  }

  /**
   * Get all plugins from a directory path
   * @param {string} pluginsPath - Directory path containing plugins
   * @returns {Promise<PluginData[]>}
   */
  async getPluginsFromDirPath(pluginsPath) {
    try {
      // Get all directories in the plugins directory
      const pluginDirs = await fsExtra.readdir(pluginsPath, { withFileTypes: true }).then((files) => files.filter((file) => file.isDirectory()))

      const pluginsFound = []
      for (const pluginDir of pluginDirs) {
        Logger.debug(`[PluginManager] Checking if directory "${pluginDir.name}" is a plugin`)
        const plugin = await this.loadPlugin(pluginDir.name, Path.join(pluginsPath, pluginDir.name))
        if (plugin) {
          Logger.debug(`[PluginManager] Found plugin "${plugin.manifest.name}"`)
          pluginsFound.push(plugin)
        }
      }

      return pluginsFound
    } catch (error) {
      Logger.error(`[PluginManager] Error reading plugin directory ${pluginsPath}: ${error.message}`)
      return []
    }
  }

  /**
   * Load plugins from the /metadata/plugins directory and update the database
   * @returns {Promise<void>}
   */
  async loadPlugins() {
    try {
      await fsExtra.ensureDir(this.pluginMetadataPath)

      const pluginsFound = await this.getPluginsFromDirPath(this.pluginMetadataPath)

      if (process.env.DEV_PLUGINS_PATH) {
        Logger.info(`[PluginManager] Checking DEV_PLUGINS_PATH: ${process.env.DEV_PLUGINS_PATH}`)
        const devPluginsFound = await this.getPluginsFromDirPath(process.env.DEV_PLUGINS_PATH)
        if (!devPluginsFound.length) {
          Logger.warn(`[PluginManager] No plugins found in DEV_PLUGINS_PATH: ${process.env.DEV_PLUGINS_PATH}`)
        } else {
          Logger.info(`[PluginManager] Found ${devPluginsFound.length} dev plugin(s)`)
          pluginsFound.push(...devPluginsFound)
        }
      }

      const ids = new Set()
      for (let i = 0; i < pluginsFound.length; i++) {
        if (ids.has(pluginsFound[i].id)) {
          Logger.error(`[PluginManager] Duplicate plugin ID ${pluginsFound[i].id}; ignoring later directory`)
          pluginsFound.splice(i--, 1)
        } else ids.add(pluginsFound[i].id)
      }
      const existingPlugins = await Database.pluginModel.findAll()

      // Add new plugins or update existing plugins
      for (const plugin of pluginsFound) {
        const existingPlugin = existingPlugins.find((p) => p.id === plugin.manifest.id)
        if (existingPlugin) {
          // Automatically update plugin if version changed
          if (existingPlugin.version !== plugin.manifest.version) {
            Logger.info(`[PluginManager] Updating plugin "${plugin.manifest.name}" version from "${existingPlugin.version}" to "${plugin.manifest.version}"`)
            await existingPlugin.update({ version: plugin.manifest.version, isMissing: false })
          } else if (existingPlugin.isMissing) {
            Logger.info(`[PluginManager] Plugin "${plugin.manifest.name}" was missing but is now found`)
            await existingPlugin.update({ isMissing: false })
          } else {
            Logger.debug(`[PluginManager] Plugin "${plugin.manifest.name}" already exists with version "${plugin.manifest.version}"`)
          }
          plugin.instance = existingPlugin
        } else {
          plugin.instance = await Database.pluginModel.create({
            id: plugin.manifest.id,
            name: plugin.manifest.name,
            version: plugin.manifest.version
          })
          Logger.info(`[PluginManager] Added plugin "${plugin.manifest.name}" to the database`)
        }
      }

      // Mark missing plugins
      for (const plugin of existingPlugins) {
        const foundPlugin = pluginsFound.find((p) => p.manifest.id === plugin.id)
        if (!foundPlugin && !plugin.isMissing) {
          Logger.info(`[PluginManager] Plugin "${plugin.name}" not found or invalid - marking as missing`)
          await plugin.update({ isMissing: true })
        }
      }

      this.plugins = pluginsFound
    } catch (error) {
      Logger.error(`[PluginManager] Error loading plugins: ${error.message}`)
      this.plugins = []
    }
  }

  async listPlugins() {
    const records = await Database.pluginModel.findAll()
    return records.map((record) => {
      const plugin = this.getPluginDataById(record.id)
      return {
        id: record.id,
        manifest: plugin?.manifest || { id: record.id, name: record.name, version: record.version },
        status: plugin?.status || 'missing',
        enabled: plugin?.desiredEnabled ?? record.extraData?.enabled === true,
        error: plugin?.error || null,
        errorInfo: plugin?.lastError || null,
        apiVersion: plugin?.manifest.apiVersion || 'legacy',
        package: { managed: record.extraData?.package?.managed === true, approved: record.extraData?.package?.approved === true, approvedPermissions: record.extraData?.package?.permissions || [], manageable: this.packageManager.canManage(plugin), retained: record.extraData?.package?.removed === true, canRollback: !!record.extraData?.package?.rollbackToken },
        health: plugin ? { ...(plugin.execution?.health() || { runtime: Runtimes.selection(plugin), state: 'stopped', securityIsolation: false }), restartAttempts: plugin.restartAttempts || 0, nextRestartAt: plugin.nextRestartAt || null } : null
      }
    })
  }

  // Serialize callbacks and lifecycle changes so disable drains active operations.
  enqueue(plugin, operation) {
    const result = plugin.queue.then(operation)
    plugin.queue = result.catch(() => {})
    return result
  }

  async cleanup(plugin) {
    const errors = []
    if (plugin.runtime) plugin.runtime.closing = true
    if (plugin.onDisable && !plugin.execution?.dead) {
      try { await plugin.onDisable(this.getPluginContext(plugin.instance)) }
      catch (error) { if (!plugin.execution?.dead || !['process', 'sandbox'].includes(plugin.execution.kind)) errors.push(error.message) }
    }
    if (plugin.shutdown && !plugin.execution?.dead) {
      try { await plugin.shutdown(this.getPluginContext(plugin.instance)) }
      catch (error) { if (!plugin.execution?.dead || !['process', 'sandbox'].includes(plugin.execution.kind)) errors.push(error.message) }
    }
    if (['process', 'sandbox'].includes(plugin.execution?.kind) && !plugin.execution.dead) {
      try { await plugin.execution.invoke('dispose', this.getPluginContext(plugin.instance)) }
      catch (error) { if (!plugin.execution.dead) errors.push(error.message) }
    }
    if (plugin.runtime) await Promise.allSettled([...plugin.runtime.pending])
    for (const cleanup of plugin.cleanups.splice(0).reverse()) {
      try { await cleanup() }
      catch (error) { errors.push(error.message) }
    }
    if (plugin.execution) {
      try { await plugin.execution.stop() } catch (error) { errors.push(error.message) }
    }
    if (plugin.runtime) plugin.runtime.active = false
    plugin.onDisable = null
    plugin.shutdown = null
    if (errors.length) {
      plugin.cleanupFailed = true
      throw new PluginError('CLEANUP_FAILED', `Cleanup failed: ${errors.join('; ')}. Restart ABS before enabling again.`)
    }
  }

  async setEnabled(plugin, enabled, persist = true, packageOperation = false) {
    if (plugin.packageBusy && !packageOperation) return { error: 'Plugin package operation is in progress', code: 'PACKAGE_BUSY' }
    if (enabled && process.env.ALLOW_PLUGINS !== '1') return { error: 'Plugins are globally disabled', code: 'FEATURE_DISABLED' }
    plugin.desiredEnabled = enabled
    if (!enabled) { this.cancelRecovery(plugin); plugin.restartAttempts = 0 }
    return this.enqueue(plugin, async () => {
      if (enabled && plugin.cleanupFailed) return plugin.lastError || { error: plugin.error, code: 'CLEANUP_FAILED' }
      if (enabled && plugin.status === 'enabled') return true
      if (!enabled) {
        plugin.status = 'disabling'
        let failure
        try { await SDK.persist(plugin, { extraData: { enabled: false } }) }
        catch (error) { failure = error }
        // Stop resources even if persisting disabled intent fails.
        try { await this.cleanup(plugin) }
        catch (error) { failure = error }
        if (failure) {
          plugin.status = 'error'
          plugin.error = failure.message
          plugin.lastError = reportError(failure)
          return plugin.lastError
        }
        plugin.status = 'disabled'
        plugin.error = null
        plugin.lastError = null
        return true
      }
      plugin.status = 'enabling'
      plugin.error = null
      plugin.lastError = null
      let queuedCallbacks = 0
      plugin.runtime = SDK.createRuntime(plugin, (callback) => {
        if (queuedCallbacks >= 128) {
          const error = new PluginError('RESOURCE_LIMIT', 'Plugin background callback queue exceeded')
          if (['process', 'sandbox'].includes(plugin.execution?.kind)) plugin.execution.fail(error)
          return Promise.reject(error)
        }
        queuedCallbacks++
        return this.enqueue(plugin, async () => {
          if (plugin.status === 'enabled' && plugin.runtime.active) return callback()
        }).finally(() => { queuedCallbacks-- })
      })
      try {
        await this.packageManager.verify(plugin)
        let execution
        execution = Runtimes.create(plugin, { ...this.executionOptions, onFailure: error => this.runtimeFailed(plugin, execution, error) })
        plugin.execution = execution
        const contents = await execution.start()
        if (plugin.manifest.apiVersion === undefined) Logger.warn(`[PluginManager] ${plugin.manifest.name} uses the legacy internal context; migrate to SDK v1`)
        plugin.shutdown = contents.shutdown
        plugin.onDisable = contents.onDisable
        plugin.onAction = contents.onAction
        plugin.onShelves = plugin.manifest.readerShelves === true && !plugin.manifest.apiVersion ? contents.onShelves : null
        plugin.onConfigSave = contents.onConfigSave
        const result = await contents.init(this.getPluginContext(plugin.instance))
        if (result === false || result?.error) throw new Error(result?.error || 'Plugin initialization rejected')
        if (contents.onEnable) {
          const enabledResult = await contents.onEnable(this.getPluginContext(plugin.instance))
          if (enabledResult === false || enabledResult?.error) throw new PluginError('PLUGIN_REJECTED', enabledResult?.error || 'Plugin enable rejected')
        }
        if (persist) await SDK.persist(plugin, { extraData: { enabled: true } })
        plugin.status = 'enabled'
        if (['process', 'sandbox'].includes(plugin.execution.kind)) {
          clearTimeout(plugin.stableTimer)
          plugin.stableTimer = setTimeout(() => { plugin.restartAttempts = 0 }, this.recoveryOptions?.stableMs || 60000)
          plugin.stableTimer.unref()
        }
        return true
      } catch (error) {
        try { await this.cleanup(plugin) }
        catch (cleanupError) { error = cleanupError }
        plugin.status = 'error'
        plugin.error = error.message
        Logger.error(`[PluginManager] Initialization failed for ${plugin.manifest.name}: ${error.message}`)
        plugin.lastError = reportError(error)
        return plugin.lastError
      }
    })
  }

  cancelRecovery(plugin) {
    clearTimeout(plugin.restartTimer)
    clearTimeout(plugin.stableTimer)
    plugin.nextRestartAt = null
  }

  runtimeFailed(plugin, execution, error) {
    if (plugin.execution !== execution) return
    plugin.status = 'error'
    plugin.error = error.message
    plugin.lastError = reportError(error)
    if (plugin.runtime) { plugin.runtime.active = false; plugin.runtime.closing = true }
    Logger.error(`[Plugin:${plugin.manifest.name}/${plugin.id}] Worker failed`, plugin.lastError)
    this.enqueue(plugin, async () => {
      try { await this.cleanup(plugin) } catch (cleanupError) { plugin.lastError = reportError(cleanupError); return }
      if (!plugin.desiredEnabled || plugin.packageBusy || process.env.ALLOW_PLUGINS !== '1') return
      const { attempts = 3, baseMs = 1000, maxMs = 30000 } = this.recoveryOptions || {}
      if ((plugin.restartAttempts || 0) >= attempts) {
        plugin.lastError = { error: 'Plugin automatic restart budget exhausted; disable and enable to retry', code: 'RESTART_EXHAUSTED' }
        plugin.error = plugin.lastError.error
        return
      }
      const delay = Math.min(maxMs, baseMs * 2 ** (plugin.restartAttempts || 0))
      plugin.restartAttempts = (plugin.restartAttempts || 0) + 1
      plugin.nextRestartAt = new Date(Date.now() + delay).toISOString()
      Logger.warn(`[Plugin:${plugin.manifest.name}/${plugin.id}] Scheduling worker restart`, { attempt: plugin.restartAttempts, delayMs: delay })
      plugin.restartTimer = setTimeout(() => {
        plugin.nextRestartAt = null
        if (plugin.desiredEnabled && process.env.ALLOW_PLUGINS === '1') this.setEnabled(plugin, true).catch(error => { plugin.lastError = reportError(error) })
      }, delay)
      plugin.restartTimer.unref()
    }).catch(error => { plugin.lastError = reportError(error) })
  }

  async restart(plugin) {
    const disabled = await this.setEnabled(plugin, false)
    if (disabled !== true) return disabled
    plugin.restartAttempts = 0
    return this.setEnabled(plugin, true)
  }

  async init() {
    if (process.env.ALLOW_PLUGINS !== '1') return
    if (process.env.ABS_PLUGIN_SANDBOX === '1') {
      const SandboxRuntime = require('../plugins/runtime/SandboxRuntime')
      SandboxRuntime.recoveryError = null
      try { await SandboxRuntime.reap() } catch (error) { SandboxRuntime.recoveryError = error.message; Logger.error(`[PluginManager] Sandbox recovery failed: ${error.message}`) }
    }
    try { await this.packageManager.start() } catch (error) { Logger.error(`[PluginManager] Package recovery failed: ${error.message}`); this.plugins = []; return }
    await this.loadPlugins()
    for (const plugin of this.plugins) {
      if (plugin.instance.extraData?.enabled === true) await this.setEnabled(plugin, true, false)
    }
  }

  async stop() {
    if (this._packages) await this._packages.stop()
    for (const plugin of this.plugins) {
      plugin.desiredEnabled = false
      this.cancelRecovery(plugin)
      await this.enqueue(plugin, async () => {
        plugin.status = 'disabled'
        try { await this.cleanup(plugin) }
        catch (error) { Logger.error(`[PluginManager] ${error.message}`) }
      })
    }
  }

  async onAction(plugin, actionName, target, data, actor = null) {
    if (plugin.packageBusy) return { error: 'Plugin package operation is in progress', code: 'PACKAGE_BUSY' }
    return this.enqueue(plugin, async () => {
      if (plugin.status !== 'enabled') return { error: 'Plugin is not enabled' }
      if (plugin.instance.extraData?.package?.registry) {
        try { await require('../plugins/PluginRegistry').assertNotRevoked(plugin.instance.extraData.package.registry) } catch (error) { return reportError(error) }
      }
      const extension = plugin.manifest.extensions?.find((ext) => ext.name === actionName && ext.target === target)
      if (!extension) return { error: 'Unknown action or target' }
      if (typeof plugin.onAction !== 'function') return { error: 'Plugin does not implement actions' }
      const context = this.getPluginContext(plugin.instance, actor)
      try {
        const result = await plugin.onAction(context, actionName, target, data)
        if (result === false) return { error: 'Plugin action rejected', code: 'PLUGIN_REJECTED' }
        if (result?.error) return reportError(result, 'PLUGIN_REJECTED')
        return result ?? true
      } catch (error) {
        Logger.error(`[PluginManager] Action failed for ${plugin.manifest.name}: ${error.message}`)
        plugin.lastError = reportError(error)
        return plugin.lastError
      } finally { SDK.revokeContext(context) }
    })
  }

  async onConfigSave(plugin, config, actor = null, packageOperation = false) {
    if (plugin.packageBusy && !packageOperation) return { error: 'Plugin package operation is in progress', code: 'PACKAGE_BUSY' }
    return this.enqueue(plugin, async () => {
      if (plugin.status !== 'enabled') return { error: 'Enable the plugin before saving configuration' }
      const context = this.getPluginContext(plugin.instance, actor)
      try {
        // Callbacks validate and may return a normalized config. The manager persists it.
        const result = typeof plugin.onConfigSave === 'function'
          ? await plugin.onConfigSave(context, config)
          : true
        if (result === false || result?.error) return reportError(result || { error: 'Plugin configuration rejected' }, 'PLUGIN_REJECTED')
        await SDK.persist(plugin, { config: SDK.object(result?.config ?? config) })
        return true
      } catch (error) {
        Logger.error(`[PluginManager] Configuration failed for ${plugin.manifest.name}: ${error.message}`)
        plugin.lastError = reportError(error)
        return plugin.lastError
      } finally { SDK.revokeContext(context) }
    })
  }
}

module.exports = new PluginManager()
