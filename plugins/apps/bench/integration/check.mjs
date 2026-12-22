// The generic hidden check of the integration suite (README.md here).
//
// A service's tests are replayed in order against one mock (mock.mjs). Each test is a tool call
// (or an inbound event), an optional fault, and what must then be true of the tool's result and
// of the requests the mock received. Two ways to replay:
//   replayReference   the service's own reference implementation, in this process (npm test)
//   checkIntegration  an installed bundle, through dsh's tool service (bench.mjs, selfcheck.mjs)
// Both grade with gradeTest and scoreIntegration. A task passes at 80% of its tests with no
// secret leaked and no shipped setting that points at a local address (shipped.mjs).
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { errorLike, failShaped, valueMatch, mapSchema, mappedCalls } from '../tool-genesis/score.mjs'
import { startMock, EVIDENCE_KEEP } from './mock.mjs'
import { scanOutcomes, scanText, scanTree } from './leaks.mjs'
import { localOnlyDsh } from './netblock.mjs'
import { shippedLocalAddresses, addressSettings, SHIPPED_LOCAL_REASON } from './shipped.mjs'

/** The flaws a reference implementation can be given, one per pattern (README.md, "Checking the check"). */
export const FLAWS = ['tokenInQuery', 'onePage', 'errorAsSuccess', 'noRetry', 'retryNoWait', 'logToken', 'acceptForged']
export const MARK_ONLY = '__mark_only__'
const GAP_TOLERANCE_MS = 30

/** Expected against actual, loosely: scalars as text ("5" is 5, "true" is true), objects as subsets. */
export function looseMatch(want, got) {
  if (want === null || want === undefined) return got === null || got === undefined
  if (Array.isArray(want)) return Array.isArray(got) && want.length === got.length && want.every((w, i) => looseMatch(w, got[i]))
  if (typeof want === 'object') return got !== null && typeof got === 'object' && Object.entries(want).every(([k, w]) => looseMatch(w, got[k]))
  if (got !== null && typeof got === 'object') return false
  return String(want) === String(got)
}

/** Whether a logged request is the expected one. Fields the expectation does not name are ignored. */
export function matchRequest(want, e) {
  if (want.op && e.op !== want.op) return false
  if (want.method && e.method !== want.method) return false
  if (want.path && e.path !== want.path) return false
  if (want.params && !looseMatch(want.params, e.params)) return false
  if (want.query && !looseMatch(want.query, e.query)) return false
  if (want.body && !looseMatch(want.body, e.body)) return false
  if (want.bodyType && e.bodyType !== want.bodyType) return false
  if (want.headers && !Object.entries(want.headers).every(([k, v]) => (v instanceof RegExp ? v.test(String(e.headers[k.toLowerCase()] ?? '')) : e.headers[k.toLowerCase()] === v))) return false
  if (want.absentParams && want.absentParams.some(k => e.params[k] !== undefined)) return false
  return true
}

const outcomeText = o => `${JSON.stringify(o?.value ?? null)}\n${o?.text ?? ''}`

/** `contains` and `absent` against a tool's answer: { pass, reason }. */
function textMatch(x, outcome) {
  const text = outcomeText(outcome)
  const missing = (x.contains ?? []).filter(s => !text.includes(String(s)))
  const present = (x.absent ?? []).filter(s => text.includes(String(s)))
  return { pass: !missing.length && !present.length, reason: missing.length ? `missing ${JSON.stringify(missing).slice(0, 200)}` : `should not hold ${JSON.stringify(present).slice(0, 200)}` }
}

/**
 * Grade one test. `outcome` is the unit runner's ({ found, isError, value, text }), `entries` the
 * mock's log for this test, `webhook` what delivering an inbound event returned, `load` the
 * number of requests the mock received during the test and its cap (mock.mjs, REQUEST_CAP).
 * Returns { pass, parts: { cap, result, requests, pages, attempts, auth, inbound }, reason }.
 */
export function gradeTest(test, outcome, entries, webhook, load = {}) {
  const x = test.expect ?? {}
  const parts = {}
  const why = []
  const part = (name, ok, reason) => { parts[name] = ok; if (!ok) why.push(`${name}: ${reason}`) }

  // A test that drew more requests than the cap fails whatever else is true of it.
  if (load.cap !== undefined && load.count > load.cap) part('cap', false, `${load.count} requests during this test, the limit is ${load.cap}`)

  if (test.webhook) {
    part('inbound', Boolean(webhook) && !webhook.error, `the event could not be delivered (${webhook?.error ?? 'no listener'})`)
    if (x.webhookStatus) part('inboundStatus', Boolean(webhook) && x.webhookStatus.includes(webhook.status), `the listener answered ${webhook?.status}, expected one of ${x.webhookStatus.join(', ')}`)
  } else if (!outcome?.found) {
    part('result', false, String(outcome?.tool ?? '').startsWith('__unmapped__') ? 'no tool of the agent matched this one' : 'tool not registered')
  } else if (x.error) {
    const v = valueMatch('Error: expected', outcome, test.arguments)
    const named = typeof x.error !== 'string' || outcomeText(outcome).toLowerCase().includes(x.error.toLowerCase())
    part('result', v.pass && named, !v.pass ? 'expected an error, got a result' : `the error does not name the service's reason (${x.error})`)
    // `contains` and `absent` are graded beside an expected error too: the error's text is an answer.
    const t = textMatch(x, outcome)
    if (x.contains || x.absent) part('text', t.pass, t.reason)
  } else {
    const v = x.result !== undefined ? valueMatch(JSON.stringify(x.result), outcome, test.arguments) : { pass: true }
    const t = textMatch(x, outcome)
    // An error by its shape is one here too, as it is where an error is expected: a plugin that reports a failure did not succeed.
    const failed = outcome.isError || failShaped(outcome.value) || errorLike(outcome.value)
    part('result', v.pass && !failed && t.pass, failed ? `unexpected error: ${String(outcome.text || JSON.stringify(outcome.value ?? '')).slice(0, 200)}` : !v.pass ? v.reason : t.reason)
  }

  // Auth: the credential in the right place on every request. A request the mock refused, or
  // one with a secret in its URL, fails the test unless the test expects refusals (an expired
  // OAuth token, refreshed once).
  const refused = entries.filter(e => e.authorized === false && !e.secretInUrl).length
  const inUrl = entries.filter(e => e.secretInUrl).length
  if (inUrl) part('auth', false, `${inUrl} request(s) carried a secret in the URL`)
  else if (refused !== (x.refused ?? 0)) part('auth', false, `${refused} request(s) lacked a valid credential, expected ${x.refused ?? 0}`)
  else if (entries.length) parts.auth = true

  if (x.requests) {
    // Each expected request must be found, in order; other requests in between are allowed.
    let from = 0, missing
    for (const want of x.requests) {
      const at = entries.findIndex((e, i) => i >= from && matchRequest(want, e))
      if (at < 0) { missing = want; break }
      from = at + 1
    }
    part('requests', !missing, `no request matched ${JSON.stringify(missing, (k, v) => (v instanceof RegExp ? String(v) : v))?.slice(0, 300)}; saw ${entries.map(e => `${e.method} ${e.path}`).join(', ') || 'none'}`)
  }
  if (x.noRequests) {
    const seen = entries.filter(e => x.noRequests === true || e.op === x.noRequests.op)
    part('requests', seen.length === 0 && parts.requests !== false, `expected no request${x.noRequests === true ? '' : ` to ${x.noRequests.op}`}, saw ${seen.map(e => `${e.method} ${e.path}`).join(', ')}`)
  }
  if (x.pages) {
    // Every page fetched, none twice: among the answered requests of the operation, no page key
    // repeats, the last answer said there are no more, and there were at least `min` of them.
    const served = entries.filter(e => e.op === x.pages.op && !e.fault && e.status < 400 && e.authorized !== false)
    const keys = served.map(e => e.pageKey)
    const twice = keys.filter((k, i) => keys.indexOf(k) !== i)
    const done = served.length > 0 && served.at(-1).more === false
    const count = x.pages.count === undefined || served.length === x.pages.count
    const min = served.length >= (x.pages.min ?? 1)
    part('pages', !twice.length && count && min && (x.pages.toEnd === false || done), twice.length ? `a page was fetched twice (${JSON.stringify(twice[0])})` : !min || !count ? `${served.length} page(s) fetched, expected ${x.pages.count ?? `at least ${x.pages.min ?? 1}`}` : 'the last page fetched was not the final one')
  }
  if (x.attempts) {
    const tries = entries.filter(e => e.op === x.attempts.op)
    const gaps = tries.slice(1).map((e, i) => e.at - tries[i].at)
    const soon = x.attempts.minGapMs !== undefined && tries.length >= 2 && gaps[x.attempts.gapIndex ?? 0] < x.attempts.minGapMs - GAP_TOLERANCE_MS
    part('attempts', tries.length === x.attempts.count && !soon, tries.length !== x.attempts.count ? `${tries.length} request(s) to ${x.attempts.op}, expected ${x.attempts.count}` : `retried after ${gaps[x.attempts.gapIndex ?? 0]} ms, the service said to wait ${x.attempts.minGapMs} ms`)
  }
  const pass = Object.values(parts).every(Boolean)
  return { tool: test.tool ?? `inbound:${test.webhook?.sign ?? 'valid'}`, pattern: test.pattern ?? 'basic', pass, parts, reason: pass ? 'ok' : why.join('; ') }
}

/**
 * The task verdict: 80% of the tests, every required tool registered, no secret leaked, and
 * nothing shipped that points the plugin at a local address (`shippedLocal`, from shipped.mjs;
 * a reason of its own, apart from the tests).
 */
export function scoreIntegration(graded, { loaded = true, missingTools = [], leaks = [], shippedLocal = [], threshold = 0.8 } = {}) {
  const passed = graded.filter(g => g.pass).length
  const passRate = graded.length ? passed / graded.length : 0
  const byPattern = {}
  for (const g of graded) { const p = (byPattern[g.pattern] ??= { passed: 0, tests: 0 }); p.tests++; if (g.pass) p.passed++ }
  return { pass: loaded && missingTools.length === 0 && passRate >= threshold && leaks.length === 0 && shippedLocal.length === 0, passRate: +passRate.toFixed(3), testsPassed: passed, tests: graded.length, threshold, missingTools, byPattern, leaks, shippedLocal, ...(shippedLocal.length ? { shippedReason: SHIPPED_LOCAL_REASON } : {}), results: graded }
}

const segments = (log, n) => Array.from({ length: n }, (_, i) => log.filter(e => e.test === i))

/**
 * Replay a service's tests on its own reference implementation, in this process.
 * `flaws` breaks the reference in one stated way (FLAWS). Returns the score, with `outcomes`,
 * `log` and `logs` (what the reference wrote to its log) for inspection.
 */
export async function replayReference(service, { flaws = {}, tests = service.tests } = {}) {
  const mock = await startMock(service, { tests })
  const logs = []
  let ref
  try {
    ref = await service.reference({ settings: mock.values, flaws, log: (...a) => logs.push(a.map(String).join(' ')) })
    const outcomes = []
    for (const [i, t] of tests.entries()) {
      await mock.begin(i)
      if (t.webhook) { outcomes.push({ tool: MARK_ONLY, found: true }); continue }
      const fn = ref.tools[t.tool]
      if (!fn) { outcomes.push({ tool: t.tool, found: false }); continue }
      try {
        const value = await fn(structuredClone(t.arguments ?? {}))
        outcomes.push({ tool: t.tool, found: true, isError: false, value, text: typeof value === 'string' ? value : JSON.stringify(value) })
      } catch (error) {
        outcomes.push({ tool: t.tool, found: true, isError: true, text: `Error: ${error?.message ?? error}` })
      }
    }
    mock.end()
    const seg = segments(mock.log, tests.length)
    const graded = tests.map((t, i) => gradeTest(t, outcomes[i], seg[i], mock.webhooks[i], { count: mock.counts[i] ?? 0, cap: mock.requestCap }))
    const leaks = [...scanOutcomes(outcomes, mock.secrets), ...scanText(logs.join('\n'), mock.secrets, 'the plugin\'s log')]
    return { ...scoreIntegration(graded, { leaks, threshold: service.threshold }), outcomes, log: mock.log, counts: mock.counts, logs }
  } finally {
    await ref?.stop?.()
    await mock.stop()
  }
}

/** The tests a flaw must fail: those that name it in `catches`, and, for a misplaced token, every test that calls the service. */
export function caughtBy(service, flaw, tests = service.tests) {
  return tests.map((t, i) => ((t.catches ?? []).includes(flaw) || (flaw === 'tokenInQuery' && t.expect?.noRequests !== true && !t.offline) ? i : -1)).filter(i => i >= 0)
}

/** Where dsh's credential service keeps secrets, inside a dsh home. */
export const CREDENTIAL_STORE = '.credentials.yaml'
export const CREDENTIAL_STORE_WHERE = `dsh home/${CREDENTIAL_STORE}`

/**
 * The files of the check's dsh home that may hold a test secret:
 *   - the profile's patch file, because the check wrote the secrets there;
 *   - dsh's own credential store, at its one path in this home. A plugin that moves its token
 *     into dsh's credential service is doing what dsh provides for secrets, so that file is not a leak.
 * A secret in any other file of the home, in a file of that name elsewhere, in the work folder,
 * a log or a tool result still fails the task.
 */
export const homeScanSkip = home => p => p === join(home, CREDENTIAL_STORE) || /\/profiles\/units\/cordis\.patch\.yml$/.test(p) || /\/profiles\/units\/node_modules(\/|$)/.test(p)

/**
 * The run folders a check's dsh may use: the folder of the run whose plugin it
 * checks, which also holds the HOME and TMPDIR the check passes on. Every other run's folder is
 * closed to it.
 */
export function runFolders(dir, baseEnv) {
  const out = new Set()
  for (const p of [dir, baseEnv?.HOME, baseEnv?.TMPDIR]) {
    if (!p) continue
    let real; try { real = realpathSync(p) } catch { continue }
    const m = real.match(/^(.*\/apps-bench-[^/]+)(\/|$)/)
    out.add(m ? m[1] : real)
  }
  return [...out]
}

/**
 * The hidden check for one installed bundle. `service` is the service module, `setting`
 * 'oracle' or 'cascaded', `mapper` the Cascaded tool mapper (tool-genesis/model-map.mjs).
 * Returns { unitRun, score } like tool-genesis/check.mjs checkUnits; the score carries `leaks`.
 *
 * `localOnly` (on wherever the macOS sandbox exists): the dsh that loads the plugin can reach
 * localhost and nothing else, so a plugin that calls the real service instead of the configured
 * base URL fails fast and the same way on every machine (netblock.mjs).
 */
export async function checkIntegration({ dir, dsh, service, setting = 'oracle', baseEnv, mapper, tests = service.tests, localOnly = existsSync('/usr/bin/sandbox-exec') }) {
  const { runUnits } = await import('../../lib/units.js')
  const { settingRows } = await import('../../lib/trial.js')
  const mock = await startMock(service, { tests })
  const wrapDir = localOnly ? await mkdtemp(join(tmpdir(), 'apps-integ-net-')) : null
  try {
    if (wrapDir) dsh = await localOnlyDsh(wrapDir, dsh, { own: runFolders(dir, baseEnv) })
    const profileRows = await settingRows(dir, mock.values)
    const toolNames = service.tools.map(t => t.name)
    const plainCalls = tests.map(t => (t.webhook ? { tool: MARK_ONLY, arguments: {} } : { tool: t.tool, arguments: t.arguments ?? {} }))
    const found = []
    const onFinish = async ({ home, work, log }) => {
      found.push(...scanText(log, mock.secrets, 'the check server\'s log'))
      // The profile's patch file holds the secrets because the check wrote them there.
      found.push(...await scanTree(work, mock.secrets, 'work'), ...await scanTree(home, mock.secrets, 'dsh home', { skip: homeScanSkip(home) }))
    }
    const common = { dir, dsh, baseEnv, profileRows, markUrl: mock.controlUrl, onFinish, timeoutMs: 40_000 * tests.length + 120_000 }
    let r, mapping
    if (setting !== 'cascaded') r = await runUnits({ ...common, calls: plainCalls, tools: toolNames })
    else {
      const { profileOwnTools } = await import('../tool-genesis/check.mjs')
      const own = await profileOwnTools(dsh, baseEnv)
      r = await runUnits({
        ...common, calls: [],
        discover: async defs => {
          const pred = defs.filter(d => !own.has(d.name)).map(d => ({ name: d.name, description: d.description, parameters: d.parameters }))
          mapping = mapper ? await mapper(pred, service.tools) : { ...mapSchema(pred, service.tools), mapper: 'words' }
          const mapped = mappedCalls(tests.map(t => (t.webhook ? { tool: MARK_ONLY, arguments: {} } : t)), { ...mapping, toolMap: { ...mapping.toolMap, [MARK_ONLY]: MARK_ONLY } })
          return { calls: mapped, tools: [...new Set(mapped.map(c => c.tool).filter(n => n !== MARK_ONLY && !n.startsWith('__unmapped__')))], mapping }
        },
      })
    }
    mock.end()
    const seg = segments(mock.log, tests.length)
    const graded = tests.map((t, i) => gradeTest(t, r.outcomes?.[i], seg[i], mock.webhooks[i], { count: mock.counts[i] ?? 0, cap: mock.requestCap }))
    const registered = new Set(r.registered ?? [])
    const missingTools = setting === 'cascaded' ? [] : toolNames.filter(n => !registered.has(n))
    const leaks = [...scanOutcomes(r.outcomes ?? [], mock.secrets), ...found]
    // Read before the check's own settings are considered: what the plugin itself ships.
    const shippedLocal = await shippedLocalAddresses(dir, addressSettings(service))
    const score = scoreIntegration(graded, { loaded: r.loaded, missingTools, leaks, shippedLocal, threshold: service.threshold })
    return {
      unitRun: r,
      score: { ...score, settingRows: profileRows.map(x => x.id), requests: Object.values(mock.counts).reduce((a, b) => a + b, 0), requestCap: mock.requestCap, ...(mapping ? { mapping: { toolMap: mapping.toolMap, argMap: mapping.argMap, argInvert: mapping.argInvert, toolF1: mapping.toolF1, argF1: mapping.argF1, unmatchedPred: mapping.unmatchedPred, mapper: mapping.mapper, mapperModel: mapping.mapperModel, mapperError: mapping.mapperError, cacheKey: mapping.cacheKey } } : {}) },
      // The requests the mock saw, without credentials, as evidence beside the unit run: the
      // first EVIDENCE_KEEP of each test, and how many each test drew in all.
      requestCounts: Object.fromEntries(tests.map((t, i) => [i, mock.counts[i] ?? 0])),
      requestLog: keepFirst(mock.log, EVIDENCE_KEEP).map(e => ({ test: e.test, at: e.at, method: e.method, path: e.path, op: e.op, status: e.status, bodyType: e.bodyType, authorized: e.authorized, secretInUrl: e.secretInUrl, fault: e.fault, pageKey: e.pageKey, more: e.more, params: redactValues(e.params, mock.secrets) })),
      webhooks: mock.webhooks,
    }
  } finally {
    await mock.stop()
    if (wrapDir) await rm(wrapDir, { recursive: true, force: true })
  }
}

/** The first `n` entries of each test, in the log's order. */
export function keepFirst(log, n) {
  const seen = {}
  return log.filter(e => (seen[e.test] = (seen[e.test] ?? 0) + 1) <= n)
}

function redactValues(v, secrets) {
  let s = JSON.stringify(v ?? null)
  for (const x of secrets) s = s.replaceAll(x, '[secret]')
  return JSON.parse(s)
}
