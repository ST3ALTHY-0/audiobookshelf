const Logger = require('../Logger')
const SDKHost = require('./SDKHost')
const { PluginError, reportError } = require('./PluginError')

const { API_VERSION, PERMISSIONS } = require('./SDKConstants')
const defaultHost = new SDKHost()
const scopes = new WeakMap()

// SDK inputs/outputs are bounded JSON, suitable for a future RPC transport.
function json(value, maxBytes = 65536) {
  const seen = new Set()
  const visit = (entry, depth = 0) => {
    if (depth > 16) throw new PluginError('INVALID_ARGUMENT', 'JSON nesting limit exceeded')
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return
    if (typeof entry === 'number' && Number.isFinite(entry)) return
    if (typeof entry !== 'object' || seen.has(entry)) throw new PluginError('INVALID_ARGUMENT', 'Expected finite, acyclic JSON data')
    const prototype = Object.getPrototypeOf(entry)
    if (!Array.isArray(entry) && prototype !== Object.prototype && prototype !== null) throw new PluginError('INVALID_ARGUMENT', 'Expected a plain JSON object')
    seen.add(entry)
    for (const child of Object.values(entry)) visit(child, depth + 1)
    seen.delete(entry)
  }
  visit(value)
  const serialized = JSON.stringify(value)
  if (Buffer.byteLength(serialized) > maxBytes) throw new PluginError('INVALID_ARGUMENT', 'JSON size limit exceeded')
  return JSON.parse(serialized)
}

function object(value) {
  const copy = json(value)
  if (!copy || typeof copy !== 'object' || Array.isArray(copy)) throw new PluginError('INVALID_ARGUMENT', 'Expected a JSON object')
  return copy
}

function pagination(options = {}) {
  const copy = object(options)
  const { limit = 50, offset = 0 } = copy
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 1000000) throw new PluginError('INVALID_ARGUMENT', 'limit must be 1–100 and offset must be 0–1000000')
  return { ...copy, limit, offset }
}

function logger(plugin) {
  const scoped = {}
  for (const level of ['debug', 'info', 'warn', 'error']) {
    scoped[level] = (message, data) => {
      if (typeof message !== 'string') throw new PluginError('INVALID_ARGUMENT', 'Log message must be a string')
      const prefix = `[Plugin:${plugin.manifest.name}/${plugin.id}] ${message}`
      if (data === undefined) Logger[level](prefix)
      else Logger[level](prefix, json(data, 16384))
    }
  }
  return Object.freeze(scoped)
}

function createRuntime(plugin, dispatch) {
  return { active: true, pending: new Set(), dispatch, nextResource: 0, report: (error) => {
    plugin.lastError = reportError(error)
    logger(plugin).error(plugin.lastError.error, { code: plugin.lastError.code })
  } }
}

// A separate record queue avoids deadlocking a callback that writes its storage.
function withRecord(plugin, operation, host = defaultHost) {
  const pending = (plugin.recordQueue || Promise.resolve()).then(async () => operation(await host.readPlugin(plugin.id))).catch((error) => {
    if (error instanceof PluginError) throw error
    throw new PluginError('INTERNAL_ERROR', 'Plugin storage operation failed')
  })
  if (plugin.runtime) track(plugin.runtime, pending)
  plugin.recordQueue = pending.catch(() => {})
  return pending
}

async function persist(plugin, changes, host = defaultHost) {
  return withRecord(plugin, async (record) => {
    const payload = { ...changes }
    if (changes.extraData) payload.extraData = { ...record.extraData, ...changes.extraData }
    await record.update(payload)
    // Keep the manager's instance in sync without exposing it through SDK v1.
    if (plugin.instance !== record) await plugin.instance.reload()
  }, host)
}

function track(runtime, promise) {
  runtime.pending.add(promise)
  promise.then(() => runtime.pending.delete(promise), () => runtime.pending.delete(promise))
  return promise
}

function aliasContext(source, target) { scopes.set(target, scopes.get(source)); return target }
function revokeContext(context) { const scope = scopes.get(context); if (scope) scope.active = false }

function createContext(plugin, runtime, actor = null, host = defaultHost) {
  const grants = new Set(plugin.manifest.permissions || [])
  const userId = actor?.id || null
  const scope = { active: true }
  const log = logger(plugin)
  const active = () => {
    if (actor && !scope.active) throw new PluginError('CONTEXT_EXPIRED', 'This authenticated plugin request has ended')
    if (!runtime.active) throw new PluginError('PLUGIN_DISABLED', 'This plugin lifecycle is no longer active')
  }
  const permission = (name) => {
    active()
    if (runtime.closing && ['events.subscribe', 'jobs.schedule'].includes(name)) throw new PluginError('PLUGIN_DISABLED', 'Cannot register resources while disabling')
    if (!grants.has(name)) throw new PluginError('PERMISSION_DENIED', `Plugin permission ${name} is required`)
  }
  const register = (cleanup) => {
    active()
    if (runtime.closing) throw new PluginError('PLUGIN_DISABLED', 'Cannot register cleanup while disabling')
    if (typeof cleanup !== 'function') throw new PluginError('INVALID_ARGUMENT', 'Cleanup must be a function')
    let disposed = false, pending
    const dispose = () => {
      if (disposed) return pending
      disposed = true
      const index = plugin.cleanups.indexOf(dispose)
      if (index >= 0) plugin.cleanups.splice(index, 1)
      pending = Promise.resolve().then(() => cleanup(createContext(plugin, runtime, null, host)))
      return pending
    }
    plugin.cleanups.push(dispose)
    return dispose
  }
  const execute = (callback, busy) => {
    if (!runtime.active || busy.running) return
    busy.running = true
    runtime.dispatch(async () => {
      if (runtime.active) await callback()
    }).catch(runtime.report).finally(() => { busy.running = false })
  }
  const call = (grant, operation) => track(runtime, (async () => {
    permission(grant)
    try { return json(await operation(), 1048576) }
    catch (error) {
      if (error instanceof PluginError) throw error
      throw new PluginError('INTERNAL_ERROR', 'SDK operation failed')
    }
  })())
  const key = (name) => {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) throw new PluginError('INVALID_ARGUMENT', 'Invalid storage key')
    return name
  }
  const storageChange = async (name, value, remove = false) => {
    permission('storage.write')
    name = key(name)
    const copy = remove ? null : json(value)
    return withRecord(plugin, async (record) => {
      active()
      const storage = { ...record.extraData?.storage }
      if (remove) delete storage[name]
      else storage[name] = copy
      json(storage, 262144)
      await record.update({ extraData: { ...record.extraData, storage } })
      if (plugin.instance !== record) await plugin.instance.reload()
      return null
    }, host)
  }
  const api = {
    library: Object.freeze({
      list: () => call('library.read', () => host.libraries(userId)),
      get: (options = {}) => call('library.read', () => host.getLibrary(object(options).id, userId))
    }),
    items: Object.freeze({
      get: (options = {}) => call('items.read', () => host.getItem(object(options).id, userId)),
      list: (options = {}) => call('items.read', () => host.listItems(pagination(options), userId))
    }),
    metadata: Object.freeze({
      get: (options = {}) => call('metadata.read', () => host.getMetadata(object(options).itemId, userId)),
      update: (options = {}) => call('metadata.write', () => { const { itemId, patch } = object(options); return host.updateMetadata(itemId, object(patch), userId) })
    }),
    progress: Object.freeze({ list: (options = {}) => call('progress.read', () => host.progress(pagination(options), userId)) }),
    storage: Object.freeze({
      get: async (name) => {
        permission('storage.read')
        name = key(name)
        return withRecord(plugin, (record) => { active(); return json(record.extraData?.storage?.[name] ?? null) }, host)
      },
      set: (name, value) => storageChange(name, value),
      remove: (name) => storageChange(name, null, true),
      config: Object.freeze({
        get: async () => { permission('storage.read'); return withRecord(plugin, (record) => { active(); return json(record.config || {}) }, host) },
        set: async (config) => {
          permission('storage.write')
          const copy = object(config)
          return withRecord(plugin, async (record) => {
            active()
            await record.update({ config: copy })
            if (plugin.instance !== record) await plugin.instance.reload()
            return null
          }, host)
        }
      })
    }),
    events: Object.freeze({
      subscribe: (name, callback) => {
        permission('events.subscribe')
        if (typeof callback !== 'function') throw new PluginError('INVALID_ARGUMENT', 'Event callback must be a function')
        const hookId = `plugin-sdk-${plugin.id}-${++runtime.nextResource}`
        let subscribed = true
        const dispose = host.subscribe(name, hookId, (payload, error) => {
          if (error) { runtime.report(error); return }
          if (!runtime.active || !subscribed) return
          runtime.dispatch(async () => { if (runtime.active && subscribed) await callback(json(payload), createContext(plugin, runtime, null, host)) }).catch(runtime.report)
        })
        return register(() => { subscribed = false; return dispose() })
      }
    }),
    jobs: Object.freeze({
      every: (milliseconds, callback) => {
        permission('jobs.schedule')
        if (!Number.isInteger(milliseconds) || milliseconds < 100 || milliseconds > 2147483647 || typeof callback !== 'function') throw new PluginError('INVALID_ARGUMENT', 'Job interval must be 100–2147483647 ms with a callback')
        const busy = { running: false }
        let cancelled = false
        const timer = setInterval(() => execute(() => { if (!cancelled) return callback(createContext(plugin, runtime, null, host)) }, busy), milliseconds)
        return register(() => { cancelled = true; clearInterval(timer) })
      },
      after: (milliseconds, callback) => {
        permission('jobs.schedule')
        if (!Number.isInteger(milliseconds) || milliseconds < 0 || milliseconds > 2147483647 || typeof callback !== 'function') throw new PluginError('INVALID_ARGUMENT', 'Job delay must be 0–2147483647 ms with a callback')
        let cancelled = false
        const timer = setTimeout(() => { dispose(); execute(() => { if (!cancelled) return callback(createContext(plugin, runtime, null, host)) }, { running: false }) }, milliseconds)
        const dispose = register(() => { clearTimeout(timer) })
        return () => { cancelled = true; return dispose() }
      }
    }),
    ui: Object.freeze({
      actions: Object.freeze({ list: () => { permission('ui.actions'); return json(plugin.manifest.extensions || []) } }),
      result: (result) => {
        active()
        const copy = object(result)
        if (typeof copy.message !== 'string' || (copy.details !== undefined && (!Array.isArray(copy.details) || copy.details.some((entry) => typeof entry?.label !== 'string' || typeof entry?.value !== 'string')))) throw new PluginError('INVALID_ARGUMENT', 'UI results require a message and optional string label/value details')
        return copy
      }
    })
  }
  const context = Object.freeze({
    apiVersion: API_VERSION,
    plugin: Object.freeze({ id: plugin.id, name: plugin.manifest.name, version: plugin.manifest.version }),
    user: actor ? Object.freeze({ id: actor.id, type: actor.type }) : null,
    api: Object.freeze(api),
    log,
    errors: Object.freeze({ create: (code, message, details) => {
      if (typeof code !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(code) || typeof message !== 'string') throw new PluginError('INVALID_ARGUMENT', 'Errors require an uppercase code and message')
      return new PluginError(code, message, details === undefined ? undefined : json(details))
    } }),
    lifecycle: Object.freeze({ onCleanup: register }),
    onDispose: register
  })
  scopes.set(context, scope)
  return context
}

module.exports = { API_VERSION, PERMISSIONS, createRuntime, createContext, persist, json, object, aliasContext, revokeContext }
