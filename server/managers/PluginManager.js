const Path = require('path')
const Logger = require('../Logger')
const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const TaskManager = require('../managers/TaskManager')
const ShareManager = require('../managers/ShareManager')
const RssFeedManager = require('../managers/RssFeedManager')
const PodcastManager = require('../managers/PodcastManager')
const fsExtra = require('../libs/fsExtra')
const { isUUID, parseSemverStrict } = require('../utils')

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

  get pluginMetadataPath() {
    return Path.posix.join(global.MetadataPath, 'plugins')
  }

  get pluginManifests() {
    return this.plugins.map((plugin) => plugin.manifest)
  }

  /**
   *
   * @param {import('../models/Plugin')} pluginInstance
   * @returns {PluginContext}
   */
  getPluginContext(pluginInstance) {
    return {
      Logger,
      Database,
      SocketAuthority,
      TaskManager,
      pluginInstance,
      ShareManager,
      RssFeedManager,
      PodcastManager
    }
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

    if (!manifest || typeof manifest !== 'object') {
      errors.push('Manifest is not an object')
      return errors
    }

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
    } else if (!parseSemverStrict(manifest.version)) {
      errors.push(`Invalid plugin version: "${manifest.version}" is not valid semver`)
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

      let pluginContents = null
      try {
        pluginContents = require(Path.join(pluginPath, indexFile.name))
      } catch (error) {
        Logger.error(`[PluginManager] Error loading plugin ${pluginPath}: ${error.message}`)
        return null
      }

      if (typeof pluginContents.init !== 'function') {
        Logger.error(`[PluginManager] Plugin ${pluginPath} does not have an init function`)
        return null
      }

      return {
        id: manifestJson.id,
        manifest: manifestJson,
        init: pluginContents.init,
        onAction: pluginContents.onAction,
        onConfigSave: pluginContents.onConfigSave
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

  /**
   * Load and initialize all plugins
   * Plugin init errors are caught and logged but do not crash server
   * @returns {Promise<void>}
   */
  async init() {
    try {
      await this.loadPlugins()

      for (const plugin of this.plugins) {
        try {
          Logger.info(`[PluginManager] Initializing plugin "${plugin.manifest.name}" v${plugin.manifest.version}`)
          await plugin.init(this.getPluginContext(plugin.instance))
          Logger.info(`[PluginManager] Successfully initialized plugin "${plugin.manifest.name}"`)
        } catch (error) {
          Logger.error(`[PluginManager] Error initializing plugin "${plugin.manifest.name}": ${error.message}`)
          Logger.debug(`[PluginManager] Plugin init stack trace:`, error)
        }
      }

      Logger.info(`[PluginManager] Plugin initialization complete (${this.plugins.length} plugin(s) loaded)`)
    } catch (error) {
      Logger.error(`[PluginManager] Critical error during plugin initialization: ${error.message}`)
      Logger.debug(`[PluginManager] Stack trace:`, error)
      this.plugins = []
    }
  }

  /**
   * Call plugin action with error handling
   * @param {PluginData} plugin
   * @param {string} actionName
   * @param {string} target
   * @param {Object} data
   * @returns {Promise<boolean|{error:string}>}
   */
  async onAction(plugin, actionName, target, data) {
    try {
      if (!plugin.onAction) {
        const error = `onAction not implemented for plugin "${plugin.manifest.name}"`
        Logger.error(`[PluginManager] ${error}`)
        return { error }
      }

      const pluginExtension = plugin.manifest.extensions?.find((extension) => extension.name === actionName)
      if (!pluginExtension) {
        const error = `Extension "${actionName}" not found for plugin "${plugin.manifest.name}"`
        Logger.error(`[PluginManager] ${error}`)
        return { error }
      }

      Logger.info(`[PluginManager] Calling onAction for plugin "${plugin.manifest.name}" action "${actionName}" target "${target}"`)
      const result = await plugin.onAction(this.getPluginContext(plugin.instance), actionName, target, data)
      return result || true
    } catch (error) {
      const errorMsg = `Error executing action "${actionName}" for plugin "${plugin.manifest.name}": ${error.message}`
      Logger.error(`[PluginManager] ${errorMsg}`)
      Logger.debug(`[PluginManager] Action error stack trace:`, error)
      return { error: errorMsg }
    }
  }

  /**
   * Call plugin config save with error handling
   * @param {PluginData} plugin
   * @param {Object} config
   * @returns {Promise<boolean|{error:string}>}
   */
  async onConfigSave(plugin, config) {
    try {
      if (!plugin.onConfigSave) {
        const error = `onConfigSave not implemented for plugin "${plugin.manifest.name}"`
        Logger.error(`[PluginManager] ${error}`)
        return { error }
      }

      Logger.info(`[PluginManager] Saving config for plugin "${plugin.manifest.name}"`)
      const result = await plugin.onConfigSave(this.getPluginContext(plugin.instance), config)
      
      // Update the database record with the new config
      if (plugin.instance) {
        await plugin.instance.update({ config })
      }
      
      return result || true
    } catch (error) {
      const errorMsg = `Error saving config for plugin "${plugin.manifest.name}": ${error.message}`
      Logger.error(`[PluginManager] ${errorMsg}`)
      Logger.debug(`[PluginManager] Config save error stack trace:`, error)
      return { error: errorMsg }
    }
  }
}

module.exports = new PluginManager()
