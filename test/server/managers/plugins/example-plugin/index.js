/**
 * Example working test plugin
 */

/**
 * Plugin initialization function
 * @param {import('../../../server/managers/PluginManager').PluginContext} context
 */
async function init(context) {
  context.Logger.info('[ExamplePlugin] Initialized successfully')
}

/**
 * Plugin action handler
 * @param {import('../../../server/managers/PluginManager').PluginContext} context
 * @param {string} actionName
 * @param {string} target
 * @param {Object} data
 */
async function onAction(context, actionName, target, data) {
  context.Logger.info('[ExamplePlugin] Action called', { actionName, target, data })
  return { success: true }
}

/**
 * Plugin config save handler
 * @param {import('../../../server/managers/PluginManager').PluginContext} context
 * @param {Object} config
 */
async function onConfigSave(context, config) {
  context.Logger.info('[ExamplePlugin] Config saved', { config })
  return { success: true }
}

module.exports = {
  init,
  onAction,
  onConfigSave
}
