const express = require('express')
const Manager = require('../managers/PluginManager')
const { LIMITS } = require('../plugins/PluginArchive')
const { reportError } = require('../plugins/PluginError')
function respond(res, error) {
  const report = reportError(error, 'INTERNAL_ERROR')
  const status = { PERMISSION_DENIED: 403, NOT_FOUND: 404, FEATURE_DISABLED: 404, PACKAGE_TOO_LARGE: 413, PACKAGE_CONFLICT: 409, PACKAGE_BUSY: 409, INTERNAL_ERROR: 500 }[report.code] || 400
  res.status(status).json(report)
}
function authorize(req, res, next) {
  try { Manager.packageManager.assertAdmin(req.user); next() } catch (error) { respond(res, error) }
}
function reserve(req, res, next) {
  if (!req.is('application/zip')) return res.status(415).json({ error: 'Upload a ZIP using application/zip', code: 'INVALID_PACKAGE' })
  try {
    const release = Manager.packageManager.reserveUpload(req.user)
    res.once('finish', release); res.once('close', release)
    next()
  } catch (error) { respond(res, error) }
}
const rawUpload = express.raw({ type: 'application/zip', limit: LIMITS.archive })
function uploadError(error, req, res, next) {
  if (!error) return next()
  respond(res, { error: error.type === 'entity.too.large' ? 'ZIP exceeds 10 MiB upload limit' : 'Invalid ZIP upload', code: error.type === 'entity.too.large' ? 'PACKAGE_TOO_LARGE' : 'INVALID_PACKAGE' })
}
async function inspect(req, res) {
  try {
    if (req.query.updateId !== undefined && typeof req.query.updateId !== 'string') return res.status(400).json({ error: 'Invalid updateId', code: 'INVALID_ARGUMENT' })
    res.json(await Manager.packageManager.inspect(req.body, req.user, req.query.updateId || null))
  } catch (error) { respond(res, error) }
}
async function commit(req, res) {
  try { res.json(await Manager.packageManager.commit(req.params.token, req.user, req.body)) } catch (error) { respond(res, error) }
}
async function cancel(req, res) {
  try { await Manager.packageManager.cancel(req.params.token, req.user); res.json({ success: true }) } catch (error) { respond(res, error) }
}
async function rollback(req, res) {
  try { res.json(await Manager.packageManager.inspectRollback(req.params.id, req.user)) } catch (error) { respond(res, error) }
}
async function uninstall(req, res) {
  try { res.json(await Manager.packageManager.uninstall(req.params.id, req.user, req.body?.retainConfig)) } catch (error) { respond(res, error) }
}
module.exports = { authorize, reserve, rawUpload, uploadError, inspect, commit, cancel, rollback, uninstall }
