const clean = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
function features(b) {
  const f = new Map()
  function add(k, v, w) {
    const x = clean(v)
    if (
      x &&
      !['fiction', 'audiobook', 'books', 'unknown', 'the', 'and', 'with', 'from', 'that', 'this', 'their', 'they', 'will', 'have', 'when', 'into'].includes(x)
    )
      f.set(k + x, w)
  }
  for (const x of [...(b.genres || []), ...(b.tags || [])]) add('g:', clean(x) === 'sci fi' ? 'science fiction' : x, 2)
  for (const a of b.authors) add('a:', a.name, 1.3)
  for (const n of b.narrators || []) add('n:', n, 0.7)
  for (const x of clean((b.description || '').slice(0, 3000).replace(/<[^>]*>/g, ' '))
    .split(' ')
    .filter((x) => x.length > 3)
    .slice(0, 100))
    add('t:', x, 1)
  return f
}
function average(rows) {
  const f = new Map()
  for (const b of rows) for (const [k, v] of b.f) f.set(k, (f.get(k) || 0) + v / rows.length)
  return f
}
function similarity(a, b, idf = () => 1) {
  let sum = 0,
    x = 0,
    y = 0,
    why = '',
    best = 0
  for (const [k, v] of a) {
    const w = idf(k)
    x += v * v * w
    const hit = v * (b.get(k) || 0) * w
    sum += hit
    if (hit > best) {
      why = k
      best = hit
    }
  }
  for (const [k, v] of b) y += v * v * idf(k)
  return { score: sum / (Math.sqrt(x * y) || 1), why }
}
function entities(rows, mode) {
  const groups = new Map()
  for (const b of rows) {
    for (const s of b.series.length ? b.series : [null]) {
      const key = s?.id || b.id
      if (!groups.has(key)) groups.set(key, { s, books: [] })
      groups.get(key).books.push(b)
    }
  }
  const result = []
  for (const { s, books } of groups.values()) {
    const done = books.every((b) => b.done)
    if (done && mode === 'exclude') continue
    const pos = (b) => {
      const v = b.series.find((x) => x.id === s?.id)?.sequence
      return /^\d+(\.\d+)?$/.test(v) ? Number(v) : Infinity
    }
    books.sort((a, b) => pos(a) - pos(b))

    const primary = books.filter((b) => Number.isInteger(pos(b)) && pos(b) >= 1)
    const book = primary.find((b) => !b.done) || books.find((b) => !b.done) || books[0]
    result.push({ book, s, books, f: average(books), factor: done && mode === 'reduce' ? 0.35 : 1 })
  }
  return result
}
function select(pool, d, limit) {
  const out = [],
    seen = new Set(),
    counts = new Map()
  while (out.length < limit) {
    let winner,
      max = 0
    for (const p of pool) {
      if (p.books.some((b) => seen.has(b.work) || b.series.some((s) => seen.has(s.id)))) continue
      const repeats = counts.get(p.book.author) || 0
      const value = p.score / (1 + d * (0.35 * repeats + 0.2 * (p.overlap || 0)))
      if (value > max) {
        winner = p
        max = value
      }
    }
    if (!winner) break
    out.push(winner)
    for (const b of winner.books) {
      seen.add(b.work)
      for (const s of b.series) seen.add(s.id)
    }
    if (winner.book.author) counts.set(winner.book.author, (counts.get(winner.book.author) || 0) + 1)
    for (const p of pool) p.overlap = Math.max(p.overlap || 0, similarity(winner.f, p.f).score)
  }
  return out
}
module.exports = { clean, features, average, similarity, entities, select }
