// Clone this folder, assign a new UUID/name, and remove permissions you do not need.
// init/onEnable/onDisable and managed background callbacks have context.user === null.
exports.init = async (context) => {
  context.api.events.subscribe('items.updated', async (event, background) => {
    await background.api.storage.set('lastUpdatedItem', event.itemId)
  })
  context.api.jobs.every(60000, async (background) => {
    await background.api.storage.set('lastHeartbeat', new Date().toISOString())
  })
  context.lifecycle.onCleanup(() => context.log.debug('SDK resources disposed'))
}

exports.onEnable = async (context) => { context.log.info('Enabled') }
exports.onDisable = async (context) => { context.log.info('Disabled') }

exports.onConfigSave = async (context, config) => {
  if (typeof config.reportLabel !== 'string' || !config.reportLabel.trim() || config.reportLabel.length > 100) {
    throw context.errors.create('INVALID_ARGUMENT', 'Report label must contain 1–100 characters')
  }
  // Return normalized config; the manager persists it only on success.
  return { config: { reportLabel: config.reportLabel.trim() } }
}

exports.onAction = async (context, actionName, target, data) => {
  if (actionName === 'set-subtitle') {
    const subtitle = data.promptData?.subtitle
    if (typeof subtitle !== 'string' || !subtitle.trim()) throw context.errors.create('INVALID_ARGUMENT', 'A subtitle is required')
    const updated = await context.api.metadata.update({ itemId: data.entityId, patch: { subtitle: subtitle.trim() } })
    return context.api.ui.result({ message: 'Subtitle saved.', details: [{ label: 'Subtitle', value: updated.metadata.subtitle || '' }, ...updated.warnings.map((warning) => ({ label: warning.code, value: warning.message }))] })
  }
  if (actionName !== 'inspect') throw context.errors.create('INVALID_ARGUMENT', 'Unknown SDK starter action')
  const item = await context.api.items.get({ id: data.entityId })
  const metadata = await context.api.metadata.get({ itemId: item.id })
  const config = await context.api.storage.config.get()
  const progress = await context.api.progress.list({ userId: context.user.id })
  await context.api.storage.set('lastInspectedItem', item.id)
  return context.api.ui.result({
    message: `${config.reportLabel || 'SDK report'}: ${metadata.title || 'Untitled'}`,
    details: [{ label: 'Subtitle', value: metadata.subtitle || 'None' }, { label: 'Authors', value: metadata.authors.map((author) => author.name).join(', ') || 'Missing' }, { label: 'Your progress records', value: String(progress.items.length) }]
  })
}
