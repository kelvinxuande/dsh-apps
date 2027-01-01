/**
 * `apps_trial` with `evaluator: true`, in a real browser: the journeys that share a starting point are
 * run together, one with a starting point of its own by itself, and each shows its example only when
 * the service received what the plan says. A script stands for dsh: it serves a page with the app's
 * tile, which reads and writes the stand-in its settings name.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findChrome } from '../lib/screen.js'

const FAKE_DSH = `#!${process.execPath}
import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2), profile = join(process.env.DSH_HOME, 'profiles', 'trial')
if (args.includes('--version')) { console.log('0.2.2'); process.exit(0) }
if (args.includes('--help')) { mkdirSync(profile, { recursive: true }); process.exit(0) }
if (args[0] === 'plugin') process.exit(0)
const patch = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')
const at = /http:\\/\\/127\\.0\\.0\\.1:\\d+/.exec(patch)[0]
const headers = { authorization: 'Basic ' + Buffer.from('ada:' + (/pass: (\\S+)/.exec(patch)?.[1] ?? '')).toString('base64') }
const page = \`<!doctype html><html><body><button aria-label="Apps" onclick="tile.hidden = false">Apps</button>
<button id="tile" hidden data-apps-app="notes" onclick="panel.hidden = false; load()">Notes</button>
<div id="panel" hidden><p id="count"></p><label>New note <input id="note"></label><button onclick="add()">Add note</button></div>
<script>
const load = async () => { const n = (await (await fetch('/notes')).json()).length; count.textContent = n + (n === 1 ? ' note' : ' notes') }
const add = async () => { await fetch('/notes', { method: 'POST', body: JSON.stringify({ text: note.value }) }); await load() }
</script></body></html>\`
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/connect')) { res.setHeader('set-cookie', 'a=b'); return res.end() }
  if (req.url.startsWith('/api/')) return res.end(JSON.stringify({ result: { ok: true, value: { presets: [] } } }))
  if (req.url === '/notes') {
    let body = ''
    for await (const c of req) body += c
    const r = await fetch(at + '/notes', req.method === 'POST' ? { method: 'POST', body, headers } : { headers }).catch(() => undefined)
    return res.end(r ? await r.text() : '{}')
  }
  res.setHeader('content-type', 'text/html'); res.end(page)
})
server.listen(0, '127.0.0.1', () => console.log('dsh web: http://127.0.0.1:' + server.address().port + '/?token=t'))
`

const EXAMPLES = [
  { id: 'E1', input: 'open Notes over an account with two notes', expect: 'the screen says 2 notes' },
  { id: 'E2', input: 'type "buy oat milk" and press Add note', expect: 'the screen says 3 notes', sent: ['buy oat milk'] },
  { id: 'E3', input: 'open Notes over an account with one note', expect: 'the screen says 1 note' },
  { id: 'E4', input: 'over an account with no notes, type "call the bank" and press Add note', expect: 'the screen says 1 note', sent: ['call the bank', 'wrong-pass'] },
]
const type = text => [{ action: 'type', label: 'New note', text }, { action: 'click', text: 'Add note' }]
const expect = text => ({ action: 'expect', text })
const journeys = (four = 'call the bank') => JSON.stringify({ questions: [], journeys: [
  { example: 'E1', steps: [expect('2 notes')] },
  { example: 'E2', steps: [...type('buy oat milk'), expect('3 notes')] },
  { example: 'E3', setup: 'the account holds one note', steps: [expect('1 note')] },
  { example: 'E4', setup: 'the account holds no notes', steps: [...type(four), expect('1 note')] },
  { example: 'E1', held: true, joins: ['E1', 'E2'], steps: [expect('2 notes'), ...type('buy oat milk'), expect('3 notes')] },
] })

let home
const was = {}
before(async () => {
  home = await mkdtemp(join(tmpdir(), 'evaluator-trial-'))
  for (const k of ['DSH_HOME', 'DSH_BIN']) was[k] = process.env[k]
  Object.assign(process.env, { DSH_HOME: home, DSH_BIN: join(home, 'dsh.mjs') })
  await writeFile(process.env.DSH_BIN, FAKE_DSH, { mode: 0o755 })
})
after(async () => {
  for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  await rm(home, { recursive: true, force: true })
})

/** A stand-in that starts each reading of the app's page from `count` notes, the app reading once when it opens; `keeps`: one that keeps what it is sent; `drops`: one that takes a note and drops the line without an answer. */
async function account(count, keeps = false, drops = false) {
  let added = 0
  let writes = 0
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') { for await (const _ of req); added++; writes++; if (drops) return req.socket.destroy(); return res.end('{}') }
    const n = count + added
    if (!keeps) added = 0
    res.end(JSON.stringify(Array.from({ length: n }, (_, id) => ({ id }))))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { settings: { baseUrl: `http://127.0.0.1:${server.address().port}` }, writes: () => writes, close: () => { server.closeAllConnections(); server.close() } }
}

async function notesApp(dir) {
  const { scaffold } = await import('../lib/scaffold.js')
  await scaffold({ kind: 'app', name: 'notes', dir, title: 'Notes', description: 'Keeps notes.', dshVersion: '0.2.2-rc.1', icon: 'clock' })
  // The page is the fake dsh's own, so the app's host half has nothing to do.
  await writeFile(join(dir, 'index.js'), "export const name = 'notes'\nexport function apply() {}\n")
  await rm(join(dir, 'test'), { recursive: true })
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  for (const k of ['scripts', 'dependencies']) delete pkg[k]
  await writeFile(join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
}

/** A session with an agreed plan and its app written; `answer` is what the evaluator's model writes. */
async function session(id, answer) {
  const { readRecord, updateRecord } = await import('../lib/runs.js')
  const { registerTools } = await import('../lib/tools.js')
  const dir = join(home, id, 'notes')
  await mkdir(join(home, id))
  await notesApp(dir)
  const at = new Date(Date.now() - 60_000).toISOString()
  await updateRecord(id, 'apps', r => { r.plan = { at, changedAt: at, approved: true, summary: 'A notes app with a field "New note" and a button "Add note".', bundles: [{ name: 'notes', role: 'app', build: true }], examples: EXAMPLES, next: 5 } })
  const tools = new Map()
  registerTools({ get: () => undefined, on: () => () => {}, effect: () => {}, tools: { register: t => { tools.set(t.name, t); return () => {} } } }, { unsandboxedTrials: true, evaluator: 'apps', ask: async () => answer })
  return { trial: (settings, more = {}) => tools.get('apps_trial').execute({ dir, evaluator: true, settings, ...more }, { agent: { id } }), trials: async () => (await readRecord(id)).trials }
}

test('a browser retry must survive a second transient status on the same read', { skip: !findChrome() }, async t => {
  const { runTrial } = await import('../lib/trial.js')
  const fixture = await mkdtemp(join(home, 'retry-fixture-'))
  const dir = join(fixture, 'notes')
  await notesApp(dir)
  const first = FAKE_DSH
    .replace('Add note</button>', 'Add note</button><button onclick="load()">Retry</button>')
    .replace('const n = (await (await fetch(\'/notes\')).json()).length;', "const reply = await fetch('/notes'); if (!reply.ok) { count.textContent = 'Failed'; return }; const n = (await reply.json()).length;")
    .replace('return res.end(r ? await r.text()', 'res.statusCode = r.status; return res.end(r ? await r.text()')
  const dsh = join(fixture, 'dsh.mjs')
  let calls = 0
  let clicks = 0
  let paced = false
  let failureStatus = 500
  const server = createServer((_req, res) => {
    res.statusCode = ++calls % 2 === 1 ? failureStatus : 200
    if (paced && res.statusCode === 500) res.setHeader('Retry-After', '1')
    res.end('["a", "b"]')
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const retry = { failure: 'Failed', button: 'Retry', recovery: '2 notes' }
  const origin = 'http://127.0.0.1:' + server.address().port
  const trial = async (source, repeats, settings = { baseUrl: origin }) => {
    await writeFile(dsh, source, { mode: 0o755 })
    return runTrial({
      dir, dsh, kind: 'app', task: '', resolveKey: async () => undefined,
      settings, tap: {}, userRetries: [retry], repeats,
      beforeStep: step => { if (step.action === 'click' && step.text === retry.button) clicks++ },
      screen: [{ action: 'expect', text: 'Failed', within: 2 }, { action: 'click', text: 'Retry' }, { action: 'expect', text: '2 notes' }],
    })
  }
  const good = await trial(first, 3)
  assert.equal(good.ok, true, good.setupError)
  assert.deepEqual(good.attempts.map(a => a.phase), ['primary', 'retry-variant', 'repeat-replay'])
  assert.equal(calls, 2, 'the retry checks reuse the recording without another visit to the service')
  const silent = await trial(first.replace("if (!reply.ok)", "if (reply.status === 503) return load(); if (!reply.ok)"))
  assert.equal(silent.ok, false)
  assert.match(silent.setupError, /HTTP 503 instead of 500/)
  assert.match(silent.issues.map(i => i.message).join(' '), /HTTP 503 instead of 500/)
  assert.equal(calls, 4)
  assert.equal(clicks, 2, 'only the original runs notify the stand-in of a click')
  const canned = await trial(first, 3, { baseUrl: origin + '/data', trialSummaryUrl: origin + '/notes' })
  assert.equal(canned.ok, false)
  assert.match(canned.issues[0].message, /failed read from baseUrl/)
  assert.equal(calls, 6, 'the canned failure is rejected before repeating the trial')
  paced = false
  failureStatus = 404
  const absent = await trial(first)
  assert.equal(absent.ok, true)
  assert.deepEqual(absent.attempts.map(a => a.phase), ['primary', 'retry-variant'])
  assert.equal(calls, 8, 'the transient refusal is replayed without an additional service call')
  failureStatus = 500
  paced = true
  const limited = await trial(first)
  assert.equal(limited.ok, false)
  assert.match(limited.issues[0].message, /without Retry-After/)
})

// Neither waits for the other: each has a session, a bundle and stand-ins of its own.
describe('an evaluator trial', { concurrency: true }, () => {
test('the journeys that share a starting point run together, and each of the others by itself, which shows its example', { skip: !findChrome() }, async () => {
  const [two, one, none] = await Promise.all([account(2), account(1), account(0, false, true)])
  try {
    const s = await session('apart', journeys())
    const all = await s.trial(two.settings)
    assert.equal(all.ok, true, JSON.stringify(all).slice(0, 3000))
    assert.deepEqual((await s.trials()).at(-1).examples, ['E1', 'E2'])
    assert.match(all.evaluator.text, /- E3: the account holds one note\n  - E4: the account holds no notes/)
    const third = await s.trial(one.settings, { example: 'E3' })
    assert.equal(third.ok, true, JSON.stringify(third).slice(0, 3000))
    assert.doesNotMatch(third.hints.join('\n'), /the host saw nothing in this run/, 'another account answered: its start was in place')
    const noted = (await s.trials()).at(-1)
    assert.deepEqual([noted.examples, noted.journey, noted.evaluator], [['E3'], 'E3', undefined], 'it shows its example and stands for no run of them all')
    assert.match(third.hints.join('\n'), /- E4: the account holds no notes/)
    // The settings that do not put its starting point in place: it fails, and says to look at those first.
    const wrong = await s.trial(two.settings, { example: 'E3' })
    assert.equal(wrong.ok, false)
    assert.match(wrong.evaluator.text, /First check that the settings you gave put that in place/)
    assert.equal(wrong.blame.by, 'check', JSON.stringify(wrong.blame))
    assert.equal((await s.trials()).at(-1).blame, 'check')
    assert.equal((await s.trial({ ...none.settings, pass: 'wrong-pass' }, { example: 'E4' })).ok, true, 'a key sent in a header, encoded, was received, though the line was dropped')
    // One of those that share a starting point counts for nothing by itself.
    const before = (await s.trials()).length
    await s.trial(two.settings, { example: 'E1' })
    assert.equal((await s.trials()).length, before)
  } finally { for (const a of [two, one, none]) a.close() }
})

test('a journey the screen answered shows no example when the service did not receive what the plan says', { skip: !findChrome() }, async () => {
  const [two, none] = await Promise.all([account(2), account(0)])
  try {
    const s = await session('unsent', journeys('something else').replaceAll('buy oat milk', 'another note'))
    const all = await s.trial(two.settings)
    assert.deepEqual((await s.trials()).at(-1).examples, ['E1'], JSON.stringify(all).slice(0, 3000))
    assert.match(all.evaluator.text, /was not seen to receive what the plan says it must \(E2: "buy oat milk"\)/)
    const fourth = await s.trial(none.settings, { example: 'E4' })
    assert.equal(fourth.ok, false)
    assert.match(fourth.issues.map(i => i.message).join('\n'), /did not receive what the plan says it must: "call the bank", "wrong-pass"/)
    assert.equal((await s.trials()).at(-1).examples, undefined)
  } finally { two.close(); none.close() }
})

test('two examples that each write something different: the second is run by itself, and a pass shows it', { skip: !findChrome() }, async () => {
  const [two, used] = await Promise.all([account(2), account(2, true)])
  try {
    const written = JSON.parse(journeys())
    written.journeys[3] = { example: 'E4', steps: [...type('call the bank'), expect('3 notes')] }
    const s = await session('writes', JSON.stringify(written))
    const settings = { ...two.settings, pass: 'wrong-pass' }
    const all = await s.trial(settings)
    assert.equal(all.ok, true, JSON.stringify(all).slice(0, 3000))
    assert.deepEqual((await s.trials()).at(-1).examples, ['E1', 'E2'], 'E4 is still owed')
    assert.match(all.evaluator.text, /- E4: .*fresh stand-in/)
    assert.equal(two.writes(), 1, 'the second write never reached the stand-in the first one changed')
    const fourth = await s.trial(settings, { example: 'E4' })
    assert.equal(fourth.ok, true, JSON.stringify(fourth).slice(0, 3000))
    assert.deepEqual((await s.trials()).at(-1).examples, ['E4'])
    assert.doesNotMatch((fourth.hints ?? []).join('\n'), /the host saw nothing in this run/)
    // From data an earlier run changed, it does not pass.
    await s.trial({ ...used.settings, pass: 'wrong-pass' }, { example: 'E4' })
    const stale = await s.trial({ ...used.settings, pass: 'wrong-pass' }, { example: 'E4' })
    assert.equal(stale.ok, false)
    assert.equal((await s.trials()).at(-1).examples, undefined)
  } finally { two.close(); used.close() }
})

test('a stand-in that kept what an earlier run wrote is said to be at fault, not the app', { skip: !findChrome() }, async () => {
  const kept = await account(2, true)
  try {
    const s = await session('kept', journeys())
    const first = await s.trial(kept.settings)
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 1600))
    assert.equal(first.evaluator.passed, 3, 'the joined journey sees the original two notes before adding one')
    assert.equal(kept.writes(), 1, 'the joined journey and broken copies never write to the stand-in again')
    const again = await s.trial(kept.settings)
    assert.equal(again.ok, false)
    assert.equal(again.blame.by, 'stand-in', JSON.stringify(again).slice(0, 3000))
    assert.match(again.blame.why, /`GET \/notes` is answered otherwise than at first/)
    assert.equal((await s.trials()).at(-1).blame, 'stand-in')
  } finally { kept.close() }
})
})
