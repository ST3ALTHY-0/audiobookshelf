const { read } = require('./catalog')
const { model, input, revision } = require('./semantic')
const vectors = require('./vectors')
const { enrich } = require('./optional')
function jobs(ctx, db) {
  const D = ctx.Database
  const hooks = []
  function watch(name, callback) {
    const target = D.models[name]
    for (const event of ['afterSave', 'afterDestroy']) {
      const key = 'discovery-' + event
      target.addHook(event, key, (row, options) => {
        const notify = () => {
          try {
            if (!db.closed) callback(row)
          } catch {
            db.error = true
          }
        }
        if (options.transaction) options.transaction.afterCommit(notify)
        else notify()
      })
      hooks.push(() => target.removeHook(event, key))
    }
  }
  watch('libraryItem', (row) => db.enqueue('item', row.id))
  watch('book', (row) => db.enqueue('media', row.id))
  watch('bookSeries', (row) => db.enqueue('media', row.bookId))
  watch('bookAuthor', (row) => db.enqueue('media', row.bookId))
  watch('series', (row) => db.run("insert or ignore into jobs(kind,id,due) select 'item',id,0 from terms where k=?", 's:' + row.id))
  const pending = (kind, n) => db.all('select * from jobs where kind=? and due<=? order by due limit ?', kind, Date.now(), n)
  const done = (j) => db.run('delete from jobs where kind=? and id=? and due=?', j.kind, j.id, j.due)
  function retry(j) {
    db.run('update jobs set attempt=attempt+1,due=? where kind=? and id=?', Date.now() + Math.min(86400000, 30000 * 2 ** j.attempt), j.kind, j.id)
  }
  async function processBatch(kind, n, cfg) {
    const list = pending(kind, n)
    if (!list.length) return
    const ids = list.map((x) => x.id)
    try {
      const rows = await read(D, kind === 'media' ? { mediaId: ids } : { id: ids }, null, db)
      if (db.closed) return
      const valid = rows.filter((b) => !b.skip)
      if (kind === 'embed') {
        const books = valid.filter((b) => input(b))
        if (books.length) {
          await vectors(db, cfg, books, [], true)
          if (db.closed) return
          // Link the cached response only if the catalog revision is still current.
          const fresh = await read(D, { id: ids }, null, db)
          if (db.closed) return
          const same = books.filter((b) => fresh.some((x) => !x.skip && x.id === b.id && revision(x) === revision(b)))
          if (same.length) db.batch(() => vectors(db, cfg, same, [], true, true))
        }
      } else if (kind === 'metadata') {
        if (valid[0]?.missing) await enrich(db, ctx.finder, cfg.provider, valid[0], cfg.lookupSeconds)
      } else {
        for (const b of valid) db.update(b)
        if (kind === 'item') for (const id of ids) if (!valid.some((b) => b.id === id)) db.remove(id)
      }
      if (db.closed) return
      for (const j of list) {
        const b = valid.find((b) => b.id === j.id)
        if (
          kind === 'embed' &&
          b &&
          input(b) &&
          !db.all('select id from embeddings where id=? and model=? and revision=?', b.id, model(cfg), revision(b)).length
        ) {
          retry(j)
          continue
        }
        if (kind === 'metadata' && b?.missing) {
          const extra = db.get('extra:' + j.id)
          if (!extra || extra.until <= Date.now()) {
            retry(j)
            continue
          }
          db.run("update jobs set due=?,attempt=0 where kind='metadata' and id=?", extra.until, j.id)
          if (extra.description) db.enqueue('item', j.id)
        } else done(j)
      }
    } catch {
      if (!db.closed) {
        db.error = true
        for (const j of list) retry(j)
      }
    }
  }
  function loop(kind, delay) {
    let busy = false
    const timer = setInterval(async () => {
      const cfg = ctx.pluginInstance.config || {}
      if (db.closed || busy || cfg.paused) return
      busy = true
      try {
        if (kind === 'metadata' && (!cfg.catalogMetadata || !cfg.provider || cfg.pauseMetadata || db.nextLookup > Date.now())) return
        if (kind === 'embed') {
          if (!cfg.aiEnabled || !cfg.catalogAI || !cfg.embeddingModel || !cfg.embeddingUrl || db.embeddingBusy || db.nextEmbedding > Date.now()) return
          if (db.get('model') !== model(cfg)) {
            db.run("insert or replace into jobs(kind,id,due) select 'embed',id,0 from docs")
            db.set('model', model(cfg))
          }
        }
        await processBatch(kind, kind === 'metadata' ? 1 : kind === 'embed' ? Math.min(16, Math.max(1, Number(cfg.batch) || 8)) : 32, cfg)
      } catch {
        db.error = true
      } finally {
        busy = false
      }
    }, delay)
    hooks.push(() => clearInterval(timer))
  }
  loop('item', 500)
  loop('media', 750)
  loop('embed', 2000)
  loop('metadata', 3000)
  return () => {
    db.closed = true
    for (const dispose of hooks) dispose()
  }
}
module.exports = jobs
