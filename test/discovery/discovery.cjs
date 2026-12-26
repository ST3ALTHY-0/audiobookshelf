const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const { features, similarity, entities, select } = require('../../examples/plugins/discovery/rank')
const manager = require('../../dist-server/server/managers/PluginManager')
const D = require('../../dist-server/server/Database')
test('authorized live hydration, feedback, history isolation, unavailable books', async (t) => {
  global.MetadataPath = fs.mkdtempSync(path.join(require('os').tmpdir(), 'abs-discovery-'))
  D.sequelize = new (require('sequelize').Sequelize)({ dialect: 'sqlite', storage: ':memory:', logging: false })
  await D.buildModels()
  await D.sequelize.query('pragma foreign_keys=off')
  const library = { id: 'l', mediaType: 'book' }
  const user = { id: 'reader', checkCanAccessLibraryItem: (r) => !r.media.explicit }
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    await D.bookModel.create({ id, title: id, genres: ['Mystery'], tags: [], explicit: id === 'c', description: 'forensic detective mystery' })
    await D.libraryItemModel.create({ id, libraryId: id === 'e' ? 'other' : 'l', mediaType: 'book', mediaId: id, isMissing: id === 'd' })
  }
  process.env.ALLOW_PLUGINS = '1'
  delete process.env.DEV_PLUGINS_PATH
  fs.cpSync('examples/plugins/discovery', path.join(global.MetadataPath, 'plugins/discovery'), { recursive: true })
  await manager.loadPlugins()
  const plugin = manager.plugins[0]
  assert.equal(await manager.setEnabled(plugin, true), true)
  t.after(async () => {
    await manager.stop()
    await D.sequelize.close()
    fs.rmSync(global.MetadataPath, { recursive: true })
  })
  const request = (body = {}, actor = user) => plugin.onShelves({ library, user: actor }, body)
  const ids = (r) => r.shelves.flatMap((s) => s.items.map((i) => i.card.id)).sort()
  for (let i = 0; i < 30 && !ids(await request()).length; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(ids(await request()), ['a', 'b'])
  assert.deepEqual(ids(await request({ page: 'book', id: 'a' })), ['b'])
  assert.deepEqual(ids(await request({ dedicated: true })), ['a', 'b'])
  assert.equal(await request({ dedicated: true }, { ...user, checkCanAccessLibrary: () => false }), null)
  assert.deepEqual(ids(await request({ dedicated: true, query: 'Books like c' })), [])
  const home = await request()
  await request({ page: 'book', id: 'a', action: 'refresh' })
  assert.deepEqual((await request()).shelves, home.shelves)
  assert.equal(await request({ page: 'book', id: 'c' }), null)
  assert.deepEqual(ids(await request({ query: 'Books like a' })), ['b'])
  assert.deepEqual(ids(await request({ query: 'Books like c' })), [])
  assert.equal(await request({ inspect: true, cacheOnly: true }), null)
  assert((await request({ inspect: true, cacheOnly: true }, { ...user, isAdminOrUp: true })).diagnostics)
  assert.deepEqual(ids(await request({ action: 'dismiss', item: 'b' })), ['a'])
  assert.deepEqual(ids(await request({}, { ...user, id: 'second' })), ['a', 'b'])
  assert.equal((await request({ inspect: true })).diagnostics, undefined)
  const denied = { ...user, checkCanAccessLibraryItem: () => false }
  assert.deepEqual(ids(await request({ page: 'home' }, denied)), [])
  const admin = { ...user, isAdminOrUp: true }
  assert((await request({ inspect: true }, admin)).diagnostics)
  assert.deepEqual(ids(await request({ query: 'forensic detective' })), ['a'])
  // A genuinely disjoint description can enter via the catalog index alone.
  await D.bookModel.create({ id: 'polar', title: 'Winter', description: 'arctic rescue expedition', genres: [], tags: [] })
  await D.libraryItemModel.create({ id: 'polar', libraryId: 'l', mediaType: 'book', mediaId: 'polar' })
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  let sent = []
  global.fetch = async (url, options) => {
    const { input } = JSON.parse(options.body)
    sent.push(...input)
    return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) })
  }
  const cfg = { aiEnabled: true, catalogAI: true, embeddingModel: 'mock', embeddingUrl: 'https://example.invalid/v1' }
  assert.equal(await manager.onConfigSave(plugin, cfg, admin), true)
  for (let i = 0; i < 60 && (await request({}, admin)).status.embedded < 4; i++) await new Promise((resolve) => setTimeout(resolve, 80))
  assert(sent.some((s) => s.includes('arctic')))
  const viewed = { page: 'book', id: 'a' }
  assert.deepEqual(ids(await request(viewed)), [])
  const enabled = await request({ ...viewed, action: 'save', settings: { personal: true, ai: true, seriesFirst: true } })
  assert.deepEqual(ids(enabled), ['polar'])
  assert.deepEqual(ids(await request({ ...viewed, conventional: true })), [])
  await request({ action: 'save', settings: { personal: true, ai: false } })
  await D.libraryItemModel.destroy({ where: { id: 'polar' } })
  await D.libraryItemModel.destroy({ where: { id: 'a' } })
  assert.deepEqual(ids(await request()), [])
  await D.bookModel.create({ id: 'new', title: 'new', genres: ['Mystery'], tags: [] })
  await D.libraryItemModel.create({ id: 'new', mediaType: 'book', mediaId: 'new', libraryId: 'l' })
  for (let i = 0; i < 30 && !ids(await request()).length; i++) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(ids(await request()), ['new'])
})
test('series entry, continuation and completion modes', () => {
  const b = (sequence, done) => ({ id: String(sequence), series: [{ id: 's', sequence }], done, f: new Map() })
  const books = [b(1.5, false), b(0, false), b(1, false)]
  assert.equal(entities(books)[0].book.id, '1')
  books[2].done = books[1].done = true
  assert.equal(entities(books)[0].book.id, '1.5')
  books[0].done = true
  assert.equal(entities(books, 'exclude').length, 0)
  assert.equal(entities(books, 'include').length, 1)
})
test('thematic ranking versus genre baseline', () => {
  const make = (genre, text) => features({ authors: [], genres: [genre], description: text })
  const cases = [
    ['Fantasy', 'assassin palace betrayal poison rebellion'],
    ['History', 'submarine naval convoy torpedo blockade'],
    ['Mystery', 'forensic detective evidence murder witness']
  ]
  let hybrid = 0,
    genre = 0
  for (const [g, text] of cases) {
    const seed = make(g, text)
    const candidates = [make(g, 'gardening recipes'), make('Adventure', text), make('Romance', 'wedding')]
    const score = (x) => similarity(seed, x).score
    const prediction = candidates.slice().sort((a, b) => score(b) - score(a))[0]
    hybrid += Number(prediction === candidates[1])
    genre += Number(candidates.find((x) => x.has('g:' + g.toLowerCase())) === candidates[1])
  }
  console.log({ hybrid, genre, total: cases.length })
  assert.equal(hybrid, 3)
})
test('reader templates compile', () => {
  const compiler = require('../../client/node_modules/vue-template-compiler')
  for (const file of [
    'components/plugins/ReaderLink',
    'pages/library/_library/plugins/_slug',
    'components/plugins/ReaderShelves',
    'components/app/LazyBookshelf',
    'components/app/BookShelfCategorized',
    'pages/item/_id/index'
  ]) {
    const template = compiler.parseComponent(fs.readFileSync('client/' + file + '.vue', 'utf8')).template
    assert.deepEqual(compiler.compile(template.content).errors, [])
  }
})
test('optional inference rejects fabricated indices and reuses compatible vectors', async (t) => {
  const { rerank } = require('../../examples/plugins/discovery/optional')
  const vectors = require('../../examples/plugins/discovery/vectors')
  const db = require('../../examples/plugins/discovery/catalog').open(':memory:')
  const cfg = { endpoint: 'https://example.invalid/v1', model: 'test', embeddingUrl: 'https://example.invalid/v1', embeddingModel: 'vec' }
  const seed = { f: new Map([['g:mystery', 1]]) }
  const pool = [{ ...seed, score: 1 }]
  const original = global.fetch
  t.after(() => {
    global.fetch = original
    db.close()
  })
  let calls = 0
  global.fetch = async (url) => {
    calls++
    return Response.json(url.pathname.endsWith('embeddings') ? { data: [{ index: 0, embedding: [3, 4] }] } : { choices: [{ message: { content: '[99]' } }] })
  }
  rerank(db, cfg, 'reader', pool, [seed])
  vectors(db, cfg, [seed], pool)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(db.aiError, true)
  assert.equal(pool[0].score, 1)
  vectors(db, cfg, [seed], pool)
  assert.equal(pool[0].score, 1.35)
  assert.equal(calls, 2)
})
test('LSH finds independent candidates with zero term overlap and enforces model, dimension, revision and library', () => {
  const db = require('../../examples/plugins/discovery/catalog').open(':memory:')
  const cfg = { embeddingUrl: 'http://localhost/v1', embeddingModel: 'example' }
  const seed = { id: 'one', lib: 'a', series: [], added: 0, f: features({ description: 'ice polar' }) }
  const other = { ...seed, id: 'two', f: features({ description: 'arctic rescue' }) }
  for (const b of [seed, other, { ...other, id: 'three', lib: 'b' }, { ...other, id: 'four' }]) {
    db.update(b)
    db.semantic.put(b, cfg, b.id === 'four' ? [1, 0, 0] : [1, 0])
  }
  const found = (source = seed, config = cfg) => [...db.semantic.search('a', config, [source]).keys()]
  assert(!db.search('a', [seed], 2).includes('two'))
  assert.deepEqual(found(), ['two'])
  assert.deepEqual(found(seed, { ...cfg, embeddingModel: 'different' }), [])
  assert.deepEqual(found({ ...seed, f: new Map() }), [])
  db.update({ ...other, f: features({ description: 'volcano' }) })
  assert.deepEqual(found(), [])
  db.semantic.put(other, cfg, [1, 0])
  db.remove('two')
  assert.deepEqual(found(), [])
  db.close()
})
test('generic genre alone is weak, aliases and phrases are normalized', () => {
  const isolated = features({ genres: ['Sci-Fi'] })
  assert.deepEqual(isolated, features({ genres: ['SCIENCE FICTION'] }))
  assert(similarity(isolated, isolated).score < 0.03)
  assert(features({ description: 'Political intrigue and intrigue' }).has('p:political intrigue'))
})
test('diversity trades some similarity for different authors and interests', () => {
  const pool = () =>
    ['x', 'x', 'y'].map((author, i) => {
      const book = { author, series: [], work: i }
      return { book, books: [book], score: 1 - i * 0.1, cluster: author, f: features({ tags: [author] }) }
    })
  assert.deepEqual(
    select(pool(), 0, 2).map((e) => e.book.author),
    ['x', 'x']
  )
  assert.deepEqual(
    select(pool(), 4, 2).map((e) => e.book.author),
    ['x', 'y']
  )
})
test('persistent jobs deduplicate and survive reopen', () => {
  const dir = fs.mkdtempSync('/tmp/discovery-queue-'),
    file = path.join(dir, 'index')
  const { open } = require('../../examples/plugins/discovery/catalog')
  let db = open(file)
  db.enqueue('item', 'a', 42)
  db.enqueue('item', 'a', 43)
  db.close()
  db = open(file)
  assert.deepEqual(
    db.all('select due from jobs').map((x) => x.due),
    [42]
  )
  db.close()
  fs.rmSync(dir, { recursive: true })
})
test('provider lookup is read-only, requires identifier and caches negative responses', async () => {
  const db = require('../../examples/plugins/discovery/catalog').open(':memory:')
  const { enrich } = require('../../examples/plugins/discovery/optional')
  const b = Object.freeze({ id: 'b', title: 'Example', author: 'A', asin: 'A123' })
  let count = 0
  const finder = {
    search: async (item) => {
      assert.equal(item, null)
      count++
      return [{ title: 'Example', asin: 'wrong', description: 'forged' }]
    }
  }
  await enrich(db, finder, 'configured', b)
  assert.equal(db.get('extra:b').description, '')
  db.nextLookup = 0
  await enrich(db, finder, 'configured', b)
  assert.equal(count, 1)
  db.close()
})
test('offline query parsing honors library filters', () => {
  const parse = require('../../examples/plugins/discovery/query')
  const query = parse('Long unread series with political intrigue')
  assert(query.long && query.series && query.unread && query.f.has('p:political intrigue'))
})
test('profile balances distinct interests and retains explicit negatives', () => {
  const profile = require('../../examples/plugins/discovery/profile')
  const seed = (id, topic, weight = 1) => ({ id, work: id, series: [], author: topic, f: features({ tags: [topic] }), weight })
  const result = profile([
    seed('a', 'dragons'),
    seed('b', 'dragons'),
    seed('c', 'dragons'),
    seed('d', 'history'),
    seed('e', 'thriller', -2),
    seed('f', 'space', 3)
  ])
  assert.deepEqual(
    result.map((x) => x.id),
    ['f', 'a', 'd', 'b', 'e']
  )
  assert.equal(result[1].cluster, result[3].cluster)
})
test('Discover sections reuse eligible candidates and respect hidden sections and work identities', () => {
  const { additional } = require('../../examples/plugins/discovery/sections')
  function entity(id, work, anchor) {
    const book = { id, work, author: id, series: [], card: { id }, added: Date.now() }
    return { book, books: [book], anchor, score: 1, f: new Map(), evidence: { interest: 0.9, novelty: 1 } }
  }
  const pool = [entity('a', 'same'), entity('edition', 'same'), entity('b', 'new', 'Favorite'), entity('c', 'third'), entity('d', 'fourth')]
  const selected = [pool[0]]
  const shelves = additional(pool, selected, [{ title: 'Favorite', weight: 3, work: 'source' }], { hidden: ['recent'], diversity: 2 }, 10)
  assert.equal(shelves[0].label, 'Because you enjoyed Favorite')
  assert(!shelves.some((s) => s.label === 'Newly added'))
  assert.deepEqual(shelves.flatMap((s) => s.items.map((i) => i.card.id)).sort(), ['b', 'c', 'd'])
})
