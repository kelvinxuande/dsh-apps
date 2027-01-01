// Drive a whole dsh agent mode from outside: a throwaway dsh home with a web profile,
// started on a free loopback port, and a small client for its /api Remote calls.
// `dsh headless` cannot select a mode (preset); the web profile's session controller can.
//
//   const p = await startProfile({ dsh, sourceProfileDir, bundles: [dir], resolveKey })
//   const { sessionId } = await p.call('session/create', { request: { cwd, agentPreset: 'apps' } })
//   ... p.call('session/prompt', ...), p.call('session/wait', ...)
//   await p.stop()
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, cp } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { stringify } from 'yaml'
import { run } from '../lib/check.js'
import { dshHome, findPackageManager, toolEnv } from '../lib/runtime.js'
import { modelRows, keyNames, decompressLog } from '../lib/trial.js'
import { makeLibrary } from './library-tier.mjs'
import { LOCAL_ONLY_RULES, OWN_SIGNALS_RULES, writeRules, othersRules, privateRules, npmCacheDir, REGISTRY_HOSTS, startModelProxy, routeThroughProxy, installedPackages, packagesAdded } from './integration/netblock.mjs'

/**
 * The only environment a benchmark run sees: nothing from this machine's shell (no PWD,
 * no tool variables, not the real HOME) that could point an agent at the checkout or at
 * the hidden checks. HOME and TMPDIR live inside the run's throwaway folder; npm keeps one
 * shared cache outside any checkout so installs stay fast.
 */
export function isolatedEnv(base, extra = {}) {
  const keep = ['USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM']
  const env = Object.fromEntries(keep.filter(k => process.env[k]).map(k => [k, process.env[k]]))
  env.HOME = join(base, 'userhome')
  env.TMPDIR = join(base, 'tmp')
  env.PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
  env.npm_config_cache = npmCacheDir()
  // The whole run is in the benchmark's sandbox, and macOS starts no sandbox inside another: Apps Agent's own trial sandbox is off.
  env.DSH_APPS_UNSANDBOXED_TRIALS = '1'
  // The evaluator's journeys are run on broken copies of an app only when asked: a build waits for nothing that gates it.
  env.DSH_APPS_APP_MUTANTS = '1'
  return { ...env, ...extra }
}

/**
 * The macOS sandbox a benchmark's dsh server (and so every agent command) runs in: no reads or
 * writes under the real home folder or this checkout, and no view of other processes. An
 * allowlisted environment alone does not do it: an agent can find the checkout by listing
 * processes and grepping the home folder.
 */
export function sandboxProfile({ localOnly = false, own = [] } = {}) {
  // own: the run's folder, and anything else opened to it (the private clone of a library the runs share). Every other
  // run's and check's folder is closed to it.
  // The private rules come first and the open ones after, as in localOnlyProfile: the sandbox takes
  // the last rule that matches, so a folder named in `own` is opened even where a private rule would
  // close it.
  return ['(version 1)', '(allow default)', ...writeRules(), ...privateRules(), ...othersRules({ own }), '(deny process-info* (target others))', ...OWN_SIGNALS_RULES, ...(localOnly ? LOCAL_ONLY_RULES : []), ''].join('\n')
}

/**
 * Removes a run's throwaway folder. A process the run started can still be writing into it
 * (a trial's server, a spill file), so the removal is retried, and a folder that still cannot
 * go is left behind with a warning: a leftover temp folder must not end the whole benchmark.
 */
export async function removeBase(base, { remove = rm, warn = message => console.error(message) } = {}) {
  try {
    await remove(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    return true
  } catch (error) {
    warn(`dsh bench: left ${base} behind: ${error?.code ?? error?.message ?? error}`)
    return false
  }
}

/** A key name's value: what dsh stored for it (refs in .credentials.yaml), else the environment. */
export async function keyResolver() {
  const text = await readFile(join(dshHome(), '.credentials.yaml'), 'utf8').catch(() => '')
  return async name => text.split(/^refs:\s*$/m)[1]?.match(new RegExp(`^\\s+['"]?${name}['"]?:\\s*['"]?([^'"\\n]+)`, 'm'))?.[1]?.trim() || process.env[name]
}

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
export const sandboxAvailable = () => process.platform === 'darwin' && existsSync(SANDBOX_EXEC)

export async function startProfile({ dsh, sourceProfileDir, bundles = [], privateCopies = [], seed = [], resolveKey, permission = 'danger-full-access', model, keep = false, extraEnv = {}, candidatePrompts, sandbox = sandboxAvailable(), localOnly = false, open = [], freshLibrary = false } = {}) {
  // localOnly (the integration suite): the run reaches localhost and its model routes only.
  // See integration/netblock.mjs. Without the sandbox there is nothing to enforce it with.
  if (localOnly && !sandbox) throw new Error('a localOnly run needs the macOS sandbox')
  let proxy, network = null
  const base = await mkdtemp(join(tmpdir(), 'apps-bench-'))
  const home = join(base, 'home')
  const work = join(base, 'work')
  await mkdir(work, { recursive: true })
  await mkdir(join(base, 'userhome'), { recursive: true })
  await mkdir(join(base, 'tmp'), { recursive: true })
  const env = isolatedEnv(base, { DSH_HOME: home, DSH_PERMISSION_MODE: permission, ...extraEnv })
  const secrets = []
  if (freshLibrary) {
    // A retry and a parallel case each get their own home and start with no bundles.
    env.DSH_APPS_LIBRARY = join(home, 'dsh-apps', 'library')
    await makeLibrary(env.DSH_APPS_LIBRARY)
  }

  const create = await run(dsh, ['--profile', 'bench', '--from-default-profile', 'web', '--help'], { cwd: work, timeoutMs: 120_000, env })
  if (create.code !== 0) throw new Error(`could not create the web profile: ${create.output.slice(-500)}`)
  // Private copies: the bundle is copied into this throwaway home (node_modules included, no
  // symlinks back) and installed from there, so nothing in the run can reach the source checkout.
  for (const { from, include } of privateCopies) {
    const to = join(base, 'packages', from.split('/').pop())
    await mkdir(to, { recursive: true })
    for (const entry of include) await cp(join(from, entry), join(to, entry), { recursive: true, dereference: true }).catch(e => { if (e.code !== 'ENOENT') throw e })
    if (candidatePrompts) {
      await cp(candidatePrompts, join(to, 'prompts.candidate.yml'))
      env.APPS_PROMPTS = join(to, 'prompts.candidate.yml')
    }
    bundles = [...bundles, to]
  }
  // Seeded bundles: copied into the work folder (so the agent can change them) and installed.
  for (const from of seed) {
    const to = join(work, from.split('/').pop())
    await cp(from, to, { recursive: true, filter: src => !/\/node_modules(\/|$)/.test(src) })
    const pm = findPackageManager()
    if (pm) await run(pm.command, [...pm.args, 'install', '--no-audit', '--no-fund'], { cwd: to, timeoutMs: 240_000, env: toolEnv(pm) })
    bundles = [...bundles, to]
  }
  for (const dir of bundles) {
    const add = await run(dsh, ['plugin', '--profile', 'bench', 'add', `link:${dir}`], { cwd: work, timeoutMs: 240_000, env })
    if (add.code !== 0) throw new Error(`could not add ${dir}: ${add.output.slice(-500)}`)
  }
  let rows = modelRows(await readFile(join(sourceProfileDir, 'cordis.patch.yml'), 'utf8').catch(() => '[]'))
  if (model) {
    const i = rows.findIndex(r => r.id === 'agent-default-model')
    const row = { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: model }
    if (i >= 0) rows[i] = row; else rows.push(row)
  }
  if (localOnly) {
    proxy = await startModelProxy()
    const routed = routeThroughProxy(rows, proxy)
    rows = routed.rows
    network = { localOnly: true, modelHosts: routed.hosts, unrouted: routed.unrouted, registryHosts: REGISTRY_HOSTS, refusedTunnels: proxy.refused }
    Object.assign(env, proxy.env())
  }
  await writeFile(join(home, 'profiles', 'bench', 'cordis.patch.yml'), stringify(rows))
  for (const name of keyNames(rows)) {
    const value = await resolveKey(name)
    if (value) { env[name] = value; secrets.push(value) }
  }

  const serverArgs = ['--profile', 'bench', '--no-open', '--port', '0', '--host', '127.0.0.1']
  let child
  if (sandbox) {
    const profileFile = join(base, 'sandbox.sb')
    await writeFile(profileFile, sandboxProfile({ localOnly, own: [realpathSync(base), ...open.map(d => realpathSync(d))] }))
    child = spawn(SANDBOX_EXEC, ['-f', profileFile, dsh, ...serverArgs], { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] })
  } else {
    child = spawn(dsh, serverArgs, { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] })
  }
  let log = ''
  const take = b => { if (log.length < 2_000_000) log += b.toString() }
  child.stdout.on('data', take)
  child.stderr.on('data', take)
  // A server that never finishes starting is stopped here: the caller has no handle on it,
  // and a live child keeps the benchmark process from exiting.
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`web profile did not start within 120 s:\n${log.slice(-1000)}`)), 120_000)
    const look = () => {
      const m = log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+)\/\?token=([A-Za-z0-9_-]+)/)
      if (m) { clearTimeout(timer); resolve({ base: m[1], token: m[2] }) }
    }
    child.stdout.on('data', look)
    child.stderr.on('data', look)
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`web profile exited (${code}):\n${log.slice(-1000)}`)) })
  }).catch(async error => {
    if (child.exitCode === null) {
      child.kill('SIGTERM')
      await new Promise(r => { const t = setTimeout(() => { child.kill('SIGKILL'); r() }, 10_000); child.on('exit', () => { clearTimeout(t); r() }) })
    }
    await proxy?.close()
    if (!keep) await removeBase(base)
    throw error
  })
  /** The newest launch URL the server printed (a restart prints a new one). */
  const latestUrl = () => {
    const all = [...log.matchAll(/dsh web: (http:\/\/127\.0\.0\.1:\d+)\/\?token=([A-Za-z0-9_-]+)/g)]
    const m = all.at(-1)
    return m ? { base: m[1], token: m[2], count: all.length } : { ...url, count: 1 }
  }
  let current = url
  let cookie = ''
  /** Fetch with a deadline this driver enforces itself (the request is aborted and the promise rejects). */
  async function fetchWithin(resource, init, ms) {
    const controller = new AbortController()
    let timer
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error(`timed out after ${ms} ms`)) }, ms) })
    try {
      const response = await Promise.race([fetch(resource, { ...init, signal: controller.signal }), deadline])
      const text = await Promise.race([response.text(), deadline])
      return { response, text }
    } finally { clearTimeout(timer) }
  }
  async function connect() {
    current = latestUrl()
    const { response } = await fetchWithin(`${current.base}/connect?token=${current.token}&interactions=none`, { redirect: 'manual' }, 30_000)
    cookie = (response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie')]).filter(Boolean).map(c => c.split(';')[0]).join('; ')
    if (!cookie) throw new Error(`no API cookie from /connect (HTTP ${response.status})`)
  }
  try {
    await connect()
  } catch (error) {
    child.kill('SIGKILL')
    await proxy?.close()
    if (!keep) await removeBase(base)
    throw error
  }

  /** Business errors from the API: retrying cannot help. */
  class ApiError extends Error {}
  let retries = 0
  /**
   * One Remote call. Transport failures (dropped connection, deadline, HTTP 5xx, a restarted
   * server) are retried with backoff after reconnecting; an API error fails at once.
   */
  async function call(method, args, { timeoutMs = 120_000, attempts = 7 } = {}) {
    let lastError
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        retries++
        await new Promise(r => setTimeout(r, Math.min(30_000, 2000 * 2 ** (attempt - 1))))
        await connect().catch(e => { lastError = e })
      }
      try {
        const { response, text } = await fetchWithin(`${current.base}/api/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
        }, timeoutMs)
        if (response.status >= 500 || response.status === 401 || response.status === 403) { lastError = new Error(`${method}: HTTP ${response.status}`); continue }
        if (!response.ok) throw new ApiError(`${method}: HTTP ${response.status}`)
        const body = JSON.parse(text)
        if (!body.result?.ok) throw new ApiError(`${method}: ${body.result?.error?.code}: ${body.result?.error?.message}`)
        return body.result.value
      } catch (error) {
        if (error instanceof ApiError) throw error
        lastError = error
      }
    }
    throw new Error(`${method}: gave up after ${attempts} attempts: ${lastError?.message ?? lastError}`)
  }

  const find = async (d, sessionId) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name)
      if (e.isDirectory()) { const f = await find(p, sessionId); if (f) return f }
      else if (p.includes(sessionId) && /^session\.v\d+\.jsonl(\.zstd)?$/.test(e.name)) return p
    }
  }
  /** The session's log file as dsh wrote it, or undefined. */
  const sessionLog = sessionId => find(join(home, 'sessions'), sessionId)

  /** The decoded session log events of one session in this home. */
  async function events(sessionId) {
    const file = await sessionLog(sessionId)
    if (!file) return []
    const bytes = await readFile(file)
    const text = file.endsWith('.zstd') ? decompressLog(bytes) : bytes.toString()
    return text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return undefined } }).filter(Boolean)
  }

  /**
   * Answer the agent's questions the way the web client does. dsh's ask_user_question
   * (the blocking default) sends a `user-questions/request` waterfall to connected clients
   * over the `$events` stream of `/api/remote.mux`; a client replies via `$events/result`
   * on a connection that allows interactions. Calling `userQuestions/answer` alone is not
   * enough: it answers timed-out (continued) questions only, so blocking questions would never
   * be answered and the run would wait for its time limit.
   * The plan Apps Agent puts to the user (src/agree.ts) is agreed to with its button, as a user would.
   * Every other waterfall (approvals) is passed on with `next`, as if no client claimed it.
   */
  const questions = { answered: 0, asked: [], errors: [] }
  let answering
  async function answerQuestions(answerText) {
    let stopped = false
    let ws
    const open = async () => {
      if (stopped) return
      const at = latestUrl()
      const { response } = await fetchWithin(`${at.base}/connect?token=${at.token}&interactions=answer`, { redirect: 'manual' }, 30_000)
      const qcookie = (response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie')]).filter(Boolean).map(c => c.split(';')[0]).join('; ')
      if (!qcookie) throw new Error(`no interactive API cookie from /connect (HTTP ${response.status})`)
      const streamId = randomUUID()
      let clientId
      ws = new WebSocket(`${at.base.replace(/^http/, 'ws')}/api/remote.mux`, { headers: { cookie: qcookie } })
      ws.onopen = () => ws.send(JSON.stringify({ type: 'open', streamId, endpoint: '$events', payload: { args: {} } }))
      ws.onclose = () => { if (!stopped) setTimeout(() => open().catch(e => questions.errors.push(String(e?.message ?? e))), 2000) }
      ws.onerror = () => {}
      ws.onmessage = async message => {
        let frame
        try { frame = JSON.parse(String(message.data)) } catch { return }
        if (frame.streamId !== streamId) return
        if (frame.type === 'error') { questions.errors.push(`${frame.error?.code}: ${frame.error?.message}`); return }
        if (frame.type !== 'item') return
        const item = frame.value
        if (item?.type === 'ready') { clientId = item.clientId; return }
        if (item?.type !== 'waterfall' || !clientId) return
        const isQuestion = item.event === 'user-questions/request'
        const asked = isQuestion ? item.request?.questions ?? [] : []
        const outcome = isQuestion
          ? { kind: 'result', value: { answers: asked.map((q, i) => ({ id: q.id ?? String(i), ...(q.id === 'agree-to-plan' && q.options?.length ? { selected: [q.options[0].label] } : { selected: [], custom: answerText }) })) } }
          : { kind: 'next' }
        try {
          const { response, text } = await fetchWithin(`${at.base}/api/$events/result`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: qcookie },
            body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: '$events/result', payload: { args: { clientId, eventId: item.eventId, outcome } } }),
          }, 30_000)
          const body = JSON.parse(text)
          if (!response.ok || !body.result?.ok) throw new Error(body.result?.error?.message ?? `HTTP ${response.status}`)
          if (isQuestion) { questions.answered++; questions.asked.push(asked.map(q => q.question ?? '').join(' | ')) }
        } catch (error) { questions.errors.push(`$events/result: ${error?.message ?? error}`) }
      }
    }
    await open()
    return () => { stopped = true; try { ws?.close() } catch { /* closed */ } }
  }

  async function stop() {
    answering?.()
    if (child.exitCode === null) {
      child.kill('SIGTERM')
      await new Promise(r => { const t = setTimeout(() => { child.kill('SIGKILL'); r() }, 10_000); child.on('exit', () => { clearTimeout(t); r() }) })
    }
    await proxy?.close()
    if (!keep) await removeBase(base)
  }

  // A localOnly run records the packages it adds: those installed now are dsh's and the plugin's own, not the run's.
  const packageRoots = { work, 'dsh home': home, 'user home': join(base, 'userhome') }
  const packagesBefore = localOnly ? await installedPackages(packageRoots) : null
  /** What the run fetched from the registries, as far as it can be known: tunnel use, and the packages installed since the start. */
  const packages = async () => (localOnly ? { tunnels: proxy.tunnels(), added: packagesAdded(packagesBefore, await installedPackages(packageRoots)) } : null)

  return { base, home, work, sandboxed: Boolean(sandbox), network, packages, proxyEnv: proxy?.env() ?? {}, profileDir: join(home, 'profiles', 'bench'), env, secrets, call, events, questions, answerQuestions: async text => { answering = await answerQuestions(text) }, sessionLog, stop, log: () => log, retries: () => retries, restarts: () => latestUrl().count - 1, alive: () => child.exitCode === null }
}
