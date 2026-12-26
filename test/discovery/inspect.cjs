// Print an authenticated, cache-only comparison. Do not put credentials in argv.
const [base, library, page, id] = process.argv.slice(2)
async function compare() {
  if (!process.env.ABS_TOKEN || !base || !library || !['home', 'book', 'series'].includes(page) || (!id && page !== 'home'))
    throw Error('Set ABS_TOKEN and supply BASE_URL LIBRARY_ID home|book|series [ID]')
  const url = new URL(base.replace(/\/$/, '') + '/api/libraries/' + encodeURIComponent(library) + '/plugin-shelves')
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
  )
    throw Error('Use HTTPS or loopback HTTP and omit credentials from the URL')
  for (const conventional of [true, false]) {
    const response = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
      headers: { authorization: 'Bearer ' + process.env.ABS_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ page, id, inspect: true, cacheOnly: true, conventional })
    })
    if (!response.ok) throw Error('ABS request returned ' + response.status)
    const result = await response.json()
    if (!result?.diagnostics) throw Error('Requires enabled Discovery and an administrator with access to this context')
    console.log(
      JSON.stringify({
        mode: conventional ? 'conventional' : 'configured cached signals',
        aiOptIn: result.settings.ai,
        available: result.aiAvailable,
        shelves: result.shelves.map((s) => ({
          label: s.label,
          items: s.items.map((x) => ({ title: x.series?.name || x.card.media.metadata.title, reason: x.reason }))
        })),
        ...result.diagnostics
      })
    )
  }
}
compare().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
