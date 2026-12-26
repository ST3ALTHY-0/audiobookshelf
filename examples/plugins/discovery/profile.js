const { similarity } = require('./rank')
// Keep distinct exemplars. Start with one seed per related group so the
// retrieval window still has space for less frequent interests.
function profile(seeds) {
  const seen = new Set(),
    authors = new Map(),
    groups = [],
    additional = [],
    negative = []
  for (const b of seeds.slice().sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))) {
    if (!b.weight || seen.has(b.work) || b.series.some((s) => seen.has(s.id))) continue
    seen.add(b.work)
    for (const s of b.series) seen.add(s.id)
    if (b.weight < 0) {
      negative.push(b)
      continue
    }
    if (b.author && (authors.get(b.author) || 0) >= (b.weight > 1 ? 3 : 2)) continue
    if (b.author) authors.set(b.author, (authors.get(b.author) || 0) + 1)
    const match = groups.find((g) => similarity(g.f, b.f).score >= 0.25)
    b.cluster = match?.id || b.id
    if (match) additional.push(b)
    else groups.push(b)
    if (groups.length >= 12 && negative.length >= 4) break
  }
  return [...groups, ...additional].slice(0, 12).concat(negative.slice(0, 4))
}
module.exports = profile
