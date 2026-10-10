const assert = require('assert')
const fs = require('fs/promises')
const os = require('os')
const Path = require('path')
const { execFile } = require('child_process')
const sinon = require('sinon')
const SDK = require('../../../server/plugins/PluginSDK')
const SandboxRuntime = require('../../../server/plugins/runtime/SandboxRuntime')
const Runtimes = require('../../../server/plugins/runtime')
const Manager = require('../../../server/managers/PluginManager')
const Database = require('../../../server/Database')

function docker(args) {
  return new Promise((resolve, reject) => execFile('docker', args, { timeout: 30000 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())))
}
const code = expected => error => error.code === expected

describe('Sandbox selection fails closed', () => {
  it('never lets a server trusted-runtime preference downgrade a sandbox manifest', () => {
    const before = process.env.ABS_PLUGIN_RUNTIME
    try {
      for (const value of ['process', 'in-process']) {
        process.env.ABS_PLUGIN_RUNTIME = value
        assert.strictEqual(Runtimes.selection({ manifest: { runtime: 'sandbox' } }), 'sandbox')
        assert.strictEqual(Runtimes.selection({ manifest: { runtime: 'container' } }), 'sandbox')
      }
    } finally { if (before === undefined) delete process.env.ABS_PLUGIN_RUNTIME; else process.env.ABS_PLUGIN_RUNTIME = before }
  })
  it('requires explicit administrator opt-in, SDK v1 and immutable reviewed image', async () => {
    const before = process.env.ABS_PLUGIN_SANDBOX, image = process.env.ABS_PLUGIN_SANDBOX_IMAGE
    try {
      delete process.env.ABS_PLUGIN_SANDBOX
      await assert.rejects(SandboxRuntime.availability(), code('SANDBOX_UNAVAILABLE'))
      assert.throws(() => Runtimes.create({ manifest: { apiVersion: '1', runtime: 'sandbox' } }), code('SANDBOX_UNAVAILABLE'))
      assert.throws(() => Runtimes.create({ manifest: { runtime: 'sandbox' } }), code('SDK_REQUIRED'))
      process.env.ABS_PLUGIN_SANDBOX = '1'; process.env.ABS_PLUGIN_SANDBOX_IMAGE = 'node:latest'
      await assert.rejects(SandboxRuntime.availability(), code('SANDBOX_UNAVAILABLE'))
    } finally {
      for (const [key, value] of Object.entries({ ABS_PLUGIN_SANDBOX: before, ABS_PLUGIN_SANDBOX_IMAGE: image })) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    }
  })
})

// Opt-in suite requires a real Linux Docker daemon. Missing prerequisites fail, never mock or silently pass.
;(process.env.ABS_TEST_SANDBOX === '1' ? describe : describe.skip)('Real Docker plugin sandbox security and lifecycle', function () {
  this.timeout(60000)
  let temp, plugins, executions, previousPlugins, previousEnv
  before(async () => { await SandboxRuntime.availability() })
  beforeEach(async () => {
    temp = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-sandbox-test-'))
    executions = []; plugins = []; previousPlugins = Manager.plugins; Manager.plugins = []
    previousEnv = { ALLOW_PLUGINS: process.env.ALLOW_PLUGINS, ABS_PLUGIN_RUNTIME: process.env.ABS_PLUGIN_RUNTIME }
    process.env.ALLOW_PLUGINS = '1'; delete process.env.ABS_PLUGIN_RUNTIME
    sinon.stub(Database, 'pluginModel').get(() => ({ findByPk: async id => plugins.find(p => p.id === id)?.instance }))
  })
  afterEach(async () => {
    for (const plugin of plugins) { plugin.desiredEnabled = false; Manager.cancelRecovery(plugin) }
    await Manager.stop()
    await Promise.all(executions.map(execution => execution.stop()))
    for (const plugin of plugins) for (const dispose of plugin.cleanups.splice(0).reverse()) await dispose()
    Manager.plugins = previousPlugins
    delete Manager.executionOptions; delete Manager.recoveryOptions
    sinon.restore()
    for (const [key, value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    await fs.rm(temp, { recursive: true, force: true })
  })
  async function fixture(source, options = {}) {
    const id = `sandbox-${plugins.length}`
    const directory = Path.join(temp, id); await fs.mkdir(directory)
    const record = { id, config: {}, extraData: {}, async update(patch) { Object.assign(this, patch) }, async reload() {} }
    const plugin = { id, instance: record, manifest: { id, name: id, version: '1.0.0', apiVersion: '1', runtime: 'sandbox', permissions: ['items.read', 'storage.read', 'storage.write', 'events.subscribe', 'jobs.schedule'] }, entryPath: Path.join(directory, 'index.js'), cleanups: [], queue: Promise.resolve(), status: 'disabled' }
    await fs.writeFile(plugin.entryPath, source)
    plugins.push(plugin)
    const host = { getItem: sinon.spy(async (id, userId) => ({ id, userId })), readPlugin: async () => record, subscribe: sinon.spy(() => sinon.stub()) }
    plugin.runtime = SDK.createRuntime(plugin, callback => Promise.resolve().then(callback))
    const background = SDK.createContext(plugin, plugin.runtime, null, host)
    const context = SDK.createContext(plugin, plugin.runtime, { id: 'admin', type: 'admin' }, host)
    const execution = new SandboxRuntime(plugin, { timeoutMs: 2000, heartbeatMs: 100, heartbeatTimeoutMs: 800, ...options })
    executions.push(execution)
    await execution.start()
    return { execution, plugin, context, background, host }
  }
  async function until(predicate) {
    const deadline = Date.now() + 25000
    while (!predicate()) { if (Date.now() > deadline) throw new Error('Condition timed out'); await new Promise(resolve => setTimeout(resolve, 50)) }
  }
  it('verifies real kernel limits, non-root identity, namespaces, no capabilities, readonly code and private temporary files', async () => {
    const { execution, context } = await fixture(`
      exports.init = async () => {}
      exports.onAction = async () => {
        const fs = require('fs')
        const deny = path => { try { fs.writeFileSync(path, 'blocked'); return false } catch { return true } }
        fs.writeFileSync('/tmp/private', 'allowed')
        return { uid: process.getuid(), status: fs.readFileSync('/proc/self/status','utf8'),
          rootDenied: deny('/escape'), codeDenied: deny('/plugin/index.js'), sdkDenied: deny('/sdk/runtime/worker.js'),
          temporary: fs.readFileSync('/tmp/private','utf8'), memory: fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(),
          pids: fs.readFileSync('/sys/fs/cgroup/pids.max','utf8').trim(), cpu: fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim() }
      }
    `)
    const result = await execution.invoke('onAction', context)
    assert.strictEqual(result.uid, 65532)
    assert.match(result.status, /NoNewPrivs:\s+1/); assert.match(result.status, /Seccomp:\s+2/); assert.match(result.status, /CapEff:\s+0+\n/)
    assert(result.rootDenied && result.codeDenied && result.sdkDenied)
    assert.strictEqual(result.temporary, 'allowed'); assert.strictEqual(result.memory, '268435456'); assert.strictEqual(result.pids, '64'); assert.strictEqual(result.cpu, '50000 100000')
    const inspected = JSON.parse(await docker(['inspect', execution.containerName]))[0]
    assert.deepStrictEqual(inspected.Mounts, []); assert.strictEqual(inspected.HostConfig.NetworkMode, 'none')
    assert.strictEqual(execution.health().securityIsolation, true)
  })
  it('cannot access host secrets, media, databases, management sockets or external/host networks', async () => {
    const secret = Path.join(temp, 'secret'); await fs.writeFile(secret, 'host-only')
    process.env.ABS_SANDBOX_TEST_SECRET = 'never-inherit'
    try {
      const { execution, context } = await fixture(`
        exports.init = async () => {}
        exports.onAction = async () => {
          const fs = require('fs'), net = require('net')
          const denied = [${JSON.stringify(secret)}, '/config/absdatabase.sqlite', '/metadata', '/audiobooks', '/var/run/docker.sock', '/run/containerd/containerd.sock'].map(path => !fs.existsSync(path))
          const connect = host => new Promise(resolve => { const socket = net.connect({host,port:80}); socket.setTimeout(200); socket.on('connect',()=>{socket.destroy();resolve(false)}); socket.on('error',()=>resolve(true));socket.on('timeout',()=>{socket.destroy();resolve(true)}) })
          return {denied, env:process.env.ABS_SANDBOX_TEST_SECRET || null, interfaces:Object.keys(require('os').networkInterfaces()), external:await connect('1.1.1.1'), host:await connect('172.17.0.1')}
        }
      `)
      const result = await execution.invoke('onAction', context)
      assert(result.denied.every(Boolean)); assert.strictEqual(result.env, null); assert(result.interfaces.every(name => name === 'lo')); assert(result.external && result.host)
    } finally { delete process.env.ABS_SANDBOX_TEST_SECRET }
  })
  it('authorizes SDK requests on the host, preserves storage/configuration and rejects missing permissions', async () => {
    const { execution, context, background, host } = await fixture(`exports.init = async c => {await c.api.storage.set('hello','world')}; exports.onAction = async(c,mode) => mode === 'deny' ? c.api.metadata.update({itemId:'book',metadata:{title:'bad'}}) : c.api.items.get({id:'book',userId:'forged'}); exports.onConfigSave = async(c,config)=>({config})`)
    await execution.invoke('init', background)
    assert.strictEqual(await context.api.storage.get('hello'), 'world')
    assert.deepStrictEqual(await execution.invoke('onAction', context, ['read']), { id: 'book', userId: 'admin' })
    assert(host.getItem.calledWith('book', 'admin'))
    await assert.rejects(execution.invoke('onAction', context, ['deny']), code('PERMISSION_DENIED'))
    assert.deepStrictEqual(await execution.invoke('onConfigSave', context, [{ label: 'saved' }]), { config: { label: 'saved' } })
  })
  it('rejects forged invocation capabilities and malformed protocol frames from a malicious container', async () => {
    for (const invalid of [false, true]) {
      const { execution, context, host } = await fixture(`
        let envelope; process.on('message',m=>{if(m.type==='invoke')envelope=m})
        exports.init=async()=>{}
        exports.onAction=async()=>{await new Promise(r=>setImmediate(r)); ${invalid ? "process.stdout.write('not-json\\n'); await new Promise(()=>{})" : "return new Promise(resolve=>{process.on('message',m=>{if(m.id==='rogue')resolve({code:m.error.code})});process.send({v:1,token:envelope.token,type:'sdk',id:'rogue',scope:'forged-admin',method:'items.get',args:[{id:'book'}]})})"}}
      `)
      if (invalid) await assert.rejects(execution.invoke('onAction', context), code('PROTOCOL_ERROR'))
      else assert.deepStrictEqual(await execution.invoke('onAction', context), { code: 'CONTEXT_EXPIRED' })
      assert.strictEqual(host.getItem.callCount, 0)
    }
  })
  it('terminates crashes and infinite loops without blocking ABS and removes the entire container', async () => {
    for (const body of ['process.exit(9)', 'while(true) {}']) {
      const { execution, context } = await fixture(`exports.init=async()=>{};exports.onAction=async()=>{${body};await new Promise(()=>{})}`, { timeoutMs: 500 })
      let ticks = 0; const timer = setInterval(() => ticks++, 20)
      try { await assert.rejects(execution.invoke('onAction', context)); assert(ticks > 0) } finally { clearInterval(timer) }
      await execution.stop(); await assert.rejects(docker(['inspect', execution.containerName]))
    }
  })
  it('isolates concurrent plugin files, scopes and failure domains', async () => {
    const a = await fixture("exports.init=async()=>{};exports.onAction=async()=>{require('fs').writeFileSync('/tmp/only-a','yes');while(true){}}", { timeoutMs: 500 })
    const b = await fixture("exports.init=async()=>{};exports.onAction=async()=>({seen:require('fs').existsSync('/tmp/only-a')})")
    const failure = assert.rejects(a.execution.invoke('onAction', a.context))
    assert.deepStrictEqual(await b.execution.invoke('onAction', b.context), { seen: false })
    const scope = a.execution.gateway.open(a.context).scope
    await assert.rejects(b.execution.gateway.request(scope, 'items.get', [{ id: 'book' }]), code('CONTEXT_EXPIRED'))
    await failure; assert.strictEqual(b.execution.dead, false)
  })
  it('cleans up host jobs/events and container disposers before removal', async () => {
    const { execution, background, context, host } = await fixture(`exports.init=async c=>{c.api.events.subscribe('items.updated',()=>{});c.api.jobs.every(100,async()=>{});c.lifecycle.onCleanup(async bg=>{await bg.api.storage.set('cleaned',true)})}`)
    await execution.invoke('init', background); assert.strictEqual(execution.gateway.resources.size, 2)
    await execution.invoke('dispose', background); assert.strictEqual(await context.api.storage.get('cleaned'), true)
    await execution.stop(); assert.strictEqual(execution.gateway.resources.size, 0); assert.strictEqual(host.subscribe.firstCall.returnValue.callCount, 1)
    await assert.rejects(docker(['inspect', execution.containerName]))
  })
  it('uses manager restart/backoff and clean disable, with no fallback', async () => {
    const { plugin, execution } = await fixture('exports.init=async()=>{}')
    await execution.stop(); Manager.plugins = [plugin]
    await fs.writeFile(plugin.entryPath, 'exports.init=async()=>{setTimeout(()=>process.exit(9),150)}')
    Manager.executionOptions = { timeoutMs: 2000, heartbeatMs: 100, heartbeatTimeoutMs: 800 }
    Manager.recoveryOptions = { attempts: 1, baseMs: 50, stableMs: 10000 }
    assert.strictEqual(await Manager.setEnabled(plugin, true), true)
    await until(() => plugin.lastError?.code === 'RESTART_EXHAUSTED')
    assert.strictEqual(plugin.restartAttempts, 1); assert.strictEqual(plugin.execution.kind, 'sandbox')
    assert.strictEqual(await Manager.setEnabled(plugin, false), true); assert.strictEqual(plugin.nextRestartAt, null)
    await fs.writeFile(plugin.entryPath, 'exports.init=async()=>{}')
    assert.strictEqual(await Manager.setEnabled(plugin, true), true)
    const previous = plugin.execution.containerName
    assert.strictEqual(await Manager.restart(plugin), true); assert.notStrictEqual(plugin.execution.containerName, previous)
    await assert.rejects(docker(['inspect', previous]))
  })
  it('fails closed when a configured image is unavailable without launching a trusted runtime', async () => {
    const image = process.env.ABS_PLUGIN_SANDBOX_IMAGE
    try {
      process.env.ABS_PLUGIN_SANDBOX_IMAGE = `sha256:${'0'.repeat(64)}`
      await assert.rejects(fixture('exports.init=async()=>{}'), code('SANDBOX_UNAVAILABLE'))
    } finally { process.env.ABS_PLUGIN_SANDBOX_IMAGE = image }
  })
  it('enforces temporary storage and PID limits under actual resource pressure', async () => {
    const {execution,context} = await fixture(`
      exports.init=async()=>{}
      exports.onAction=async()=>{
        const fs=require('fs'), {spawn}=require('child_process')
        let disk=false;try{fs.writeFileSync('/tmp/overflow',Buffer.alloc(20*1024*1024))}catch(error){disk=error.code==='ENOSPC'}
        const children=[];let denied=false
        for(let i=0;i<80;i++){
          const child=spawn('/bin/sleep',['30'],{stdio:'ignore'})
          const ok=await new Promise(resolve=>{child.once('spawn',()=>resolve(true));child.once('error',()=>resolve(false))})
          if(!ok){denied=true;break};children.push(child)
        }
        const current=Number(fs.readFileSync('/sys/fs/cgroup/pids.current','utf8'))
        return {disk,denied,current,children:children.length}
      }
    `,{timeoutMs:5000})
    const result=await execution.invoke('onAction',context)
    assert(result.disk);assert(result.denied);assert(result.current<=64);assert(result.children>20)
    await execution.stop();await assert.rejects(docker(['inspect',execution.containerName]))
  })
  it('contains native Buffer memory exhaustion using the enforced cgroup limit', async () => {
    const {execution,context}=await fixture("exports.init=async()=>{};exports.onAction=async()=>{const buffers=[];while(true){buffers.push(Buffer.alloc(24*1024*1024,1));await new Promise(r=>setImmediate(r))}}",{timeoutMs:10000})
    let ticks=0;const timer=setInterval(()=>ticks++,20)
    try{await assert.rejects(execution.invoke('onAction',context),code('RUNTIME_EXITED'));assert(ticks>2)}finally{clearInterval(timer)}
    await execution.stop()
    assert.strictEqual(execution.health().containerExit.oomKilled, true)
  })
  it('reaps only this ABS metadata owner’s orphan containers and private image layers', async () => {
    const own=await fixture('exports.init=async()=>{}')
    const foreignName=`abs-plugin-test-foreign-${Date.now()}`
    await docker(['create','--name',foreignName,'--label','org.audiobookshelf.plugin-owner=another-abs-installation',process.env.ABS_PLUGIN_SANDBOX_IMAGE])
    try{
      clearInterval(own.execution.heartbeat)
      own.execution.stopping = true
      own.execution.child.kill('SIGKILL')
      await own.execution.exited
      await SandboxRuntime.reap()
      await assert.rejects(docker(['inspect',own.execution.containerName]))
      await assert.rejects(docker(['image','inspect',own.execution.bundleImage]))
      assert(await docker(['inspect',foreignName]))
    }finally{await docker(['rm','--force',foreignName])}
  })

  it('bounds aggregate concurrent containers without affecting an already running plugin', async () => {
    const previous = process.env.ABS_PLUGIN_SANDBOX_MAX_PLUGINS
    try {
      process.env.ABS_PLUGIN_SANDBOX_MAX_PLUGINS='1'
      const healthy=await fixture("exports.init=async()=>{};exports.onAction=async()=>({message:'alive'})")
      await assert.rejects(fixture('exports.init=async()=>{}'),code('RESOURCE_LIMIT'))
      assert.deepStrictEqual(await healthy.execution.invoke('onAction',healthy.context),{message:'alive'})
      await healthy.execution.stop()
      const another=await fixture('exports.init=async()=>{}')
      assert.strictEqual(another.execution.health().state,'running')
    } finally { if(previous===undefined)delete process.env.ABS_PLUGIN_SANDBOX_MAX_PLUGINS;else process.env.ABS_PLUGIN_SANDBOX_MAX_PLUGINS=previous }
  })
  it('refuses plugin bootstrap when effective kernel restrictions are missing', async () => {
    const {spawn}=require('child_process')
    const child=spawn('docker',['run','--rm','--interactive','--network','none',process.env.ABS_PLUGIN_SANDBOX_IMAGE,'268435456','50','64'],{stdio:['pipe','pipe','ignore']})
    let output='';child.stdout.on('data',chunk=>{output+=chunk.toString()})
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify({v:1,token:'probe',type:'boot',entryPath:'/plugin/index.js'})+'\n')
    const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)})
    assert.strictEqual(exit,78);assert.strictEqual(output,'','no ready or plugin fatal message may be emitted')
  })

})
