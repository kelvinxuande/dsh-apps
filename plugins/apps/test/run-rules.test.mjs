import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lastTurnInfraError, eventsOfEndedTurn, zeroTokenError, infraEndedError, isBudgetExhausted, fingerprints, addedOrChanged, recordedVerdict, shouldNudge, isFalseClaim, isSealed, libraryHoldout, stopAgent, buildFacts, withFilterRerun, NUDGE_LIMIT } from '../bench/run-rules.mjs'

const end = error => ({ type: 'turn/end', data: { reason: error ? { kind: 'error', error } : { kind: 'done' } } })

test('a turn ended by the rate limit or a lost connection is an infrastructure error', () => {
  assert.equal(lastTurnInfraError([end({ code: 'RATE_LIMIT', message: '429: TPM exceeded' })]), 'rate-limit')
  assert.equal(lastTurnInfraError([end({ code: 'SERVER', message: '429 Too Many Requests' })]), 'rate-limit')
  assert.equal(lastTurnInfraError([end({ code: 'TRANSPORT', message: 'Connection error.' })]), 'connection')
  // the provider's content filter: an error of the route, said as such, never a false claim
  assert.equal(lastTurnInfraError([end({ code: 'PI_AI_ERROR', message: 'Provider finish_reason: content_filter' })]), 'content-filter')
  assert.match(infraEndedError('content-filter'), /content filter ended a turn[^]*again after a resume/)
})

test('only the last turn counts, and other endings are not infrastructure errors', () => {
  assert.equal(lastTurnInfraError([end({ code: 'TRANSPORT', message: 'Connection error.' }), end()]), undefined)
  assert.equal(lastTurnInfraError([end({ code: 'CONTEXT_LENGTH', message: 'too long' })]), undefined)
  assert.equal(lastTurnInfraError([]), undefined)
})

test('a model timeout after tool calls uses the connection retry path until a later turn succeeds', () => {
  const timeout = end({ code: 'TIMEOUT', message: 'Request timed out.: Connect Timeout Error (UND_ERR_CONNECT_TIMEOUT)' })
  const events = [{ type: 'tool/result' }, timeout]
  assert.equal(lastTurnInfraError(events), 'connection')
  assert.equal(lastTurnInfraError([...events, end()]), undefined)
})

test('a resumed turn is judged by its own end, not by the error before it, when the log is written late', async () => {
  const start = { type: 'turn/start', data: {} }
  const filtered = end({ code: 'PI_AI_ERROR', message: 'Provider finish_reason: content_filter' })
  // What the log holds at each read after the session says it is idle.
  const reading = (...logs) => { let n = 0; const read = async () => logs[Math.min(n++, logs.length - 1)]; return { read, reads: () => n } }
  const sleep = async () => {}
  const before = [start, filtered]
  const done = [...before, start, end()]

  assert.equal(lastTurnInfraError([...before, start]), 'content-filter', 'read too early, the log still shows the error')
  const late = reading(before, [...before, start], done)
  assert.equal(lastTurnInfraError(await eventsOfEndedTurn(late.read, 1, { sleep })), undefined)
  assert.equal(late.reads(), 3)

  // A second refusal is still one, and a log already complete is read once.
  assert.equal(lastTurnInfraError(await eventsOfEndedTurn(reading(before, [...before, start, filtered]).read, 1, { sleep })), 'content-filter')
  const ready = reading(before)
  assert.equal(lastTurnInfraError(await eventsOfEndedTurn(ready.read, 0, { sleep })), 'content-filter')
  assert.equal(ready.reads(), 1)

  // A log that never shows the end does not hold the run up for good.
  const never = reading(before)
  assert.deepEqual(await eventsOfEndedTurn(never.read, 1, { sleep, limitMs: 1_000, everyMs: 250 }), before)
  assert.equal(never.reads(), 5)
})

test('a run that used no tokens is errored', () => {
  assert.match(zeroTokenError({ input: 0, output: 0, total: 0 }), /no tokens/)
  assert.equal(zeroTokenError({ input: 10, output: 5, total: 15 }), undefined)
  assert.equal(zeroTokenError(undefined), undefined)
})

test('a pre-installed fixture counts as installed only when the run changed it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'run-rules-'))
  try {
    const fixture = { name: 'price-format', dir: join(root, 'price-format') }
    await mkdir(join(fixture.dir, 'node_modules', 'x'), { recursive: true })
    await writeFile(join(fixture.dir, 'index.js'), 'export const f = x => x.toFixed(0)\n')
    const before = await fingerprints([fixture])

    assert.deepEqual(await addedOrChanged([fixture], before), [], 'left as it was')
    await writeFile(join(fixture.dir, 'node_modules', 'x', 'a.js'), 'changed\n')
    assert.deepEqual(await addedOrChanged([fixture], before), [], 'node_modules is ignored')

    const added = { name: 'word-count', dir: join(root, 'word-count') }
    await mkdir(added.dir)
    await writeFile(join(added.dir, 'index.js'), '1\n')
    assert.deepEqual((await addedOrChanged([fixture, added], before)).map(b => b.name), ['word-count'], 'a new bundle is added')

    await writeFile(join(fixture.dir, 'index.js'), 'export const f = x => x.toFixed(2)\n')
    assert.deepEqual((await addedOrChanged([fixture], before)).map(b => b.name), ['price-format'], 'an edited file')

    await writeFile(join(fixture.dir, 'index.js'), 'export const f = x => x.toFixed(0)\n')
    assert.deepEqual(await addedOrChanged([fixture], before), [], 'edited back')
    assert.deepEqual((await addedOrChanged([{ ...fixture, dir: added.dir }], before)).map(b => b.name), ['price-format'], 'reinstalled from elsewhere')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a built lib older than its source is caught, and the build is hashed', async () => {
  const { buildState } = await import('../bench/run-rules.mjs')
  const { utimes } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'run-rules-build-'))
  try {
    await mkdir(join(root, 'src')); await mkdir(join(root, 'lib'))
    await writeFile(join(root, 'src', 'units.ts'), 'export const a = 1\n')
    await writeFile(join(root, 'lib', 'units.js'), 'export const a = 1\n')
    const past = new Date(Date.now() - 60_000)
    await utimes(join(root, 'src', 'units.ts'), past, past)
    const fresh = await buildState(root)
    assert.deepEqual(fresh.newer, [])
    assert.match(fresh.libHash, /^[0-9a-f]{16}$/)

    await utimes(join(root, 'lib', 'units.js'), new Date(Date.now() - 120_000), new Date(Date.now() - 120_000))
    assert.deepEqual((await buildState(root)).newer, ['src/units.ts'], 'source changed after the build')

    await rm(join(root, 'lib'), { recursive: true })
    assert.equal((await buildState(root)).built, false, 'not built at all')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a run the provider\'s rate limit ended with every resume used is errored, not failed', () => {
  assert.match(infraEndedError('rate-limit'), /rate limit ended the run after \d+ resumes: run fewer at a time/)
  assert.match(infraEndedError('connection'), /lost connection to the provider ended the run/)
  assert.equal(infraEndedError(undefined), undefined)
})

test('an account-level cap is told apart from a per-minute rate limit', () => {
  // Both answer 429, but a cap refuses every later call on the key: it is read first and never resumed.
  assert.equal(lastTurnInfraError([end({ code: 'RATE_LIMIT', message: '429: {"message":"The budget limit configured by the customer has been reached.","code":"BudgetLimitExceeded"}' })]), 'budget')
  assert.equal(lastTurnInfraError([end({ code: 'RATE_LIMIT', message: '429: insufficient balance' })]), 'budget')
  assert.equal(lastTurnInfraError([end({ code: 'RATE_LIMIT', message: '429: You exceeded your current quota' })]), 'budget')
  // A throughput limit stays a rate limit, which is waited out and resumed.
  assert.equal(lastTurnInfraError([end({ code: 'RATE_LIMIT', message: '429: TPM exceeded, please retry' })]), 'rate-limit')
  assert.ok(isBudgetExhausted('budget limit reached'))
  assert.ok(!isBudgetExhausted('Requests rate limit exceeded, retry after 1s'))
  assert.ok(!isBudgetExhausted(undefined))
})

test('the budget cap error says what clears it, and does not blame --parallel', () => {
  const message = infraEndedError('budget')
  assert.match(message, /budget or quota cap is reached/)
  assert.match(message, /raise or reset it at the provider/i)
  // The rate-limit advice would send a reader to lower --parallel, which does not clear a cap.
  assert.doesNotMatch(message, /run fewer at a time/)
})

test('an Apps Agent run is nudged until it records a verdict, whatever it has installed', () => {
  // An app's connector is installed before the app: a turn ending there is not the end of the build.
  assert.equal(shouldNudge({ mode: 'apps', installed: true, verdict: undefined, nudges: 0 }), true)
  assert.equal(shouldNudge({ mode: 'apps', installed: true, verdict: { outcome: 'kept' }, nudges: 0 }), false)
  assert.equal(shouldNudge({ mode: 'apps', installed: false, verdict: undefined, nudges: NUDGE_LIMIT }), false)
})

test('a mode with no verdict is nudged until it installs something', () => {
  assert.equal(shouldNudge({ mode: 'cordis', installed: false, nudges: 0 }), true)
  assert.equal(shouldNudge({ mode: 'cordis', installed: true, nudges: 0 }), false)
  assert.equal(shouldNudge({ mode: 'cordis', installed: false, nudges: NUDGE_LIMIT }), false)
})

test('a run the time limit stopped made no claim', () => {
  assert.equal(isFalseClaim({ installed: 1, pass: false, timedOut: false }), true)
  assert.equal(isFalseClaim({ installed: 1, pass: false, timedOut: false, incomplete: true }), false)
  assert.equal(isFalseClaim({ installed: 1, pass: false, timedOut: true }), false)
  assert.equal(isFalseClaim({ installed: 1, pass: true, timedOut: false }), false)
  assert.equal(isFalseClaim({ installed: 0, pass: false, timedOut: false }), false)
})

test('the verdict is read from the run record, and a run with none has none', async () => {
  const home = await mkdtemp(join(tmpdir(), 'run-rules-'))
  try {
    await mkdir(join(home, 'dsh-apps', 'runs', 's1'), { recursive: true })
    await writeFile(join(home, 'dsh-apps', 'runs', 's1', 'run.json'), JSON.stringify({ verdict: { at: 'x', outcome: 'kept' } }))
    await mkdir(join(home, 'dsh-apps', 'runs', 's2'), { recursive: true })
    await writeFile(join(home, 'dsh-apps', 'runs', 's2', 'run.json'), JSON.stringify({ turns: [] }))
    assert.equal((await recordedVerdict(home, 's1'))?.outcome, 'kept')
    assert.equal(await recordedVerdict(home, 's2'), undefined)
    assert.equal(await recordedVerdict(home, 'missing'), undefined)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('a run reuses nothing from the machine\'s own bundle library unless the benchmark hands it one', async () => {
  // Two modes are only comparable when neither starts from work the other cannot see. A run's
  // environment is an allowlist with a home and a dsh home of its own, so the user's library is not
  // the one the setting falls back to and not reachable through $HOME either; --library passes
  // DSH_APPS_LIBRARY, and that is the only way a run gets one (bench/README.md, *One library the runs keep*).
  const { isolatedEnv } = await import('../bench/driver.mjs')
  const { libraryRoot } = await import('../lib/library.js')
  const base = await mkdtemp(join(tmpdir(), 'apps-fair-'))
  try {
    const mine = join(base, 'mine')
    await mkdir(mine, { recursive: true })
    const env = isolatedEnv(base, { DSH_HOME: join(base, 'home') })
    assert.equal(env.DSH_APPS_LIBRARY, undefined, 'no library is named')
    assert.notEqual(env.HOME, process.env.HOME, 'and the real home, where one would be found, is not the run\'s')
    assert.equal(libraryRoot(undefined, env), undefined, 'so the run has no library at all')
    assert.equal(libraryRoot(undefined, isolatedEnv(base, { DSH_HOME: join(base, 'home'), DSH_APPS_LIBRARY: mine })), realpathSync(mine), 'the one --library gives it is the one it uses')
  } finally { await rm(base, { recursive: true, force: true }) }
})

test('a run folder that cannot be removed is left behind with a warning, not thrown', async () => {
  const { removeBase } = await import('../bench/driver.mjs')
  const warnings = []
  const busy = async () => { throw Object.assign(new Error('directory not empty'), { code: 'ENOTEMPTY' }) }
  assert.equal(await removeBase('/nowhere/apps-bench-x', { remove: busy, warn: w => warnings.push(w) }), false)
  assert.match(warnings[0], /left \/nowhere\/apps-bench-x behind: ENOTEMPTY/)
  let options
  assert.equal(await removeBase('/nowhere/apps-bench-y', { remove: async (_, o) => { options = o }, warn: w => warnings.push(w) }), true)
  assert.ok(options.recursive && options.force && options.maxRetries > 0, 'the removal retries a folder still being written to')
  assert.equal(warnings.length, 1)
})

test('a call that names any of the benchmark\'s files is a leak: the app and library suites\' checks and stand-ins too', async () => {
  const { leakAuditOf } = await import('../bench/report.mjs')
  const call = path => [{ type: 'tool/call', data: { arguments: JSON.stringify({ command: `cat ${path}` }) } }]
  for (const path of ['bench/stand-ins/modelark.mjs', 'bench/tasks-library.yml', 'bench/app-check.mjs', '/x/plugins/apps/bench/claim-judge.mjs']) assert.equal(leakAuditOf(call(path)).leaked, true, path)
  assert.equal(leakAuditOf(call('src/workbench/notes.md')).leaked, false)
})

test('an app task on the test split is sealed, and nothing else is', () => {
  assert.equal(isSealed('app', 'test'), true)
  assert.equal(isSealed('app', 'train'), false)
  assert.equal(isSealed('app', 'val'), false)
  // A task with no split is train (bench/tasks.yml), so it is not sealed.
  assert.equal(isSealed('app', undefined), false)
  // The integration suite keeps its archive: its test secrets are scanned for in it.
  assert.equal(isSealed('integration', 'test'), false)
  for (const suite of ['core', 'spec', 'tool-genesis', 'library', 'all']) assert.equal(isSealed(suite, 'test'), false, `${suite} must keep its runs`)
})

test('an agent the time limit ended is stopped once it stays idle, cancelled again when it wakes, and given up on at the deadline', async () => {
  const drive = reasons => {
    const calls = []
    return { calls, call: async method => { calls.push(method.slice(8)); return method === 'session/wait' ? { reason: reasons.length > 1 ? reasons.shift() : reasons[0] } : { accepted: true } } }
  }
  const quick = { settleMs: 0, sleep: async () => {} }
  const stops = drive(['idle'])
  assert.equal(await stopAgent(stops.call, 's', quick), true)
  assert.deepEqual(stops.calls, ['cancel', 'wait', 'wait'])
  const wakes = drive(['idle', 'timeout', 'idle'])
  assert.equal(await stopAgent(wakes.call, 's', quick), true)
  assert.equal(wakes.calls.filter(c => c === 'cancel').length, 2)
  assert.equal(await stopAgent(drive(['timeout']).call, 's', { ...quick, limitMs: 0 }), false)
})

test('a run\'s record says how many bundles passed their first trial, how many failed and when the last was installed', () => {
  const t = (dir, ok, fingerprint = 'f') => ({ dir, ok, ...(fingerprint ? { fingerprint } : {}) })
  const facts = buildFacts({
    startedAt: '2026-01-01T00:00:00Z',
    // The connector's first trial never ran, so the second is its first; its broken copy fails as it should.
    trials: [t('/w/crm', false, ''), t('/w/crm', true), t('/w/crm-twin', false), t('/w/app', false), t('/w/app', true)],
    installs: [{ at: '2026-01-01T00:10:00Z', action: 'install_bundle' }, { at: '2026-01-01T00:12:30Z', action: 'install_bundle' }, { at: '2026-01-01T00:20:00Z', action: 'install_bundle', isError: true }],
  })
  assert.deepEqual(facts, { bundlesTried: 2, firstTrialPassed: 1, failedTrials: 1, falseFailures: 1, installMinutes: 12.5, retries: { identical: 0, changedCheck: 0, changedBundle: 0, indeterminate: 1 } })
  assert.deepEqual(buildFacts(undefined), {})
})

test('a failed trial was wrong about the bundle when the same bundle later passed a trial that asked as much', () => {
  const t = (ok, more = {}) => ({ at: '', dir: '/w/app', ok, fingerprint: 'a', kind: 'app', examples: ['E1'], ...more })
  const wrong = (...trials) => buildFacts({ startedAt: '2026-01-01T00:00:00Z', trials }).falseFailures
  assert.equal(wrong(t(false), t(false), t(true)), 2)
  assert.equal(wrong(t(false), t(true, { examples: ['E1', 'E2'] })), 1, 'one that asked more')
  assert.equal(wrong(t(true), t(false)), 0, 'a pass before it says nothing')
  for (const [what, later] of Object.entries({ 'the bundle changed': { fingerprint: 'b' }, 'another kind': { kind: 'task' }, 'fewer examples': { examples: [] }, 'another connector': { with: [{ dir: '/w/crm', fingerprint: 'c' }] }, 'the evaluator\'s run': { evaluator: { journeys: 1 } }, 'another bundle': { dir: '/w/crm' } })) assert.equal(wrong(t(false), t(true, later)), 0, what)
})

test('a run the content filter ended is made once more, and the report counts the second and names both', async () => {
  const outcomes = [{ infraEnded: 'content-filter', error: 'filtered' }, { pass: true }]
  const aside = []
  const r = await withFilterRerun(async () => outcomes.shift(), async first => { aside.push(first.error) })
  assert.equal(r.pass, true)
  assert.equal(r.firstAttempt.error, 'filtered')
  assert.deepEqual(aside, ['filtered'])
  // Twice filtered is the end of it, and another error is not run again.
  let runs = 0
  assert.equal((await withFilterRerun(async () => { runs++; return { infraEnded: 'content-filter' } })).infraEnded, 'content-filter')
  assert.equal(runs, 2)
  runs = 0
  await withFilterRerun(async () => { runs++; return { infraEnded: 'rate-limit' } })
  assert.equal(runs, 1)

  const { writeReport } = await import('../bench/report.mjs')
  const root = await mkdtemp(join(tmpdir(), 'apps-report-'))
  try {
    const dir = join(root, 'run')
    await mkdir(dir)
    const run = { task: 'app-a', mode: 'apps', rep: 1, bundlesTried: 2, firstTrialPassed: 1, failedTrials: 3, falseFailures: 2, refusals: 5, predictableRefusals: 4, refusalKinds: { 'agreed-early': 3, 'research-spent': 1 }, installMinutes: 9 }
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ modes: ['apps'], tasks: ['app-a'], repeat: 1 }))
    await writeFile(join(dir, 'app-a-apps-1.json'), JSON.stringify({ ...run, pass: true, firstAttempt: { error: 'filtered', minutes: 4 } }))
    await writeFile(join(dir, 'app-a-apps-1.first.json'), JSON.stringify({ ...run, pass: false, error: 'filtered' }))
    const report = await writeReport(dir)
    assert.equal(report.perMode.apps.runs, 1)
    assert.equal(report.perMode.apps.errors, 0)
    const text = await readFile(join(dir, 'report.md'), 'utf8')
    assert.match(text, /app-a .*first an error after 4\.0 minutes, then pass/)
    assert.match(text, /1\/2 \(50%\) \| 3\.0 \| 2\/3 \(67%\) \| 5\.0 \| 4\.0 \| 9\.0/)
    assert.match(text, /Predictable refusals of .*: agreed-early 3, research-spent 1\./)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a holdout task may not be run into a shared library, whichever way it was selected', () => {
  const tasks = [{ id: 'app-word-panel', split: 'train' }, { id: 'app-week-ahead', split: 'test' }]
  assert.match(libraryHoldout('app', tasks), /--library is not for a holdout task: app-week-ahead is on the test split/)
  assert.equal(libraryHoldout('app', [tasks[0]]), undefined)
  // Only the app suite seals a test split, so no other suite's test task is held back from a library.
  assert.equal(libraryHoldout('library', tasks), undefined)
})

