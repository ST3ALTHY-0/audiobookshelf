const assert = require('assert')
const fs = require('fs/promises')
const Path = require('path')
const os = require('os')
const sinon = require('sinon')
const SDK = require('../../../server/plugins/PluginSDK')
const SDKGateway = require('../../../server/plugins/runtime/SDKGateway')
const ProcessRuntime = require('../../../server/plugins/runtime/ProcessRuntime')
const Runtimes = require('../../../server/plugins/runtime')
const Protocol = require('../../../server/plugins/runtime/Protocol')
const { PluginError } = require('../../../server/plugins/PluginError')
const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')
const Manager = require('../../../server/managers/PluginManager')

describe('Plugin process runtime and authenticated SDK gateway', function () {
  this.timeout(15000)
  let directory, plugin, sdkRuntime, context, background, host, executions, previousEnv, previousPlugins
  const code = expected => error => error.code === expected
  beforeEach(async () => {
    previousEnv = { ALLOW_PLUGINS: process.env.ALLOW_PLUGINS, ABS_PLUGIN_RUNTIME: process.env.ABS_PLUGIN_RUNTIME, ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS: process.env.ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS }
    process.env.ALLOW_PLUGINS = '1'
    process.env.ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS = '1'
    delete process.env.ABS_PLUGIN_RUNTIME
    previousPlugins = Manager.plugins
    directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-process-test-'))
    executions = []
    const record = { id: 'a5f437c8-8ec1-41d8-a45f-c156853244c9', config: {}, extraData: {}, async update(patch) { Object.assign(this, patch) }, async reload() {} }
    plugin = { id: record.id, instance: record, manifest: { id: record.id, name: 'process-test', version: '1.0.0', apiVersion: '1', runtime: 'process', permissions: ['items.read', 'storage.read', 'storage.write', 'events.subscribe', 'jobs.schedule', 'ui.actions'], extensions: [{ name: 'test', target: 'item.detail.actions', label: 'Test' }] }, cleanups: [], queue: Promise.resolve(), status: 'disabled' }
    host = {
      getItem: sinon.spy(async (id, userId) => { if (userId !== 'admin') throw new PluginError('AUTH_REQUIRED', 'Administrator required'); return { id, title: 'Native item' } }),
      readPlugin: async () => record,
      subscribe: sinon.spy(() => sinon.stub())
    }
    sdkRuntime = SDK.createRuntime(plugin, callback => Promise.resolve().then(callback))
    plugin.runtime = sdkRuntime
    context = SDK.createContext(plugin, sdkRuntime, { id: 'admin', type: 'admin' }, host)
    background = SDK.createContext(plugin, sdkRuntime, null, host)
    sinon.stub(Database, 'pluginModel').get(() => ({ findByPk: async () => record }))
  })
  afterEach(async () => {
    plugin.desiredEnabled = false
    Manager.cancelRecovery(plugin)
    await Manager.stop()
    await Promise.all(executions.map(execution => execution.stop()))
    for (const dispose of plugin.cleanups.splice(0).reverse()) await dispose()
    sdkRuntime.active = false
    Manager.plugins = previousPlugins
    delete Manager.executionOptions; delete Manager.recoveryOptions
    for (const [name, value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    sinon.restore()
    await fs.rm(directory, { recursive: true, force: true })
  })
  async function fixture(source, options = {}) {
    plugin.entryPath = Path.join(directory, `${executions.length}-plugin.js`)
    await fs.writeFile(plugin.entryPath, source)
    const execution = new ProcessRuntime(plugin, { timeoutMs: 1000, heartbeatMs: 100, heartbeatTimeoutMs: 600, ...options })
    executions.push(execution)
    await execution.start()
    return execution
  }
  async function until(predicate) {
    const deadline = Date.now() + 7000
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('Condition timed out')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
  it('runs SDK initialization/actions/configuration without inheriting environment, credentials or internals', async () => {
    process.env.ABS_PROCESS_TEST_SECRET = 'must-not-inherit'
    try {
      const execution = await fixture(`
        exports.init = async c => { await c.api.storage.set('initialized', true); c.log.info('Worker initialized') }
        exports.onAction = async (c, name, target, data) => ({
          item: await c.api.items.get({id: data.id, userId: 'forged'}),
          user: c.user, secret: process.env.ABS_PROCESS_TEST_SECRET || null,
          internal: !!c.Database, pid: process.pid, frozen: Object.isFrozen(c.api), cwd: process.cwd(),
          limits: process.platform === 'linux' ? require('fs').readFileSync('/proc/self/limits', 'utf8') : null
        })
        exports.onConfigSave = async (c, config) => ({config: {label: config.label.trim()}})
      `)
      await execution.invoke('init', background)
      const result = await execution.invoke('onAction', context, ['test', 'item.detail.actions', { id: 'book' }])
      assert.strictEqual(result.item.title, 'Native item')
      assert(host.getItem.calledWith('book', 'admin'))
      assert.strictEqual(result.secret, null)
      assert.strictEqual(result.internal, false)
      assert.strictEqual(result.frozen, true)
      assert.notStrictEqual(result.pid, process.pid)
      assert.strictEqual(result.cwd, execution.directory)
      assert.strictEqual(await context.api.storage.get('initialized'), true)
      assert.deepStrictEqual(await execution.invoke('onConfigSave', context, [{ label: '  trim  ' }]), { config: { label: 'trim' } })
      assert.strictEqual(execution.health().protocolVersion, 1)
      assert.strictEqual(execution.health().limits.totalMemoryLimit, false)
      if (execution.health().limits.linuxPrlimit) {
        assert.match(result.limits, /Max open files\s+128\s+128/)
        assert.match(result.limits, /Max cpu time\s+300\s+305/)
        assert.match(result.limits, /Max file size\s+16777216\s+16777216/)
        assert.match(result.limits, /Max core file size\s+0\s+0/)
      }
    } finally { delete process.env.ABS_PROCESS_TEST_SECRET }
  })
  it('denies unknown methods, missing grants, forged/expired scopes and invalid arguments', async () => {
    const gateway = new SDKGateway(async () => {})
    const opened = gateway.open(context)
    await assert.rejects(gateway.request('forged', 'items.get', [{ id: 'book' }]), code('CONTEXT_EXPIRED'))
    await assert.rejects(gateway.request(opened.scope, 'Database.models.user.findAll', []), code('PERMISSION_DENIED'))
    await assert.rejects(gateway.request(opened.scope, 'metadata.get', [{ itemId: 'book' }]), code('PERMISSION_DENIED'))
    await assert.rejects(gateway.request(opened.scope, 'items.get', []), code('INVALID_ARGUMENT'))
    await assert.rejects(gateway.request(opened.scope, 'storage.set', ['x', 'x'.repeat(65537)]), code('INVALID_ARGUMENT'))
    gateway.revoke(opened.scope)
    await assert.rejects(gateway.request(opened.scope, 'items.get', [{ id: 'book' }]), code('CONTEXT_EXPIRED'))
    await gateway.close()
    assert.throws(() => Protocol.validate({ v: 2, token: 'token', type: 'sdk' }, 'token'), code('PROTOCOL_ERROR'))
    assert.throws(() => Protocol.validate({ v: 1, token: 'other', type: 'sdk' }, 'token'), code('PROTOCOL_ERROR'))
  })
  it('reports SDK denial and structured plugin errors through the real worker', async () => {
    const execution = await fixture(`exports.init = async () => {}; exports.onAction = async c => { await c.api.metadata.get({itemId:'book'}) }`)
    await execution.invoke('init', background)
    await assert.rejects(execution.invoke('onAction', context), code('PERMISSION_DENIED'))
    assert.strictEqual(execution.dead, false)
    await assert.rejects(execution.invoke('onAction', background), code('PERMISSION_DENIED'))
  })
  it('contains process crashes and unexpected clean exits', async () => {
    for (const body of ["process.exit(7)", "process.exit(0)", "throw new Error('uncaught crash')"]) {
      const execution = await fixture(`exports.init = async () => {}; exports.onAction = async () => { setImmediate(() => { ${body} }); await new Promise(() => {}) }`)
      await execution.invoke('init', background)
      await assert.rejects(execution.invoke('onAction', context), code('RUNTIME_EXITED'))
      assert.strictEqual(execution.dead, true)
      await execution.stop()
      assert(execution.health().lastExit)
    }
  })
  it('handles IPC disconnect before process exit without an uncaught heartbeat exception', async () => {
    const execution = await fixture(`
      exports.init = async () => {}
      exports.onAction = async () => {
        process.removeAllListeners('disconnect')
        process.disconnect()
        await new Promise(() => {})
      }
    `)
    await assert.rejects(execution.invoke('onAction', context), code('RUNTIME_EXITED'))
    assert.strictEqual(execution.dead, true)
    await execution.stop()
  })
  it('kills infinite loops during module loading, initialization and actions without blocking ABS', async () => {
    for (const source of [
      'while(true) {}',
      'exports.init = () => { while(true) {} }',
      'exports.init = async () => {}; exports.onAction = () => { while(true) {} }'
    ]) {
      let ticks = 0
      const timer = setInterval(() => ticks++, 20)
      try {
        if (source.startsWith('while')) await assert.rejects(fixture(source, { timeoutMs: 250 }), code('EXECUTION_TIMEOUT'))
        else {
          const execution = await fixture(source, { timeoutMs: 250 })
          const method = source.includes('onAction') ? 'onAction' : 'init'
          await assert.rejects(execution.invoke(method, method === 'init' ? background : context), code('EXECUTION_TIMEOUT'))
          assert.strictEqual(execution.dead, true)
          await execution.stop()
        }
        assert(ticks > 3, 'ABS event loop must remain responsive')
      } finally { clearInterval(timer) }
    }
  })
  it('detects a worker that blocks while idle using heartbeat supervision', async () => {
    const execution = await fixture('exports.init = async () => { setTimeout(() => { while(true) {} }, 50) }', { heartbeatMs: 50, heartbeatTimeoutMs: 200 })
    await execution.invoke('init', background)
    await until(() => execution.dead)
    assert.strictEqual(execution.health().error.code, 'HEARTBEAT_TIMEOUT')
  })
  it('cleans up server-managed events/jobs and child disposers on shutdown', async () => {
    const execution = await fixture(`
      exports.init = async c => {
        c.api.events.subscribe('items.updated', async (event, bg) => { await bg.api.storage.set('event', event.itemId) })
        c.api.jobs.every(100, async bg => { await bg.api.storage.set('tick', true) })
        c.lifecycle.onCleanup(async bg => { await bg.api.storage.set('disposed', true) })
      }
    `)
    await execution.invoke('init', background)
    assert.strictEqual(execution.gateway.resources.size, 2)
    assert.strictEqual(host.subscribe.callCount, 1)
    host.subscribe.firstCall.args[2]({ itemId: 'event-book', libraryId: 'library' })
    await until(() => plugin.instance.extraData.storage?.event === 'event-book')
    await until(() => plugin.instance.extraData.storage?.tick === true)
    await execution.invoke('dispose', background)
    assert.strictEqual(await context.api.storage.get('disposed'), true)
    let fullyDisposed = false
    host.subscribe.firstCall.returnValue.callsFake(async () => { await new Promise(resolve => setTimeout(resolve, 20)); fullyDisposed = true })
    const closing = execution.gateway.close()
    await execution.stop()
    assert.strictEqual(fullyDisposed, true, 'Stop must await an already-running asynchronous gateway cleanup')
    await closing
    assert.strictEqual(execution.gateway.resources.size, 0)
    assert.strictEqual(execution.gateway.scopes.size, 0)
    assert.strictEqual(host.subscribe.firstCall.returnValue.callCount, 1)
    assert.strictEqual(execution.health().state, 'stopped')
    await assert.rejects(fs.access(execution.directory))
  })
  it('runs concurrent plugins independently while a different worker loops', async () => {
    const looping = await fixture('exports.init = async () => {}; exports.onAction = () => { while(true) {} }', { timeoutMs: 300 })
    const healthy = await fixture('exports.init = async () => {}; exports.onAction = async () => ({message:"alive"})')
    const failed = assert.rejects(looping.invoke('onAction', context), code('EXECUTION_TIMEOUT'))
    assert.deepStrictEqual(await healthy.invoke('onAction', context), { message: 'alive' })
    await failed
    assert.strictEqual(healthy.dead, false)
  })
  it('refuses unapproved process execution, legacy RPC and unimplemented containers', () => {
    delete process.env.ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS
    assert.throws(() => Runtimes.create(plugin), code('TRUST_REQUIRED'))
    process.env.ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS = '1'
    assert.throws(() => Runtimes.create({ ...plugin, manifest: { ...plugin.manifest, apiVersion: undefined } }), code('SDK_REQUIRED'))
    assert.throws(() => Runtimes.create({ ...plugin, manifest: { ...plugin.manifest, runtime: 'container' } }), code('SANDBOX_UNAVAILABLE'))
    assert.strictEqual(Runtimes.selection({ manifest: {} }), 'in-process')
    process.env.ABS_PLUGIN_RUNTIME = 'process'
    assert.strictEqual(Runtimes.selection({ manifest: { runtime: 'in-process' } }), 'process')
    assert.throws(() => Runtimes.create({ ...plugin, manifest: { ...plugin.manifest, apiVersion: undefined, runtime: 'in-process' } }), code('SDK_REQUIRED'))
  })
  it('performs no discovery or worker launch when plugins are globally disabled', async () => {
    delete process.env.ALLOW_PLUGINS
    const discovery = sinon.spy(Manager, 'loadPlugins')
    await Manager.init()
    assert.strictEqual(discovery.callCount, 0)
    assert.strictEqual((await Manager.setEnabled(plugin, true)).code, 'FEATURE_DISABLED')
    assert.strictEqual(plugin.execution, undefined)
  })
  it('recovers with exponential backoff, exhausts its budget and cancels restart on disable', async () => {
    plugin.entryPath = Path.join(directory, 'crash.js')
    await fs.writeFile(plugin.entryPath, 'exports.init = async () => { setTimeout(() => process.exit(9), 150) }')
    Manager.plugins = [plugin]
    Manager.executionOptions = { timeoutMs: 1000, heartbeatMs: 50, heartbeatTimeoutMs: 500 }
    Manager.recoveryOptions = { attempts: 2, baseMs: 40, maxMs: 1000, stableMs: 10000 }
    const logs = sinon.spy(Logger, 'warn')
    assert.strictEqual(await Manager.setEnabled(plugin, true), true)
    await until(() => plugin.nextRestartAt !== null && plugin.restartAttempts === 1)
    assert(plugin.nextRestartAt)
    await until(() => plugin.lastError?.code === 'RESTART_EXHAUSTED')
    assert.strictEqual(plugin.restartAttempts, 2)
    assert.deepStrictEqual(logs.getCalls().filter(call => call.args[0].includes('Scheduling worker restart')).map(call => call.args[1].delayMs), [40, 80])
    assert.strictEqual(plugin.execution.dead, true)
    assert.strictEqual(await Manager.setEnabled(plugin, false), true)
    assert.strictEqual(plugin.nextRestartAt, null)
    assert.strictEqual(plugin.desiredEnabled, false)
    // Disable while recovery is pending must prevent another worker.
    assert.strictEqual(await Manager.setEnabled(plugin, true), true)
    await until(() => !!plugin.nextRestartAt)
    const stopped = plugin.execution
    assert.strictEqual(await Manager.setEnabled(plugin, false), true)
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.strictEqual(plugin.execution, stopped)
    assert.strictEqual(plugin.status, 'disabled')
  })
  it('kills an unresponsive shutdown and allows a clean subsequent activation', async () => {
    plugin.entryPath = Path.join(directory, 'blocked-shutdown.js')
    await fs.writeFile(plugin.entryPath, 'exports.init = async () => {}; exports.onDisable = () => { while(true) {} }')
    Manager.plugins = [plugin]
    Manager.executionOptions = { timeoutMs: 250, heartbeatMs: 100, heartbeatTimeoutMs: 1000 }
    assert.strictEqual(await Manager.setEnabled(plugin, true), true)
    const old = plugin.execution
    assert.strictEqual(await Manager.setEnabled(plugin, false), true)
    assert.strictEqual(old.dead, true)
    assert.strictEqual(old.health().error.code, 'EXECUTION_TIMEOUT')
    assert.strictEqual(plugin.cleanups.length, 0)
    assert.strictEqual(await Manager.setEnabled(plugin, true), true)
    assert.notStrictEqual(plugin.execution, old)
  })
  it('rejects forged scope requests sent directly over the worker IPC channel', async () => {
    const execution = await fixture(`
      let envelope
      process.on('message', message => { if (message.type === 'invoke') envelope = message })
      exports.init = async () => {}
      exports.onAction = async () => {
        await new Promise(resolve => setImmediate(resolve))
        return await new Promise(resolve => {
          const receive = message => {
            if (message.type === 'sdk-result' && message.id === 'rogue') {
              process.off('message', receive)
              resolve({code: message.error.code})
            }
          }
          process.on('message', receive)
          process.send({v: 1, token: envelope.token, type: 'sdk', id: 'rogue', scope: 'forged-admin', method: 'items.get', args: [{id:'book', userId:'admin'}]})
        })
      }
    `)
    assert.deepStrictEqual(await execution.invoke('onAction', context), { code: 'CONTEXT_EXPIRED' })
    assert.strictEqual(host.getItem.callCount, 0)
  })
  it('terminates invalid-protocol and IPC-flooding workers without affecting ABS', async () => {
    for (const body of [
      "process.send({v:99,token:envelope.token,type:'pong'})",
      "for(let i=0;i<250;i++) process.send({v:1,token:envelope.token,type:'pong'})"
    ]) {
      const execution = await fixture(`
        let envelope
        process.on('message', message => { if (message.type === 'invoke') envelope = message })
        exports.init = async () => {}
        exports.onAction = async () => { await new Promise(resolve => setImmediate(resolve)); ${body}; await new Promise(() => {}) }
      `)
      await assert.rejects(execution.invoke('onAction', context), code(body.includes('99') ? 'PROTOCOL_ERROR' : 'RESOURCE_LIMIT'))
      assert.strictEqual(execution.dead, true)
    }
  })
  it('persists enabled intent when initialization succeeds on an automatic retry', async () => {
    plugin.entryPath = Path.join(directory, 'retry-init.js')
    const marker = Path.join(directory, 'attempted')
    await fs.writeFile(plugin.entryPath, `
      const fs = require('fs')
      exports.init = async () => {
        if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, 'yes'); process.exit(4) }
      }
    `)
    Manager.plugins = [plugin]
    Manager.recoveryOptions = { attempts: 2, baseMs: 40, stableMs: 10000 }
    assert.strictEqual((await Manager.setEnabled(plugin, true)).code, 'RUNTIME_EXITED')
    await until(() => plugin.status === 'enabled')
    assert.strictEqual(plugin.instance.extraData.enabled, true)
  })
  it('bounds the parent background queue and cancels a failed worker backlog', async () => {
    plugin.entryPath = Path.join(directory, 'queue.js')
    await fs.writeFile(plugin.entryPath, 'exports.init = async () => {}')
    Manager.plugins = [plugin]
    assert.strictEqual(await Manager.setEnabled(plugin, true), true)
    const old = plugin.execution
    const queued = Array.from({ length: 129 }, () => plugin.runtime.dispatch(async () => {}))
    plugin.desiredEnabled = false
    const results = await Promise.allSettled(queued)
    assert.strictEqual(results[128].reason.code, 'RESOURCE_LIMIT')
    assert.strictEqual(old.dead, true)
    await plugin.queue
    assert.strictEqual(old.gateway.resources.size, 0)
  })
  it('allows retained resource disposers after an authenticated action scope expires', async () => {
    const execution = await fixture(`
      let dispose
      exports.init = async () => {}
      exports.onAction = async c => {
        if (!dispose) { dispose = c.api.events.subscribe('items.updated', () => {}); return {message:'registered'} }
        await dispose()
        return {message:'disposed'}
      }
    `)
    await execution.invoke('init', background)
    assert.deepStrictEqual(await execution.invoke('onAction', context), { message: 'registered' })
    assert.strictEqual(execution.gateway.resources.size, 1)
    assert.deepStrictEqual(await execution.invoke('onAction', context), { message: 'disposed' })
    assert.strictEqual(execution.gateway.resources.size, 0)
  })
  it('restarts a healthy plugin explicitly and changes its worker PID', async () => {
    plugin.entryPath = Path.join(directory, 'normal.js')
    await fs.writeFile(plugin.entryPath, 'exports.init = async () => {}; exports.onAction = async () => ({message:"running"})')
    Manager.plugins = [plugin]
    assert.strictEqual(await Manager.setEnabled(plugin, true), true)
    const pid = plugin.execution.health().pid
    assert.strictEqual(await Manager.restart(plugin), true)
    assert.notStrictEqual(plugin.execution.health().pid, pid)
    assert.strictEqual(plugin.status, 'enabled')
  })
})
