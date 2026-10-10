const assert = require('assert')
const fs = require('fs/promises')
const Path = require('path')
const os = require('os')
const { Sequelize } = require('sequelize')
const MigrationManager = require('../../../server/managers/MigrationManager')
const Plugin = require('../../../server/models/Plugin')
const migration = require('../../../server/migrations/v2.37.2-add-plugins-table')
const Logger = require('../../../server/Logger')

describe('Plugins migration aligned to the SDK release', function () {
  this.timeout(10000)
  let path, db, queryInterface
  const target = '2.37.2-plugin-sdk.0'
  const id = 'ed4bd697-3590-4d5e-a5dd-72c94e3f36ce'
  beforeEach(async () => {
    path = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-plugin-migration-'))
    db = new Sequelize({ dialect: 'sqlite', storage: Path.join(path, 'absdatabase.sqlite'), logging: false })
    queryInterface = db.getQueryInterface()
    await db.authenticate()
  })
  afterEach(async () => { await db.close(); await fs.rm(path, { recursive: true, force: true }) })
  async function version(version) {
    await db.query('CREATE TABLE migrationsMeta (key TEXT, value TEXT)')
    await db.query('INSERT INTO migrationsMeta (key, value) VALUES (:versionKey, :version), (:maxKey, :version)', { replacements: { versionKey: 'version', maxKey: 'maxVersion', version } })
  }
  async function run(serverVersion, isNew = false) {
    const manager = new MigrationManager(db, isNew, path)
    await manager.init(serverVersion)
    await manager.runMigrations()
    return manager
  }
  it('selects and runs the plugin migration when upgrading an existing v2.37.1 database', async () => {
    await version('2.37.1')
    await db.query('CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT)')
    await db.query("INSERT INTO books VALUES ('existing-book', 'Keep this audiobook')")
    assert.strictEqual(await queryInterface.tableExists('plugins'), false)
    const manager = await run(target)
    assert.strictEqual(manager.databaseVersion, '2.37.2')
    assert.strictEqual(await queryInterface.tableExists('plugins'), true)
    const [executed] = await db.query('SELECT name FROM SequelizeMeta')
    assert(executed.some((row) => row.name === 'v2.37.2-add-plugins-table.js'))
    assert(!executed.some((row) => row.name === 'v2.17.7-add-plugins-table.js'))
    assert.strictEqual((await db.query('SELECT title FROM books'))[0][0].title, 'Keep this audiobook')
    Plugin.init(db)
    const record = await Plugin.create({ id, name: 'sdk-plugin', version: '1.0.0', config: { label: 'Keep' }, extraData: { enabled: false, storage: { key: 'value' } } })
    assert.strictEqual(record.isMissing, false)
  })
  it('preserves prototype data on upgrade, downgrade to v2.37.1 and re-upgrade', async () => {
    await version('2.37.1')
    Plugin.init(db)
    await db.sync()
    await Plugin.create({ id, name: 'existing-plugin', version: '1.0.0', config: { token: 'fixture-token' }, extraData: { enabled: true, storage: { key: 'value' } } })
    await run(target)
    await run('2.37.1')
    assert.strictEqual(await queryInterface.tableExists('plugins'), true)
    assert.strictEqual((await Plugin.findByPk(id)).config.token, 'fixture-token')
    await run(target)
    const record = await Plugin.findByPk(id)
    assert.deepStrictEqual(record.extraData, { enabled: true, storage: { key: 'value' } })
  })
  it('is idempotent and permits a new database to use model synchronization', async () => {
    const manager = await run(target, true)
    assert.strictEqual(manager.databaseVersion, '2.37.2')
    Plugin.init(db)
    await db.sync()
    const options = { context: { queryInterface, logger: Logger } }
    await migration.up(options)
    await migration.up(options)
    await Plugin.create({ id, name: 'new-plugin', version: '1.0.0', config: { preserved: true } })
    await migration.down(options)
    await migration.down(options)
    assert.strictEqual((await Plugin.findByPk(id)).config.preserved, true)
    const columns = await queryInterface.describeTable('plugins')
    for (const name of ['id', 'name', 'version', 'isMissing', 'config', 'extraData', 'createdAt', 'updatedAt']) assert(columns[name])
  })
})
