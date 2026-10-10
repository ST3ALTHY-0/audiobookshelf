const InProcessRuntime = require('./InProcessRuntime')
const SandboxRuntime = require('./SandboxRuntime')
const ProcessRuntime = require('./ProcessRuntime')
const { PluginError } = require('../PluginError')
// Administrator policy wins over a manifest: plugins cannot downgrade a process-only deployment.
function selection(plugin) {
  const requested = plugin.manifest.runtime
  if (['sandbox', 'container'].includes(requested)) return 'sandbox'
  const configured = process.env.ABS_PLUGIN_RUNTIME
  return configured === 'container' ? 'sandbox' : configured || requested || 'in-process'
}
function setting(name, fallback, min, max) {
  const value = process.env[name] === undefined ? fallback : Number(process.env[name])
  if (!Number.isInteger(value) || value < min || value > max) throw new PluginError('INVALID_ARGUMENT', `Invalid administrator runtime setting ${name}`)
  return value
}
function create(plugin, options = {}) {
  const kind = selection(plugin)
  if (kind === 'in-process') return new InProcessRuntime(plugin)
  if (kind === 'sandbox') {
    if (plugin.manifest.apiVersion !== '1') throw new PluginError('SDK_REQUIRED', 'Sandbox requires SDK v1')
    return new SandboxRuntime(plugin, { timeoutMs: setting('ABS_PLUGIN_EXECUTION_TIMEOUT_MS', 10000, 100, 60000), ...options })
  }
  if (kind !== 'process') throw new PluginError('INVALID_ARGUMENT', 'Unknown plugin runtime')
  if (plugin.manifest.apiVersion !== '1') throw new PluginError('SDK_REQUIRED', 'Process runtime requires apiVersion "1"; legacy plugins require trusted in-process execution')
  if (process.env.ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS !== '1') throw new PluginError('TRUST_REQUIRED', 'Same-user subprocesses are not a sandbox. Administrator must set ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS=1 for reviewed, trusted code')
  if (process.pkg) throw new PluginError('RUNTIME_UNAVAILABLE', 'Process runtime requires an unpackaged Node.js server distribution')
  return new ProcessRuntime(plugin, {
    timeoutMs: setting('ABS_PLUGIN_EXECUTION_TIMEOUT_MS', 10000, 100, 60000),
    heapMb: setting('ABS_PLUGIN_HEAP_MB', 128, 32, 512),
    ...options
  })
}
async function sandboxStatus() {
  if (process.env.ABS_PLUGIN_SANDBOX !== '1') return { available: false, code: 'SANDBOX_UNAVAILABLE', error: 'Optional sandbox backend is not configured' }
  try { return await SandboxRuntime.availability() }
  catch (error) { return { available: false, code: 'SANDBOX_UNAVAILABLE', error: error.message } }
}
module.exports = { create, selection, sandboxStatus }
