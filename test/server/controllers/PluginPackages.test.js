const assert = require('assert')
const fs = require('fs/promises')
const Path = require('path')
const os = require('os')
const express = require('express')
const { Sequelize } = require('sequelize')
const Database = require('../../../server/Database')
const Model = require('../../../server/models/Plugin')
const Manager = require('../../../server/managers/PluginManager')
const Archive = require('../../../server/plugins/PluginArchive')
const ApiRouter = require('../../../server/routers/ApiRouter')
const zip = require('../../fixtures/pluginZip')

// Actual router, filesystem journal, native Plugin model and both execution backends.
describe('Administrator plugin ZIP packages', function () {
  this.timeout(15000)
  let temp, db, server, base, previousDb, previousMetadata, previousEnv
  const id = '0f1deab7-f068-4b03-a7c7-cb2e7d2db727'
  const admin = { id: 'package-admin', type: 'admin', isAdminOrUp: true }
  const manifest = (version = '1.0.0', patch = {}) => ({ id, name: 'package-test', version, apiVersion: '1', permissions: ['storage.read', 'storage.write'], ...patch })
  const source = `exports.init = async c => { c.lifecycle.onCleanup(async bg => { await bg.api.storage.set('disposed', true) }) }; exports.onConfigSave = async (c, config) => ({config})`
  function bundle(version = '1.0.0', options = {}) {
    const data = manifest(version, options.manifest || {})
    return zip([{ name: 'manifest.json', data: JSON.stringify(data) }, { name: 'index.js', data: options.source || source }, ...(options.entries || [])])
  }
  async function request(path, method = 'GET', body, role = 'admin', binary = false) {
    const response = await global.fetch(`${base}/api/plugins${path}`, { method, headers: { 'content-type': binary ? 'application/zip' : 'application/json', 'x-test-role': role }, body: body === undefined ? undefined : binary ? body : JSON.stringify(body) })
    const text = await response.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: response.status, data }
  }
  async function inspect(buffer = bundle(), update = false) {
    const result = await request(`/packages/inspect${update ? `?updateId=${id}` : ''}`, 'POST', buffer, 'admin', true)
    assert.strictEqual(result.status, 200, JSON.stringify(result.data))
    return result.data
  }
  async function commit(review, options = {}) {
    return request(`/packages/${review.token}/commit`, 'POST', { trusted: true, approvedPermissions: review.requestedPermissions, ...options })
  }
  async function install(options = {}) {
    const review = await inspect(bundle('1.0.0', options))
    const result = await commit(review)
    assert.strictEqual(result.status, 200, JSON.stringify(result.data))
    return Manager.getPluginDataById(id)
  }
  before(async () => {
    previousDb = Database.sequelize; previousMetadata = global.MetadataPath
    previousEnv = { ALLOW_PLUGINS: process.env.ALLOW_PLUGINS, ABS_PLUGIN_RUNTIME: process.env.ABS_PLUGIN_RUNTIME, ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS: process.env.ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS, DEV_PLUGINS_PATH: process.env.DEV_PLUGINS_PATH }
    delete process.env.DEV_PLUGINS_PATH; delete process.env.ABS_PLUGIN_RUNTIME
    process.env.ALLOW_PLUGINS = '1'; process.env.ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS = '1'
    temp = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-package-test-'))
    global.MetadataPath = temp
    db = new Sequelize({ dialect: 'sqlite', storage: Path.join(temp, 'database.sqlite'), logging: false })
    Model.init(db); await db.sync(); Database.sequelize = db
    const app = express()
    app.use(express.json())
    app.use((req, res, next) => { req.user = req.headers['x-test-role'] === 'admin' ? admin : req.headers['x-test-role'] === 'other-admin' ? { ...admin, id: 'other-admin' } : { id: 'reader', type: 'user', isAdminOrUp: false }; next() })
    app.use('/api', new ApiRouter({
      auth: {
        authRateLimiter: (req, res, next) => next(),
        passwordChangeRateLimiter: (req, res, next) => next()
      },
      apiCacheManager: { middleware: (req, res, next) => next() }
    }).router)
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
    base = `http://127.0.0.1:${server.address().port}`
  })
  beforeEach(async () => {
    await Manager.stop(); Manager.plugins = []
    await Model.destroy({ where: {} })
    await fs.rm(Path.join(temp, 'plugins'), { recursive: true, force: true })
    await fs.rm(Path.join(temp, '.plugin-packages'), { recursive: true, force: true })
    await Manager.init()
  })
  after(async () => {
    await new Promise(resolve => server.close(resolve))
    await Manager.stop(); Manager.plugins = []
    Database.sequelize = previousDb; global.MetadataPath = previousMetadata
    for (const [name, value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    await db.close(); await fs.rm(temp, { recursive: true, force: true })
  })
  it('inspects and installs a valid ZIP without executing code; requires explicit trust and stays disabled', async () => {
    const review = await inspect(bundle('1.0.0', { source: "throw new Error('Must not execute during inspection or installation')" }))
    assert.strictEqual(await Model.count(), 0)
    assert.strictEqual((await commit(review, { trusted: false })).data.code, 'TRUST_REQUIRED')
    assert.strictEqual((await commit(review, { approvedPermissions: [] })).data.code, 'TRUST_REQUIRED')
    assert.strictEqual((await commit(review)).status, 200)
    const plugin = Manager.getPluginDataById(id)
    assert.strictEqual(plugin.status, 'disabled')
    assert(!require.cache[plugin.entryPath])
    assert.strictEqual((await Model.findByPk(id)).extraData.enabled, false)
    assert.strictEqual((await request(`/${id}/enabled`, 'POST', { enabled: true })).status, 400)
    assert.strictEqual(plugin.error, 'Must not execute during inspection or installation')
  })
  it('accepts deflated ZIPs with data descriptors and a single wrapper folder', async () => {
    const review = await inspect(zip([{ name: 'package-test/manifest.json', data: JSON.stringify(manifest()), method: 8, flags: 8 }, { name: 'package-test/index.js', data: source, method: 8, flags: 8 }]))
    assert.strictEqual((await commit(review)).status, 200)
    assert(await fs.readFile(Path.join(temp, 'plugins/package-test/index.js'), 'utf8'))
  })
  it('rejects malformed manifests, invalid APIs, versions, IDs, unsafe names and missing entrypoints', async () => {
    for (const patch of [{ id: 'bad' }, { apiVersion: '999' }, { version: 'no' }, { name: '../escape' }, { permissions: ['root'] }, { permissions: ['storage.read', 'storage.read'] }]) {
      const result = await request('/packages/inspect', 'POST', bundle('1.0.0', { manifest: patch }), 'admin', true)
      assert.strictEqual(result.status, 400, JSON.stringify(patch))
    }
    for (const data of [zip([{ name: 'manifest.json', data: '{bad' }]), zip([{ name: 'manifest.json', data: JSON.stringify(manifest()) }]), Buffer.from('not zip')]) assert.strictEqual((await request('/packages/inspect', 'POST', data, 'admin', true)).status, 400)
    assert.strictEqual(await Model.count(), 0)
  })
  it('rejects traversal, absolute paths, backslashes, drive paths, symlinks and device entries', async () => {
    const attacks = [
      { name: '../escape.js' }, { name: '/escape.js' }, { name: 'a/../../escape' }, { name: 'a\\escape' }, { name: 'C:/escape' }, { name: 'a/./escape' }, { name: 'CON.js' },
      { name: 'link', attr: 0xa1ff0000, data: '../outside' }, { name: 'device', attr: 0x21ff0000 }
    ]
    for (const entry of attacks) assert.strictEqual((await request('/packages/inspect', 'POST', bundle('1.0.0', { entries: [entry] }), 'admin', true)).status, 400, entry.name)
    assert.strictEqual(await Model.count(), 0)
    assert.strictEqual((await fs.readdir(Path.join(temp, '.plugin-packages/staging'))).length, 0)
  })
  it('rejects duplicate paths, file/directory collisions, encryption and corrupt CRCs', async () => {
    const attacks = [ [{ name: 'INDEX.js', data: source }], [{ name: 'a', data: 'file' }, { name: 'a/b', data: 'child' }], [{ name: 'encrypted', flags: 1, data: 'secret' }], [{ name: 'corrupt', corruptCRC: true, data: 'abc' }] ]
    for (const entries of attacks) assert.strictEqual((await request('/packages/inspect', 'POST', bundle('1.0.0', { entries }), 'admin', true)).status, 400)
  })
  it('enforces uploaded, declared, entry-count, ratio and actual inflated extraction limits', async () => {
    const oversized = await request('/packages/inspect', 'POST', Buffer.alloc(Archive.LIMITS.archive + 1), 'admin', true)
    assert.strictEqual(oversized.status, 413)
    for (const entries of [ [{ name: 'large', data: 'x', declaredSize: Archive.LIMITS.file + 1 }], Array.from({ length: 513 }, (_, i) => ({ name: `file-${i}`, data: '' })), [{ name: 'bomb', data: 'x'.repeat(100000), method: 8 }] ]) assert.strictEqual((await request('/packages/inspect', 'POST', zip(entries), 'admin', true)).status, 413)
    const oversizedTotal = zip(Array.from({ length: 5 }, (_, i) => ({ name: `large-${i}`, data: 'x'.repeat(50000), declaredSize: 7 * 1024 * 1024 })))
    assert.strictEqual((await request('/packages/inspect', 'POST', oversizedTotal, 'admin', true)).status, 413)
    assert.strictEqual((await request('/packages/inspect', 'POST', bundle('1.0.0', { entries: [{ name: 'lying', data: 'x'.repeat(1000), method: 8, declaredSize: 10 }] }), 'admin', true)).status, 413)
  })
  it('rejects ordinary users and every package route when plugins are globally disabled', async () => {
    const routes = [['/packages/inspect', 'POST', bundle(), true], ['/packages/fake/commit', 'POST', {}], ['/packages/fake', 'DELETE'], [`/${id}`, 'DELETE', { retainConfig: false }]]
    for (const [path, method, body, binary] of routes) {
      assert.strictEqual((await request(path, method, body, 'user', binary)).status, 403)
      process.env.ALLOW_PLUGINS = '0'
      assert.strictEqual((await request(path, method, body, 'admin', binary)).status, 404)
      process.env.ALLOW_PLUGINS = '1'
    }
    assert.strictEqual((await fs.readdir(Path.join(temp, '.plugin-packages/staging'))).length, 0)
  })
  it('binds staged approvals to the administrator and rejects expired or changed packages', async () => {
    const review = await inspect()
    assert.strictEqual((await request(`/packages/${review.token}/commit`, 'POST', { trusted: true, approvedPermissions: review.requestedPermissions }, 'other-admin')).status, 404)
    const stage = Manager.packageManager.stages.get(review.token)
    await fs.appendFile(Path.join(stage.bundle, 'index.js'), '\n// Changed')
    assert.strictEqual((await commit(review)).data.code, 'PACKAGE_CONFLICT')
    stage.expiresAt = Date.now() - 1
    assert.strictEqual((await commit(review)).status, 404)
  })
  it('serializes concurrent installs and rejects duplicate IDs without affecting unrelated data', async () => {
    const first = await inspect(), second = await inspect()
    const results = await Promise.all([commit(first), commit(second)])
    assert.deepStrictEqual(results.map(result => result.status).sort(), [200, 409])
    assert.strictEqual(await Model.count(), 1)
    assert.strictEqual((await request('/packages/inspect', 'POST', bundle(), 'admin', true)).status, 409)
    await fs.writeFile(Path.join(temp, 'library-sentinel'), 'keep')
    assert.strictEqual(await fs.readFile(Path.join(temp, 'library-sentinel'), 'utf8'), 'keep')
  })
  it('preserves config/storage and replaces cached in-process modules on an approved update', async () => {
    await install()
    await request(`/${id}/enabled`, 'POST', { enabled: true })
    const old = Manager.getPluginDataById(id)
    await request(`/${id}/config`, 'POST', { config: { label: 'Saved' } })
    await Manager.getPluginContext(old.instance).api.storage.set('saved', 'value')
    const review = await inspect(bundle('1.1.0', { source: source + '\nexports.onAction = async () => ({message: "new version"})' }), true)
    assert.strictEqual((await commit(review)).status, 200)
    const plugin = Manager.getPluginDataById(id), record = await Model.findByPk(id)
    assert.strictEqual(plugin.status, 'enabled')
    assert.strictEqual(record.version, '1.1.0')
    assert.deepStrictEqual(record.config, { label: 'Saved' })
    assert.strictEqual(record.extraData.storage.saved, 'value')
    assert.strictEqual(record.extraData.storage.disposed, true)
    assert.strictEqual((await plugin.onAction()).message, 'new version')
  })
  it('requires fresh approval of newly requested permissions and compatible update identity', async () => {
    await install()
    const review = await inspect(bundle('1.1.0', { manifest: { permissions: ['storage.read', 'storage.write', 'metadata.read'] } }), true)
    assert.deepStrictEqual(review.addedPermissions, ['metadata.read'])
    assert.strictEqual((await commit(review, { approvedPermissions: ['storage.read', 'storage.write'] })).data.code, 'TRUST_REQUIRED')
    assert.strictEqual((await Model.findByPk(id)).version, '1.0.0')
    assert.strictEqual((await commit(review)).status, 200)
    for (const patch of [{ id: 'bb354493-7e55-4b5f-92ea-89262148a0f5' }, { name: 'renamed' }, { apiVersion: undefined }, { version: '1.0.0' }]) assert.strictEqual((await request(`/packages/inspect?updateId=${id}`, 'POST', bundle('1.2.0', { manifest: patch }), 'admin', true)).status, 409)
  })
  it('rolls back failed initialization, restoring bundle/config/storage and the running old version', async () => {
    await install()
    await request(`/${id}/enabled`, 'POST', { enabled: true })
    const record = await Model.findByPk(id)
    await record.update({ config: { keep: true }, extraData: { ...record.extraData, storage: { keep: 'safe' } } })
    const review = await inspect(bundle('1.1.0', { source: "exports.init = async c => { await c.api.storage.set('keep', 'corrupted'); throw new Error('Update initialization failed') }" }), true)
    const result = await commit(review)
    assert.strictEqual(result.data.code, 'UPDATE_ROLLED_BACK', JSON.stringify(result.data))
    assert.strictEqual(result.data.details.restoredVersion, '1.0.0')
    const restored = await Model.findByPk(id)
    assert.strictEqual(restored.version, '1.0.0')
    assert.deepStrictEqual(restored.config, { keep: true })
    assert.strictEqual(restored.extraData.storage.keep, 'safe')
    assert.strictEqual(Manager.getPluginDataById(id).status, 'enabled')
    assert.strictEqual(await fs.readFile(Path.join(temp, 'plugins/package-test/index.js'), 'utf8'), source)
    assert.deepStrictEqual(await fs.readdir(Path.join(temp, '.plugin-packages/transactions')), [])
  })
  it('restores files after a database persistence failure during replacement', async () => {
    await install()
    const review = await inspect(bundle('1.1.0'), true)
    const original = Model.prototype.update
    let rejected = false
    Model.prototype.update = async function (values, ...args) { if (!rejected && values.version === '1.1.0') { rejected = true; throw new Error('Database failure') }; return original.call(this, values, ...args) }
    try { assert.strictEqual((await commit(review)).data.code, 'UPDATE_ROLLED_BACK') } finally { Model.prototype.update = original }
    assert.strictEqual((await Model.findByPk(id)).version, '1.0.0')
    assert.strictEqual(await fs.readFile(Path.join(temp, 'plugins/package-test/index.js'), 'utf8'), source)
  })
  it('requires explicit reset for incompatible config and preserves scoped storage', async () => {
    await install()
    const record = await Model.findByPk(id)
    await record.update({ config: { old: true }, extraData: { ...record.extraData, storage: { keep: 'saved' } } })
    const review = await inspect(bundle('1.1.0', { manifest: { config: { formFields: [{ name: 'label', type: 'text', label: 'Label' }] } } }), true)
    assert.strictEqual(review.configCompatible, false)
    assert.strictEqual((await commit(review)).data.code, 'CONFIG_INCOMPATIBLE')
    assert.strictEqual((await commit(review, { resetConfig: true })).status, 200)
    assert.deepStrictEqual((await Model.findByPk(id)).config, {})
    assert.strictEqual((await Model.findByPk(id)).extraData.storage.keep, 'saved')
  })
  it('terminates a managed process and uninstalls with retained state, then reinstalls or deletes it', async () => {
    await install({ manifest: { runtime: 'process' } })
    assert.strictEqual((await request(`/${id}/enabled`, 'POST', { enabled: true })).status, 200)
    const old = Manager.getPluginDataById(id)
    await request(`/${id}/config`, 'POST', { config: { keep: true } })
    assert.strictEqual((await request(`/${id}`, 'DELETE', { retainConfig: true })).status, 200)
    assert.strictEqual(old.execution.dead, true)
    assert.strictEqual(old.cleanups.length, 0)
    assert.strictEqual((await Model.findByPk(id)).extraData.storage.disposed, true)
    await assert.rejects(fs.stat(Path.join(temp, 'plugins/package-test')))
    assert(!Manager.getPluginDataById(id))
    await install({ manifest: { runtime: 'process' } })
    assert.deepStrictEqual((await Model.findByPk(id)).config, { keep: true })
    assert.strictEqual(Manager.getPluginDataById(id).status, 'disabled')
    await request(`/${id}`, 'DELETE', { retainConfig: false })
    assert.strictEqual(await Model.findByPk(id), null)
  })
  it('refuses changed managed code on enable and fails closed for container installation', async () => {
    await install()
    await fs.appendFile(Path.join(temp, 'plugins/package-test/index.js'), '\nthrow new Error("Changed code executed")')
    const result = await request(`/${id}/enabled`, 'POST', { enabled: true })
    assert.strictEqual(result.data.code, 'TRUST_REQUIRED')
    assert(!require.cache[Path.join(temp, 'plugins/package-test/index.js')])
    const review = await inspect(bundle('1.1.0', { manifest: { runtime: 'container' } }), true)
    assert.strictEqual((await commit(review)).data.code, 'SANDBOX_UNAVAILABLE')
    assert.strictEqual((await Model.findByPk(id)).version, '1.0.0')
  })
  it('keeps a prior-version backup across restart and permits an explicitly approved rollback', async () => {
    await install()
    await commit(await inspect(bundle('1.1.0', { source: 'exports.init = async () => { throw new Error("Later enable failure") }' }), true))
    assert.strictEqual((await request(`/${id}/enabled`, 'POST', { enabled: true })).status, 400)
    await Manager.stop(); Manager.plugins = []; await Manager.init()
    assert.strictEqual((await Model.findByPk(id)).version, '1.1.0')
    const inspected = await request(`/${id}/rollback/inspect`, 'POST', {})
    assert.strictEqual(inspected.status, 200, JSON.stringify(inspected.data))
    assert.strictEqual(inspected.data.manifest.version, '1.0.0')
    assert.strictEqual((await commit(inspected.data, { trusted: false })).data.code, 'TRUST_REQUIRED')
    assert.strictEqual((await commit(inspected.data)).status, 200)
    assert.strictEqual((await Model.findByPk(id)).version, '1.0.0')
    assert.strictEqual((await request(`/${id}/enabled`, 'POST', { enabled: true })).status, 200)
    assert.strictEqual((await fs.readdir(Path.join(temp, '.plugin-packages/transactions'))).length, 1)
    await request(`/${id}`, 'DELETE', { retainConfig: false })
    assert.deepStrictEqual(await fs.readdir(Path.join(temp, '.plugin-packages/transactions')), [])
  })
  it('uninstall preserves other plugin runtimes, files, configuration and library data', async () => {
    await install()
    const otherId = '2c565971-9c18-4663-b17a-66d9c7296c2b'
    const review = await inspect(bundle('1.0.0', { manifest: { id: otherId, name: 'other-package' } }))
    await commit(review)
    await request(`/${otherId}/enabled`, 'POST', { enabled: true })
    const other = Manager.getPluginDataById(otherId)
    await fs.writeFile(Path.join(temp, 'library-sentinel'), 'keep library data')
    await fs.symlink(Path.join(temp, 'library-sentinel'), Path.join(temp, 'plugins/package-test/library-link'))
    await request(`/${id}`, 'DELETE', { retainConfig: false })
    assert.strictEqual(other.status, 'enabled')
    assert.strictEqual((await Model.findByPk(otherId)).version, '1.0.0')
    assert.strictEqual(await fs.readFile(Path.join(temp, 'plugins/other-package/index.js'), 'utf8'), source)
    assert.strictEqual(await fs.readFile(Path.join(temp, 'library-sentinel'), 'utf8'), 'keep library data')
  })
  it('rolls back a replacement when new configuration validation fails', async () => {
    await install(); await request(`/${id}/enabled`, 'POST', { enabled: true })
    await request(`/${id}/config`, 'POST', { config: { original: true } })
    const review = await inspect(bundle('1.1.0', { source: source + '\nexports.onConfigSave = async c => { throw c.errors.create("INVALID_ARGUMENT", "New validator rejected old config") }' }), true)
    assert.strictEqual((await commit(review)).data.code, 'UPDATE_ROLLED_BACK')
    assert.deepStrictEqual((await Model.findByPk(id)).config, { original: true })
    assert.strictEqual(Manager.getPluginDataById(id).status, 'enabled')
  })
  it('refuses invalid recovery paths without executing plugins or touching library data', async () => {
    await install()
    await Manager.stop(); Manager.plugins = []
    await fs.writeFile(Path.join(temp, 'library-sentinel'), 'unchanged')
    const directory = Path.join(temp, '.plugin-packages/transactions', 'a'.repeat(48))
    await fs.mkdir(directory)
    await fs.writeFile(Path.join(directory, 'journal.json'), JSON.stringify({id, name: '../library-sentinel', operation: 'uninstall', phase: 'files'}))
    await Manager.init()
    assert.deepStrictEqual(Manager.plugins, [])
    assert.strictEqual(await fs.readFile(Path.join(temp, 'library-sentinel'), 'utf8'), 'unchanged')
    assert.strictEqual((await request('/packages/inspect', 'POST', bundle(), 'admin', true)).data.code, 'PACKAGE_RECOVERY_REQUIRED')
    assert.strictEqual((await request('')).status, 200)
  })
  it('recovers an interrupted replacement before discovery and leaves the restored plugin disabled', async () => {
    await install()
    const packages = Manager.packageManager, record = await Model.findByPk(id)
    const transaction = await packages.begin('update', 'package-test', record, true)
    await packages.writeJournal(transaction.directory, transaction.journal)
    await fs.rename(Path.join(temp, 'plugins/package-test'), Path.join(transaction.directory, 'previous'))
    await fs.mkdir(Path.join(temp, 'plugins/package-test'))
    await fs.writeFile(Path.join(temp, 'plugins/package-test/manifest.json'), JSON.stringify(manifest('1.1.0')))
    await fs.writeFile(Path.join(temp, 'plugins/package-test/index.js'), 'throw new Error("Interrupted update must not run")')
    await record.update({ version: '1.1.0', extraData: { ...record.extraData, enabled: true } })
    await Manager.stop(); Manager.plugins = []
    await Manager.init()
    assert.strictEqual((await Model.findByPk(id)).version, '1.0.0')
    assert.strictEqual(Manager.getPluginDataById(id).status, 'disabled')
    assert.strictEqual(await fs.readFile(Path.join(temp, 'plugins/package-test/index.js'), 'utf8'), source)
    assert.deepStrictEqual(await fs.readdir(Path.join(temp, '.plugin-packages/transactions')), [])
  })
  ;(process.env.ABS_TEST_SANDBOX === '1' ? it : it.skip)('installs, updates, rolls back and uninstalls a real sandbox while preserving SDK data', async () => {
    const sandboxSource = "exports.init=async c=>{await c.api.storage.set('started',true);c.lifecycle.onCleanup(async bg=>{await bg.api.storage.set('disposed',true)})};exports.onConfigSave=async(c,config)=>({config})"
    const installed = await install({ manifest: { runtime: 'sandbox' }, source: sandboxSource })
    assert.strictEqual(installed.status, 'disabled')
    assert.strictEqual(await Manager.setEnabled(installed, true), true)
    const original = installed.execution.containerName
    await installed.instance.update({config:{saved:'keep'}})
    const upgraded = await inspect(bundle('2.0.0', {manifest:{runtime:'sandbox'},source:sandboxSource}), true)
    assert.strictEqual((await commit(upgraded)).status, 200)
    let current = Manager.getPluginDataById(id)
    assert.strictEqual(current.status, 'enabled'); assert.strictEqual(current.execution.kind, 'sandbox')
    assert.notStrictEqual(current.execution.containerName, original)
    assert.deepStrictEqual(current.instance.config, {saved:'keep'})
    assert.strictEqual(current.instance.extraData.storage.started, true)
    const broken = await inspect(bundle('3.0.0', {manifest:{runtime:'sandbox'},source:"exports.init=async()=>{throw new Error('sandbox update rejected')}"}), true)
    assert.strictEqual((await commit(broken)).data.code, 'UPDATE_ROLLED_BACK')
    current = Manager.getPluginDataById(id)
    assert.strictEqual(current.manifest.version, '2.0.0'); assert.strictEqual(current.status, 'enabled')
    const rollback = await request(`/${id}/rollback/inspect`, 'POST')
    assert.strictEqual((await commit(rollback.data)).status, 200)
    current = Manager.getPluginDataById(id)
    assert.strictEqual(current.manifest.version, '1.0.0'); assert.strictEqual(current.execution.kind, 'sandbox')
    assert.strictEqual((await request(`/${id}`, 'DELETE', {retainConfig:true})).status, 200)
    assert.strictEqual((await Model.findByPk(id)).extraData.storage.disposed, true)
    await assert.rejects(fs.access(Path.join(temp,'plugins','package-test')))
    const {execFile} = require('child_process')
    await assert.rejects(new Promise((resolve,reject)=>execFile('docker',['inspect',original],error=>error?reject(error):resolve())))
    assert.strictEqual((await request(`/${id}`, 'DELETE', {retainConfig:false})).status, 200)
    assert.strictEqual(await Model.findByPk(id), null)
  })

})
