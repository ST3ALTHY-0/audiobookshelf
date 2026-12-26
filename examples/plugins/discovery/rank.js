const clean = (s) =>
  String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const broad = new Set(['fantasy', 'science fiction', 'romance', 'mystery', 'thriller', 'nonfiction', 'historical fiction', 'fiction', 'adventure'])
const aliases = new Map([
  ['sci fi', 'science fiction'],
  ['scifi', 'science fiction'],
  ['non fiction', 'nonfiction'],
  ['lit rpg', 'litrpg'],
  ['sword sorcery', 'sword and sorcery']
])
const filler = new Set(
  'about after before under where while would could should must only more than book story series novel first into when their this them they that have with from what there will other'.split(
    ' '
  )
)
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
  const text = clean(
    String(b.description || '')
      .slice(0, 5000)
      .replace(/<[^>]*>/g, ' ')
  )
  const words = text
    .split(' ')
    .filter((x) => x.length >= 3 && !filler.has(x))
    .slice(0, 140)
  for (const x of [...(b.genres || []), ...(b.tags || [])]) {
    const genre = aliases.get(clean(x)) || clean(x)
    add('g:', genre, broad.has(genre) ? 0.42 : 1.65)
    if (!broad.has(genre)) for (const word of genre.split(' ')) if (word.length > 3) add('t:', word, 1)
  }
  for (const a of b.authors || []) add('a:', a.name, 1.05)
  for (const n of b.narrators || []) add('n:', n, 0.6)
  for (const x of words) add('t:', x, 1)
  for (let i = 1; i < Math.min(45, words.length); i++) add('p:', words[i - 1] + ' ' + words[i], 0.95)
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
  // Dampen a single generic classification even when it is the only known field.
  const confidence = why.startsWith('g:') && broad.has(why.slice(2)) ? 0.001 : Math.min(1, 0.5 + sum / 4)
  return { score: (confidence * sum) / (Math.sqrt(x * y) || 1), why }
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

    const primary = books.filter((b) => Number.isInteger(pos(b)) && pos(b) >= 1 && !/\b(omnibus|box set|novella|short stories|side story)\b/i.test(b.title))
    const book = primary.find((b) => !b.done) || books.find((b) => !b.done) || books[0]
    const distinct = [...new Map(books.map((b) => [b.work || b.id, b])).values()]
    const f = average(distinct)
    if (s && pos(books[0]) === 1) for (const [k, v] of books[0].f) f.set(k, (f.get(k) || 0) + v * 0.25)
    result.push({ book, s, books, f, factor: done && mode === 'reduce' ? 0.35 : 1 })
  }
  return result
}
function select(pool, d, limit) {
  const out = [],
    seen = new Set(),
    counts = new Map(),
    clusters = new Map()
  while (out.length < limit) {
    let winner,
      max = 0
    for (const p of pool) {
      if (p.books.some((b) => seen.has(b.work) || b.series.some((s) => seen.has(s.id)))) continue
      const repeats = counts.get(p.book.author) || 0
      const value = p.score / (1 + d * (0.35 * repeats + 0.25 * (p.overlap || 0) + 0.28 * (clusters.get(p.cluster) || 0)))
      if (value > max) {
        winner = p
        max = value
      }
    }
    if (!winner) break
    winner.selectedScore = max
    if (winner.cluster) clusters.set(winner.cluster, (clusters.get(winner.cluster) || 0) + 1)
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
