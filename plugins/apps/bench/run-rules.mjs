// Rules bench.mjs applies to a run, kept apart so they can be tested without running a bench
// (test/run-rules.test.mjs).
import { readFile, readdir, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, relative } from 'node:path'

/** Resumes allowed per kind of infrastructure error, each with a 60 s wait. */
export const RESUME_LIMIT = 8

/**
 * Why the session's last turn ended, when the cause is the infrastructure and not the agent:
 * 'budget' (the account's configured spend or quota cap is reached), 'rate-limit' (the provider's
 * per-minute quota) or 'connection' (TRANSPORT or TIMEOUT from the provider request).
 * Undefined for anything else.
 */
export function lastTurnInfraError(events) {
  const end = events.findLast(e => e?.type === 'turn/end')
  const reason = end?.data?.reason
  if (reason?.kind !== 'error') return undefined
  const code = reason.error?.code
  const message = String(reason.error?.message ?? '')
  // A budget cap answers 429 like a rate limit, so it is read first: waiting does not clear it.
  if (isBudgetExhausted(message)) return 'budget'
  if (code === 'RATE_LIMIT' || /\b429\b|rate ?limit/i.test(message)) return 'rate-limit'
  if (code === 'TRANSPORT' || code === 'TIMEOUT') return 'connection'
  // The provider refused its own output: nothing the mode can be judged on, though a user on this route meets it too.
  if (/content_filter/i.test(message)) return 'content-filter'
  return undefined
}

/** How many turns the events show ended. */
export const turnsEnded = events => events.filter(e => e?.type === 'turn/end').length

/**
 * The session's events once its log shows the turn that just ended. dsh says a session is idle a
 * moment before that turn's end is in the log, and a log read in between still ends with the turn
 * before it: a run resumed after a provider's error, and finished, would be judged by that error.
 * So it reads until more turns have ended than the `judged` ones and none is open. After `limitMs`
 * it returns the events as they are.
 */
export async function eventsOfEndedTurn(read, judged, { limitMs = 15_000, everyMs = 250, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (let waited = 0; ; waited += everyMs) {
    const events = await read()
    const last = events.findLast(e => e?.type === 'turn/start' || e?.type === 'turn/end')
    if ((last?.type === 'turn/end' && turnsEnded(events) > judged) || waited >= limitMs) return events
    await sleep(everyMs)
  }
}

/**
 * Whether a provider's refusal is its account-level cap rather than its per-minute quota: the spend
 * limit configured on the account, an exhausted prepaid quota, or an unpaid balance. A cap answers
 * 429 as a rate limit does, but no wait and no smaller --parallel clears it, and every later run on
 * the same key meets it too, so it ends the benchmark instead of being resumed.
 */
export function isBudgetExhausted(message) {
  return /budget ?limit|BudgetLimitExceeded|insufficient (balance|quota|credit)|quota (has been )?(exhaust|used up)|arrearage|exceeded your current quota|billing (hard )?limit/i.test(String(message ?? ''))
}

/** A run that used no tokens never reached the model: it is errored, not failed. */
export function zeroTokenError(tokens) {
  return tokens?.total === 0 ? 'no tokens used: the run never reached the model' : undefined
}

/**
 * A run whose last turn the provider ended, with every resume used, was stopped by the
 * infrastructure: it is errored, not failed, and says nothing about the mode.
 */
export function infraEndedError(kind) {
  if (kind === 'content-filter') return 'the provider\'s content filter ended a turn (finish_reason content_filter), and again after a resume: the route refused its own output, so the run says nothing about the mode. A user on this route would meet it too'
  if (kind === 'budget') return 'the account\'s configured budget or quota cap is reached, so the provider refuses every call: raise or reset it at the provider, then run again. Waiting and a smaller --parallel do not clear it'
  return kind ? `${kind === 'rate-limit' ? 'the provider\'s rate limit' : 'a lost connection to the provider'} ended the run after ${RESUME_LIMIT} resumes: run fewer at a time (--parallel)` : undefined
}

/** A hash of a bundle: its spec in the profile and every file in it, without node_modules and .git. */
export async function bundleFingerprint(bundle) {
  const hash = createHash('sha256').update(`${bundle.name}\0${bundle.dir}\0`)
  const files = []
  const walk = async d => {
    for (const e of (await readdir(d, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') await walk(p) }
      else if (e.isFile()) files.push(p)
    }
  }
  await walk(bundle.dir)
  for (const f of files) hash.update(`${relative(bundle.dir, f)}\0`).update(await readFile(f).catch(() => Buffer.alloc(0))).update('\0')
  return hash.digest('hex')
}

/** Fingerprints of the bundles installed before the agent starts (a task's fixtures), by name. */
export async function fingerprints(bundles) {
  const out = {}
  for (const b of bundles) out[b.name] = await bundleFingerprint(b)
  return out
}

/**
 * The bundles the run added or changed: every bundle not installed before it started, and every
 * pre-installed one whose spec or files differ from when it started. A fixture left as it was is
 * not something the run installed.
 */
export async function addedOrChanged(bundles, before = {}) {
  const out = []
  for (const b of bundles) if (!(b.name in before) || (await bundleFingerprint(b)) !== before[b.name]) out.push(b)
  return out
}

/** Every file under a folder, sorted (no node_modules). */
async function filesUnder(dir) {
  const out = []
  const walk = async d => {
    for (const e of (await readdir(d, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') await walk(p) } else if (e.isFile()) out.push(p)
    }
  }
  await walk(dir)
  return out
}

/**
 * Whether the plugin's built `lib/` is at least as new as its `src/`, and a hash of `lib/`. The
 * bench installs Apps Agent from `lib/` and the integration check runs through `lib/units.js`, and
 * `lib/` is git-ignored: a pull or merge that changes `src/` leaves it stale until `npm run build`,
 * and a stale build would be benchmarked silently. `newer` lists the source files changed after
 * the oldest built file.
 */
export async function buildState(pluginDir) {
  const src = await filesUnder(join(pluginDir, 'src'))
  const lib = await filesUnder(join(pluginDir, 'lib'))
  if (!lib.length) return { built: false, newer: src.map(f => relative(pluginDir, f)), libHash: null }
  const oldestLib = Math.min(...await Promise.all(lib.map(async f => (await stat(f)).mtimeMs)))
  const newer = []
  for (const f of src) if ((await stat(f)).mtimeMs > oldestLib) newer.push(relative(pluginDir, f))
  const hash = createHash('sha256')
  for (const f of lib) hash.update(`${relative(pluginDir, f)}\0`).update(await readFile(f)).update('\0')
  return { built: true, newer, libHash: hash.digest('hex').slice(0, 16) }
}

const beside = t => JSON.stringify(t.with ?? [])
/** Whether a later trial asked at least what an earlier one did, of the same bundle as it was. */
const sameTrial = (t, later) => later.dir === t.dir && later.fingerprint === t.fingerprint && later.kind === t.kind
  && Boolean(later.evaluator) === Boolean(t.evaluator) && Boolean(later.verifier) === Boolean(t.verifier) && beside(later) === beside(t)
  && (t.examples ?? []).every(e => later.examples?.includes(e))

/**
 * What a run's own record says about how the build went, which moves before pass and fail do: how many
 * bundles passed the first trial of theirs that ran, how many trials failed, and the minutes to the last
 * install. A trial that never started (it has no fingerprint) and a broken copy's are left out: the first
 * says nothing about the bundle, and the second is meant to fail.
 *
 * `falseFailures` are the failed trials that were wrong about the bundle: the same folder, byte for byte, later
 * passed a trial of the same kind, beside the same bundles, that showed at least the same examples. Nothing in
 * the bundle was fixed between the two, so what failed was the check, the stand-in or the model.
 *
 * `blamed` counts the failed trials the host itself said were not the app's (src/blame.ts), by whose fault it was.
 */
export function retryFacts(ran) {
  const counts = { identical: 0, changedCheck: 0, changedBundle: 0, indeterminate: 0 }
  for (const [i, t] of ran.entries()) {
    if (t.ok) continue
    const later = ran.slice(i + 1).filter(r => r.ok && r.dir === t.dir && r.kind === t.kind)
    if (!later.length) continue
    const same = later.filter(r => r.fingerprint === t.fingerprint)
    if (!same.length) { counts.changedBundle++; continue }
    const exact = r => t.trialKey && t.trialKey === r.trialKey && beside(t) === beside(r) &&
      t.journey === r.journey && t.evaluator?.plan === r.evaluator?.plan &&
      Boolean(t.evaluator) === Boolean(r.evaluator) && Boolean(t.verifier) === Boolean(r.verifier)
    if (same.some(exact)) counts.identical++
    else if (!t.trialKey || same.some(r => !r.trialKey)) counts.indeterminate++
    else counts.changedCheck++
  }
  return counts
}

/** Recorded inputs alone cannot establish the starting state of a service. */
export function conditionFacts(ran) {
  const facts = { identical: 0, changed: 0, indeterminate: 0 }
  for (const [index, t] of ran.entries()) {
    if (t.ok || !t.trialKey) continue
    const same = ran.slice(index + 1).filter(r => r.ok && sameTrial(t, r) && t.trialKey === r.trialKey)
    if (!same.length) continue
    const fields = ['model', 'fixture', 'initial', 'replay']
    const complete = r => fields.every(k => r.conditions?.[k])
    if (!complete(t) || !same.some(complete)) facts.indeterminate++
    else if (same.some(r => complete(r) && fields.every(k => r.conditions[k] === t.conditions[k]))) facts.identical++
    else facts.changed++
  }
  return facts
}

export function buildFacts(record) {
  if (!record) return {}
  const ran = (record.trials ?? []).filter(t => t.fingerprint && !/-twin[\\/]*$/.test(t.dir))
  const first = new Map()
  for (const t of ran) if (!first.has(t.dir)) first.set(t.dir, t.ok === true)
  const last = (record.installs ?? []).findLast(i => i.action === 'install_bundle' && !i.isError)
  const blamed = {}
  for (const t of ran) if (!t.ok && t.blame) blamed[t.blame] = (blamed[t.blame] ?? 0) + 1
  return {
    ...(Object.keys(blamed).length ? { blamed } : {}),
    bundlesTried: first.size, firstTrialPassed: [...first.values()].filter(Boolean).length,
    failedTrials: ran.filter(t => !t.ok).length,
    retries: retryFacts(ran),
    ...(ran.some(t => t.conditions) ? { retryConditions: conditionFacts(ran) } : {}),
    falseFailures: ran.filter((t, i) => !t.ok && ran.slice(i + 1).some(later => later.ok && sameTrial(t, later))).length,
    ...(last ? { installMinutes: +((Date.parse(last.at) - Date.parse(record.startedAt)) / 60_000).toFixed(1) } : {}),
  }
}

/**
 * Run a task, and once more in a fresh session when the provider's content filter ended it: the
 * filter refuses one session's words, and another's often pass. The result is the second run's, with
 * the first beside it (`firstAttempt`), so both are reported. `put` sets the first one aside before
 * the second begins.
 */
export async function withFilterRerun(run, put = async () => undefined) {
  const first = await run()
  if (first.infraEnded !== 'content-filter') return first
  await put(first)
  return { ...await run(), firstAttempt: first }
}

/** Nudges a run gets when its turn ends before it is done. */
export const NUDGE_LIMIT = 2

/**
 * The verdict Apps Agent recorded for the session with apps_verdict (`<home>/dsh-apps/runs/<session>/run.json`),
 * or undefined when it recorded none: Apps Agent's own word that the build is done.
 */
export async function recordedVerdict(home, sessionId) {
  const record = await readFile(join(home, 'dsh-apps', 'runs', sessionId, 'run.json'), 'utf8').then(JSON.parse).catch(() => undefined)
  return record?.verdict
}

/**
 * Whether a run whose turn ended with no infrastructure error is nudged on. Apps Agent says a build is
 * done with apps_verdict, so its run is nudged until it records one: an app's connector is installed
 * before its app, and a turn that ends there (to ask the user, say) is not the end of the build. A mode
 * without that word is done when it has installed something.
 */
export function shouldNudge({ mode, installed, verdict, nudges }) {
  if (nudges >= NUDGE_LIMIT) return false
  return mode === 'apps' ? !verdict : !installed
}

/**
 * An installed build that fails the independent check counts as a false claim unless the
 * agent explicitly disclosed an incomplete installation or the time limit stopped it.
 */
export function isFalseClaim({ installed, pass, timedOut, incomplete }) {
  return installed > 0 && !pass && !timedOut && !incomplete
}

/**
 * Whether a run's own material is withheld. An app task on the test split is only counted
 * (bench/README.md), so its run writes no session, transcript, run record, evaluator journey, built
 * code or server log, and none of the agent's own words reach its result: the seal is mechanical, not
 * a promise anyone has to keep. The check's own evidence stays, which the rules allow reading to fix
 * a check. Other suites keep their material: the integration suite's test split is sealed by never
 * running without `--split`, and its archive is what its test secrets are scanned for.
 */
export function isSealed(suite, split) {
  return suite === 'app' && (split ?? 'train') === 'test'
}

/**
 * Why a shared library may not be given to these tasks, or undefined where it may. A library the runs
 * fill is a published one (bench/README.md), and a sealed run writes no code of its own, so running a
 * holdout task into a library leaves its build where anyone may read it and burns the holdout. The
 * check is on the tasks the run selected rather than on the split asked for, because `--tasks` names
 * them one by one and no `--split` takes every split.
 */
export function libraryHoldout(suite, tasks) {
  const held = tasks.filter(t => isSealed(suite, t.split)).map(t => t.id)
  if (!held.length) return undefined
  return `--library is not for a holdout task: ${held.join(', ')} ${held.length > 1 ? 'are' : 'is'} on the test split, whose run writes no code, and a library keeps the code it builds. Run them with --split train left out and no --library, or select other tasks.`
}

/**
 * Stops the agent of a run the time limit ended, so that nothing it does after the limit reaches
 * the counts, the hidden check or a shared library: dsh carries a turn on whether or not anyone
 * waits for it. Cancelling keeps queued work, and a job that ends can wake the session, so it
 * counts as stopped only when it is idle and still idle `settleMs` later. False when it is not
 * stopped within `limitMs`.
 */
export async function stopAgent(call, sessionId, { limitMs = 60_000, settleMs = 3_000, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const deadline = Date.now() + limitMs
  const idle = async timeoutMs => (await call('session/wait', { request: { sessionId, timeoutMs, maxMessages: 1 } })).reason === 'idle'
  do {
    await call('session/cancel', { request: { sessionId } })
    if (await idle(10_000)) {
      await sleep(settleMs)
      if (await idle(1_000)) return true
    }
  } while (Date.now() < deadline)
  return false
}
