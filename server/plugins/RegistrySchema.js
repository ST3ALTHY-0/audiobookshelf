const semver = require('semver')
const { PERMISSIONS } = require('./SDKConstants')
const { safeURL } = require('./RegistryNetwork')
const { PluginError } = require('./PluginError')
const bad = message => new PluginError('INVALID_REGISTRY', message)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const SHA = /^[0-9a-f]{64}$/
function object(value, fields) {
  if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).some(key => !fields.includes(key)) || fields.some(key => !Object.hasOwn(value, key))) throw bad('Unknown or missing registry field')
}
function text(value, max = 4096) { if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) throw bad('Invalid registry text') }
function list(value, max) { if (!Array.isArray(value) || value.length > max || new Set(value).size !== value.length) throw bad('Invalid or duplicate registry list') }
function validate(value) {
  object(value, ['schemaVersion', 'revision', 'plugins', 'revocations'])
  if (value.schemaVersion !== 1) throw bad('Unsupported registry schemaVersion')
  text(value.revision, 100); list(value.plugins, 256); list(value.revocations, 2048)
  const ids = new Set(), names = new Set(), hashes = new Set()
  for (const plugin of value.plugins) {
    object(plugin, ['id', 'name', 'description', 'publisher', 'repository', 'documentation', 'status', 'versions'])
    if (typeof plugin.id !== 'string' || typeof plugin.name !== 'string' || !UUID.test(plugin.id) || ids.has(plugin.id) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(plugin.name) || names.has(plugin.name)) throw bad('Invalid or duplicate plugin identity')
    ids.add(plugin.id); names.add(plugin.name); text(plugin.description)
    object(plugin.publisher, ['github', 'displayName'])
    if (!/^[a-z0-9][a-z0-9-]{0,38}$/.test(plugin.publisher.github)) throw bad('Invalid GitHub publisher')
    text(plugin.publisher.displayName, 100)
    if (typeof plugin.repository !== 'string' || !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}$/.test(plugin.repository) || plugin.repository.split('/')[0] !== plugin.publisher.github) throw bad('Repository must belong to the declared publisher')
    if (typeof plugin.documentation !== 'string' || !plugin.documentation.startsWith(`https://github.com/${plugin.repository}/`) || !/^https:\/\/github\.com\/[a-zA-Z0-9_./-]+$/.test(plugin.documentation) || plugin.documentation.includes('/../')) throw bad('Documentation must be a safe publisher repository URL')
    if (!['listed', 'delisted'].includes(plugin.status)) throw bad('Invalid listing status')
    list(plugin.versions, 32); if (!plugin.versions.length) throw bad('Plugin needs a version')
    const versions = new Set()
    for (const release of plugin.versions) {
      object(release, ['version', 'apiVersion', 'absVersion', 'runtime', 'platforms', 'permissions', 'url', 'sha256', 'status'])
      if (typeof release.version !== 'string' || release.version.length > 100 || !semver.valid(release.version) || versions.has(release.version)) throw bad('Invalid or duplicate version')
      versions.add(release.version)
      if (typeof release.apiVersion !== 'string' || !/^[1-9][0-9]{0,2}$/.test(release.apiVersion) || typeof release.absVersion !== 'string' || release.absVersion.length > 128 || !semver.validRange(release.absVersion)) throw bad('Invalid version compatibility')
      if (release.runtime !== 'sandbox') throw bad('Community versions must require sandbox execution')
      list(release.platforms, 8); if (!release.platforms.length || release.platforms.some(platform => typeof platform !== 'string' || !/^(linux|darwin|win32)-(x64|arm64)$/.test(platform))) throw bad('Invalid platform compatibility')
      list(release.permissions, PERMISSIONS.length); if (release.permissions.some(permission => !PERMISSIONS.includes(permission))) throw bad('Invalid registry permission')
      const url = safeURL(release.url, 'package')
      if (!url.pathname.startsWith(`/${plugin.repository}/releases/download/`)) throw bad('Release asset must belong to the declared repository')
      if (typeof release.sha256 !== 'string' || !SHA.test(release.sha256) || !['available', 'revoked'].includes(release.status)) throw bad('Invalid package checksum or status')
    }
  }
  for (const revocation of value.revocations) {
    object(revocation, ['sha256', 'reason'])
    if (!SHA.test(revocation.sha256) || hashes.has(revocation.sha256)) throw bad('Invalid duplicate revocation')
    text(revocation.reason, 1000); hashes.add(revocation.sha256)
  }
  return value
}
module.exports = { validate, UUID, SHA }
