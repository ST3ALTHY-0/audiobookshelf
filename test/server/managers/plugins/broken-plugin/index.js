/**
 * Broken test plugin that fails during initialization
 */

/**
 * Plugin initialization function that throws an error
 * @param {import('../../../server/managers/PluginManager').PluginContext} context
 */
let disposed = false

async function init(context) {
  context.onDispose(() => { disposed = true })
  context.Logger.info('[BrokenPlugin] Starting initialization...')
  throw new Error('Intentional initialization failure for testing')
}

/**
 * Plugin action handler
 * @param {import('../../../server/managers/PluginManager').PluginContext} context
 * @param {string} actionName
 * @param {string} target
 * @param {Object} data
 */
async function onAction(context, actionName, target, data) {
  throw new Error('Plugin failed to initialize, actions should not work')
}

module.exports = {
  init,
  onAction,
  wasDisposed: () => disposed
}
