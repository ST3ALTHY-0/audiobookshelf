const assert = require('node:assert/strict')
module.exports = async (page, ready, base) => {
  const home = base + '/library/' + ready.library
  await page.goto(home)
  if (process.env.DISCOVERY_SCALE) {
    await page.waitForFunction(() => !!window.$nuxt?.$store.state.user.accessToken)
    const result = await page.evaluate(async (ready) => {
      const req = () => window.$nuxt.$axios.$post('/api/libraries/' + ready.library + '/plugin-shelves', { page: 'book', id: ready.itemId })
      const times = []
      let response
      for (let i = 0; i < 6; i++) {
        const t = performance.now()
        response = await req()
        times.push(+(performance.now() - t).toFixed(1))
      }
      const t = performance.now()
      await Promise.all([req(), req(), req(), window.$nuxt.$axios.$get('/api/libraries/' + ready.library)])
      return { times, indexed: response.status.indexed, results: response.shelves.map((s) => s.items.length), concurrent: performance.now() - t }
    }, ready)
    console.log(process.env.DISCOVERY_SCALE, result)
    assert(result.results.length)
    return
  }
  const section = page.locator('section[aria-label="Discovery"]')
  await section.locator('article').first().waitFor()
  const token = await page.evaluate(() => window.$nuxt.$store.state.user.accessToken)
  const output = await require('node:util').promisify(require('node:child_process').execFile)(
    process.execPath,
    [require.resolve('./inspect.cjs'), base, ready.library, 'book', ready.itemId],
    { env: { ABS_TOKEN: token } }
  )
  const comparisons = output.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(comparisons.length, 2)
  assert(comparisons[0].shelves.length > 0)
  await section.getByRole('button', { name: 'Recommendation preferences' }).click()
  await section.getByLabel('Refresh every', { exact: false }).fill('12')
  await section.getByRole('button', { name: 'Save', exact: true }).click()
  await section.locator('button[aria-label="Refresh recommendations"]:enabled').waitFor()
  await section.getByText('Administration and diagnostics').click()
  await section.getByText('Toggle ranking trace').click()
  await section.locator('pre').waitFor()
  await section.getByRole('button', { name: 'Recommendation preferences' }).click()
  assert.equal(await section.locator('input[type=search]').count(), 0)
  assert.equal(await section.getByRole('group', { name: 'Recommendation controls' }).count(), 1)
  await section.getByRole('button', { name: 'Refresh recommendations' }).click()
  await page.waitForTimeout(500)
  const times = await page.evaluate(async (id) => {
    const req = () => window.$nuxt.$axios.$post('/api/libraries/' + id + '/plugin-shelves', { page: 'home' })
    const values = []
    for (let i = 0; i < 10; i++) {
      const start = performance.now()
      await req()
      values.push(performance.now() - start)
    }
    const start = performance.now()
    await Promise.all([req(), req(), req(), window.$nuxt.$axios.$get('/api/libraries/' + id)])
    return { values, concurrent: performance.now() - start }
  }, ready.library)
  console.log(times)
  await page.setViewportSize({ width: 390, height: 800 })
  const row = section.locator('[tabindex="0"]').last()
  await row.focus()
  await page.keyboard.press('End')
  await page.waitForTimeout(400)
  assert(await row.evaluate((el) => el.scrollWidth > el.clientWidth))
  await page.emulateMedia({ colorScheme: 'light' })
  await section.locator('summary').first().tap()
  await section.getByText('dismiss book', { exact: true }).first().click()
  await page.waitForTimeout(300)
  await section.getByRole('link', { name: 'Search Discover' }).focus()
  await page.keyboard.press('Enter')
  await page.waitForURL('**/plugins/discover?focus=search')
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search recommendations')
  await section.getByLabel('Search recommendations').fill('maritime investigation')
  await page.keyboard.press('Enter')
  await section.getByText('Back to recommendations').waitFor()
  await section.locator('article').first().waitFor()
  await section.getByLabel('Search recommendations').fill('zzzxnomatches')
  await section.getByRole('button', { name: 'Find', exact: true }).tap()
  await section.getByRole('status').waitFor()
  await page.route('**/plugin-shelves', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await section.getByText('Back to recommendations', { exact: true }).tap()
  await section.getByText(/Discovery unavailable/).waitFor()
  await section.getByText(/Discovery unavailable/).tap()
  await section.locator('article').first().waitFor()
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(base + '/item/' + ready.itemId)
  await section.locator('article').first().waitFor()
  await page.goto(home + '/series/' + ready.series)
  await section.waitFor()
  assert(await section.evaluate((el) => el.previousElementSibling.id.startsWith('shelf-')))
  await page.setViewportSize({ width: 1280, height: 850 })
  await page.locator('#siderail-buttons-container').getByRole('link', { name: 'Discover' }).click()
  await section.locator('article').first().waitFor()
  await page.reload()
  await section.getByRole('button', { name: 'Recommendation preferences' }).click()
  assert.equal(await section.getByLabel('Refresh every', { exact: false }).inputValue(), '12')
  await page.getByRole('button', { name: /Library: Browser test library/ }).click()
  await page.getByRole('menuitem', { name: 'Empty collection' }).click()
  await page.waitForURL('**/library/' + ready.second + '/plugins/discover')
  await section.getByRole('status').filter({ hasText: 'No matches' }).waitFor()
  assert.equal(await section.locator('article').count(), 0)
  await page.goto(base + '/config/plugins/86303fcb-689a-41fc-a4c0-a675af216607')
  await page.getByText('Embedding batch size', { exact: false }).first().waitFor()
  await page.evaluate(() => window.$nuxt.$axios.$post('/api/plugins/86303fcb-689a-41fc-a4c0-a675af216607/enabled', { enabled: false }))
  await page.goto(home + '/plugins/discover')
  await page.waitForURL(home)
  assert.equal(await page.locator('a[href*="/plugins/discover"]').count(), 0)
  assert.equal(await section.count(), 0)
  console.log('Discovery browser passed')
}
