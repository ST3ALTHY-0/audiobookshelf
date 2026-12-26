// Semantic second pass over a bounded, already-authorized candidate set.
const { createHash } = require('node:crypto')
function vectors(db, cfg, signals, pool, batch = false, link = false, cacheOnly = false) {
  if (!cfg.embeddingUrl || !cfg.embeddingModel || !signals.length || (!batch && !pool.length && signals[0].id !== 'query')) return
  const url = new URL(cfg.embeddingUrl.replace(/\/$/, '') + '/embeddings')
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  const missing = new Map()
  function vector(b) {
    const input = require('./semantic').input(b)
    if (!input) return
    const key =
      'vector:' +
      createHash('sha256')
        .update(JSON.stringify([1, url.href, cfg.embeddingModel, input]))
        .digest('hex')
    const record = db.get(key)
    if (!record && missing.size < 16) missing.set(key, input)
    if (b.id === 'query' && record) b.queryVector = record.values
    if (link && record) db.semantic.put(b, cfg, record.values)
    return record?.values
  }
  const targets = signals
    .slice(0, batch ? 16 : 4)
    .map(vector)
    .filter(Boolean)
  for (const candidate of pool.slice(0, 40)) {
    const v = vector(candidate)
    if (!v) continue
    let best = 0
    for (const t of targets)
      if (t.length === v.length)
        best = Math.max(
          best,
          t.reduce((sum, x, i) => sum + x * v[i], 0)
        )
    candidate.score *= 1 + 0.35 * best
  }
  if (cacheOnly || link || !missing.size || db.embeddingBusy || db.nextEmbedding > Date.now()) return
  db.embeddingBusy = true
  const headers = { 'Content-Type': 'application/json' }
  if (url.origin === process.env.DISCOVERY_AI_ORIGIN && process.env.DISCOVERY_AI_KEY) headers.Authorization = 'Bearer ' + process.env.DISCOVERY_AI_KEY
  const keys = [...missing.keys()]
  return fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(Math.min(60000, Math.max(1000, Number(cfg.timeout) || 8000))),
    headers,
    body: JSON.stringify({ model: cfg.embeddingModel, input: [...missing.values()] })
  })
    .then(async (response) => {
      if (!response.ok) throw Error()
      let text = ''
      for await (const bytes of response.body) {
        text += Buffer.from(bytes).toString()
        if (text.length > 1500000) throw Error()
      }
      const { data } = JSON.parse(text)
      if (!Array.isArray(data) || data.length !== keys.length) throw Error()
      const normalized = data.map(({ embedding: v, index }, i) => {
        if (index !== i || !Array.isArray(v) || !v.length || v.length > 8192 || !v.every(Number.isFinite)) throw Error()
        const norm = Math.hypot(...v)
        if (!Number.isFinite(norm) || !norm) throw Error()
        return v.map((x) => x / norm)
      })
      if (db.closed) return
      db.nextEmbedding = 0
      normalized.forEach((values, i) => db.set(keys[i], { model: cfg.embeddingModel, dimension: values.length, values }))
    })
    .catch(() => {
      db.aiError = true
      db.nextEmbedding = Date.now() + 60000
    })
    .finally(() => {
      db.embeddingBusy = false
    })
}
module.exports = vectors
