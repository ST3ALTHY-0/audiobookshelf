const assert = require('assert')
const zip = require('../fixtures/pluginZip')
const id = '81989982-f515-4b19-b5fd-296f9c02b03a'
const grants = ['metadata.read', 'storage.read', 'storage.write', 'events.subscribe', 'jobs.schedule', 'ui.actions']
function bundle(version = '1.0.0', fail = false, extraGrant = false) {
  const manifest = {
    id, name: 'zip-managed-demo', version, apiVersion: '1', runtime: process.env.VERIFY_SANDBOX_RUNTIME === '1' ? 'sandbox' : 'process', permissions: extraGrant ? [...grants, 'metadata.write'] : grants,
    description: 'Browser package fixture', config: { formFields: [{ name: 'label', label: 'Package report label', type: 'text', required: true }] },
    extensions: [{ name: 'report', label: 'ZIP plugin report', target: 'item.detail.actions', mediaTypes: ['book'] }]
  }
  const source = `
    exports.init = async c => {
      c.api.events.subscribe('items.updated', async (event, bg) => { await bg.api.storage.set('lastItem', event.itemId) })
      c.api.jobs.every(60000, async bg => { await bg.api.storage.set('heartbeat', true) })
      c.lifecycle.onCleanup(async bg => { await bg.api.storage.set('disposed', true) })
      ${fail ? "throw c.errors.create('INIT_FAILED', 'Browser update failed intentionally')" : ''}
    }
    exports.onConfigSave = async (c, config) => ({config: {label: config.label.trim()}})
    exports.onAction = async (c, name, target, data) => {
      const metadata = await c.api.metadata.get({itemId:data.entityId})
      const config = await c.api.storage.config.get()
      return c.api.ui.result({message:(config.label || 'ZIP report') + ': ' + metadata.title})
    }
  `
  return zip([{ name: 'manifest.json', data: JSON.stringify(manifest), method: 8 }, { name: 'index.js', data: source, method: 8 }])
}
module.exports = async (page, base, itemId) => {
  const card = page.locator('div.border.rounded-lg').filter({ has: page.getByRole('heading', { name: 'zip-managed-demo', exact: true }) })
  const review = page.getByRole('region', { name: 'Plugin package review', exact: true })
  async function upload(version, fail = false, extra = false) {
    await page.getByLabel('Plugin ZIP', { exact: true }).setInputFiles({ name: `plugin-${version}.zip`, mimeType: 'application/zip', buffer: bundle(version, fail, extra) })
    await review.getByText(version, { exact: true }).waitFor()
  }
  async function approve(update = false, extra = false) {
    for (const permission of extra ? [...grants, 'metadata.write'] : grants) await review.getByRole('checkbox', { name: new RegExp('^' + permission) }).check()
    await review.getByRole('checkbox', { name: 'I reviewed this package' }).check()
    await review.getByRole('button', { name: update ? 'Approve update' : 'Approve installation', exact: true }).click()
  }
  await page.goto(`${base}/config/plugins`)
  await page.getByRole('button', { name: 'Install from ZIP', exact: true }).click()
  await page.getByLabel('Plugin ZIP', { exact: true }).setInputFiles({ name: 'bad.zip', mimeType: 'application/zip', buffer: Buffer.from('invalid') })
  await review.getByRole('alert').filter({ hasText: 'Malformed ZIP' }).waitFor()
  await upload('1.0.0')
  assert.strictEqual(await review.getByRole('button', { name: 'Approve installation' }).isDisabled(), true)
  await approve()
  await card.getByRole('button', { name: 'Enable', exact: true }).waitFor()
  const installed = await page.evaluate(async id => (await window.$nuxt.$axios.$get('/api/plugins')).plugins.find(plugin => plugin.id === id), id)
  assert.strictEqual(installed.status, 'disabled')
  assert.strictEqual(installed.package.approved, true)
  await card.getByRole('button', { name: 'Enable', exact: true }).click()
  await card.getByRole('button', { name: 'Disable', exact: true }).waitFor()
  if (process.env.VERIFY_SANDBOX_RUNTIME === '1') {
    await page.getByText('Sandbox: Available', { exact: false }).waitFor()
    const running = await page.evaluate(async id => (await window.$nuxt.$axios.$get('/api/plugins')).plugins.find(plugin => plugin.id === id), id)
    assert.strictEqual(running.health.runtime, 'sandbox'); assert.strictEqual(running.health.securityIsolation, true)
    assert.strictEqual(running.health.limits.network, 'none')
    await card.getByRole('button', { name: 'Restart', exact: true }).click()
    await page.waitForFunction(([id, previous]) => { const plugin = window.$nuxt.$store.state.plugins.find(plugin => plugin.id === id); return plugin?.status === 'enabled' && plugin?.health.container !== previous }, [id, running.health.container])
    const restarted = await page.evaluate(async id => (await window.$nuxt.$axios.$get('/api/plugins')).plugins.find(plugin => plugin.id === id), id)
    assert.notStrictEqual(restarted.health.container, running.health.container)
  }
  await card.getByRole('link', { name: 'Configure' }).click()
  await page.getByLabel('Package report label', { exact: true }).fill('Saved package label')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Configuration saved.', { exact: true }).waitFor()
  await page.goto(`${base}/item/${itemId}`)
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'ZIP plugin report', exact: true }).click()
  await page.getByRole('button', { name: 'Run action' }).click()
  await page.getByRole('status').filter({ hasText: 'Saved package label: Plugin Test Audiobook' }).waitFor()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.goto(`${base}/config/plugins`)
  await card.getByRole('button', { name: 'Update from ZIP', exact: true }).click()
  await upload('1.1.0', false, true)
  assert.strictEqual(await review.getByRole('checkbox', { name: 'metadata.write' }).isChecked(), false)
  await review.getByRole('checkbox', { name: 'I reviewed this package' }).check()
  assert.strictEqual(await review.getByRole('button', { name: 'Approve update' }).isDisabled(), true)
  await approve(true, true)
  await card.getByText('v1.1.0', { exact: true }).waitFor()
  await card.getByRole('button', { name: 'Disable', exact: true }).waitFor()
  await card.getByRole('button', { name: 'Update from ZIP', exact: true }).click()
  await upload('1.2.0', true, true)
  await approve(true, true)
  await review.getByRole('alert').filter({ hasText: 'rolled back' }).waitFor()
  await card.getByText('v1.1.0', { exact: true }).waitFor()
  await review.getByRole('button', { name: 'Cancel package', exact: true }).click()
  await card.getByRole('link', { name: 'Configure' }).click()
  assert.strictEqual(await page.getByLabel('Package report label', { exact: true }).inputValue(), 'Saved package label')
  await page.goto(`${base}/config/plugins`)
  await card.getByRole('button', { name: 'Roll back version', exact: true }).click()
  await review.getByText('1.0.0', { exact: true }).waitFor()
  await review.getByRole('checkbox', { name: 'I reviewed this package' }).check()
  await review.getByRole('button', { name: 'Approve rollback', exact: true }).click()
  await card.getByText('v1.0.0', { exact: true }).waitFor()
  await card.getByRole('button', { name: 'Uninstall', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Retain plugin configuration and storage for reinstallation', exact: true }).check()
  await page.getByRole('button', { name: 'Confirm uninstall', exact: true }).click()
  await card.getByText('Files removed; configuration and storage retained.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Install from ZIP', exact: true }).click()
  await upload('1.0.0')
  await approve(false)
  await card.getByRole('button', { name: 'Enable', exact: true }).waitFor()
  await card.getByRole('link', { name: 'Configure' }).click()
  assert.strictEqual(await page.getByLabel('Package report label', { exact: true }).inputValue(), 'Saved package label')
  await page.goto(`${base}/config/plugins`)
  await card.getByRole('button', { name: 'Uninstall', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Retain plugin configuration and storage for reinstallation', exact: true }).uncheck()
  await page.getByRole('button', { name: 'Confirm uninstall', exact: true }).click()
  await card.waitFor({ state: 'detached' })
  const remaining = await page.evaluate(async () => (await window.$nuxt.$axios.$get('/api/plugins')).plugins)
  assert(!remaining.some(plugin => plugin.id === id))
  assert(remaining.some(plugin => plugin.manifest.name === 'example-plugin'))
  const title = await page.evaluate(async itemId => (await window.$nuxt.$axios.$get(`/api/items/${itemId}`)).media.metadata.title, itemId)
  assert.strictEqual(title, 'Plugin Test Audiobook')
  if (process.env.VERIFY_SANDBOX_RUNTIME === '1') console.log('Phase 7 sandbox browser verification passed: availability, permissions, explicit approval, SDK action, restart, update/rollback and uninstall.')
  console.log('Phase 6 browser verification passed: invalid ZIP, manifest/permission review, explicit trust, disabled installation, selected runtime execution, config/action, new-grant approval, update/rollback, retain/reinstall and permanent removal.')
}
