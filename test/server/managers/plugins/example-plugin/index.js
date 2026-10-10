const { EventEmitter } = require('events')
const events = new EventEmitter()
const metrics = { initializations: 0, disposals: 0, ticks: 0 }

async function init(context) {
  metrics.initializations++
  const listener = () => { metrics.ticks++ }
  events.on('tick', listener)
  context.onDispose(() => { events.off('tick', listener); metrics.disposals++ })
  const interval = setInterval(() => events.emit('tick'), 100)
  context.onDispose(() => clearInterval(interval))
}

async function onAction(context, actionName, target, data) {
  if (data.promptData?.fail) throw new Error('Requested demonstration error')
  const config = context.pluginInstance.config || {}
  return { message: config.message || 'Hello from the plugin' }
}

async function onConfigSave(context, config) {
  if (typeof config.message !== 'string' || !config.message.trim()) return { error: 'Message is required' }
  if (typeof config.includeTitle !== 'boolean') return { error: 'Include title must be a boolean' }
  if (!Number.isFinite(config.limit) || config.limit < 1 || config.limit > 500) return { error: 'Character limit must be between 1 and 500' }
  return { config: { message: config.message.trim(), includeTitle: config.includeTitle, limit: config.limit } }
}

module.exports = { init, onAction, onConfigSave, events, metrics }
