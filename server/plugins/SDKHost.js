// Host adapter: ABS internals stay behind these methods, never in SDK contexts.
const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const { PluginError } = require('./PluginError')

const stringFields = ['title', 'subtitle', 'publishedYear', 'publishedDate', 'publisher', 'description', 'isbn', 'asin', 'language']
const arrayFields = ['narrators', 'genres', 'tags']
const booleanFields = ['explicit', 'abridged']
const timestamp = (value) => value ? new Date(value).toISOString() : null

class SDKHost {
  constructor(database = Database, sockets = SocketAuthority) {
    this.database = database
    this.sockets = sockets
  }

  async user(userId) {
    if (!userId) throw new PluginError('AUTH_REQUIRED', 'This SDK operation requires an authenticated action or configuration request')
    const user = await this.database.userModel.findByPk(userId)
    if (!user?.isActive || !user.isAdminOrUp) throw new PluginError('PERMISSION_DENIED', 'Plugin APIs require an active administrator or root user')
    return user
  }

  async item(itemId, user) {
    if (typeof itemId !== 'string' || !itemId) throw new PluginError('INVALID_ARGUMENT', 'itemId must be a non-empty string')
    const item = await this.database.libraryItemModel.getExpandedById(itemId)
    if (!item) throw new PluginError('NOT_FOUND', 'Library item not found')
    if (!user.checkCanAccessLibraryItem(item)) throw new PluginError('PERMISSION_DENIED', 'You cannot access this library item')
    return item
  }

  metadataDto(item) {
    const media = item.media
    const dto = {}
    for (const key of stringFields) dto[key] = media[key] ?? null
    dto.authors = (media.authors || []).map((author) => ({ id: author.id, name: author.name }))
    dto.series = (media.series || []).map((series) => ({ id: series.id, name: series.name, sequence: series.bookSeries?.sequence ?? null }))
    for (const key of arrayFields) dto[key] = [...(media[key] || [])]
    for (const key of booleanFields) dto[key] = !!media[key]
    return dto
  }

  itemDto(item) {
    return { id: item.id, libraryId: item.libraryId, mediaType: item.mediaType, title: item.media.title || '', duration: item.media.duration || 0, isMissing: !!item.isMissing, isInvalid: !!item.isInvalid, createdAt: timestamp(item.createdAt), updatedAt: timestamp(item.updatedAt) }
  }

  async libraries(userId) {
    const user = await this.user(userId)
    const libraries = await this.database.libraryModel.findAll({ order: [['id', 'ASC']] })
    return libraries.filter((library) => user.checkCanAccessLibrary(library.id)).map((library) => ({ id: library.id, name: library.name, mediaType: library.mediaType }))
  }

  async getLibrary(id, userId) {
    if (typeof id !== 'string' || !id) throw new PluginError('INVALID_ARGUMENT', 'id must be a non-empty string')
    const user = await this.user(userId)
    if (!user.checkCanAccessLibrary(id)) throw new PluginError('PERMISSION_DENIED', 'You cannot access this library')
    const library = await this.database.libraryModel.findByPk(id)
    if (!library) throw new PluginError('NOT_FOUND', 'Library not found')
    return { id: library.id, name: library.name, mediaType: library.mediaType }
  }

  async getItem(id, userId) {
    return this.itemDto(await this.item(id, await this.user(userId)))
  }

  async listItems(options, userId) {
    const user = await this.user(userId)
    if (typeof options.libraryId !== 'string' || !options.libraryId) throw new PluginError('INVALID_ARGUMENT', 'libraryId is required')
    if (!user.checkCanAccessLibrary(options.libraryId)) throw new PluginError('PERMISSION_DENIED', 'You cannot access this library')
    const records = await this.database.libraryItemModel.findAll({ where: { libraryId: options.libraryId }, order: [['id', 'ASC']], limit: options.limit, offset: options.offset })
    const items = []
    for (const record of records) {
      const item = await this.database.libraryItemModel.getExpandedById(record.id)
      if (item && user.checkCanAccessLibraryItem(item)) items.push(this.itemDto(item))
    }
    return { items, nextOffset: records.length === options.limit ? options.offset + records.length : null }
  }

  async getMetadata(id, userId) {
    const item = await this.item(id, await this.user(userId))
    if (item.mediaType !== 'book') throw new PluginError('INVALID_ARGUMENT', 'SDK v1 metadata APIs support books')
    return this.metadataDto(item)
  }

  async updateMetadata(id, patch, userId) {
    const user = await this.user(userId)
    if (!user.canUpdate) throw new PluginError('PERMISSION_DENIED', 'Your account cannot update metadata')
    const item = await this.item(id, user)
    if (item.mediaType !== 'book') throw new PluginError('INVALID_ARGUMENT', 'SDK v1 metadata APIs support books')
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new PluginError('INVALID_ARGUMENT', 'patch must be an object')
    for (const [key, value] of Object.entries(patch)) {
      if (stringFields.includes(key)) {
        if (value !== null && typeof value !== 'string') throw new PluginError('INVALID_ARGUMENT', `${key} must be a string or null`)
        if (value?.length > 100000) throw new PluginError('INVALID_ARGUMENT', `${key} is too long`)
        if (key === 'title' && !value?.trim()) throw new PluginError('INVALID_ARGUMENT', 'title cannot be empty')
      } else if (arrayFields.includes(key)) {
        if (!Array.isArray(value) || value.length > 1000 || value.some((entry) => typeof entry !== 'string' || entry.length > 1000)) throw new PluginError('INVALID_ARGUMENT', `${key} must be an array of strings`)
      } else if (booleanFields.includes(key)) {
        if (typeof value !== 'boolean') throw new PluginError('INVALID_ARGUMENT', `${key} must be a boolean`)
      } else throw new PluginError('INVALID_ARGUMENT', `Metadata field ${key} is not writable in SDK v1`)
    }
    const { tags, ...metadata } = patch
    const updated = await item.media.updateFromRequest({ metadata, ...(tags !== undefined ? { tags } : {}) })
    const warnings = []
    if (updated) {
      item.changed('updatedAt', true)
      await item.save()
      // Preserve native ABS sanitization, title hooks, metadata files and socket updates.
      try {
        if (!(await item.saveMetadataFile())) warnings.push({ code: 'METADATA_FILE_NOT_WRITTEN', message: 'Metadata was saved in ABS but its metadata file could not be written' })
      } catch (error) { warnings.push({ code: 'METADATA_FILE_NOT_WRITTEN', message: 'Metadata was saved in ABS but its metadata file could not be written' }) }
      this.sockets.libraryItemEmitter('item_updated', item)
    }
    return { updated, metadata: this.metadataDto(item), warnings }
  }

  async progress(options, userId) {
    const user = await this.user(userId)
    if (options.userId !== undefined && options.userId !== user.id) throw new PluginError('PERMISSION_DENIED', 'SDK v1 exposes only the current user’s progress')
    const rows = await this.database.mediaProgressModel.findAll({ where: { userId: user.id }, order: [['id', 'ASC']], limit: options.limit, offset: options.offset })
    const items = []
    for (const row of rows) {
      if (!['book', 'podcastEpisode'].includes(row.mediaItemType)) continue
      const where = row.mediaItemType === 'book' ? { mediaId: row.mediaItemId, mediaType: 'book' } : { mediaId: row.podcastId, mediaType: 'podcast' }
      const item = await this.database.libraryItemModel.findOneExpanded(where)
      if (!item || !user.checkCanAccessLibraryItem(item)) continue
      items.push({ id: row.id, userId: user.id, itemId: item.id, episodeId: row.mediaItemType === 'book' ? null : row.mediaItemId, duration: row.duration || 0, currentTime: row.currentTime || 0, isFinished: !!row.isFinished, ebookProgress: row.ebookProgress ?? null, updatedAt: timestamp(row.updatedAt) })
    }
    return { items, nextOffset: rows.length === options.limit ? options.offset + rows.length : null }
  }

  async readPlugin(id) {
    const record = await this.database.pluginModel.findByPk(id)
    if (!record) throw new PluginError('NOT_FOUND', 'Plugin record not found')
    return record
  }

  // Returns a disposer. Hook callbacks enqueue notifications; they never block saves.
  subscribe(name, hookId, notify) {
    const definition = {
      'items.updated': ['libraryItem', (record) => ({ itemId: record.id, libraryId: record.libraryId })],
      'metadata.updated': ['book', null],
      'library.updated': ['library', (record) => ({ libraryId: record.id })]
    }[name]
    if (!definition) throw new PluginError('INVALID_ARGUMENT', `Unsupported event ${name}`)
    const model = this.database.models[definition[0]]
    if (!model) throw new PluginError('INTERNAL_ERROR', 'Event model is unavailable')
    model.addHook('afterSave', hookId, (record) => {
      if (definition[1]) { notify(definition[1](record)); return }
      // Never let notification lookup or a plugin callback fail an ABS save.
      const pending = Promise.resolve().then(() => this.database.libraryItemModel.findAll({ where: { mediaId: record.id, mediaType: 'book' }, attributes: ['id', 'libraryId'] }))
      pending.then((items) => {
        for (const item of items) notify({ itemId: item.id, libraryId: item.libraryId })
      }).catch(() => notify(null, new PluginError('INTERNAL_ERROR', 'Metadata event lookup failed')))
    })
    return () => model.removeHook('afterSave', hookId)
  }
}

module.exports = SDKHost
