// Independent ZIP fixture writer using Node's native CRC32. No filesystem extraction.
const zlib = require('zlib')
function zip(entries) {
  const locals = [], central = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '')
    const method = entry.method || 0, flags = entry.flags || 0
    const payload = method === 8 ? zlib.deflateRawSync(data) : data
    const size = entry.declaredSize ?? data.length
    const crc = entry.corruptCRC ? 1 : zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8)
    if (!(flags & 8)) { local.writeUInt32LE(crc, 14); local.writeUInt32LE(payload.length, 18); local.writeUInt32LE(size, 22) }
    local.writeUInt16LE(name.length, 26)
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(0x0314, 4); header.writeUInt16LE(20, 6)
    header.writeUInt16LE(flags, 8); header.writeUInt16LE(method, 10)
    header.writeUInt32LE(crc, 16); header.writeUInt32LE(payload.length, 20); header.writeUInt32LE(size, 24)
    header.writeUInt16LE(name.length, 28); header.writeUInt32LE((entry.attr ?? (entry.name.endsWith('/') ? 0x41ed0010 : 0x81a40000)) >>> 0, 38); header.writeUInt32LE(offset, 42)
    let descriptor = Buffer.alloc(0)
    if (flags & 8) { descriptor = Buffer.alloc(16); descriptor.writeUInt32LE(0x08074b50, 0); descriptor.writeUInt32LE(crc, 4); descriptor.writeUInt32LE(payload.length, 8); descriptor.writeUInt32LE(size, 12) }
    locals.push(local, name, payload, descriptor); central.push(header, name)
    offset += local.length + name.length + payload.length + descriptor.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}
module.exports = zip
