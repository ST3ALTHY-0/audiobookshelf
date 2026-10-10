// Private stdio transport: stdout is protocol only; ordinary console output is discarded.
const { MAX_BYTES } = require('./Protocol')
// Verify effective kernel restrictions before accepting bootstrap or loading plugin code.
const fs = require('fs')
const os = require('os')
const status = fs.readFileSync('/proc/self/status', 'utf8')
const read = name => fs.readFileSync(`/sys/fs/cgroup/${name}`, 'utf8').trim()
const [memory, cpu, pids] = process.argv.slice(2).map(Number)
const [quota, period] = read('cpu.max').split(' ').map(Number)
const mounts = fs.readFileSync('/proc/mounts', 'utf8').split('\n').map(line => line.split(' '))
const root = mounts.find(parts => parts[1] === '/')
const temporary = mounts.find(parts => parts[1] === '/tmp')
if (process.getuid() !== 65532 || !/NoNewPrivs:\s+1/.test(status) || !/Seccomp:\s+2/.test(status) ||
    !/CapEff:\s+0+\n/.test(status) || !/CapBnd:\s+0+\n/.test(status) ||
    !Number.isFinite(memory) || !Number.isFinite(cpu) || !Number.isFinite(pids) ||
    !Number.isFinite(Number(read('memory.max'))) || Number(read('memory.max')) > memory || read('memory.swap.max') !== '0' ||
    !Number.isFinite(quota) || quota / period > cpu / 100 || !Number.isFinite(Number(read('pids.max'))) || Number(read('pids.max')) > pids ||
    Object.keys(os.networkInterfaces()).some(name => name !== 'lo') || !root?.[3].split(',').includes('ro') ||
    !['noexec', 'nosuid', 'nodev'].every(option => temporary?.[3].split(',').includes(option))) process.exit(78)
const write = process.stdout.write.bind(process.stdout)
process.connected = true
process.send = (message, callback) => {
  const line = `${JSON.stringify(message)}\n`
  if (Buffer.byteLength(line) > MAX_BYTES + 1) throw new Error('Protocol size exceeded')
  write(line, callback)
}
for (const level of ['log', 'info', 'warn', 'error', 'debug']) console[level] = () => {}
let buffered = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  buffered = Buffer.concat([buffered, chunk])
  let end
  while ((end = buffered.indexOf(10)) >= 0) {
    if (end > MAX_BYTES) process.exit(1)
    const line = buffered.subarray(0, end)
    buffered = buffered.subarray(end + 1)
    try { process.emit('message', JSON.parse(line.toString('utf8'))) } catch (error) { process.exit(1) }
  }
  if (buffered.length > MAX_BYTES) process.exit(1)
})
process.stdin.on('end', () => { process.connected = false; process.emit('disconnect') })
require('./worker')
