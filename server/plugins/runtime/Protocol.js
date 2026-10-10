const { PluginError } = require('../PluginError')
const VERSION = 1
const MAX_BYTES = 1048576
function copy(value, maxBytes = MAX_BYTES) {
  const seen = new Set()
  function visit(entry, depth = 0) {
    if (depth > 16) throw new PluginError('INVALID_ARGUMENT', 'IPC nesting limit exceeded')
    if (entry === null || typeof entry === 'string' || typeof entry === 'boolean' || (typeof entry === 'number' && Number.isFinite(entry))) return
    if (!entry || typeof entry !== 'object' || seen.has(entry)) throw new PluginError('INVALID_ARGUMENT', 'IPC requires finite, acyclic JSON')
    if (!Array.isArray(entry) && ![Object.prototype, null].includes(Object.getPrototypeOf(entry))) throw new PluginError('INVALID_ARGUMENT', 'IPC requires plain JSON')
    seen.add(entry)
    for (const child of Object.values(entry)) visit(child, depth + 1)
    seen.delete(entry)
  }
  visit(value)
  const serialized = JSON.stringify(value)
  if (Buffer.byteLength(serialized) > maxBytes) throw new PluginError('INVALID_ARGUMENT', 'IPC message exceeds size limit')
  return JSON.parse(serialized)
}
function validate(message, token) {
  const data = copy(message)
  if (!data || data.v !== VERSION || data.token !== token || typeof data.type !== 'string') throw new PluginError('PROTOCOL_ERROR', 'Invalid IPC version or channel authentication')
  return data
}
function remoteError(report) { return new PluginError(report?.code || 'PLUGIN_FAILED', report?.error || 'Plugin request failed', report?.details) }
module.exports = { VERSION, MAX_BYTES, copy, validate, remoteError }
