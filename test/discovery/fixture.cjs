// Called exclusively by the disposable browser fixture before enabling Discovery.
const { randomUUID } = require('node:crypto')
const { open } = require('../../examples/plugins/discovery/catalog')
const { features } = require('../../examples/plugins/discovery/rank')
module.exports = async function seed(D, library, folder, metadata, n) {
  const db = open(require('node:path').join(metadata, 'discovery.sqlite'))
  let source
  const start = performance.now()
  try {
    for (let offset = 25; offset < n; offset += 250) {
      const books = [],
        items = [],
        docs = []
      for (let i = offset; i < Math.min(offset + 250, n); i++) {
        const id = randomUUID(),
          mid = randomUUID(),
          title = 'Voyage ' + i
        if (i === 25) source = id
        const topics = [
          'maritime investigation island harbor murder',
          'orbital fleet starship rebellion',
          'medieval court palace betrayal',
          'military campaign civil war',
          'culinary mystery village bakery'
        ]
        const description = i % 9 ? topics[i % 5] + ' ' + topics[Math.floor(i / 29) % 5] + ' expedition ' + (i % 117) : ''
        const tags = ['theme ' + (i % 61)],
          genres = [i % 5 ? 'Adventure' : 'Mystery']
        books.push({ id: mid, title, titleIgnorePrefix: title, description, tags, genres, narrators: [], audioFiles: [], chapters: [], duration: 1800 + i })
        items.push({
          id,
          mediaId: mid,
          libraryId: library.id,
          libraryFolderId: folder.id,
          mediaType: 'book',
          path: folder.path + '/' + id,
          relPath: id,
          libraryFiles: [],
          isInvalid: false,
          isMissing: false
        })
        docs.push({ lib: library.id, id, added: i, series: [], title, f: features({ description, tags, genres }) })
      }
      await D.sequelize.transaction(async (transaction) => {
        await D.bookModel.bulkCreate(books, { transaction, hooks: false })
        await D.libraryItemModel.bulkCreate(items, { transaction, hooks: false })
      })
      db.batch(() => docs.forEach((doc) => db.update(doc)))
    }
    console.log('Seeded', n, 'in ms', performance.now() - start)
    return source
  } finally {
    db.close()
  }
}
