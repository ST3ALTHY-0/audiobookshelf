const { Request, Response, NextFunction } = require('express')
const PluginManager = require('../managers/PluginManager')
const Logger = require('../Logger')

function errorStatus(report) {
  return { PERMISSION_DENIED: 403, AUTH_REQUIRED: 403, NOT_FOUND: 404, INTERNAL_ERROR: 500 }[report.code] || 400
}

class PluginController {
  constructor() {}


  async list(req, res) {
    try { res.json({ plugins: await PluginManager.listPlugins(), sandbox: await require('../plugins/runtime').sandboxStatus() }) }
    catch (error) { res.status(500).json({ error: 'Unable to list plugins' }) }
  }

  async setEnabled(req, res) {
    if (typeof req.body.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean' })
    try {
      const result = await PluginManager.setEnabled(req.pluginData, req.body.enabled)
      if (result?.error) return res.status(400).json(result)
      res.json({ success: true })
    } catch (error) { res.status(500).json({ error: 'Unable to change plugin status' }) }
  }

  async restart(req, res) {
    try {
      const result = await PluginManager.restart(req.pluginData)
      if (result?.error) return res.status(errorStatus(result)).json(result)
      res.json({ success: true })
    } catch (error) { res.status(500).json({ error: 'Unable to restart plugin', code: 'INTERNAL_ERROR' }) }
  }

  /**
   * GET /api/plugins/:id/config
   * Get plugin configuration
   *
   * @param {Request} req
   * @param {Response} res
   */
  getConfig(req, res) {
    try {
      if (!req.user.isAdminOrUp) {
        return res.sendStatus(403)
      }

      res.json({
        config: req.pluginData.instance.config || {}
      })
    } catch (error) {
      Logger.error(`[PluginController] Error getting config for plugin ${req.params.id}: ${error.message}`)
      res.status(500).send({ error: 'Error retrieving plugin config' })
    }
  }

  /**
   * POST /api/plugins/:id/action
   * Execute a plugin action
   *
   * @param {Request} req
   * @param {Response} res
   */
  async handleAction(req, res) {
    try {
      if (!req.user.isAdminOrUp) {
        return res.sendStatus(403)
      }

      const actionName = req.body.pluginAction
      const target = req.body.target
      const data = { ...req.body.data, userId: req.user.id }

      if (!actionName) {
        return res.status(400).send({ error: 'pluginAction is required' })
      }

      const extension = req.pluginData.manifest.extensions?.find((ext) => ext.name === actionName && ext.target === target)
      if (!extension) return res.status(400).json({ error: 'Unknown action or target' })
      if (extension.restrictToAccountTypes?.length && !extension.restrictToAccountTypes.includes(req.user.type)) return res.sendStatus(403)
      if (target === 'item.detail.actions') {
        if (typeof data.entityId !== 'string' || data.entityType !== 'libraryItem') return res.status(400).json({ error: 'A library item is required' })
        const item = await require('../Database').libraryItemModel.getExpandedById(data.entityId)
        if (!item) return res.sendStatus(404)
        if (!req.user.checkCanAccessLibraryItem(item)) return res.sendStatus(403)
        if (extension.mediaTypes?.length && !extension.mediaTypes.includes(item.mediaType)) return res.status(400).json({ error: 'Action does not support this media type' })
      }

      Logger.info(`[PluginController] Handle plugin "${req.pluginData.manifest.name}" action ${actionName} ${target}`)
      const actionData = await PluginManager.onAction(req.pluginData, actionName, target, data, req.user)
      
      if (actionData && actionData.error) {
        return res.status(errorStatus(actionData)).send(actionData)
      }
      
      res.json({ success: true, data: actionData })
    } catch (error) {
      Logger.error(`[PluginController] Error handling action: ${error.message}`)
      res.status(500).send({ error: 'Error executing plugin action' })
    }
  }

  /**
   * POST /api/plugins/:id/config
   * Save plugin configuration
   *
   * @param {Request} req
   * @param {Response} res
   */
  async handleConfigSave(req, res) {
    try {
      if (!req.user.isAdminOrUp) {
        return res.sendStatus(403)
      }

      if (!req.body.config || typeof req.body.config !== 'object' || Array.isArray(req.body.config)) {
        return res.status(400).send({ error: 'Invalid config - must be an object' })
      }

      const config = req.body.config
      Logger.info(`[PluginController] Saving config for plugin "${req.pluginData.manifest.name}"`)
      const saveData = await PluginManager.onConfigSave(req.pluginData, config, req.user)
      
      if (saveData && saveData.error) {
        return res.status(errorStatus(saveData)).send(saveData)
      }
      
      res.json({ success: true })
    } catch (error) {
      Logger.error(`[PluginController] Error saving config: ${error.message}`)
      res.status(500).send({ error: 'Error saving plugin config' })
    }
  }

  /**
   * Middleware to load plugin data
   *
   * @param {Request} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  async middleware(req, res, next) {
    try {
      if (process.env.ALLOW_PLUGINS !== '1') return res.sendStatus(404)
      if (!req.user?.isAdminOrUp) return res.sendStatus(403)
      if (req.params.id) {
        const pluginData = PluginManager.getPluginDataById(req.params.id)
        if (!pluginData) {
          return res.status(404).send({ error: 'Plugin not found' })
        }
        
        // Reload plugin data from database to get latest config
        if (pluginData.instance) {
          await pluginData.instance.reload()
        }
        
        req.pluginData = pluginData
      }
      next()
    } catch (error) {
      Logger.error(`[PluginController] Error in middleware: ${error.message}`)
      res.status(500).send({ error: 'Error loading plugin data' })
    }
  }
}

module.exports = new PluginController()
