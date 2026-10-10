const Registry = require('../plugins/PluginRegistry')
const { reportError } = require('../plugins/PluginError')
function respond(res, error) {
  const report = reportError(error)
  res.status(({ PERMISSION_DENIED: 403, FEATURE_DISABLED: 404, REGISTRY_DISABLED: 404, NOT_FOUND: 404, PACKAGE_BUSY: 429, REGISTRY_NETWORK_ERROR: 503 }[report.code]) || 400).json(report)
}
function authorize(req, res, next) { try { Registry.assertAdmin(req.user); next() } catch (error) { respond(res, error) } }
async function browse(req, res) { try { res.json(await Registry.browse(req.user, req.query)) } catch (error) { respond(res, error) } }
async function inspect(req, res) {
  try {
    if (!req.body || Object.keys(req.body).sort().join(',') !== 'id,version') return res.status(400).json({ error: 'Provide only id and version', code: 'INVALID_ARGUMENT' })
    res.json(await Registry.inspect(req.user, req.body.id, req.body.version))
  } catch (error) { respond(res, error) }
}
module.exports = { authorize, browse, inspect }
