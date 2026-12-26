// Partition already eligible ranked entities. Never manufacture a section when evidence is missing.
const { select } = require('./rank')
const names = { because: 'Because you enjoyed', gems: 'Hidden gems', different: 'Discover something different', recent: 'Newly added' }
function additional(pool, selected, interests, settings, limit) {
  const shelves = []
  const seen = new Set(),
    authors = new Set(interests.map((b) => b.author))
  function remember(e) {
    for (const b of e.books) {
      seen.add(b.work)
      for (const s of b.series) seen.add(s.id)
    }
  }
  selected.forEach(remember)
  const available = (e) => e.books.every((b) => !seen.has(b.work) && !b.series.some((s) => seen.has(s.id)))
  const liked = interests.find((b) => b.weight >= 3 && b.title && pool.some((e) => available(e) && e.anchor === b.title))
  const groups = [
    ['because', (e) => liked && e.anchor === liked.title && !e.books.some((b) => b.work === liked.work)],
    ['recent', (e) => e.book.added > Date.now() - 90 * 86400000],
    ['gems', (e) => e.evidence.interest > 0 && !e.books.some((b) => b.done || b.weight) && e.evidence.novelty === 1],
    ['different', (e) => e.book.author && !authors.has(e.book.author) && !e.books.some((b) => b.done || b.weight)]
  ]
  for (const [key, test] of groups) {
    if (settings.hidden.includes(key)) continue
    const candidates = pool.filter((e) => available(e) && test(e))
    const picks = select(candidates, key === 'different' ? 4 : settings.diversity, Math.min(limit, Math.ceil(candidates.length / 2)))
    if (!picks.length) continue
    picks.forEach(remember)
    selected.push(...picks)
    shelves.push({
      label: key === 'because' ? names[key] + ' ' + liked.title : names[key],
      items: picks.map((e) => ({ card: e.book.card, series: e.s, reason: e.reason }))
    })
  }
  return shelves
}
module.exports = { names, additional }
