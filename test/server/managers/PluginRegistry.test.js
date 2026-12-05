const assert = require('assert')
const fs = require('fs/promises')
const Path = require('path')
const os = require('os')
const { EventEmitter } = require('events')
const { Readable } = require('stream')
const dns = require('dns')
const sinon = require('sinon')
const { createHash } = require('crypto')
const express = require('express')
const { Sequelize } = require('sequelize')
const Registry = require('../../../server/plugins/PluginRegistry')
const Schema = require('../../../server/plugins/RegistrySchema')
const Network = require('../../../server/plugins/RegistryNetwork')
const Sandbox = require('../../../server/plugins/runtime/SandboxRuntime')
const Database = require('../../../server/Database')
const Model = require('../../../server/models/Plugin')
const Manager = require('../../../server/managers/PluginManager')
const ApiRouter = require('../../../server/routers/ApiRouter')
const zip = require('../../fixtures/pluginZip')
const code = expected => error => error.code === expected
const id = 'e25b6143-ae64-4923-8a61-11e1c7d3a3c0'
const sourceURL = 'https://raw.githubusercontent.com/abs-preview/registry/main/registry.json'
function manifest(version = '1.0.0', patch = {}) { return { id, name: 'community-demo', version, apiVersion: '1', runtime: 'sandbox', permissions: ['storage.read', 'storage.write'], ...patch } }
function bundle(version = '1.0.0', patch = {}, source = 'exports.init=async()=>{}') { return zip([{ name: 'manifest.json', data: JSON.stringify(manifest(version, patch)) }, { name: 'index.js', data: source }]) }
function release(version = '1.0.0', patch = {}) { return { version, apiVersion: '1', absVersion: '>=2.37.1 <3', runtime: 'sandbox', platforms: ['linux-x64'], permissions: ['storage.read', 'storage.write'], url: `https://github.com/abs-preview/community-demo/releases/download/v${version}/plugin.zip`, sha256: createHash('sha256').update(bundle(version)).digest('hex'), status: 'available', ...patch } }
function feed(versions = [release()]) { return { schemaVersion: 1, revision: 'preview-1', plugins: [{ id, name: 'community-demo', description: 'An audiobook registry example', publisher: { github: 'abs-preview', displayName: 'Preview Publisher' }, repository: 'abs-preview/community-demo', documentation: 'https://github.com/abs-preview/community-demo/blob/main/README.md', status: 'listed', versions }], revocations: [] } }

describe('Community registry schema and secure HTTPS policy', () => {
  afterEach(() => sinon.restore())
  it('validates a versioned registry and reports SDK/ABS/platform compatibility', () => {
    assert.deepStrictEqual(Schema.validate(feed()), feed())
    assert.strictEqual(Registry.compatibility(release(), 'linux-x64'), null)
    assert.match(Registry.compatibility(release(), 'win32-x64'), /unsupported/)
    assert.match(Registry.compatibility(release(), 'darwin-arm64'), /unsupported/)
    assert.match(Registry.compatibility(release('1.0.0', { apiVersion: '2' })), /SDK/)
    assert.match(Registry.compatibility(release('1.0.0', { absVersion: '>=99' })), /Audiobookshelf/)
  })
  it('rejects malformed schemas, duplicate identities/versions, invalid hashes, publishers and permission/runtime claims', () => {
    const mutations = [
      f => { f.schemaVersion = 2 }, f => { f.plugins[0].id = [id] }, f => { f.plugins.push(structuredClone(f.plugins[0])) },
      f => { f.plugins[0].versions.push(structuredClone(f.plugins[0].versions[0])) }, f => { f.plugins[0].versions[0].sha256 = 'bad' },
      f => { f.plugins[0].publisher.github = 'other' }, f => { f.plugins[0].versions[0].permissions = ['Database.write'] },
      f => { f.plugins[0].versions[0].permissions = ['storage.read', 'storage.read'] }, f => { f.plugins[0].versions[0].runtime = 'process' },
      f => { f.plugins[0].versions[0].url = 'https://github.com/another/repo/releases/download/v1/plugin.zip' },
      f => { f.plugins[0].documentation = 'javascript:alert(1)' }, f => { f.unrecognized = true }
    ]
    for (const change of mutations) { const f = feed(); change(f); assert.throws(() => Schema.validate(f)) }
  })
  it('rejects malicious destinations, ports, credentials, encoding, traversal and non-GitHub download formats', () => {
    for (const url of ['http://github.com/a/b/releases/download/v1/x.zip', 'https://127.0.0.1/x', 'https://github.com.evil.test/a/b/releases/download/v1/x.zip', 'https://user:secret@github.com/a/b/releases/download/v1/x.zip', 'https://github.com:444/a/b/releases/download/v1/x.zip', 'https://github.com/a/b/releases/download/v1/%2e%2e.zip', 'https://github.com/a/b/releases/download/v1/../x.zip', 'https://github.com/a/b/archive/main.zip', 'https://github.com/a/b/releases/download/v1/x.zip?redirect=evil']) assert.throws(() => Network.safeURL(url, 'package'))
    assert.throws(() => Network.safeURL('https://raw.githubusercontent.com/a/b/main/other.json', 'registry'))
    assert.throws(() => Network.safeURL('https://evil.test/a', 'redirect'))
  })
  it('pins only public DNS answers and refuses private, mapped, reserved and mixed DNS results', async () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.0.1', '169.254.169.254', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '192.0.2.1']) assert.strictEqual(Network.publicAddress(address), false)
    assert(Network.publicAddress('1.1.1.1'))
    const lookup = sinon.stub(dns, 'lookup')
    lookup.callsFake((host, options, callback) => callback(null, [{ address: '1.1.1.1', family: 4 }, { address: '127.0.0.1', family: 4 }]))
    await assert.rejects(new Promise((resolve, reject) => Network.lookup('github.com', {}, (error, value) => error ? reject(error) : resolve(value))), code('REGISTRY_NETWORK_ERROR'))
    lookup.callsFake((host, options, callback) => callback(null, [{ address: '1.1.1.1', family: 4 }]))
    assert.strictEqual(await new Promise((resolve, reject) => Network.lookup('github.com', {}, (error, value) => error ? reject(error) : resolve(value))), '1.1.1.1')
    assert.strictEqual(lookup.firstCall.args[1].all, true)
  })
  function transport(responses, calls = []) {
    return (url, options, callback) => {
      calls.push({ url: url.href, options })
      const request = new EventEmitter(); request.destroy = () => {}
      const data = responses.shift()
      setTimeout(() => {
        const response = Readable.from(data.chunks || [Buffer.from(data.body || '')])
        response.statusCode = data.status || 200; response.headers = data.headers || {}
        callback(response)
      }, 0)
      return request
    }
  }
  it('downloads bounded HTTPS bytes without credentials/proxies and follows only validated asset redirects', async () => {
    const calls = []
    const network = new Network.RegistryNetwork(transport([{ status: 302, headers: { location: 'https://release-assets.githubusercontent.com/github-production-release-asset/123/asset-id?signature=abc' } }, { body: 'zip' }], calls))
    assert.strictEqual((await network.download(release().url, 'package', 10)).toString(), 'zip')
    assert.strictEqual(calls.length, 2); assert.strictEqual(calls[0].options.lookup, Network.lookup); assert.strictEqual(calls[0].options.agent, false); assert.strictEqual(calls[0].options.rejectUnauthorized, true)
    assert.strictEqual(calls[0].options.headers.Authorization, undefined)
  })
  it('refuses unsafe redirects, all registry redirects, excessive redirects and bad status/encoding', async () => {
    for (const kind of ['registry', 'package']) {
      const network = new Network.RegistryNetwork(transport([{ status: 302, headers: { location: 'http://127.0.0.1/secret' } }]))
      await assert.rejects(network.download(kind === 'registry' ? sourceURL : release().url, kind, 10))
    }
    for (const data of [{ status: 503 }, { headers: { 'content-encoding': 'gzip' } }]) await assert.rejects(new Network.RegistryNetwork(transport([data])).download(sourceURL, 'registry', 10), code('REGISTRY_NETWORK_ERROR'))
    const redirect = { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/github-production-release-asset/123/id' } }
    await assert.rejects(new Network.RegistryNetwork(transport([redirect, redirect, redirect])).download(release().url, 'package', 10), code('REGISTRY_NETWORK_ERROR'))
  })
  it('limits declared and actual response sizes and times out unresponsive requests', async () => {
    for (const data of [{ headers: { 'content-length': '999' } }, { chunks: [Buffer.alloc(4), Buffer.alloc(7)] }]) await assert.rejects(new Network.RegistryNetwork(transport([data])).download(sourceURL, 'registry', 10), code('PACKAGE_TOO_LARGE'))
    const clock = sinon.useFakeTimers()
    try {
      const request = new EventEmitter(); request.destroy = sinon.spy()
      const promise = assert.rejects(new Network.RegistryNetwork(() => request).download(sourceURL, 'registry', 10), code('REGISTRY_NETWORK_ERROR'))
      await clock.tickAsync(30001); await promise; assert(request.destroy.called)
    } finally { clock.restore() }
  })
})

describe('Administrator registry API and transactional ZIP installer', function () {
  this.timeout(20000)
  let temp, db, server, base, catalog, packages, env, previousDb, previousMetadata, previousNetwork
  const admin = { id: 'registry-admin', type: 'admin', isAdminOrUp: true }
  async function request(path = '/registry', method = 'GET', body, role = 'admin') {
    const response = await global.fetch(`${base}/api/plugins${path}`, { method, headers: { 'content-type': 'application/json', 'x-role': role }, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text(); let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: response.status, data }
  }
  async function inspect(version = '1.0.0') { const result = await request('/registry/inspect', 'POST', { id, version }); assert.strictEqual(result.status, 200, JSON.stringify(result.data)); return result.data }
  async function commit(review, options = {}) { return request(`/packages/${review.token}/commit`, 'POST', { trusted: true, approvedPermissions: review.requestedPermissions, ...options }) }
  function addVersion(version, patch = {}, source) {
    const bytes = bundle(version, patch, source); packages.set(`https://github.com/abs-preview/community-demo/releases/download/v${version}/plugin.zip`, bytes)
    catalog.plugins[0].versions.push(release(version, { permissions: manifest(version, patch).permissions, sha256: createHash('sha256').update(bytes).digest('hex') }))
  }
  before(async () => {
    previousDb = Database.sequelize; previousMetadata = global.MetadataPath; previousNetwork = Registry.network
    env = Object.fromEntries(['ALLOW_PLUGINS', 'ABS_PLUGIN_REGISTRY', 'ABS_PLUGIN_REGISTRY_URL', 'ABS_PLUGIN_RUNTIME', 'DEV_PLUGINS_PATH'].map(key => [key, process.env[key]]))
    process.env.ALLOW_PLUGINS = '1'; process.env.ABS_PLUGIN_REGISTRY = '1'; process.env.ABS_PLUGIN_REGISTRY_URL = sourceURL
    delete process.env.ABS_PLUGIN_RUNTIME; delete process.env.DEV_PLUGINS_PATH
    temp = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-registry-test-')); global.MetadataPath = temp
    db = new Sequelize({ dialect: 'sqlite', storage: Path.join(temp, 'registry.sqlite'), logging: false }); Model.init(db); await db.sync(); Database.sequelize = db
    const app = express(); app.use(express.json()); app.use((req, res, next) => { req.user = req.headers['x-role'] === 'admin' ? admin : { id: 'reader', isAdminOrUp: false }; next() })
    app.use('/api', new ApiRouter({
      auth: {
        authRateLimiter: (req, res, next) => next(),
        passwordChangeRateLimiter: (req, res, next) => next()
      },
      apiCacheManager: { middleware: (req, res, next) => next() }
    }).router)
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve)); base = `http://127.0.0.1:${server.address().port}`
  })
  beforeEach(async () => {
    process.env.ABS_PLUGIN_REGISTRY_URL = sourceURL
    await Manager.stop(); Manager.plugins = []; await Model.destroy({ where: {} }); await fs.rm(Path.join(temp, 'plugins'), { recursive: true, force: true }); await fs.rm(Path.join(temp, '.plugin-packages'), { recursive: true, force: true }); await fs.rm(Path.join(temp, '.plugin-registry'), { recursive: true, force: true })
    catalog = feed(); packages = new Map([[release().url, bundle()]])
    Registry.network = { download: sinon.spy(async (url, kind) => { if (kind === 'registry') return Buffer.from(JSON.stringify(catalog)); if (!packages.has(url)) throw new Error('Missing fixture'); return packages.get(url) }) }
    sinon.stub(Sandbox, 'availability').resolves({ available: true, backend: 'docker' })
    await Manager.init()
  })
  afterEach(() => sinon.restore())
  after(async () => {
    await Manager.stop(); Manager.plugins = []; await new Promise(resolve => server.close(resolve)); Database.sequelize = previousDb; global.MetadataPath = previousMetadata; Registry.network = previousNetwork
    for (const [key, value] of Object.entries(env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
    await db.close(); await fs.rm(temp, { recursive: true, force: true })
  })
  it('searches/filters publisher metadata, reports incompatible SDK/ABS releases and compatible updates', async () => {
    assert.strictEqual((await request('/registry?q=audiobook')).data.plugins.length, 1)
    assert.strictEqual((await request('/registry?q=nothing')).data.plugins.length, 0)
    assert.strictEqual((await request('/registry?filter=installed')).data.plugins.length, 0)
    catalog.plugins[0].versions.push(release('2.0.0', { apiVersion: '2' }), release('3.0.0', { absVersion: '>=99' }))
    const result = await request(); assert.strictEqual(result.data.plugins[0].availableVersion, '1.0.0'); assert.match(result.data.plugins[0].versions[0].reason, /Audiobookshelf/)
    assert.strictEqual((await request('/registry?filter=compatible')).data.plugins.length, 1)
    assert.strictEqual((await request('/registry?filter=invalid')).status, 400)
  })
  it('denies ordinary users, globally disabled plugins and unconfigured registry before any download', async () => {
    const calls = Registry.network.download.callCount
    assert.strictEqual((await request('/registry', 'GET', undefined, 'reader')).status, 403)
    assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' }, 'reader')).status, 403)
    process.env.ALLOW_PLUGINS = '0'; assert.strictEqual((await request()).status, 404); process.env.ALLOW_PLUGINS = '1'
    process.env.ABS_PLUGIN_REGISTRY = '0'; assert.strictEqual((await request()).data.code, 'REGISTRY_DISABLED'); process.env.ABS_PLUGIN_REGISTRY = '1'
    assert.strictEqual(Registry.network.download.callCount, calls)
  })
  it('validates registry input and fails closed on unavailable metadata without using stale data', async () => {
    catalog.schemaVersion = 999; assert.strictEqual((await request()).data.code, 'INVALID_REGISTRY')
    Registry.network.download = async () => { throw new (require('../../../server/plugins/PluginError').PluginError)('REGISTRY_NETWORK_ERROR', 'Registry unavailable') }
    assert.strictEqual((await request()).status, 503)
    assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).status, 503)
  })
  it('downloads, validates and installs a verified ZIP with explicit approval and no code execution', async () => {
    const bytes = bundle('1.0.0', {}, "throw new Error('must not execute on inspection or install')"); packages.set(release().url, bytes); catalog.plugins[0].versions[0].sha256 = createHash('sha256').update(bytes).digest('hex')
    const review = await inspect(); assert.strictEqual(review.registry.publisher, 'abs-preview'); assert.strictEqual(review.runtime, 'sandbox'); assert.strictEqual(await Model.count(), 0)
    assert.strictEqual((await commit(review, { trusted: false })).data.code, 'TRUST_REQUIRED')
    assert.strictEqual((await commit(review, { approvedPermissions: [] })).data.code, 'TRUST_REQUIRED')
    assert.strictEqual((await commit(review)).status, 200)
    const installed = Manager.getPluginDataById(id); assert.strictEqual(installed.status, 'disabled'); assert(!require.cache[installed.entryPath]); assert.strictEqual(installed.instance.extraData.package.registry.sha256, review.registry.sha256)
    assert.strictEqual((await request('/registry?filter=installed')).data.plugins.length, 1)
  })
  it('rejects checksum tampering, identity/version/runtime mismatch and undeclared permission escalation', async () => {
    packages.set(release().url, Buffer.from('tampered')); assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'PACKAGE_CHECKSUM_MISMATCH')
    for (const patch of [{ id: '117df3aa-7f27-47c4-a12e-aed4d2148fa0' }, { name: 'another-name' }, { version: '1.1.0' }, { runtime: 'process' }, { permissions: ['metadata.write'] }]) {
      const bytes = bundle('1.0.0', patch); packages.set(release().url, bytes); catalog.plugins[0].versions[0].sha256 = createHash('sha256').update(bytes).digest('hex')
      assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'REGISTRY_MANIFEST_MISMATCH')
      assert.strictEqual(Manager.packageManager.stages.size, 0)
    }
  })
  it('rechecks registry revocations and metadata changes between inspection and commit', async () => {
    let review = await inspect(); catalog.revocations = [{ sha256: review.registry.sha256, reason: 'Malicious fixture' }]
    assert.strictEqual((await commit(review)).data.code, 'PACKAGE_REVOKED'); assert.strictEqual(await Model.count(), 0)
    catalog.revocations = []; await assert.rejects(Registry.assertNotRevoked(review.registry), code('PACKAGE_REVOKED'))
    await fs.rm(Path.join(temp, '.plugin-registry'), { recursive: true, force: true })
    review = await inspect(); catalog.plugins[0].versions[0].permissions.push('metadata.write')
    assert.strictEqual((await commit(review)).data.code, 'REGISTRY_IDENTITY_CONFLICT'); assert.strictEqual(await Model.count(), 0)
  })
  it('prevents registry takeover of an unrelated local UUID and publisher/source substitution', async () => {
    const localReview = await Manager.packageManager.inspect(bundle(), admin); assert.strictEqual((await commit(localReview)).status, 200)
    assert.strictEqual((await request()).data.plugins[0].identityConflict, true)
    assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'REGISTRY_IDENTITY_CONFLICT')
    assert.strictEqual((await request(`/${id}`, 'DELETE', {retainConfig:true})).status,200)
    assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'REGISTRY_IDENTITY_CONFLICT')
  })
  it('binds publisher and registry source even when UUID and package bytes remain the same', async () => {
    assert.strictEqual((await commit(await inspect())).status, 200)
    addVersion('2.0.0')
    process.env.ABS_PLUGIN_REGISTRY_URL='https://raw.githubusercontent.com/another-registry/catalog/main/registry.json'
    assert.strictEqual((await request('/registry/inspect','POST',{id,version:'2.0.0'})).data.code,'REGISTRY_IDENTITY_CONFLICT')
    process.env.ABS_PLUGIN_REGISTRY_URL=sourceURL
    catalog.plugins[0].publisher.github='different-publisher';catalog.plugins[0].repository='different-publisher/community-demo';catalog.plugins[0].documentation='https://github.com/different-publisher/community-demo/blob/main/README.md'
    for(const release of catalog.plugins[0].versions)release.url=release.url.replace('/abs-preview/','/different-publisher/')
    assert.strictEqual((await request('/registry/inspect','POST',{id,version:'2.0.0'})).data.code,'REGISTRY_IDENTITY_CONFLICT')
  })
  it('updates a bound community plugin without granting new permissions and preserves config/storage/rollback identity', async () => {
    let review = await inspect(); assert.strictEqual((await commit(review)).status, 200)
    const record = await Model.findByPk(id); await record.update({ config: { label: 'keep' }, extraData: { ...record.extraData, storage: { hello: 'world' } } })
    addVersion('2.0.0', { permissions: ['storage.read', 'storage.write', 'metadata.write'] })
    assert.strictEqual((await request('/registry?filter=updates')).data.plugins.length, 1)
    review = await inspect('2.0.0'); assert.deepStrictEqual(review.addedPermissions, ['metadata.write'])
    assert.strictEqual((await commit(review, { approvedPermissions: ['storage.read', 'storage.write'] })).data.code, 'TRUST_REQUIRED')
    assert.strictEqual((await commit(review)).status, 200)
    let current = await Model.findByPk(id); assert.deepStrictEqual(current.config, { label: 'keep' }); assert.strictEqual(current.extraData.storage.hello, 'world'); assert.strictEqual(current.extraData.package.registry.version, '2.0.0')
    const rollback = await request(`/${id}/rollback/inspect`, 'POST'); assert.strictEqual(rollback.status, 200); assert.strictEqual(rollback.data.registry.version, '1.0.0')
    assert.strictEqual((await commit(rollback.data)).status, 200)
    current = await Model.findByPk(id); assert.strictEqual(current.extraData.package.registry.version, '1.0.0')
    assert.strictEqual((await request(`/${id}`, 'DELETE', { retainConfig: true })).status, 200)
    review = await inspect('2.0.0'); assert.strictEqual((await commit(review)).status, 200)
    assert.deepStrictEqual((await Model.findByPk(id)).config, { label: 'keep' })
  })
  it('refuses revoked/delisted/incompatible releases and persists observed revocations across registry changes', async () => {
    catalog.plugins[0].versions[0].status = 'revoked'; assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'PACKAGE_REVOKED')
    catalog.plugins[0].versions[0].status = 'available'; assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'PACKAGE_REVOKED')
    await fs.rm(Path.join(temp, '.plugin-registry'), { recursive: true, force: true })
    catalog.plugins[0].status = 'delisted'; assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'PACKAGE_DELISTED')
    catalog.plugins[0].status = 'listed'; catalog.plugins[0].versions[0].apiVersion = '2'; assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'REGISTRY_INCOMPATIBLE')
  })
  it('marks installed revoked versions disabled, refuses activation/rollback and never silently changes runtime', async () => {
    const review = await inspect(); assert.strictEqual((await commit(review)).status, 200)
    addVersion('2.0.0'); assert.strictEqual((await commit(await inspect('2.0.0'))).status, 200)
    catalog.revocations = [{ sha256: review.registry.sha256, reason: 'Unsafe previous version' }]
    assert.strictEqual((await request(`/${id}/rollback/inspect`, 'POST')).data.code, 'PACKAGE_REVOKED')
    catalog.revocations.push({ sha256: release('2.0.0').sha256, reason: 'Unsafe current version' })
    await request(); assert.strictEqual((await Model.findByPk(id)).extraData.package.registry.revoked, true)
    assert.strictEqual((await request(`/${id}/enabled`, 'POST', { enabled: true })).data.code, 'PACKAGE_REVOKED')
  })
  it('fails closed when sandbox is unavailable, local ledger is corrupted, or SDK incompatible; limits concurrent registry fetches', async () => {
    Sandbox.availability.rejects(new (require('../../../server/plugins/PluginError').PluginError)('SANDBOX_UNAVAILABLE', 'Unavailable'))
    assert.strictEqual((await request('/registry/inspect', 'POST', { id, version: '1.0.0' })).data.code, 'SANDBOX_UNAVAILABLE')
    assert.strictEqual((await request()).data.sandbox.available, false)
    await fs.mkdir(Path.dirname(Registry.ledgerPath), { recursive: true }); await fs.writeFile(Registry.ledgerPath, 'invalid')
    assert.strictEqual((await request()).data.code, 'REGISTRY_RECOVERY_REQUIRED')
    await fs.rm(Path.dirname(Registry.ledgerPath), { recursive: true, force: true })
    const resolvers = []; Registry.network.download = () => new Promise(resolve => resolvers.push(resolve))
    const a = Registry.fetch(), b = Registry.fetch(); await assert.rejects(Registry.fetch(), code('PACKAGE_BUSY'))
    assert.strictEqual(Registry.requests, 2)
    for (const resolve of resolvers) resolve(Buffer.from(JSON.stringify(feed())))
    await Promise.all([a, b]); assert.strictEqual(Registry.requests, 0)

  })
})
