/**
 * The trial sandbox (src/sandbox.ts): its rules, its environment, its proxy, and, on macOS, a
 * process run inside it. No model is called: what stands for dsh here is a node script.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { request } from 'node:http'
import { connect, createServer as createNetServer } from 'node:net'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { bwrapArgs, installRoot, localPorts, REGISTRY_HOSTS, routeHosts, trialHosts, sandboxEnv, sandboxProblem, sandboxProfile, startHostProxy, startSandbox } from '../lib/sandbox.js'
import { runTrial } from '../lib/trial.js'

const exec = promisify(execFile)

test('the environment is an allowlist: keys and tokens are left out, HOME and the temp folder are the trial\'s', () => {
  const env = sandboxEnv({ PATH: '/usr/bin', LANG: 'en_US.UTF-8', LC_ALL: 'C', HOME: '/home/user', GITHUB_TOKEN: 'ghp_x', AWS_SECRET_ACCESS_KEY: 'k', SSH_AUTH_SOCK: '/tmp/agent', DSH_HOME: '/home/user/.dsh', npm_config_userconfig: '/home/user/.npmrc' }, { home: '/t/user', tmp: '/t/tmp', proxy: 'http://127.0.0.1:9' })
  assert.deepEqual(Object.keys(env).filter(k => !/proxy/i.test(k)).sort(), ['HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR'])
  assert.equal(env.HOME, '/t/user')
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:9')
  assert.match(env.NO_PROXY, /127\.0\.0\.1/)
})

test('the rules: reads from a list, writes in the trial\'s folder, this machine by port, sockets and system services by name', () => {
  const p = sandboxProfile({ write: ['/t/base'], read: ['/home/user/ws/word-count'], closed: ['/t/base/sandbox'], system: ['/usr', '/System'], ports: [4010, 5000, 4010] })
  const at = text => { const i = p.indexOf(text); assert.ok(i >= 0, text); return i }
  assert.ok(at('(deny file-read*)') < at('(allow file-read* (literal "/") (subpath "/usr") (subpath "/System") (subpath "/home/user/ws/word-count"))'), 'the allowance follows the denial: the last rule wins')
  assert.equal(/allow file-read\* [^\n]*\(subpath "\/(home|Users|Volumes|private\/tmp|tmp)"\)/.test(sandboxProfile({ write: [], read: [], closed: [] })), false, 'nothing a user keeps is on the standing list')
  assert.ok(at('(deny file-write*)') < at('(allow file-write* (subpath "/t/base") (subpath "/dev"))'))
  assert.ok(at('(allow file-write* (subpath "/t/base")') < at('(deny file-write* (subpath "/t/base/sandbox"))'), 'its own rules cannot be rewritten from inside')
  assert.ok(at('(deny network-outbound)') < at('(allow network-outbound (remote ip "localhost:4010") (remote ip "localhost:5000"))'))
  assert.equal(p.includes('localhost:*'), false, 'beside a rule for every port, one port cannot be refused')
  assert.equal(sandboxProfile({ write: [], read: [], closed: [] }).includes('remote ip'), false, 'no port named, no port reached')
  at('(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")) (remote unix-socket (subpath "/t/base")))')
  assert.equal(/\(allow network-outbound \(remote unix-socket\)\)/.test(p), false, 'not every socket file')
  assert.ok(at('(deny mach-lookup)') < at('(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo")'))
  assert.equal(/securityd|SecurityServer|keychain/i.test(p), false, 'the keychain is not on the list')
  at('(deny signal)')
})

test('the ports a trial may call on this machine are the ones its rows name', () => {
  const rows = [{ id: 'a', config: { baseUrl: 'http://127.0.0.1:4010/v1', other: 'localhost:8080', plain: 'http://localhost/x', socket: 'ws://[::1]:7001', key: 'http://u:p@localhost:9/' } }, { config: { far: 'https://example.com:99', near: 'notlocalhost:55', port: 6000 } }]
  assert.deepEqual(localPorts(rows).sort((a, b) => a - b), [9, 80, 4010, 7001, 8080])
  assert.deepEqual(localPorts([], undefined, 'no address here'), [])
})

test('the folder a command is installed in is its app or the folder above bin, never one that holds a home', () => {
  const home = '/home/user'
  assert.equal(installRoot('/Applications/Some Harness.app/Contents/Resources/runtime/cli/bin/dsh', home), '/Applications/Some Harness.app')
  assert.equal(installRoot('/opt/tools/node/bin/node', home), '/opt/tools/node')
  assert.equal(installRoot('/home/user/.nvm/versions/node/v24/bin/node', home), '/home/user/.nvm/versions/node/v24')
  assert.equal(installRoot('/home/user/bin/dsh', home), '/home/user/bin', 'the folder above is the home')
  const beside = name => join(home, '..', name)
  assert.equal(installRoot(join(beside('bin'), 'dsh'), home), beside('bin'), 'the folder above holds the home')
  assert.equal(installRoot(join(beside('other'), 'dsh'), home), beside('other'), 'no bin: its own folder')
  assert.equal(installRoot('/bin/no-such-command', home), '/bin', 'the folder above is the root, which holds every home')
})

test('bubblewrap is given the list and nothing else, a network and process ids of its own', async () => {
  const base = realpathSync(await mkdtemp(join(tmpdir(), 'apps-bwrap-')))
  try {
    for (const d of ['sys', 'bundle', 'trial/sandbox']) await mkdir(join(base, d), { recursive: true })
    const at = d => join(base, d)
    const args = bwrapArgs({ system: [at('sys'), at('not-there')], read: [at('bundle')], write: [at('trial')], closed: [at('trial/sandbox')] })
    for (const flag of ['--unshare-net', '--unshare-pid', '--die-with-parent']) assert.ok(args.includes(flag), flag)
    assert.equal(args.includes('/'), false, 'the whole disk is never mounted')
    assert.equal(args.join(' ').includes('not-there'), false, 'a folder that is not there is left out')
    const mounts = []
    for (let i = 0; i < args.length; i++) if (args[i] === '--ro-bind' || args[i] === '--bind') mounts.push([args[i], args[i + 1], args[i + 2]])
    // later mounts cover earlier ones: read, then write, then closed again inside what is written
    assert.deepEqual(mounts, [['--ro-bind', at('sys'), at('sys')], ['--ro-bind', at('bundle'), at('bundle')], ['--bind', at('trial'), at('trial')], ['--ro-bind', at('trial/sandbox'), at('trial/sandbox')]])
  } finally { await rm(base, { recursive: true, force: true }) }
})

test('the model routes\' hosts are read from the profile rows', () => {
  assert.deepEqual(routeHosts([{ id: 'llm-pi-ai', config: { providers: { a: { baseURL: 'https://ark.example.com/api/v3' }, b: { base_url: 'http://127.0.0.1:4010/v1' }, c: { baseUrl: 'https://API.Example.org' } } } }]), ['ark.example.com', 'api.example.org'])
  assert.deepEqual(routeHosts([{ id: 'llm-deepseek-api-key', config: {} }]), ['api.deepseek.com'])
  assert.deepEqual(routeHosts([]), [])
})

test('where there is no sandbox, the reason says so', () => {
  assert.match(sandboxProblem('win32'), /this is win32, where Apps Agent has no sandbox/)
  assert.match(sandboxProblem('linux', () => true, () => false), /bubblewrap \(the bwrap command\) is not installed[\s\S]*apt install bubblewrap/)
  assert.match(sandboxProblem('linux', () => false, () => true), /bwrap could not start a sandbox here/)
  assert.equal(sandboxProblem('linux', () => true, () => true), undefined)
  // told apart whatever machine the test runs on: the command is there or not, and starts a sandbox or not
  assert.match(sandboxProblem('darwin', () => true, () => false), /sandbox-exec is not on this machine/)
  assert.match(sandboxProblem('darwin', () => false, () => true), /could not start a sandbox/)
  assert.equal(sandboxProblem('darwin', () => true, () => true), undefined)
})

test('the proxy tunnels to a listed host and refuses every other, and keeps the refusals', async () => {
  const upstream = createServer((_req, res) => res.end('hello'))
  await new Promise(r => upstream.listen(0, '127.0.0.1', r))
  const port = upstream.address().port
  const proxy = await startHostProxy(['localhost'])
  const tunnel = target => new Promise(resolve => {
    const s = connect(Number(new URL(proxy.url).port), '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\n\r\n`))
    let got = ''
    s.on('data', d => { got += d; if (got.includes('200 Connection Established') && !got.includes('GET-SENT')) { got += 'GET-SENT'; s.write(`GET / HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`) } })
    s.on('close', () => resolve(got)); s.on('error', () => resolve(got))
  })
  try {
    assert.match(await tunnel(`localhost:${port}`), /200 Connection Established[\s\S]*hello/)
    const no = await tunnel('example.com:443')
    assert.match(no, /^HTTP\/1\.1 403/)
    assert.match(no, /example\.com is not a host this trial may reach/)
    // plain http through the proxy: the same rule
    const plain = await new Promise(resolve => request({ host: '127.0.0.1', port: Number(new URL(proxy.url).port), path: 'http://other.example/x', headers: { host: 'other.example' } }, r => resolve(r.statusCode)).end())
    assert.equal(plain, 403)
    assert.deepEqual(proxy.refused().sort(), ['example.com', 'other.example'])
    // this machine is not a listed host unless the proxy is told to answer for it
    assert.match(await tunnel(`127.0.0.1:${port}`), /^HTTP\/1\.1 403/)
  } finally { await proxy.close() }
  const asked = []
  const local = await startHostProxy([], { local: async p => { asked.push(p); return undefined } })
  try {
    const got = await new Promise(resolve => request({ host: '127.0.0.1', port: Number(new URL(local.url).port), path: `http://127.0.0.1:${port}/x`, headers: { host: `127.0.0.1:${port}` } }, r => { let b = ''; r.on('data', d => { b += d }); r.on('end', () => resolve(`${r.statusCode} ${b}`)) }).end())
    assert.match(got, /^502/, 'nothing inside a sandbox has the port, and the trial did not name it')
    assert.deepEqual(asked, [port])
    assert.deepEqual(local.refused(), [`127.0.0.1:${port}`])
  } finally { await local.close() }
  const named = await startHostProxy([], { local: async () => undefined, hostPorts: [port] })
  try {
    const got = await new Promise(resolve => request({ host: '127.0.0.1', port: Number(new URL(named.url).port), path: `http://127.0.0.1:${port}/x`, headers: { host: `127.0.0.1:${port}` } }, r => { let b = ''; r.on('data', d => { b += d }); r.on('end', () => resolve(`${r.statusCode} ${b}`)) }).end())
    assert.equal(got, '200 hello', 'a port the trial names is answered by this machine')
    assert.deepEqual(named.refused(), [])
  } finally { await named.close(); upstream.close() }
})

test('a trial that cannot be sandboxed is not run, and says how the user can turn the sandbox off', { skip: !sandboxProblem() && 'this machine has the sandbox' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-nosb-'))
  try {
    await writeFile(join(dir, 'package.json'), '{"name":"x"}')
    const r = await runTrial({ dir, dsh: '/nonexistent/dsh', resolveKey: async () => undefined, task: 'x', sandbox: true })
    assert.equal(r.ok, false)
    assert.match(r.setupError, /cannot be sandboxed[\s\S]*unsandboxedTrials: true/)
    assert.deepEqual(r.sandbox, { on: false })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('inside the sandbox: the user\'s files, the environment and other hosts are out of reach; the bundle, the trial\'s folder and a port it names are not', { skip: sandboxProblem() }, async () => {
  // The bundle folder is under the home folder, as a workspace is.
  const ws = await mkdtemp(join(homedir(), '.apps-sandbox-test-'))
  const base = realpathSync(await mkdtemp(join(tmpdir(), 'apps-trial-')))
  const local = createServer((_req, res) => res.end('stand-in'))
  await new Promise(r => local.listen(0, '127.0.0.1', r))
  // What the user runs on this machine: a service on a port the trial does not name, and another program's socket file.
  const theirs = createServer((_req, res) => res.end('the user\'s service'))
  await new Promise(r => theirs.listen(0, '127.0.0.1', r))
  const socketDir = await mkdtemp(join(tmpdir(), 'apps-sandbox-socket-'))
  const theirSocket = createNetServer(c => { c.on('error', () => {}); c.end('x') })
  await new Promise(r => theirSocket.listen(join(socketDir, 's.sock'), r))
  let box, serving, elsewhere
  try {
    await writeFile(join(ws, 'secret.txt'), 'the bundle\'s own file')
    await mkdir(join(ws, '..', '.apps-sandbox-test-other'), { recursive: true })
    await writeFile(join(ws, '..', '.apps-sandbox-test-other', 'private.txt'), 'the user\'s file')
    // What stands for dsh: a script that tries each thing and prints what happened.
    const fake = join(base, 'fake-dsh.mjs')
    await writeFile(fake, `#!${process.execPath}
import { readFile, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { request } from 'node:http'
if (process.argv[2] === 'serve') { createServer(c => c.end('HTTP/1.1 200 OK\\r\\ncontent-length: 6\\r\\nconnection: close\\r\\n\\r\\ninside')).listen(Number(process.argv[3]), '127.0.0.1', () => console.log('listening')); await new Promise(() => {}) }
// A call to this machine: straight on macOS, through the proxy on Linux, as dsh's fetch makes it.
const here = url => process.env.NO_PROXY ? fetch(url).then(r => r.text()) : new Promise((ok, no) => { const p = new URL(process.env.HTTP_PROXY); request({ host: p.hostname, port: p.port, path: url, headers: { host: new URL(url).host } }, r => { let b = ''; r.on('data', d => { b += d }); r.on('end', () => r.statusCode === 200 ? ok(b) : no(new Error('HTTP ' + r.statusCode))) }).on('error', no).end() })
const t = async f => { try { return 'GOT ' + String(await f()).slice(0, 30) } catch (e) { return 'NO ' + (e.cause?.code ?? e.code ?? e.message) } }
const dial = (host, port) => new Promise((ok, no) => { const s = connect(port, host, () => { s.destroy(); ok('connected') }); s.on('error', no); s.setTimeout(5000, () => { s.destroy(); no(new Error('timeout')) }) })
console.log(JSON.stringify({
  own: await t(() => readFile(process.argv[2] + '/secret.txt', 'utf8')),
  other: await t(() => readFile(process.argv[3] + '/private.txt', 'utf8')),
  temp: await t(() => readFile(process.argv[6] + '/theirs.txt', 'utf8')),
  system: await t(() => readFile('/usr/share/dict/words', 'utf8').catch(() => readFile('/etc/hosts', 'utf8')).then(() => 'ok')),
  env: String(process.env.APPS_TEST_CANARY),
  home: process.env.HOME,
  writeBase: await t(() => writeFile(process.argv[4] + '/work.txt', 'x').then(() => 'ok')),
  writeBundle: await t(() => writeFile(process.argv[2] + '/new.txt', 'x').then(() => 'ok')),
  writeRules: await t(() => writeFile(process.argv[4] + '/sandbox/trial.sb', '(version 1)(allow default)').then(() => 'ok')),
  local: await t(() => here('http://127.0.0.1:' + process.argv[5])),
  theirs: await t(() => here('http://127.0.0.1:' + process.argv[7])),
  theirsDirect: await t(() => dial('127.0.0.1', Number(process.argv[7]))),
  socket: await t(() => new Promise((ok, no) => { const s = connect(process.argv[8], () => { s.destroy(); ok('connected') }); s.on('error', no) })),
  keychain: await t(async () => { const { execFileSync } = await import('node:child_process'); return execFileSync('/usr/bin/security', ['list-keychains'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString() || 'empty' }),
  closedPort: await t(() => here('http://127.0.0.1:1')),
  outside: await t(() => dial('1.1.1.1', 443)),
  proxied: await t(() => fetch(process.env.HTTPS_PROXY + '/', { headers: { host: 'example.com' } }).then(r => r.status)),
}))
`, { mode: 0o755 })
    // Outside the home too: what another program left in the temporary folder.
    elsewhere = await mkdtemp(join(tmpdir(), 'apps-sandbox-elsewhere-'))
    await writeFile(join(elsewhere, 'theirs.txt'), 'another program\'s file')
    box = await startSandbox({ dsh: fake, base, read: [base, ws], hosts: [], ports: [local.address().port], env: { ...process.env, APPS_TEST_CANARY: 'canary' } })
    const { stdout } = await exec(box.dsh, [ws, join(ws, '..', '.apps-sandbox-test-other'), base, String(local.address().port), elsewhere, String(theirs.address().port), join(socketDir, 's.sock')], { env: box.env, cwd: base })
    const got = JSON.parse(stdout)
    assert.match(got.own, /^GOT the bundle's own file/)
    // refused on macOS; on Linux the file is not there at all
    assert.match(got.other, /^NO (EPERM|ENOENT)/)
    assert.match(got.temp, /^NO (EPERM|ENOENT)/)
    assert.equal(got.system, 'GOT ok')
    assert.equal(got.env, 'undefined')
    assert.equal(got.home, join(base, 'user'))
    assert.equal(got.writeBase, 'GOT ok')
    assert.match(got.writeBundle, /^NO (EPERM|EROFS)/)
    assert.match(got.writeRules, /^NO (EPERM|EROFS)/)
    assert.match(got.closedPort, /^NO /)
    assert.equal(got.local, 'GOT stand-in')
    // a service of the user's on a port the trial does not name, another program's socket file, the keychain
    assert.match(got.theirs, /^NO /)
    assert.match(got.theirsDirect, /^NO /)
    assert.match(got.socket, /^NO (EPERM|ENOENT)/)
    assert.match(got.keychain, /^NO /)
    if (process.platform === 'linux') assert.ok(box.refused().includes(`127.0.0.1:${theirs.address().port}`), 'on Linux a refused port of this machine is listed')
    assert.match(got.outside, /^NO /)
    assert.equal(got.proxied, 'GOT 403')
    if (process.platform === 'darwin') assert.equal((await readFile(join(base, 'sandbox', 'trial.sb'), 'utf8')).startsWith('(version 1)\n(allow default)\n(deny file-read*'), true)
    // A port the command listens on inside is reached from here once it is exposed.
    const port = await new Promise(r => { const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
    serving = spawn(box.dsh, ['serve', String(port)], { env: box.env, cwd: base, stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise((ok, no) => { serving.stdout.once('data', ok); serving.once('exit', c => no(new Error(`exited ${c}`))) })
    await box.expose(port)
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'inside')
  } finally {
    serving?.kill(); await box?.stop(); local.close(); theirs.close(); theirSocket.close()
    for (const d of [ws, join(ws, '..', '.apps-sandbox-test-other'), base, elsewhere, socketDir].filter(Boolean)) await rm(d, { recursive: true, force: true })
  }
})

test('a trial that holds the user\'s credential is given the service\'s hosts in place of the registries', () => {
  // a host on the list is everything that can be done there, and a registry takes uploads
  assert.deepEqual(trialHosts(['model.example']), ['model.example', ...REGISTRY_HOSTS])
  assert.deepEqual(trialHosts(['model.example'], ['api.service.example']), ['model.example', 'api.service.example'])
  // a real trial whose brief names no base address still gets no registry
  assert.deepEqual(trialHosts(['model.example'], []), ['model.example'])
  assert.deepEqual(trialHosts(['a.example', 'a.example'], ['a.example']), ['a.example'])
})
