/**
 * The sandbox a trial's dsh runs in. A trial runs code the agent wrote, with a model driving it,
 * so it gets no more of the machine than the trial needs:
 *
 *   - environment: a short allowlist (PATH, locale, time zone, terminal, user, certificates), HOME
 *     and TMPDIR in the trial's own folder, and what the trial adds itself (DSH_HOME, the model route's key);
 *   - writes: the trial's folder and /dev;
 *   - reads: the system, dsh, and the folders the trial names (the bundle, the bundles beside
 *     it); nothing else, so nothing of the user's;
 *   - network: through a proxy, the hosts the trial names (its model routes, and either the
 *     package registries or, when the user agreed to a real call, the service's own host); on this
 *     machine, the ports the trial names (a stand-in's address in its settings, a model route
 *     here, a listener it was given) and no other, so not the user's own Harness or another
 *     local service. Every other host is refused, and the refusals are kept for the trial's result.
 *   - other programs: a socket file only in the trial's folder (and the system's name lookup),
 *     and on macOS a short list of system services, which leaves out the keychain.
 *
 * macOS: the rules are a seatbelt profile run by /usr/bin/sandbox-exec, which can allow
 * "localhost" or everything and no named host, hence the proxy, which runs in this process,
 * outside the sandbox. dsh sends `fetch` through HTTPS_PROXY; code that opens its own socket to
 * another machine is refused by the sandbox itself. A rule for every port of this machine wins
 * over a rule for one port, whatever their order, so the ports are a list and there is no rule
 * for all of them: a port the trial's own code opens with no setting naming it is refused to a
 * caller inside the sandbox, and still reached from outside it.
 *
 * Linux: bubblewrap (`bwrap`) starts the command with a file system that holds the same list and
 * nothing else, its own process ids, and a network of its own with no way out. A small bridge
 * (BRIDGE, below) starts first inside it and carries two things over sockets in the trial's
 * folder: calls to the proxy, outward, and calls from this process to a port the trial listens
 * on, inward (`expose`). A call to this machine goes through the proxy too, which looks for the
 * port inside the sandbox first, and on this machine second when the trial names the port.
 *
 * On another system there is no sandbox, and `sandboxProblem` says so: the caller refuses the
 * trial unless the user turned the sandbox off.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { chmod, mkdir, readdir, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { connect, createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'

const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
/** The package registries a trial may reach: an MCP server started with npx is fetched at its first start. */
export const REGISTRY_HOSTS = ['registry.npmjs.org', 'registry.npmmirror.com', 'cdn.npmmirror.com']

/**
 * The hosts a trial may reach through the proxy. A host on the list is not a place a call may go
 * but everything that can be done there: a registry takes an upload as well as a download. So a
 * trial that holds the user's credential (`service`, the hosts of a call the user agreed to) is
 * given no registry, and what its code can reach is the model route and the service alone.
 */
export function trialHosts(routes: readonly string[], service?: readonly string[]): string[] {
  return [...new Set(service ? [...routes, ...service] : [...routes, ...REGISTRY_HOSTS])]
}
/** What a trial's dsh keeps of this process's environment. Everything else is left out: tokens, keys and paths to them. */
const KEEP_ENV = /^(PATH|LANG|LANGUAGE|LC_[A-Z_]+|TZ|TERM|SHELL|USER|LOGNAME|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/

/** SYSTEM_READ on Linux. `/etc` holds the system's settings; what in it is secret is readable by root alone. */
const SYSTEM_READ_LINUX = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/opt']
/**
 * What every program reads to run at all: the system, its libraries and settings, devices, and
 * software installed for every user (a bundle may start python3 or git). Nothing a user keeps.
 */
export const SYSTEM_READ = ['/usr', '/bin', '/sbin', '/System', '/Library', '/private/etc', '/private/var/db', '/private/var/run', '/dev', '/opt', '/Applications']

/**
 * The folder a command is installed in: the app it is inside, else the folder above its `bin`,
 * else its own folder. Never a folder that holds a user's home, or is one.
 */
export function installRoot(command: string, home = homedir()): string {
  const path = real(command)
  const own = dirname(path)
  const root = /^(.*?\.app)\//.exec(path)?.[1] ?? (basename(own) === 'bin' ? dirname(own) : own)
  const h = real(home)
  return root === h || h.startsWith(root.replace(/\/?$/, '/')) || dirname(root) === dirname(h) ? own : root
}

const real = (p: string) => { try { return realpathSync(p) } catch { return p } }
const quote = (p: string) => JSON.stringify(p)
/** A word of a shell command, whatever is in it. */
const word = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`

/** What sandboxes a trial on a system: macOS's sandbox-exec, Linux's bubblewrap, or nothing. */
function sandboxKind(platform: NodeJS.Platform = process.platform): 'seatbelt' | 'bwrap' | undefined {
  return platform === 'darwin' ? 'seatbelt' : platform === 'linux' ? 'bwrap' : undefined
}

/** Where the bwrap command is, looked for on PATH and in the usual folders. */
function findBwrap(path = process.env.PATH ?? ''): string | undefined {
  return [...path.split(delimiter).filter(isAbsolute), '/usr/bin', '/bin', '/usr/local/bin'].map(d => join(d, 'bwrap')).find(f => existsSync(f))
}

/** Why a trial cannot be sandboxed on this machine, or undefined when it can. */
export function sandboxProblem(platform: NodeJS.Platform = process.platform, probe: () => boolean = () => canSandbox(platform), there: () => boolean = () => (platform === 'linux' ? findBwrap() !== undefined : existsSync(SANDBOX_EXEC))): string | undefined {
  const kind = sandboxKind(platform)
  if (!kind) return `trials are sandboxed with macOS's sandbox-exec or Linux's bubblewrap, and this is ${platform}, where Apps Agent has no sandbox`
  if (kind === 'bwrap') {
    if (!there()) return 'bubblewrap (the bwrap command) is not installed; the system\'s package manager has it (for example: sudo apt install bubblewrap)'
    if (!probe()) return 'bwrap could not start a sandbox here (the system may not let a user make namespaces, or this app may itself be running inside a container)'
    return undefined
  }
  if (!there()) return `${SANDBOX_EXEC} is not on this machine`
  if (!probe()) return 'sandbox-exec could not start a sandbox here (this app may itself be running inside one)'
  return undefined
}
function canSandbox(platform: NodeJS.Platform): boolean {
  if (platform === 'linux') {
    const bwrap = findBwrap()
    return Boolean(bwrap) && spawnSync(bwrap!, [...bwrapArgs({ write: [], read: [], closed: [] }), '--', 'true'], { stdio: 'ignore', timeout: 10_000 }).status === 0
  }
  return spawnSync(SANDBOX_EXEC, ['-p', '(version 1)(allow default)', '/usr/bin/true'], { stdio: 'ignore', timeout: 10_000 }).status === 0
}

/**
 * bubblewrap's arguments: a file system made of the list and nothing else (so a path that is not
 * on it does not exist inside), its own process ids (a signal reaches its own processes only),
 * and a network of its own. Later mounts cover earlier ones: reads, then writes, then what is
 * closed again.
 */
export function bwrapArgs(opts: { write: readonly string[]; read: readonly string[]; closed: readonly string[]; system?: readonly string[] }): string[] {
  const binds = (flag: string, dirs: readonly string[]) => {
    const out: string[] = []
    const seen = new Set<string>()
    for (const d of dirs.filter(Boolean).map(d => d.replace(/(?!^)\/+$/, ''))) {
      const from = real(d)
      if (!existsSync(from)) continue
      for (const to of new Set([d, from])) if (!seen.has(to)) { seen.add(to); out.push(flag, from, to) }
    }
    return out
  }
  return [
    '--die-with-parent', '--unshare-net', '--unshare-pid', '--unshare-ipc',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
    ...binds('--ro-bind', [...(opts.system ?? SYSTEM_READ_LINUX), ...opts.read]),
    ...binds('--bind', opts.write),
    ...binds('--ro-bind', opts.closed),
  ]
}

/**
 * What runs first inside a Linux sandbox, then starts the command. The sandbox's network has no
 * way out, so this carries the two kinds of call a trial needs, over sockets in the trial's folder:
 *   - outward: it listens where the trial expects the proxy and passes each call to the proxy;
 *   - inward: it listens on a socket of its own, is told a port, and connects to it inside.
 */
export const BRIDGE = `import { createServer, connect } from 'node:net'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
const [proxyPort, out, inward, command, ...args] = process.argv.slice(2)
const join = (a, b) => { a.on('error', () => b.destroy()); b.on('error', () => a.destroy()); a.on('close', () => b.destroy()); b.on('close', () => a.destroy()); a.pipe(b); b.pipe(a) }
const listen = (server, ...where) => new Promise((ok, no) => { server.once('error', no); server.listen(...where, ok) })
await listen(createServer(c => join(c, connect(out))), Number(proxyPort), '127.0.0.1')
await listen(createServer(c => {
  c.on('error', () => {})
  c.once('data', first => {
    c.pause()
    const end = first.indexOf(10)
    const up = connect(Number(first.subarray(0, end < 0 ? first.length : end).toString()), '127.0.0.1')
    up.once('error', () => c.end('no\\n'))
    up.once('connect', () => { up.removeAllListeners('error'); c.write('ok\\n'); if (end >= 0 && end + 1 < first.length) up.write(first.subarray(end + 1)); join(c, up) })
  })
}), inward)
const env = { ...process.env }
if (env.APPS_SANDBOX_AS_NODE) env.ELECTRON_RUN_AS_NODE = env.APPS_SANDBOX_AS_NODE; else delete env.ELECTRON_RUN_AS_NODE
delete env.APPS_SANDBOX_AS_NODE
const child = spawn(command, args, { stdio: 'inherit', env })
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => child.kill(s))
const done = code => { try { rmSync(inward) } catch {} process.exit(code) }
child.on('error', e => { console.error(String(e)); done(127) })
child.on('exit', (code, signal) => done(code ?? (signal ? 1 : 0)))
`

/** A connection to a port inside one of a sandbox's running commands (each has a bridge socket in `dir`), or undefined. */
async function dialInside(dir: string, port: number): Promise<Socket | undefined> {
  for (const f of await readdir(dir).catch(() => [] as string[])) {
    if (!f.endsWith('.sock')) continue
    const got = await new Promise<Socket | undefined>(resolve => {
      const c = connect(join(dir, f))
      const fail = () => { c.destroy(); resolve(undefined) }
      c.once('error', fail)
      c.setTimeout(3_000, fail)
      c.once('connect', () => c.write(`${port}\n`))
      c.once('data', d => {
        c.pause()
        if (d.subarray(0, 3).toString() !== 'ok\n') { fail(); return }
        c.setTimeout(0); c.removeListener('error', fail)
        if (d.length > 3) c.unshift(d.subarray(3))
        resolve(c)
      })
    })
    if (got) return got
  }
  return undefined
}
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1'])

/** The system services a sandboxed trial may ask for by name (macOS). */
export const MACH_SERVICES = [
  'com.apple.system.opendirectoryd.libinfo', 'com.apple.system.DirectoryService.libinfo_v1', 'com.apple.system.notification_center',
  'com.apple.system.logger', 'com.apple.logd', 'com.apple.dnssd.service', 'com.apple.SystemConfiguration.configd', 'com.apple.SystemConfiguration.DNSConfiguration',
  'com.apple.bsd.dirhelper', 'com.apple.cfprefsd.daemon', 'com.apple.cfprefsd.agent', 'com.apple.trustd.agent', 'com.apple.trustd',
  // dsh's own start: who the user is in which group, the kinds of file, the disks.
  'com.apple.system.opendirectoryd.membership', 'com.apple.CoreServices.coreservicesd', 'com.apple.lsd.mapdb', 'com.apple.DiskArbitration.diskarbitrationd',
]

/**
 * The ports on this machine that some values name: every address of this machine written in them
 * (`http://127.0.0.1:4010/v1`, `localhost:8080`), and with no port, the scheme's own.
 */
export function localPorts(...values: unknown[]): number[] {
  const ports = new Set<number>()
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(/(?<![\w.-])(?:(https?|wss?):\/\/)?(?:[^\s/@]*@)?(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(?![\w.-])/gi)) {
        const port = m[2] ? Number(m[2]) : m[1] ? (/^(https|wss)$/i.test(m[1]) ? 443 : 80) : 0
        if (port > 0 && port < 65536) ports.add(port)
      }
    } else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  values.forEach(walk)
  return [...ports]
}

/** The seatbelt profile. Later rules win, so each allowance follows the denial it opens. */
export function sandboxProfile(opts: { write: readonly string[]; read: readonly string[]; closed: readonly string[]; system?: readonly string[]; /** The ports of this machine the trial may call. */ ports?: readonly number[] }): string {
  const sub = (dirs: readonly string[]) => [...new Set(dirs.filter(Boolean).flatMap(d => [d, real(d)]).map(d => d.replace(/\/+$/, '')))].map(d => `(subpath ${quote(d)})`).join(' ')
  return [
    '(version 1)',
    '(allow default)',
    // Reads are a list: the system and the software installed on it, and the folders the trial names. Not the
    // user's home, another user's, a mounted disk, or another program's temporary files.
    '(deny file-read*)',
    // A folder's own entry may be looked at anywhere, so that a path through it resolves; its contents may not.
    '(allow file-read-metadata)',
    `(allow file-read* (literal "/") ${sub([...(opts.system ?? SYSTEM_READ), ...opts.read])})`,
    '(deny file-write*)',
    `(allow file-write* ${sub(opts.write)} (subpath "/dev"))`,
    // The trial's own rules and wrapper are in its folder: read, never rewritten.
    ...(opts.closed.length ? [`(deny file-write* ${sub(opts.closed)})`] : []),
    // This machine by port, never "localhost:*": beside that rule a single port cannot be refused.
    '(deny network-outbound)',
    ...(opts.ports?.length ? [`(allow network-outbound ${[...new Set(opts.ports)].map(p => `(remote ip "localhost:${p}")`).join(' ')})`] : []),
    // A socket file is another program's door (a container engine's, a key agent's): only the system's name lookup and the trial's own.
    `(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder"))${opts.write.length ? ` (remote unix-socket ${sub(opts.write)})` : ''})`,
    // System services by name: what a program needs to start, look a name up and check a certificate. Not the keychain.
    '(deny mach-lookup)',
    `(allow mach-lookup ${MACH_SERVICES.map(n => `(global-name "${n}")`).join(' ')})`,
    // A broad signal (pkill -f node) must not reach the user's other processes.
    '(deny signal)',
    '(allow signal (target same-sandbox))',
    '',
  ].join('\n')
}

/** The environment a sandboxed trial starts from: the allowlist of `from`, with HOME and the temp folder in the trial's own folder. */
export function sandboxEnv(from: NodeJS.ProcessEnv, opts: { home: string; tmp: string; proxy?: string; /** Calls to this machine go through the proxy too (Linux, where the sandbox has a network of its own). */ localToo?: boolean }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(from)) if (KEEP_ENV.test(k) && v !== undefined) env[k] = v
  env.HOME = opts.home
  env.TMPDIR = opts.tmp
  if (opts.proxy) {
    const local = opts.localToo ? '' : 'localhost,127.0.0.1,::1'
    Object.assign(env, { HTTP_PROXY: opts.proxy, HTTPS_PROXY: opts.proxy, NO_PROXY: local, http_proxy: opts.proxy, https_proxy: opts.proxy, no_proxy: local,
      npm_config_proxy: opts.proxy, npm_config_https_proxy: opts.proxy, npm_config_noproxy: local, pnpm_config_proxy: opts.proxy, pnpm_config_https_proxy: opts.proxy, pnpm_config_noproxy: local })
  }
  return env
}

export interface HostProxy { url: string; refused(): string[]; close(): Promise<void> }

/**
 * A proxy on 127.0.0.1 that tunnels to the listed hosts and no other. An https request asks for a
 * tunnel (CONNECT host:port), so the proxy sees the host and never the request. A plain-http
 * request is forwarded for a listed host. A refusal is kept, by host.
 */
export async function startHostProxy(hosts: readonly string[], opts: { /** A socket file to listen on as well. */ socket?: string; /** Answers a call to this machine from inside a sandbox, when it can; such calls are then let through. */ local?: (port: number) => Promise<Socket | undefined>; /** With `local`: the ports of this machine itself such a call may reach when nothing inside answers. */ hostPorts?: readonly number[] } = {}): Promise<HostProxy> {
  const allowed = new Set(hosts.map(h => h.toLowerCase()))
  const refused = new Set<string>()
  const refuse = (host: string) => { if (refused.size < 50) refused.add(host) }
  const may = (host: string) => allowed.has(host) || (opts.local !== undefined && LOOPBACK.has(host))
  const reach = async (host: string, port: number): Promise<Socket> => {
    const inside = opts.local && LOOPBACK.has(host) ? await opts.local(port) : undefined
    if (inside) return inside
    // Nothing inside the sandbox listens there: this machine's own port only when the trial names it.
    if (opts.local && LOOPBACK.has(host) && !opts.hostPorts?.includes(port)) { refuse(`${host}:${port}`); throw new Error('refused') }
    return new Promise((resolve, reject) => { const up = connect(port, host, () => { up.removeListener('error', reject); resolve(up) }); up.once('error', reject) })
  }
  const request = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
    let to: URL | undefined
    try { to = new URL(req.url ?? '') } catch { /* not a proxy request */ }
    const host = to?.hostname.replace(/^\[|\]$/g, '').toLowerCase() ?? ''
    if (!to || to.protocol !== 'http:' || !may(host)) {
      if (to) refuse(to.hostname)
      res.writeHead(403, { 'content-type': 'text/plain' }); res.end(REFUSED(to?.hostname ?? 'that address')); return
    }
    reach(host, Number(to.port || 80)).then(up => {
      up.on('error', () => res.destroy())
      up.write(`${req.method} ${to!.pathname}${to!.search} HTTP/1.1\r\n${Object.entries({ ...req.headers, host: to!.host, connection: 'close' }).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join('\r\n')}\r\n\r\n`)
      req.pipe(up); up.pipe(res.socket!)
    }, () => { if (!res.headersSent) res.writeHead(502); res.end() })
  }
  const tunnel = (req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex) => {
    const m = String(req.url).match(/^\[?([^\]]+?)\]?(?::(\d+))?$/)
    const host = (m?.[1] ?? '').toLowerCase()
    socket.on('error', () => {})
    if (!may(host)) { refuse(host); socket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${REFUSED(host)}`); return }
    reach(host, Number(m?.[2] ?? 443)).then(up => {
      up.on('error', () => socket.destroy())
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.pipe(socket); socket.pipe(up)
      socket.on('close', () => up.destroy())
      up.on('close', () => socket.destroy())
    }, () => socket.end('HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n'))
  }
  const serve = async (...where: unknown[]): Promise<Server> => {
    const server = createServer(request)
    server.on('connect', tunnel)
    await new Promise<void>((resolve, reject) => { server.once('error', reject); (server.listen as (...a: unknown[]) => unknown)(...where, () => resolve()) })
    server.unref()
    return server
  }
  const servers = [await serve(0, '127.0.0.1')]
  if (opts.socket) servers.push(await serve(opts.socket))
  const port = (servers[0]!.address() as { port: number }).port
  return {
    url: `http://127.0.0.1:${port}`,
    refused: () => [...refused],
    close: async () => { await Promise.all(servers.map(server => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()) }))) },
  }
}
const REFUSED = (host: string) => `Refused by the trial's sandbox: ${host} is not a host this trial may reach.\n`

export interface TrialSandbox {
  /** A command that stands for dsh and runs it inside the sandbox. */
  dsh: string
  /** The environment to start it with. The caller adds what the trial itself needs (DSH_HOME, the model route's key). */
  env: NodeJS.ProcessEnv
  /** The hosts the trial may reach beside this machine. */
  hosts: string[]
  /** Hosts a call was refused to, so far. */
  refused(): string[]
  /**
   * Make a port the sandboxed command listens on reachable from this process, at the same number.
   * macOS shares this machine's ports with the sandbox, so there is nothing to do; on Linux the
   * port is inside the sandbox's own network, and this listens for it here.
   */
  expose(port: number): Promise<void>
  stop(): Promise<void>
}

/**
 * Start a trial's sandbox. `base` is the trial's own folder (its dsh home and work folder are in
 * it); `read` are the folders under the user's home the trial may read; `hosts` the hosts beside
 * this machine it may reach, and `ports` the ports of this machine.
 */
export async function startSandbox(opts: { dsh: string; base: string; read: readonly string[]; hosts: readonly string[]; /** The ports of this machine the trial may call (localPorts). */ ports?: readonly number[]; env?: NodeJS.ProcessEnv }): Promise<TrialSandbox> {
  const dir = join(opts.base, 'sandbox')
  const home = join(opts.base, 'user')
  const tmp = join(opts.base, 'tmp')
  for (const d of [dir, home, tmp]) await mkdir(d, { recursive: true })
  const hosts = [...new Set(opts.hosts.map(h => h.toLowerCase()).filter(Boolean))]
  const installed = [opts.dsh, process.execPath].filter(isAbsolute).map(c => installRoot(c))
  const wrapper = join(dir, 'dsh')
  if (sandboxKind() === 'bwrap') {
    // Each command run through the wrapper is a sandbox of its own, with a bridge socket of its own in `net`.
    const net = join(opts.base, 'net')
    await mkdir(net, { recursive: true })
    const out = join(dir, 'proxy.sock')
    const proxy = await startHostProxy(hosts, { socket: out, local: port => dialInside(net, port), hostPorts: opts.ports ?? [] })
    const port = new URL(proxy.url).port
    const bridge = join(dir, 'bridge.mjs')
    await writeFile(bridge, BRIDGE)
    const args = bwrapArgs({ write: [opts.base], read: [...opts.read, ...installed], closed: [dir] })
    await writeFile(wrapper, `#!/bin/sh\nAPPS_SANDBOX_AS_NODE="\${ELECTRON_RUN_AS_NODE-}" ELECTRON_RUN_AS_NODE=1 exec ${[findBwrap() ?? 'bwrap', ...args, '--', process.execPath, bridge, port, out].map(word).join(' ')} ${word(net)}/$$.sock ${word(opts.dsh)} "$@"\n`)
    await chmod(wrapper, 0o755)
    const exposed: NetServer[] = []
    return {
      dsh: wrapper, env: sandboxEnv(opts.env ?? process.env, { home, tmp, proxy: proxy.url, localToo: true }), hosts, refused: proxy.refused,
      expose: async port => {
        const server = createNetServer(c => { c.on('error', () => {}); void dialInside(net, port).then(up => { if (!up) { c.destroy(); return } up.on('error', () => c.destroy()); c.on('close', () => up.destroy()); up.on('close', () => c.destroy()); c.pipe(up); up.pipe(c) }) })
        await new Promise<void>((resolve, reject) => { server.once('error', e => reject(new Error(`port ${port}, which the trial listens on inside its sandbox, could not be opened on this machine (${(e as NodeJS.ErrnoException).code ?? String(e)}); run the trial again`))); server.listen(port, '127.0.0.1', () => resolve()) })
        server.unref()
        exposed.push(server)
      },
      stop: async () => { for (const server of exposed) { server.close() } await proxy.close() },
    }
  }
  const proxy = await startHostProxy(hosts)
  const profile = join(dir, 'trial.sb')
  await writeFile(profile, sandboxProfile({ write: [opts.base], read: [opts.base, ...opts.read, ...installed], closed: [dir], ports: [Number(new URL(proxy.url).port), ...(opts.ports ?? [])] }))
  await writeFile(wrapper, `#!/bin/sh\nexec ${SANDBOX_EXEC} -f ${quote(profile)} ${quote(opts.dsh)} "$@"\n`)
  await chmod(wrapper, 0o755)
  return { dsh: wrapper, env: sandboxEnv(opts.env ?? process.env, { home, tmp, proxy: proxy.url }), hosts, refused: proxy.refused, expose: async () => {}, stop: proxy.close }
}

/** The hosts of the base addresses named anywhere in some profile rows (the model routes), this machine aside. */
export function routeHosts(rows: unknown): string[] {
  const hosts = new Set<string>()
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return }
    if (!v || typeof v !== 'object') return
    for (const [k, x] of Object.entries(v)) {
      if (/^base_?url$/i.test(k) && typeof x === 'string') { try { hosts.add(new URL(x).hostname.toLowerCase()) } catch { /* not an address */ } } else walk(x)
    }
  }
  walk(rows)
  // dsh's own DeepSeek rows name no address: it is dsh's default.
  if (Array.isArray(rows) && rows.some(r => /^llm-deepseek/.test(String((r as { id?: unknown })?.id ?? '')))) hosts.add('api.deepseek.com')
  for (const local of ['localhost', '127.0.0.1', '::1', '[::1]']) hosts.delete(local)
  return [...hosts]
}
