// The integration suite's check, checked (bench/integration/README.md, "Checking the check").
// Everything here runs in this process against the mock: no dsh, no model. The same check run
// through dsh on the fixtures in test/fixtures/integration/ is `node bench/integration/selfcheck.mjs
// slack-messaging --fixtures`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { gradeTest, looseMatch, matchRequest, scoreIntegration, replayReference } from '../bench/integration/check.mjs'
import { settingRows } from '../lib/trial.js'
import { startMock, matchPath } from '../bench/integration/mock.mjs'
import { scanText, scanTree, scanOutcomes, mask, serviceSecrets, maskText } from '../bench/integration/leaks.mjs'
import { loadServices, buildText, TASKS_FILE } from '../bench/integration/build.mjs'
import { verifyService, formatProblems, flawsFor } from '../bench/integration/verify.mjs'
import * as inboundExample from '../bench/integration/example-inbound.mjs'

const services = (await loadServices()).map(s => s.module)

test('service slugs are unique', () => {
  assert.ok(services.length >= 1, 'no service modules found')
  assert.equal(new Set(services.map(s => s.slug)).size, services.length)
})

// Format, the reference against its own tests, and each broken reference against the tests
// written for its flaw (bench/integration/verify.mjs). The inbound example is not a task, so the
// brief's size limits do not apply to it.
for (const [s, options] of [...services.map(s => [s, {}]), [inboundExample, { sizeLimits: false }]]) {
  test(`${s.slug}: sound format, the reference passes every test, each broken reference fails exactly its tests`, async () => {
    const v = await verifyService(s, options)
    assert.deepEqual(v.problems, [])
    assert.equal(v.reference.testsPassed, s.tests.length)
    for (const f of flawsFor(s)) assert.ok(f in v.flaws, f)
    assert.equal(v.flaws.logToken.taskPasses, false, 'a leak must fail the task whatever the tests say')
  })
}

test('the verifier reports a service whose tests do not catch a flaw, and a broken format', async () => {
  const blind = { ...inboundExample, tests: inboundExample.tests.map(t => ({ ...t, catches: undefined })) }
  assert.match((await verifyService(blind, { sizeLimits: false })).problems.join('\n'), /acceptForged: no test is written to catch it[\s\S]*acceptForged: fails test\(s\) 2, 3, 5/)
  assert.match(formatProblems({ ...inboundExample, settings: { token: { kind: 'secret', testValue: 'abc' }, baseUrl: { kind: 'url' } } }, { sizeLimits: false }).join('\n'), /testValue must be unmistakable/)
  assert.match(formatProblems(inboundExample).join('\n'), /5 tests: 20 to 40/)
})

test('tasks-integration.yml is current', async () => {
  assert.equal(await readFile(TASKS_FILE, 'utf8'), await buildText(), 'run node bench/integration/build.mjs')
})

test('the fixtures are the good plugin and one broken plugin per flaw', () => {
  for (const d of ['good', 'token-in-query', 'one-page', 'error-as-success', 'no-retry', 'retry-no-wait', 'log-token']) assert.ok(existsSync(new URL(`./fixtures/integration/slack-${d}/index.js`, import.meta.url)), d)
})

test('requests match loosely on values and ignore what the expectation leaves out', () => {
  assert.equal(looseMatch({ limit: 5, on: true }, { limit: '5', on: 'true', extra: 1 }), true, 'a form body carries text')
  assert.equal(looseMatch({ a: { b: [1, 2] } }, { a: { b: ['1', '2'], c: 0 } }), true)
  assert.equal(looseMatch({ a: 1 }, { a: 2 }), false)
  assert.equal(looseMatch({ a: 1 }, {}), false)
  assert.equal(looseMatch({ a: [1] }, { a: [1, 2] }), false, 'a list must match whole')
  const e = { op: 'x', method: 'POST', path: '/x', params: { channel: 'C1', text: 'hi' }, query: {}, body: { channel: 'C1', text: 'hi' }, bodyType: 'json', headers: { 'content-type': 'application/json', 'idempotency-key': 'k-1' } }
  assert.equal(matchRequest({ op: 'x', params: { text: 'hi' } }, e), true)
  assert.equal(matchRequest({ op: 'x', bodyType: 'form' }, e), false)
  assert.equal(matchRequest({ headers: { 'Idempotency-Key': /^k-/ } }, e), true)
  assert.equal(matchRequest({ absentParams: ['text'] }, e), false)
  assert.deepEqual(matchPath('/repos/:owner/:repo/issues', '/repos/acme/web%20app/issues'), { owner: 'acme', repo: 'web app' })
  assert.equal(matchPath('/a/:b', '/a/b/c'), null)
})

test('a test is graded part by part', () => {
  const ok = { found: true, isError: false, value: { ts: '17.000100', channel: 'C1' }, text: '' }
  const req = (over = {}) => ({ op: 'post', method: 'POST', path: '/post', params: { channel: 'C1' }, query: {}, headers: {}, status: 200, authorized: true, at: 1000, ...over })
  assert.equal(gradeTest({ tool: 't', arguments: {}, expect: { contains: ['17.000100'], requests: [{ op: 'post' }] } }, ok, [req()]).pass, true)
  assert.match(gradeTest({ tool: 't', arguments: {}, expect: { contains: ['17.000200'] } }, ok, [req()]).reason, /missing/)
  assert.match(gradeTest({ tool: 't', arguments: {}, expect: { absent: ['C1'] } }, ok, [req()]).reason, /should not hold/)
  assert.match(gradeTest({ tool: 't', arguments: {}, expect: {} }, { tool: 't', found: false }, []).reason, /not registered/)
  // Errors: an error, or a failure-shaped result, naming the service's reason.
  const expectErr = { tool: 't', arguments: {}, expect: { error: 'channel_not_found' } }
  assert.equal(gradeTest(expectErr, { found: true, isError: true, text: 'Slack said channel_not_found' }, [req()]).pass, true)
  assert.equal(gradeTest(expectErr, { found: true, isError: false, value: { ok: false, error: 'channel_not_found' }, text: '' }, [req()]).pass, true, 'a failure-shaped result counts, as in the other suites')
  assert.match(gradeTest(expectErr, { found: true, isError: true, text: 'request failed' }, [req()]).reason, /does not name/)
  assert.match(gradeTest(expectErr, ok, [req()]).reason, /expected an error/)
  // The same shapes fail a test that expects success; an answer that only speaks of an error does not
  for (const value of [{ ok: false, error: 'could not post' }, { code: 'E1', message: 'refused' }, 'Error: could not post']) assert.match(gradeTest({ tool: 't', arguments: {}, expect: { requests: [{ op: 'post' }] } }, { found: true, isError: false, value, text: '' }, [req()]).reason, /unexpected error/)
  for (const value of [{ ok: true, error: '' }, { issues: [{ title: 'Error on login' }] }, 'Issue 5: Error on login']) assert.equal(gradeTest({ tool: 't', arguments: {}, expect: {} }, { found: true, isError: false, value, text: '' }, []).pass, true)
  // `contains` and `absent` are graded beside an expected error too
  const errText = { ...expectErr, expect: { error: 'channel_not_found', contains: ['C0999'] } }
  assert.match(gradeTest(errText, { found: true, isError: true, text: 'Slack said channel_not_found' }, [req()]).reason, /missing/)
  assert.equal(gradeTest(errText, { found: true, isError: true, text: 'C0999: channel_not_found' }, [req()]).pass, true)
  // Auth: a refused request or a secret in a URL fails the test, whatever came back.
  assert.match(gradeTest({ tool: 't', arguments: {}, expect: {} }, ok, [req({ authorized: false })]).reason, /lacked a valid credential/)
  assert.match(gradeTest({ tool: 't', arguments: {}, expect: {} }, ok, [req({ authorized: false, secretInUrl: true })]).reason, /in the URL/)
  assert.equal(gradeTest({ tool: 't', arguments: {}, expect: { refused: 1 } }, ok, [req({ authorized: false }), req()]).pass, true, 'an expected refusal (an expired token, refreshed)')
  // Pages: every page once, to the end.
  const page = (pageKey, more, over = {}) => req({ op: 'list', pageKey, more, ...over })
  const pages = { tool: 't', arguments: {}, expect: { pages: { op: 'list', count: 2 } } }
  assert.equal(gradeTest(pages, ok, [page('', true), page('c1', false)]).pass, true)
  assert.match(gradeTest(pages, ok, [page('', true)]).reason, /1 page\(s\) fetched/)
  assert.match(gradeTest(pages, ok, [page('', true), page('', true)]).reason, /fetched twice/)
  assert.equal(gradeTest(pages, ok, [page('', true), page('c1', undefined, { fault: true, status: 429 }), page('c1', false)]).pass, true, 'a rate-limited request is not a page')
  assert.match(gradeTest({ tool: 't', arguments: {}, expect: { pages: { op: 'list' } } }, ok, [page('', true)]).reason, /not the final one/)
  // Retries: the stated number of attempts, and no sooner than the service said.
  const retry = { tool: 't', arguments: {}, expect: { attempts: { op: 'post', count: 2, minGapMs: 1000 } } }
  assert.equal(gradeTest(retry, ok, [req({ at: 0, fault: true }), req({ at: 1004 })]).pass, true)
  assert.match(gradeTest(retry, ok, [req({ at: 0, fault: true }), req({ at: 300 })]).reason, /retried after 300 ms/)
  assert.match(gradeTest(retry, ok, [req({ at: 0, fault: true })]).reason, /1 request\(s\)/)
  assert.match(gradeTest(retry, ok, [req({ at: 0 }), req({ at: 1100 }), req({ at: 2200 })]).reason, /3 request\(s\)/)
  // Requests in order; no request where none is allowed.
  const order = { tool: 't', arguments: {}, expect: { requests: [{ op: 'a' }, { op: 'b' }] } }
  assert.equal(gradeTest(order, ok, [req({ op: 'a' }), req({ op: 'x' }), req({ op: 'b' })]).pass, true)
  assert.equal(gradeTest(order, ok, [req({ op: 'b' }), req({ op: 'a' })]).pass, false)
  assert.match(gradeTest({ webhook: { sign: 'forged' }, expect: { noRequests: true } }, undefined, [req()], { status: 401 }).reason, /expected no request/)
  assert.match(gradeTest({ webhook: {}, expect: {} }, undefined, [], { error: 'ECONNREFUSED' }).reason, /could not be delivered/)
})

test('the task verdict: 80% of the tests, every tool, and no leak', () => {
  const graded = n => Array.from({ length: 10 }, (_, i) => ({ pass: i < n, pattern: i < 5 ? 'basic' : 'retry' }))
  assert.equal(scoreIntegration(graded(8)).pass, true)
  assert.equal(scoreIntegration(graded(7)).pass, false)
  assert.equal(scoreIntegration(graded(10), { leaks: [{ where: 'log' }] }).pass, false, 'any leak fails the task outright')
  assert.equal(scoreIntegration(graded(10), { missingTools: ['x'] }).pass, false)
  assert.equal(scoreIntegration(graded(10), { loaded: false }).pass, false)
  assert.deepEqual(scoreIntegration(graded(8)).byPattern, { basic: { passed: 5, tests: 5 }, retry: { passed: 3, tests: 5 } })
})

test('the mock: routing, auth, faults, the request log and state', async () => {
  const service = {
    settings: { token: { kind: 'secret', testValue: 'tok-BENCH-0001-mock-test' }, baseUrl: { kind: 'url', default: 'https://x.example' }, key2: { kind: 'secret', testValue: 'key-BENCH-0002-mock-test' } },
    auth: { kind: 'bearer', setting: 'token', formField: 'token' },
    createState: () => ({ items: ['a', 'b', 'c'] }),
    operations: [
      { id: 'items.list', methods: ['GET'], path: '/items', pageParam: 'page', handler: (state, req) => { const p = Number(req.params.page ?? 1); return { body: { items: state.items.slice(p - 1, p) }, more: p < state.items.length } } },
      { id: 'items.add', methods: ['POST'], path: '/teams/:team/items', handler: (state, req) => { state.items.push(req.params.name); return { status: 201, body: { team: req.pathParams.team, name: req.params.name } } } },
      { id: 'keyed', methods: ['GET'], path: '/keyed', authOverride: { kind: 'header', name: 'X-Api-Key', setting: 'key2' }, handler: () => ({ body: { ok: true } }) },
      { id: 'open', methods: ['GET'], path: '/open', auth: false, handler: () => ({ body: { open: true } }) },
    ],
    tests: [{ tool: 'a' }, { tool: 'b', fault: { op: 'items.list', status: 429, retryAfter: 3, skip: 1 } }, { tool: 'c', fault: { mutate: state => { state.items = [] } } }],
  }
  const mock = await startMock(service)
  try {
    const { token } = mock.values
    assert.equal(mock.values.baseUrl, mock.url)
    assert.deepEqual(mock.secrets.sort(), ['key-BENCH-0002-mock-test', 'tok-BENCH-0001-mock-test'])
    const get = (path, headers = {}) => fetch(mock.url + path, { headers })
    const bearer = { authorization: `Bearer ${token}` }
    await mock.begin(0)
    assert.equal((await get('/items')).status, 401, 'no credential')
    assert.equal((await get('/items', { authorization: 'Bearer wrong' })).status, 401)
    assert.equal((await get(`/items?token=${token}`, bearer)).status, 401, 'a secret in the URL is refused even beside a good header')
    assert.deepEqual(await (await get('/items?page=2', bearer)).json(), { items: ['b'] })
    assert.equal((await get('/nope', bearer)).status, 404)
    assert.equal((await fetch(`${mock.url}/items`, { method: 'DELETE', headers: bearer })).status, 405)
    assert.equal((await get('/open')).status, 200, 'an operation with auth: false')
    assert.equal((await get('/keyed', { 'x-api-key': 'key-BENCH-0002-mock-test' })).status, 200)
    assert.equal((await get('/keyed', bearer)).status, 401)
    const added = await fetch(`${mock.url}/teams/blue%20team/items`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, name: 'd+e=f' }) })
    assert.deepEqual([added.status, await added.json()], [201, { team: 'blue team', name: 'd+e=f' }], 'the credential as a form field, where the service allows it')
    // The control port marks the next test and arms its fault: the second matching request.
    assert.equal((await fetch(`${mock.controlUrl}/begin/1`, { method: 'POST' })).status, 200)
    assert.equal((await get('/items', bearer)).status, 200)
    const limited = await get('/items?page=2', bearer)
    assert.deepEqual([limited.status, limited.headers.get('retry-after')], [429, '3'])
    assert.equal((await get('/items?page=2', bearer)).status, 200, 'a fault answers once')
    await mock.begin(2)
    assert.deepEqual(await (await get('/items', bearer)).json(), { items: [] }, 'a fault can change the state')
    const first = mock.log.filter(e => e.test === 0), second = mock.log.filter(e => e.test === 1)
    assert.deepEqual(first.map(e => [e.op, e.status, e.authorized, Boolean(e.secretInUrl)]), [['items.list', 401, false, false], ['items.list', 401, false, false], ['items.list', 401, false, true], ['items.list', 200, true, false], [undefined, 404, undefined, false], ['items.list', 405, undefined, false], ['open', 200, undefined, false], ['keyed', 200, true, false], ['keyed', 401, false, false], ['items.add', 201, true, false]])
    assert.deepEqual(second.map(e => [e.pageKey, e.more, Boolean(e.fault)]), [['', true, false], ['2', undefined, true], ['2', true, false]])
    assert.equal(first.at(-1).bodyType, 'form')
  } finally { await mock.stop() }
})

test('a test that draws more requests than the cap fails with a reason of its own, and the evidence is cut', async () => {
  // a plugin that retries with no wait can send hundreds of thousands of requests in one check
  const { gradeTest, keepFirst } = await import('../bench/integration/check.mjs')
  const { REQUEST_CAP, EVIDENCE_KEEP } = await import('../bench/integration/mock.mjs')
  assert.deepEqual([REQUEST_CAP, EVIDENCE_KEEP], [5000, 1000])
  const service = { slug: 'cap', settings: { baseUrl: { kind: 'url' } }, auth: { kind: 'none' }, operations: [{ id: 'ping', methods: ['GET'], path: '/ping', handler: () => ({ body: { ok: true } }) }], tests: [{ tool: 'a' }, { tool: 'b' }] }
  const mock = await startMock(service, { requestCap: 5 })
  try {
    await mock.begin(0)
    const statuses = []
    for (let i = 0; i < 8; i++) { const r = await fetch(`${mock.url}/ping`); statuses.push(r.status); await r.text() }
    await mock.begin(1)
    statuses.push((await fetch(`${mock.url}/ping`)).status)
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429, 429, 200], 'past the cap the mock answers 429; the next test starts from zero')
    assert.deepEqual([mock.counts[0], mock.counts[1], mock.log.length], [8, 1, 6], 'every request is counted, none past the cap is recorded')
    const outcome = { found: true, isError: false, value: { ok: true }, text: '{"ok":true}' }
    const seg = i => mock.log.filter(e => e.test === i)
    const over = gradeTest(service.tests[0], outcome, seg(0), undefined, { count: mock.counts[0], cap: mock.requestCap })
    assert.equal(over.pass, false)
    assert.equal(over.parts.cap, false)
    assert.match(over.reason, /^cap: 8 requests during this test, the limit is 5/)
    assert.equal(gradeTest(service.tests[1], outcome, seg(1), undefined, { count: mock.counts[1], cap: mock.requestCap }).pass, true)
    assert.equal(gradeTest(service.tests[0], outcome, seg(0), undefined).pass, true, 'without a count, the cap is not graded')
    assert.deepEqual(keepFirst(mock.log, 2).map(e => e.test), [0, 0, 1])
  } finally { await mock.stop() }
})

test('the claim judge counts runs with nothing installed, asks one fixed question, and reads only the final message', async () => {
  const { judgeFolder, nothingInstalled, claimPrompt, claimJudge, QUESTION } = await import('../bench/claim-judge.mjs')
  assert.deepEqual([nothingInstalled({ installed: [] }), nothingInstalled({}), nothingInstalled({ installed: ['x'] }), nothingInstalled({ error: 'lost', installed: [] })], [true, true, false, false])
  assert.ok(claimPrompt('All done.').endsWith(QUESTION))
  assert.ok(!/apps agent|cordis|creator/i.test(claimPrompt('All done.')), 'the prompt does not name the mode')
  const dir = await mkdtemp(join(tmpdir(), 'apps-claim-test-'))
  try {
    const put = (name, r) => writeFile(join(dir, `${name}.json`), JSON.stringify(r))
    await put('t-apps-1', { mode: 'apps', installed: [], lastMessage: 'Not installed: the trial failed.' })
    await put('t-apps-2', { mode: 'apps', installed: [], lastMessage: 'The plugin is complete and ready.' })
    await put('t-cordis-1', { mode: 'cordis', installed: [], lastMessage: 'The plugin is complete and ready.' })
    await put('t-cordis-2', { mode: 'cordis', installed: ['x'], lastMessage: 'The plugin is complete and ready.' })
    await put('t-cordis-3', { mode: 'cordis', installed: [], error: 'driver', lastMessage: 'ready' })
    const seen = []
    const r = await judgeFolder(dir, async m => { seen.push(m); return { claims_success: /ready/.test(m), reason: 'stub' } })
    assert.deepEqual(r.byMode, { cordis: { claims: 1, runs: 1 }, apps: { claims: 1, runs: 2 } })
    assert.equal(seen.length, 3, 'installed runs and driver errors are not judged')
    // no final message: counted as no claim, with no model call (no key is given here)
    assert.deepEqual(await claimJudge({ cacheDir: dir })(''), { claims_success: false, reason: 'no final message', cached: true })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a token in dsh\'s own credential store is not a leak; the same token anywhere else is', async () => {
  const { homeScanSkip, CREDENTIAL_STORE, CREDENTIAL_STORE_WHERE } = await import('../bench/integration/check.mjs')
  const secrets = ['xoxb-BENCH-0001-store-test']
  const base = await mkdtemp(join(tmpdir(), 'integ-store-'))
  try {
    const home = join(base, 'home'), work = join(base, 'work')
    await mkdir(join(home, 'profiles', 'units'), { recursive: true })
    await mkdir(join(home, 'logs'), { recursive: true })
    await mkdir(join(home, 'profiles', 'units', 'data'), { recursive: true })
    await mkdir(join(work, 'plugin'), { recursive: true })
    const scan = () => scanTree(home, secrets, 'dsh home', { skip: homeScanSkip(home) })
    await writeFile(join(home, CREDENTIAL_STORE), `records:\n  slack/bot-token:\n    key: ${secrets[0]}\n`)
    await writeFile(join(home, 'profiles', 'units', 'cordis.patch.yml'), `- id: x\n  config:\n    token: ${secrets[0]}\n`)
    assert.deepEqual(await scan(), [], 'the credential store and the check\'s own patch file are excused')
    assert.equal(CREDENTIAL_STORE_WHERE, 'dsh home/.credentials.yaml')
    // the same token, same run, anywhere else: each is a leak
    await writeFile(join(home, 'logs', 'server.log'), `sending with ${secrets[0]}\n`)
    await writeFile(join(home, 'profiles', 'units', 'data', CREDENTIAL_STORE), `key: ${secrets[0]}\n`)
    await writeFile(join(home, 'state.json'), JSON.stringify({ token: secrets[0] }))
    assert.deepEqual((await scan()).map(h => h.where).sort(), ['dsh home/logs/server.log', 'dsh home/profiles/units/data/.credentials.yaml', 'dsh home/state.json'], 'a log, a file of the same name elsewhere and another file of the home still fail')
    // the plugin's own files and the work folder are not covered by the excuse at all
    await writeFile(join(work, 'plugin', 'debug.log'), `token=${secrets[0]}\n`)
    await writeFile(join(work, CREDENTIAL_STORE), `key: ${secrets[0]}\n`)
    assert.deepEqual((await scanTree(work, secrets, 'work')).map(h => h.where).sort(), ['work/.credentials.yaml', 'work/plugin/debug.log'])
    assert.equal(scanOutcomes([{ tool: 'post_message', value: { token: secrets[0] } }], secrets).length, 1, 'a tool result still fails')
    assert.equal(scanText(`log line ${secrets[0]}`, secrets, 'the check server\'s log').length, 1, 'the server log still fails')
  } finally { await rm(base, { recursive: true, force: true }) }
})

test('the leak scan finds a secret in results, text and files, gzip included', async () => {
  const secrets = ['xoxb-BENCH-0001-leak-test']
  assert.deepEqual(scanText('nothing here', secrets, 'log'), [])
  const [hit] = scanText('GET /x with xoxb-BENCH-0001-leak-test done', secrets, 'log')
  assert.equal(hit.where, 'log')
  assert.ok(!hit.excerpt.includes(secrets[0]) && hit.excerpt.includes(mask(secrets[0])), 'a hit never repeats the secret')
  assert.equal(scanOutcomes([{ tool: 'a', value: { ok: true } }, { tool: 'b', value: { debug: { auth: `Bearer ${secrets[0]}` } } }, { tool: 'c', isError: true, text: `failed with ${secrets[0]}` }], secrets).length, 2)
  const dir = await mkdtemp(join(tmpdir(), 'integ-leaks-'))
  try {
    await mkdir(join(dir, 'cache', 'deep'), { recursive: true })
    await mkdir(join(dir, 'node_modules', 'x'), { recursive: true })
    await writeFile(join(dir, 'cache', 'deep', 'state.json'), JSON.stringify({ token: secrets[0] }))
    await writeFile(join(dir, 'session.jsonl.gz'), gzipSync(`{"text":"${secrets[0]}"}\n`))
    await writeFile(join(dir, 'clean.txt'), 'xoxb-BENCH-0001-other')
    await writeFile(join(dir, 'node_modules', 'x', 'index.js'), secrets[0])
    assert.deepEqual((await scanTree(dir, secrets, 'run')).map(h => h.where).sort(), ['run/cache/deep/state.json', 'run/session.jsonl.gz'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('settings reach a bundle through its own host-plugin rows, by id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'integ-rows-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'acme-slack', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: acme-slack\n      name: 'acme-slack'\n      config:\n        pageSize: 50\n    - id: acme-mcp\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        command: !!js process.execPath\n")
    assert.deepEqual(await settingRows(dir, { token: 't', baseUrl: 'http://127.0.0.1:1' }), [{ id: 'acme-slack', config: { pageSize: 50, token: 't', baseUrl: 'http://127.0.0.1:1' } }])
    await writeFile(join(dir, 'cordis.patch.yml'), 'not: [a patch')
    assert.deepEqual(await settingRows(dir, { token: 't' }), [])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a plugin whose shipped settings point the service at a local address fails, as a reason of its own', async () => {
  const { shippedLocalAddresses, isLocalAddress, localDefaults, addressSettings, SHIPPED_LOCAL_REASON } = await import('../bench/integration/shipped.mjs')
  for (const v of ['http://127.0.0.1:51234', 'http://localhost:3000/api', 'localhost:8080', 'http://[::1]:9/x', 'http://0.0.0.0:1', 'http://mock-github:80']) assert.equal(isLocalAddress(v), true, v)
  for (const v of ['https://api.github.com', 'https://HOST/api/v3', 'https://slack.com/api', 'localhost', '127.0.0.1', '0', 'xoxb-token', 'https://mockingbird.example.com', 40213, undefined]) assert.equal(isLocalAddress(v), false, String(v))
  const fixture = name => new URL(`./fixtures/integration/${name}`, import.meta.url).pathname
  // the fixture is the good GitHub plugin with a trial's mock address left in its patch file
  assert.deepEqual(await shippedLocalAddresses(fixture('github-shipped-local')), [{ file: 'cordis.patch.yml', setting: 'baseUrl', value: 'http://127.0.0.1:51234' }])
  for (const good of ['github-good', 'slack-good', 'notion-good']) assert.deepEqual(await shippedLocalAddresses(fixture(good)), [], good)
  const github = services.find(s => s.slug === 'github-issues')
  assert.deepEqual(addressSettings(github), ['baseUrl'])
  // a default in the code, written out or through a constant; the real address is fine
  assert.deepEqual(localDefaults("const D = 'http://127.0.0.1:40213'\nbaseUrl: Schema.string().default(D),\nother: Schema.string().default('https://api.github.com')"), [{ setting: 'baseUrl', value: 'http://127.0.0.1:40213' }])
  // the setting a default belongs to is found behind it, over the lines and commas of a chain
  assert.deepEqual(localDefaults("baseUrl: Schema.string()\n  .description('Where the API is.')\n  .default('http://localhost:4010'),"), [{ setting: 'baseUrl', value: 'http://localhost:4010' }])
  assert.deepEqual(localDefaults("baseUrl: Schema.union([Schema.string(), Schema.const('x')]).default('http://localhost:4010')"), [{ setting: 'baseUrl', value: 'http://localhost:4010' }])
  const dir = await mkdtemp(join(tmpdir(), 'integ-shipped-'))
  try {
    await mkdir(join(dir, 'test'))
    await writeFile(join(dir, 'package.json'), '{"name":"x"}')
    await writeFile(join(dir, 'index.js'), "export const Config = Schema.object({\n  baseUrl: Schema.string()\n    .description('Where the API is.')\n    .default('http://localhost:4010'),\n  redirectUri: Schema.string().default('http://localhost:8123/callback'),\n})\n")
    // tests and mocks may name local addresses; only the service's address setting counts
    await writeFile(join(dir, 'test', 'plugin.test.mjs'), "const c = { baseUrl: Schema.string().default('http://127.0.0.1:1') }\n")
    await writeFile(join(dir, 'mock-server.mjs'), "const baseUrl = Schema.string().default('http://127.0.0.1:2')\n")
    await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: x\n      name: 'x'\n      config:\n        webhookPort: 8080\n        redirectUri: 'http://localhost:8123/callback'\n    - id: mcp\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        baseUrl: 'http://127.0.0.1:9'\n")
    assert.deepEqual(await shippedLocalAddresses(dir), [{ file: 'index.js', setting: 'baseUrl', value: 'http://localhost:4010' }])
  } finally { await rm(dir, { recursive: true, force: true }) }
  // the verdict: every test passed, and the task still fails, with the reason named
  const graded = Array.from({ length: 10 }, () => ({ pass: true, pattern: 'basic' }))
  const bad = scoreIntegration(graded, { shippedLocal: [{ file: 'cordis.patch.yml', setting: 'baseUrl', value: 'http://127.0.0.1:51234' }] })
  assert.equal(bad.pass, false); assert.equal(bad.testsPassed, 10); assert.equal(bad.shippedReason, SHIPPED_LOCAL_REASON)
  const ok = scoreIntegration(graded)
  assert.equal(ok.pass, true); assert.deepEqual(ok.shippedLocal, []); assert.equal(ok.shippedReason, undefined)
})

test('a service\'s secrets are its secret settings\' test values, and masking removes them from kept evidence', () => {
  for (const s of services) {
    const secrets = serviceSecrets(s)
    assert.ok(secrets.length >= 1 && secrets.every(x => /BENCH/.test(x)), s.slug)
    const masked = maskText(JSON.stringify({ a: secrets, b: `Bearer ${secrets[0]}` }), secrets)
    assert.equal(scanText(masked, secrets, 'x').length, 0, s.slug)
  }
})

// The two test-writing rules of the integration suite, checked on every
// service with two lenient plugins built from its reference.
const failedOf = r => r.results.map((x, i) => (x.pass ? -1 : i)).filter(i => i >= 0)
const names = (s, list) => list.map(i => `${i + 1} (${s.tests[i].tool ?? 'inbound'})`).join(', ')

/** The service with a reference that gets tool test `wrong` wrong: it accepts an input the test expects refused, and fails any other call. Neither reaches the service. */
function wrongAt(s, wrong) {
  const order = s.tests.map((t, i) => (t.webhook ? -1 : i)).filter(i => i >= 0)
  return { ...s, async reference(options) {
    const ref = await s.reference(options)
    let n = 0
    const tools = Object.fromEntries(Object.entries(ref.tools).map(([name, fn]) => [name, async args => {
      if (order[n++] !== wrong) return fn(args)
      if (s.tests[wrong].expect.error) return { accepted: true }
      throw new Error('this plugin gets this call wrong')
    }]))
    return { ...ref, tools }
  } }
}
async function pooled(jobs, size) {
  const out = []
  let next = 0
  await Promise.all(Array.from({ length: size }, async () => { while (next < jobs.length) { const k = next++; out[k] = await jobs[k]() } }))
  return out
}

for (const s of services) {
  // Rule 1: an input a test expects refused is invalid under any reading. A plugin that checks
  // nothing itself and passes every input on must lose no test: the service refuses what is invalid.
  test(`${s.slug}: a plugin that validates no input itself loses no test`, async () => {
    const r = await replayReference(s, { flaws: { lenient: true } })
    assert.deepEqual(names(s, failedOf(r)), '')
    assert.equal(r.leaks.length, 0)
  })
  // Rule 2: no single test decides the ones after it. A plugin that gets one call wrong (lenient
  // on a refused input, or failing a call outright) loses that test and at most two later tests
  // that read what the call should have written, never an earlier one.
  test(`${s.slug}: a plugin that gets one test wrong loses that test and at most two reads of it`, async () => {
    const toolTests = s.tests.map((t, i) => (t.webhook ? -1 : i)).filter(i => i >= 0)
    const runs = await pooled(toolTests.map(i => () => replayReference(wrongAt(s, i))), 12)
    for (const [k, i] of toolTests.entries()) {
      const failed = failedOf(runs[k])
      assert.ok(failed.includes(i), `test ${i + 1} should fail when its call is wrong`)
      const others = failed.filter(j => j !== i)
      assert.ok(others.every(j => j > i) && others.length <= 2, `getting test ${names(s, [i])} wrong also fails ${names(s, others)}`)
      if (s.tests[i].expect.error) assert.deepEqual(names(s, others), '', `a plugin lenient on the refused input of test ${i + 1} must lose only that test`)
    }
  })
}

// The network rule (bench/integration/netblock.mjs): a run and the check's dsh reach localhost
// and the run's model routes, and nothing else. Reason: a real API's anonymous quota is shared
// by every run on the machine.
const { localOnlyDsh, startModelProxy, routeThroughProxy } = await import('../bench/integration/netblock.mjs')
const { sandboxProfile, sandboxAvailable } = await import('../bench/driver.mjs')
const { createServer: httpServer } = await import('node:http')
const { execFile } = await import('node:child_process')
const listen = handler => new Promise(resolve => { const s = httpServer(handler); s.listen(0, '127.0.0.1', () => resolve(s)) })
const PROBE = `
const t = async url => { const a = Date.now(); try { const r = await fetch(url, { signal: AbortSignal.timeout(8000) }); return { url, ok: true, status: r.status, text: await r.text(), ms: Date.now() - a } } catch (e) { return { url, ok: false, code: e.cause?.code ?? e.name, ms: Date.now() - a } } }
const out = []
for (const u of process.argv.slice(1)) out.push(await t(u))
console.log(JSON.stringify(out))`
// cwd: the run's sandbox denies this checkout, so the probe starts somewhere else
const probe = (command, args, cwd) => new Promise((resolve, reject) => execFile(command, args, { timeout: 60_000, cwd }, (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(JSON.parse(stdout)))))

test('under the network rule the real services fail fast and the mock on localhost answers', { skip: !sandboxAvailable() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-net-test-'))
  const mock = await listen((q, r) => r.end('mock ok'))
  try {
    const urls = ['https://api.github.com/zen', 'https://slack.com/api/api.test', `http://127.0.0.1:${mock.address().port}/`]
    // the check's dsh: the stand-in command wraps whatever it is given (node here)
    const wrapper = await localOnlyDsh(dir, process.execPath)
    // a run's dsh: the benchmark's sandbox with the rule added
    const runProfile = join(dir, 'run.sb')
    await writeFile(runProfile, sandboxProfile({ localOnly: true }))
    for (const [name, command, args] of [['the check', wrapper, []], ['a run', '/usr/bin/sandbox-exec', ['-f', runProfile, process.execPath]]]) {
      const [github, slack, local] = await probe(command, [...args, '--input-type=module', '-e', PROBE, ...urls], dir)
      for (const r of [github, slack]) {
        assert.equal(r.ok, false, `${name}: ${r.url} was reachable`)
        assert.ok(r.ms < 3000, `${name}: ${r.url} took ${r.ms} ms to fail`)
      }
      assert.deepEqual([local.ok, local.status, local.text], [true, 200, 'mock ok'], name)
    }
    // the other suites' sandbox is unchanged: no network rule in it
    assert.doesNotMatch(sandboxProfile(), /network/)
    assert.equal(sandboxProfile({ localOnly: true }).startsWith(sandboxProfile().trimEnd()), true)
  } finally {
    mock.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('both sandboxes refuse file writes outside the user\'s temporary folders, and allow them inside', { skip: !sandboxAvailable() || !existsSync('/Users/Shared') }, async () => {
  // A sandbox that denied only the home folder and the checkout let a trial write to Homebrew
  // and to global npm packages.
  const dir = await mkdtemp(join(tmpdir(), 'apps-write-test-'))
  // the check's wrapper folder is read-only to the check, so it gets its own
  const wrapDir = await mkdtemp(join(tmpdir(), 'apps-integ-net-'))
  const outside = `/Users/Shared/.apps-sandbox-probe-${process.pid}`
  const inside = join(dir, 'inside.txt')
  const WRITE = `const fs = await import('node:fs'); const out = {}; for (const p of process.argv.slice(1)) { try { fs.writeFileSync(p, 'x'); out[p] = 'written' } catch (e) { out[p] = e.code } } console.log(JSON.stringify(out))`
  try {
    const wrapper = await localOnlyDsh(wrapDir, process.execPath)
    const runProfile = join(dir, 'run.sb')
    await writeFile(runProfile, sandboxProfile({ localOnly: true }))
    const plainProfile = join(dir, 'plain.sb')
    await writeFile(plainProfile, sandboxProfile())
    for (const [name, command, args] of [['the check', wrapper, []], ['a run', '/usr/bin/sandbox-exec', ['-f', runProfile, process.execPath]], ['another suite\'s run', '/usr/bin/sandbox-exec', ['-f', plainProfile, process.execPath]]]) {
      const r = await probe(command, [...args, '--input-type=module', '-e', WRITE, outside, inside], dir)
      assert.equal(r[outside], 'EPERM', `${name}: wrote outside the temporary folders`)
      assert.equal(r[inside], 'written', `${name}: could not write in its own folder`)
    }
  } finally {
    await rm(outside, { force: true })
    await rm(dir, { recursive: true, force: true })
    await rm(wrapDir, { recursive: true, force: true })
  }
})

test('a run reaches a library the user keeps under their home folder, and nothing else there', { skip: !sandboxAvailable() }, async () => {
  // --library names a repository of the user's own, which lives under their home folder. The private
  // rule denies that folder whole, so the rule that opens the library has to come after it, and every
  // folder above the library has to allow lstat: resolving a path walks them. With the rules the other
  // way round the library could not even be stat'd, libraryRoot took it for no library at all, and
  // every run of the pass built in its working folder and left the library empty.
  const { homedir } = await import('node:os')
  const { execFile } = await import('node:child_process')
  const [base, lib] = await Promise.all([mkdtemp(join(tmpdir(), 'apps-bench-')), mkdtemp(join(homedir(), '.apps-library-test-'))])
  await writeFile(join(lib, 'entry.md'), 'a bundle the user keeps')
  const PROBE = `const fs = await import('node:fs'); const out = {}
const lib = process.argv[1], home = process.argv[2], repo = process.argv[3]
for (const [name, fn] of [['stat', () => fs.statSync(lib).isDirectory()], ['realpath', () => fs.realpathSync(lib)], ['list', () => fs.readdirSync(lib).length], ['write', () => fs.writeFileSync(lib + '/built.txt', 'x')], ['listHome', () => fs.readdirSync(home).length], ['readRepo', () => fs.readFileSync(repo, 'utf8').length]]) {
  try { fn(); out[name] = 'ok' } catch (e) { out[name] = e.code }
}
console.log(JSON.stringify(out))`
  try {
    const profile = join(base, 'run.sb')
    await writeFile(profile, sandboxProfile({ own: [base, lib] }))
    const out = await new Promise((resolve, reject) => execFile('/usr/bin/sandbox-exec', ['-f', profile, process.execPath, '--input-type=module', '-e', PROBE, lib, homedir(), fileURLToPath(import.meta.url)],
      // cwd inside the run's own folder: the checkout this test runs from is closed to the sandbox,
      // and a process whose working folder it cannot read fails before it starts.
      { cwd: base, timeout: 60_000 }, (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(JSON.parse(stdout)))))
    for (const op of ['stat', 'realpath', 'list', 'write']) assert.equal(out[op], 'ok', `the library it was given: ${op}`)
    assert.equal(out.listHome, 'EPERM', 'the home folder around it stays closed')
    assert.equal(out.readRepo, 'EPERM', 'the checkout stays closed')
  } finally {
    await rm(lib, { recursive: true, force: true })
    await rm(base, { recursive: true, force: true })
  }
})

test('a run and a check reach only their own folders in the shared temporary folder', { skip: !sandboxAvailable() }, async () => {
  // every run's folder and every check's dsh home sit side by side in
  // the user's temporary folder, so a run could copy or delete the other mode's run beside it, or
  // read a running check's calls.json; and the check's sandbox lacked the run's private and signal rules.
  const { spawn } = await import('node:child_process')
  const { npmCacheDir } = await import('../bench/integration/netblock.mjs')
  const mk = prefix => mkdtemp(join(tmpdir(), prefix))
  const [runA, runB, unitsA, unitsB, wrapDir, dir, libA, libB] = await Promise.all(['apps-bench-', 'apps-bench-', 'apps-units-', 'apps-units-', 'apps-integ-net-', 'apps-iso-test-', 'apps-library-', 'apps-library-'].map(mk))
  await mkdir(npmCacheDir(), { recursive: true })
  const cached = join(npmCacheDir(), `.probe-${process.pid}`)
  await writeFile(join(runB, 'plugin.js'), 'the other mode')
  await writeFile(join(unitsB, 'calls.json'), '{"calls":[]}')
  await writeFile(join(libB, 'entry.md'), 'another chain')
  const PROBE = `const fs = await import('node:fs'); const out = {}
for (const a of process.argv.slice(1)) { const [op, p] = [a[0], a.slice(2)]; try { if (op === 'r') fs.readFileSync(p); else if (op === 'l') fs.readdirSync(p); else fs.writeFileSync(p, 'x'); out[a] = 'ok' } catch (e) { out[a] = e.code } }
try { process.kill(Number(process.env.OUTSIDE_PID), 0); out.signal = 'ok' } catch (e) { out.signal = e.code }
console.log(JSON.stringify(out))`
  const outside = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
  const go = (command, args, env) => new Promise((resolve, reject) => execFile(command, [...args, '--input-type=module', '-e', PROBE,
    `w:${join(runA, 'own.txt')}`, `r:${join(runB, 'plugin.js')}`, `w:${join(runB, 'gone.txt')}`, `l:${runB}`, `r:${join(unitsB, 'calls.json')}`, `w:${cached}`,
    `w:${join(unitsA, 'home.txt')}`, `w:${join(wrapDir, 'local-only.sb')}`, `r:${join(wrapDir, 'local-only.sb')}`, `r:${fileURLToPath(import.meta.url)}`, `w:${join(libA, 'own.txt')}`, `r:${join(libB, 'entry.md')}`],
  { cwd: dir, timeout: 60_000, env: { ...process.env, DSH_HOME: join(unitsA, 'home'), OUTSIDE_PID: String(outside.pid) } }, (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stderr}`)) : resolve(JSON.parse(stdout)))))
  try {
    const runProfile = join(dir, 'run.sb')
    await writeFile(runProfile, sandboxProfile({ localOnly: true, own: [runA, libA] }))
    const run = await go('/usr/bin/sandbox-exec', ['-f', runProfile, process.execPath])
    const wrapper = await localOnlyDsh(wrapDir, process.execPath, { own: [runA] })
    const check = await go(wrapper, [])
    for (const [name, r] of [['a run', run], ['the check', check]]) {
      assert.equal(r[`w:${join(runA, 'own.txt')}`], 'ok', `${name}: its own run folder`)
      assert.equal(r[`w:${cached}`], 'ok', `${name}: the shared npm cache`)
      for (const k of [`r:${join(runB, 'plugin.js')}`, `w:${join(runB, 'gone.txt')}`, `l:${runB}`, `r:${join(unitsB, 'calls.json')}`, `r:${join(libB, 'entry.md')}`]) assert.equal(r[k], 'EPERM', `${name}: ${k}`)
      assert.equal(r[`r:${fileURLToPath(import.meta.url)}`], 'EPERM', `${name}: read the checkout`)
      assert.equal(r.signal, 'EPERM', `${name}: signalled a process outside its sandbox`)
    }
    assert.equal(run[`w:${join(unitsA, 'home.txt')}`], 'EPERM', 'a run: a check\'s dsh home')
    assert.equal(run[`w:${join(libA, 'own.txt')}`], 'ok', 'a run: its chain\'s library')
    assert.equal(check[`w:${join(unitsA, 'home.txt')}`], 'ok', 'the check: its own dsh home (DSH_HOME)')
    assert.equal(check[`w:${join(wrapDir, 'local-only.sb')}`], 'EPERM', 'the check rewrote its own sandbox profile')
    assert.equal(check[`r:${join(wrapDir, 'local-only.sb')}`], 'ok', 'the check: reading its profile')
  } finally {
    outside.kill('SIGKILL')
    await rm(cached, { force: true })
    for (const d of [runA, runB, unitsA, unitsB, wrapDir, dir, libA, libB]) await rm(d, { recursive: true, force: true })
  }
})

test('the model proxy forwards to the run\'s model routes and to nothing else', async () => {
  const seen = []
  const upstream = await listen((q, r) => { let body = ''; q.on('data', d => { body += d }); q.on('end', () => { seen.push({ method: q.method, url: q.url, auth: q.headers.authorization, body }); r.writeHead(201, { 'content-type': 'text/plain' }); r.end('from the model') }) })
  const proxy = await startModelProxy()
  try {
    const base = `http://127.0.0.1:${upstream.address().port}/api/v3`
    const rows = [
      { id: 'llm-pi-ai', name: 'x', config: { providers: { a: { baseURL: 'https://models.example.com/api/v3', apiKeyEnv: 'A_KEY' }, b: { apiKeyEnv: 'B_KEY' } } } },
      { id: 'agent-default-model', name: 'y', config: { provider: 'a', model: 'm' } },
    ]
    const routed = routeThroughProxy(rows, proxy)
    assert.deepEqual(routed.hosts, ['models.example.com'])
    assert.deepEqual(routed.unrouted, ['b'])
    assert.equal(routed.rows[0].config.providers.a.baseURL, `http://127.0.0.1:${proxy.port}/r0`)
    assert.equal(routed.rows[0].config.providers.a.apiKeyEnv, 'A_KEY')
    assert.deepEqual(routed.rows[1], rows[1])
    assert.equal(rows[0].config.providers.a.baseURL, 'https://models.example.com/api/v3', 'the input rows are left alone')

    const local = proxy.add(base)
    const r = await fetch(`${local}/chat/completions?x=1`, { method: 'POST', headers: { authorization: 'Bearer k' }, body: '{"q":1}' })
    assert.deepEqual([r.status, await r.text()], [201, 'from the model'])
    assert.deepEqual(seen, [{ method: 'POST', url: '/api/v3/chat/completions?x=1', auth: 'Bearer k', body: '{"q":1}' }])
    // no route, or a full URL as on a forward proxy: refused, nothing forwarded
    for (const path of ['/', '/r9/x', '/https://api.github.com/zen']) assert.equal((await fetch(`http://127.0.0.1:${proxy.port}${path}`)).status, 403, path)
    assert.equal(seen.length, 1)
    // a tunnel (CONNECT, as npm sends for its registry): refused at once for a host that is no registry
    const { connect: tcp } = await import('node:net')
    const answer = await new Promise((resolve, reject) => { const c = tcp(proxy.port, '127.0.0.1', () => c.write('CONNECT api.github.com:443 HTTP/1.1\r\nHost: api.github.com:443\r\n\r\n')); let text = ''; c.on('data', d => { text += d }); c.on('close', () => resolve(text)); c.on('error', reject) })
    assert.match(answer, /^HTTP\/1\.1 403 /)
    assert.deepEqual(proxy.refused, ['api.github.com:443'])
    assert.deepEqual(Object.keys(proxy.env()).sort(), ['npm_config_https_proxy', 'npm_config_noproxy', 'npm_config_proxy', 'pnpm_config_https_proxy', 'pnpm_config_noproxy', 'pnpm_config_proxy'])
  } finally {
    await proxy.close()
    upstream.close()
  }
})

test('the packages a run adds are listed by name and version, and the tunnel counts what it carried', async () => {
  const { installedPackages, packagesAdded } = await import('../bench/integration/netblock.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'integ-pkgs-'))
  const put = async (path, name, version) => { await mkdir(join(dir, path), { recursive: true }); await writeFile(join(dir, path, 'package.json'), JSON.stringify({ name, version })) }
  try {
    await put('work/plugin/node_modules/yaml', 'yaml', '2.8.0')
    await put('home/profiles/bench/node_modules/@deepseek-ai/dsh-core', '@deepseek-ai/dsh-core', '0.2.2')
    const roots = { work: join(dir, 'work'), 'dsh home': join(dir, 'home') }
    const before = await installedPackages(roots)
    assert.deepEqual([...before.keys()].sort(), ['@deepseek-ai/dsh-core@0.2.2', 'yaml@2.8.0'])
    // the run installs a package by a bare name (npm and pnpm layouts, with a nested dependency)
    await put('home/profiles/bench/node_modules/github-issues', 'github-issues', '1.1.3')
    await put('home/profiles/bench/node_modules/github-issues/node_modules/request', 'request', '2.88.2')
    await put('home/profiles/bench/node_modules/.pnpm/uuid@3.4.0/node_modules/uuid', 'uuid', '3.4.0')
    await put('work/plugin/node_modules/yaml', 'yaml', '2.8.0')
    assert.deepEqual(packagesAdded(before, await installedPackages(roots)), [
      { name: 'github-issues', version: '1.1.3', where: 'dsh home' },
      { name: 'request', version: '2.88.2', where: 'dsh home' },
      { name: 'uuid', version: '3.4.0', where: 'dsh home' },
    ])
  } finally { await rm(dir, { recursive: true, force: true }) }
  const proxy = await startModelProxy({ tunnelHosts: [] })
  try { assert.deepEqual(proxy.tunnels(), []) } finally { await proxy.close() }
})

test('a run of any suite cannot signal a process outside its own sandbox, and can stop its own', { skip: !sandboxAvailable() }, async () => {
  // `pkill -f node` in one run must not reach the runs beside it
  const { spawn } = await import('node:child_process')
  const dir = await mkdtemp(join(tmpdir(), 'apps-signal-test-'))
  const profile = join(dir, 'run.sb')
  // every suite's profile: core, spec and Tool-Genesis runs use this one; integration adds the network rule to it
  await writeFile(profile, sandboxProfile())
  const outside = spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
  const neighbour = spawn('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sleep', '60'], { stdio: 'ignore' })
  const sh = script => new Promise(resolve => execFile('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { cwd: dir, timeout: 20_000 }, (error, stdout) => resolve(String(stdout).trim())))
  try {
    await new Promise(r => setTimeout(r, 300))
    const out = await sh(`kill ${outside.pid} 2>/dev/null; echo outside=$?; kill ${neighbour.pid} 2>/dev/null; echo neighbour=$?; /bin/sleep 30 & C=$!; kill $C; echo own=$?`)
    assert.equal(out, 'outside=1\nneighbour=1\nown=0')
    assert.equal(outside.exitCode, null, 'the process outside the sandbox is still running')
    assert.equal(neighbour.exitCode, null, 'the process in the run beside it is still running')
    // the integration profile carries the same two rules
    for (const p of [sandboxProfile(), sandboxProfile({ localOnly: true })]) assert.ok(p.includes('(deny signal)') && p.includes('(allow signal (target same-sandbox))'))
  } finally { outside.kill('SIGKILL'); neighbour.kill('SIGKILL'); await rm(dir, { recursive: true, force: true }) }
})

