// Dependency-free example using the current ABS Sequelize metadata model.
const defaults = { requireIsbn: false, includeDescription: true, minimumDescriptionLength: 80, reportLabel: 'Audiobook metadata' }
const cache = new Map()
const hookName = 'advanced-metadata-cache'
const cleanText = (value) => String(value ?? '').trim().replace(/\s+/g, ' ')
const unique = (values) => [...new Set((values || []).map(cleanText).filter(Boolean))]

exports.init = async (context) => {
  cache.clear()
  const books = context.Database.models.book
  if (!books) throw new Error('The ABS audiobook metadata model is unavailable')
  books.addHook('afterSave', hookName, () => cache.clear())
  context.onDispose(() => books.removeHook('afterSave', hookName))
  const timer = setInterval(() => cache.clear(), 60000)
  context.onDispose(() => clearInterval(timer))
  context.onDispose(() => cache.clear())
}

exports.onConfigSave = async (context, config) => {
  if (typeof config.requireIsbn !== 'boolean' || typeof config.includeDescription !== 'boolean') return { error: 'Metadata options must be checkboxes' }
  if (!Number.isInteger(config.minimumDescriptionLength) || config.minimumDescriptionLength < 0 || config.minimumDescriptionLength > 2000) return { error: 'Minimum description length must be a whole number between 0 and 2000' }
  if (typeof config.reportLabel !== 'string' || !config.reportLabel.trim() || config.reportLabel.length > 100) return { error: 'Report label must contain 1–100 characters' }
  cache.clear()
  return { config: { requireIsbn: config.requireIsbn, includeDescription: config.includeDescription, minimumDescriptionLength: config.minimumDescriptionLength, reportLabel: config.reportLabel.trim() } }
}

function validIsbn(value) {
  const isbn = String(value || '').replace(/[\s-]/g, '').toUpperCase()
  if (/^\d{9}[\dX]$/.test(isbn)) {
    return [...isbn].reduce((sum, char, index) => sum + (char === 'X' ? 10 : Number(char)) * (10 - index), 0) % 11 === 0
  }
  if (/^\d{13}$/.test(isbn)) {
    return [...isbn].reduce((sum, char, index) => sum + Number(char) * (index % 2 === 0 ? 1 : 3), 0) % 10 === 0
  }
  return false
}

async function readMetadata(context, id) {
  // Always read the item: this verifies it still exists and yields fresh associations.
  const item = await context.Database.libraryItemModel.getExpandedById(id)
  if (!item || item.mediaType !== 'book' || !item.media) throw new Error('Audiobook metadata is unavailable. The item may have been removed.')
  const book = item.media
  const metadata = {
    title: book.title || '', subtitle: book.subtitle || '',
    authors: (book.authors || []).map((author) => author.name), narrators: book.narrators || [],
    series: (book.series || []).map((series) => `${series.name}${series.bookSeries?.sequence ? ` #${series.bookSeries.sequence}` : ''}`),
    publishedYear: book.publishedYear || '', publisher: book.publisher || '', language: book.language || '',
    isbn: book.isbn || '', asin: book.asin || '', description: book.description || '',
    genres: book.genres || [], tags: book.tags || [], duration: book.duration || 0
  }
  // Bound memory and key by all report inputs; changes to associations invalidate it too.
  const key = JSON.stringify([id, metadata, context.pluginInstance.config])
  if (cache.has(key)) return cache.get(key)
  if (cache.size >= 100) cache.clear()
  cache.set(key, metadata)
  return metadata
}

exports.onAction = async (context, name, target, data) => {
  if (target !== 'item.detail.actions' || data.entityType !== 'libraryItem') return { error: 'Select an audiobook to run this action' }
  if (!['inspect-metadata', 'audit-metadata', 'preview-cleanup'].includes(name)) return { error: 'Unknown metadata action' }
  const config = { ...defaults, ...context.pluginInstance.config }
  const metadata = await readMetadata(context, data.entityId)
  if (name === 'inspect-metadata') {
    const details = [
      { label: 'Title', value: metadata.title || 'Missing' },
      { label: 'Subtitle', value: metadata.subtitle || 'None' },
      { label: 'Authors', value: metadata.authors.join(', ') || 'Missing' },
      { label: 'Narrators', value: metadata.narrators.join(', ') || 'Missing' },
      { label: 'Series', value: metadata.series.join(', ') || 'None' },
      { label: 'Published year', value: metadata.publishedYear || 'Missing' },
      { label: 'Publisher', value: metadata.publisher || 'Missing' },
      { label: 'Language', value: metadata.language || 'Missing' },
      { label: 'ISBN', value: metadata.isbn || 'Missing' },
      { label: 'ASIN', value: metadata.asin || 'Missing' },
      { label: 'Duration', value: `${Math.round(metadata.duration / 60)} minutes` },
      { label: 'Genres', value: metadata.genres.join(', ') || 'Missing' },
      { label: 'Tags', value: metadata.tags.join(', ') || 'None' }
    ]
    if (config.includeDescription) details.push({ label: 'Description', value: metadata.description.slice(0, 2000) || 'Missing' })
    return { message: `${config.reportLabel}: ${metadata.title || 'Untitled audiobook'}`, details }
  }
  if (name === 'preview-cleanup') {
    return {
      message: 'Cleanup preview. No metadata has been changed.',
      details: [
        { label: 'Title preview', value: cleanText(metadata.title) },
        { label: 'Subtitle preview', value: cleanText(metadata.subtitle) },
        { label: 'Narrator preview', value: unique(metadata.narrators).join(', ') || 'Missing' },
        { label: 'Genre preview', value: unique(metadata.genres).join(', ') || 'Missing' },
        { label: 'Tag preview', value: unique(metadata.tags).join(', ') || 'None' }
      ]
    }
  }
  if (data.promptData?.checkNarrators !== undefined && typeof data.promptData.checkNarrators !== 'boolean') return { error: 'Check narrator credits must be a checkbox' }
  const findings = []
  const add = (label, value) => findings.push({ label, value })
  if (!cleanText(metadata.title)) add('Title', 'Add an audiobook title.')
  if (!metadata.authors.length) add('Authors', 'Add at least one author credit.')
  if (data.promptData?.checkNarrators !== false && !metadata.narrators.length) add('Narrators', 'Add at least one narrator credit.')
  if (!metadata.language) add('Language', 'Add a language.')
  if (!metadata.publisher) add('Publisher', 'Add a publisher.')
  if (!metadata.publishedYear) add('Published year', 'Add a published year.')
  if (config.requireIsbn && !metadata.isbn) add('ISBN', 'An ISBN is required by your settings.')
  if (metadata.isbn && !validIsbn(metadata.isbn)) add('ISBN', 'The ISBN format or checksum is invalid.')
  if (metadata.asin && !/^[A-Z0-9]{10}$/i.test(metadata.asin)) add('ASIN', 'The ASIN should contain 10 letters or digits.')
  if (metadata.description.replace(/<[^>]*>/g, '').trim().length < config.minimumDescriptionLength) add('Description', `Add a description with at least ${config.minimumDescriptionLength} characters.`)
  if (metadata.title !== cleanText(metadata.title)) add('Title spacing', 'Use Preview metadata cleanup to review whitespace changes.')
  if (unique(metadata.narrators).length !== metadata.narrators.length) add('Narrator credits', 'Some narrator credits are empty or duplicated.')
  return { message: `${config.reportLabel}: ${findings.length} issue${findings.length === 1 ? '' : 's'} found.`, details: findings.length ? findings : [{ label: 'Result', value: 'No issues found by the configured checks.' }] }
}
