// Controlled upstream fixture for browser tests only; production URL policy has no local bypass.
const { createHash } = require('crypto')
const zip = require('./pluginZip')
module.exports = function () {
  const id = '1c68bc08-aaef-4494-8f7f-7fd09c746627'
  const packages = new Map()
  const versions = ['1.0.0', '1.1.0', '1.2.0'].map((version, index) => {
    const permissions = ['metadata.read', 'storage.read', 'storage.write', 'ui.actions', ...(index ? ['metadata.write'] : [])]
    const manifest = { id, name: 'community-browser', version, apiVersion: '1', runtime: 'sandbox', permissions, config: { formFields: [{ name: 'label', label: 'Community report label', type: 'text', required: true }] }, extensions: [{ name: 'inspect', label: 'Community metadata report', target: 'item.detail.actions', mediaTypes: ['book'] }] }
    const source = `exports.init=async c=>{${index === 2 ? "throw c.errors.create('INIT_FAILED','Registry fixture update failed')" : "await c.api.storage.set('initialized',true)"}};exports.onConfigSave=async(c,config)=>({config});exports.onAction=async(c,name,target,data)=>c.api.ui.result({message:(await c.api.storage.config.get()).label+': '+(await c.api.metadata.get({itemId:data.entityId})).title})`
    const bytes = zip([{ name: 'manifest.json', data: JSON.stringify(manifest) }, { name: 'index.js', data: source }])
    const url = `https://github.com/abs-preview/community-browser/releases/download/v${version}/plugin.zip`
    packages.set(url, bytes)
    return { version, apiVersion: '1', absVersion: '>=2.37.1 <3', runtime: 'sandbox', platforms: ['linux-x64'], permissions, url, sha256: createHash('sha256').update(bytes).digest('hex'), status: 'available' }
  })
  const catalog = { schemaVersion: 1, revision: 'browser-fixture', plugins: [{ id, name: 'community-browser', description: 'Searchable community audiobook fixture', publisher: { github: 'abs-preview', displayName: 'Registry Browser Publisher' }, repository: 'abs-preview/community-browser', documentation: 'https://github.com/abs-preview/community-browser/blob/main/README.md', status: 'listed', versions }], revocations: [] }
  return { id, catalog, download: async (url, kind) => {
    if (kind === 'registry') return Buffer.from(JSON.stringify(catalog))
    if (!packages.has(url)) throw new Error('Unknown browser fixture asset')
    return packages.get(url)
  }, revoke: version => { catalog.revocations.push({ sha256: versions.find(release => release.version === version).sha256, reason: 'Browser revocation test' }) } }
}
