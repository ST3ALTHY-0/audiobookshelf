// Trusted legacy providers only. No reader access to management or action endpoints.
function activeProvider() {
  if (process.env.ALLOW_PLUGINS !== '1') return null
  return require('../managers/PluginManager').plugins.find((p) => p.status === 'enabled' && p.onShelves && !p.packageBusy)
}

module.exports = async (req, res) => {
  const manager = require('../managers/PluginManager')
  res.set('Cache-Control', 'private, no-store')
  const plugin = activeProvider()
  if (!plugin) return res.json(null)
  try {
    const result = await manager.enqueue(plugin, async () => {
      if (plugin.status !== 'enabled' || plugin.packageBusy) return null
      if (plugin.instance.extraData?.package?.registry) await require('./PluginRegistry').assertNotRevoked(plugin.instance.extraData.package.registry)
      return plugin.onShelves({ user: req.user, library: req.library, finder: require('../finders/BookFinder') }, req.body)
    })
    res.json(result)
  } catch {
    res.sendStatus(503)
  }
}

// Return only navigation metadata. Never send the provider's configuration or executable markup.
module.exports.pageFor = (library) => {
  const page = activeProvider()?.manifest.readerPage
  if (!page || page.mediaType !== library.mediaType || !/^[a-z][a-z0-9-]{0,39}$/.test(page.slug) || typeof page.label !== 'string') return null
  return { slug: page.slug, label: page.label.slice(0, 32), icon: /^[a-z_]+$/.test(page.icon) ? page.icon : 'extension' }
}
