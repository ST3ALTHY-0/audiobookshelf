const { PluginError } = require('../PluginError')
class InProcessRuntime {
  constructor(plugin) { this.plugin = plugin; this.kind = 'in-process'; this.dead = false }
  async start() {
    const contents = require(this.plugin.entryPath)
    if (typeof contents.init !== 'function') throw new PluginError('INVALID_ARGUMENT', 'Plugin must export init(context)')
    for (const name of ['onEnable', 'onDisable', 'shutdown', 'onAction', 'onConfigSave']) {
      if (contents[name] !== undefined && typeof contents[name] !== 'function') throw new PluginError('INVALID_ARGUMENT', `${name} must be a function`)
    }
    this.contents = contents
    return Object.fromEntries(Object.keys(contents).filter(name => typeof contents[name] === 'function').map(name => [name, (context, ...args) => this.invoke(name, context, args)]))
  }
  async invoke(method, context, args = []) { return this.contents[method]?.(context, ...args) }
  async stop() { this.dead = true }
  health() { return { runtime: this.kind, state: this.dead ? 'stopped' : 'running', securityIsolation: false, limits: null } }
}
module.exports = InProcessRuntime
