const { open } = require('../../examples/plugins/discovery/catalog')
const db = open(':memory:')
const start = performance.now()
let b
for (let i = 0; i < 100000; i++) {
  b = { lib: 'a', id: String(i), series: [], added: i, f: new Map(Array.from({ length: 25 }, (_, j) => ['t:' + ((i * 37 + j * 109) % 10000), 1])) }
  db.update(b)
}
const indexed = performance.now()
for (let i = 0; i < 100; i++) db.search('a', [b], 2)
console.log({
  indexMs: indexed - start,
  queryMs: (performance.now() - indexed) / 100,
  rss: process.memoryUsage().rss,
  bytes: db.all('pragma page_count')[0].page_count * 4096
})
db.close()
