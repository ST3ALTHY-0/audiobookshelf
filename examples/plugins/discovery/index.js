const { open, read } = require('./catalog')
const { clean, average, similarity, entities, select } = require('./rank')
const { rerank, enrich } = require('./optional')
let D, store, instance
exports.init = (ctx) => {
  D = ctx.Database
  instance = ctx.pluginInstance
  const db = (store = open(require('node:path').join(global.MetadataPath, 'discovery.sqlite')))
  const started = Date.now()
  db.scanned = 0
  const stopJobs = require('./jobs')(ctx, db)
  let timer,
    stopped = false
  async function tick() {
    timer = null
    let delay = 150
    try {
      if (instance.config?.paused) {
        delay = 5000
        return
      }
      const cursor = db.get('cursor')
      const rows = await read(D, cursor ? { id: { [Symbol.for('gt')]: cursor } } : {}, null, db, 64)
      if (stopped) return
      // Reconcile only the key range covered by this batch, including deleted rows.
      const live = new Set(rows.filter((b) => !b.skip).map((b) => b.id))
      const end = rows.length === 64 ? rows.at(-1).id : null
      for (const { id } of db.all('select id from docs where id>?' + (end ? ' and id<=?' : ''), ...[cursor || '', ...(end ? [end] : [])]))
        if (!live.has(id)) db.remove(id)
      db.batch(() => {
        for (const b of rows) if (!b.skip) db.update(b)
      })
      db.set('cursor', rows.length === 64 ? rows.at(-1).id : null)
      if (rows.length < 64) delay = 86400000
      db.scanned += rows.length
      db.rate = (db.scanned * 1000) / (Date.now() - started)
      db.error = false
    } catch {
      db.error = true
      delay = 30000
    } finally {
      if (!stopped) timer = setTimeout(tick, delay)
    }
  }
  db.restart = () => {
    if (!timer) return
    clearTimeout(timer)
    db.set('cursor', null)
    timer = setTimeout(tick, 100)
  }
  timer = setTimeout(tick, 100)
  ctx.onDispose(() => {
    stopped = true
    clearTimeout(timer)
    stopJobs()
    db.close()
  })
}
exports.onConfigSave = (_, cfg) => {
  for (const endpoint of [cfg.endpoint, cfg.embeddingUrl]) {
    if (!endpoint) continue
    try {
      const u = new URL(endpoint)
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) throw Error()
    } catch {
      return { error: 'Use an HTTP(S) base URL without credentials, query or fragment' }
    }
  }
  return { config: cfg }
}
const clamp = (n, min, max, fallback) => (Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback)
exports.onShelves = async ({ user, library, finder }, input = {}) => {
  if (input?.cacheOnly && input.action) return null
  const lib = library.id,
    cfg = instance.config || {}
  if (library.mediaType !== 'book' || !input || typeof input !== 'object' || user.isActive === false) return null
  if (user.checkCanAccessLibrary && !user.checkCanAccessLibrary(lib)) return null
  if (input.id !== undefined && (typeof input.id !== 'string' || input.id.length > 100)) return null
  const key = JSON.stringify([lib, user.id])
  const page = ['book', 'series'].includes(input.page) ? input.page : 'home'
  const dedicated = page === 'home' && input.dedicated === true
  const context = dedicated ? 'discover' : page
  if (!dedicated && cfg[page + 'Disabled']) return null
  const p = store.get(key) || { feedback: {}, settings: {}, rotation: 0 }
  if (input.action === 'reset') {
    p.settings = {}
    p.feedback = {}
    p.rotation = 0
  }
  if (input.action === 'restore') for (const id in p.feedback) if (p.feedback[id] === 'dismiss') delete p.feedback[id]

  if (input.action === 'clearCache' && user.isAdminOrUp) store.clear()
  if (input.action === 'retry' && user.isAdminOrUp) store.run('update jobs set due=0,attempt=0 where attempt>0')
  if (input.action === 'repair' && user.isAdminOrUp && typeof input.id === 'string') {
    if (page === 'book') store.enqueue('item', input.id)
    if (page === 'series') store.run("insert or replace into jobs(kind,id,due) select 'item',id,0 from terms where lib=? and k=?", lib, 's:' + input.id)
  }
  const settings = {
    hidden: [],
    hours: clamp(cfg.hours, 1, 720, 24),
    personal: true,
    ai: false,
    diversity: clamp(cfg.diversity, 0, 4, 2),
    seriesFirst: !cfg.booksFirst,
    home: 'reduce',
    book: 'include',
    series: 'include',
    ...p.settings
  }
  if (input.action === 'save') {
    for (const k of ['personal', 'ai', 'seriesFirst']) settings[k] = input.settings?.[k] === true
    for (const k of ['home', 'book', 'series']) if (['exclude', 'include', 'reduce'].includes(input.settings?.[k])) settings[k] = input.settings[k]
    settings.diversity = clamp(input.settings?.diversity, 0, 4, 2)
    if (Array.isArray(input.settings?.hidden)) settings.hidden = Object.keys(require('./sections').names).filter((k) => input.settings.hidden.includes(k))
    settings.hours = clamp(input.settings?.hours, 1, 720, settings.hours)
    p.settings = settings
  }
  const load = async (where) => (await read(D, { libraryId: lib, ...where }, user, store)).filter((b) => !b.skip)
  if (['like', 'dislike', 'dismiss'].includes(input.action) && typeof input.item === 'string' && (await load({ id: input.item })).length)
    p.feedback[input.item] = input.action
  if (input.action === 'reindex' && user.isAdminOrUp) store.restart()
  if (input.action) store.set(key, p)
  const progress = await D.mediaProgressModel.findAll({ where: { userId: user.id }, order: [['updatedAt', 'DESC']], limit: 500 })
  const byMedia = new Map(progress.map((r) => [r.mediaItemId, r]))
  const decorate = (b) => {
    const r = byMedia.get(b.mid),
      action = p.feedback[b.id]
    b.done = !!r?.isFinished
    b.weight =
      action === 'like'
        ? 3
        : action === 'dislike'
        ? -2
        : (b.done ? 0.8 : r?.progress > 0.3 ? 0.4 : 0) * (0.65 + 0.35 * Math.exp(-Math.max(0, Date.now() - Number(r?.updatedAt || 0)) / 15552000000))
    return b
  }
  const members = (id) => store.all('select id from terms where lib=? and k=? limit 80', lib, 's:' + id).map((x) => x.id)
  const focus =
    page === 'home'
      ? []
      : typeof input.id === 'string'
      ? (await load({ id: page === 'book' ? input.id : members(input.id) })).filter((b) => page === 'book' || b.series.some((s) => s.id === input.id))
      : []
  if (page !== 'home' && !focus.length) return null
  const seeds = settings.personal
    ? [...(await load({ id: Object.keys(p.feedback).slice(-100) })), ...(await load({ mediaId: progress.slice(0, 160).map((r) => r.mediaItemId) }))]
    : []
  const interests = require('./profile')(seeds.map(decorate))
  const query = page === 'home' ? require('./query')(input.query) : null
  if (query?.reference) {
    const matches = await load({ id: store.all('select id from terms where lib=? and k=? limit 80', lib, 'name:' + query.reference).map((row) => row.id) })
    const seriesMatches = matches.filter((b) => b.series.some((s) => clean(s.name) === query.reference))
    const books = matches.filter((b) => clean(b.title) === query.reference)
    if (new Set(seriesMatches.flatMap((b) => b.series.filter((s) => clean(s.name) === query.reference).map((s) => s.id))).size === 1)
      focus.push(...seriesMatches)
    else if (!seriesMatches.length && new Set(books.map((b) => b.work)).size === 1) focus.push(...books)
    query.f = average(focus)
  }
  const signals = focus.length ? focus : query ? [query] : interests.filter((b) => b.weight > 0)
  const d = settings.diversity
  const cacheOnly = input.cacheOnly === true
  if (cacheOnly && (!user.isAdminOrUp || input.inspect !== true)) return null
  const useAI = cfg.aiEnabled === true && settings.ai && settings.personal && input.conventional !== true
  const conventional = store.search(lib, signals.slice(0, 8), d, key)
  let semantic = new Map()
  if (useAI && cfg.catalogAI && cfg.embeddingModel && cfg.embeddingUrl)
    try {
      if (query) require('./vectors')(store, cfg, signals, [], false, false, cacheOnly)
      semantic = store.semantic.search(lib, cfg, signals)
    } catch {
      store.aiError = true
    }
  const ids = [...semantic.keys(), ...conventional]
  if (!focus.length) {
    for (const b of interests) if (b.weight > 0 && b.series.length) ids.push(...members(b.series[0].id).slice(0, 15))
    ids.push(...store.all('select id from docs where lib=? order by added desc limit 100', lib).map((r) => r.id))
  }
  let rows = await load({ id: [...new Set(ids)].slice(0, 320) })
  const extra = new Set()
  for (const b of rows) for (const s of b.series) if (extra.size < 300) for (const id of members(s.id)) extra.add(id)
  if (extra.size) rows = [...new Map([...rows, ...(await load({ id: [...extra] }))].map((b) => [b.id, b])).values()]
  // Completion policy must also apply to titles older than the recent profile window.
  const older = rows.filter((b) => !byMedia.has(b.mid)).map((b) => b.mid)
  if (older.length) for (const r of await D.mediaProgressModel.findAll({ where: { userId: user.id, mediaItemId: older } })) byMedia.set(r.mediaItemId, r)
  const blocked = new Set(focus.flatMap((b) => [b.work, ...b.series.map((s) => s.id)]))
  for (const b of rows) if (['dismiss', 'dislike'].includes(p.feedback[b.id])) blocked.add(b.work)
  rows = rows.filter((b) => !blocked.has(b.work) && !b.series.some((s) => blocked.has(s.id))).map(decorate)
  const completedWorks = new Set(rows.filter((b) => b.done).map((b) => b.work))
  for (const b of rows) if (completedWorks.has(b.work)) b.done = true
  const target = query ? query.f : average(focus)
  const freq = new Map()
  for (const b of rows) for (const k of b.f.keys()) freq.set(k, (freq.get(k) || 0) + 1)
  const rarity = (k) => 1 + Math.log((rows.length + 1) / (1 + (freq.get(k) || 0)))

  const inspect = user.isAdminOrUp && input.inspect === true
  const rejected = []
  const scope = JSON.stringify(['exposure', key, context, page === 'home' ? '' : input.id])
  const exposure = store.get(scope) || {}
  const manual = (exposure.manual || 0) + Number(input.action === 'refresh')
  const rotation = p.rotation + manual + Math.floor(Date.now() / (3600000 * settings.hours))
  const pool = []
  for (const e of entities(rows, settings[page])) {
    if (query?.reference && !focus.length) continue
    if ((page === 'series' || query?.series) && !e.s) continue
    if (
      (query?.completed && !e.books.every((b) => b.done)) ||
      (query?.unread && e.books.some((b) => b.done || byMedia.has(b.mid))) ||
      (query?.long && e.books.length < 4)
    )
      continue
    let best = 0,
      negative = 0,
      why = ''
    for (const seed of interests) {
      const hit = similarity(seed.f, e.f, rarity)
      if (seed.weight < 0) negative = Math.max(negative, hit.score)
      else if (hit.score * Math.sqrt(seed.weight) > best) {
        best = hit.score * Math.sqrt(seed.weight)
        e.cluster = seed.cluster
        e.anchor = seed.title
        why = hit.why
      }
    }
    let cosine = 0
    for (const b of e.books) {
      const hit = semantic.get(b.id)
      if (hit && hit.revision === require('./semantic').revision(b)) cosine = Math.max(cosine, hit.score)
    }
    const semanticScore = Math.max(0, (cosine - 0.43) / 0.57)
    let relevance = best
    let score = Math.max(best, semanticScore * 0.85)
    if (focus.length || query?.f.size) {
      const hit = similarity(target, e.f, rarity)
      if (!cosine && (!hit.score || ![...target.keys()].some((k) => !k.startsWith('a:') && e.f.has(k)))) {
        if (inspect) rejected.push({ title: e.book.title, reason: 'No independent content evidence' })
        continue
      }
      relevance = hit.score
      score = Math.max(hit.score, semanticScore * 0.85) * (1 + 0.15 * best)
      why = hit.why
    } else if (!signals.length || query) score = 0.2 + Math.min(0.15, e.f.size / 300)
    else if (e.books.some((b) => b.done) && e.books.some((b) => !b.done)) {
      score += 0.25
    }
    if (query?.less && (e.f.has('g:romance') || e.f.has('t:romance'))) score *= 0.3
    if (score < 0.055 - 0.01 * d) {
      if (inspect) rejected.push({ title: e.book.title, reason: 'Below threshold', score })
      continue
    }
    const jitter =
      require('node:crypto')
        .createHash('sha1')
        .update(e.book.id + rotation)
        .digest()[0] / 255
    const novelty = (exposure.rotation === rotation ? exposure.previous : exposure.ids)?.includes(e.book.id) ? 1 - 0.12 * d : 1
    e.evidence = {
      source: [conventional.some((id) => e.books.some((b) => b.id === id)) ? 'terms' : null, cosine ? 'semantic' : null].filter(Boolean),
      cosine,
      relevance,
      interest: best,
      anchor: e.anchor,
      descriptionCoverage: e.books.filter((b) => !b.missing).length / e.books.length,
      shared: inspect ? [...target.keys()].filter((k) => e.f.has(k)).slice(0, 8) : undefined,
      negative,
      match: why,
      completion: e.factor,
      novelty
    }
    e.score = novelty * score * e.factor * (1 - 0.75 * negative) * (1 + 0.25 * jitter)
    e.beforeAI = e.score
    e.reason =
      semanticScore * 0.85 > relevance
        ? 'Related description embedding'
        : why
        ? { 'a:': 'Author', 'g:': 'Genre or tag', 'n:': 'Narrator', 'p:': 'Shared phrase', 't:': 'Shared keyword' }[why.slice(0, 2)] + ' · ' + why.slice(2)
        : cosine
        ? 'Related description embedding'
        : 'Library selection'
    pool.push(e)
  }
  pool.sort((a, b) => b.score - a.score)
  if (useAI)
    try {
      require('./vectors')(store, cfg, signals, pool, false, false, cacheOnly)
      rerank(store, cfg, key, pool, signals, cacheOnly)
    } catch {
      store.aiError = true
    }
  if (!cfg.pauseMetadata && !cfg.paused && !inspect)
    enrich(
      store,
      finder,
      cfg.provider,
      [...signals, ...rows].find((b) => b.missing && (b.asin || b.isbn) && !(store.get('extra:' + b.id)?.until > Date.now())),
      cfg.lookupSeconds
    ).catch(() => {})
  const selected = []
  const shelves = [],
    displayed = new Set()
  for (const series of settings.seriesFirst ? [true, false] : [false, true]) {
    const picks = select(
      pool.filter((e) => !!e.s === series && !e.books.some((b) => displayed.has(b.work))),
      d,
      cacheOnly ? 20 : Math.min(clamp(cfg.limit, 1, 24, 10), dedicated && !query ? Math.max(2, Math.ceil(pool.length / 4)) : 24)
    )
    selected.push(...picks)
    for (const pick of picks) for (const b of pick.books) displayed.add(b.work)
    if (picks.length)
      shelves.push({
        label: (focus.length ? 'Similar ' : signals.length ? 'Recommended ' : 'Explore ') + (series ? 'series' : 'books'),
        items: picks.map((e) => ({ card: e.book.card, series: e.s, reason: e.reason }))
      })
  }
  if (dedicated && !query) shelves.push(...require('./sections').additional(pool, selected, signals, settings, clamp(cfg.limit, 1, 24, 10)))
  if (!inspect && exposure.rotation !== rotation && !query)
    store.set(scope, { manual, rotation, ids: selected.map((e) => e.book.id), previous: exposure.ids || [] })
  const dashboard = user.isAdminOrUp && input.dashboard === true
  const diagnostics = inspect
    ? {
        candidates: pool.slice(0, 100).map((e) => ({
          title: e.s?.name || e.book.title,
          ...e.evidence,
          beforeAI: e.beforeAI,
          score: e.score,
          selected: e.selectedScore,
          rank: selected.indexOf(e) + 1,
          members: e.books.length,
          decision: selected.includes(e) ? 'selected' : 'cutoff or diversity',
          aiMultiplier: e.score / e.beforeAI
        })),
        rejected: rejected.slice(0, 50)
      }
    : undefined
  return {
    diagnostics,
    settings,
    sections: require('./sections').names,
    shelves,
    aiAvailable: cfg.aiEnabled === true && !!((cfg.endpoint && cfg.model) || (cfg.embeddingUrl && cfg.embeddingModel)),
    status: user.isAdminOrUp
      ? {
          details: dashboard
            ? {
                catalogBooks: await D.libraryItemModel.count({ where: { libraryId: lib, mediaType: 'book' } }),
                catalogSeries: await D.seriesModel.count({ where: { libraryId: lib } }),
                indexedSeries: store.all("select count(distinct k) n from terms where lib=? and k>='s:' and k<'s;'", lib)[0].n,
                rate: Math.round(store.rate || 0),
                scanned: store.scanned,
                active: [store.lookup ? 'metadata' : null, store.embeddingBusy ? 'embedding' : null, store.busy ? 'ranking' : null].filter(Boolean)
              }
            : undefined,
          pending: store.all('select kind,count(*) n,sum(attempt>0) failed from jobs group by kind'),
          embedded: store.all('select count(*) n from embeddings where lib=? and model=?', lib, require('./semantic').model(cfg))[0].n,
          bytes: store.all('pragma page_count')[0].page_count * store.all('pragma page_size')[0].page_size,
          indexed: store.all('select count(*) n from docs where lib=?', lib)[0].n,
          paused: !!cfg.paused,
          indexError: !!store.error,
          aiError: !!store.aiError,
          providerError: !!store.providerError
        }
      : null
  }
}
