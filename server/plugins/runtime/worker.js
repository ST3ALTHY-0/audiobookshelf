// This entrypoint imports no ABS managers, models, authentication or configuration.
const { VERSION, copy, validate, remoteError } = require('./Protocol')
const { PluginError, reportError } = require('../PluginError')
let token, contents, backgroundScope, backgroundContext, nextId = 0, shuttingDown = false, closing = false
const pending = new Map(), callbacks = new Map(), cleanups = []
function send(message) {
  if (!process.connected) throw new PluginError('RUNTIME_EXITED', 'ABS gateway disconnected')
  process.send(copy({ v: VERSION, token, ...message }), error => { if (error) process.exit(1) })
}
function rpc(scope, method, args) {
  if (pending.size >= 64) return Promise.reject(new PluginError('RESOURCE_LIMIT', 'Too many pending SDK requests'))
  const id = `sdk-${++nextId}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new PluginError('RPC_TIMEOUT', 'ABS gateway request timed out')) }, 10000)
    pending.set(id, { resolve, reject, timer })
    try { send({ type: 'sdk', id, scope, method, args }) }
    catch (error) { pending.delete(id); clearTimeout(timer); reject(error) }
  })
}
function contextFor(message) {
  if (!message.info.user) backgroundScope = message.scope
  const registrations = new Set()
  let active = true
  const check = () => { if (!active || shuttingDown) throw new PluginError('CONTEXT_EXPIRED', 'Plugin invocation has ended') }
  const call = (method, args) => { check(); return rpc(message.scope, method, args) }
  const track = promise => { registrations.add(promise); promise.catch(() => {}) }
  const subscribe = (method, first, callback) => {
    check()
    if (typeof callback !== 'function') throw new PluginError('INVALID_ARGUMENT', 'Callback must be a function')
    const id = `callback-${++nextId}`
    callbacks.set(id, { callback, once: method === 'jobs.after' })
    const ready = call(method, [first, id])
    track(ready)
    let disposed
    return () => {
      callbacks.delete(id)
      if (!disposed) disposed = ready.then(() => rpc(backgroundScope || message.scope, 'resource.dispose', [id]))
      return disposed
    }
  }
  const onCleanup = callback => {
    check()
    if (closing) throw new PluginError('PLUGIN_DISABLED', 'Cannot register cleanup while disabling')
    if (typeof callback !== 'function') throw new PluginError('INVALID_ARGUMENT', 'Cleanup must be a function')
    let disposed
    const dispose = background => {
      if (!disposed) {
        const index = cleanups.indexOf(dispose)
        if (index >= 0) cleanups.splice(index, 1)
        disposed = Promise.resolve().then(() => callback(background || backgroundContext || context))
      }
      return disposed
    }
    cleanups.push(dispose)
    return () => dispose()
  }
  const log = {}
  for (const level of ['debug', 'info', 'warn', 'error']) log[level] = (message, data) => {
    const args = data === undefined ? [message] : [message, data]
    const request = call(`log.${level}`, args)
    track(request)
  }
  const api = {
    library: { list: () => call('library.list', []), get: (options = {}) => call('library.get', [options]) },
    items: { get: (options = {}) => call('items.get', [options]), list: (options = {}) => call('items.list', [options]) },
    metadata: { get: (options = {}) => call('metadata.get', [options]), update: (options = {}) => call('metadata.update', [options]) },
    progress: { list: (options = {}) => call('progress.list', [options]) },
    storage: { get: key => call('storage.get', [key]), set: (key, value) => call('storage.set', [key, value]), remove: key => call('storage.remove', [key]), config: { get: () => call('storage.config.get', []), set: value => call('storage.config.set', [value]) } },
    events: { subscribe: (name, callback) => subscribe('events.subscribe', name, callback) },
    jobs: { every: (ms, callback) => subscribe('jobs.every', ms, callback), after: (ms, callback) => subscribe('jobs.after', ms, callback) },
    ui: {
      actions: { list: () => { check(); if (!message.info.actions) throw new PluginError('PERMISSION_DENIED', 'Plugin permission ui.actions is required'); return copy(message.info.actions) } },
      result: result => {
        check()
        const value = copy(result, 65536)
        if (typeof value?.message !== 'string' || (value.details !== undefined && (!Array.isArray(value.details) || value.details.some(entry => typeof entry?.label !== 'string' || typeof entry?.value !== 'string')))) throw new PluginError('INVALID_ARGUMENT', 'Invalid UI result')
        return value
      }
    }
  }
  for (const namespace of Object.values(api)) Object.freeze(namespace)
  Object.freeze(api.storage.config); Object.freeze(api.ui.actions)
  const context = Object.freeze({
    ...message.info, api: Object.freeze(api), log: Object.freeze(log),
    errors: Object.freeze({ create: (code, message, details) => {
      if (typeof code !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(code) || typeof message !== 'string') throw new PluginError('INVALID_ARGUMENT', 'Invalid structured error')
      return new PluginError(code, message, details === undefined ? undefined : copy(details, 65536))
    } }),
    lifecycle: Object.freeze({ onCleanup }), onDispose: onCleanup
  })
  if (!context.user) backgroundContext = context
  Object.freeze(context.plugin)
  if (context.user) Object.freeze(context.user)
  return { context, finish: async () => {
    try { await Promise.all([...registrations]) }
    finally { if (context.user) active = false }
  } }
}
async function invocation(message) {
  if (['onDisable', 'shutdown', 'dispose'].includes(message.method)) closing = true
  const scope = contextFor(message)
  let result
  try {
    if (message.method === 'callback') {
      const registered = callbacks.get(message.args[0])
      if (registered?.once) callbacks.delete(message.args[0])
      if (registered) result = await (message.args[1] === null ? registered.callback(scope.context) : registered.callback(message.args[1], scope.context))
    } else if (message.method === 'dispose') {
      const errors = []
      for (const dispose of cleanups.splice(0).reverse()) {
        try { await dispose(scope.context) } catch (error) { errors.push(error.message) }
      }
      if (errors.length) throw new PluginError('CLEANUP_FAILED', errors.join('; '))
    } else {
      if (!['init', 'onEnable', 'onDisable', 'shutdown', 'onAction', 'onConfigSave'].includes(message.method)) throw new PluginError('PROTOCOL_ERROR', 'Unknown invocation method')
      result = await contents[message.method]?.(scope.context, ...message.args)
    }
    await scope.finish()
    send({ type: 'result', id: message.id, data: result === undefined ? null : copy(result) })
  } catch (error) {
    await scope.finish().catch(() => {})
    send({ type: 'result', id: message.id, error: reportError(error) })
  }
}
process.on('message', async message => {
  try {
    if (!token) {
      if (message?.type !== 'boot' || message.v !== VERSION || typeof message.token !== 'string') throw new Error('Invalid bootstrap')
      token = message.token
      contents = require(message.entryPath)
      if (typeof contents.init !== 'function') throw new PluginError('INVALID_ARGUMENT', 'Plugin must export init(context)')
      const hooks = []
      for (const name of ['init', 'onEnable', 'onDisable', 'shutdown', 'onAction', 'onConfigSave']) {
        if (contents[name] !== undefined && typeof contents[name] !== 'function') throw new PluginError('INVALID_ARGUMENT', `${name} must be a function`)
        if (typeof contents[name] === 'function') hooks.push(name)
      }
      send({ type: 'ready', hooks })
      return
    }
    message = validate(message, token)
    if (message.type === 'ping') { send({ type: 'pong' }); return }
    if (message.type === 'sdk-result') {
      const request = pending.get(message.id)
      if (!request) return
      pending.delete(message.id); clearTimeout(request.timer)
      if (message.error) request.reject(remoteError(message.error))
      else request.resolve(message.data)
      return
    }
    if (message.type === 'invoke') { await invocation(message); return }
    throw new PluginError('PROTOCOL_ERROR', 'Unknown parent message')
  } catch (error) {
    try { send({ type: 'fatal', error: reportError(error) }) } finally { process.exit(1) }
  }
})
process.on('disconnect', () => { shuttingDown = true; process.exit(0) })
