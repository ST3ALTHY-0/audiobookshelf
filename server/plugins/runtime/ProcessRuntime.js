const { fork } = require('child_process')
const { randomBytes } = require('crypto')
const fs = require('fs/promises')
const fsSync = require('fs')
const os = require('os')
const Path = require('path')
const SDKGateway = require('./SDKGateway')
const { VERSION, copy, validate, remoteError } = require('./Protocol')
const { PluginError, reportError } = require('../PluginError')

class ProcessRuntime {
  constructor(plugin, options = {}) {
    this.plugin = plugin
    this.kind = 'process'
    this.options = { timeoutMs: 10000, heartbeatMs: 1000, heartbeatTimeoutMs: 5000, heapMb: 128, ...options }
    this.pending = new Map()
    this.dead = false
    this.stopping = false
    this.token = randomBytes(32).toString('hex')
    this.nextId = 0
    this.inflightSDK = 0
    this.windowStart = Date.now()
    this.messageCount = 0
    this.healthData = { runtime: this.kind, state: 'starting', securityIsolation: false, protocolVersion: VERSION, pid: null, startedAt: null, lastHeartbeat: null, lastExit: null }
    this.gateway = new SDKGateway((id, payload, background) => this.invoke('callback', background, [id, payload]))
  }
  async start() {
    try {
      this.child = await this.spawnWorker()
      this.healthData.pid = this.child.pid || null
      this.healthData.startedAt = new Date().toISOString()
      this.exited = new Promise(resolve => this.child.once('close', resolve))
      this.child.once('exit', (code, signal) => {
        this.healthData.lastExit = { code, signal, at: new Date().toISOString() }
        if (!this.stopping) this.fail(new PluginError('RUNTIME_EXITED', `Plugin process exited (${signal || code})`))
      })
      this.child.on('error', () => this.fail(new PluginError('RUNTIME_EXITED', 'Unable to launch plugin worker')))
      this.child.on('message', message => this.message(message))
      const ready = new Promise((resolve, reject) => {
        this.ready = { resolve, reject }
        this.readyTimer = setTimeout(() => this.fail(new PluginError('EXECUTION_TIMEOUT', 'Plugin module loading timed out')), this.options.timeoutMs)
      })
      this.send({ type: 'boot', entryPath: this.workerEntry || this.plugin.entryPath })
      const hooks = await ready
      this.healthData.state = 'running'
      this.lastPong = Date.now()
      this.heartbeat = setInterval(() => {
        try {
          if (Date.now() - this.lastPong > this.options.heartbeatTimeoutMs) this.fail(new PluginError('HEARTBEAT_TIMEOUT', 'Plugin worker is unresponsive'))
          else this.send({ type: 'ping' })
        } catch (error) { this.fail(error) }
      }, this.options.heartbeatMs)
      this.heartbeat.unref()
      const exports = {}
      for (const name of hooks) exports[name] = (context, ...args) => this.invoke(name, context, args)
      return exports
    } catch (error) {
      this.fail(error)
      await this.stop()
      throw error
    }
  }
  async spawnWorker() {
    this.directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-plugin-worker-'))
    const limits = process.platform === 'linux' && fsSync.existsSync('/usr/bin/prlimit')
    const nodeArgs = [`--max-old-space-size=${this.options.heapMb}`]
    const execArgv = limits ? ['--core=0:0', '--nofile=128:128', '--fsize=16777216:16777216', '--cpu=300:305', '--', process.execPath, ...nodeArgs] : nodeArgs
    this.healthData.limits = { v8HeapMb: this.options.heapMb, linuxPrlimit: limits, fileDescriptors: limits ? 128 : null, fileBytes: limits ? 16777216 : null, cpuSeconds: limits ? 300 : null, coreDumpBytes: limits ? 0 : null, totalMemoryLimit: false, processTreeLimit: false }
    return fork(Path.join(__dirname, 'worker.js'), [], {
        cwd: this.directory, env: { LANG: 'C.UTF-8', TZ: 'UTC' },
        execPath: limits ? '/usr/bin/prlimit' : process.execPath, execArgv,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'json', detached: process.platform !== 'win32'
      })
  }
  send(message) {
    if (this.dead || !this.child?.connected) throw new PluginError('RUNTIME_EXITED', 'Plugin worker is unavailable')
    const payload = copy({ v: VERSION, token: this.token, ...message })
    this.child.send(payload, error => { if (error && !this.stopping) this.fail(new PluginError('RUNTIME_EXITED', 'Plugin IPC disconnected')) })
  }
  async message(message) {
    if (this.dead) return
    try {
      message = validate(message, this.token)
      if (Date.now() - this.windowStart >= 1000) { this.windowStart = Date.now(); this.messageCount = 0 }
      if (++this.messageCount > 200) throw new PluginError('RESOURCE_LIMIT', 'Plugin IPC message rate exceeded')
      if (message.type === 'ready') {
        if (!this.ready || !Array.isArray(message.hooks) || !message.hooks.includes('init') || message.hooks.some(name => !['init', 'onEnable', 'onDisable', 'shutdown', 'onAction', 'onConfigSave'].includes(name))) throw new PluginError('PROTOCOL_ERROR', 'Invalid worker handshake')
        clearTimeout(this.readyTimer)
        this.ready.resolve(message.hooks); this.ready = null
      } else if (message.type === 'pong') {
        this.lastPong = Date.now()
        this.healthData.lastHeartbeat = new Date().toISOString()
      } else if (message.type === 'result') {
        const request = this.pending.get(message.id)
        if (!request) throw new PluginError('PROTOCOL_ERROR', 'Unknown invocation result')
        this.pending.delete(message.id); clearTimeout(request.timer)
        if (message.error) request.reject(remoteError(message.error))
        else request.resolve(copy(message.data))
      } else if (message.type === 'sdk') {
        if (typeof message.id !== 'string' || message.id.length > 80 || typeof message.scope !== 'string' || typeof message.method !== 'string') throw new PluginError('PROTOCOL_ERROR', 'Invalid SDK request envelope')
        if (++this.inflightSDK > 64) throw new PluginError('RESOURCE_LIMIT', 'Too many in-flight SDK requests')
        try {
          const data = await this.gateway.request(message.scope, message.method, message.args)
          if (!this.dead) this.send({ type: 'sdk-result', id: message.id, data })
        } catch (error) {
          if (!this.dead) this.send({ type: 'sdk-result', id: message.id, error: reportError(error) })
        } finally { this.inflightSDK-- }
      } else if (message.type === 'fatal') throw remoteError(message.error)
      else throw new PluginError('PROTOCOL_ERROR', 'Unknown worker message')
    } catch (error) { this.fail(error) }
  }
  async invoke(method, context, args = []) {
    if (this.dead) throw new PluginError('RUNTIME_EXITED', 'Plugin worker has exited')
    let opened
    if (!context.user) {
      if (!this.background) this.background = this.gateway.open(context)
      opened = this.background
    } else opened = this.gateway.open(context)
    const id = `invoke-${++this.nextId}`
    const info = { ...opened.context, actions: this.plugin.manifest.permissions?.includes('ui.actions') ? this.plugin.manifest.extensions || [] : null }
    try {
      if (this.pending.size >= 64) throw new PluginError('RESOURCE_LIMIT', 'Too many pending plugin invocations')
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => this.fail(new PluginError('EXECUTION_TIMEOUT', `Plugin ${method} exceeded ${this.options.timeoutMs} ms`)), this.options.timeoutMs)
        this.pending.set(id, { resolve, reject, timer })
        try { this.send({ type: 'invoke', id, scope: opened.scope, info, method, args: copy(args, 65536) }) }
        catch (error) { this.pending.delete(id); clearTimeout(timer); reject(error) }
      })
    } finally { if (context.user) this.gateway.revoke(opened.scope) }
  }
  kill() {
    // Our detached POSIX worker leads its own process group; never signal ABS's group.
    if (process.platform !== 'win32' && this.child?.pid) {
      try { process.kill(-this.child.pid, 'SIGKILL') } catch (error) { /* Already exited or group unavailable. */ }
    }
    this.child?.kill('SIGKILL')
  }
  fail(error) {
    if (this.dead) return
    this.dead = true
    this.healthData.state = 'failed'
    this.healthData.error = reportError(error)
    clearInterval(this.heartbeat); clearTimeout(this.readyTimer)
    this.ready?.reject(error); this.ready = null
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error) }
    this.pending.clear()
    this.gateway.close().catch(() => {})
    this.kill()
    if (!this.stopping) this.options.onFailure?.(error)
  }
  async stop() {
    this.stopping = true
    clearInterval(this.heartbeat); clearTimeout(this.readyTimer)
    await this.gateway.close()
    if (!this.dead) this.fail(new PluginError('RUNTIME_STOPPED', 'Plugin worker stopped'))
    this.kill()
    if (this.exited) await this.exited
    if (this.directory) await fs.rm(this.directory, { recursive: true, force: true })
    this.healthData.state = 'stopped'
  }
  health() { return { ...this.healthData } }
}
module.exports = ProcessRuntime
