const { execFile, spawn } = require('child_process')
const fs = require('fs/promises')
const os = require('os')
const Path = require('path')
const { randomBytes, createHash } = require('crypto')
const ProcessRuntime = require('./ProcessRuntime')
const Archive = require('../PluginArchive')
const { PluginError } = require('../PluginError')
const { MAX_BYTES } = require('./Protocol')

function unavailable(message) { return new PluginError('SANDBOX_UNAVAILABLE', message) }
function docker(args) {
  return new Promise((resolve, reject) => {
    execFile('docker', args, { timeout: 30000, maxBuffer: 2 * MAX_BYTES, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new PluginError('SANDBOX_UNAVAILABLE', `Docker ${args[0]} failed or timed out; check daemon access and sandbox prerequisites`, { reason: String(stderr || error.message).slice(0, 512) }))
      else resolve(stdout.trim())
    })
  })
}
async function remove(args) {
  try { return await docker(args) }
  catch (error) {
    if (!/No such (container|image):/.test(error.details?.reason || '')) throw error
  }
}
function limit(name, fallback, min, max) {
  const value = Number(process.env[name] || fallback)
  if (!Number.isInteger(value) || value < min || value > max) throw unavailable(`Invalid sandbox setting ${name}`)
  return value
}
class SandboxRuntime extends ProcessRuntime {
  constructor(plugin, options) {
    if (process.env.ABS_PLUGIN_SANDBOX !== '1') throw unavailable('Sandbox is not enabled by the administrator (ABS_PLUGIN_SANDBOX=1)')
    super(plugin, options)
    this.kind = 'sandbox'
    this.healthData.runtime = this.kind
    this.healthData.securityIsolation = false
  }
  static async availability() {
    if (SandboxRuntime.recoveryError) throw unavailable(SandboxRuntime.recoveryError)
    if (process.env.ABS_PLUGIN_SANDBOX !== '1') throw unavailable('Sandbox is not enabled by the administrator (ABS_PLUGIN_SANDBOX=1)')
    const image = process.env.ABS_PLUGIN_SANDBOX_IMAGE
    if (!/^sha256:[a-f0-9]{64}$/.test(image || '')) throw unavailable('Set ABS_PLUGIN_SANDBOX_IMAGE to a locally built, reviewed immutable sha256 image ID')
    const info = JSON.parse(await docker(['info', '--format', '{{json .}}']))
    if (info.CgroupVersion !== '2' || info.OSType !== 'linux' || !info.MemoryLimit || !info.SwapLimit || !info.CpuCfsQuota || !info.PidsLimit || !info.SecurityOptions?.some(entry => entry.startsWith('name=seccomp'))) throw unavailable('Linux Docker with enforced memory, swap, CPU, PID limits and seccomp is required')
    const definition = JSON.parse(await docker(['image', 'inspect', image]))[0]
    if (definition.Config.Volumes && Object.keys(definition.Config.Volumes).length) throw unavailable('Sandbox images must not declare volumes')
    if (definition.Config.Labels?.['org.audiobookshelf.plugin-sdk'] !== '1') throw unavailable('Sandbox image must implement the reviewed SDK v1 stdio worker')
    if (definition.Os !== 'linux') throw unavailable('Linux sandbox image required')
    return { image, available: true, backend: 'docker', network: 'none' }
  }
  static owner() {
    return createHash('sha256').update(Path.resolve(global.MetadataPath || process.cwd())).digest('hex')
  }
  static async reap() {
    await SandboxRuntime.availability()
    const filter = `label=org.audiobookshelf.plugin-owner=${SandboxRuntime.owner()}`
    const containers = (await docker(['ps', '--all', '--quiet', '--filter', filter])).split('\n').filter(Boolean)
    if (containers.some(id => !/^[a-f0-9]{12,64}$/.test(id))) throw unavailable('Invalid Docker container inventory')
    if (containers.length) await Promise.all(containers.map(id => remove(['rm', '--force', id])))
    const images = [...new Set((await docker(['image', 'ls', '--all', '--quiet', '--no-trunc', '--filter', filter])).split('\n').filter(Boolean))]
    if (images.some(id => !/^sha256:[a-f0-9]{64}$/.test(id))) throw unavailable('Invalid Docker image inventory')
    if (images.length) await Promise.all(images.map(id => remove(['image', 'rm', '--force', id])))
  }
  async spawnWorker() {
    if (SandboxRuntime.recoveryError) throw unavailable(SandboxRuntime.recoveryError)
    const { image } = await SandboxRuntime.availability()
    const maximum = limit('ABS_PLUGIN_SANDBOX_MAX_PLUGINS', 8, 1, 32)
    if (SandboxRuntime.active.size >= maximum) throw new PluginError('RESOURCE_LIMIT', 'Sandbox concurrent-plugin limit reached')
    SandboxRuntime.active.add(this)
    this.owner = SandboxRuntime.owner()
    const memory = limit('ABS_PLUGIN_SANDBOX_MEMORY_MB', 256, 128, 1024)
    const cpu = limit('ABS_PLUGIN_SANDBOX_CPU_PERCENT', 50, 10, 200)
    const pids = limit('ABS_PLUGIN_SANDBOX_PIDS', 64, 32, 256)
    const temporary = limit('ABS_PLUGIN_SANDBOX_TMP_MB', 16, 1, 64)
    this.directory = await fs.mkdtemp(Path.join(os.tmpdir(), 'abs-plugin-sandbox-'))
    const source = Path.dirname(this.plugin.entryPath), snapshot = Path.join(this.directory, 'package')
    const digest = await Archive.digest(source)
    await fs.cp(source, snapshot, { recursive: true, dereference: false })
    if (await Archive.digest(snapshot) !== digest) throw unavailable('Package changed while preparing sandbox')
    async function modes(directory) {
      await fs.chmod(directory, 0o755)
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const file = Path.join(directory, entry.name)
        if (entry.isDirectory()) await modes(file)
        else await fs.chmod(file, 0o644)
      }
    }
    await modes(snapshot)
    this.containerName = `abs-plugin-${randomBytes(16).toString('hex')}`
    // Populate a stopped staging container; it never executes plugin code. Docker
    // refuses cp into a read-only root, so commit this private layer before creating
    // the executable container with the final verified restrictions. No host mounts.
    this.stagingName = `${this.containerName}-stage`
    await docker(['create', '--name', this.stagingName, '--label', 'org.audiobookshelf.plugin-sandbox=1', '--label', `org.audiobookshelf.plugin-owner=${this.owner}`,  '--pull', 'never', '--network', 'none', '--entrypoint', '/usr/local/bin/node', image])
    await docker(['cp', `${snapshot}/.`, `${this.stagingName}:/plugin`])
    this.bundleImage = await docker(['commit', '--change', `LABEL org.audiobookshelf.plugin-owner=${this.owner}`, '--change', `LABEL org.audiobookshelf.plugin-instance=${this.containerName}`, this.stagingName])
    await docker(['rm', '--force', this.stagingName])
    await docker(['create', '--name', this.containerName, '--label', 'org.audiobookshelf.plugin-sandbox=1', '--label', `org.audiobookshelf.plugin-owner=${this.owner}`,  '--pull', 'never',
      '--interactive', '--read-only', '--network', 'none', '--ipc', 'none', '--cgroupns', 'private', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges=true',
      '--user', '65532:65532', '--memory', `${memory}m`, '--memory-swap', `${memory}m`, '--cpus', String(cpu / 100), '--pids-limit', String(pids),
      '--ulimit', 'nofile=128:128', '--ulimit', 'core=0:0', '--tmpfs', `/tmp:rw,noexec,nosuid,nodev,size=${temporary}m,mode=1777`,
      '--log-driver', 'none', '--restart', 'no', '--no-healthcheck', '--workdir', '/plugin', '--entrypoint', '/usr/local/bin/node', this.bundleImage,
      '--max-old-space-size=128', '/sdk/runtime/sandboxTransport.js', String(memory * 1048576), String(cpu), String(pids)])
    const config = JSON.parse(await docker(['inspect', this.containerName]))[0]
    const h = config.HostConfig
    if (!h.ReadonlyRootfs || h.Privileged || h.NetworkMode !== 'none' || h.PidMode || h.IpcMode !== 'none' || h.CgroupnsMode !== 'private' ||
        config.Config.User !== '65532:65532' || !h.CapDrop?.includes('ALL') || h.CapAdd?.length ||
        !h.SecurityOpt?.includes('no-new-privileges=true') || h.SecurityOpt.some(option => option.includes('unconfined')) ||
        h.Memory !== memory * 1048576 || h.MemorySwap !== h.Memory || h.NanoCpus !== cpu * 10000000 || h.PidsLimit !== pids ||
        config.Mounts?.length || h.Binds?.length || h.Devices?.length || h.DeviceRequests?.length || Object.keys(h.PortBindings || {}).length ||
        Object.keys(h.Tmpfs || {}).join() !== '/tmp') throw unavailable('Container configuration failed security verification')
    this.healthData.securityIsolation = true
    this.healthData.container = this.containerName
    this.healthData.image = image
    this.healthData.limits = { memoryMb: memory, cpuPercent: cpu, pids, temporaryMb: temporary, network: 'none', readOnly: true, nonRoot: true, capabilities: 'none', mounts: 'none', seccomp: 'default' }
    this.workerEntry = '/plugin/index.js'
    const child = spawn('docker', ['start', '--attach', '--interactive', this.containerName], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    child.connected = true
    child.send = (message, callback) => child.stdin.write(`${JSON.stringify(message)}\n`, callback)
    child.stdin.on('error', () => { if (!this.stopping) this.fail(new PluginError('RUNTIME_EXITED', 'Container input disconnected')) })
    child.once('close', () => { child.connected = false })
    let buffered = Buffer.alloc(0)
    child.stdout.on('data', chunk => {
      buffered = Buffer.concat([buffered, chunk])
      let end
      while ((end = buffered.indexOf(10)) >= 0) {
        if (end > MAX_BYTES) { this.fail(new PluginError('RESOURCE_LIMIT', 'Container frame too large')); return }
        const line = buffered.subarray(0, end); buffered = buffered.subarray(end + 1)
        try { child.emit('message', JSON.parse(line.toString('utf8'))) }
        catch (error) { this.fail(new PluginError('PROTOCOL_ERROR', 'Malformed container frame')); return }
      }
      if (buffered.length > MAX_BYTES) this.fail(new PluginError('RESOURCE_LIMIT', 'Container frame too large'))
    })
    return child
  }
  kill() {
    if (!this.removal && this.containerName) this.removal = this.removeContainers()
    // Preserve the rejection for stop(); avoid an unhandled rejection in fail().
    this.removal?.catch(() => {})
    this.child?.kill('SIGKILL')
  }
  async removeContainers() {
    try {
      try {
        const state = JSON.parse(await docker(['inspect', this.containerName]))[0].State
        this.healthData.containerExit = { code: state.ExitCode, oomKilled: state.OOMKilled, finishedAt: state.FinishedAt }
      } catch (error) { /* Startup may fail before a container exists. Removal still must succeed. */ }
      await remove(['rm', '--force', this.containerName])
      await remove(['rm', '--force', `${this.containerName}-stage`])
      if (this.bundleImage) await remove(['image', 'rm', '--force', this.bundleImage])
    } catch (error) {
      SandboxRuntime.recoveryError = 'Sandbox cleanup failed; recover owned containers at ABS restart before enabling more plugins'
      throw error
    }
  }

  async stop() {
    try {
      await super.stop()
      if (this.removal) await this.removal
    } finally { SandboxRuntime.active.delete(this) }
  }
}
SandboxRuntime.active = new Set()
module.exports = SandboxRuntime
