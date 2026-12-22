/**
 * The verifier (src/verifier.ts): checks of a connector written from the agreed plan by a model
 * that never sees the bundle. The model here is a stub that answers with a fixed stand-in and specs.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { ensureWritten, parseWritten, runSpecs, verifierDir, verifierPassed, verifierPrompt, verifierText, verifierTrial, withVerifier, VERIFIER_KEY, VERIFIER_URL, specRun } from '../lib/verifier.js'
import { freePort } from '../lib/trial.js'
import { installGate, keptAt, keptPaths } from '../lib/gate.js'
import { checklist } from '../lib/plan.js'
import { emptyRecord } from '../lib/runs.js'

const PLAN = {
  at: '2026-12-01T10:00:00.000Z', changedAt: '2026-12-01T10:00:00.000Z', approved: true, summary: 'Open deals in the chat',
  bundles: [{ name: 'crm-deals', role: 'connector', build: true, brief: { service: 'Example CRM: GET /v1/deals lists deals, 2 a page (page=N)', auth: 'Bearer token in the apiKey setting', standIn: 'two pages of deals; 401 without the token', sources: [{ at: 'https://docs.example.com/deals', covers: ['service', 'auth'] }] } }],
  examples: [{ id: 'E1', input: 'list the open deals', expect: 'every open deal, from every page' }],
}
const STAND_IN = `import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
const DEALS = [['D-1', 'Acme renewal'], ['D-2', 'Globex pilot'], ['D-3', 'Initech upsell']]
createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  appendFileSync(process.env.LOG, JSON.stringify({ method: req.method, path: u.pathname, query: u.search, headers: req.headers }) + '\\n')
  if (req.headers.authorization !== 'Bearer vk-7781') { res.writeHead(401); res.end('{"error":"unauthorized"}'); return }
  const page = Number(u.searchParams.get('page') ?? 1)
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ deals: DEALS.slice((page - 1) * 2, page * 2).map(([id, name]) => ({ id, name })), next: page * 2 < DEALS.length ? page + 1 : null }))
}).listen(Number(process.env.PORT), '127.0.0.1')
`
const ANSWER = JSON.stringify({ key: 'vk-7781', stand_in: STAND_IN, specs: [{ example: 'E1', task: 'Which deals are open right now?', expect: ['D-1', 'Initech upsell', 3] }, { example: 'E1', held: true, task: 'Is there a Globex deal open, and what is its id?', expect: ['D-2', 'Globex pilot'] }], properties: [{ says: 'the credential is sent as a bearer token', log: ['"authorization":"Bearer vk-7781"'] }, { says: 'the second page is fetched', log: ['page=2'] }] })

/** What stands for a trial of the builder's connector: it calls the stand-in as a connector would, well or badly. */
const connector = how => async (_spec, settings) => {
  const out = []
  for (let page = 1; page; ) {
    const r = await fetch(`${settings.baseUrl}/v1/deals?page=${page}`, { headers: how === 'no-key' ? {} : { authorization: `Bearer ${settings.apiKey}` } })
    if (!r.ok) return { ok: false, results: [], why: `the tool list_deals returned no result; list_deals failed (THROWN): ${r.status}` }
    const body = await r.json()
    out.push(...body.deals)
    page = how === 'one-page' ? 0 : body.next ?? 0
  }
  // fitted to the values a failed run showed: the calls are made, the answer is written in
  if (how === 'fitted') return { ok: true, results: ['{"count":3,"deals":[{"id":"D-1"},{"name":"Initech upsell"}]}'] }
  return { ok: true, results: [JSON.stringify({ count: out.length, deals: out })] }
}

async function home() {
  const root = await mkdtemp(join(tmpdir(), 'apps-verifier-'))
  return { root, env: { DSH_HOME: join(root, 'dsh') }, workspace: join(root, 'ws') }
}
const run = async (h, how, ask = async () => ANSWER, settings = { baseUrl: VERIFIER_URL, apiKey: VERIFIER_KEY }) =>
  verifierTrial({ session: 's1', bundle: PLAN.bundles[0], plan: PLAN, settings, port: await freePort(), ask, trial: connector(how), home: h.env })

test('the model is shown the brief, the examples and the sources, and nothing of the build', () => {
  const { system, user } = verifierPrompt(PLAN.bundles[0], PLAN, [{ at: 'https://docs.example.com/deals', text: 'GET /v1/deals returns a page of deals.' }])
  assert.match(system, /never see the connector's code/)
  for (const part of ['crm-deals', 'GET /v1/deals lists deals', 'Bearer token in the apiKey setting', 'E1: given list the open deals', 'GET /v1/deals returns a page of deals.']) assert.ok(user.includes(part), part)
})

test('an answer is used only when it has a stand-in on PORT and LOG, a spec for every example and one held out', () => {
  assert.equal(parseWritten(ANSWER, PLAN).written.specs[0].expect.join(), 'D-1,Initech upsell,3')
  assert.deepEqual(parseWritten(ANSWER, PLAN).written.specs.map(s => Boolean(s.held)), [false, true], 'no tool name is needed, and the last spec is the held-out one')
  const shown = JSON.parse(ANSWER).specs[0]
  assert.match(parseWritten(JSON.stringify({ ...JSON.parse(ANSWER), specs: [shown] }), PLAN).problem, /no held-out spec/)
  assert.match(parseWritten(JSON.stringify({ ...JSON.parse(ANSWER), specs: [shown, { ...shown, held: true }] }), PLAN).problem, /no held-out spec/, 'a held-out spec that asks what a shown one asks holds nothing out')
  assert.match(parseWritten(JSON.stringify({ ...JSON.parse(ANSWER), specs: [{ ...shown, held: true }] }), PLAN).problem, /no usable spec for example E1/, 'a held-out spec is not the example\'s own')
  assert.match(parseWritten('no json here', PLAN).problem, /not one JSON object/)
  assert.match(parseWritten(JSON.stringify({ ...JSON.parse(ANSWER), stand_in: 'createServer().listen(4010)' }), PLAN).problem, /process\.env\.PORT/)
  assert.match(parseWritten(JSON.stringify({ ...JSON.parse(ANSWER), specs: [{ example: 'E9', task: 'x', expect_tool: 'y', expect: ['z'] }] }), PLAN).problem, /no usable spec for example E1/)
})

test('a good connector passes; the checks are kept outside the workspace, in the folder the agent is kept out of', async () => {
  const h = await home()
  try {
    let asked = 0
    const out = await run(h, 'good', async () => { asked++; return ANSWER })
    assert.deepEqual({ ...out.run, failures: out.run.failures.length, trace: undefined }, { specs: 2, passed: 2, failures: 0, properties: 2, held: 2, unheld: [], unloadable: false, trace: undefined })
    // what two runs are compared by: what the tool returned, and each call the service was sent, once
    assert.equal(out.run.trace, 'E1: {"count":3,"deals":[{"id":"D-1","name":"Acme renewal"},{"id":"D-2","name":"Globex pilot"},{"id":"D-3","name":"Initech upsell"}]}\nE1: {"count":3,"deals":[{"id":"D-1","name":"Acme renewal"},{"id":"D-2","name":"Globex pilot"},{"id":"D-3","name":"Initech upsell"}]}\nGET /v1/deals?page=1 Bearer vk-7781\nGET /v1/deals?page=2 Bearer vk-7781')
    assert.equal(verifierPassed(out.run), true)
    const dir = verifierDir('s1', 'crm-deals', h.env)
    assert.equal(out.dir, dir)
    assert.deepEqual((await readdir(dir)).sort(), ['requests.log', 'specs.json', 'stand-in.mjs'])
    assert.ok(relative(h.workspace, dir).startsWith('..'), 'not in the workspace')
    assert.equal(keptAt(join(dir, 'specs.json'), h.workspace, keptPaths({ env: h.env })).kind, 'sealed', 'the agent can neither read nor write it')
    assert.equal(existsSync(join(h.workspace)), false, 'nothing was written to the workspace')
    // written once for a plan: the next run reads them
    await run(h, 'good', async () => { asked++; return ANSWER })
    assert.equal(asked, 1)
    // a changed plan is written for again
    await verifierTrial({ session: 's1', bundle: PLAN.bundles[0], plan: { ...PLAN, changedAt: '2026-12-02T00:00:00.000Z' }, settings: { baseUrl: VERIFIER_URL }, port: await freePort(), ask: async () => { asked++; return ANSWER }, trial: connector('good'), home: h.env })
    assert.equal(asked, 2)
  } finally { await rm(h.root, { recursive: true, force: true }) }
})

test('a connector that reads one page, or sends no credential, fails, and the builder is told the input, the expected and the actual, never the spec or the stand-in', async () => {
  const h = await home()
  try {
    const one = (await run(h, 'one-page')).run
    assert.equal(verifierPassed(one), false)
    assert.deepEqual(one.failures.map(f => [f.example, f.missing]), [['E1', ['Initech upsell', '3']]])
    assert.deepEqual(one.unheld, ['the second page is fetched'])
    const text = verifierText(one)
    assert.match(text, /^Verifier FAILED: 1\/2 examples, 1\/2 properties/)
    assert.match(text, /task given: Which deals are open right now\?[\s\S]*must hold: D-1 \| Initech upsell \| 3[\s\S]*not found: Initech upsell \| 3[\s\S]*what came back: \{"count":2/)
    assert.match(text, /Do not fit the connector to the values above/)
    // what the builder never sees: the stand-in's source, its key, the log strings of a property, where the files are
    for (const hidden of ['createServer', 'vk-7781', 'page=2', 'specs.json', 'stand-in.mjs', verifierDir('s1', 'crm-deals', h.env)]) assert.ok(!text.includes(hidden), hidden)

    // fitted to the values above: the shown spec passes, the held-out one does not, and nothing of it is told
    const fitted = (await run(h, 'fitted')).run
    assert.equal(verifierPassed(fitted), false)
    assert.deepEqual(fitted.failures.map(f => [f.example, Boolean(f.held)]), [['E1', true]])
    const told = verifierText(fitted)
    assert.match(told, /^Verifier FAILED: 1\/2 examples, 2\/2 properties/)
    assert.match(told, /a held-out check failed\. It asks what E1 asks, with another input/)
    for (const hidden of ['Globex', 'D-2', 'what is its id', 'task given', 'what came back: {']) assert.ok(!told.includes(hidden), hidden)

    const none = (await run(h, 'no-key')).run
    assert.equal(none.passed, 0)
    assert.match(verifierText(none), /what came back: the tool list_deals returned no result; list_deals failed \(THROWN\): 401/)
    assert.deepEqual(none.unheld, ['the credential is sent as a bearer token', 'the second page is fetched'])
  } finally { await rm(h.root, { recursive: true, force: true }) }
})

test('any tool of the bundle that returns counts for a spec, so no spec makes the builder rename one', () => {
  const base = { loaded: true, completed: true, loadFailures: [], toolsCalled: ['read', 'crm_open_deals'], toolsSucceeded: ['read', 'crm_open_deals'], bundleTools: ['crm_open_deals'], toolResults: [{ tool: 'read', result: 'a file' }, { tool: 'crm_open_deals', result: '{"count":3}' }], issues: [] }
  assert.deepEqual(specRun(base), { ok: true, results: ['{"count":3}'] })
  assert.deepEqual(specRun({ ...base, bundleTools: [], toolsSucceeded: ['mcp__crm__list'], toolResults: [{ tool: 'mcp__crm__list', result: 'x' }] }), { ok: true, results: ['x'] }, 'a tool of the bundle\'s own MCP server')
  const idle = specRun({ ...base, toolsSucceeded: ['read'], toolErrors: [{ tool: 'crm_open_deals', code: 'THROWN', message: '401' }], toolResults: [] })
  assert.equal(idle.ok, false)
  assert.match(idle.why, /none of the connector's tools returned a result \(tools called: read, crm_open_deals\); crm_open_deals failed \(THROWN\): 401/)
  assert.deepEqual(specRun({ ...base, loaded: false, loadFailures: ['x: boom'] }), { ok: false, results: ['{"count":3}'], why: 'the plugin did not load: x: boom', unloadable: true })
})

test('a trial with no place for the stand-in\'s address is refused before anything is written; an answer that cannot be used is asked for again, then given up', async () => {
  const h = await home()
  try {
    let asked = 0
    const unplaced = await run(h, 'good', async () => { asked++; return ANSWER }, { baseUrl: 'http://127.0.0.1:4010' })
    assert.match(unplaced.problem, /give the connector's address setting the value "\$VERIFIER_URL"/)
    assert.equal(asked, 0)
    assert.deepEqual(withVerifier({ baseUrl: `${VERIFIER_URL}/v1`, apiKey: VERIFIER_KEY, pageSize: 2 }, 'http://127.0.0.1:9', 'k').settings, { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', pageSize: 2 })
    const answers = ['I cannot do that.', ANSWER]
    const second = await ensureWritten({ dir: join(h.root, 'v'), bundle: PLAN.bundles[0], plan: PLAN, ask: async (_s, user) => { asked++; if (asked === 2) assert.match(user, /could not be used: its answer was not one JSON object/); return answers[asked - 1] } })
    assert.equal(second.written.key, 'vk-7781')
    const never = await run({ ...h, env: { DSH_HOME: join(h.root, 'other') } }, 'good', async () => 'no')
    assert.match(never.problem, /could not be written[\s\S]*says nothing about the bundle/)
  } finally { await rm(h.root, { recursive: true, force: true }) }
})

test('with the verifier on, the gate lets a connector of the plan in only on a passing verifier run of it as it is, and the checklist asks for one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'apps-verifier-gate-'))
  try {
    const { mkdir, writeFile } = await import('node:fs/promises')
    const dir = join(root, 'crm-deals')
    await mkdir(dir)
    await writeFile(join(dir, 'package.json'), '{"name":"crm-deals"}')
    const record = { ...emptyRecord('s1', 'apps'), plan: PLAN, cwd: root }
    const mine = { at: '2026-12-01T11:00:00.000Z', dir, ok: true, folder: '/r/s1/trials/1', kind: 'task', fingerprint: 'aaaa', expectTool: 'list_deals', expectText: 'Acme', toolsReturned: ['list_deals'], examples: ['E1'] }
    record.trials.push(mine)
    const gate = verifier => installGate({ tool: 'plugin_manager', args: { action: 'install_bundle', target: dir }, cwd: root, record, fingerprint: async () => 'aaaa', requiredKind: async () => 'task', declaredTools: async () => ['list_deals'], usesModel: async () => false, verifier })
    assert.equal((await gate(false)).kind, 'allow', 'off: the builder\'s own passing trial is enough')
    const refused = await gate(true)
    assert.equal(refused.kind, 'deny')
    assert.match(refused.reason, /only once the verifier's checks pass on it as it is now\. Run apps_trial with `verifier: true`/)
    record.trials.push({ at: '2026-12-01T11:05:00.000Z', dir, ok: false, folder: '/r/s1/trials/2', kind: 'task', fingerprint: 'aaaa', verifier: { specs: 1, passed: 0, properties: 2, held: 1 } })
    assert.match((await gate(true)).reason, /its last verifier run failed/)
    record.trials.push({ at: '2026-12-01T11:10:00.000Z', dir, ok: true, folder: '/r/s1/trials/3', kind: 'task', fingerprint: 'aaaa', verifier: { specs: 1, passed: 1, properties: 2, held: 2 }, toolsReturned: ['list_deals'], examples: ['E1'] })
    assert.equal((await gate(true)).kind, 'allow', 'a verifier run drops nothing the builder\'s trials asked')
    // A connector with a form for its key needs an app trial: the verifier's task trial counts beside the builder's own.
    const form = (trials, verifier = true) => installGate({ tool: 'plugin_manager', args: { action: 'install_bundle', target: dir }, cwd: root, record: { ...record, trials }, fingerprint: async () => 'aaaa', requiredKind: async () => 'app', declaredTools: async () => ['list_deals'], usesModel: async () => false, verifier })
    const screen = { at: '2026-12-01T11:20:00.000Z', dir, ok: true, folder: '/r/s1/trials/4', kind: 'app', fingerprint: 'aaaa', toolsReturned: ['list_deals'], examples: ['E1'] }
    assert.equal((await form([screen, record.trials.at(-1)])).kind, 'allow')
    assert.match((await form([screen])).reason, /only once the verifier's checks pass/)
    assert.match((await form([record.trials.at(-1)])).reason, /Install refused/, 'the verifier run does not stand in for the app trial')
    const item = async (verifier, fp = 'aaaa') => (await checklist(PLAN, record, { fingerprint: async () => fp, installedByName: async () => false, verifier })).find(i => /verifier's checks passed/.test(i.text))
    assert.equal(await item(false), undefined)
    assert.equal((await item(true)).done, true)
    assert.equal((await item(true, 'bbbb')).done, false, 'changed since')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('the stand-in runs inside the trial sandbox: it answers on this machine and logs in the sandbox\'s folder, with the user\'s files out of reach', { skip: (await import('../lib/sandbox.js')).sandboxProblem() }, async () => {
  const { startSandbox } = await import('../lib/sandbox.js')
  const { homedir } = await import('node:os')
  const { realpathSync } = await import('node:fs')
  const { startStandIn } = await import('../lib/verifier.js')
  const { writeFile } = await import('node:fs/promises')
  // The verifier's folder is under the home folder, as the apps home is.
  const dir = await mkdtemp(join(homedir(), '.apps-verifier-test-'))
  const base = realpathSync(await mkdtemp(join(tmpdir(), 'apps-trial-')))
  let box, standIn
  try {
    await writeFile(join(dir, 'stand-in.mjs'), STAND_IN)
    box = await startSandbox({ dsh: process.execPath, base, read: [dir], hosts: [] })
    const port = await freePort()
    await box.expose(port)
    standIn = await startStandIn({ dir, port, logDir: base, wrap: (_c, a) => [box.dsh, a], env: box.env })
    const r = await fetch(`${standIn.url}/v1/deals?page=2`, { headers: { authorization: 'Bearer vk-7781' } })
    assert.deepEqual((await r.json()).deals, [{ id: 'D-3', name: 'Initech upsell' }])
    assert.match(await readFile(standIn.log, 'utf8'), /page=2/)
    assert.equal(existsSync(join(dir, 'requests.log')), false, 'nothing is written beside the checks')
  } finally {
    await standIn?.stop(); await box?.stop()
    for (const d of [dir, base]) await rm(d, { recursive: true, force: true })
  }
})
void runSpecs
