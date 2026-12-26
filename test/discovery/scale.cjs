const fs = require('node:fs')
const { open } = require('../../examples/plugins/discovery/catalog')
const { features } = require('../../examples/plugins/discovery/rank')
const dir = fs.mkdtempSync('/tmp/abs-scale-')
const path = dir + '/index.db'
const db = open(path)
const cfg = { embeddingUrl: 'synthetic', embeddingModel: '128' }
function record(i) {
  const topic = i % 101
  const b = {
    lib: 'L',
    id: String(i),
    added: i,
    series: i % 3 ? [{ id: 's' + Math.floor(i / 5) }] : [],
    f: features({
      authors: [{ name: 'Author ' + Math.floor(Math.sqrt(i) * 6) }],
      genres: [i % 7 ? 'Fantasy' : 'History'],
      tags: ['theme ' + topic],
      description:
        i % 9 ? 'palace rebellion caravan treaty city world treaty journey crown war empire armies novel political betrayal shadow river forest ' + topic : ''
    })
  }
  let x = topic * 8191 + 77
  const a = Array.from({ length: 128 }, () => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return x / 2147483648 + 0.25 * Math.sin(i + x)
  })
  const norm = Math.hypot(...a)
  return [b, a.map((v) => v / norm)]
}
let count = 0,
  begin = performance.now()
for (const n of [1000, 10000, 25000, 100000]) {
  while (count < n)
    db.batch(() => {
      for (let j = 0; j < 64 && count < n; j++, count++) {
        const [b, v] = record(count)
        db.update(b)
        db.semantic.put(b, cfg, v)
      }
    })
  const elapsed = performance.now() - begin
  const sample = Array.from({ length: 40 }, (_, i) => record(i)[0])
  function timing(fn) {
    const start = performance.now()
    for (const b of sample) fn(b)
    return +((performance.now() - start) / sample.length).toFixed(2)
  }
  const lexical = timing((b) => db.search('L', [b], 2))
  const semantic = timing((b) => db.semantic.search('L', cfg, [b]))
  const incremental = timing((b) => db.update({ ...b, title: 'updated' + n }))
  db.batch(() => {
    for (const b of sample) db.semantic.put(b, cfg, record(Number(b.id))[1])
  })
  console.log({
    n,
    elapsed,
    lexical,
    semantic,
    incremental,
    rss: process.memoryUsage().rss,
    bytes: db.all('pragma page_count')[0].page_count * 4096,
    cpu: process.cpuUsage()
  })
}
db.close()
fs.rmSync(dir, { recursive: true })
