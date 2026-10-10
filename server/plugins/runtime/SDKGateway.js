const { randomBytes } = require('crypto')
const { PluginError } = require('../PluginError')
const { copy } = require('./Protocol')

// Only these methods are reachable. Never resolve an arbitrary object property path.
const METHODS = new Map([
  ['library.list', [0, c => c.api.library.list()]],
  ['library.get', [1, (c, a) => c.api.library.get(a[0])]],
  ['items.get', [1, (c, a) => c.api.items.get(a[0])]],
  ['items.list', [1, (c, a) => c.api.items.list(a[0])]],
  ['metadata.get', [1, (c, a) => c.api.metadata.get(a[0])]],
  ['metadata.update', [1, (c, a) => c.api.metadata.update(a[0])]],
  ['progress.list', [1, (c, a) => c.api.progress.list(a[0])]],
  ['storage.get', [1, (c, a) => c.api.storage.get(a[0])]],
  ['storage.set', [2, (c, a) => c.api.storage.set(a[0], a[1])]],
  ['storage.remove', [1, (c, a) => c.api.storage.remove(a[0])]],
  ['storage.config.get', [0, c => c.api.storage.config.get()]],
  ['storage.config.set', [1, (c, a) => c.api.storage.config.set(a[0])]],
  ['ui.actions.list', [0, c => c.api.ui.actions.list()]],
  ['ui.result', [1, (c, a) => c.api.ui.result(a[0])]]
])
class SDKGateway {
  constructor(callback) {
    this.scopes = new Map()
    this.resources = new Map()
    this.callback = callback
    this.closed = false
  }
  open(context) {
    if (this.closed) throw new PluginError('RUNTIME_EXITED', 'Plugin gateway is closed')
    if (this.scopes.size >= 64) throw new PluginError('RESOURCE_LIMIT', 'Too many plugin invocation scopes')
    const scope = randomBytes(24).toString('hex')
    this.scopes.set(scope, context)
    return { scope, context: { apiVersion: context.apiVersion, plugin: context.plugin, user: context.user } }
  }
  revoke(scope) { this.scopes.delete(scope) }
  async request(scope, method, args) {
    const context = this.scopes.get(scope)
    if (this.closed || !context) throw new PluginError('CONTEXT_EXPIRED', 'Unknown or expired invocation scope')
    args = copy(args, 65536)
    if (!Array.isArray(args)) throw new PluginError('INVALID_ARGUMENT', 'RPC args must be an array')
    if (METHODS.has(method)) {
      const [count, invoke] = METHODS.get(method)
      if (args.length !== count) throw new PluginError('INVALID_ARGUMENT', 'Invalid RPC argument count')
      return copy(await invoke(context, args))
    }
    if (/^log\.(debug|info|warn|error)$/.test(method)) {
      if (args.length < 1 || args.length > 2 || args[0]?.length > 4096) throw new PluginError('INVALID_ARGUMENT', 'Invalid log arguments')
      context.log[method.slice(4)](...args)
      return null
    }
    if (method === 'resource.dispose') {
      if (args.length !== 1 || typeof args[0] !== 'string') throw new PluginError('INVALID_ARGUMENT', 'Invalid resource identifier')
      const dispose = this.resources.get(args[0])
      if (dispose) { this.resources.delete(args[0]); await dispose() }
      return null
    }
    if (['events.subscribe', 'jobs.every', 'jobs.after'].includes(method)) {
      if (args.length !== 2 || typeof args[1] !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(args[1])) throw new PluginError('INVALID_ARGUMENT', 'Invalid callback identifier')
      if (this.resources.size >= 128 || this.resources.has(args[1])) throw new PluginError('RESOURCE_LIMIT', 'Plugin resource limit exceeded or duplicate identifier')
      const id = args[1]
      const invoke = async (payload, background) => {
        if (!this.resources.has(id) || this.closed) return
        if (method === 'jobs.after') this.resources.delete(id)
        await this.callback(id, payload, background)
      }
      const dispose = method === 'events.subscribe'
        ? context.api.events.subscribe(args[0], invoke)
        : context.api.jobs[method.slice(5)](args[0], background => invoke(null, background))
      this.resources.set(id, dispose)
      return null
    }
    throw new PluginError('PERMISSION_DENIED', 'RPC method is not exposed by SDK v1')
  }
  async close() {
    if (this.closing) return this.closing
    this.closed = true
    this.scopes.clear()
    const disposers = [...this.resources.values()]
    this.resources.clear()
    this.closing = Promise.allSettled(disposers.map(dispose => Promise.resolve().then(dispose)))
    return this.closing
  }
}
module.exports = SDKGateway
