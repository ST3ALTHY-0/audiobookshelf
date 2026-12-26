// Isolated ABS instance for browser verification. Never touches the user's data.
const Path = require('path')
const fs = require('fs/promises')
const os = require('os')
const root = Path.resolve(__dirname, '../..')
process.env.NODE_ENV = 'production'
process.env.ALLOW_PLUGINS = process.env.VERIFY_PLUGINS_DISABLED === '1' ? '0' : '1'
process.env.SKIP_BINARIES_CHECK = '1'
process.env.FFMPEG_PATH = '/usr/bin/ffmpeg'
process.env.FFPROBE_PATH = '/usr/bin/ffprobe'
delete process.env.NUSQLITE3_PATH
delete process.env.DEV_PLUGINS_PATH
delete process.env.REACT_CLIENT_PATH
global.appRoot = root
const Server = require('../../dist-server/server/Server')
const Database = require('../../dist-server/server/Database')
let server, tempPath, registryFixture
async function main() {
  tempPath = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-browser-'))
  await fs.mkdir(Path.join(tempPath, 'config'))
  await fs.mkdir(Path.join(tempPath, 'metadata'))
  await fs.mkdir(Path.join(tempPath, 'books'))
  await fs.cp(Path.join(root, 'test/server/managers/plugins'), Path.join(tempPath, 'metadata/plugins'), { recursive: true })
  if(process.env.VERIFY_DISCOVERY)await fs.cp(Path.join(root,'examples/plugins/discovery'),Path.join(tempPath,'metadata/plugins/discovery'),{recursive:true})
  if (process.env.VERIFY_METADATA_PLUGIN === '1') {
    await require('../../examples/install-local-plugin.cjs')('advanced-metadata', Path.join(tempPath, 'metadata'))
  }
  if (process.env.VERIFY_SDK_PLUGIN === '1') {
    await require('../../examples/install-local-plugin.cjs')('sdk-starter', Path.join(tempPath, 'metadata'))
  }
  if (process.env.VERIFY_PROCESS_RUNTIME === '1') {
    process.env.ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS = '1'
    const manifestPath = Path.join(tempPath, 'metadata/plugins/sdk-starter/manifest.json')
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
    manifest.runtime = 'process'
    await fs.writeFile(manifestPath, JSON.stringify(manifest))
  }
  if (process.env.VERIFY_REGISTRY === '1') {
    process.env.ABS_PLUGIN_REGISTRY = '1'
    process.env.ABS_PLUGIN_REGISTRY_URL = 'https://raw.githubusercontent.com/abs-preview/registry/main/registry.json'
    registryFixture = require('../fixtures/communityRegistry.cjs')()
    require('../../dist-server/server/plugins/PluginRegistry').network = { download: registryFixture.download }
  }
  server = new Server('local', 0, '127.0.0.1', Path.join(tempPath, 'config'), Path.join(tempPath, 'metadata'), '/audiobookshelf')
  await server.start()
  if (!server.server.listening) await new Promise((resolve) => server.server.once('listening', resolve))
  const password = 'plugin-browser-test'
  await Database.createRootUser('root', await server.auth.localAuthStrategy.hashPassword(password), server.auth)
  const rootUser = await Database.userModel.findOne({ where: { type: 'root' } })
  await Database.userModel.create({ username: 'reader', pash: await server.auth.localAuthStrategy.hashPassword(password), type: 'user', isActive: true, permissions: { ...rootUser.permissions }, bookmarks: [], extraData: {} })
  const library = await Database.libraryModel.create({ name: 'Browser test library', mediaType: 'book', icon: 'book', displayOrder: 1, provider: 'google', settings: { ...Database.libraryModel.getDefaultLibrarySettingsForMediaType('book'), disableWatcher: true } })
  const folder = await Database.models.libraryFolder.create({ libraryId: library.id, path: Path.join(tempPath, 'books') })
  const book = await Database.models.book.create({ title: 'Plugin Test Audiobook', titleIgnorePrefix: 'Plugin Test Audiobook', subtitle: 'Browser verification', description: 'A fixture audiobook', duration: 3600, publishedYear: '2026', language: 'en', publisher: 'Test Publisher', narrators: ['Test Narrator'], tags: [], genres: ['Fiction'], audioFiles: [], chapters: [], explicit: false, abridged: false })
  const item = await Database.libraryItemModel.create({ libraryId: library.id, libraryFolderId: folder.id, mediaId: book.id, mediaType: 'book', path: Path.join(tempPath, 'books/test-book'), relPath: 'test-book', libraryFiles: [], isFile: false, isMissing: false, isInvalid: false, size: 0 })
  if(process.env.VERIFY_DISCOVERY){
    const manager=require('../../dist-server/server/managers/PluginManager')
    const second = await Database.libraryModel.create({name:'Empty collection',mediaType:'book',icon:'book',displayOrder:2,provider:'google',settings:library.settings})
    const series=await Database.seriesModel.create({libraryId:library.id,name:'Harbor Files'})
    for(let i=0;i<24;i++){
      const other=await Database.bookModel.create({...book.toJSON(),id:undefined,title:'Harbor '+i,description:'A fixture audiobook about a maritime investigation',genres:['Mystery']})
      await Database.libraryItemModel.create({...item.toJSON(),id:undefined,mediaId:other.id,path:item.path+i,relPath:item.relPath+i})
      if(i<3)await Database.models.bookSeries.create({bookId:other.id,seriesId:series.id,sequence:String(i+1)})
    }
    const source=process.env.DISCOVERY_SCALE&&await require("../discovery/fixture.cjs")(Database,library,folder,global.MetadataPath,Number(process.env.DISCOVERY_SCALE))
    await manager.setEnabled(manager.plugins.find(p=>p.manifest.name==='discovery'),true)
    process.send({port:server.server.address().port,second:second.id,itemId:source||item.id,library:library.id,series:series.id,password})
    return
  }
  process.send({ port: server.server.address().port, itemId: item.id, password, pluginsLoaded: require('../../dist-server/server/managers/PluginManager').plugins.length })
}
process.on('message', async (message) => {
  if (message?.type === 'revokeRegistry' && registryFixture) { registryFixture.revoke(message.version); process.send({ type: 'registryRevoked' }); return }
  if (message !== 'stop') return
  try {
    await server.stop()
    await Database.disconnect()
    await fs.rm(tempPath, { recursive: true, force: true })
    process.exit(0)
  } catch (error) { console.error(error); process.exit(1) }
})
main().catch((error) => { console.error(error); process.exit(1) })
