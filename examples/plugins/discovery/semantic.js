// Random hyperplane LSH. Six disjoint tables, probing one-bit neighbours.
// Store little-endian float32 separately from the narrow posting lists.
const { createHash } = require('node:crypto')
const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
const model = (c) => hash([2, c.embeddingUrl, c.embeddingModel])
function input(b) {
  return [...b.f.keys()]
    .filter((k) => /^[gt]:/.test(k))
    .map((k) => k.slice(2))
    .slice(0, 80)
    .join(' ')
    .slice(0, 1500)
}
function buckets(v) {
  let seed = 137
  const result = []
  for (let table = 0; table < 6; table++) {
    let bits = 0
    for (let bit = 0; bit < 12; bit++) {
      let sum = 0
      for (let i = 0; i < v.length; i++) {
        seed ^= seed << 13
        seed ^= seed >>> 17
        seed ^= seed << 5
        sum += seed < 0 ? v[i] : -v[i]
      }
      bits = bits * 2 + Number(sum >= 0)
    }
    result.push(table * 4096 + bits)
  }
  return result
}
function index(db) {
  db.exec(`create table if not exists embeddings(id text primary key,lib text,model text,revision text,dim integer,v blob);
 create index if not exists coverage on embeddings(lib,model);
 create table if not exists bands(lib text,model text,dim integer,band integer,id text,primary key(lib,model,dim,band,id)) without rowid;
 create index if not exists by_item on bands(id);
 create table if not exists jobs(kind text,id text,due integer,attempt integer default 0,primary key(kind,id));
 create index if not exists ready on jobs(kind,due);`)
  function remove(id) {
    db.prepare('delete from bands where id=?').run(id)
    db.prepare('delete from embeddings where id=?').run(id)
  }
  function put(b, c, values) {
    const v = Float32Array.from(values),
      m = model(c)
    const outer = db.isTransaction
    if (!outer) db.exec('begin')
    try {
      remove(b.id)
      db.prepare('insert into embeddings values(?,?,?,?,?,?)').run(b.id, b.lib, m, hash(input(b)), v.length, new Uint8Array(v.buffer))
      const insert = db.prepare('insert into bands values(?,?,?,?,?)')
      for (const band of buckets(v)) insert.run(b.lib, m, v.length, band, b.id)
      if (!outer) db.exec('commit')
    } catch (e) {
      if (!outer) db.exec('rollback')
      throw e
    }
  }
  function search(lib, c, seeds) {
    const hits = new Map(),
      m = model(c)
    const lookup = db.prepare('select id from bands where lib=? and model=? and dim=? and band=? limit 48')
    const load = db.prepare('select v,revision from embeddings where lib=? and model=? and id=?')
    for (const b of seeds.slice(0, 4)) {
      const source = load.get(lib, m, b.id)
      if (!b.queryVector && (!source || source.revision !== hash(input(b)))) continue
      const v = b.queryVector || new Float32Array(source.v.slice().buffer)
      const votes = new Map()
      for (const band of buckets(v))
        for (let bit = -1; bit < 12; bit++) {
          for (const { id } of lookup.all(lib, m, v.length, bit < 0 ? band : band ^ (1 << bit)))
            if (id !== b.id) votes.set(id, (votes.get(id) || 0) + (bit < 0 ? 2 : 1))
        }
      for (const [id] of [...votes].sort((a, b) => b[1] - a[1]).slice(0, 200)) {
        const record = load.get(lib, m, id)
        if (!record) continue
        const other = new Float32Array(record.v.slice().buffer)
        if (other.length !== v.length) continue
        let score = 0
        for (let i = 0; i < v.length; i++) score += v[i] * other[i]
        if (score > 0.43 && score > (hits.get(id)?.score || 0)) hits.set(id, { score: Math.min(score, 1), revision: record.revision })
      }
    }
    return new Map([...hits].sort((a, b) => b[1].score - a[1].score).slice(0, 60))
  }
  return { put, search, remove }
}
module.exports = { index, input, model, revision: (b) => hash(input(b)) }
