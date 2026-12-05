const assert = require('assert')
const Path = require('path')
const fs = require('fs/promises')
const os = require('os')
const express = require('express')
const sinon = require('sinon')
const { Sequelize } = require('sequelize')
const Database = require('../../../server/Database')
const Plugin = require('../../../server/models/Plugin')
const Controller = require('../../../server/controllers/PluginController')
const Manager = require('../../../server/managers/PluginManager')
const ApiRouter = require('../../../server/routers/ApiRouter')

// Actual API router + manager + plugin modules + SQLite persistence.
// Authentication is injected; these tests focus on plugin authorization and callbacks.
describe('Plugin HTTP integration', () => {
  let sequelize, server, baseUrl, tempPath, originalDb, metadataPath, allowPlugins, devPath
  const id = '550e8400-e29b-41d4-a716-446655440000'
  const admin = { id: 'admin', type: 'admin', isAdminOrUp: true, checkCanAccessLibraryItem: () => true }
  const config = { message: '  Saved message  ', includeTitle: false, limit: 42 }
  async function request(path, method = 'GET', body, role = 'admin') {
    const response = await global.fetch(`${baseUrl}/api/plugins${path}`, {
      method, headers: { 'content-type': 'application/json', 'x-test-role': role },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await response.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: response.status, data }
  }
  before(async () => {
    originalDb = Database.sequelize
    metadataPath = global.MetadataPath
    allowPlugins = process.env.ALLOW_PLUGINS
    devPath = process.env.DEV_PLUGINS_PATH
    delete process.env.DEV_PLUGINS_PATH
    process.env.ALLOW_PLUGINS = '1'
    tempPath = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-plugin-test-'))
    global.MetadataPath = tempPath
    await fs.cp(Path.join(process.cwd(), 'test/server/managers/plugins'), Path.join(tempPath, 'plugins'), { recursive: true })
    sequelize = new Sequelize({ dialect: 'sqlite', storage: Path.join(tempPath, 'database.sqlite'), logging: false })
    Plugin.init(sequelize)
    await sequelize.sync()
    Database.sequelize = sequelize
    sinon.stub(Database, 'libraryItemModel').get(() => ({ getExpandedById: async (itemId) => itemId === 'item-1' ? { id: itemId, libraryId: 'library-1', mediaType: 'book' } : null }))
    await Manager.init()
    const app = express()
    app.use(express.json())
    app.use((req, res, next) => {
      req.user = req.headers['x-test-role'] === 'admin' ? admin : { id: 'user', type: 'user', isAdminOrUp: false }
      next()
    })
    app.use('/api', new ApiRouter({
      auth: {
        authRateLimiter: (req, res, next) => next(),
        passwordChangeRateLimiter: (req, res, next) => next()
      },
      apiCacheManager: { middleware: (req, res, next) => next() }
    }).router)
    server = app.listen(0, '127.0.0.1')
    await new Promise((resolve) => server.on('listening', resolve))
    baseUrl = `http://127.0.0.1:${server.address().port}`
  })
  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve))
    await Manager.stop()
    Manager.plugins = []
    sinon.restore()
    Database.sequelize = originalDb
    global.MetadataPath = metadataPath
    if (allowPlugins === undefined) delete process.env.ALLOW_PLUGINS; else process.env.ALLOW_PLUGINS = allowPlugins
    if (devPath === undefined) delete process.env.DEV_PLUGINS_PATH; else process.env.DEV_PLUGINS_PATH = devPath
    if (sequelize) await sequelize.close()
    if (tempPath) await fs.rm(tempPath, { recursive: true, force: true })
  })

  it('discovers plugins without executing disabled modules', async () => {
    const response = await request('')
    assert.strictEqual(response.status, 200)
    assert(response.data.plugins.every((plugin) => plugin.status === 'disabled'))
    assert(!require.cache[Manager.getPluginDataById(id).entryPath])
    assert(!response.data.plugins.some((plugin) => plugin.manifest.name === 'invalid-plugin'))
  })
  it('rejects all plugin endpoints for non-admins and when the feature is off', async () => {
    for (const [path, method, body] of [['', 'GET'], [`/${id}/config`, 'GET'], [`/${id}/config`, 'POST', { config }], [`/${id}/enabled`, 'POST', { enabled: true }], [`/${id}/action`, 'POST', { pluginAction: 'test-action' }]]) {
      assert.strictEqual((await request(path, method, body, 'user')).status, 403)
      process.env.ALLOW_PLUGINS = '0'
      assert.strictEqual((await request(path, method, body)).status, 404)
      process.env.ALLOW_PLUGINS = '1'
    }
  })
  it('enables and saves normalized typed configuration to SQLite', async () => {
    assert.strictEqual((await request(`/${id}/enabled`, 'POST', { enabled: true })).status, 200)
    assert.strictEqual((await request(`/${id}/config`, 'POST', { config })).status, 200)
    const saved = (await request(`/${id}/config`)).data.config
    assert.deepStrictEqual(saved, { ...config, message: 'Saved message' })
    assert.deepStrictEqual((await Plugin.findByPk(id)).config, saved)
  })
  it('rejects failed validation without changing persisted config', async () => {
    const before = (await Plugin.findByPk(id)).config
    const response = await request(`/${id}/config`, 'POST', { config: { ...config, message: '' } })
    assert.strictEqual(response.status, 400)
    assert.strictEqual(response.data.error, 'Message is required')
    assert.deepStrictEqual((await Plugin.findByPk(id)).config, before)
    assert.strictEqual((await request(`/${id}/config`, 'POST', { config: [] })).status, 400)
  })
  it('runs actions and recovers after an action throws', async () => {
    const body = { pluginAction: 'test-action', target: 'item.detail.actions', data: { entityId: 'item-1', entityType: 'libraryItem', promptData: { fail: true } } }
    const failure = await request(`/${id}/action`, 'POST', body)
    assert.strictEqual(failure.status, 400)
    assert.strictEqual(failure.data.error, 'Requested demonstration error')
    body.data.promptData.fail = false
    const success = await request(`/${id}/action`, 'POST', body)
    assert.strictEqual(success.status, 200)
    assert.strictEqual(success.data.data.message, 'Saved message')
    body.target = 'unknown'
    assert.strictEqual((await request(`/${id}/action`, 'POST', body)).status, 400)
    body.target = 'item.detail.actions'
    body.data.entityId = 'missing'
    assert.strictEqual((await request(`/${id}/action`, 'POST', body)).status, 404)
  })
  it('rejects actions for restricted accounts and inaccessible items', async () => {
    const plugin = Manager.getPluginDataById(id)
    const extension = plugin.manifest.extensions[0]
    const body = { pluginAction: extension.name, target: extension.target, data: { entityId: 'item-1', entityType: 'libraryItem' } }
    extension.restrictToAccountTypes = ['root']
    assert.strictEqual((await request(`/${id}/action`, 'POST', body)).status, 403)
    delete extension.restrictToAccountTypes
    admin.checkCanAccessLibraryItem = () => false
    assert.strictEqual((await request(`/${id}/action`, 'POST', body)).status, 403)
    admin.checkCanAccessLibraryItem = () => true
  })
  it('contains init exceptions and keeps failed plugins unavailable', async () => {
    const broken = Manager.plugins.find((plugin) => plugin.manifest.name === 'broken-plugin')
    assert(broken)
    const result = await request(`/${broken.id}/enabled`, 'POST', { enabled: true })
    assert.strictEqual(result.status, 400)
    assert.strictEqual(broken.status, 'error')
    assert.strictEqual(require(broken.entryPath).wasDisposed(), true)
    assert(!Manager.pluginManifests.some((manifest) => manifest.id === broken.id))
    assert.strictEqual((await request('')).status, 200)
  })
  it('disables listeners and timers, persists disabled state and supports re-enable', async () => {
    const plugin = Manager.getPluginDataById(id)
    const fixture = require(plugin.entryPath)
    assert.strictEqual(fixture.events.listenerCount('tick'), 1)
    await request(`/${id}/enabled`, 'POST', { enabled: false })
    assert.strictEqual(fixture.events.listenerCount('tick'), 0)
    const ticks = fixture.metrics.ticks
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.strictEqual(fixture.metrics.ticks, ticks)
    assert.strictEqual((await Plugin.findByPk(id)).extraData.enabled, false)
    assert.strictEqual((await request(`/${id}/config`, 'POST', { config })).status, 400)
    assert.strictEqual((await request(`/${id}/enabled`, 'POST', { enabled: true })).status, 200)
    assert.strictEqual(fixture.events.listenerCount('tick'), 1)
  })
  it('drains actions before cleanup and refuses actions queued after disable', async () => {
    const plugin = Manager.getPluginDataById(id)
    const original = plugin.onAction
    let release, started
    const ready = new Promise((resolve) => { started = resolve })
    plugin.onAction = async () => { started(); await new Promise((resolve) => { release = resolve }); return true }
    const action = Manager.onAction(plugin, 'test-action', 'item.detail.actions', {})
    await ready
    const disable = Manager.setEnabled(plugin, false)
    const lateAction = Manager.onAction(plugin, 'test-action', 'item.detail.actions', {})
    release()
    assert.strictEqual(await action, true)
    assert.strictEqual(await disable, true)
    assert((await lateAction).error)
    plugin.onAction = original
  })
  it('blocks re-enable when cleanup fails', async () => {
    const plugin = Manager.getPluginDataById(id)
    await Manager.setEnabled(plugin, true)
    plugin.cleanups.push(() => { throw new Error('Cleanup test failure') })
    assert((await Manager.setEnabled(plugin, false)).error.includes('Cleanup failed'))
    assert.strictEqual(plugin.status, 'error')
    assert((await Manager.setEnabled(plugin, true)).error.includes('Restart ABS'))
  })
  it('tracks missing plugins and reloads the persisted configuration after restart', async () => {
    await Manager.stop()
    await fs.rm(Path.join(tempPath, 'plugins/broken-plugin'), { recursive: true })
    await Manager.init()
    assert((await Manager.listPlugins()).some((plugin) => plugin.status === 'missing'))
    assert.strictEqual(Manager.getPluginDataById(id).status, 'disabled')
    assert.strictEqual((await request(`/${id}/config`)).data.config.message, 'Saved message')
  })
})
