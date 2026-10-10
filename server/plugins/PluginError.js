class PluginError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'PluginError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

function reportError(error, fallback = 'PLUGIN_FAILED') {
  const message = error instanceof Error ? error.message : String(error?.error || error || 'Plugin operation failed')
  const report = { error: message, code: typeof error?.code === 'string' ? error.code : fallback }
  if (error instanceof PluginError && error.details !== undefined) report.details = error.details
  return report
}

module.exports = { PluginError, reportError }
