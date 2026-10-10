const https = require('https')
const dns = require('dns')
const ipaddr = require('ipaddr.js')
const { PluginError } = require('./PluginError')
const fail = message => new PluginError('REGISTRY_NETWORK_ERROR', message)
function safeURL(value, kind) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/.test(value) || /\/(\.|\.\.)(\/|$)/.test(value)) throw fail('Invalid registry URL')
  let url
  try { url = new URL(value) } catch { throw fail('Invalid registry URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.hostname !== url.host || /%|\/\.|\/\//.test(url.pathname)) throw fail('Unsafe registry URL')
  const segment = '[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}'
  if (kind === 'registry') {
    if (url.hostname !== 'raw.githubusercontent.com' || url.search || !new RegExp(`^/${segment}/${segment}/${segment}/registry\\.json$`).test(url.pathname)) throw fail('Registry must be a GitHub raw registry.json URL')
  } else if (kind === 'package') {
    if (url.hostname !== 'github.com' || url.search || !new RegExp(`^/${segment}/${segment}/releases/download/${segment}/${segment}\\.zip$`).test(url.pathname)) throw fail('Package must be a GitHub release ZIP asset URL')
  } else if (kind === 'redirect') {
    if (url.hostname !== 'release-assets.githubusercontent.com' || !/^\/github-production-release-asset\/[0-9]+\/[A-Za-z0-9_-]+$/.test(url.pathname)) throw fail('Unsafe GitHub asset redirect')
  } else throw fail('Unknown URL policy')
  return url
}
function publicAddress(address) {
  try {
    let parsed = ipaddr.parse(address)
    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) parsed = parsed.toIPv4Address()
    return parsed.range() === 'unicast'
  } catch { return false }
}
function lookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error || !addresses?.length || addresses.some(entry => !publicAddress(entry.address))) return callback(fail('GitHub DNS must resolve only to public addresses'))
    // Return only validated addresses directly to the connecting socket; no second DNS lookup.
    if (options?.all) callback(null, addresses)
    else callback(null, addresses[0].address, addresses[0].family)
  })
}
class RegistryNetwork {
  constructor(request = https.get) { this.request = request }
  async download(value, kind, limit) {
    const deadline = Date.now() + 30000
    let current = safeURL(value, kind)
    for (let redirects = 0; redirects <= 2; redirects++) {
      const result = await this.fetch(current, limit, deadline)
      if (!result.redirect) return result.bytes
      if (kind !== 'package' || redirects >= 2) throw fail('Registry redirects and excessive package redirects are refused')
      current = safeURL(result.redirect, 'redirect')
    }
    throw fail('Download failed')
  }
  fetch(url, limit, deadline) {
    return new Promise((resolve, reject) => {
      const remaining = deadline - Date.now()
      if (remaining <= 0) return reject(fail('Registry download timed out'))
      let request, timer, settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true; clearTimeout(timer)
        if (error) { request?.destroy(); reject(error) } else resolve(value)
      }
      try {
        request = this.request(url, { agent: false, lookup, autoSelectFamily: false, rejectUnauthorized: true, maxHeaderSize: 16384, headers: { 'User-Agent': 'Audiobookshelf-Plugin-Registry/1', Accept: 'application/octet-stream', 'Accept-Encoding': 'identity' } }, response => {
          if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
            const location = response.headers.location
            response.destroy()
            finish(null, { redirect: location || 'invalid' }); return
          }
          if (response.statusCode !== 200 || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
            response.destroy(); finish(fail('Registry download unavailable or unsupported encoding')); return
          }
          if (response.headers['content-length'] !== undefined && (!/^[0-9]+$/.test(response.headers['content-length']) || Number(response.headers['content-length']) > limit)) {
            response.destroy(); finish(new PluginError('PACKAGE_TOO_LARGE', 'Registry response exceeds download limit')); return
          }
          const chunks = []; let length = 0
          response.on('data', chunk => {
            length += chunk.length
            if (length > limit) { response.destroy(); finish(new PluginError('PACKAGE_TOO_LARGE', 'Registry response exceeds download limit')) }
            else chunks.push(chunk)
          })
          response.on('end', () => finish(null, { bytes: Buffer.concat(chunks, length) }))
          response.on('error', () => finish(fail('Registry response interrupted')))
          response.on('aborted', () => finish(fail('Registry response interrupted')))
        })
        request.on('error', () => finish(fail('Registry HTTPS request failed')))
        timer = setTimeout(() => finish(fail('Registry download timed out')), remaining)
      } catch (error) { finish(fail('Registry HTTPS request failed')) }
    })
  }
}
module.exports = { RegistryNetwork, safeURL, publicAddress, lookup }
