const { DatabaseSync } = require('node:sqlite')
const { clean, features } = require('./rank')
function open(path) {
  const db = new DatabaseSync(path)
  db.exec(`pragma journal_mode=wal; pragma synchronous=normal; pragma wal_autocheckpoint=8192; pragma cache_size=-32768;
 create table if not exists docs(id text primary key,lib text,rev text,added integer);
 create index if not exists recent on docs(lib,added desc);
 create table if not exists terms(lib text,k text,id text,primary key(lib,k,id)) without rowid;
 create index if not exists reverse_terms on terms(id);
 create table if not exists state(k text primary key,v text);
 pragma user_version=2`)
  function batch(fn) {
    db.exec('begin')
    try {
      fn()
      db.exec('commit')
    } catch (e) {
      db.exec('rollback')
      throw e
    }
  }
  const semantic = require('./semantic').index(db)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const enqueue = (kind, id, due = Date.now()) =>
    run('insert into jobs(kind,id,due) values(?,?,?) on conflict(kind,id) do update set due=min(due,excluded.due)', kind, id, due)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const get = (k) => JSON.parse(db.prepare('select v from state where k=?').get(k)?.v || 'null')
  const set = (k, v) => db.prepare('insert or replace into state values(?,?)').run(k, JSON.stringify(v))
  const insert = db.prepare('insert into terms values(?,?,?)')
  const cache = new Map()
  function update(b) {
    const keys = [...b.f.keys(), ...b.series.map((s) => 's:' + s.id)]
    for (const name of [b.title, ...b.series.map((s) => s.name)]) if (clean(name)) keys.push('name:' + clean(name))
    const rev = require('node:crypto')
      .createHash('sha256')
      .update(JSON.stringify([2, b.lib, b.title, b.asin, b.isbn, b.series, ...new Set(keys)]))
      .digest('hex')
    if (db.prepare('select rev from docs where id=?').get(b.id)?.rev === rev) return
    cache.delete(b.lib)
    const outer = db.isTransaction
    if (!outer) db.exec('begin')
    try {
      db.prepare('delete from terms where id=?').run(b.id)
      db.prepare('insert or replace into docs values(?,?,?,?)').run(b.id, b.lib, rev, b.added)
      for (const key of new Set(keys)) insert.run(b.lib, key, b.id)
      semantic.remove(b.id)
      enqueue('embed', b.id)
      if (b.missing && (b.asin || b.isbn)) enqueue('metadata', b.id)
      if (!outer) db.exec('commit')
    } catch (e) {
      if (!outer) db.exec('rollback')
      throw e
    }
  }
  function search(lib, seeds, d, scope) {
    if (!scope) return retrieve(lib, seeds, d)
    const key = JSON.stringify([scope, d, seeds.map((b) => [b.id, [...b.f]])])
    if (!cache.has(lib)) cache.set(lib, new Map())
    const entries = cache.get(lib)
    if (!entries.has(key)) {
      if (entries.size >= 32) entries.delete(entries.keys().next().value)
      entries.set(key, retrieve(lib, seeds, d))
    }
    return entries.get(key).slice()
  }
  function retrieve(lib, seeds, d) {
    const frequencies = new Map(),
      hits = new Map()
    const idf = (k) => {
      if (!frequencies.has(k)) {
        const n = all('select count(*) n from (select 1 from terms where lib=? and k=? limit 501)', lib, k)[0].n
        frequencies.set(k, Math.log(1 + 500 / (1 + n)))
      }
      return frequencies.get(k)
    }
    for (const b of seeds) {
      const ordered = [...b.f]
        .filter(([k]) => !k.startsWith('p:'))
        .slice(0, 80)
        .filter(([k]) => idf(k) < Math.log(251) || b.id === 'query')
        .sort(([k, v], [l, w]) => w * idf(l) - v * idf(k))
      for (const [k, v] of [...ordered.filter(([k]) => !k.startsWith('t:')).slice(0, 6), ...ordered.filter(([k]) => k.startsWith('t:')).slice(0, 8 + d * 2)]) {
        for (const { id } of all('select id from terms where lib=? and k=? limit 80', lib, k)) hits.set(id, (hits.get(id) || 0) + v * idf(k))
      }
    }
    return [...hits.keys()].sort((a, b) => hits.get(b) - hits.get(a)).slice(0, 100 + d * 25)
  }
  function remove(id) {
    semantic.remove(id)
    run('delete from jobs where id=?', id)
    const prior = all('select lib from docs where id=?', id)[0]
    if (prior) cache.delete(prior.lib)
    db.prepare('delete from terms where id=?').run(id)
    db.prepare('delete from docs where id=?').run(id)
    db.prepare('delete from state where k=?').run('extra:' + id)
  }
  return { batch, semantic, run, enqueue, clear: () => cache.clear(), all, get, set, update, remove, search, close: () => db.close() }
}
async function read(D, where, user, store, limit = 400) {
  const rows = await D.libraryItemModel.findAll({
    where: { ...where, mediaType: 'book' },
    attributes: ['id', 'libraryId', 'mediaId', 'mediaType', 'isMissing', 'isInvalid', 'createdAt', 'updatedAt'],
    include: [
      {
        model: D.bookModel,
        attributes: ['id', 'title', 'description', 'genres', 'tags', 'explicit', 'narrators', 'coverPath', 'asin', 'isbn'],
        include: [
          { model: D.authorModel, attributes: ['name'] },
          { model: D.seriesModel, attributes: ['id', 'name', 'libraryId'] }
        ]
      }
    ],
    order: [['id', 'ASC']],
    limit
  })
  return rows.map((r) => {
    const m = r.media
    if (!m || r.isMissing || r.isInvalid || (user && !user.checkCanAccessLibraryItem({ libraryId: r.libraryId, media: m }))) return { id: r.id, skip: true }
    const author = clean(m.authors[0]?.name)
    const series = m.series.filter((s) => s.libraryId === r.libraryId).map((s) => ({ id: s.id, name: s.name, sequence: s.bookSeries?.sequence }))
    const extra = store.get('extra:' + r.id)
    const description = m.description || (extra?.title === m.title && extra.author === author && extra.until > Date.now() ? extra.description : '')
    const b = {
      id: r.id,
      lib: r.libraryId,
      mid: m.id,
      added: +r.createdAt,
      author,
      series,
      title: m.title,
      asin: m.asin,
      isbn: m.isbn,
      missing: !m.description,
      work: author && clean(m.title) ? clean(m.title) + '|' + author + '|' + series.map((s) => s.sequence).join() : r.id,
      f: features({
        authors: m.authors,
        narrators: m.narrators,
        tags: m.tags,
        genres: m.genres,
        description
      }),
      card: {
        id: r.id,
        updatedAt: +r.updatedAt,
        media: { coverPath: m.coverPath ? 'local' : null, metadata: { title: m.title, authors: m.authors.map((a) => ({ name: a.name })) } }
      }
    }
    return b
  })
}
module.exports = { open, read }
