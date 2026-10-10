const assert = require('assert')
const { spawnSync } = require('child_process')
const Path = require('path')

describe('Plugin failure boundary', () => {
  it('cannot contain an event-loop-blocking init inside the server process', function () {
    this.timeout(5000)
    const managerPath = Path.resolve(__dirname, '../../../server/managers/PluginManager')
    const code = `
      process.env.ALLOW_PLUGINS = '1'
      process.env.ABS_PLUGIN_RUNTIME = 'in-process'
      const manager = require(${JSON.stringify(managerPath)})
      const plugin = { manifest: { id: 'test', name: 'blocking' }, instance: { id: 'test' }, cleanups: [], queue: Promise.resolve(), entryPath: require.resolve(${JSON.stringify(Path.resolve(process.cwd(), 'test/server/managers/plugins/blocking-plugin.cjs'))}) }
      manager.plugins = [plugin]
      manager.setEnabled(plugin, true)
    `
    const result = spawnSync(process.execPath, ['-e', code], { timeout: 1500, killSignal: 'SIGKILL' })
    assert.strictEqual(result.error?.code, 'ETIMEDOUT', `Expected a blocked process, got ${result.stderr}`)
  })
})
