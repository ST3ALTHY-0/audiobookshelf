const fs = require('fs/promises')
const { createWriteStream } = require('fs')
const Path = require('path')
const { Readable, Transform } = require('stream')
const { pipeline } = require('stream/promises')
const zlib = require('zlib')
const { createHash } = require('crypto')
const { PluginError } = require('./PluginError')
const LIMITS = Object.freeze({ archive: 10 * 1024 * 1024, expanded: 32 * 1024 * 1024, file: 8 * 1024 * 1024, entries: 512, ratio: 200 })
const bad = message => new PluginError('INVALID_PACKAGE', message)
const large = () => new PluginError('PACKAGE_TOO_LARGE', 'Plugin archive exceeds extraction limits')
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n & 1) ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n >>> 0
})
function crcUpdate(crc, buffer) { for (const byte of buffer) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8); return crc >>> 0 }
function safePath(name) {
  if (typeof name !== 'string' || !name || name.length > 240 || /[^a-zA-Z0-9._@+ /-]/.test(name) || name.startsWith('/')) throw bad('Unsafe ZIP path')
  const parts = name.replace(/\/$/, '').split('/')
  if (parts.length > 16 || parts.some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) throw bad('Unsafe ZIP path')
  return parts.join('/')
}
function entries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > LIMITS.archive) throw large()
  if (buffer.length < 22) throw bad('Malformed ZIP archive')
  let end = -1
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { end = i; break }
  }
  if (end < 0) throw bad('Missing ZIP directory')
  const count = buffer.readUInt16LE(end + 10), size = buffer.readUInt32LE(end + 12), start = buffer.readUInt32LE(end + 16)
  if (buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6) || buffer.readUInt16LE(end + 8) !== count || count === 65535 || start === 0xffffffff || size === 0xffffffff || start + size !== end) throw bad('Multi-disk, ZIP64 or malformed archives are unsupported')
  if (!count || count > LIMITS.entries) throw large()
  let cursor = start, total = 0
  const result = [], names = new Map(), spans = []
  for (let n = 0; n < count; n++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) throw bad('Malformed ZIP entry')
    const flags = buffer.readUInt16LE(cursor + 8), method = buffer.readUInt16LE(cursor + 10), crc = buffer.readUInt32LE(cursor + 16)
    const compressed = buffer.readUInt32LE(cursor + 20), length = buffer.readUInt32LE(cursor + 24)
    const nameLength = buffer.readUInt16LE(cursor + 28), extra = buffer.readUInt16LE(cursor + 30), comment = buffer.readUInt16LE(cursor + 32)
    const attributes = buffer.readUInt32LE(cursor + 38), local = buffer.readUInt32LE(cursor + 42)
    if (cursor + 46 + nameLength + extra + comment > end || buffer.readUInt16LE(cursor + 34) || (flags & ~0x808) || ![0, 8].includes(method)) throw bad('Encrypted or unsupported ZIP entry')
    const nameBytes = buffer.subarray(cursor + 46, cursor + 46 + nameLength)
    const name = nameBytes.toString('utf8'), path = safePath(name), directory = name.endsWith('/')
    const unixMode = attributes >>> 16, type = unixMode & 0xf000
    if (![0, 0x8000, 0x4000].includes(type) || (unixMode & 0o7000) || (type === 0x4000 && !directory) || (type === 0x8000 && directory) || ((attributes & 0x10) && !directory)) throw bad('Symlinks, devices and unsafe ZIP attributes are forbidden')
    const key = path.toLowerCase()
    if (names.has(key)) throw bad('Duplicate ZIP paths')
    names.set(key, directory)
    total += length
    if (length > LIMITS.file || total > LIMITS.expanded || (length > 0 && (!compressed || length > compressed * LIMITS.ratio))) throw large()
    if (directory && (length || compressed)) throw bad('ZIP directories cannot contain data')
    if (local + 30 > start || buffer.readUInt32LE(local) !== 0x04034b50 || buffer.readUInt16LE(local + 6) !== flags || buffer.readUInt16LE(local + 8) !== method) throw bad('Invalid ZIP local header')
    const localName = buffer.readUInt16LE(local + 26), localExtra = buffer.readUInt16LE(local + 28)
    const offset = local + 30 + localName + localExtra
    if (localName !== nameLength || !buffer.subarray(local + 30, local + 30 + localName).equals(nameBytes) || offset + compressed > start) throw bad('ZIP local/central paths or sizes disagree')
    let entryEnd = offset + compressed
    if (flags & 8) {
      if (entryEnd + 12 > start) throw bad('Invalid ZIP data descriptor')
      if (buffer.readUInt32LE(entryEnd) === 0x08074b50) entryEnd += 4
      if (entryEnd + 12 > start || buffer.readUInt32LE(entryEnd) !== crc || buffer.readUInt32LE(entryEnd + 4) !== compressed || buffer.readUInt32LE(entryEnd + 8) !== length) throw bad('Invalid ZIP data descriptor')
      entryEnd += 12
    } else if (buffer.readUInt32LE(local + 14) !== crc || buffer.readUInt32LE(local + 18) !== compressed || buffer.readUInt32LE(local + 22) !== length) throw bad('ZIP local/central sizes disagree')
    spans.push([local, entryEnd])
    result.push({ path, directory, offset, compressed, length, crc, method })
    cursor += 46 + nameLength + extra + comment
  }
  if (cursor !== end) throw bad('Unexpected ZIP directory data')
  spans.sort((a, b) => a[0] - b[0])
  if (spans[0][0] !== 0 || spans.some((span, i) => i > 0 && span[0] < spans[i - 1][1])) throw bad('Overlapping or executable ZIP archive')
  for (const [name] of names) {
    const parts = name.split('/')
    while (parts.length > 1) { parts.pop(); if (names.get(parts.join('/')) === false) throw bad('ZIP file/directory collision') }
  }
  return result
}
async function extract(buffer, target) {
  const files = entries(buffer)
  await fs.mkdir(target, { recursive: true, mode: 0o700 })
  let total = 0
  for (const entry of files) {
    const output = Path.join(target, entry.path)
    if (entry.directory) { await fs.mkdir(output, { recursive: true, mode: 0o700 }); continue }
    await fs.mkdir(Path.dirname(output), { recursive: true, mode: 0o700 })
    let length = 0, crc = 0xffffffff
    const guard = new Transform({ transform(chunk, encoding, done) {
      length += chunk.length; total += chunk.length
      if (length > entry.length || length > LIMITS.file || total > LIMITS.expanded) return done(large())
      crc = crcUpdate(crc, chunk)
      done(null, chunk)
    } })
    function* chunks() { for (let position = entry.offset; position < entry.offset + entry.compressed; position += 65536) yield buffer.subarray(position, Math.min(position + 65536, entry.offset + entry.compressed)) }
    const input = Readable.from(chunks())
    try {
      const streams = entry.method === 8 ? [input, zlib.createInflateRaw(), guard] : [input, guard]
      await pipeline(...streams, createWriteStream(output, { flags: 'wx', mode: 0o600 }))
    } catch (error) { throw error instanceof PluginError ? error : bad('Corrupt ZIP data') }
    if (length !== entry.length || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) throw bad('ZIP size or CRC verification failed')
  }
  return files.length
}
async function digest(root) {
  const rootStat = await fs.lstat(root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw bad('Plugin root must be a real directory')
  const hash = createHash('sha256')
  let count = 0, total = 0
  async function walk(directory, prefix = '') {
    for (const name of (await fs.readdir(directory)).sort()) {
      const path = prefix ? `${prefix}/${name}` : name
      safePath(path)
      const file = Path.join(directory, name), stat = await fs.lstat(file)
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw bad('Plugin files must be regular files')
      if (++count > LIMITS.entries) throw large()
      if (stat.isDirectory()) { await walk(file, path); continue }
      total += stat.size
      if (stat.size > LIMITS.file || total > LIMITS.expanded) throw large()
      hash.update(path); hash.update('\0'); hash.update(String(stat.size)); hash.update('\0')
      hash.update(await fs.readFile(file)); hash.update('\0')
    }
  }
  await walk(root)
  return hash.digest('hex')
}
module.exports = { LIMITS, extract, digest, safePath, entries }
