const { Request, Response, NextFunction } = require('express')
const PluginManager = require('../managers/PluginManager')
const Logger = require('../Logger')

class PluginController {
  constructor() {}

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
      const data = req.body.data

      if (!actionName) {
        return res.status(400).send({ error: 'pluginAction is required' })
      }

      Logger.info(`[PluginController] Handle plugin "${req.pluginData.manifest.name}" action ${actionName} ${target}`, data)
      const actionData = await PluginManager.onAction(req.pluginData, actionName, target, data)
      
      if (actionData && actionData.error) {
        return res.status(400).send({ error: actionData.error })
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

      if (!req.body.config || typeof req.body.config !== 'object') {
        return res.status(400).send({ error: 'Invalid config - must be an object' })
      }

      const config = req.body.config
      Logger.info(`[PluginController] Handle save config for plugin "${req.pluginData.manifest.name}"`, config)
      const saveData = await PluginManager.onConfigSave(req.pluginData, config)
      
      if (saveData && saveData.error) {
        return res.status(400).send({ error: saveData.error })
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
