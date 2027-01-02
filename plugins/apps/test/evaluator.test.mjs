import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { readFile } from 'node:fs/promises'
import { isolateRefunds, checkFault, describesScreen, ensureWritten, writeAhead, quotedSpans, evaluatedPlan, evaluatorDir, evaluatorPassed, evaluatorPrompt, evaluatorText, journeyProblem, journeyShown, journeyed, parseWritten, pastOf, planKey, planWords, readWritten, rewriteJourney, runJourneys, settingsKey, ungrounded, setupsText } from '../lib/evaluator.js'

const plan = {
  at: '2026-12-10T09:00:00.000Z',
  summary: 'A notes app: a panel with a field "New note" and a button "Add note", the notes listed under it with how many there are.',
  examples: [
    { id: 'e1', input: 'the user types "buy oat milk" and presses Add note', expect: 'the note is listed and the screen says 1 note' },
    { id: 'e2', input: 'the user adds a second note "call the bank"', expect: 'both notes are listed and the screen says 2 notes' },
  ],
  next: 3,
}

const bundle = { name: 'notes', role: 'app', build: true }

const answer = (more = {}) => JSON.stringify({
  journeys: [
    { example: 'e1', steps: [{ action: 'type', label: 'New note', text: 'buy oat milk' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: '1 note' }] },
    { example: 'e2', steps: [{ action: 'type', label: 'New note', text: 'call the bank' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: '2 notes' }] },
    {
      example: 'e1', held: true, joins: ['e1', 'e2'], steps: [
        { action: 'type', label: 'New note', text: 'buy oat milk' }, { action: 'click', text: 'Add note' },
        { action: 'type', label: 'New note', text: 'call the bank' }, { action: 'click', text: 'Add note' },
        { action: 'expect', text: '2 notes' },
      ],
    },
  ],
  ...more,
})

test('independent image generation can use new prompts while broken copies use their own exact recording', async () => {
  const { JourneyFixtures } = await import('../lib/fixtures.js')
  const first = { example: 'E1' }
  const next = { example: 'E2' }
  const generated = {
    origin: 'http://127.0.0.1:4321', method: 'POST', url: '/api/v3/images/generations',
    headers: { authorization: 'Bearer fixture' }, body: JSON.stringify({ model: 'fixture', prompt: 'a lake' }),
    status: 200, answerHeaders: {}, answer: Buffer.from(JSON.stringify({ data: [{ b64_json: 'AA==' }] })),
  }
  const fixtures = new JourneyFixtures()
  fixtures.remember(first, [generated], false)
  assert.equal(fixtures.replay(next, false), undefined)
  const another = { ...generated, body: JSON.stringify({ model: 'fixture', prompt: 'a mountain' }) }
  fixtures.remember(next, [another], false)
  assert.deepEqual(fixtures.replay(next, true).exchanges, [another])
  assert.equal(fixtures.replay(next, true).strict, true)
  for (const change of [{ origin: 'https://service.test' }, { status: 403 }, { url: '/posts' }, { answer: Buffer.from('{}') }]) {
    const changed = new JourneyFixtures()
    changed.remember(first, [{ ...generated, ...change }], false)
    assert.equal(changed.replay(next, false).strict, true)
  }
})

test('a Notion data-source query reads the fixture while other POSTs still isolate later journeys', async () => {
  const { JourneyFixtures } = await import('../lib/fixtures.js')
  const first = { example: 'E1' }
  const next = { example: 'E2' }
  const request = { method: 'POST', url: '/v1/data_sources/tasks/query?filter_properties=title', headers: { 'notion-version': '2026-12-01' }, body: '{}', answerHeaders: {} }
  const fixture = new JourneyFixtures()
  fixture.remember(first, [request], false)
  assert.equal(fixture.replay(next, false), undefined)
  assert.equal(fixture.replay(first, true).strict, true)
  for (const change of [{ headers: {} }, { url: '/v1/pages' }, { method: 'PATCH' }]) {
    const changed = new JourneyFixtures()
    changed.remember(first, [{ ...request, ...change }], false)
    assert.equal(changed.replay(next, false).strict, true)
  }
})

test('a Jira search and a Dropbox listing leave the fixture as it was; a comment and an upload do not', async () => {
  const { JourneyFixtures } = await import('../lib/fixtures.js')
  const after = url => {
    const fixture = new JourneyFixtures()
    fixture.remember({ example: 'E1' }, [{ method: 'POST', url, headers: {}, body: '{"jql":"project = HSP"}', answerHeaders: {} }], false)
    return fixture.replay({ example: 'E2' }, false)
  }
  for (const url of ['/rest/api/3/search/jql', '/rest/api/2/search?x=1', '/rest/api/3/search/approximate-count', '/2/files/list_folder', '/2/files/list_folder/continue']) assert.equal(after(url), undefined, url)
  for (const url of ['/rest/api/3/issue/HSP-1/comment', '/rest/api/3/issue', '/2/files/upload', '/2/files/list_folder/longpoll']) assert.equal(after(url)?.strict, true, url)
})

test('a held-out journey that filters and then writes is answered from the recordings of both examples', async t => {
  const { JourneyFixtures } = await import('../lib/fixtures.js')
  const { openTap } = await import('../lib/tap.js')
  const { createServer } = await import('node:http')
  const notes = ['a', 'b']
  const service = createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    if (req.method === 'POST') notes.push(body)
    res.end(String(req.url === '/notes?q=a' ? notes.filter(n => n === 'a').length : notes.length))
  })
  await new Promise(r => service.listen(0, '127.0.0.1', r))
  t.after(() => service.close())
  const origin = `http://127.0.0.1:${service.address().port}`
  const fixtures = new JourneyFixtures()
  const run = async (journey, calls) => {
    const replay = fixtures.replay(journey, false)
    const kept = []
    const tap = await openTap(origin, { keep: e => kept.push(e), ...(replay ? { replay } : {}) })
    const said = []
    for (const [url, body] of calls) said.push(await (await fetch(tap.url + url, body ? { method: 'POST', body } : {})).text())
    await tap.close()
    if (!replay) fixtures.remember(journey, kept, false)
    return { said, unknown: replay?.seen.unknown }
  }
  const open = ['/notes']
  const filter = ['/notes?q=a']
  const add = ['/notes', 'c']
  await run({ example: 'E1' }, [open, filter])
  await run({ example: 'E2' }, [open, add, open])
  const held = joins => ({ example: joins[0], held: true, joins })
  assert.deepEqual(await run(held(['E1', 'E2']), [open, filter, add, open]), { said: ['2', '1', '3', '3'], unknown: 0 }, 'the last read shows the note, and not the count from before it')
  assert.equal(notes.length, 3, 'the service was not written to again')
  assert.equal((await run(held(['E2', 'E1']), [open, add, open, filter])).unknown, 1, 'what the filter shows after the write was never recorded')
  assert.equal((await run(held(['E1', 'E3']), [open, filter])).unknown, 1, 'an example with no recording joins nothing')
})

test('a held-out journey of two examples that only read may make the same read for each of them', async t => {
  const { JourneyFixtures } = await import('../lib/fixtures.js')
  const { openTap } = await import('../lib/tap.js')
  const { createServer } = await import('node:http')
  const service = createServer((req, res) => res.end('12 issues'))
  await new Promise(r => service.listen(0, '127.0.0.1', r))
  t.after(() => service.close())
  const origin = `http://127.0.0.1:${service.address().port}`
  const fixtures = new JourneyFixtures()
  const run = async (journey, reads) => {
    const replay = fixtures.replay(journey, false)
    const kept = []
    const tap = await openTap(origin, { keep: e => kept.push(e), ...(replay ? { replay } : {}) })
    for (let i = 0; i < reads; i++) await (await fetch(tap.url + '/issues')).text()
    await tap.close()
    if (!replay) fixtures.remember(journey, kept, false)
    return replay?.seen.unknown
  }
  // The app reads the whole list when it opens and again for each filter, and filters it itself.
  await run({ example: 'E2' }, 2)
  await run({ example: 'E3' }, 2)
  // A note written by another example changes the stand-in, so what follows is answered from recordings.
  fixtures.remember({ example: 'E4' }, [], true)
  assert.equal(await run({ example: 'E2', held: true, joins: ['E2', 'E3'] }, 3), 0)
})

for (const [form, encode, decode] of [
  ['a form', f => new URLSearchParams(f).toString(), b => Object.fromEntries(new URLSearchParams(b))],
  ['JSON', JSON.stringify, JSON.parse],
]) test(`journeys share a stand-in whose refresh tokens work once, sent as ${form}`, async t => {
  const { JourneyFixtures } = await import('../lib/fixtures.js')
  const { openTap } = await import('../lib/tap.js')
  const { createServer } = await import('node:http')
  // A refresh token works once, and an access token for two reads.
  let refresh = 'first', made = 0
  const left = new Map()
  const service = createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const say = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (req.url === '/token') {
      if (decode(body).refresh_token !== refresh) return say(400, { error: 'invalid_grant' })
      refresh = `refresh-${++made}`
      left.set(`Bearer access-${made}`, 2)
      return say(200, { access_token: `access-${made}`, refresh_token: refresh })
    }
    const uses = left.get(req.headers.authorization) ?? 0
    if (!uses) return say(401, {})
    left.set(req.headers.authorization, uses - 1)
    say(200, { read: req.url })
  })
  await new Promise(r => service.listen(0, '127.0.0.1', r))
  t.after(() => service.close())
  const origin = `http://127.0.0.1:${service.address().port}`
  // The app starts with the token of its settings each time, and logs in again when it is refused.
  const app = async (url, reads, keeps = true) => {
    let token = 'first', access
    for (let i = 0; i < reads; i++) {
      for (let tries = 0; ; tries++) {
        const r = access && await fetch(`${url}/items?page=${i}`, { headers: { authorization: `Bearer ${access}` } })
        if (r?.status === 200) break
        if (tries > 1) return 'refused'
        const login = await fetch(`${url}/token`, { method: 'POST', body: encode({ grant_type: 'refresh_token', refresh_token: token }) })
        if (login.status !== 200) return 'refused'
        const answer = await login.json()
        access = answer.access_token
        if (keeps) token = answer.refresh_token
      }
    }
    return 'read'
  }
  const fixtures = new JourneyFixtures()
  const run = async (journey, reads, { copy = false, keeps = true } = {}) => {
    const replay = fixtures.replay(journey, copy)
    const kept = []
    const tap = await openTap(origin, { keep: e => kept.push(e), ...(replay ? { replay } : { forward: fixtures.forward() }) })
    const said = await app(tap.url, reads, keeps)
    await tap.close()
    if (!replay) fixtures.remember(journey, kept, false)
    return { said, live: !replay, unknown: replay?.seen.unknown ?? 0 }
  }
  const journeys = [[{ example: 'E1' }, 3], [{ example: 'E2' }, 5], [{ example: 'E3' }, 1], [{ example: 'E1', held: true, joins: ['E1', 'E2'] }, 6]]
  for (const [journey, reads] of journeys) assert.deepEqual(await run(journey, reads), { said: 'read', live: true, unknown: 0 })
  const logins = made
  for (const [journey, reads] of journeys) assert.deepEqual(await run(journey, reads, { copy: true }), { said: 'read', live: false, unknown: 0 }, 'a broken copy is answered from the recording')
  assert.equal(made, logins, 'and never logs in to the stand-in')
  assert.equal((await run({ example: 'E4' }, 3, { keeps: false })).said, 'refused', 'an app that does not keep its new token is refused')
})

test('a retry whose texts the example does not quote is refused: no screen shows a description', async () => {
  const { unquotedRetry } = await import('../lib/evaluator.js')
  const example = { id: 'E4', input: 'press "Retry summary"', expect: 'shows "Summary failed", then the header reads “20 of 20 summarised”' }
  const retry = { failure: 'Summary failed', button: 'Retry summary', recovery: '20 of 20 summarised' }
  assert.equal(unquotedRetry({ ...example, retry }), undefined)
  assert.equal(unquotedRetry(example), undefined)
  assert.match(unquotedRetry({ ...example, retry: { ...retry, recovery: 'The header reads "20 of 20 summarised".' } }), /^E4: retry\.recovery/)
  assert.match(unquotedRetry({ ...example, retry: { ...retry, failure: 'Failed' } }), /^E4: retry\.failure/)
})

test('only a granted token request is a login that changes nothing', async () => {
  const { JourneyFixtures } = await import('../lib/fixtures.js')
  const login = { origin: 'http://127.0.0.1:4321', method: 'POST', url: '/token', headers: {}, body: 'grant_type=client_credentials', status: 200, answerHeaders: {}, answer: Buffer.from('{"access_token":"a"}') }
  const isolates = change => {
    const fixtures = new JourneyFixtures()
    fixtures.remember({ example: 'E1' }, [{ ...login, ...change }], false)
    return fixtures.replay({ example: 'E2' }, false) !== undefined
  }
  assert.equal(isolates({}), false)
  for (const change of [{ status: 400 }, { answer: Buffer.from('{}') }, { answer: Buffer.from('null') }, { body: 'grant_type=authorization_code&code=c' }, { body: 'null' }, { body: '{"title":"a note"}' }]) assert.equal(isolates(change), true, JSON.stringify(change))
})

test('a starting count is checked only against a complete, unfiltered first page', async () => {
  const { startingCount } = await import('../lib/fixtures.js')
  const step = { action: 'expect', text: '520 products' }
  const request = (pageInfo, after = null, field = 'products(first: 250, after: $after)') => ({
    method: 'POST', status: 200,
    body: JSON.stringify({ query: `query Catalog($after: String) { ${field} { nodes { id } pageInfo { hasNextPage } } }`, variables: { after } }),
    answer: Buffer.from(JSON.stringify({ data: { products: { nodes: Array(12).fill({ id: 1 }), pageInfo } } })),
  })
  const check = e => startingCount('Open a catalog holding 520 products', [step], [e])(step)
  assert.match(check(request({ hasNextPage: false })), /12 products.*520 products/)
  assert.equal(check(request({ hasNextPage: true })), undefined)
  assert.equal(check(request({ hasNextPage: false }, 'cursor')), undefined)
  assert.equal(check(request({ hasNextPage: false }, null, 'products(first: 250, query: "active")')), undefined)
  assert.equal(startingCount('Filter items', [step], []), undefined)
  assert.equal(startingCount('Open 520 products', [{ action: 'click', text: 'Filter' }, step], []), undefined)
})

test('separate confirmations use fresh simulator runs and never count as shared evidence', async () => {
  const write = example => ({ example, steps: [{ action: 'click', text: 'Confirm refund' }] })
  const read = { example: 'E1', steps: [{ action: 'expect', text: 'Charges' }] }
  const held = { ...write('E2'), held: true, joins: ['E2', 'E3'] }
  const written = { plan: 'p', journeys: [read, write('E2'), write('E3'), held] }
  const isolated = isolateRefunds(written)
  const ran = []
  const result = await runJourneys(isolated, async j => {
    ran.push(j.example)
    return { ok: true, steps: [] }
  })
  assert.deepEqual(ran, ['E1'])
  assert.deepEqual(journeyed(isolated, result), ['E1'])
  assert.match(setupsText(isolated.journeys), /E2: a fresh.*\n  - E3: a fresh/)
  assert.match(evaluatorText(result), /held-out check was set aside/)
  assert.equal(written.journeys[1].setup, undefined)
  assert.equal(isolateRefunds({ plan: 'p', journeys: [write('E2'), write('E3')] }).journeys[0].setup, undefined)
  const independent = { plan: 'p', journeys: [read, { ...write('E2'), setup: 'one pending charge' }] }
  assert.deepEqual(isolateRefunds(independent), independent)
})

test('a proven starting mismatch stops the shared run and gives no credit to skipped examples', async () => {
  const written = { journeys: ['E1', 'E2', 'E3'].map(example => ({ example, steps: [] })) }
  const run = await runJourneys(written, async j => ({
    ok: j.example === 'E1', setupMismatch: j.example === 'E2' ? 'count' : undefined, steps: [],
  }))
  assert.equal(run.notRun, 1)
  assert.equal(evaluatorPassed(run), false)
  assert.deepEqual(journeyed(written, run), ['E1'])
  assert.match(evaluatorText(run), /stand-in has the wrong starting data/)
  assert.doesNotMatch(evaluatorText(run), /Make the screen/)
})

test('a message an example gives is refused when nothing says it is the screen\'s own words', async () => {
  const { unlistedWording } = await import('../lib/evaluator.js')
  const screen = { controls: [], shows: ['Uploading…', 'Enter a title before you publish.'] }
  const said = expect => unlistedWording({ id: 'E5', input: 'press Upload', expect }, screen)
  assert.equal(said('Nothing is sent to OneDrive and the panel shows Choose a file to upload first.'), 'Choose a file to upload first')
  assert.equal(said('The screen says Microsoft Graph refused the access token (HTTP 401).'), 'Microsoft Graph refused the access token (HTTP 401)')
  for (const fine of ['the panel shows "Choose a file to upload first."', 'the panel shows Enter a title before you publish.', 'the row shows Refunded and has no Refund button any more.', 'it shows Casey Morgan, Team Support, Hours 32 and the cost', 'the row shows its title and a link', 'the panel shows Choose a file.']) assert.equal(said(fine), undefined, fine)
})

test('a list whose plan names no item is named with what it needs, when its journey finds only a count', () => {
  const plan = { summary: 'pages', examples: [{ id: 'e1', input: 'open it', expect: 'every page as a row, with the count, e.g. 12 pages' }, { id: 'e2', input: 'press Publish with no title', expect: 'it says "Enter a title."; the row Roadmap stays' }] }
  const screen = { controls: [{ label: 'Publish', kind: 'button' }], shows: ['12 pages', 'Page 7', 'Enter a title.'] }
  const write = (text, unclear) => parseWritten(JSON.stringify({ journeys: [
    { example: 'e1', steps: [{ action: 'expect', text }] },
    { example: 'e2', steps: [{ action: 'click', text: 'Publish' }, { action: 'expect', text: 'Enter a title.' }] },
    { example: 'e1', held: true, joins: ['e1', 'e2'], steps: [{ action: 'expect', text }, { action: 'click', text: 'Publish' }, { action: 'expect', text: 'Enter a title.' }] },
  ], unclear }), plan, 'notes', screen)
  const needs = [{ example: 'e1', needs: 'one item the list then shows' }]
  const counted = write('pages', needs)
  assert.equal(counted.problem, undefined)
  assert.deepEqual(counted.written.unclear, needs)
  assert.equal(counted.written.journeys[0].example, 'e1', 'and its journey is kept')
  assert.equal(write('Roadmap', needs).written.unclear, undefined, 'an item is named after all')
  assert.deepEqual(write('pages', []).written.unclear, needs, 'said by the host when the evaluator does not')
  for (const item of ['Roadmap', 'Page 7']) assert.equal(write(item, []).written.unclear, undefined, item)
})

test('an example left out for want of a value is named with what it needs', async () => {
  const three = { ...plan, examples: [...plan.examples, { id: 'e3', input: 'type a status and press Apply', expect: 'only those rows stay' }] }
  const given = { ...JSON.parse(answer()), questions: ['e3 names no status'], unclear: [{ example: 'e3', needs: 'a status and its count' }, { example: 'e1', needs: 'it has a journey' }, { example: 'e9', needs: 'no such example' }] }
  const parsed = parseWritten(JSON.stringify(given), three)
  assert.deepEqual(parsed.written.unclear, [{ example: 'e3', needs: 'a status and its count' }])
  assert.equal(parseWritten(JSON.stringify({ ...given, outside: ['e3'] }), three).written.unclear, undefined, 'the chat shows that one')
  const four = { ...three, examples: [...three.examples, { id: 'e4', input: 'press Sort', expect: 'the rows are sorted' }] }
  const two = parseWritten(JSON.stringify({ ...given, questions: ['e3 and e4 lack values'], unclear: [...given.unclear, { example: 'e4', needs: 'the first row' }] }), four)
  assert.match(two.problem, /Only one example may be left/)
  assert.deepEqual(two.unclear.map(u => u.example), ['e3', 'e4'])
})

test('what an unusable answer says the plan lacks is kept when the next answer fills the gap', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'unclear-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const vague = { ...plan, examples: [...plan.examples, { id: 'e3', input: 'type a status and press Apply', expect: 'only those rows stay' }, { id: 'e4', input: 'press Add note on a row', expect: 'it says Note added' }] }
  const good = JSON.parse(answer())
  const unclear = [{ example: 'e3', needs: 'a status and its count' }, { example: 'e4', needs: 'the row' }]
  const filled = ['e3', 'e4'].map(example => ({ ...good.journeys[0], example }))
  const answers = [{ ...good, questions: ['e3 and e4 lack values'], unclear }, { ...good, journeys: [...good.journeys, ...filled], unclear: [] }]
  const ask = async () => JSON.stringify(answers.shift())
  assert.deepEqual((await ensureWritten({ dir, bundle, plan: vague, ask })).written?.unclear, unclear)
  assert.equal(answers.length, 0)
  assert.deepEqual((await readWritten(dir)).unclear, unclear, 'and kept with the journeys')
})

test('a sample named without its folder is the one file of that name in the bundle', async t => {
  const { screenFor } = await import('../lib/tools.js')
  const dir = await mkdtemp(join(tmpdir(), 'sample-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const d of ['test/sample', 'node_modules/x']) await mkdir(join(dir, d), { recursive: true })
  for (const f of ['test/sample/notes.txt', 'node_modules/x/notes.txt']) await writeFile(join(dir, f), 'x')
  const at = file => screenFor(dir, [{ action: 'upload', label: 'File', file }])[0].file
  assert.equal(at('notes.txt'), join(dir, 'test/sample/notes.txt'))
  assert.equal(at('test/notes.txt'), join(dir, 'test/notes.txt'), 'a path is taken as it is')
  assert.equal(at('other.txt'), join(dir, 'other.txt'))
  await writeFile(join(dir, 'test/notes.txt'), 'y')
  assert.equal(at('notes.txt'), join(dir, 'notes.txt'), 'two files of that name: neither is guessed')
})

test('journeys taken in another order leave the same trace', async () => {
  const written = { journeys: ['E1', 'E2'].map(example => ({ example, steps: [] })) }
  const trial = async () => ({ ok: true, steps: [] })
  assert.equal((await runJourneys(written, trial, { failedBefore: ['E2'] })).trace, (await runJourneys(written, trial)).trace)
})

test('a journey the recording cannot answer is owed to a run by itself, and the others go on', async () => {
  const written = { journeys: [...['E1', 'E2', 'E3'].map(example => ({ example, steps: [] })), { example: 'E1', held: true, joins: ['E1', 'E2'], steps: [] }] }
  const lacks = j => j.held || j.example === 'E2'
  const trial = async j => lacks(j) ? { ok: false, setupMismatch: 'recording', steps: [] } : { ok: true, steps: [] }
  const run = await runJourneys(written, trial)
  assert.equal(evaluatorPassed(run), true)
  assert.deepEqual([run.journeys, run.passed, run.notRun, run.setupMismatch], [2, 2, undefined, undefined])
  assert.deepEqual(journeyed(run.written, run), ['E1', 'E3'], 'the run shows nothing of E2')
  assert.match(setupsText(run.written.journeys), /- E2: .*fresh stand-in/)
  assert.match(evaluatorText(run), /held-out check was set aside: the recording/)
  const ran = []
  await runJourneys(run.written, async j => { ran.push(j.example); return { ok: true, steps: [] } })
  assert.deepEqual(ran, ['E1', 'E3'], 'the next run leaves it out too')
})

test('a retry names the data service even when different services share a local server', async () => {
  const { retryService } = await import('../lib/evaluator.js')
  const origin = 'http://127.0.0.1:1234'
  const settings = [{ trialSummaryUrl: origin + '/summary' }, { baseUrl: origin + '/api/v1/', recordsUrl: origin + '/records' }]
  const primary = retryService('baseUrl', settings)
  assert.equal(primary({ origin, url: '/api/v1/items/9?detail=true' }), true)
  assert.equal(primary({ origin, url: '/api/v1?key=5' }), true)
  assert.equal(primary({ origin, url: '/api/v10/items/9' }), false)
  assert.equal(primary({ origin, url: '/summary?id=9' }), false)
  assert.equal(primary({ origin: 'http://127.0.0.1:9999', url: '/api/v1/items/9' }), false)
  assert.equal(retryService('recordsUrl', settings)({ origin, url: '/records/9' }), true)
  assert.equal(retryService('absent', settings), undefined)
  const shared = retryService('baseUrl', [{ baseUrl: origin, trialSummaryUrl: origin + '/summary' }])
  assert.equal(shared({ origin, url: '/summary?id=9' }), false)
  assert.equal(shared({ origin, url: '/api/v1/items/9' }), true)
})

test('a retry must recover the same failed read after the click', async () => {
  const { retryEvidence } = await import('../lib/evaluator.js')
  const retry = { failure: 'Failed', button: 'Retry', recovery: 'Saved' }
  const check = (before, after) => {
    const requests = []
    const proof = retryEvidence(retry, requests)
    const get = (status, url = '/item/1') => ({ method: 'GET', url, origin: 'service', status })
    requests.push(get(503))
    proof.afterStep({ action: 'expect', text: 'Failed' })
    requests.push(...before.map(status => get(status)))
    proof.beforeStep({ action: 'click', text: 'Retry' })
    requests.push(...after.map(url => get(200, url)))
    proof.afterStep({ action: 'expect', text: 'Saved' })
    return proof.passed()
  }
  assert.equal(check([], ['/item/1']), true)
  assert.equal(check([200], []), false)
  assert.equal(check([], ['/item/2']), false)
  assert.equal(check([], ['/item/1', '/item/1']), false)
  assert.equal(check([], []), false)
})

test('a user-controlled retry needs the failure, a single click and the recovered result in order', async () => {
  const { showsRetry } = await import('../lib/evaluator.js')
  const retry = { failure: 'Failed', button: 'Retry', recovery: 'Saved' }
  const failed = { action: 'expect', text: 'Failed' }
  const clicked = { action: 'click', text: 'Retry' }
  const saved = { action: 'expect', text: 'Saved' }
  assert.equal(showsRetry([failed, clicked, saved], retry), true)
  assert.equal(showsRetry([clicked, failed, saved], retry), false)
  assert.equal(showsRetry([failed, clicked, clicked, saved], retry), false)
  assert.equal(showsRetry([failed, clicked], retry), false)
})

test('the prompt shows the app and the examples, and never the workspace', () => {
  const { system, user } = evaluatorPrompt(bundle, plan)
  assert.match(user, /The app: notes/)
  assert.match(user, /e1: given the user types/)
  assert.match(user, /e2: /)
  assert.match(system, /You never see the app's code/)
  // What a person does, and nothing a model is asked to grade.
  assert.match(system, /"action": "expect"/)
  assert.doesNotMatch(system, /screenshot|judge|picture/i)
})

test('a usable answer is one journey per example and one held-out journey that joins two', () => {
  const parsed = parseWritten(answer({ questions: ['the plan does not say what an empty note does'] }), plan)
  assert.ok(!('problem' in parsed), JSON.stringify(parsed))
  assert.equal(parsed.written.journeys.length, 3)
  assert.equal(parsed.written.plan, planKey(plan))
  const held = parsed.written.journeys.at(-1)
  assert.equal(held.held, true)
  assert.deepEqual(held.joins, ['e1', 'e2'])
  assert.equal(held.steps.length, 5)
  assert.deepEqual(parsed.questions, ['the plan does not say what an empty note does'])
})

test('an answer is refused when an example has no journey, the held-out one is missing, or a journey does not end in what the screen shows', () => {
  const one = JSON.parse(answer())
  assert.match(parseWritten(JSON.stringify({ journeys: one.journeys.filter(j => j.example !== 'e2' || j.held) }), plan).problem, /no usable journey for example e2/)
  assert.match(parseWritten(JSON.stringify({ journeys: one.journeys.filter(j => !j.held) }), plan).problem, /no held-out journey/)
  const noEnd = structuredClone(one)
  noEnd.journeys[0].steps = noEnd.journeys[0].steps.slice(0, 2)
  assert.match(parseWritten(JSON.stringify(noEnd), plan).problem, /no usable journey for example e1/)
  // An example the panel does not show is left out only when a question names it.
  const dropped = { journeys: JSON.parse(answer()).journeys.filter(j => j.example !== 'e2' || j.held) }
  assert.match(parseWritten(JSON.stringify(dropped), plan).problem, /no usable journey for example e2/)
  // Named there, the example is let go. The held-out journey may still do its steps: the panel can,
  // though the plan gives no text to end a journey of its own on.
  const askedAbout = parseWritten(JSON.stringify({ ...dropped, questions: ['e2 is the user asking the agent in the chat, which the panel does not show'] }), plan)
  assert.ok(!('problem' in askedAbout), JSON.stringify(askedAbout))
  assert.deepEqual(askedAbout.written.journeys.map(j => [j.example, Boolean(j.held)]), [['e1', false], ['e1', true]])
  // One whose setup the panel cannot reach is never joined. With one journey left there are no two to
  // join, so none is asked for: an answer no wording of it could mend would be refused for ever.
  const alone = parseWritten(JSON.stringify({ ...dropped, questions: ['e2 starts from another account'], outside: ['e2'] }), plan)
  assert.ok(!('problem' in alone), JSON.stringify(alone))
  assert.deepEqual(alone.written.journeys.map(j => [j.example, Boolean(j.held)]), [['e1', false]])
  // With another example left to join, the same answer is usable and the question comes back with it.
  const three = { ...plan, examples: [...plan.examples, { id: 'e3', input: 'the user asks the agent "what are my notes?" in the chat', expect: 'the agent lists both notes' }], next: 4 }
  const chat = parseWritten(JSON.stringify({ ...JSON.parse(answer()), questions: ['e3 is the user asking the agent in the chat, which the panel does not show'] }), three)
  assert.ok(!('problem' in chat), JSON.stringify(chat))
  assert.deepEqual(chat.written.journeys.map(j => j.example), ['e1', 'e2', 'e1'])
  assert.equal(chat.questions.length, 1)
  // Two left to questions is refused: a gate the evaluator can empty by asking is no gate.
  const four = { ...three, examples: [...three.examples, { id: 'e4', input: 'the user presses Add note with the field empty', expect: 'the screen says a note cannot be empty' }], next: 5 }
  const two = parseWritten(JSON.stringify({ ...JSON.parse(answer()), questions: ['e3 is asked in the chat', 'e4 has no wording in the plan'] }), four)
  assert.match(two.problem, /no journey for examples e3, e4. Only one example may be left to a question/)
  // Unless the panel cannot reach the setup: a plan may put two examples behind a key the service
  // refuses and a second spreadsheet, and one allowance between them forces a journey for the other
  // that cannot pass whatever the app does, asking for a refused key beside a working one.
  const far = { ...JSON.parse(answer()), questions: ['e3 starts from a key the service refuses, set outside the panel', 'e4 starts from a second spreadsheet, set outside the panel'], outside: ['e3', 'e4'] }
  const spared = parseWritten(JSON.stringify(far), four)
  assert.ok(!('problem' in spared), JSON.stringify(spared))
  assert.deepEqual(spared.written.journeys.map(j => j.example), ['e1', 'e2', 'e1'], 'the examples the panel does reach still carry journeys, the held-out one among them')
  // With two journeys it is asked for, and the refusal says what is wrong with the one written and what it may join.
  const joins = ids => { const v = structuredClone(far); v.journeys.find(j => j.held).joins = ids; return parseWritten(JSON.stringify(v), four).problem }
  assert.match(joins(['e1', 'e3']), /its held-out journey joins e1, e3, and must join two different examples.*The examples it may join: e1, e2$/)
  assert.match(joins(['e1', 'e1']), /must join two different examples/)
  assert.match(parseWritten(JSON.stringify({ ...far, journeys: far.journeys.filter(j => !j.held) }), four).problem, /no held-out journey.*The examples it may join: e1, e2$/)
  // Naming it there is not enough on its own: a question must say what it needs set, so the user hears it.
  assert.match(parseWritten(JSON.stringify({ ...far, questions: ['e3 starts from a key the service refuses, set outside the panel'] }), four).problem, /no usable journey for example e4/)
  // The allowance of one stands beside it, and no more: of three left out with one named in
  // "outside", the panel could have shown two, which is one more than asking may let go.
  const five = { ...four, examples: [...four.examples, { id: 'e5', input: 'the user presses Add note twice', expect: 'the screen shows both notes' }], next: 6 }
  const mixed = { ...JSON.parse(answer()), questions: ['e3 starts from a key the service refuses, set outside the panel', 'e4 has no wording in the plan', 'e5 has no wording in the plan'], outside: ['e3'] }
  assert.match(parseWritten(JSON.stringify(mixed), five).problem, /no journey for examples e4, e5. Only one example may be left to a question/)
  // A step missing its parts cannot run: asked again, rather than left out of the journey.
  const typeless = structuredClone(one)
  delete typeless.journeys[0].steps.find(s => s.action === 'type').text
  assert.match(parseWritten(JSON.stringify(typeless), plan).problem, /this step of its answer is missing its parts/)
  assert.match(parseWritten(JSON.stringify(typeless), plan).problem, /"action":"type"/, 'the step is quoted, so an answer asked again can find it')
  // A "type" of no text is the step that clears the field, and the screen does that (screen.ts).
  const cleared = structuredClone(one)
  cleared.journeys[0].steps.find(s => s.action === 'type').text = ''
  const kept = parseWritten(JSON.stringify(cleared), plan)
  assert.ok(!('problem' in kept), kept.problem)
  assert.equal(kept.written.journeys[0].steps.find(s => s.action === 'type').text, '', 'the empty text is kept, not dropped')
  // Nothing but a step a person takes: no CSS selector, and no action of its own invention.
  const odd = structuredClone(one)
  odd.journeys[0].steps = [{ action: 'evaluate', selector: '#count', text: 'x' }, ...odd.journeys[0].steps]
  const ok = parseWritten(JSON.stringify(odd), plan)
  assert.ok(!('problem' in ok))
  assert.deepEqual(ok.written.journeys[0].steps.map(s => s.action), ['type', 'click', 'expect'])
  assert.equal(ok.written.journeys[0].steps.some(s => s.selector), false)
  assert.match(parseWritten('not json', plan).problem, /not one JSON object/)
})

test('a journey may name only what the plan says: a label, a button or a message it does not name is refused', () => {
  const words = planWords(plan)
  assert.deepEqual(ungrounded({ action: 'click', text: 'Add note' }, words), [])
  assert.deepEqual(ungrounded({ action: 'click', text: 'Export CSV' }, words), ['Export CSV'])
  // What the user types is theirs to choose: only the field's label must come from the plan.
  assert.deepEqual(ungrounded({ action: 'type', label: 'New note', text: 'anything at all' }, words), [])
  assert.deepEqual(ungrounded({ action: 'type', label: 'Due date', text: 'buy oat milk' }, words), ['Due date'])
  const invented = JSON.parse(answer())
  invented.journeys[1].steps.push({ action: 'expect', text: 'Saved to the cloud' })
  assert.match(parseWritten(JSON.stringify(invented), plan).problem, /"Saved to the cloud", which the plan does not say/)
})

test('what a failed journey\'s earlier steps could not tell apart is in the report', async () => {
  const written = { plan: 'p', journeys: [{ example: 'E3', steps: [{ action: 'click', text: 'Retry' }, { action: 'expect', text: 'Summary saved' }] }] }
  const run = await runJourneys(written, async () => ({ ok: false, steps: [{ step: 'click "Retry"', ok: true, note: '2 controls on the screen read "Retry", and the first of them in the page\'s order was pressed' }, { step: 'expect "Summary saved"', ok: false, detail: 'not shown within 10 s' }] }))
  assert.deepEqual(run.failures[0].notes, ['2 controls on the screen read "Retry", and the first of them in the page\'s order was pressed'])
  assert.match(evaluatorText(run), /✗ E3\n  the screen stopped at: expect "Summary saved"\n  not shown within 10 s\n  before it: 2 controls on the screen read "Retry"/)
  // The picture of the screen where a journey stopped is named, so it is looked at before the app is changed.
  const pictured = await runJourneys(written, async () => ({ ok: false, picture: '/runs/s/trials/2/journey-1/screen.png', steps: [{ step: 'expect "Summary saved"', ok: false, detail: 'not shown' }] }))
  assert.match(evaluatorText(pictured), /a picture of the screen where it stopped: \/runs\/s\/trials\/2\/journey-1\/screen\.png \(look at it with read_image/)
})

test('a run after a failed one tries the journeys that failed first, and stops when one fails again', async () => {
  const j = (example, held) => ({ example, ...(held ? { held: true, joins: ['E1', 'E3'] } : {}), steps: [{ action: 'click', text: 'Go' }, { action: 'expect', text: 'Done' }] })
  const written = { plan: 'p', journeys: [j('E1'), j('E2'), j('E3'), j('E1', true)] }
  const ran = []
  const failing = new Set(['E3'])
  const trial = async journey => { ran.push(journey.held ? 'held' : journey.example); const ok = !failing.has(journey.example) || journey.held; return { ok, steps: [{ step: 'expect "Done"', ok, ...(ok ? {} : { detail: 'not shown' }) }] } }
  const again = await runJourneys(written, trial, { failedBefore: ['E3', 'held'] })
  assert.deepEqual(ran, ['E3'], 'E3 failed again first, so nothing else ran')
  assert.equal(again.journeys, 1)
  assert.equal(again.notRun, 3)
  assert.equal(evaluatorPassed(again), false)
  assert.match(evaluatorText(again), /3 other journeys were not run: the journeys that failed last time ran first, and one failed again/)
  assert.deepEqual(again.written.journeys.map(x => x.held ? 'held' : x.example), ['E1', 'E2', 'E3', 'held'], 'kept in the order written')
  // Fixed, the ones that failed go first and then every other runs: a pass is a pass of all of them.
  failing.clear(); ran.length = 0
  const fixed = await runJourneys(written, trial, { failedBefore: ['E3', 'held'] })
  assert.deepEqual(ran, ['E3', 'held', 'E1', 'E2'])
  assert.equal(fixed.notRun, undefined)
  assert.equal(evaluatorPassed(fixed), true)
  assert.equal(fixed.journeys, 4)
})

test('journeys written ahead at agreement are what the evaluator trial reads, and a trial that comes while they are written waits for them', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-eval-'))
  let asked = 0
  let release
  const gate = new Promise(r => { release = r })
  const ask = async () => { asked += 1; await gate; return answer() }
  writeAhead({ dir, bundle, plan, ask })
  const trial = ensureWritten({ dir, bundle, plan, ask })
  release()
  const got = await trial
  assert.ok(!('problem' in got))
  assert.equal(asked, 1, 'the model is asked once, by the writing ahead')
  assert.deepEqual(await readWritten(dir), got.written)
  // The model's questions are kept with the journeys, so the plan shown again still asks them.
  const qdir = await mkdtemp(join(tmpdir(), 'apps-eval-'))
  await ensureWritten({ dir: qdir, bundle, plan, ask: async () => answer({ questions: ['what does an empty note do?'] }) })
  const read = await ensureWritten({ dir: qdir, bundle, plan, ask: async () => { throw new Error('asked again') } })
  assert.deepEqual(read.questions, ['what does an empty note do?'])
  // A plan changed after the writing ahead began gets journeys of its own.
  const changed = { ...plan, summary: `${plan.summary} Notes are kept between visits.` }
  let late
  const slow = new Promise(r => { late = r })
  const dir2 = await mkdtemp(join(tmpdir(), 'apps-eval-'))
  writeAhead({ dir: dir2, bundle, plan, ask: async () => { await slow; return answer() } })
  const next = ensureWritten({ dir: dir2, bundle, plan: changed, ask: async () => answer() })
  late()
  assert.equal((await next).written.plan, planKey(changed))
})

test('the checks are written once for a plan, kept where the builder cannot read them, and written again when the plan changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-eval-'))
  let asked = 0
  const ask = async () => { asked += 1; return answer() }
  const first = await ensureWritten({ dir, bundle, plan, ask })
  assert.ok(!('problem' in first))
  assert.equal(asked, 1)
  assert.equal((await ensureWritten({ dir, bundle, plan, ask })).written.journeys.length, 3)
  assert.equal(asked, 1, 'the same plan is not written again')
  assert.deepEqual(await readWritten(dir), first.written)
  // Recorded again with the same words, it is the same plan: nothing is written again.
  await ensureWritten({ dir, bundle, plan: { ...plan, at: '2026-12-10T11:00:00.000Z', changedAt: '2026-12-10T11:00:00.000Z' }, ask })
  assert.equal(asked, 1)
  const changed = { ...plan, summary: `${plan.summary} Notes are kept between visits.` }
  assert.equal((await ensureWritten({ dir, bundle, plan: changed, ask })).written.plan, planKey(changed))
  assert.equal(asked, 2)
  assert.notEqual(planKey(changed), planKey(plan))
  // What the model was asked and answered is kept beside the journeys, and each set by its plan.
  const asks = (await readFile(join(dir, 'asks.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l))
  assert.match(asks[0].system, /You write the checks/)
  assert.equal(asks.length, 3)
  assert.equal(asks[1].plan, planKey(plan))
  assert.match(asks[1].answer, /"journeys"/)
  assert.deepEqual(JSON.parse(await readFile(join(dir, `journeys-${planKey(plan)}.json`), 'utf8')), first.written)
  // Under the apps home, which gate.ts keeps the agent out of.
  assert.match(evaluatorDir('s1', 'notes', { HOME: '/h', DSH_HOME: '/h/.dsh' }), /dsh-apps\/evaluator\/s1\/notes$/)
})

test('an answer that cannot be used is asked for once more, with what was wrong', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-eval-'))
  const seen = []
  const ask = async (_system, user) => { seen.push(user); return seen.length === 1 ? JSON.stringify({ journeys: [] }) : answer() }
  const out = await ensureWritten({ dir, bundle, plan, ask })
  assert.ok(!('problem' in out))
  assert.equal(seen.length, 2)
  assert.match(seen[1], /Your last answer could not be used: it wrote no usable journey/)
  const bad = await ensureWritten({ dir: await mkdtemp(join(tmpdir(), 'apps-eval-')), bundle, plan, ask: async () => 'no' })
  assert.match(bad.problem, /not one JSON object/)
  const dead = await ensureWritten({ dir, bundle, plan: { ...plan, summary: 'Another app.' }, ask: async () => { throw new Error('no model') } })
  assert.match(dead.problem, /the model could not be asked: no model/)
})

test('a run is the journeys the screen answered; the builder is told the step that stopped one, and of the held-out one where it stopped and never its words', async () => {
  const { written } = parseWritten(answer(), plan)
  const pass = await runJourneys(written, async () => ({ ok: true, steps: [{ step: 'click "Add note"', ok: true }] }))
  assert.equal(evaluatorPassed(pass), true)
  assert.equal(pass.passed, 3)
  assert.match(evaluatorText(pass), /^Evaluator passed: 3\/3 journeys/)

  const run = await runJourneys(written, async j => j.example === 'e2' || j.held
    ? { ok: false, steps: [{ step: 'type "call the bank" into the field "New note"', ok: true }, { step: 'expect "2 notes"', ok: false, detail: 'not shown within 10 s. Shown instead: 1 note | buy oat milk' }] }
    : { ok: true, steps: [{ step: 'expect "1 note"', ok: true }] })
  assert.equal(evaluatorPassed(run), false)
  assert.equal(run.passed, 1)
  const text = evaluatorText(run)
  assert.match(text, /Evaluator FAILED: 1\/3/)
  assert.match(text, /✗ e2\n  the screen stopped at: expect "2 notes"\n  not shown within 10 s/)
  assert.match(text, /the held-out journey failed\. It does what examples e1 and e2 do in one run/)
  // Where it stopped and what the screen showed: enough to act on, without the text it expects.
  assert.match(text, /Where it stopped: the result of the last thing done was not shown\. The screen showed: 1 note \| buy oat milk/)
  assert.doesNotMatch(text.split('held-out journey failed')[1].split('✗ e2')[0], /2 notes/)
  // Nothing of the held-out journey's own steps or words.
  assert.doesNotMatch(text.split('held-out journey failed')[1], /call the bank/)
  assert.match(text, /Do not fit the screen to the words above/)
  // The row the held-out journey looked in is its own too: the builder is told only what the screen showed.
  const inRow = await runJourneys(written, async j => j.held
    ? { ok: false, steps: [{ step: 'expect "Refunded" in the row "Pro plan"', ok: false, detail: 'not shown within 10 s: no row on the screen (of a table or a list) shows "Pro plan" once, in those words. Shown instead: Starter' }] }
    : { ok: true, steps: [] })
  assert.match(evaluatorText(inRow), /The screen showed: Starter\./)
  assert.doesNotMatch(evaluatorText(inRow), /Pro plan|Refunded/)
  // A trace two runs can be compared by (mutants.ts), and not for the builder.
  assert.match(run.trace, /e1: ✓ expect "1 note"/)
  assert.match(run.trace, /\(held\)/)

  const dead = await runJourneys(written, async () => ({ ok: false, unloadable: true, steps: [], why: 'the app did not load' }), { stopAtFailure: true })
  assert.equal(dead.unloadable, true)
  assert.equal(dead.failures.length, 1, 'it stops at the first failure')
  assert.match(evaluatorText(dead), /the app did not load/)
})

test('a run shows only the examples that have a journey of their own: one left to a question stays owed', async () => {
  const step = [{ action: 'click', text: 'Add' }, { action: 'expect', text: '1 note' }]
  // e3 was left to a question: it has no journey, and the held-out one is no example's own.
  const written = { journeys: [{ example: 'e1', steps: step }, { example: 'e2', steps: step }, { example: 'e1', held: true, joins: ['e1', 'e2'], steps: step }] }
  assert.deepEqual(journeyed(written, { failures: [] }), ['e1', 'e2'])
  assert.deepEqual(journeyed(written, { failures: [{ example: 'e2' }] }), ['e1'])
  assert.deepEqual(journeyed(written, { failures: [{ example: 'e1', held: true }] }), ['e1', 'e2'], 'the held-out journey failing takes nothing from the example it names first')
})

test('with the evaluator on, the gate lets an app of the plan in only on a passing evaluator run of it as it is, and the checklist asks for one', async () => {
  const { installGate } = await import('../lib/gate.js')
  const { checklist } = await import('../lib/plan.js')
  const { emptyRecord } = await import('../lib/runs.js')
  const root = await mkdtemp(join(tmpdir(), 'apps-evaluator-gate-'))
  const dir = join(root, 'notes')
  await mkdir(dir)
  await writeFile(join(dir, 'package.json'), '{"name":"notes"}')
  const approved = { ...plan, approved: true, changedAt: plan.at, bundles: [{ ...screened, kind: 'app' }] }
  const record = { ...emptyRecord('s1', 'apps'), plan: approved, cwd: root }
  // The builder's own app trial passed.
  record.trials.push({ at: '2026-12-10T09:30:00.000Z', dir, ok: true, folder: '/r/s1/trials/1', kind: 'app', fingerprint: 'aaaa', toolsReturned: ['list_notes'], examples: ['e1', 'e2'] })
  const gate = evaluator => installGate({ tool: 'plugin_manager', args: { action: 'install_bundle', target: dir }, cwd: root, record, fingerprint: async () => 'aaaa', requiredKind: async () => 'app', declaredTools: async () => ['list_notes'], usesModel: async () => false, evaluator })
  assert.equal((await gate(false)).kind, 'allow', 'off: the builder\'s own passing trial is enough')
  const refused = await gate(true)
  assert.equal(refused.kind, 'deny')
  assert.match(refused.reason, /only once the evaluator's journeys pass on its screen as it is now.*Run apps_trial with `evaluator: true`/s)
  record.trials.push({ at: '2026-12-10T09:40:00.000Z', dir, ok: false, folder: '/r/s1/trials/2', kind: 'app', fingerprint: 'aaaa', evaluator: { journeys: 3, passed: 1 } })
  assert.match((await gate(true)).reason, /its last evaluator run failed/)
  // The journeys are written from the plan and its screen, so the gate asks for a run keyed to both.
  record.trials.push({ at: '2026-12-10T09:50:00.000Z', dir, ok: true, folder: '/r/s1/trials/3', kind: 'app', fingerprint: 'aaaa', evaluator: { journeys: 3, passed: 3, plan: planKey(approved) }, toolsReturned: ['list_notes'], examples: ['e1', 'e2'] })
  assert.match((await gate(true)).reason, /changed after its last passing evaluator run/, 'a run keyed without the screen is not a run of this plan')
  record.trials.push({ at: '2026-12-10T09:55:00.000Z', dir, ok: true, folder: '/r/s1/trials/4', kind: 'app', fingerprint: 'aaaa', evaluator: { journeys: 3, passed: 3, plan: planKey(approved, screened.screen) }, toolsReturned: ['list_notes'], examples: ['e1', 'e2'] })
  assert.equal((await gate(true)).kind, 'allow')
  const item = async (evaluator, fp = 'aaaa') => (await checklist(approved, record, { fingerprint: async () => fp, installedByName: async () => false, evaluator })).find(i => /evaluator's journeys passed/.test(i.text))
  assert.equal(await item(false), undefined, 'off: the checklist does not ask for it')
  assert.equal((await item(true)).done, true)
  assert.equal((await item(true, 'bbbb')).done, false, 'changed since')
  // A run counts for the plan it was written from: once the plan says something else, the app needs a run of that plan.
  record.plan = { ...approved, examples: [...approved.examples, { id: 'e3', input: 'the user presses Add note with the field empty', expect: 'the screen says a note cannot be empty' }] }
  const stale = await gate(true)
  assert.equal(stale.kind, 'deny')
  assert.match(stale.reason, /the plan's summary, examples or screen changed after its last passing evaluator run/)
  assert.equal((await checklist(record.plan, record, { fingerprint: async () => 'aaaa', installedByName: async () => false, evaluator: true })).find(i => /evaluator's journeys passed/.test(i.text)).done, false)
  assert.equal(evaluatedPlan({ evaluator: { journeys: 3, passed: 3 } }, record.plan), true, 'a run noted before runs named their plan counts')
  await rm(root, { recursive: true, force: true })
})

test('a journey of an app already open: it may be "expect" steps alone, and may not open the app itself', () => {
  const shows = { ...plan, summary: 'HN Hiring Radar: a panel that lists this month\'s jobs, with a "Keyword filter" field and how many jobs there are.', examples: [
    { id: 'e1', input: 'the user opens the app', expect: 'the jobs are listed, Acme Corp among them, and the screen says 5 jobs' },
    { id: 'e2', input: 'the user types "React" in Keyword filter', expect: 'the screen says 1 job' },
  ] }
  const j = more => JSON.stringify({ journeys: [
    { example: 'e1', steps: [...(more ?? []), { action: 'expect', text: 'Acme Corp' }] },
    { example: 'e2', steps: [{ action: 'type', label: 'Keyword filter', text: 'React' }, { action: 'expect', text: '1 job' }] },
    { example: 'e1', held: true, joins: ['e1', 'e2'], steps: [{ action: 'expect', text: '5 jobs' }, { action: 'type', label: 'Keyword filter', text: 'React' }, { action: 'expect', text: '1 job' }] },
  ] })
  const ok = parseWritten(j(), shows, 'hn-hiring-radar')
  assert.ok(!('problem' in ok), JSON.stringify(ok))
  assert.deepEqual(ok.written.journeys[0].steps, [{ action: 'expect', text: 'Acme Corp' }])
  // The click a model makes up to have "done something" either matches nothing or makes the result "already there".
  assert.match(parseWritten(j([{ action: 'click', text: 'HN Hiring Radar' }]), shows, 'hn-hiring-radar').problem, /journey for e1 cannot run: a step clicks "HN Hiring Radar" to open the app\. The app is already open/)
  assert.match(journeyProblem([{ action: 'click', text: 'Open Show HN Digest.' }, { action: 'expect', text: '20 summaries' }], 'show-hn-digest'), /already open/)
  // A file is chosen, not typed.
  assert.match(journeyProblem([{ action: 'type', label: 'Reference images', text: 'test/sample1.png, test/sample2.png' }, { action: 'click', text: 'Generate' }, { action: 'expect', text: 'Download' }], 'image-studio'), /types a file's name into a field/)
})

test('a journey may choose a sample file the plan names and wait longer for a slow result', () => {
  const studio = { ...plan, summary: 'Image Studio: a "Prompt" field, a "Reference images" file field, a "Size" list and a Generate button; the result shows its size and a Download button. A sample image is kept at test/sample.png.', examples: [
    { id: 'e1', input: 'the user types a prompt and presses Generate', expect: 'the result shows 2048×2048 and Download' },
    { id: 'e2', input: 'the user adds test/sample.png under Reference images, chooses 16:9 in Size and presses Generate', expect: 'the result shows 2816×1584' },
  ] }
  const text = JSON.stringify({ journeys: [
    { example: 'e1', steps: [{ action: 'type', label: 'Prompt', text: 'A red fox' }, { action: 'click', text: 'Generate' }, { action: 'expect', text: '2048×2048', within: 60 }] },
    { example: 'e2', steps: [{ action: 'upload', label: 'Reference images', file: 'test/sample.png' }, { action: 'type', label: 'Size', text: '16:9' }, { action: 'click', text: 'Generate' }, { action: 'expect', text: '2816×1584', within: 500 }] },
    { example: 'e1', held: true, joins: ['e1', 'e2'], steps: [{ action: 'type', label: 'Prompt', text: 'A red fox' }, { action: 'click', text: 'Generate' }, { action: 'expect', text: '2048×2048' }, { action: 'type', label: 'Size', text: '16:9' }, { action: 'click', text: 'Generate' }, { action: 'expect', text: '2816×1584' }] },
  ] })
  const ok = parseWritten(text, studio, 'image-studio')
  assert.ok(!('problem' in ok), JSON.stringify(ok))
  assert.deepEqual(ok.written.journeys[1].steps[0], { action: 'upload', label: 'Reference images', file: 'test/sample.png' })
  assert.equal(ok.written.journeys[0].steps.at(-1).within, 60)
  assert.equal(ok.written.journeys[1].steps.at(-1).within, undefined, 'a wait past the limit is left at the default')
  const list = ['test/sample.png', 'test/second.png']
  studio.examples[1].sent = list.map(file => 'file: ' + file)
  const multi = JSON.parse(text)
  multi.journeys[1].steps[0].file = list
  const parsed = parseWritten(JSON.stringify(multi), studio, 'image-studio')
  assert.deepEqual(parsed.written.journeys[1].steps[0].file, list)
  multi.journeys[1].steps[0].file = [list[0], 2]
  assert.match(parseWritten(JSON.stringify(multi), studio, 'image-studio').problem, /missing its parts/)
  // A file the plan does not name is an invention like any other.
  assert.match(parseWritten(text.replaceAll('test/sample.png', 'photos/cat.png'), studio, 'image-studio').problem, /"photos\/cat.png", which the plan does not say/)
  assert.match(parseWritten(text.replace('"file":"test/sample.png"', '"file":""'), studio, 'image-studio').problem, /this step of its answer is missing its parts/)
})

test('a journey that fails for a reason of its own is written again once, then set aside: never counted against the app', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-eval-'))
  const { written } = parseWritten(answer(), plan)
  const already = { ok: false, steps: [{ step: 'click "Add note"', ok: true }, { step: 'expect "2 notes"', ok: false, detail: '"2 notes" was already on the page before the step that came before this one, so it shows nothing about what that step did. Expect text that only the result shows' }] }
  const fine = { ok: true, steps: [{ step: 'expect "1 note"', ok: true }] }
  assert.match(checkFault(already.steps[1]), /already showed/)
  assert.equal(checkFault({ detail: 'not shown within 10 s. Shown instead: 1 note' }), undefined, 'a result that never shows is the app\'s')
  // Written again, the held-out journey passes: the run passes, and the journeys kept are the new ones.
  const seen = []
  const again = [{ action: 'type', label: 'New note', text: 'call the bank' }, { action: 'click', text: 'Add note' }, { action: 'type', label: 'New note', text: 'buy oat milk' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: 'both notes are listed' }]
  const ask = async (_s, user) => { seen.push(user); return JSON.stringify({ journeys: [{ example: 'e2', held: true, joins: ['e2', 'e1'], steps: again }] }) }
  const repair = (journey, stopped) => rewriteJourney({ dir, bundle, plan, ask, journey, ...stopped })
  const mended = await runJourneys(written, async j => j.held && j.steps.at(-1).text === '2 notes' ? already : fine, { repair })
  assert.equal(evaluatorPassed(mended), true)
  assert.equal(mended.journeys, 3)
  assert.deepEqual(mended.faults.map(f => f.outcome), ['rewritten'])
  assert.deepEqual(mended.written.journeys.at(-1).steps, again)
  assert.match(seen[0], /It failed on a screen for a reason of its own, at the step "expect "2 notes"": its expects after a step name only text the screen already showed/)
  // Failing the same way again, it is set aside: the run goes by the rest, and says whose fault it was.
  const aside = await runJourneys(written, async j => j.held ? already : fine, { repair })
  assert.equal(evaluatorPassed(aside), true)
  assert.equal(aside.journeys, 2)
  assert.deepEqual(aside.faults.map(f => f.outcome), ['rewritten', 'set aside'])
  assert.match(aside.written.journeys.at(-1).aside, /already showed/)
  assert.match(evaluatorText(aside), /Evaluator passed: 2\/2 journeys[\s\S]*the held-out journey was set aside: .*That is the journey's fault, not the app's: change nothing in the app for it/)
  // One set aside is not run again, and an example whose own journey was set aside is owed to the builder's trial.
  let ran = 0
  const later = await runJourneys(aside.written, async () => { ran += 1; return fine })
  assert.equal(ran, 2)
  assert.equal(later.journeys, 2)
  const own = await runJourneys(written, async j => !j.held && j.example === 'e2' ? already : fine, { repair: async () => undefined })
  assert.deepEqual(journeyed(own.written, own), ['e1'])
  assert.match(evaluatorText(own), /the journey for e2 was set aside.*e2 is owed to a trial of your own/)
  // With no one to write it again (a broken copy's run), such a failure stays a failure: it is how a broken copy is caught.
  const plain = await runJourneys(written, async j => !j.held ? already : fine)
  assert.equal(evaluatorPassed(plain), false)
  // An answer that cannot be used leaves the journey to be set aside.
  assert.equal(await rewriteJourney({ dir, bundle, plan, ask: async () => JSON.stringify({ journeys: [{ example: 'e1', steps: [{ action: 'click', text: 'Export CSV' }, { action: 'expect', text: '1 note' }] }] }), journey: written.journeys[0], fault: 'x' }), undefined)
  await rm(dir, { recursive: true, force: true })
})

const screened = {
  ...bundle,
  screen: {
    controls: [
      { label: 'New note', kind: 'field' },
      { label: 'Add note', kind: 'button' },
      { label: 'Keep for', kind: 'list', options: ['a day', 'a week'] },
      { label: 'Pin it', kind: 'checkbox' },
    ],
    shows: ['1 note', '2 notes', 'Notes'],
  },
}

test('the prompt names the screen the user agreed to, with each control and how it is worked', () => {
  const { user } = evaluatorPrompt(screened, plan)
  assert.match(user, /only controls it has/)
  assert.match(user, /New note: a field, worked with "type"/)
  assert.match(user, /Add note: a button/)
  assert.match(user, /Keep for: a list.*a day, a week/)
  assert.match(user, /Pin it: a box/)
  assert.match(user, /The wording the screen itself puts on the page: 1 note; 2 notes; Notes/)
})

test('a step that names a control the screen does not have, or works one the wrong way, is refused', () => {
  const steps = (...s) => JSON.stringify({ journeys: [
    { example: 'e1', steps: [...s, { action: 'expect', text: '1 note' }] },
    { example: 'e2', steps: [{ action: 'type', label: 'New note', text: 'call the bank' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: '2 notes' }] },
    { example: 'e1', held: true, joins: ['e1', 'e2'], steps: [{ action: 'type', label: 'New note', text: 'buy oat milk' }, { action: 'click', text: 'Add note' }, { action: 'type', label: 'New note', text: 'call the bank' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: '2 notes' }] },
  ] })
  // A control the plan never named: the plan's own words would let "Notes" through as text, the contract does not.
  const invented = parseWritten(steps({ action: 'click', text: 'note' }), plan, 'notes', screened.screen)
  assert.match(invented.problem, /no button or box whose words are "note"/)
  // Worked the wrong way: typed into a button, pressed a field, a list's option the plan does not offer.
  assert.match(parseWritten(steps({ action: 'type', label: 'Add note', text: 'x' }), plan, 'notes', screened.screen).problem, /"Add note" is a button: press it with a "click"/)
  assert.match(parseWritten(steps({ action: 'click', text: 'New note' }), plan, 'notes', screened.screen).problem, /"New note" is a field, not something to press/)
  assert.match(parseWritten(steps({ action: 'type', label: 'Keep for', text: 'a year' }), plan, 'notes', screened.screen).problem, /does not offer "a year": it offers "a day", "a week"/)
  // The same journeys against the contract they were written for: accepted, and the key covers the screen.
  const ok = parseWritten(answer(), plan, 'notes', screened.screen)
  assert.ok(!('problem' in ok), JSON.stringify(ok))
  assert.equal(ok.written.plan, planKey(plan, screened.screen))
  assert.notEqual(planKey(plan, screened.screen), planKey(plan))
  // The words an example quotes, and a file control that takes several, are part of the key too: the evaluator is shown both.
  const quoting = { ...plan, examples: plan.examples.map((e, i) => i ? e : { ...e, from: 'notes I can add and see' }) }
  assert.notEqual(planKey(quoting, screened.screen), planKey(plan, screened.screen))
  const files = { controls: [{ label: 'Photos', kind: 'file' }], shows: [] }
  assert.notEqual(planKey(plan, { ...files, controls: [{ ...files.controls[0], multiple: true }] }), planKey(plan, files))
})

test('a control of the screen is a word a journey may name, and a run of the old screen does not count for the new one', () => {
  assert.deepEqual(ungrounded({ action: 'type', label: 'Keep for', text: 'a day' }, planWords(plan, screened.screen)), [])
  assert.deepEqual(ungrounded({ action: 'click', text: 'Share' }, planWords(plan, screened.screen)), ['Share'])
  const ran = { evaluator: { plan: planKey(plan, screened.screen) } }
  assert.equal(evaluatedPlan(ran, plan, screened.screen), true)
  const changed = { ...screened.screen, controls: [...screened.screen.controls, { label: 'Share', kind: 'button' }] }
  assert.equal(evaluatedPlan(ran, plan, changed), false, 'a control added after the run is a plan the run never checked')
})

test('an evaluator trial is an app trial: apps_trial runs one as an app when no kind is given', async () => {
  const { trialKind } = await import('../lib/tools.js')
  assert.equal(trialKind({ evaluator: true }), 'app')
  assert.equal(trialKind({ evaluator: true, kind: 'app' }), 'app')
  // A kind named is the kind run, so the evaluator's own refusal of one that is not an app still speaks.
  assert.equal(trialKind({ evaluator: true, kind: 'task' }), 'task')
  assert.equal(trialKind({}), 'task')
  assert.equal(trialKind({ kind: 'mode' }), 'mode')
})

test('an app trial given a chat task and no step on the screen is that task; one given anything of the screen or a mode stays an app trial', async () => {
  const { chatOnly } = await import('../lib/tools.js')
  const chat = { kind: 'app', task: 'List my charges' }
  assert.equal(chatOnly(chat), true)
  assert.equal(chatOnly({ ...chat, screen: [] }), true)
  assert.equal(chatOnly({ ...chat, screen: [{ action: 'expect', text: '12 charges' }] }), false)
  for (const more of [{ task: ' ' }, { kind: 'mode' }, { kind: undefined }, { evaluator: true }, { mode: 'desk' }, { require_tools: ['read'] }]) assert.equal(chatOnly({ ...chat, ...more }), false, JSON.stringify(more))
})

test('an "expect" that describes the screen in a sentence of the plan, rather than quoting its wording, is refused when written', () => {
  // Every word of an example's own sentence is the plan's, so grounding lets it through; no screen prints it.
  const described = JSON.stringify({ journeys: [
    { example: 'e1', steps: [{ action: 'type', label: 'New note', text: 'buy oat milk' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: 'the note is listed and the screen says 1 note' }] },
    { example: 'e2', steps: [{ action: 'type', label: 'New note', text: 'call the bank' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: '2 notes' }] },
    { example: 'e1', held: true, joins: ['e1', 'e2'], steps: [{ action: 'type', label: 'New note', text: 'buy oat milk' }, { action: 'click', text: 'Add note' }, { action: 'type', label: 'New note', text: 'call the bank' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: '2 notes' }] },
  ] })
  assert.match(parseWritten(described, plan, 'notes', screened.screen).problem, /journey for e1 expects "the note is listed and the screen says 1 note", which says what the screen does/)
  // A value is a few words, whatever the plan calls it; a sentence the screen shows is its own wording.
  const shown = { ...screened.screen, shows: [...screened.screen.shows, 'Nothing here yet. Type a note, then press Add note.'] }
  assert.equal(describesScreen({ action: 'expect', text: '2 notes' }, screened.screen), undefined)
  assert.equal(describesScreen({ action: 'expect', text: 'Nothing here yet. Type a note, then press Add note.' }, shown), undefined)
  assert.equal(describesScreen({ action: 'expect', text: 'nothing here yet. type a note, then press' }, shown), undefined)
  assert.ok(describesScreen({ action: 'expect', text: 'The generated image appears with 2048x2048 under it.' }, shown))
  // Only "expect" steps, and only against a screen the plan names.
  assert.equal(describesScreen({ action: 'click', text: 'the note is listed and the screen says 1 note' }, screened.screen), undefined)
  assert.equal(describesScreen({ action: 'expect', text: 'the note is listed and the screen says 1 note' }), undefined)
})

test('an "expect" that describes the screen is left out when another checks the same moment, and refused when none does', () => {
  const said = 'the note is listed and the screen says 1 note'
  const add = text => [{ action: 'type', label: 'New note', text }, { action: 'click', text: 'Add note' }]
  const expect = text => ({ action: 'expect', text })
  const answer = first => parseWritten(JSON.stringify({ journeys: [
    { example: 'e1', steps: first },
    { example: 'e2', steps: [...add('call the bank'), expect('2 notes')] },
    { example: 'e1', held: true, joins: ['e1', 'e2'], steps: [...add('buy oat milk'), ...add('call the bank'), expect('2 notes')] },
  ] }), plan, 'notes', screened.screen)
  const kept = [...add('buy oat milk'), expect('1 note')]
  for (const steps of [[...kept, expect(said)], [...add('buy oat milk'), expect(said), expect('1 note')]]) {
    assert.deepEqual(answer(steps).written?.journeys[0].steps, kept)
  }
  assert.match(answer([...add('buy oat milk'), expect(said), ...add('call the bank'), expect('2 notes')]).problem, /says what the screen does/, 'a check after a later action is not of the same moment')
})

test('text an example quotes is a value the screen shows, so a journey may expect it however long it is', () => {
  // Both from benchmark builds, where the evaluator's journeys were refused for expecting them.
  const quoting = { examples: [
    { id: 'E1', input: 'List today\'s top 20 Show HN posts, best first.', expect: "20 posts, best first: 'Show HN: Launchy (launch your ideas)' is first (highest score)" },
    { id: 'E2', input: 'Open HN Hiring Radar with no filter', expect: 'the post without a pipe line shows its first line "Small team in Berlin hiring generalists across the stack" as it is', from: 'show its first line as it is' },
    { id: 'E3', input: 'Open it', expect: 'the image appears with its size under it, and it doesn\'t ask again' },
  ] }
  const quoted = quotedSpans(quoting)
  assert.deepEqual(quoted, ['Show HN: Launchy (launch your ideas)', 'Small team in Berlin hiring generalists across the stack'], 'an apostrophe inside a word opens no quote')
  const screen = { controls: [{ label: 'Refresh', kind: 'button' }], shows: ['20 posts'] }
  assert.equal(describesScreen({ action: 'expect', text: 'Show HN: Launchy (launch your ideas)' }, screen, quoted), undefined)
  assert.equal(describesScreen({ action: 'expect', text: 'Small team in Berlin hiring generalists across the stack.' }, screen, quoted), undefined)
  // An example's own sentence is still refused: no example quotes it.
  assert.ok(describesScreen({ action: 'expect', text: 'the image appears with its size under it' }, screen, quoted))
})

test('the held-out journey\'s failure is told, not a stop; a journey that stops at the same step twice is set aside', async () => {
  const j = (example, held) => ({ example, ...(held ? { held: true, joins: ['E1', 'E2'] } : {}), steps: [{ action: 'click', text: 'Go' }, { action: 'expect', text: 'Done' }] })
  const written = { plan: 'p', journeys: [j('E1'), j('E2'), j('E1', true)] }
  const fails = which => async journey => { const ok = !which(journey); return { ok, steps: [{ step: 'click "Go"', ok: true }, { step: 'expect "Done"', ok, ...(ok ? {} : { detail: 'not shown within 10 s' }) }] } }
  // The held-out journey failing alone: the run passes, and the builder is told to say so in its report.
  const held = await runJourneys(written, fails(x => x.held))
  assert.equal(evaluatorPassed(held), true)
  assert.match(evaluatorText(held), /^Evaluator passed: 2\/3 journeys on the app's screen, every one that counts\./)
  assert.match(evaluatorText(held), /It does not stop the install\..*say in your report that the check of E1 and E2 done one after the other did not pass/)
  assert.doesNotMatch(evaluatorText(held), /what to do:/)
  // Run first after a failure, it does not stop the rest: only a journey that counts does.
  const ran = []
  await runJourneys(written, async x => { ran.push(x.held ? 'held' : x.example); return fails(y => y.held)(x) }, { failedBefore: ['E2'] })
  assert.deepEqual(ran, ['E2', 'E1', 'held'])
  // Stopping where it stopped last time, on a changed folder: set aside as disputed, owed to the builder's own trial.
  const twice = await runJourneys(written, fails(x => x.example === 'E2' && !x.held), { stoppedBefore: { E2: 'expect "Done"' } })
  assert.equal(evaluatorPassed(twice), true)
  assert.deepEqual(twice.faults.map(f => [f.example, f.outcome]), [['E2', 'disputed']])
  assert.match(twice.written.journeys[1].aside, /stopped at expect "Done" the last two times it ran/)
  assert.deepEqual(journeyed(twice.written, twice), ['E1'])
  assert.match(evaluatorText(twice), /the journey for E2 was set aside.*E2 is owed to a trial of your own.*Say in your report that the evaluator's check of E2 never passed/)
  // A different step is a new failure, not the same one.
  const moved = await runJourneys(written, fails(x => x.example === 'E2' && !x.held), { stoppedBefore: { E2: 'click "Go"' } })
  assert.equal(evaluatorPassed(moved), false)
  assert.match(evaluatorText(moved), /do not change the plan to get past them/)
  // Every journey set aside: nothing is left for a run to show, so it passes and each example is owed to the builder.
  const none = await runJourneys({ plan: 'p', journeys: written.journeys.map(x => ({ ...x, aside: 'x' })) }, fails(() => true))
  assert.equal(none.journeys, 0)
  assert.equal(evaluatorPassed(none), true)
  assert.deepEqual(journeyed(none.written, none), [])
})

test('two journeys that need different data in the service do not block an app that passes each: the one that passed with other settings is set aside', async () => {
  const j = (example, text) => ({ example, steps: [{ action: 'expect', text }] })
  const written = { plan: 'p', journeys: [j('E1', '12 charges'), j('E5', '1 charge')] }
  const app = shows => async x => { const ok = x.steps[0].text === shows; return { ok, steps: [{ step: `expect "${x.steps[0].text}"`, ok }] } }
  const at = baseUrl => settingsKey(undefined, [{ dir: '/c/stripe', settings: { baseUrl } }])
  assert.notEqual(at('http://127.0.0.1:1'), at('http://127.0.0.1:1/single'))
  assert.doesNotMatch(at('http://127.0.0.1:1'), /127/, 'a key, never a value')
  const ids = ['E1', 'E5']
  const kept = (run, fingerprint, given) => ({ fingerprint, with: [], evaluator: { plan: 'p', given, answered: run.answered, stops: Object.fromEntries(run.failures.map(f => [f.example, f.step])), ...(run.notRun ? { notRun: run.notRun } : {}) } })
  const first = await runJourneys(written, app('12 charges'))
  assert.equal(evaluatorPassed(first), false)
  const earlier = [kept(first, 'f1', at('many'))]
  const now = { plan: 'p', fingerprint: 'f1', with: [], given: at('one') }
  const past = pastOf(earlier, now, ids)
  assert.deepEqual(past, { stoppedBefore: {}, passedOtherwise: ['E1'] })
  const second = await runJourneys(written, app('1 charge'), { failedBefore: ['E5'], ...past })
  assert.equal(evaluatorPassed(second), true)
  assert.deepEqual(second.faults.map(f => [f.example, f.outcome]), [['E1', 'other settings']])
  assert.deepEqual(journeyed(second.written, second), ['E5'], 'E1 stays owed to a trial of the builder\'s own')
  assert.match(evaluatorText(second), /the journey for E1 was set aside: it passed on this folder as it is with other settings.*change nothing in the app for it\. E1 is owed to a trial of your own/)
  assert.doesNotMatch(evaluatorText(second), /never passed/)
  // Only that evidence lets one go: the same settings, a changed folder or connector, or another plan do not.
  for (const other of [{ given: at('many') }, { fingerprint: 'f2' }, { with: [{ dir: '/c/stripe', fingerprint: 'c2' }] }, { plan: 'q' }]) assert.deepEqual(pastOf(earlier, { ...now, ...other }, ids).passedOtherwise, [], JSON.stringify(other))
})

test('a journey is compared with the last run it ran in, over a run that stopped before it', () => {
  const run = (fingerprint, evaluator) => ({ fingerprint, evaluator: { plan: 'p', ...evaluator } })
  const now = { plan: 'p', fingerprint: 'f3', given: 'g' }
  const failed = run('f1', { stops: { E2: 'click "Go"', E3: 'expect "Done"' }, answered: ['E1'] })
  assert.deepEqual(pastOf([failed, run('f2', { stops: { E2: 'click "Go"' }, answered: [], notRun: 2 })], now, ['E1', 'E2', 'E3']).stoppedBefore, { E2: 'click "Go"', E3: 'expect "Done"' })
  // One that passed since is a new failure when it fails again.
  assert.deepEqual(pastOf([failed, run('f2', { stops: { E2: 'click "Go"' }, answered: ['E3'], notRun: 1 })], now, ['E3']).stoppedBefore, {})
  // The folder unchanged since it stopped there: nothing was tried.
  assert.deepEqual(pastOf([failed], { ...now, fingerprint: 'f1' }, ['E3']).stoppedBefore, {})
})

test('a plan none of whose examples is seen on the app\'s screen is told apart from an answer that is merely wrong', async () => {
  const dir = () => mkdtemp(join(tmpdir(), 'apps-eval-'))
  const none = JSON.stringify({ journeys: [], questions: plan.examples.map(e => `${e.id} is not one the panel shows: it asks the connector.`), outside: [] })
  assert.equal(parseWritten(none, plan).unseen.length, plan.examples.length)
  assert.equal(parseWritten(JSON.stringify({ journeys: [], questions: ['E1 is not one the panel shows.'] }), plan).unseen, undefined, 'an example with no reason is one it forgot')
  assert.deepEqual((await ensureWritten({ dir: await dir(), bundle, plan, ask: async () => none })).unseen, parseWritten(none, plan).unseen)
  // One try alone is sometimes wrong about it.
  const twice = answers => async () => answers.shift()
  assert.ok('written' in await ensureWritten({ dir: await dir(), bundle, plan, ask: twice([none, answer()]) }))
  assert.equal((await ensureWritten({ dir: await dir(), bundle, plan, ask: twice([none, 'no JSON']) })).unseen, undefined)
  assert.equal((await ensureWritten({ dir: await dir(), bundle, plan, ask: async () => { throw new Error('offline') } })).unseen, undefined, 'a model that cannot be asked says nothing about the plan')
  assert.deepEqual((await ensureWritten({ dir: await dir(), bundle, plan: { ...plan, examples: [] }, ask: async () => { throw new Error('asked') } })).unseen, [])
})

test("one journey is shown step by step, and that run counts for nothing", () => {
  const journey = { example: 'E2', steps: [{ action: 'type', label: 'Status', text: 'Blocked' }, { action: 'click', text: 'Apply' }, { action: 'expect', text: '1 task' }] }
  const ran = { ok: false, steps: [{ step: 'type "Blocked" in Status', ok: true }, { step: 'click "Apply"', ok: true }, { step: 'expect "1 task"', ok: false, detail: 'not shown within 10 s' }] }
  const text = journeyShown(journey, ran)
  assert.match(text, /journey for E2, which failed, step by step/)
  assert.match(text, /✓ click "Apply"/)
  assert.match(text, /✗ expect "1 task"\n    not shown within 10 s/)
  assert.match(text, /counts for nothing/)
  // The app did not load: the steps are still shown, from the journey itself.
  const dead = journeyShown(journey, { ok: false, steps: [], why: 'the app did not load: no such route' })
  assert.match(dead, /– type "Blocked" into the field "Status"/)
  assert.match(dead, /it could not run: the app did not load/)
  // A failed run names the option that shows the journey.
  const run = { journeys: 2, passed: 1, failures: [{ example: 'E2', step: 'expect "1 task"' }], faults: [], answered: ['E1'], unloadable: false, trace: '', written: { plan: 'p', journeys: [] } }
  assert.match(evaluatorText(run), /run this trial again with `example: "E2"`/)
})

const apart = { ...plan, examples: [...plan.examples, { id: 'e3', input: 'the panel is opened with no notes kept', expect: 'the screen says 0 notes' }], next: 4 }
const withSetup = (more = {}) => JSON.stringify({ ...JSON.parse(answer()), journeys: [...JSON.parse(answer()).journeys, { example: 'e3', setup: 'no note is kept', steps: [{ action: 'expect', text: '0 notes' }], ...more }] })

test('an example that starts from something of its own has a journey, which a run of the others leaves out and does not count', async () => {
  const { written } = parseWritten(withSetup(), apart)
  assert.equal(written.journeys.find(j => j.example === 'e3').setup, 'no note is kept')
  const ran = []
  const run = await runJourneys(written, async j => { ran.push(j.example); return { ok: true, steps: j.steps.map(s => ({ step: s.text, ok: true })) } })
  assert.deepEqual(ran, ['e1', 'e2', 'e1'])
  assert.equal(evaluatorPassed(run), true)
  assert.deepEqual(journeyed(run.written, run), ['e1', 'e2'], 'e3 is still owed')
  assert.match(setupsText(run.written.journeys), /`example` naming it[\s\S]*- e3: no note is kept$/)
  assert.equal(setupsText(run.written.journeys, new Set(['e3'])), '', 'shown: nothing is left to run')
})

test('a starting point of its own is for the example that needs one: never for all, nor for one the held-out journey joins', () => {
  const all = JSON.parse(withSetup())
  all.journeys = all.journeys.filter(j => !j.held).map(j => ({ ...j, setup: 'something' }))
  assert.match(parseWritten(JSON.stringify(all), apart).problem, /every journey has a "setup"/)
  const joined = JSON.parse(withSetup())
  joined.journeys.find(j => j.held).joins = ['e1', 'e3']
  assert.match(parseWritten(JSON.stringify(joined), apart).problem, /must join two different examples/)
  // Its steps are held to the plan's words as any journey's are.
  assert.match(parseWritten(withSetup({ steps: [{ action: 'expect', text: 'Nothing here' }] }), apart).problem, /which the plan does not say/)
})

test('a journey with its own starting point says so when it is shown, and counts when it passes', () => {
  const journey = { example: 'e3', setup: 'no note is kept', steps: [{ action: 'expect', text: '0 notes' }] }
  assert.match(journeyShown(journey, { ok: true, steps: [] }), /It starts from: no note is kept\. This run counts for e3/)
  assert.match(journeyShown(journey, { ok: false, steps: [] }), /First check that the settings you gave put that in place/)
})

test('the evaluator may check what a step takes away, and the user reads it in words', async () => {
  const { planForUser } = await import('../lib/plan.js')
  const plan = { summary: 'Refunds', bundles: [], examples: [{ id: 'E1', input: 'Open it', expect: 'the count reads 12 charges' }, { id: 'E2', input: 'Press Refund, then Cancel', expect: 'the preview shows the Charge ID, and Cancel closes it' }] }
  const screen = { controls: [{ label: 'Refund', kind: 'button' }, { label: 'Cancel', kind: 'button' }], shows: ['12 charges', 'Charge ID'] }
  const open = [{ action: 'expect', text: '12 charges' }]
  const cancel = text => [{ action: 'click', text: 'Refund' }, { action: 'expect', text: 'Charge ID' }, { action: 'click', text: 'Cancel' }, { action: 'gone', text }, { action: 'expect', text: '12 charges' }]
  const answer = text => parseWritten(JSON.stringify({ journeys: [{ example: 'E1', steps: open }, { example: 'E2', steps: cancel(text) }, { example: 'E1', held: true, joins: ['E1', 'E2'], steps: [...open, ...cancel(text)] }] }), plan, 'refund-desk', screen)
  const { written } = answer('Charge ID')
  assert.deepEqual(written.journeys[1].steps, cancel('Charge ID'))
  assert.match(planForUser(plan, [], [], [{ app: 'refund-desk', journeys: written.journeys }]), /see that "Charge ID" is gone/)
  assert.match(answer('Receipt').problem, /its steps name "Receipt", which the plan does not say/)
  assert.match(answer('').problem, /a "gone" needs the "text"/)
  assert.match(answer('the preview shows the Charge ID, and Cancel closes it').problem, /says what the screen does/, 'left out, the journey would check nothing Cancel did')
})
