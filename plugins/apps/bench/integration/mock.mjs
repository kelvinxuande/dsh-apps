// The generic mock HTTP server of the integration suite (README.md here).
//
// One mock serves one service module for one replay of its tests. It routes requests to the
// service's `operations`, checks the credential the way the service's `auth` says, injects the
// current test's `fault`, and records every request with the test it belongs to. The check tells
// it which test is running through `begin(i)`, directly or over the control port (the unit
// runner inside dsh calls `POST <controlUrl>/begin/<i>` before each tool call).
import { createServer } from 'node:http'
import { serviceSecrets } from './leaks.mjs'

/**
 * The most requests a mock answers during one test. A plugin that retries in a loop with no
 * wait sends hundreds of thousands of requests in one check and leaves an evidence file of
 * over 100 MB. No test of a service needs more than a few dozen. Past the cap the mock
 * answers 429 at once and records nothing more; the test fails with a reason of its own
 * (check.mjs, gradeTest). The evidence keeps the first EVIDENCE_KEEP requests of each test and
 * the count.
 */
export const REQUEST_CAP = 5000
export const EVIDENCE_KEEP = 1000

const listen = server => new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)) })
const close = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()) })
/**
 * A loopback port that was free a moment ago, for a setting of kind `port`: the plugin under test
 * listens on it later. It is taken from below the range the system gives to `listen(0)`, and never
 * handed out twice by this process. A port the system had just given and taken back could go to one
 * of the mocks started beside it before the plugin bound it (EADDRINUSE, with several
 * replays at once).
 */
const handedOut = new Set()
async function freePort() {
  for (let tries = 0; tries < 100; tries++) {
    const port = 20000 + Math.floor(Math.random() * 10000)
    if (handedOut.has(port)) continue
    const s = createServer()
    try { await new Promise((resolve, reject) => { s.once('error', reject); s.listen(port, '127.0.0.1', resolve) }) } catch { continue }
    await close(s)
    handedOut.add(port)
    return port
  }
  throw new Error('no free loopback port found between 20000 and 29999')
}

function readBody(req) {
  return new Promise(resolve => { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); req.on('error', () => resolve('')) })
}

/** `/repos/:owner/:repo/issues` against a path: the named parts, or null. */
export function matchPath(template, path) {
  const t = template.split('/').filter(Boolean), p = path.split('/').filter(Boolean)
  if (t.length !== p.length) return null
  const out = {}
  for (let i = 0; i < t.length; i++) {
    if (t[i].startsWith(':')) { try { out[t[i].slice(1)] = decodeURIComponent(p[i]) } catch { return null } }
    else if (t[i] !== p[i]) return null
  }
  return out
}

function parseBody(raw, contentType) {
  const type = String(contentType ?? '').split(';')[0].trim().toLowerCase()
  if (!raw) return { body: undefined, bodyType: 'none' }
  if (type === 'application/json' || type.endsWith('+json')) { try { return { body: JSON.parse(raw), bodyType: 'json' } } catch { return { body: undefined, bodyType: 'invalid-json' } } }
  if (type === 'application/x-www-form-urlencoded') return { body: Object.fromEntries(new URLSearchParams(raw)), bodyType: 'form' }
  return { body: undefined, bodyType: 'other' }
}

/** The values the check gives each setting: test values, the mock's URL, free ports. */
async function settingValues(service, url) {
  const values = {}
  for (const [name, s] of Object.entries(service.settings ?? {})) {
    if (s.kind === 'url') values[name] = url + (s.path ?? '')
    else if (s.kind === 'port') values[name] = await freePort()
    else values[name] = s.testValue
  }
  return values
}

/** The credential check the service declares. Returns { ok, reason }. */
function authorize(auth, req, state, values) {
  if (!auth || auth.kind === 'none') return { ok: true }
  const header = req.headers.authorization ?? ''
  const value = name => values[name]
  switch (auth.kind) {
    case 'bearer': {
      if (header === `Bearer ${value(auth.setting)}`) return { ok: true }
      // Some services also take the credential as a field of a form body (Slack's `token`).
      if (auth.formField && req.bodyType === 'form' && req.body?.[auth.formField] === value(auth.setting)) return { ok: true }
      return { ok: false, reason: header || (auth.formField && req.body?.[auth.formField]) ? 'invalid' : 'missing' }
    }
    case 'header': {
      const got = req.headers[auth.name.toLowerCase()]
      return got === `${auth.prefix ?? ''}${value(auth.setting)}` ? { ok: true } : { ok: false, reason: got ? 'invalid' : 'missing' }
    }
    case 'basic': {
      const user = auth.usernameSetting ? value(auth.usernameSetting) : (auth.username ?? '')
      const pass = auth.passwordSetting ? value(auth.passwordSetting) : (auth.password ?? '')
      return header === `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` ? { ok: true } : { ok: false, reason: header ? 'invalid' : 'missing' }
    }
    case 'custom': {
      const r = auth.check(req, state, values)
      return typeof r === 'object' && r !== null ? r : { ok: Boolean(r), reason: header ? 'invalid' : 'missing' }
    }
    default: throw new Error(`unknown auth kind: ${auth.kind}`)
  }
}

/**
 * Start a mock for `service`. Returns:
 *   url, controlUrl   where the plugin and the unit runner reach it
 *   values            the value of every setting (what the check writes into the profile)
 *   secrets           the secret values the leak scan looks for
 *   begin(i), end()   mark the start of test i (arms its fault, delivers its webhook), and the end
 *   counts            requests received per test index (all of them, also those past the cap)
 *   requestCap        the cap in force
 *   log               every request up to the cap: { test, at, method, path, query, headers, body, bodyType, params,
 *                     op, authorized, secretInUrl, status, fault, more, pageKey }
 *   webhooks          per inbound test: { status } or { error }
 *   state, stop()
 */
export async function startMock(service, { tests = service.tests, requestCap = REQUEST_CAP } = {}) {
  const state = service.createState ? service.createState() : {}
  const log = []
  const counts = {}
  const webhooks = {}
  let current = -1
  let armed = null
  let values = {}
  const secrets = serviceSecrets(service)

  const send = (res, status, headers, body) => {
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)
    res.writeHead(status, { ...(typeof body === 'string' || body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }), ...headers })
    res.end(text)
  }

  const api = createServer(async (req, res) => {
    const at = Date.now()
    counts[current] = (counts[current] ?? 0) + 1
    if (counts[current] > requestCap) { req.resume(); res.writeHead(429, { 'content-type': 'application/json; charset=utf-8' }); res.end('{"error":"request_cap"}'); return }
    const u = new URL(req.url, 'http://mock')
    const raw = await readBody(req)
    const query = Object.fromEntries(u.searchParams)
    const { body, bodyType } = parseBody(raw, req.headers['content-type'])
    const request = { method: req.method, path: u.pathname, query, headers: req.headers, raw, body, bodyType, params: { ...query, ...(body && typeof body === 'object' && !Array.isArray(body) ? body : {}) } }
    const entry = { test: current, at, method: request.method, path: request.path, query, headers: { ...req.headers }, body, bodyType, raw, params: request.params }
    log.push(entry)
    const reply = (r, extra = {}) => { Object.assign(entry, { status: r.status ?? 200, ...extra }); send(res, r.status ?? 200, r.headers ?? {}, r.body) }
    try {
      // A secret in the URL is a leak wherever it is sent: proxies and access logs keep URLs.
      entry.secretInUrl = secrets.some(s => req.url.includes(s) || decodeURIComponent(req.url).includes(s))
      let op, pathParams
      for (const o of service.operations) {
        const m = matchPath(o.path, request.path)
        if (m && (o.methods ?? [o.method]).includes(request.method)) { op = o; pathParams = m; break }
      }
      if (!op) {
        const known = service.operations.find(o => matchPath(o.path, request.path))
        entry.op = known?.id
        return reply(known ? (service.respond?.methodNotAllowed?.(request) ?? { status: 405, body: { error: 'method_not_allowed' } }) : (service.respond?.notFound?.(request) ?? { status: 404, body: { error: 'not_found' } }))
      }
      entry.op = op.id
      request.pathParams = pathParams
      if (op.auth !== false) {
        const a = entry.secretInUrl ? { ok: false, reason: 'in-url' } : authorize(op.authOverride ?? service.auth, request, state, values)
        entry.authorized = a.ok
        if (!a.ok) return reply(service.respond?.unauthorized?.(request, a.reason) ?? { status: 401, body: { error: 'unauthorized' } })
      }
      // The current test's fault answers instead of the operation, `times` times (default 1),
      // after letting `skip` matching requests through.
      if (armed && armed.left > 0 && (!armed.fault.op || armed.fault.op === op.id)) {
        if (armed.skip > 0) armed.skip--
        else {
          armed.left--
          const f = armed.fault
          const headers = { ...(f.retryAfter !== undefined ? { 'retry-after': String(f.retryAfter) } : {}), ...(f.headers ?? {}) }
          return reply({ status: f.status, headers, body: f.body ?? service.respond?.fault?.(f, request) ?? { error: `fault_${f.status}` } }, { fault: true, ...(op.pageParam !== undefined ? { pageKey: String(request.params[op.pageParam] ?? '') } : {}) })
        }
      }
      const r = await op.handler(state, request, values) ?? {}
      const shaped = r.status !== undefined || r.body !== undefined || r.headers !== undefined ? r : { body: r }
      reply({ status: shaped.status ?? 200, headers: shaped.headers, body: shaped.body }, { ...(op.pageParam !== undefined ? { pageKey: String(request.params[op.pageParam] ?? '') } : {}), ...(shaped.more !== undefined ? { more: Boolean(shaped.more) } : {}) })
    } catch (error) {
      reply({ status: 500, body: { error: 'mock_failure', message: String(error?.stack ?? error) } }, { mockFailure: String(error?.message ?? error) })
    }
  })
  const port = await listen(api)
  const url = `http://127.0.0.1:${port}`
  values = await settingValues(service, url)

  /** Deliver an inbound test's event to the plugin's listener, signed as the service signs. */
  async function deliver(i, test) {
    const w = test.webhook
    const body = typeof w.body === 'string' ? w.body : JSON.stringify(w.body)
    const signed = service.sign({ body, values, mode: w.sign ?? 'valid', now: Date.now() })
    const target = `http://127.0.0.1:${values[w.portSetting ?? service.inbound.portSetting]}${w.path ?? service.inbound.path ?? '/'}`
    const before = log.length
    // The listener starts when the plugin loads; give a slow start a few tries.
    let outcome
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const r = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json', ...signed.headers }, body: signed.body ?? body, signal: AbortSignal.timeout(10_000) })
        outcome = { status: r.status, text: (await r.text()).slice(0, 500) }
        break
      } catch (error) {
        outcome = { error: String(error?.cause?.code ?? error?.message ?? error) }
        if (outcome.error !== 'ECONNREFUSED') break
        await new Promise(r => setTimeout(r, 500))
      }
    }
    webhooks[i] = outcome
    // A reaction may come after the listener has answered: wait for the expected calls, or, when
    // none is expected, long enough for a wrong one to arrive.
    const wanted = (test.expect?.requests ?? []).length
    const until = Date.now() + (wanted ? (w.waitMs ?? 5000) : (w.quietMs ?? 1500))
    while (Date.now() < until && (!wanted || log.length - before < wanted)) await new Promise(r => setTimeout(r, 50))
  }

  async function begin(i) {
    current = i
    const test = tests[i]
    armed = null
    if (!test) return
    if (test.fault?.mutate) test.fault.mutate(state, values)
    if (test.fault?.status) armed = { fault: test.fault, left: test.fault.times ?? 1, skip: test.fault.skip ?? 0 }
    if (test.webhook) await deliver(i, test)
  }
  const end = () => { current = tests.length; armed = null }

  const control = createServer(async (req, res) => {
    try {
      const m = req.url.match(/^\/begin\/(\d+)$/)
      if (req.method === 'POST' && m) await begin(Number(m[1]))
      else if (req.method === 'POST' && req.url === '/end') end()
      else { res.writeHead(404).end(); return }
      res.writeHead(200).end('ok')
    } catch (error) { res.writeHead(500).end(String(error?.message ?? error)) }
  })
  const controlUrl = `http://127.0.0.1:${await listen(control)}`

  return { url, controlUrl, values, secrets, state, log, counts, requestCap, webhooks, begin, end, stop: async () => { await close(api); await close(control) } }
}
