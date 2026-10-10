const assert = require('assert')
const Path = require('path')
const fs = require('fs/promises')
const os = require('os')
const plugin = require(Path.join(process.cwd(), 'examples/plugins/advanced-metadata'))
const install = require(Path.join(process.cwd(), 'examples/install-local-plugin.cjs'))

describe('Advanced metadata example milestone', () => {
  let context, cleanups, hooks, metadata, tempPath
  const defaults = { requireIsbn: false, includeDescription: true, minimumDescriptionLength: 80, reportLabel: 'Audiobook metadata' }
  const data = { entityId: 'book-1', entityType: 'libraryItem', promptData: { checkNarrators: true } }
  beforeEach(() => {
    cleanups = []
    hooks = new Map()
    metadata = { title: '  Example   Book  ', subtitle: ' Edition ', authors: [{ name: 'A. Writer' }], narrators: [' Narrator ', 'Narrator'], series: [{ name: 'Test Series', bookSeries: { sequence: '2' } }], publishedYear: '2026', publisher: 'Test Publisher', language: 'en', description: 'Short', isbn: '978-0-306-40615-7', asin: 'B012345678', genres: [' Fiction ', 'Fiction'], tags: [], duration: 3600 }
    context = {
      pluginInstance: { config: { ...defaults } },
      onDispose: (cleanup) => cleanups.push(cleanup),
      Database: {
        models: { book: { addHook: (event, name, callback) => hooks.set(name, callback), removeHook: (event, name) => hooks.delete(name) } },
        libraryItemModel: { getExpandedById: async () => ({ mediaType: 'book', media: metadata }) }
      }
    }
  })
  afterEach(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    if (tempPath) { await fs.rm(tempPath, { recursive: true, force: true }); tempPath = null }
  })
  it('installs without overwriting an existing plugin and passes the manifest validator', async () => {
    tempPath = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-metadata-install-'))
    const installed = await install('advanced-metadata', tempPath)
    const manifest = JSON.parse(await fs.readFile(Path.join(installed, 'manifest.json'), 'utf8'))
    const manager = require('../../../server/managers/PluginManager')
    assert.deepStrictEqual(manager.validateManifest(manifest, installed), [])
    await assert.rejects(install('advanced-metadata', tempPath), /already installed/)
    assert.strictEqual(manifest.name, 'advanced-metadata')
  })
  it('validates and normalizes configuration without persistence side effects', async () => {
    const normalized = await plugin.onConfigSave(context, { ...defaults, reportLabel: ' Custom report ' })
    assert.strictEqual(normalized.config.reportLabel, 'Custom report')
    assert.strictEqual(context.pluginInstance.config.reportLabel, defaults.reportLabel)
    for (const invalid of [{ ...defaults, requireIsbn: 'true' }, { ...defaults, minimumDescriptionLength: 1.5 }, { ...defaults, minimumDescriptionLength: 2001 }, { ...defaults, reportLabel: ' ' }]) {
      assert((await plugin.onConfigSave(context, invalid)).error)
    }
  })
  it('inspects current audiobook metadata and respects description configuration', async () => {
    const result = await plugin.onAction(context, 'inspect-metadata', 'item.detail.actions', data)
    assert(result.details.some((detail) => detail.label === 'Authors' && detail.value === 'A. Writer'))
    assert(result.details.some((detail) => detail.label === 'Series' && detail.value === 'Test Series #2'))
    assert(result.details.some((detail) => detail.label === 'Duration' && detail.value === '60 minutes'))
    context.pluginInstance.config.includeDescription = false
    assert(!(await plugin.onAction(context, 'inspect-metadata', 'item.detail.actions', data)).details.some((detail) => detail.label === 'Description'))
    metadata.title = 'Updated title'
    assert((await plugin.onAction(context, 'inspect-metadata', 'item.detail.actions', data)).message.includes('Updated title'))
  })
  it('audits identifiers, missing fields and narrator prompt options', async () => {
    const valid = await plugin.onAction(context, 'audit-metadata', 'item.detail.actions', data)
    assert(!valid.details.some((detail) => detail.label === 'ISBN'))
    metadata.isbn = '9780306406158'
    metadata.asin = 'invalid'
    metadata.narrators = []
    const invalid = await plugin.onAction(context, 'audit-metadata', 'item.detail.actions', data)
    for (const label of ['ISBN', 'ASIN', 'Narrators', 'Description']) assert(invalid.details.some((detail) => detail.label === label))
    const noNarrators = await plugin.onAction(context, 'audit-metadata', 'item.detail.actions', { ...data, promptData: { checkNarrators: false } })
    assert(!noNarrators.details.some((detail) => detail.label === 'Narrators'))
    metadata.isbn = '0-306-40615-2'
    assert(!(await plugin.onAction(context, 'audit-metadata', 'item.detail.actions', data)).details.some((detail) => detail.label === 'ISBN'))
    metadata.isbn = ''
    context.pluginInstance.config.requireIsbn = true
    assert((await plugin.onAction(context, 'audit-metadata', 'item.detail.actions', data)).details.some((detail) => detail.label === 'ISBN'))
    assert((await plugin.onAction(context, 'audit-metadata', 'item.detail.actions', { ...data, promptData: { checkNarrators: 'true' } })).error)
  })
  it('previews cleanup without modifying audiobook metadata', async () => {
    const before = JSON.stringify(metadata)
    const preview = await plugin.onAction(context, 'preview-cleanup', 'item.detail.actions', data)
    assert(preview.details.some((detail) => detail.label === 'Title preview' && detail.value === 'Example Book'))
    assert(preview.details.some((detail) => detail.label === 'Narrator preview' && detail.value === 'Narrator'))
    assert.strictEqual(JSON.stringify(metadata), before)
  })
  it('reports removed items and invalid action input without hiding failures', async () => {
    context.Database.libraryItemModel.getExpandedById = async () => null
    await assert.rejects(plugin.onAction(context, 'inspect-metadata', 'item.detail.actions', data), /unavailable/)
    assert((await plugin.onAction(context, 'inspect-metadata', 'wrong-target', data)).error)
    assert((await plugin.onAction(context, 'unknown', 'item.detail.actions', data)).error)
  })
  it('unregisters hooks and timers on disable and registers one lifecycle on re-enable', async () => {
    await plugin.init(context)
    assert.strictEqual(hooks.size, 1)
    assert.strictEqual(cleanups.length, 3)
    for (const cleanup of cleanups.reverse()) await cleanup()
    cleanups.length = 0
    assert.strictEqual(hooks.size, 0)
    await plugin.init(context)
    assert.strictEqual(hooks.size, 1)
  })
})
