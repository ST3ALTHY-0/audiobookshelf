// Install bundled trusted examples only; no downloads or archive extraction.
const fs = require('fs/promises')
const Path = require('path')
async function install(name, metadataPath) {
  if (!['advanced-metadata', 'sdk-starter'].includes(name)) throw new Error('Supported examples: advanced-metadata, sdk-starter')
  if (!metadataPath) throw new Error('Usage: node examples/install-local-plugin.cjs <advanced-metadata|sdk-starter> <metadata-directory>')
  const parent = Path.resolve(metadataPath, 'plugins')
  const destination = Path.join(parent, name)
  await fs.mkdir(parent, { recursive: true })
  try { await fs.lstat(destination); throw new Error('Plugin already installed. Disable it before updating; this installer never overwrites files.') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const staging = await fs.mkdtemp(Path.join(parent, '.install-'))
  try {
    await fs.cp(Path.join(__dirname, 'plugins', name), Path.join(staging, name), { recursive: true })
    await fs.rename(Path.join(staging, name), destination)
    return destination
  } finally { await fs.rm(staging, { recursive: true, force: true }) }
}
module.exports = install
if (require.main === module) {
  install(process.argv[2], process.argv[3]).then((path) => console.log(`Installed ${path}. Restart ABS and explicitly enable the plugin in Settings → Plugins.`)).catch((error) => { console.error(error.message); process.exitCode = 1 })
}
