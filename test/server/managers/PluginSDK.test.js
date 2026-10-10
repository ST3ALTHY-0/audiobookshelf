const assert = require('assert')
const fs = require('fs/promises')
const Path = require('path')
const os = require('os')
const sinon = require('sinon')
const { Sequelize } = require('sequelize')
const Database = require('../../../server/Database')
const SDK = require('../../../server/plugins/PluginSDK')
const SDKHost = require('../../../server/plugins/SDKHost')
const Manager = require('../../../server/managers/PluginManager')
const Logger = require('../../../server/Logger')

// Uses native Sequelize models and a private SQLite database, not plugin-visible models.
describe('Native plugin SDK v1', function () {
  this.timeout(10000)
  let originalPluginFlag, originalDb, originalSettings, originalMetadata, db, tempPath, admin, reader, deniedAdmin, library, hiddenLibrary, book, item, hiddenItem, plugin, runtime, context, host
  const permissions = [...SDK.PERMISSIONS]
  const pluginId = '8b9e84c0-a31f-46ae-b6a8-7dedf9cf3dd7'
  async function cleanup() {
    runtime.closing = true
    await Promise.allSettled([...runtime.pending])
    for (const dispose of plugin.cleanups.splice(0).reverse()) await dispose()
    runtime.active = false
  }
  const code = (expected) => (error) => error.code === expected
  before(async () => {
    originalPluginFlag = process.env.ALLOW_PLUGINS
    process.env.ALLOW_PLUGINS = '1'
    originalDb = Database.sequelize
    originalSettings = global.ServerSettings
    originalMetadata = global.MetadataPath
    tempPath = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-sdk-'))
    global.MetadataPath = tempPath
    global.ServerSettings = { sortingPrefixes: ['the', 'a'], sortingIgnorePrefix: true, storeMetadataWithItem: false, metadataFileFormat: 'json' }
    db = new Sequelize({ dialect: 'sqlite', storage: Path.join(tempPath, 'sdk.sqlite'), logging: false })
    db.uppercaseFirst = (str) => str ? str[0].toUpperCase() + str.slice(1) : ''
    Database.sequelize = db
    await Database.buildModels()
    const access = { accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true, update: true }
    admin = await Database.userModel.create({ username: 'sdk-admin', type: 'admin', isActive: true, permissions: access })
    reader = await Database.userModel.create({ username: 'sdk-reader', type: 'user', isActive: true, permissions: access })
    deniedAdmin = await Database.userModel.create({ username: 'sdk-restricted', type: 'admin', isActive: true, permissions: { ...access, accessAllLibraries: false, librariesAccessible: [] } })
    library = await Database.libraryModel.create({ name: 'SDK library', mediaType: 'book', settings: {} })
    hiddenLibrary = await Database.libraryModel.create({ name: 'Hidden library', mediaType: 'book', settings: {} })
    await deniedAdmin.update({ permissions: { ...deniedAdmin.permissions, librariesAccessible: [library.id] } })
    book = await Database.models.book.create({ title: 'The SDK Book', subtitle: 'Before', authors: [], narrators: ['Narrator'], genres: ['Fiction'], tags: [], audioFiles: [], chapters: [], duration: 100 })
    item = await Database.libraryItemModel.create({ libraryId: library.id, mediaId: book.id, mediaType: 'book', path: tempPath, libraryFiles: [], title: book.title })
    const hiddenBook = await Database.models.book.create({ title: 'Hidden Book', narrators: [], genres: [], tags: [], audioFiles: [], chapters: [] })
    hiddenItem = await Database.libraryItemModel.create({ libraryId: hiddenLibrary.id, mediaId: hiddenBook.id, mediaType: 'book', libraryFiles: [] })
    await Database.pluginModel.create({ id: pluginId, name: 'sdk-test', version: '1.0.0', extraData: { enabled: true }, config: { label: 'Saved' } })
    await Database.mediaProgressModel.create({ userId: admin.id, mediaItemId: book.id, mediaItemType: 'book', duration: 100, currentTime: 50, isFinished: false })
    host = new SDKHost(Database, { libraryItemEmitter: sinon.spy() })
  })
  beforeEach(async () => {
    plugin = { id: pluginId, manifest: { id: pluginId, name: 'sdk-test', version: '1.0.0', apiVersion: '1', permissions, extensions: [] }, instance: await Database.pluginModel.findByPk(pluginId), cleanups: [] }
    runtime = SDK.createRuntime(plugin, (callback) => Promise.resolve().then(callback))
    plugin.runtime = runtime
    context = SDK.createContext(plugin, runtime, admin, host)
  })
  afterEach(async () => { await cleanup(); sinon.restore() })
  after(async () => {
    await db.close()
    if (originalPluginFlag === undefined) delete process.env.ALLOW_PLUGINS
    else process.env.ALLOW_PLUGINS = originalPluginFlag
    Database.sequelize = originalDb
    global.ServerSettings = originalSettings
    global.MetadataPath = originalMetadata
    await fs.rm(tempPath, { recursive: true, force: true })
  })

  it('accepts v1, preserves unversioned manifests and rejects unsupported versions/permissions', () => {
    const manifest = { id: pluginId, name: 'sdk-test', version: '1.0.0', apiVersion: '1', permissions: [] }
    assert.deepStrictEqual(Manager.validateManifest(manifest, ''), [])
    assert(Manager.validateManifest({ ...manifest, apiVersion: '2' }, '').some((error) => error.includes('Unsupported apiVersion')))
    assert(Manager.validateManifest({ ...manifest, apiVersion: 1 }, '').some((error) => error.includes('Unsupported apiVersion')))
    assert(Manager.validateManifest({ ...manifest, permissions: ['database.root'] }, '').some((error) => error.includes('Unknown SDK permission')))
    assert(Manager.validateManifest({ ...manifest, permissions: undefined }, '').some((error) => error.includes('permissions array')))
    delete manifest.apiVersion
    delete manifest.permissions
    assert.deepStrictEqual(Manager.validateManifest(manifest, ''), [])
  })
  it('rejects an unsupported manifest before executing its entrypoint', async () => {
    const directory = Path.join(tempPath, 'unsupported')
    await fs.mkdir(directory)
    await fs.writeFile(Path.join(directory, 'manifest.json'), JSON.stringify({ id: pluginId, name: 'unsupported', version: '1.0.0', apiVersion: '99', permissions: [] }))
    await fs.writeFile(Path.join(directory, 'index.js'), "throw new Error('Must never execute')")
    assert.strictEqual(await Manager.loadPlugin('unsupported', directory), null)
    assert(!require.cache[Path.join(directory, 'index.js')])
  })
  it('returns a frozen context and plain snapshots without internal models or filesystem paths', async () => {
    for (const name of ['Database', 'Logger', 'TaskManager', 'pluginInstance', 'SocketAuthority']) assert.strictEqual(context[name], undefined)
    assert(Object.isFrozen(context) && Object.isFrozen(context.user) && Object.isFrozen(context.api.items))
    const result = await context.api.items.get({ id: item.id })
    assert.strictEqual(Object.getPrototypeOf(result), Object.prototype)
    assert.strictEqual(result.title, 'The SDK Book')
    assert.strictEqual(result.path, undefined)
    assert.strictEqual(result.save, undefined)
    result.title = 'Mutated snapshot'
    assert.strictEqual((await context.api.items.get({ id: item.id })).title, 'The SDK Book')
    assert.strictEqual((await context.api.library.get({ id: library.id })).name, 'SDK library')
    assert.strictEqual((await context.api.items.list({ libraryId: library.id })).items.length, 1)
    assert.strictEqual((await context.api.metadata.get({ itemId: item.id })).narrators[0], 'Narrator')
  })
  it('enforces grants, current account permissions, item/library scope and lifecycle user authority', async () => {
    const restrictedPlugin = { ...plugin, manifest: { ...plugin.manifest, permissions: ['items.read', 'library.read'] } }
    const restricted = SDK.createContext(restrictedPlugin, runtime, deniedAdmin, host)
    await assert.rejects(restricted.api.items.get({ id: hiddenItem.id }), code('PERMISSION_DENIED'))
    await assert.rejects(restricted.api.items.list({ libraryId: hiddenLibrary.id }), code('PERMISSION_DENIED'))
    assert.deepStrictEqual((await restricted.api.library.list()).map((entry) => entry.id), [library.id])
    await assert.rejects(restricted.api.metadata.get({ itemId: item.id }), code('PERMISSION_DENIED'))
    const regular = SDK.createContext(plugin, runtime, reader, host)
    await assert.rejects(regular.api.items.get({ id: item.id }), code('PERMISSION_DENIED'))
    const background = SDK.createContext(plugin, runtime, null, host)
    assert.strictEqual(background.user, null)
    await assert.rejects(background.api.metadata.update({ itemId: item.id, patch: { subtitle: 'No authority' } }), code('AUTH_REQUIRED'))
    await admin.update({ isActive: false })
    await assert.rejects(context.api.items.get({ id: item.id }), code('PERMISSION_DENIED'))
    await admin.update({ isActive: true })
  })
  it('updates authorized metadata using native sanitization, metadata-file persistence and socket events', async () => {
    const response = await context.api.metadata.update({ itemId: item.id, patch: { title: 'The Updated SDK Book', subtitle: 'After', description: '<p>Valid</p><script>alert(1)</script>', tags: ['sdk'], explicit: false } })
    assert.strictEqual(response.updated, true)
    assert.strictEqual(response.metadata.subtitle, 'After')
    assert(!response.metadata.description.includes('<script>'))
    assert.strictEqual((await Database.models.book.findByPk(book.id)).titleIgnorePrefix, 'Updated SDK Book')
    assert(host.sockets.libraryItemEmitter.calledWith('item_updated'))
    const metadataFile = JSON.parse(await fs.readFile(Path.join(tempPath, 'items', item.id, 'metadata.json'), 'utf8'))
    assert.strictEqual(metadataFile.subtitle, 'After')
    await assert.rejects(context.api.metadata.update({ itemId: item.id, patch: { coverPath: '/tmp/forbidden' } }), code('INVALID_ARGUMENT'))
    await assert.rejects(context.api.metadata.update({ itemId: item.id, patch: { title: '' } }), code('INVALID_ARGUMENT'))
    await assert.rejects(context.api.metadata.update({ itemId: item.id, patch: { narrators: [42] } }), code('INVALID_ARGUMENT'))
    await admin.update({ permissions: { ...admin.permissions, update: false } })
    await assert.rejects(context.api.metadata.update({ itemId: item.id, patch: { subtitle: 'Unauthorized' } }), code('PERMISSION_DENIED'))
    await admin.update({ permissions: { ...admin.permissions, update: true } })
    assert.strictEqual((await context.api.metadata.get({ itemId: item.id })).subtitle, 'After')
  })
  it('returns only the current user’s visible progress with a stable item ID', async () => {
    const response = await context.api.progress.list({ userId: admin.id })
    assert.strictEqual(response.items[0].itemId, item.id)
    assert.strictEqual(response.items[0].currentTime, 50)
    assert.strictEqual(response.items[0].mediaItemId, undefined)
    await assert.rejects(context.api.progress.list({ userId: reader.id }), code('PERMISSION_DENIED'))
  })
  it('isolates storage/config by plugin and serializes concurrent writes without losing enabled state', async () => {
    await Promise.all([context.api.storage.set('one', { value: 1 }), context.api.storage.set('two', [2])])
    const stored = await context.api.storage.get('one')
    stored.value = 999
    assert.deepStrictEqual(await context.api.storage.get('one'), { value: 1 })
    assert.deepStrictEqual(await context.api.storage.get('two'), [2])
    assert.strictEqual((await Database.pluginModel.findByPk(pluginId)).extraData.enabled, true)
    const otherId = 'c49a04a9-31f1-46be-a38c-0405c299dd91'
    await Database.pluginModel.findOrCreate({ where: { id: otherId }, defaults: { name: 'other', version: '1.0.0' } })
    const otherPlugin = { ...plugin, id: otherId, instance: await Database.pluginModel.findByPk(otherId), recordQueue: undefined }
    const other = SDK.createContext(otherPlugin, runtime, admin, host)
    assert.strictEqual(await other.api.storage.get('one'), null)
    await context.api.storage.remove('one')
    assert.strictEqual(await context.api.storage.get('one'), null)
    await context.api.storage.config.set({ label: 'SDK config' })
    assert.deepStrictEqual(await context.api.storage.config.get(), { label: 'SDK config' })
    await assert.rejects(context.api.storage.set('__proto__', {}), code('INVALID_ARGUMENT'))
    await assert.rejects(context.api.storage.set('large', 'x'.repeat(65537)), code('INVALID_ARGUMENT'))
    await assert.rejects(context.api.storage.set('invalid', { value: Infinity }), code('INVALID_ARGUMENT'))
  })
  it('revokes completed request contexts and keeps old lifecycle contexts revoked after re-enable', async () => {
    SDK.revokeContext(context)
    await assert.rejects(context.api.metadata.get({ itemId: item.id }), code('CONTEXT_EXPIRED'))
    runtime.active = false
    const background = SDK.createContext(plugin, runtime, null, host)
    await assert.rejects(background.api.storage.get('one'), code('PLUGIN_DISABLED'))
    const nextRuntime = SDK.createRuntime(plugin, (callback) => Promise.resolve().then(callback))
    plugin.runtime = nextRuntime
    await assert.rejects(background.api.storage.get('one'), code('PLUGIN_DISABLED'))
    nextRuntime.active = false
  })
  it('disposes event subscriptions, timers and jobs, including partial-init resources', async () => {
    const clock = sinon.useFakeTimers()
    let received = 0, jobs = 0
    const background = SDK.createContext(plugin, runtime, null, host)
    background.api.events.subscribe('items.updated', async (event, eventContext) => { assert.strictEqual(event.itemId, item.id); assert.strictEqual(eventContext.user, null); received++ })
    item.changed('updatedAt', true)
    await item.save()
    await Promise.resolve()
    assert.strictEqual(received, 1)
    background.api.jobs.every(100, (jobContext) => { assert.strictEqual(jobContext.user, null); jobs++ })
    const cancel = background.api.jobs.after(1000, () => { jobs += 100 })
    await cancel()
    await clock.tickAsync(250)
    assert.strictEqual(jobs, 2)
    await cleanup()
    item.changed('updatedAt', true)
    await item.save()
    await clock.tickAsync(1000)
    assert.strictEqual(received, 1)
    assert.strictEqual(jobs, 2)
    assert.strictEqual(clock.countTimers(), 0, JSON.stringify(Object.values(clock.timers || {}).map(timer => ({type: timer.type, delay: timer.delay, callAt: timer.callAt}))))
    assert.throws(() => background.api.events.subscribe('items.updated', () => {}), code('PLUGIN_DISABLED'))
  })
  it('runs v1 enable/disable hooks, disposes partial initialization and cleans up after persistence failure', async () => {
    const previous = Manager.plugins
    const entryPath = Path.join(tempPath, 'lifecycle.cjs')
    await fs.writeFile(entryPath, `
      exports.init = async c => {
        c.api.jobs.every(60000, () => {})
        c.lifecycle.onCleanup(async background => { await background.api.storage.set('disposed', true) })
        if ((await c.api.storage.config.get()).failInit) throw c.errors.create('INIT_FAILED', 'Init rejected')
      }
      exports.onEnable = async c => { await c.api.storage.set('enabledHook', true) }
      exports.onDisable = async c => { await c.api.storage.set('disabledHook', true) }
    `)
    plugin.entryPath = entryPath
    plugin.status = 'disabled'
    plugin.queue = Promise.resolve()
    Manager.plugins = [plugin]
    try {
      assert.strictEqual(await Manager.setEnabled(plugin, true), true)
      runtime = plugin.runtime
      assert.strictEqual(await context.api.storage.get('enabledHook'), true)
      assert.strictEqual(await Manager.setEnabled(plugin, false), true)
      assert.strictEqual(runtime.active, false)
      assert.strictEqual(plugin.cleanups.length, 0)
      let record = await Database.pluginModel.findByPk(pluginId)
      assert.strictEqual(record.extraData.storage.disabledHook, true)
      assert.strictEqual(record.extraData.storage.disposed, true)
      await record.update({ config: { failInit: true } })
      assert.strictEqual((await Manager.setEnabled(plugin, true)).code, 'INIT_FAILED')
      runtime = plugin.runtime
      assert.strictEqual(runtime.active, false)
      assert.strictEqual(plugin.cleanups.length, 0)
      await record.update({ config: { failInit: false } })
      assert.strictEqual(await Manager.setEnabled(plugin, true), true)
      runtime = plugin.runtime
      const persist = sinon.stub(SDK, 'persist').rejects(new Error('Disk unavailable'))
      assert.strictEqual((await Manager.setEnabled(plugin, false)).error, 'Disk unavailable')
      assert.strictEqual(runtime.active, false)
      assert.strictEqual(plugin.cleanups.length, 0)
      persist.restore()
      record = await Database.pluginModel.findByPk(pluginId)
      assert.strictEqual(record.extraData.storage.disposed, true)
    } finally { Manager.plugins = previous }
  })
  it('contains event and job errors with structured plugin-specific reporting', async () => {
    const clock = sinon.useFakeTimers()
    const background = SDK.createContext(plugin, runtime, null, host)
    background.api.jobs.after(10, () => { throw context.errors.create('EXAMPLE_FAILURE', 'Scheduled failure', { retryable: true }) })
    await clock.tickAsync(20)
    assert.deepStrictEqual(plugin.lastError, { error: 'Scheduled failure', code: 'EXAMPLE_FAILURE', details: { retryable: true } })
    background.api.events.subscribe('items.updated', () => { throw new Error('Event failure') })
    item.changed('updatedAt', true)
    await item.save()
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    assert.strictEqual(plugin.lastError.code, 'PLUGIN_FAILED')
    assert.strictEqual(runtime.active, true)
  })
  it('rejects malformed SDK input and produces scoped logs and validated UI results', async () => {
    await assert.rejects(context.api.items.get(null), code('INVALID_ARGUMENT'))
    await assert.rejects(context.api.items.list({ libraryId: library.id, limit: 1000 }), code('INVALID_ARGUMENT'))
    const failure = sinon.stub(host, 'getItem').rejects(new Error('Private database details'))
    await assert.rejects(context.api.items.get({ id: item.id }), (error) => error.code === 'INTERNAL_ERROR' && error.message === 'SDK operation failed')
    failure.restore()
    const log = sinon.stub(Logger, 'info')
    context.log.info('Hello', { count: 1 })
    assert(log.firstCall.args[0].includes(`[Plugin:sdk-test/${pluginId}]`))
    const result = context.api.ui.result({ message: 'Done', details: [{ label: 'Count', value: '1' }] })
    assert.strictEqual(result.message, 'Done')
    assert.throws(() => context.api.ui.result({ message: 'Done', details: [{ label: 'Count', value: 1 }] }), code('INVALID_ARGUMENT'))
    const error = context.errors.create('VALIDATION_FAILED', 'Invalid config', { field: 'label' })
    assert.strictEqual(error.code, 'VALIDATION_FAILED')
    assert.throws(() => context.errors.create('invalid-code', 'Error'), code('INVALID_ARGUMENT'))
  })
})
