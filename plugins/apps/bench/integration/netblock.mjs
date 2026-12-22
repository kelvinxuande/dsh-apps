// The integration suite's network rule: a run reaches localhost and its model routes, and
// nothing else. Reason: an agent left free calls the real service (api.github.com, say), whose
// anonymous quota is per address and shared by every run on the machine, so one run's result
// would depend on the others.
//
// macOS's sandbox can allow "localhost" or everything, not a named host. So:
//   - the sandbox denies every outbound connection except to localhost (LOCAL_ONLY_RULES);
//   - each model route of the run's profile is rewritten to a reverse proxy on localhost,
//     run by the benchmark process outside the sandbox, that forwards to that route's real
//     endpoint only (startModelProxy, routeThroughProxy). It is no general proxy: a request
//     can name a route, never a host;
//   - package installs keep working: the same proxy tunnels to the package registries
//     (REGISTRY_HOSTS) and to no other host, and npm and pnpm are told to use it (proxyEnv).
//     A build installs its dsh packages with npm; without this the rule would fail every
//     build in every mode and measure itself.
//
// The mocks listen on 127.0.0.1, so the check and an agent's own mock keep working.
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect } from 'node:net'
import { writeFile, chmod, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir, homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

/** Sandbox rules, added after the profile's other rules (the last matching rule wins). */
export const LOCAL_ONLY_RULES = [
  '(deny network-outbound)',
  '(allow network-outbound (remote ip "localhost:*"))',
  // Unix sockets carry local services such as name lookup; a name may resolve, connecting fails.
  '(allow network-outbound (remote unix-socket))',
]

/**
 * A run may signal only processes of its own sandbox. Runs share a machine, so a broad signal
 * from one (a `pkill -f node` to stop a stand-in server it started) would stop the dsh servers
 * of the runs beside it and end them in driver errors. Each run's dsh is started under its own
 * sandbox-exec, so "same-sandbox" is that run and its children.
 */
export const OWN_SIGNALS_RULES = ['(deny signal)', '(allow signal (target same-sandbox))']

/** The package registries a run may reach: npm's own, and the mirror dsh's package manager falls back to. */
export const REGISTRY_HOSTS = ['registry.npmjs.org', 'registry.npmmirror.com', 'cdn.npmmirror.com']

/** Environment that points npm and pnpm (and nothing else) at the proxy's tunnel. */
// pnpm 11 (dsh's own package manager) ignores npm's variables and reads its own; checked on
// both: with only npm's set, pnpm goes direct, is refused by the sandbox and retries for a minute.
export const proxyEnv = port => { const url = `http://127.0.0.1:${port}`; return { npm_config_proxy: url, npm_config_https_proxy: url, npm_config_noproxy: 'localhost,127.0.0.1', pnpm_config_proxy: url, pnpm_config_https_proxy: url, pnpm_config_noproxy: 'localhost,127.0.0.1' } }

/**
 * File writes only where a run's own files live:
 * the user's temporary folder, which holds every run's folder (its work folder, fake HOME, TMPDIR,
 * dsh homes, trial homes) and the shared npm cache; the user's cache folder, which macOS
 * frameworks write to; and /dev. Allowing writes anywhere but the real home
 * folder and the checkout is not enough: a trial can then overwrite Homebrew's python3 or
 * install a global npm package.
 */
export function writeRules() {
  const real = p => { try { return realpathSync(p) } catch { return p } }
  const conf = name => { try { return execFileSync('/usr/bin/getconf', [name], { encoding: 'utf8' }).trim() } catch { return '' } }
  const dirs = [...new Set([tmpdir(), conf('DARWIN_USER_TEMP_DIR'), conf('DARWIN_USER_CACHE_DIR')].filter(Boolean).map(d => real(d).replace(/\/$/, '')))]
  return ['(deny file-write*)', `(allow file-write* ${dirs.map(d => `(subpath ${JSON.stringify(d)})`).join(' ')} (subpath "/dev"))`]
}

/**
 * The temporary folders, by prefix, that belong to one run or one check: a run's folder
 * (driver.mjs), a check's dsh home (units.ts), the check's sandbox wrapper (check.mjs), a trial
 * started outside a run (trial.ts), the check model's profile, the no-op baseline and a chain's
 * library (bench.mjs).
 */
export const RUN_FOLDERS = ['apps-bench-', 'apps-units-', 'apps-integ-net-', 'apps-trial-', 'apps-check-profile-', 'apps-noop-', 'apps-library-']

/** The shared npm cache every run uses (driver.mjs isolatedEnv); a run may read and write it. */
export const npmCacheDir = () => join(tmpdir(), 'apps-bench-npm-cache')

const realOr = p => { try { return realpathSync(p) } catch { return p } }

/**
 * No run or check may read or write another's folder. Every run's folder, every check's dsh
 * home and the check model's profile sit side by side in the user's temporary folder, which
 * writeRules lets every run write. A run could list
 * it and copy or delete the other mode's run of the same task, which runs beside it, or read a
 * running check's calls.json, which names hidden test tools. `own` are the folders that stay
 * open: the run's (or check's) own, and the npm cache. `ownParam` names a sandbox-exec -D
 * parameter that holds one more own folder, for one known only when the sandbox starts.
 */
export function othersRules({ own = [], ownParam } = {}) {
  const conf = name => { try { return execFileSync('/usr/bin/getconf', [name], { encoding: 'utf8' }).trim() } catch { return '' } }
  const roots = [...new Set([tmpdir(), conf('DARWIN_USER_TEMP_DIR')].filter(Boolean).map(d => realOr(d).replace(/\/$/, '')))]
  const esc = t => t.replace(/[.*+?^${}()|[\]\\"]/g, '\\$&')
  const names = RUN_FOLDERS.map(p => esc(p)).join('|')
  const open = [...new Set([...own, npmCacheDir()].map(d => realOr(d).replace(/\/$/, '')))]
  // Every folder above an open one, by name and not as a subpath: resolving a path walks it link by
  // link, so an open folder under a denied one (a library the user keeps, under their home) cannot be
  // reached without lstat on each folder above it. Metadata alone is no way in: listing a folder and
  // reading a file both need more than this, so a denied folder stays unreadable and unlistable.
  const above = [...new Set(open.flatMap(d => d.split('/').slice(1, -1).map((_, i, parts) => `/${parts.slice(0, i + 1).join('/')}`)))]
  return [
    ...roots.map(t => `(deny file-read* file-write* (regex #"^${esc(t)}/(${names})"))`),
    ...(above.length ? [`(allow file-read-metadata ${above.map(d => `(literal ${JSON.stringify(d)})`).join(' ')})`] : []),
    `(allow file-read* file-write* ${open.map(d => `(subpath ${JSON.stringify(d)})`).join(' ')}${ownParam ? ` (subpath (param ${JSON.stringify(ownParam)}))` : ''})`,
  ]
}

/** No reads or writes under the real home folder or this checkout (the run sandbox's first rule). */
export function privateRules() {
  const repo = fileURLToPath(new URL('../../../../', import.meta.url)).replace(/\/$/, '')
  return [`(deny file-read* file-write* (subpath ${JSON.stringify(homedir())}))`, `(deny file-read* file-write* (subpath ${JSON.stringify(repo)}))`]
}

/**
 * A sandbox profile for the check's own dsh, which runs the plugin's code. It has the run
 * sandbox's rules too: with only the write and network rules, a plugin under check could read
 * the checkout and the real home folder, signal any process of the user (the broad signal above,
 * through the check), and rewrite this profile before the serving dsh started. `own` are the
 * run's folder (opened even where the private rule would close it, as for a re-check of an
 * archived plugin); the check's own dsh home comes in as the UNITS parameter; `wrapDir` (this
 * profile and its wrapper) can be read but not written.
 */
export const localOnlyProfile = ({ own = [], wrapDir } = {}) => ['(version 1)', '(allow default)', ...writeRules(), ...privateRules(), ...othersRules({ own: [...own, ...(wrapDir ? [wrapDir] : [])], ownParam: 'UNITS' }), ...(wrapDir ? [`(deny file-write* (subpath ${JSON.stringify(realOr(wrapDir))}))`] : []), '(deny process-info* (target others))', ...OWN_SIGNALS_RULES, ...LOCAL_ONLY_RULES, ''].join('\n')

/**
 * A stand-in for the dsh command that runs it under the localhost-only sandbox. `runUnits`
 * takes a dsh path and nothing more, so the rule goes in through that path. The check's dsh
 * home (runUnits makes it in a new temporary folder, and passes it as DSH_HOME) is opened at
 * start: its folder is the UNITS parameter.
 */
export async function localOnlyDsh(dir, dsh, { own = [] } = {}) {
  const profile = join(dir, 'local-only.sb')
  const wrapper = join(dir, 'dsh-local-only')
  await writeFile(profile, localOnlyProfile({ own, wrapDir: dir }))
  await writeFile(wrapper, `#!/bin/sh\nU=/nonexistent\nif [ -n "$DSH_HOME" ]; then U=$(cd "$(dirname "$DSH_HOME")" 2>/dev/null && pwd -P) || U=/nonexistent; fi\nexec /usr/bin/sandbox-exec -D UNITS="$U" -f ${JSON.stringify(profile)} ${JSON.stringify(dsh)} "$@"\n`)
  await chmod(wrapper, 0o755)
  return wrapper
}

/**
 * A reverse proxy on 127.0.0.1 for a fixed list of upstream base URLs. `add(baseUrl)` returns
 * the local URL that stands for it; a request below that URL is forwarded to the same path
 * below the upstream, with its body and headers, and the answer is streamed back.
 */
export async function startModelProxy({ tunnelHosts = REGISTRY_HOSTS } = {}) {
  const routes = []
  const tunnels = new Set(tunnelHosts)
  const refused = []
  const tunnelled = new Map() // host -> { connections, bytesIn }: the registries a run used
  const server = createServer((req, res) => {
    const m = req.url.match(/^\/r(\d+)(\/.*|\?.*|)$/)
    const up = m && routes[Number(m[1])]
    if (!up) { res.writeHead(403, { 'content-type': 'text/plain' }); res.end('this proxy forwards to the run\'s model routes only\n'); return }
    const rest = m[2] || ''
    const target = new URL(up.origin + up.pathname.replace(/\/$/, '') + rest)
    const headers = { ...req.headers, host: target.host }
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest
    const out = send(target, { method: req.method, headers }, back => { res.writeHead(back.statusCode ?? 502, back.headers); back.pipe(res) })
    out.on('error', e => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); res.end(`model proxy: ${e.message}\n`) })
    res.on('close', () => out.destroy())
    req.pipe(out)
  })
  // CONNECT, as a package manager sends for an https registry: tunnelled for the listed
  // hosts on port 443, refused at once for every other.
  server.on('connect', (req, socket) => {
    const [host, port = '443'] = String(req.url).split(':')
    socket.on('error', () => {})
    if (!tunnels.has(host) || port !== '443') { if (refused.length < 200) refused.push(req.url); socket.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n'); return }
    const use = tunnelled.get(host) ?? { connections: 0, bytesIn: 0 }
    tunnelled.set(host, use); use.connections++
    const up = connect(443, host, () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.on('data', d => { use.bytesIn += d.length }); up.pipe(socket); socket.pipe(up) })
    up.on('error', () => socket.end('HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n'))
    socket.on('close', () => up.destroy())
    up.on('close', () => socket.destroy())
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  server.unref() // a forgotten proxy never keeps the benchmark process alive
  const port = server.address().port
  return {
    port,
    routes,
    /** Hosts a tunnel was asked for and refused (kept for the run's record). */
    refused,
    /** What went through the registry tunnel: [{ host, connections, bytesIn }]. The traffic is encrypted, so package names come from installedPackages. */
    tunnels: () => [...tunnelled].map(([host, u]) => ({ host, ...u })),
    env: () => proxyEnv(port),
    add(baseUrl) {
      const up = new URL(baseUrl)
      let i = routes.findIndex(r => r.href === up.href)
      if (i < 0) i = routes.push(up) - 1
      return `http://127.0.0.1:${port}/r${i}`
    },
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()) }),
  }
}

/**
 * Model rows with every provider's base URL replaced by its proxy URL. Returns the rows and
 * the hosts now reachable. A provider with no base URL in the profile (one dsh fills in
 * itself) cannot be routed and is listed in `unrouted`: it is unreachable in the run.
 */
export function routeThroughProxy(rows, proxy) {
  const hosts = new Set()
  const unrouted = []
  const walk = value => {
    if (Array.isArray(value)) return value.map(v => walk(v))
    if (!value || typeof value !== 'object') return value
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (/^base_?url$/i.test(k) && typeof v === 'string' && /^https?:\/\//.test(v) && !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(v)) { hosts.add(new URL(v).host); out[k] = proxy.add(v) } else out[k] = walk(v)
    }
    return out
  }
  const routed = rows.map(row => {
    const providers = row?.config?.providers
    if (providers && typeof providers === 'object') for (const [id, p] of Object.entries(providers)) if (p && typeof p === 'object' && !Object.keys(p).some(k => /^base_?url$/i.test(k))) unrouted.push(id)
    return walk(row)
  })
  return { rows: routed, hosts: [...hosts], unrouted }
}

/**
 * Every package under the node_modules folders below `roots`, as "name@version" -> where it
 * was first seen. The registry tunnel carries TLS, so the proxy sees hosts and sizes, not
 * package names; what a run fetched is read from what it left installed. Taken once before
 * the agent starts and once at the end, the difference is what the run added (packagesAdded).
 */
export async function installedPackages(roots, { maxDepth = 8 } = {}) {
  const seen = new Map()
  const pkgAt = async (dir, where) => {
    try { const p = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')); if (p?.name && p?.version && !seen.has(`${p.name}@${p.version}`)) seen.set(`${p.name}@${p.version}`, where) } catch { /* not a package */ }
  }
  const modules = async (nm, where, depth) => {
    for (const e of await readdir(nm, { withFileTypes: true }).catch(() => [])) {
      if (e.name === '.bin' || e.name === '.cache') continue
      const full = join(nm, e.name)
      if (e.name === '.pnpm') { for (const v of await readdir(full, { withFileTypes: true }).catch(() => [])) if (v.isDirectory()) await modules(join(full, v.name, 'node_modules'), where, depth + 1); continue }
      if (e.name.startsWith('@')) { for (const x of await readdir(full, { withFileTypes: true }).catch(() => [])) await one(join(full, x.name), x, where, depth); continue }
      await one(full, e, where, depth)
    }
  }
  const one = async (dir, entry, where, depth) => {
    await pkgAt(dir, where)
    // a symbolic link (pnpm, or a linked local plugin) is read, not followed further
    if (entry.isDirectory() && depth < maxDepth) await modules(join(dir, 'node_modules'), where, depth + 1)
  }
  const find = async (dir, where, depth) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory()) continue
      if (e.name === 'node_modules') await modules(join(dir, e.name), where, 0)
      else if (depth < 4 && !e.name.startsWith('.git')) await find(join(dir, e.name), where, depth + 1)
    }
  }
  for (const [where, root] of Object.entries(roots)) await find(root, where, 0)
  return seen
}

/** The packages in `after` that `before` did not have: [{ name, version, where }], sorted. */
export function packagesAdded(before, after) {
  return [...after].filter(([k]) => !before.has(k)).map(([k, where]) => { const at = k.lastIndexOf('@'); return { name: k.slice(0, at), version: k.slice(at + 1), where } }).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
}
