/**
 * The plan of a build and its checklist (src/plan.ts): one form for every build, the stages made
 * from the plan, and each tick read from the session's record.
 */
import { test } from 'node:test'
import { trialKey } from '../lib/evidence.js'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { notionActiveProblem, FAIL_LIMIT, FOR_USER_OPEN, failedSinceUser, backing, callsService, BRIEF_CLOSE, BRIEF_OPEN, briefBlock, briefGaps, checklist, entryWithBrief, planForUser, quotesUser, renderPlan, unshownAsks, ordered, scaffoldKind, screenFromArgs, screenGaps, screenLines, sourcesRead, trialKind } from '../lib/plan.js'
import { emptyRecord } from '../lib/runs.js'

const DOCS = 'https://developers.hubspot.com/docs/api/crm/contacts'
const BRIEF = { service: 'HubSpot CRM: create a contact, find one by email', auth: 'a private app token as a Bearer header (setting `token`)', limits: '100 requests in 10 s', spec: 'None found: looked in the docs, their llms.txt and GitHub', standIn: 'POST /crm/v3/objects/contacts answers 201 with an id, and 401 for a wrong token', sources: [{ at: DOCS, covers: ['service', 'limits'] }, { at: 'connectors/hubspot.md', covers: ['auth'] }] }
const PLAN = {
  at: '', next: 3, summary: 'A panel that saves a lead to HubSpot.',
  bundles: [{ name: 'leads', role: 'app', build: true }, { name: 'hubspot', role: 'connector', build: true, brief: BRIEF, needs: ['a HubSpot private app token (setting `token`)'] }, { name: 'whatsapp', role: 'connector', build: false }],
  needs: ['three sample leads'],
  examples: [{ id: 'E1', input: 'a name and an email, then Save', expect: '"Saved" and the new id' }, { id: 'E2', input: 'a wrong token', expect: "HubSpot's own error" }],
}
const REPORT = 'Reported to the user, saying for hubspot whether it was checked against the real service or only a stand-in, and their answer recorded with apps_verdict'
const REAL = "hubspot: one trial called the real service with the user's own credential (apps_trial with `real: true`, after the install and once the user has saved it in the connector's form on its page under Plugins). Optional: without their credential the report says it was not checked"
const ENTRY = 'Entry written or updated for what this build proved (each bundle built, beside it in the library; a template or pattern, in the playbook)'
const facts = (fingerprints = {}, installed = []) => ({ fingerprint: async dir => fingerprints[dir] ?? 'f0', installedByName: async name => installed.includes(name) })
const done = items => items.filter(i => i.done).map(i => i.text.split(':')[0].split(' (')[0])

test('Notion active pages retain workflow statuses unless the user narrows the list', () => {
  const request = ['List active tasks and let me filter by Status.']
  const brief = { ...BRIEF, service: 'Notion-Version: query with archive_status active, including Done pages' }
  const bundle = { name: 'tasks', role: 'connector', build: true, brief }
  const example = { owner: 'tasks', input: 'List tasks', expect: 'Shows the Done task and leaves out the archived task.' }
  assert.equal(notionActiveProblem([bundle], [example], request), undefined, 'the result includes a completed row')
  assert.match(notionActiveProblem([bundle], [], request), /Done task/)
  assert.match(notionActiveProblem([bundle], [], ['Show active tasks with a Done filter.']), /Done task/)
  assert.equal(notionActiveProblem([bundle], [{ ...example, expect: 'No archived pages appear. A Done task is listed.' }], request), undefined)
  assert.match(notionActiveProblem([bundle], [{ ...example, expect: 'No Done tasks are shown.' }], request), /Done task/)
  assert.match(notionActiveProblem([bundle], [{ ...example, expect: 'Completed tasks are absent' }], request), /non-archived/)
  const narrowed = { ...bundle, brief: { ...brief, service: 'Notion-Version: exclude completed tasks' } }
  assert.match(notionActiveProblem([narrowed], [example], request), /archive_status/)
  assert.equal(notionActiveProblem([narrowed], [], ['List active tasks except completed ones.']), undefined)
  assert.equal(notionActiveProblem([{ ...bundle, brief: BRIEF }], [], request), undefined)
})

test('the planning tool scopes examples, rejects ambiguity and gives a new id when ownership changes', async t => {
  const { registerTools } = await import('../lib/tools.js')
  const { readRecord } = await import('../lib/runs.js')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const previous = process.env.DSH_HOME
  const home = await mkdtemp(join(tmpdir(), 'apps-plan-owner-'))
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  })
  const tools = new Map()
  registerTools({ get: () => undefined, on: () => () => {}, effect: () => {}, tools: { register: tool => tools.set(tool.name, tool) } })
  const id = 'owner-test'
  const plan = args => tools.get('apps_plan').execute(args, { agent: { id } })
  const bundles = ['alpha', 'beta', 'gamma'].map(name => ({ name, role: 'plugin' }))
  const example = { input: 'a request', expect: 'a result' }
  await assert.rejects(plan({ bundles, examples: [example] }), /owner/)
  await assert.rejects(plan({ bundles, examples: [{ ...example, owner: 'alpha' }], protectedWrites: [] }), /`protectedWrites` goes on the app in `bundles`/)
  await assert.rejects(plan({ bundles, examples: [{ ...example, owner: 'missing' }] }), /owner/)
  await plan({ bundles, examples: [{ ...example, owner: 'alpha' }] })
  assert.equal((await readRecord(id)).plan.examples[0].owner, 'alpha')
  const replace = owner => plan({ replace: true, examples: [{ ...example, owner }] })
  await replace('alpha')
  assert.equal((await readRecord(id)).plan.examples[0].id, 'E1')
  await replace('beta')
  assert.equal((await readRecord(id)).plan.examples[0].id, 'E2')
  await plan({ replace: true, bundles: [bundles[2]], examples: [example] })
  assert.equal((await readRecord(id)).plan.examples[0].owner, 'gamma')
})

test('the checklist has the same stages for every build, connectors before the app', async () => {
  const items = await checklist(PLAN, emptyRecord('s', 'apps'), facts())
  assert.deepEqual(items.map(i => i.text), [
    'hubspot: researched, with service and auth each from a source read in this session (web_fetch for a page, read for an entry). So far from a source read: nothing; source named, not read: service, auth, limits; no source: stand_in',
    'The user agreed to this plan',
    'hubspot (connector): started with apps_scaffold kind "tool" in ./hubspot',
    'hubspot: apps_trial kind "task" passed on it as it is now',
    'hubspot: that trial ran against a stand-in for the service, its address and a test credential given in `settings`',
    'hubspot: a trial of it was shown to fail on a broken copy. The host makes the copies itself when a trial against the stand-in passes: nothing to do unless its result says none failed',
    'hubspot: installed with plugin_manager',
    'whatsapp (connector): reused as built, not rebuilt; installed in this Harness',
    'leads (app): started with apps_scaffold kind "app" in ./leads',
    'leads: apps_trial kind "app" passed on it as it is now',
    'leads: installed with plugin_manager',
    'E1 shown by a passing trial: a name and an email, then Save → "Saved" and the new id',
    "E2 shown by a passing trial: a wrong token → HubSpot's own error",
    REAL,
    REPORT,
    ENTRY,
  ])
  assert.ok(items.every(i => !i.done))
  // every item belongs to a phase, and the phases come in the order of work
  assert.deepEqual([...new Set(items.map(i => i.phase))], ['Discover', 'Plan', 'Connectors', 'App', 'Hand over'])
  assert.deepEqual(items.filter(i => i.phase === 'Connectors').length, 6)
  // with a library, the checklist names each bundle's place in it
  const inLibrary = await checklist(PLAN, emptyRecord('s', 'apps'), { ...facts(), folder: b => `/library/${b.role}s/${b.name}` })
  assert.equal(inLibrary[2].text, 'hubspot (connector): started with apps_scaffold kind "tool" in /library/connectors/hubspot')
  // once a trial passed and no copy of the host's failed it, the copy is the builder's to make
  const passing = { at: '1', dir: '/w/hubspot', ok: true, folder: '', kind: 'task', fingerprint: 'f0' }
  const twinItem = async trial => (await checklist(PLAN, { ...emptyRecord('s', 'apps'), cwd: '/w', trials: [trial] }, { ...facts(), folder: b => `/library/${b.role}s/${b.name}` })).find(i => /broken copy/.test(i.text))
  assert.deepEqual([(await twinItem(passing)).text, (await twinItem(passing)).done], ['hubspot: the same trial (matching inputs and settings) failed on a broken copy in /library/connectors/hubspot-twin, before the install', false])
  assert.equal((await twinItem({ ...passing, copies: { tried: 3 } })).done, false)
  assert.equal((await twinItem({ ...passing, copies: { tried: 2, caught: 'a loop stops after its first pass' } })).done, true)
  assert.equal(inLibrary[7].text, 'whatsapp (connector): reused as built, not rebuilt; installed in this Harness from /library/connectors/whatsapp')
  assert.deepEqual(ordered(PLAN.bundles).map(b => b.name), ['hubspot', 'whatsapp', 'leads'])
})

test('each tick is read from the record: a scaffold, a passing trial of the bundle as it is, an install, an example, the verdict', async () => {
  const r = emptyRecord('s', 'apps')
  r.cwd = '/w'
  const tick = async (f = facts({ '/w/hubspot': 'h1', '/w/leads': 'l1' }, ['whatsapp'])) => done(await checklist({ ...PLAN, approved: true }, r, f))
  assert.deepEqual(await tick(), ['The user agreed to this plan', 'whatsapp'])
  // a scaffold call that failed is not a start; one that worked is
  r.tools.push({ at: '', tool: 'apps_scaffold', args: { dir: './hubspot', kind: 'tool' }, isError: true })
  assert.ok(!(await tick()).includes('hubspot'))
  r.tools.push({ at: '', tool: 'apps_scaffold', args: { dir: './hubspot', kind: 'tool' } })
  assert.equal((await tick()).filter(x => x === 'hubspot').length, 1)
  // a failed trial ticks nothing; a passing one ticks the trial and the example it was given
  r.trials.push({ at: '1', dir: '/w/hubspot', ok: false, folder: '', kind: 'task', fingerprint: 'h1', examples: ['E2'] })
  assert.equal((await tick()).filter(x => x === 'hubspot').length, 1)
  r.trials.push({ at: '2', dir: '/w/hubspot', ok: true, folder: '', kind: 'task', fingerprint: 'h1', examples: ['E2'] })
  assert.deepEqual((await tick()).filter(x => x === 'hubspot' || x.startsWith('E')), ['hubspot', 'hubspot', 'E2 shown by a passing trial'])
  // a refused install does not count; an install of the folder does
  r.installs.push({ at: '3', action: 'install_bundle', target: './hubspot', isError: true })
  assert.equal((await tick()).filter(x => x === 'hubspot').length, 2)
  r.installs.push({ at: '4', action: 'install_bundle', target: './hubspot' })
  assert.equal((await tick()).filter(x => x === 'hubspot').length, 3)
  // the bundle changed after its trial: the trial and its example are owed again, the install stands
  const changed = await tick(facts({ '/w/hubspot': 'h2' }, ['whatsapp']))
  assert.equal(changed.filter(x => x === 'hubspot').length, 2)
  assert.ok(!changed.some(x => x.startsWith('E2')))
  // the verdict and the playbook entry
  r.verdict = { at: '', outcome: 'kept' }
  r.files.push('/plugin/playbook/apps-playbook/SKILL.md')
  assert.ok(!(await tick()).includes(ENTRY))
  r.files.push('/library/connectors/hubspot.md')
  assert.deepEqual((await tick()).slice(-2), ['Reported to the user, saying for hubspot whether it was checked against the real service or only a stand-in, and their answer recorded with apps_verdict', ENTRY.split(' (')[0]])
})

test('with a library, a bundle built outside its place there is not started', async () => {
  // A run built all of its bundles in the folder it was given to work in, under $TMPDIR, instead of
  // the library it was handed. It passed every check and said so truthfully, and the library kept
  // nothing: the next request for the same thing builds it again. The folder's name is the same
  // either way, so only the place it resolves to tells them apart.
  const r = emptyRecord('s', 'apps')
  r.cwd = '/w'
  const library = { ...facts({ '/w/hubspot': 'h1', '/library/connectors/hubspot': 'h1' }, ['whatsapp']), folder: b => `/library/${b.role}s/${b.name}` }
  const started = async f => (await checklist({ ...PLAN, approved: true }, r, f)).find(i => i.text.startsWith('hubspot (connector): started')).done
  // the folder the run worked in: the name matches, the place does not
  r.tools.push({ at: '', tool: 'apps_scaffold', args: { dir: 'hubspot', kind: 'tool' } })
  r.trials.push({ at: '1', dir: '/w/hubspot', ok: true, folder: '', kind: 'task', fingerprint: 'h1' })
  assert.equal(await started(library), false)
  // without a library that same work is the bundle's own, as it was before
  assert.equal(await started(facts({ '/w/hubspot': 'h1' }, ['whatsapp'])), true)
  // the place the checklist named
  r.tools.push({ at: '', tool: 'apps_scaffold', args: { dir: '/library/connectors/hubspot', kind: 'tool' } })
  assert.equal(await started(library), true)
})

test('research is ticked when service and auth each come from a source read in the session', async () => {
  const r = emptyRecord('s', 'apps')
  const research = async (plan = PLAN) => (await checklist(plan, r, facts()))[0]
  assert.equal((await research()).done, false)
  assert.match((await research()).text, /So far from a source read: nothing; source named, not read: service, auth, limits; no source: stand_in$/)
  // a search is not a read, a failed fetch is not a read, and another page is not this source
  r.tools.push({ at: '', tool: 'web_search', args: { query: 'hubspot contacts api' } })
  r.tools.push({ at: '', tool: 'web_fetch', args: { url: DOCS }, isError: true })
  r.tools.push({ at: '', tool: 'web_fetch', args: { url: 'https://developers.hubspot.com/docs/api/crm/deals' } })
  assert.equal((await research()).done, false)
  // the page, whatever its query, fragment or trailing slash: it backs the parts it covers, and auth is still owed
  r.tools.push({ at: '', tool: 'web_fetch', args: { url: `${DOCS}/?hl=en#create` } })
  assert.match((await research()).text, /from a source read: service, limits; source named, not read: auth; no source: stand_in$/)
  assert.equal((await research()).done, false)
  // an entry opened with read counts for a source that names its path
  r.tools.push({ at: '', tool: 'read', args: { path: '/library/connectors/hubspot.md' } })
  assert.deepEqual(sourcesRead(BRIEF, r.tools), BRIEF.sources)
  assert.deepEqual(backing(BRIEF, r.tools), { read: ['service', 'auth', 'limits'], named: [], none: ['stand_in'] })
  // service and auth are read, and the stand-in still says nothing of where it is from: not researched yet
  assert.equal((await research()).done, false)
  const covered = { ...BRIEF, sources: [{ ...BRIEF.sources[0], covers: [...BRIEF.sources[0].covers, 'stand_in'] }, ...BRIEF.sources.slice(1)] }
  assert.equal((await checklist({ ...PLAN, bundles: PLAN.bundles.map(b => b.name === 'hubspot' ? { ...b, brief: covered } : b) }, r, facts())).find(i => i.phase === 'Discover').done, true)
  assert.deepEqual(sourcesRead({ ...BRIEF, sources: [{ at: '.md', covers: ['auth'] }] }, r.tools), [])
})

test('a brief needs its service, its auth, and a source for each', () => {
  assert.deepEqual(briefGaps(undefined), ['a `brief`'])
  assert.deepEqual(briefGaps({ service: ' ', auth: 'x', spec: 'None found: looked in the docs, their llms.txt and GitHub', sources: [] }), ['`service`', 'at least one of `sources`'])
  assert.match(briefGaps({ ...BRIEF, sources: [{ at: DOCS, covers: [] }] }).join(), /`covers` for each source/)
  assert.deepEqual(briefGaps({ ...BRIEF, sources: [{ at: DOCS, covers: ['service', 'limits', 'stand_in'] }] }), ['a source that covers `auth`'])
  assert.deepEqual(briefGaps(BRIEF).map(g => g.split(' (')[0]), ['a source that covers `stand_in`'])
  assert.deepEqual(briefGaps({ ...BRIEF, standIn: undefined }), [])
  // the service's own description: its address, or where it was looked for
  for (const spec of [undefined, 'None found', 'http://x.example/openapi.json', 'the docs']) assert.match(briefGaps({ ...BRIEF, standIn: undefined, spec }).join(), /^`spec`: the https address/, String(spec))
  assert.deepEqual(briefGaps({ ...BRIEF, standIn: undefined, spec: 'https://x.example/openapi.json' }), [])
})

test('an agreed brief is kept in the connector\'s entry, and only the brief is touched', () => {
  const b = PLAN.bundles[1]
  const at = { date: '2026-12-03', dshVersion: '0.2.2-rc.3' }
  // no entry yet: a proposed one that holds the brief
  const fresh = entryWithBrief(undefined, b, at)
  assert.match(fresh, /^---\ntitle: "hubspot"\nuse_when: "an app needs HubSpot CRM"\nstatus: proposed\ndsh: "0\.2\.2-rc\.3"\nchecked: 2026-12-03\n---\n/)
  assert.ok(fresh.includes(`${BRIEF_OPEN}\n## Brief\n`) && fresh.includes(`- **Auth:** ${BRIEF.auth}\n`) && fresh.includes(`  - ${DOCS} (service, limits)\n  - connectors/hubspot.md (auth)\n${BRIEF_CLOSE}`), fresh)
  // the same brief again writes nothing, on any later day
  assert.equal(entryWithBrief(fresh, b, { ...at, date: '2026-12-09' }), undefined)
  // a changed brief replaces the block where it is, and leaves the rest
  const built = fresh.replace('status: proposed', 'status: proven').replace(/Proposed: [^\n]*\n/, '') + '\n## Do\n- Send the token as a Bearer header.\n'
  const again = entryWithBrief(built, { ...b, brief: { ...BRIEF, limits: '190 requests in 10 s' } }, { ...at, date: '2026-12-09' })
  assert.ok(again.includes('- **Limits:** 190 requests in 10 s') && !again.includes('100 requests') && again.includes('As found on 2026-12-09'))
  assert.equal(again.replace(/<!-- brief[\s\S]*<!-- \/brief -->/, ''), built.replace(/<!-- brief[\s\S]*<!-- \/brief -->/, ''))
  // an entry written before briefs were kept gets the brief after its frontmatter
  const old = '---\ntitle: HubSpot\nstatus: proven\n---\n\n## Do\n- x\n'
  assert.equal(entryWithBrief(old, b, at), `---\ntitle: HubSpot\nstatus: proven\n---\n\n${briefBlock(BRIEF, '2026-12-03')}\n\n## Do\n- x\n`)
  // a bundle with no brief has nothing to keep
  assert.equal(entryWithBrief(undefined, PLAN.bundles[0], at), undefined)
})

test('a connector has two ticks of its own: a trial against its stand-in, and a broken copy that fails', async () => {
  const r = emptyRecord('s', 'apps')
  r.cwd = '/w'
  const f = facts({ '/w/hubspot': 'h1', '/w/hubspot-twin': 't1' })
  const ticks = async () => (await checklist(PLAN, r, f)).filter(i => /stand-in for the service|broken copy/.test(i.text)).map(i => i.done)
  // every trial is in the record with the call that asked for it: what a twin was given is read from there
  const trial = (at, dir, entry, args = {}) => {
    r.tools.push({ at: `${at}a`, tool: 'apps_trial', args: { dir, task: 'list the deals', expect_tool: 'list_deals', expect_text: 'Acme', ...args } })
    r.trials.push({ at: `${at}b`, dir, folder: '', kind: 'task', trialKey: trialKey(r.tools.at(-1).args, 'task', []), ...entry })
  }
  const NO = 'Trial FAILED\nplugin loaded: yes\nexpected text in the answer: NO'
  // a twin that fails before the bundle has passed proves nothing yet
  trial('1', '/w/hubspot-twin', { ok: false, fingerprint: 't1', why: NO })
  assert.deepEqual(await ticks(), [false, false])
  // a pass with no settings met no stand-in
  trial('2', '/w/hubspot', { ok: true, fingerprint: 'h1' })
  assert.deepEqual(await ticks(), [false, false])
  trial('3', '/w/hubspot', { ok: true, fingerprint: 'h1', settings: ['baseUrl', 'token'] })
  assert.deepEqual(await ticks(), [true, false])
  // a twin that did not load, that a check stopped, that timed out, that passed, or that was given another trial does not count
  trial('4', '/w/hubspot-twin', { ok: false, fingerprint: 't1', why: 'Trial FAILED\nplugin loaded: NO' })
  r.trials.push({ at: '5', dir: '/w/hubspot-twin', ok: false, folder: '', kind: 'task', why: 'apps_check fails: tests' })
  trial('6', '/w/hubspot-twin', { ok: true, fingerprint: 't1' })
  trial('7', '/w/hubspot-twin', { ok: false, fingerprint: 't1', why: `${NO}\nproblem: the task did not finish within 300 s` })
  trial('8', '/w/hubspot-twin', { ok: false, fingerprint: 't1', why: NO }, { expect_text: 'Globex' })
  assert.deepEqual(await ticks(), [true, false])
  assert.match((await checklist(PLAN, r, f)).find(i => /broken copy/.test(i.text)).text, /does not count: it was not the same trial: the kind or inputs differ/)
  // the same trial, loaded, and failed on the line that checks the answer: it counts
  trial('9', '/w/hubspot-twin', { ok: false, fingerprint: 't1', why: NO })
  assert.deepEqual(await ticks(), [true, true])
  // no stand-in in the brief, no stand-in item; an app has no broken-copy item
  const plain = await checklist({ ...PLAN, bundles: [{ name: 'hubspot', role: 'connector', build: true, brief: { ...BRIEF, standIn: undefined } }, { name: 'leads', role: 'app', build: true }] }, r, f)
  assert.equal(plain.filter(i => /stand-in for the service/.test(i.text)).length, 0)
  assert.equal(plain.filter(i => /broken copy/.test(i.text)).length, 1)
})

test('a single plugin has a short checklist and no agreement to wait for', async () => {
  const plan = { at: '', next: 1, summary: 'Counts words.', bundles: [{ name: 'word-count', role: 'plugin', build: true }], examples: [] }
  assert.deepEqual((await checklist(plan, emptyRecord('s', 'apps'), facts())).map(i => i.text), [
    'word-count (plugin): started with apps_scaffold kind "tool" in ./word-count',
    'word-count: apps_trial kind "task" passed on it as it is now',
    'word-count: installed with plugin_manager',
    'Reported to the user, and their answer recorded with apps_verdict',
  ])
  // the trial kind follows the scaffold kind
  for (const [kind, trial] of [['ui', 'boot'], ['mcp', 'boot'], ['mode', 'mode'], ['mcp-server', 'task'], ['app', 'app']]) assert.equal(trialKind({ name: 'x', role: 'plugin', build: true, kind }), trial, kind)
  assert.equal(scaffoldKind({ name: 'x', role: 'app', build: true }), 'app')
})

test('the plan is shown in one fixed form, with what comes next', async () => {
  const text = renderPlan(PLAN, await checklist(PLAN, emptyRecord('s', 'apps'), facts()), [{ at: '', tool: 'web_fetch', args: { url: DOCS } }])
  assert.ok(text.startsWith([
    'Plan: A panel that saves a lead to HubSpot.',
    'Bundles:',
    '  - hubspot: connector, to build (kind tool)',
    '      service: HubSpot CRM: create a contact, find one by email [source read]',
    '      auth: a private app token as a Bearer header (setting `token`) [source named, not read in this session]',
    '      limits: 100 requests in 10 s [source read]',
    '      stand-in: POST /crm/v3/objects/contacts answers 201 with an id, and 401 for a wrong token [no source: from memory]',
    '      description: None found: looked in the docs, their llms.txt and GitHub',
    '      sources: https://developers.hubspot.com/docs/api/crm/contacts (service, limits; read); connectors/hubspot.md (auth; not read)',
    '      needed from the user: a HubSpot private app token (setting `token`)',
    '  - whatsapp: connector, reused as built',
    '  - leads: app, to build (kind app)',
    'Needed from the user:',
    '  - three sample leads',
    'Acceptance examples:',
    '  E1: a name and an email, then Save → "Saved" and the new id',
  ].join('\n')), text)
  // the checklist is shown in phases, numbered through
  assert.match(text, /Checklist:\n  Discover\n  \[ \] 1\. hubspot: researched[^\n]*\n  Plan\n  \[ \] 2\. The user agreed to this plan\n  Connectors\n  \[ \] 3\. hubspot \(connector\)/)
  assert.match(text, /\n  App\n  \[ \] 9\. leads \(app\)[\s\S]*\n  Hand over\n  \[-\] 14\. hubspot: one trial called the real service[^\n]*\n  \[ \] 15\. Reported to the user/)
  assert.match(text, /\nNext: hubspot: researched[^\n]*$/)
  assert.match(renderPlan({ ...PLAN, approved: true }, [{ text: 'a', done: true, phase: 'Plugin' }]), /^Plan \(agreed by the user\)[\s\S]*Checklist:\n  \[x\] 1\. a\nEvery item is done\.$/)
})

test('a look at where the build stands is the checklist alone, and says how to see the plan whole', async () => {
  const items = await checklist(PLAN, emptyRecord('s', 'apps'), facts())
  const whole = renderPlan({ ...PLAN, approved: true }, items)
  const status = renderPlan({ ...PLAN, approved: true }, items, [], { checklistOnly: true })
  assert.match(status, /^Plan \(agreed by the user\), unchanged since it was last shown: call apps_plan with `full: true`/)
  for (const gone of ['Bundles:', 'Acceptance examples:', PLAN.summary]) assert.ok(!status.includes(gone), `no ${gone}`)
  // the same checklist and next item as the whole plan gives, in fewer characters
  assert.equal(status.slice(status.indexOf('Checklist:')), whole.slice(whole.indexOf('Checklist:')))
  assert.ok(status.length < whole.length, `${status.length} of ${whole.length}`)
})

test('with a library, the entry item is ticked only when each built bundle\'s entry is in order, and says what is not', async () => {
  const plan = { at: 'x', bundles: [{ name: 'hubspot', role: 'connector', build: true, brief: { service: 's', auth: 'a', sources: [{ at: 'https://d.example/x', covers: ['service', 'auth'] }] } }, { name: 'whatsapp', role: 'connector', build: false }, { name: 'leads', role: 'app', build: true }], examples: [], next: 1 }
  const wrote = { ...emptyRecord('s', 'apps'), files: ['/library/connectors/hubspot.md'] }
  const base = { fingerprint: async () => 'f0', installedByName: async () => false, folder: b => `/library/${b.role}s/${b.name}` }
  const item = async (record, entry) => (await checklist(plan, record, { ...base, ...(entry ? { entry } : {}) })).at(-1)
  // no library facts: a file written is enough
  assert.equal((await item(wrote)).done, true)
  // every entry in order
  assert.equal((await item(wrote, async () => undefined)).done, true)
  // one is not: the item stays open and says which and why; a reused bundle is not asked about
  const asked = []
  const bad = await item(wrote, async b => { asked.push(b.name); return b.name === 'hubspot' ? 'its entry is `proven` on fingerprint aaa, and the folder\'s is now bbb' : undefined })
  assert.equal(bad.done, false)
  assert.match(bad.text, /^Entry written or updated[^.]*\. Not in order yet: hubspot: its entry is `proven` on fingerprint aaa, and the folder's is now bbb$/)
  assert.deepEqual(asked, ['hubspot', 'leads'])
  // a pattern written into the playbook is checked too, relative paths against the run's folder
  const pattern = { ...wrote, cwd: '/work', files: ['/library/connectors/hubspot.md', 'notes.md', '../plugin/playbook/apps-playbook/patterns/p.md'] }
  const seen = []
  const pb = await checklist(plan, pattern, { ...base, entry: async () => undefined, playbook: async f => { seen.push(f); return f.endsWith('/p.md') ? 'patterns/p.md: its row in SKILL.md\'s index does not carry its use_when word for word' : undefined } })
  assert.deepEqual(seen, ['/library/connectors/hubspot.md', '/work/notes.md', '/plugin/playbook/apps-playbook/patterns/p.md'])
  assert.equal(pb.at(-1).done, false)
  assert.match(pb.at(-1).text, /Not in order yet: patterns\/p\.md: its row in SKILL\.md's index does not carry its use_when word for word$/)
  // before any entry is written the item is plain: nothing is asked of the library
  const early = await item(emptyRecord('s', 'apps'), async () => 'never asked')
  assert.equal(early.done, false)
  assert.doesNotMatch(early.text, /Not in order/)
})

test('an example says what the service receives, and a log of requests is held to it', async () => {
  const { sentMissing, trialChecks } = await import('../lib/plan.js')
  const examples = [
    { id: 'E1', input: 'name, email and a note, then Save', expect: '"Saved"', sent: ['Jane Doe', 'jane@example.com', 'Met at "expo"'] },
    { id: 'E2', input: 'no email, then Save', expect: 'an error by the field' },
    { id: 'E3', input: 'look up a@b.co', expect: 'the name', sent: ['a@b.co'] },
  ]
  // the note never reached the service: the example is named with what is missing
  assert.deepEqual(sentMissing(examples, 'POST /crm/v3/objects/contacts {"properties":{"firstname":"Jane Doe","email":"jane@example.com"}}\nGET /search?email=a%40b.co\n'), [{ id: 'E1', missing: ['Met at "expo"'] }])
  // a value is found as a JSON body or a query string holds it
  assert.deepEqual(sentMissing(examples, '{"n":"Jane Doe","e":"jane@example.com","note":"Met at \\"expo\\""} q=a%40b.co'), [])
  assert.deepEqual(sentMissing([{ id: 'E9', input: 'i', expect: 'e', sent: ['Jane Doe'] }], 'GET /find?name=Jane+Doe'), [])
  const hidden = [{ id: 'E8', input: 'i', expect: 'e', sent: ['Basic [redacted]'] }]
  assert.deepEqual(sentMissing(hidden, 'authorization: Basic cmVsZWFzZTp3cm9uZw=='), [], 'a credential the record keeps hidden')
  assert.equal(sentMissing(hidden, 'authorization: Bearer abc').length, 1)
  assert.deepEqual(sentMissing(examples, '').map(m => m.id), ['E1', 'E3'])
  // a file is looked for by the digest of its bytes, which the stand-in logs
  const { sentFile } = await import('../lib/plan.js')
  assert.deepEqual(['file: test/hello.wav', 'File:test/a b.pdf ', 'en-US', 'profile: x'].map(sentFile), ['test/hello.wav', 'test/a b.pdf', undefined, undefined])
  const withFile = [{ id: 'E1', input: 'i', expect: 'e', sent: ['file: test/hello.wav', 'en-US'] }]
  assert.deepEqual(sentMissing(withFile, 'POST /recognize language=en-US file sha256=AB12cd bytes=44', { 'test/hello.wav': 'ab12cd' }), [])
  assert.deepEqual(sentMissing(withFile, 'POST /recognize language=en-US file sha256=ffff bytes=44', { 'test/hello.wav': 'ab12cd' }), [{ id: 'E1', missing: ['file: test/hello.wav'] }])
  assert.deepEqual(sentMissing(withFile, 'POST /recognize language=en-US test/hello.wav', {}), [{ id: 'E1', missing: ['file: test/hello.wav'] }], 'a file that is not there to digest is missing, whatever the log says')
  // what a trial checks: the answer, each expect step, the log for each example with `sent`
  assert.equal(trialChecks({}, examples), 2)
  assert.equal(trialChecks({ expect_text: 'Saved', screen: [{ action: 'type' }, { action: 'expect' }, { action: 'expect' }] }, [examples[1]]), 3)
  assert.equal(trialChecks({ expect_text: '  ' }, []), 0)
  // the plan shows the user what the service is to receive
  const text = renderPlan({ at: 'x', bundles: [], examples, next: 4 }, [])
  assert.match(text, /E1: name, email and a note, then Save → "Saved"\. The service receives: "Jane Doe", "jane@example\.com", "Met at "expo""/)
  assert.doesNotMatch(text.split('\n').find(l => l.includes('E2:')), /The service receives/)
})

test('the user could answer only after a turn ended or a question was put to them', async () => {
  const { userCouldAnswerSince } = await import('../lib/plan.js')
  const changed = '2026-12-03T09:51:27.000Z'
  assert.equal(userCouldAnswerSince(changed, { tools: [] }), false)
  // the turn that ended before the change is not an answer to it
  assert.equal(userCouldAnswerSince(changed, { turnEnds: ['2026-12-03T09:48:27.000Z'], tools: [{ at: '2026-12-03T09:51:30.000Z', tool: 'read' }] }), false)
  assert.equal(userCouldAnswerSince(changed, { turnEnds: ['2026-12-03T09:48:27.000Z', '2026-12-03T09:55:00.000Z'], tools: [] }), true)
  assert.equal(userCouldAnswerSince(changed, { tools: [{ at: '2026-12-03T09:52:00.000Z', tool: 'ask_user_question' }] }), true)
  assert.equal(userCouldAnswerSince(changed, { tools: [{ at: '2026-12-03T09:52:00.000Z', tool: 'ask_user_question', isError: true }] }), false)
})

test('an agreed plan changes only after the user has had a turn since agreeing', async () => {
  const { agreedPlanFrozen } = await import('../lib/plan.js')
  const agreed = { at: '2026-12-03T10:00:00.000Z', approved: true }
  assert.match(agreedPlanFrozen(agreed, { turnEnds: ['2026-12-03T09:59:00.000Z'], tools: [] }), /changes only when they ask.*change the app/)
  assert.equal(agreedPlanFrozen(agreed, { turnEnds: ['2026-12-03T10:05:00.000Z'], tools: [] }), undefined)
  assert.equal(agreedPlanFrozen(agreed, { tools: [{ at: '2026-12-03T10:02:00.000Z', tool: 'ask_user_question' }] }), undefined)
  assert.equal(agreedPlanFrozen({ at: agreed.at }, { tools: [] }), undefined, 'a plan not yet agreed changes freely')
})

test('the plan shows the user the steps each example will be checked by, and what the plan leaves unsaid', async () => {
  const plan = { at: 'x', summary: 'notes', next: 3, bundles: [{ name: 'notes', role: 'app', build: true }], examples: [{ id: 'E1', input: 'add a note', expect: '1 note' }, { id: 'E2', input: 'add two', expect: '2 notes' }] }
  const step = (action, rest) => ({ action, ...rest })
  const checks = [{ app: 'notes', journeys: [
    { example: 'E1', steps: [step('type', { label: 'New note', text: 'milk' }), step('click', { text: 'Add note' }), step('expect', { text: '1 note' })] },
    { example: 'E2', steps: [step('upload', { label: 'Photo', file: 'test/a.png' }), step('expect', { text: '2 notes' })] },
    { example: 'E1', held: true, steps: [step('click', { text: 'Secret' }), step('expect', { text: 'hidden' })] },
  ], questions: ['what does an empty note do?'] }]
  const text = planForUser(plan, [], [], checks)
  assert.match(text, /On the screen of notes, these steps are done in a browser[\s\S]*- E1: type "milk" in New note → press Add note → see "1 note"\n  - E2: choose test\/a\.png in Photo → see "2 notes"\n  - and one more check, not shown/)
  assert.doesNotMatch(text, /Secret|hidden/, 'the held-out journey is not shown')
  assert.doesNotMatch(planForUser(plan, [], [], [{ ...checks[0], journeys: checks[0].journeys.filter(j => !j.held) }]), /one more check, not shown/, 'none is promised when none was written')
  assert.match(text, /\*\*What the plan does not say yet\*\*[^\n]*\n- what does an empty note do\?/)
  assert.doesNotMatch(planForUser(plan, [], []), /done in a browser|does not say yet/)
})

test('the plan written for the user holds what they agree to, and no folder, source address or checklist', async () => {
  const { planForUser, FOR_USER_OPEN, FOR_USER_CLOSE } = await import('../lib/plan.js')
  const plan = { at: 'x', summary: 'a lead form', needs: ['a test contact'], next: 3, bundles: [
    { name: 'leads', role: 'app', build: true },
    { name: 'hubspot', role: 'connector', build: true, needs: ['a private app token'], brief: { service: 'create', auth: 'bearer', standIn: 'a server', sources: [{ at: 'https://d.example/ref', covers: ['service', 'auth'] }] } },
    { name: 'whatsapp', role: 'connector', build: false },
  ], examples: [{ id: 'E1', input: "type 'Jane', a note 'Met at expo', Save", expect: '"Saved".', sent: ['Jane', 'Met at expo'] }, { id: 'E2', input: 'no email', expect: 'an error' }] }
  const text = planForUser(plan, [{ at: 'a', tool: 'web_fetch', args: { url: 'https://d.example/ref' } }])
  const lines = text.split('\n')
  assert.equal(lines[0], '**Plan:** a lead form')
  // connectors first; a new one says what stands behind its research, a reused one that it is not rebuilt
  assert.ok(lines.includes('- **hubspot**: connector, new. Research: read from a source: service, auth; from memory, no source: stand-in.'))
  assert.ok(lines.includes('- **whatsapp**: connector, reused as it was built before, not rebuilt.'))
  assert.ok(lines.includes('- **leads**: app, new.'))
  // what the user must provide, from every bundle and the plan, once
  assert.deepEqual(lines.slice(lines.indexOf('**What I need from you**') + 1, lines.indexOf('**What I need from you**') + 3), ['- a private app token', '- a test contact'])
  // each example in full, with what the service must receive
  assert.ok(lines.includes('| | You do | You get | The service receives |'))
  assert.ok(lines.includes(`| E1 | type 'Jane', a note 'Met at expo', Save | "Saved". | "Jane", "Met at expo" |`))
  assert.ok(lines.includes('| E2 | no email | an error | |'))
  assert.ok(lines.some(l => l.startsWith('- To check it for real: once it is installed, open Plugins')))
  // a connector whose service takes no credential asks the user for no key
  const open = { ...plan, bundles: [plan.bundles[0], { ...plan.bundles[1], brief: { ...plan.bundles[1].brief, auth: 'None: every endpoint is public' } }] }
  const openLines = planForUser(open).split('\n')
  assert.ok(!openLines.some(l => l.includes('save your own key')))
  assert.ok(openLines.includes('- hubspot needs no key: the research found the service takes calls with no credential, so there is nothing for you to save.'))
  const both = { ...plan, bundles: [...open.bundles, { ...plan.bundles[1], name: 'stripe' }] }
  assert.ok(planForUser(both).split('\n').some(l => l.startsWith('- To check stripe for real: once it is installed')))
  // a cell keeps a table's shape: no bar, no line break
  assert.ok(planForUser({ ...plan, examples: [{ id: 'E1', input: 'a|b\nc', expect: 'x' }] }).split('\n').includes('| E1 | a\\|b c | x |'))
  // what is not checked is said before the yes, for connectors built here only
  assert.ok(lines.some(l => l.startsWith('- Not checked against the real service: hubspot is tried against a stand-in')))
  assert.equal(lines.at(-1), 'Do you agree to this plan, or should anything change?')
  assert.doesNotMatch(text, /https?:|\[ \]|apps_|\/library\//)
  assert.ok(lines.length < 30)
  // a plan with nothing to build against a service says nothing of stand-ins
  assert.doesNotMatch(planForUser({ at: 'x', bundles: [{ name: 'whatsapp', role: 'connector', build: false }, { name: 'leads', role: 'app', build: true }], examples: [], next: 1 }), /stand-in|broken copy/)
  assert.match(FOR_USER_OPEN + FOR_USER_CLOSE, /^----- for the user.*----- to here -----$/)
})

test('a service\'s own API address is not a source, and every part written says where it is from', async () => {
  const { isServiceAddress, noneFound } = await import('../lib/plan.js')
  assert.deepEqual(['https://api.hubapi.com/crm/v3/objects/contacts?limit=1', 'https://api.github.com/zen', 'https://API.example.com'].map(isServiceAddress), [true, true, true])
  // documentation, and a description of the API, may live on such a host; other hosts are pages
  assert.deepEqual(['https://api.slack.com/docs/rate-limits', 'https://api.example.com/openapi.json', 'https://api.example.com/v2/reference/contacts', 'https://developers.hubspot.com/docs/api/crm/contacts', 'connectors/hubspot.md', 'not a url'].map(isServiceAddress), [false, false, false, false, false, false])
  assert.deepEqual(['None found: assume no webhook', 'not documented; assume 10/s', 'Nothing was found', 'No webhook is used', 'A server that answers none found'].map(noneFound), [true, true, true, false, false])

  const fetched = url => ({ at: 'a', tool: 'web_fetch', args: { url } })
  const api = 'https://api.hubapi.com/crm/v3/objects/contacts', docs = 'https://developers.hubspot.com/docs/api/crm/contacts'
  // fetched and named, it still stands behind nothing, and the plan is refused for it
  const live = { service: 's', auth: 'a', sources: [{ at: api, covers: ['service', 'auth'] }] }
  assert.deepEqual(sourcesRead(live, [fetched(api)]), [])
  assert.deepEqual(backing(live, [fetched(api)]).read, [])
  assert.match(briefGaps(live).join('; '), /a page about the service in place of https:\/\/api\.hubapi\.com\/crm\/v3\/objects\/contacts, which is the service's own API address/)
  // a part beyond service and auth with no source is a gap; covered, or said not to be documented, it is not
  const bare = { service: 's', auth: 'a', spec: 'None found: looked in the docs, their llms.txt and GitHub', standIn: 'a server', webhook: 'none', sources: [{ at: docs, covers: ['service', 'auth'] }] }
  assert.deepEqual(briefGaps(bare).map(g => g.split(' (')[0]), ['a source that covers `webhook`', 'a source that covers `stand_in`'])
  const whole = { service: 's', auth: 'a', spec: 'None found: looked in the docs, their llms.txt and GitHub', standIn: 'a server', webhook: 'None found: the build needs none', sources: [{ at: docs, covers: ['service', 'auth', 'stand_in'] }] }
  assert.deepEqual(briefGaps(whole), [])
  // the stand-in is never "none found": the reference page says what the service answers
  assert.match(briefGaps({ ...whole, standIn: 'None found: I will make one up', sources: [{ at: docs, covers: ['service', 'auth'] }] }).join(), /a source that covers `stand_in` \(the reference page of each operation/)
  // a source named and never read is told apart from one read, by the address given to the tool
  const { sourcesUnread, pagesFetched } = await import('../lib/plan.js')
  const made = { service: 's', auth: 'a', sources: [{ at: docs, covers: ['service'] }, { at: 'https://developers.hubspot.com/docs/made-up', covers: ['auth'] }, { at: api, covers: ['auth'] }] }
  assert.deepEqual(sourcesUnread(made, [fetched(docs), fetched(api)]), ['https://developers.hubspot.com/docs/made-up'])
  assert.deepEqual(pagesFetched([fetched(docs), fetched(api), fetched(docs), { at: 'a', tool: 'web_fetch', isError: true, args: { url: 'https://x.example/gone' } }]), [docs])
  assert.equal(isServiceAddress('https://api.hubspot.com/api-catalog-public/v1/apis/crm/v3/objects/contacts'), false)
  // a host that holds documentation under an `api.` name: Slack's methods are called at slack.com/api
  assert.deepEqual(['https://api.slack.com/methods/chat.postMessage', 'https://api.jquery.com/jQuery.ajax/', 'https://slack.com/api/chat.postMessage'].map(u => isServiceAddress(u, ['https://slack.com/api'])), [false, false, true])
  // an API is also told by a path that begins with a version or holds api/v<n>, never on a documentation host
  assert.deepEqual(['https://ark.ap-southeast.example.com/api/v3/contents/generations', 'https://example.com/v1/users', 'https://docs.example.com/v1/guide', 'https://docs.example.com/en/docs/ModelArk/1520757', 'https://core.telegram.org/bots/api'].map(u => isServiceAddress(u)), [true, true, false, false, false])
  // and by the brief: an address under a base its `service` or `auth` names
  const { serviceBases } = await import('../lib/plan.js')
  const slack = { service: 'Posts a message with POST https://slack.com/api/chat.postMessage. Reference: https://docs.slack.dev/reference/methods.', auth: 'A bot token as Bearer; tokens come from https://voice.example.com/token.', sources: [{ at: 'https://slack.com/api/auth.test', covers: ['auth'] }, { at: 'https://docs.slack.dev/reference/methods', covers: ['service'] }] }
  assert.deepEqual(serviceBases(slack), ['https://slack.com/api/chat.postMessage', 'https://voice.example.com/token'])
  assert.equal(isServiceAddress('https://slack.com/api/chat.postMessage?x=1', serviceBases(slack)), true)
  assert.equal(isServiceAddress('https://slack.com/help/articles/1', serviceBases(slack)), false)
  assert.equal(isServiceAddress('https://slack.com/api/auth.test'), false, 'not told by its shape alone')
  // a page read with apps_page counts as one fetched with web_fetch
  assert.deepEqual(sourcesRead(slack, [{ at: 'a', tool: 'apps_page', args: { url: 'https://docs.slack.dev/reference/methods' } }]).map(x => x.at), ['https://docs.slack.dev/reference/methods'])
  const base = { ...slack, service: 'The API is at https://slack.com/api.' }
  assert.match(briefGaps(base).join('; '), /in place of https:\/\/slack\.com\/api\/auth\.test, which is the service's own API address/)
  assert.deepEqual(sourcesRead(base, [fetched('https://slack.com/api/auth.test'), fetched('https://docs.slack.dev/reference/methods')]).map(s => s.at), ['https://docs.slack.dev/reference/methods'])
  // such a part is not counted as from memory, and the plan says what it is
  assert.deepEqual(backing(whole, [fetched(docs)]), { read: ['service', 'auth', 'stand_in'], named: [], none: [] })
  const text = renderPlan({ at: 'x', bundles: [{ name: 'hubspot', role: 'connector', build: true, brief: whole }], examples: [], next: 1 }, [], [fetched(docs)])
  assert.match(text, /webhook: None found: the build needs none \[not in the documentation: an assumption\]/)
})

test('research has an end: ten reads in a turn with no plan, and the user is asked', async () => {
  const { researchSpent, RESEARCH_LIMIT, RESEARCH_SPENT } = await import('../lib/plan.js')
  const read = (n, tool = 'web_fetch') => ({ at: `2026-12-04T10:00:${String(n).padStart(2, '0')}.000Z`, tool, args: { url: `https://docs.example.com/${n}` } })
  const nine = Array.from({ length: RESEARCH_LIMIT - 1 }, (_, i) => read(i))
  assert.equal(researchSpent({ tools: nine }), false)
  assert.equal(researchSpent({ tools: [...nine, { ...read(30, 'apps_page'), isError: true }] }), true, 'a read that failed was a guess too')
  assert.equal(researchSpent({ tools: [...nine, { at: '2026-12-04T10:00:40.000Z', tool: 'read', args: {} }] }), false, 'only pages count')
  // the user spoke: what they give can be read
  assert.equal(researchSpent({ tools: [...nine, read(30)], turnEnds: ['2026-12-04T10:00:45.000Z'] }), false)
  // once a plan is recorded, reading for a change to it is not held back
  assert.equal(researchSpent({ tools: [...nine, read(30)], plan: { at: 'x', bundles: [{ name: 'crm', role: 'connector', build: true }], examples: [], next: 1 } }), false)
  assert.equal(researchSpent({ tools: [...nine, read(3), read(3, 'apps_page'), read(5)] }), false, 'a page read again is not a new guess')
  assert.match(RESEARCH_SPENT, /ask the user for the address/)
})

test('a page that came back with no body is not a source, and service and auth are never assumed', async () => {
  const { bodyWords, THIN_PAGE, sourcesEmpty } = await import('../lib/plan.js')
  const menus = 'Docs\n\n![logo](https://cdn.example.com/a-very-long-address-of-an-image-with-many-words.svg)\n\n[Pricing](https://example.com/pricing) [API Reference](https://example.com/ref)\n\nSearch\n\nFeedback\n\nLast updated:\n\nCopyright 2026 Example Pte. Ltd. All rights reserved worldwide.'
  const body = `## Request\n\n${'Send the recording as base64 text in the body, with its format and language. '.repeat(12)}\n\n| Header | Type | Meaning of the header in a call |\n`
  assert.ok(bodyWords(menus) < THIN_PAGE, String(bodyWords(menus)))
  assert.ok(bodyWords(body) >= THIN_PAGE)
  assert.ok(bodyWords('录音文件识别极速版接口说明：请求地址、请求头和请求体的每个字段都在本页列出，返回结果直接包含识别文本。'.repeat(8)) >= THIN_PAGE, 'a script without spaces is counted by its characters')
  const docs = 'https://docs.example.com/en/docs/recognise', guess = 'https://docs.example.com/en/docs/auth-guess'
  const fetched = (url, words) => ({ at: 'a', tool: 'web_fetch', args: { url }, ...(words === undefined ? {} : { words }) })
  const brief = { service: 's', auth: 'a', sources: [{ at: docs, covers: ['service'] }, { at: guess, covers: ['auth'] }] }
  const tools = [fetched(docs, 640), fetched(guess, 9)]
  assert.deepEqual(sourcesRead(brief, tools).map(s => s.at), [docs])
  assert.deepEqual(sourcesEmpty(brief, tools), [guess])
  assert.deepEqual(sourcesEmpty(brief, [...tools, { at: 'b', tool: 'apps_page', args: { url: guess }, words: 700 }]), [], 'read again in full, it is a source')
  assert.deepEqual(sourcesRead(brief, [fetched(docs), fetched(guess)]).length, 2, 'a record written before pages were measured counts them as read')
  assert.match(briefGaps({ ...brief, auth: 'None found: assuming a signed request with an access key' }).join('; '), /`auth` from a page that tells it: it cannot be assumed\. End your turn and ask the user/)
})

test('a trial may call the real service: the credential is named, never given, and never sent to a stand-in', async () => {
  const { realSettings } = await import('../lib/plan.js')
  assert.deepEqual(realSettings({ apiKey: 'ACME_API_KEY' }, { region: 'eu' }), { names: { apiKey: 'ACME_API_KEY' } })
  // a value where the name belongs is refused, and the answer does not repeat it
  const value = realSettings({ apiKey: 'sk-live-1234567890abcdef' })
  assert.match(value.problem, /not a name/)
  assert.ok(!value.problem.includes('sk-live'))
  assert.match(realSettings({ apiKey: 'ACME_API_KEY' }, { baseUrl: 'http://127.0.0.1:4010' }).problem, /sent to the stand-in/)
  assert.match(realSettings({ apiKey: 'ACME_API_KEY' }, { baseUrl: 'http://localhost:4010/v1' }).problem, /sent to the stand-in/)
  // any address apps_check calls local: a container's view of this machine, or host:port with no scheme
  assert.match(realSettings({ apiKey: 'ACME_API_KEY' }, { baseUrl: 'http://host.docker.internal:4010' }).problem, /sent to the stand-in/)
  assert.match(realSettings({ apiKey: 'ACME_API_KEY' }, { baseUrl: 'localhost:4010' }).problem, /sent to the stand-in/)
  assert.match(realSettings({ apiKey: 'ACME_API_KEY' }, { apiKey: 'test-token' }).problem, /in both/)
  for (const bad of [undefined, 'ACME_API_KEY', [], {}, { apiKey: 7 }]) assert.ok(realSettings(bad).problem, JSON.stringify(bad))
})

test('the checklist says which connector met the real service; the item is optional and never the next one', async () => {
  const r = emptyRecord('s', 'apps')
  r.cwd = '/w'
  const f = facts({ '/w/hubspot': 'h1' })
  const item = async () => (await checklist({ ...PLAN, approved: true }, r, f)).find(i => /called the real service/.test(i.text))
  assert.equal((await item()).optional, true)
  assert.equal((await item()).done, false)
  // a stand-in trial does not tick it
  r.trials.push({ at: '1', dir: '/w/hubspot', ok: true, folder: '', kind: 'task', fingerprint: 'h1', settings: ['baseUrl', 'token'] })
  assert.equal((await item()).done, false)
  // a failed real trial, or one of the bundle as it was before a change, does not either
  r.trials.push({ at: '2', dir: '/w/hubspot', ok: false, folder: '', kind: 'task', fingerprint: 'h1', real: ['token'] })
  r.trials.push({ at: '3', dir: '/w/hubspot', ok: true, folder: '', kind: 'task', fingerprint: 'h0', real: ['token'] })
  assert.equal((await item()).done, false)
  r.trials.push({ at: '4', dir: '/w/hubspot', ok: true, folder: '', kind: 'task', fingerprint: 'h1', real: ['token'] })
  assert.equal((await item()).done, true)
  // a real trial is not the stand-in trial
  const only = emptyRecord('s', 'apps'); only.cwd = '/w'
  only.trials.push({ at: '1', dir: '/w/hubspot', ok: true, folder: '', kind: 'task', fingerprint: 'h1', real: ['token'] })
  const items = await checklist({ ...PLAN, approved: true }, only, f)
  assert.equal(items.find(i => /ran against a stand-in/.test(i.text)).done, false)
  // with everything else done, the plan names no optional item as next
  const text = renderPlan({ ...PLAN, approved: true }, items.map(i => ({ ...i, done: !i.optional })))
  assert.ok(!/Next:.*called the real service/.test(text))
})

test('the settings a user saved for an installed bundle are read from the profile patch, by the bundle\'s own row ids', async () => {
  const { savedSettings } = await import('../lib/trial.js')
  const { localAddress } = await import('../lib/plan.js')
  const { mkdtemp, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'apps-saved-'))
  await writeFile(join(dir, 'package.json'), '{}')
  await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: acme\n      name: 'acme'\n      config:\n        region: eu\n")
  const profile = "- id: llm-deepseek\n  config:\n    apiKeyEnv: DEEPSEEK_API_KEY\n- id: acme\n  config:\n    apiKey: user-key-12345678\n    baseUrl: ''\n- id: other\n  config:\n    apiKey: not-this-one\n"
  assert.deepEqual(await savedSettings(dir, profile), { apiKey: 'user-key-12345678' })
  assert.deepEqual(await savedSettings(dir, ''), {})
  assert.deepEqual(await savedSettings(dir, ': not yaml ['), {})
  assert.equal(localAddress({ baseUrl: 'http://127.0.0.1:4010', apiKey: 'k' }), 'baseUrl = http://127.0.0.1:4010')
  assert.equal(localAddress({ baseUrl: 'https://api.acme.example/v1' }), undefined)
})

test('the checklist asks a bundle that calls the model for a passing trial with nothing canned', async () => {
  const r = emptyRecord('s', 'apps'); r.cwd = '/w'
  const f = { ...facts({ '/w/leads': 'l1' }), usesModel: async dir => dir === '/w/leads' }
  const item = async () => (await checklist({ ...PLAN, approved: true }, r, f)).find(i => /own call to the Harness's model ran/.test(i.text))
  assert.equal(await item(), undefined, 'not asked before the bundle has a trial to name its folder')
  r.trials.push({ at: '1', dir: '/w/leads', ok: true, folder: '', kind: 'app', fingerprint: 'l1', settings: ['cannedModelResponse'] })
  assert.equal((await item()).done, false)
  r.trials.push({ at: '2', dir: '/w/leads', ok: true, folder: '', kind: 'app', fingerprint: 'l1' })
  assert.equal((await item()).done, true)
})

test('the checklist names the trial kind the folder needs: a connector with its own key form needs an app trial', async () => {
  const r = emptyRecord('s', 'apps'); r.cwd = '/w'
  const f = { ...facts({ '/w/hubspot': 'h1' }), trialKind: async dir => dir === '/w/hubspot' ? 'app' : undefined }
  const item = async () => (await checklist({ ...PLAN, approved: true }, r, f)).find(i => /^hubspot: apps_trial kind/.test(i.text))
  assert.match((await item()).text, /kind "task"/, 'before a trial names its folder, the kind its role needs')
  r.trials.push({ at: '1', dir: '/w/hubspot', ok: true, folder: '', kind: 'task', fingerprint: 'h1' })
  assert.match((await item()).text, /kind "app"/)
  assert.equal((await item()).done, false, 'a passing trial of another kind does not tick it')
  r.trials.push({ at: '2', dir: '/w/hubspot', ok: true, folder: '', kind: 'app', fingerprint: 'h1' })
  assert.equal((await item()).done, true)
})

test('trials of one bundle that failed since the user last answered are counted; a twin, a stopped check and an earlier turn are not', () => {
  const t = (at, dir, ok, fingerprint = 'f') => ({ at, dir, ok, ...(fingerprint ? { fingerprint } : {}) })
  const trials = [t('1', '/w/a', false), t('2', '/w/a', false), t('3', '/w/a-twin', false), t('4', '/w/a', false, ''), t('5', '/w/a', true), t('6', '/w/b', false)]
  assert.deepEqual(failedSinceUser('/w/a', trials, undefined), { app: 2, any: 2 })
  assert.deepEqual(failedSinceUser('/w/a', [...trials, { ...t('7', '/w/a', false), blame: 'stand-in' }], undefined), { app: 2, any: 3 }, 'one that was not the app\'s counts only towards the larger limit')
  assert.equal(failedSinceUser('/w/a/', trials, { turnEnds: ['1x'], tools: [] }).app, 1, 'the user\'s turn starts the count again')
  assert.equal(failedSinceUser('/w/a', trials, { turnEnds: [], tools: [{ at: '2x', tool: 'ask_user_question' }] }).any, 0, 'so does an answered question')
  assert.equal(FAIL_LIMIT, 8)
})

test('an app whose trial passed has an optional item for looking at its pictures, ticked by a read_image of one made after the trial', async () => {
  const r = emptyRecord('s', 'apps')
  r.cwd = '/w'
  const look = async () => (await checklist({ ...PLAN, approved: true }, r, facts({ '/w/leads': 'l1' }, ['whatsapp']))).find(i => i.text.startsWith('leads: its screen was looked at'))
  assert.equal(await look(), undefined)
  r.trials.push({ at: '2', dir: '/w/leads', ok: true, folder: '', kind: 'app', fingerprint: 'l1' })
  assert.deepEqual([(await look()).done, (await look()).optional], [false, true])
  // a picture read before the trial, or another bundle's, is no look at this screen
  r.tools.push({ at: '1', tool: 'read_image', args: { path: '/tmp/apps-screens/s/leads/wide-light.png' } }, { at: '3', tool: 'read_image', args: { path: '/tmp/apps-screens/s/hubspot/wide-light.png' } })
  assert.equal((await look()).done, false)
  r.tools.push({ at: '3', tool: 'read_image', args: { path: '/tmp/apps-screens/s/leads/wide-dark.png' } })
  assert.equal((await look()).done, true)
  // a connector has no screen and no such item
  assert.ok(!(await checklist({ ...PLAN, approved: true }, r, facts({ '/w/leads': 'l1' }))).some(i => i.text.startsWith('hubspot: its screen')))
})

test('an app\'s screen contract is complete when every control has a label and a kind, a list its options, and the screen wording of its own', () => {
  assert.match(screenGaps(undefined).join(), /a `screen`: the controls the user acts on/)
  assert.match(screenGaps({ controls: [], shows: [] }).join(), /at least one line in `shows`/)
  // A screen that only shows needs no control.
  assert.deepEqual(screenGaps({ controls: [], shows: ['20 posts'] }), [])
  assert.match(screenGaps({ controls: [{ label: 'Size', kind: 'list' }], shows: ['2816x1584'] }).join(), /the `options` the list "Size" offers/)
  assert.match(screenGaps({ controls: [{ label: 'Prompt', kind: 'field', multiple: true }], shows: ['done'] }).join(), /no `multiple` on "Prompt": only a file control takes several/)
  assert.deepEqual(screenGaps({ controls: [{ label: 'Images', kind: 'file', multiple: true }], shows: ['done'] }), [])
  assert.deepEqual(screenFromArgs({ controls: [{ label: 'Images', kind: 'file', multiple: true }, { label: 'Notes', kind: 'file', multiple: 'yes' }], shows: ['done'] }).controls, [{ label: 'Images', kind: 'file', multiple: true }, { label: 'Notes', kind: 'file' }], 'only `true` makes a control take several')
  assert.match(screenLines({ controls: [{ label: 'Images', kind: 'file', multiple: true }], shows: [] })[0], /file \(several\): Images/)
  assert.match(screenGaps({ controls: [{ label: 'Go', kind: 'press' }], shows: ['done'] }).join(), /a `kind` for "Go", one of field, list, checkbox, file, button/)
  assert.match(screenGaps({ controls: [{ label: 'Keywords', kind: 'field' }, { label: 'keywords', kind: 'button' }], shows: ['1 post'] }).join(), /two of them have the same label/)
  assert.deepEqual(screenGaps({ controls: [{ label: 'Prompt', kind: 'field' }, { label: 'Size', kind: 'list', options: ['1:1', '16:9'] }, { label: 'Generate', kind: 'button' }], shows: ['2048x2048'] }), [])
})

test('a screen contract as apps_plan is given it, and as the plan shows it', () => {
  const screen = screenFromArgs({ controls: [{ label: ' Prompt ', kind: 'field', options: [] }, { label: 'Size', kind: 'list', options: ['1:1', ' 16:9 '] }, { label: '', kind: '' }], shows: [' 2048x2048 ', ''] })
  assert.deepEqual(screen, { controls: [{ label: 'Prompt', kind: 'field' }, { label: 'Size', kind: 'list', options: ['1:1', '16:9'] }], shows: ['2048x2048'] })
  assert.deepEqual(screenLines(screen), ['      field: Prompt', '      list: Size (1:1, 16:9)', '      the screen shows: 2048x2048'])
  assert.equal(screenFromArgs(undefined), undefined)
})

test('the plan shows the user the screen they are agreeing to', () => {
  const plan = { at: '2026-12-12T00:00:00.000Z', summary: 'An image app.', examples: [{ id: 'E1', input: 'type a prompt', expect: 'a picture' }], next: 2, bundles: [{ name: 'image-studio', role: 'app', build: true, screen: { controls: [{ label: 'Prompt', kind: 'field' }, { label: 'Size', kind: 'list', options: ['1:1', '16:9'] }, { label: 'Generate', kind: 'button' }], shows: ['2048x2048'] } }] }
  const shown = planForUser(plan)
  assert.match(shown, /\*\*The screen of image-studio\*\*/)
  assert.match(shown, /- Prompt: a box you type in/)
  assert.match(shown, /- Size: a list you choose from \(1:1, 16:9\)/)
  assert.match(shown, /- Generate: a button you press/)
  assert.match(shown, /- It shows: 2048x2048/)
})

test('an example quotes the user\'s request, and the plan says which of its sentences no example shows', async () => {
  const { applyEvent } = await import('../lib/recorder.js')
  const r = emptyRecord('s', 'apps')
  const say = (text, kind = 'user') => applyEvent(r, { type: 'user/message', timestamp: '2026-12-14T10:00:00.000Z', data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] } })
  say('Build me an app called HN Hiring Radar. It shows each job post as a row with company, role and location. I can filter the rows as I type in a field labelled "Keywords", and my filters are still there when I come back. Which company has a post that mentions kubernetes?')
  say('run the tool', 'tool')
  say('Decide yourself')
  assert.equal(r.asked.length, 2, 'only what the user typed is kept')
  // The user's words, as words: case, quotes and spacing aside; a word cut in half is not a quote.
  assert.equal(quotesUser('My  filters are still there when I come back', r.asked), true)
  assert.equal(quotesUser('a post that mentions Kubernetes', r.asked), true)
  assert.equal(quotesUser('the filters persist across visits', r.asked), false, 'a summary is not a quote')
  assert.equal(quotesUser('ubernete', r.asked), false)
  assert.equal(quotesUser('', r.asked), false)
  const examples = [
    { id: 'E1', input: 'type rust', expect: '1 post', from: 'filter the rows as I type in a field labelled "Keywords"' },
    { id: 'E2', input: 'open the app', expect: '6 posts', from: 'shows each job post as a row' },
  ]
  const left = unshownAsks(r.asked, examples)
  assert.ok(left.includes('Which company has a post that mentions kubernetes?'), 'what nothing shows is listed')
  assert.ok(!left.some(x => /Keywords/.test(x)), 'a sentence an example quotes from is not')
  assert.ok(left.includes('my filters are still there when I come back.'), 'the second ask of one sentence is its own')
  assert.ok(!left.includes('Decide yourself'), 'a short answer is not a request of its own')
  const shown = planForUser({ at: 'x', summary: 's', bundles: [{ name: 'radar', role: 'app', build: true }], examples }, [], r.asked)
  assert.match(shown, /\*\*From your request, not shown by an example\*\*[\s\S]*- "Which company has a post that mentions kubernetes\?"/)
  assert.doesNotMatch(planForUser({ at: 'x', summary: 's', bundles: [], examples }, [], []), /not shown by an example/, 'nothing recorded, nothing listed')
})

test('a plan with a connector, an app or examples waits for the user before anything of it is scaffolded or installed; a single plugin does not', async () => {
  const { awaitsAgreement, takesNoKey } = await import('../lib/plan.js')
  const plugin = { at: '', next: 1, examples: [], bundles: [{ name: 'wc', role: 'plugin', build: true }] }
  assert.equal(awaitsAgreement(undefined), false)
  assert.equal(awaitsAgreement(plugin), false)
  assert.equal(awaitsAgreement({ ...plugin, examples: [{ id: 'E1', input: 'a', expect: 'b' }] }), true)
  assert.equal(awaitsAgreement({ ...plugin, bundles: [{ name: 'crm', role: 'connector', build: true }] }), true)
  assert.equal(awaitsAgreement({ ...plugin, bundles: [{ name: 'crm', role: 'connector', build: true }], approved: true }), false)
  for (const auth of ['None: every v0 endpoint is public', 'None today: the service is not reachable', 'No credential: the API is open']) assert.equal(takesNoKey(auth), true, auth)
  for (const auth of ['Bearer token in Authorization', 'None found: the docs do not say', undefined]) assert.equal(takesNoKey(auth), false, String(auth))
})

test('a brief may rest on the user\'s own words about their service, quoted; a file the session wrote itself is no source', async () => {
  const { sourcesRead, backing, briefFromArgs, planForUser } = await import('../lib/plan.js')
  const asked = ['First a connector for our greeting service; the service is not reachable yet, so for now the connector itself returns "Hello, <name>!" for a name.']
  const brief = briefFromArgs({ service: 'greet(name) gives "Hello, <name>!"', auth: 'None today: the service is not reachable', stand_in: 'None needed: the connector answers itself', sources: [{ at: 'request', quote: 'the connector itself returns "Hello, <name>!" for a name', covers: ['service', 'auth', 'stand_in'] }] })
  assert.equal(brief.sources[0].quote, 'the connector itself returns "Hello, <name>!" for a name')
  assert.deepEqual(backing(brief, [], asked).read, ['service', 'auth', 'stand_in'])
  // words the user never wrote, too few words, or no quote stand behind nothing
  for (const quote of ['the service answers in JSON', 'for a name', undefined]) assert.deepEqual(sourcesRead({ ...brief, sources: [{ at: 'request', covers: ['service'], ...(quote ? { quote } : {}) }] }, [], asked), [], String(quote))
  // the part written for the user says which parts are from their own words
  const plan = { at: 'x', summary: 'greeting', next: 2, examples: [], bundles: [{ name: 'greeting', role: 'connector', build: true, brief }] }
  assert.ok(planForUser(plan, [], asked).includes('- **greeting**: connector, new. Research: from your own request: service, auth, stand-in.'))
  // a contract the agent wrote and then read is its own words
  const own = { ...brief, sources: [{ at: 'greeting.contract.md', covers: ['service', 'auth'] }] }
  const tools = [{ at: 'a', tool: 'write', args: { file_path: '/w/greeting.contract.md', content: 'x' } }, { at: 'b', tool: 'read', args: { file_path: '/w/greeting.contract.md' } }]
  assert.deepEqual(sourcesRead(own, tools), [])
  assert.deepEqual(sourcesRead(own, tools.slice(1)), own.sources)
})

test('after a passing trial of an app whose evaluator has not passed, the owed examples point to the evaluator, not to a trial each', async () => {
  const { owedHint } = await import('../lib/plan.js')
  assert.match(owedHint(['E1 (a → b)', 'E2 (c → d)'], 'image-studio'), /Do not trial them one by one: run the evaluator's trial on image-studio next \(`evaluator: true`\)/)
  assert.match(owedHint(['E1 (a → b)']), /Give each to a trial with `examples`/)
  assert.doesNotMatch(owedHint(['E1 (a → b)']), /evaluator/)
})

test('a service retry button needs an owned example with a failure, a click and recovery', async () => {
  const { missingRetry } = await import('../lib/plan.js')
  const app = { name: 'notes', role: 'app', build: true, screen: { controls: [{ kind: 'button', label: 'Retry note' }] } }
  const connector = { name: 'records', role: 'connector', build: true }
  const example = { id: 'E1', owner: 'notes', input: 'Press Retry note', expect: 'Saved' }
  const retry = { failure: 'Failed', button: 'Retry note', recovery: 'Saved' }
  assert.match(missingRetry([app, connector], [example]), /retry.failure/)
  assert.match(missingRetry([{ ...app, brief: {} }], [example]), /Retry note/)
  assert.match(missingRetry([app, connector], [{ ...example, owner: 'other', retry }]), /Retry note/)
  assert.equal(missingRetry([app, connector], [{ ...example, retry }]), undefined)
  assert.equal(missingRetry([app], [example]), undefined)
  assert.equal(missingRetry([{ ...app, protectedWrites: [{}] }, connector], [example]), undefined)
})

test('a planned library build refuses the workspace path before writing the scaffold', async t => {
  const { registerTools } = await import('../lib/tools.js')
  const { updateRecord } = await import('../lib/runs.js')
  const { access } = await import('node:fs/promises')
  const home = await mkdtemp(join(tmpdir(), 'apps-plan-path-'))
  const was = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(async () => {
    if (was === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = was
    await rm(home, { recursive: true, force: true })
  })
  const tools = new Map()
  registerTools({ get: () => undefined, on: () => () => {}, effect: () => () => {}, tools: { register: tool => tools.set(tool.name, tool) } }, { library: home })
  const id = 'planned-path'
  await updateRecord(id, 'apps', r => {
    r.plan = { at: '1', approved: true, bundles: [{ name: 'inventory', role: 'app', build: true }], examples: [] }
  })
  const dir = join(home, 'inventory')
  await assert.rejects(tools.get('apps_scaffold').execute({ kind: 'app', name: 'inventory', dir, title: 'Inventory', description: 'Stock' }, { agent: { id } }), /Set dir to .*apps\/inventory/)
  await assert.rejects(access(dir), { code: 'ENOENT' })
})

test('apps_plan holds back an app\'s plan with no example of its screen, and takes the agreement once one is added', async () => {
  const { registerTools } = await import('../lib/tools.js')
  const home = await mkdtemp(join(tmpdir(), 'apps-plan-'))
  const was = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const run = async evaluator => {
      const tools = new Map()
      const journey = id => ({ example: id, steps: [{ action: 'expect', text: '12 events' }] })
      const ask = async (_system, user) => JSON.stringify(user.includes('- E2: given')
        ? { journeys: [journey('E2')], questions: ['E1 asks the connector.'], outside: ['E1'] }
        : { journeys: [], questions: ['E1 asks the connector.'], outside: [] })
      registerTools({ get: () => undefined, on: () => () => {}, effect: () => {}, tools: { register: t => { tools.set(t.name, t); return () => {} } } }, { evaluator, ask })
      const exec = { agent: { id: `plan-${evaluator}` } }
      return args => tools.get('apps_plan').execute(args, exec)
    }
    const app = { name: 'work-week', role: 'app', screen: { controls: [{ label: 'Apply', kind: 'button' }], shows: ['12 events'] } }
    const first = { summary: 'A board.', bundles: [app], examples: [{ input: 'ask the connector for a week', expect: 'its events' }] }
    const plan = await run('apps')
    const held = (await plan(first)).summary
    assert.match(held, /do not show it to the user yet: no example of this plan is seen on the screen of work-week[\s\S]*E1 asks the connector\./)
    assert.ok(!held.includes(FOR_USER_OPEN))
    // The user has had a turn since, so only the missing example stands in the way.
    const { updateRecord } = await import('../lib/runs.js')
    const turn = () => updateRecord('plan-apps', 'apps', r => { (r.turnEnds ??= []).push(new Date(Date.now() + 1000).toISOString()) })
    await turn()
    await assert.rejects(plan({ approved: true }), /agreement is not recorded: no example of this plan is seen on the screen of work-week/)
    const shown = (await plan({ examples: [{ input: 'open Work Week', expect: '"12 events" at the top' }] })).summary
    assert.ok(shown.includes(FOR_USER_OPEN), 'with one example on the screen the plan goes to the user')
    await turn()
    assert.equal((await plan({ approved: true })).plan.approved, true)
    assert.ok((await (await run('off'))(first)).summary.includes(FOR_USER_OPEN), 'with the evaluator off nothing is asked')
  } finally { if (was === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = was; await rm(home, { recursive: true, force: true }) }
})

test('apps_plan sends a plan back once for the values a check needs, and then shows it to the user', async () => {
  const { registerTools } = await import('../lib/tools.js')
  const home = await mkdtemp(join(tmpdir(), 'apps-plan-'))
  const was = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const journey = (example, text) => ({ example, steps: [{ action: 'expect', text }] })
    const ask = async (_system, user) => JSON.stringify({
      journeys: [journey(/- (E\d+): given open/.exec(user)[1], '12 issues')],
      questions: [`${/- (E\d+): given type/.exec(user)[1]} names no status`],
      unclear: [{ example: /- (E\d+): given type/.exec(user)[1], needs: 'the status typed and the count then shown' }],
    })
    const tools = new Map()
    registerTools({ get: () => undefined, on: () => () => {}, effect: () => {}, tools: { register: t => { tools.set(t.name, t); return () => {} } } }, { evaluator: 'apps', ask })
    const run = (id, args) => tools.get('apps_plan').execute(args, { agent: { id } })
    const bundles = [{ name: 'desk', role: 'app', screen: { controls: [{ label: 'Status', kind: 'field' }, { label: 'Apply', kind: 'button' }], shows: ['12 issues'] } }]
    const open = { input: 'open Desk', expect: '"12 issues" above the rows' }
    const first = { summary: 'A desk.', bundles, examples: [open, { input: 'type a status and press Apply', expect: 'the matching rows' }] }
    for (const id of ['reworded', 'as-it-is']) {
      const held = (await run(id, first)).summary
      assert.match(held, /do not show it to the user yet: the evaluator[\s\S]*E2: the status typed and the count then shown/)
      assert.ok(!held.includes(FOR_USER_OPEN))
    }
    const again = (await run('reworded', { ...first, replace: true, examples: [open, { input: 'type In Progress and press Apply', expect: 'the 4 matching rows' }] })).summary
    assert.ok(again.includes(FOR_USER_OPEN), 'still unclear to the evaluator, and not sent back twice')
    assert.doesNotMatch(again, /This plan no longer has/, 'the user never saw the wording that is gone')
    assert.ok((await run('as-it-is', {})).summary.includes(FOR_USER_OPEN))
  } finally { if (was === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = was; await rm(home, { recursive: true, force: true }) }
})

test('an app that calls a service itself is asked for the brief a connector has', () => {
  const app = { name: 'desk', role: 'app', build: true }
  const why = (plan, asked = []) => callsService(plan.bundles[0], plan, asked)
  assert.match(why({ bundles: [app], needs: ['a Stripe secret key, or an API key for a sandbox'] }), /API key/)
  assert.match(why({ bundles: [{ ...app, needs: ['a Google OAuth access token'] }] }), /access token/)
  assert.match(why({ bundles: [app] }, ['Show what https://hn.algolia.com/api lists']), /hn\.algolia\.com/)
  assert.equal(why({ bundles: [app], needs: ['three sample leads'] }), undefined)
  assert.equal(why({ bundles: [app], needs: ['an API key'], summary: 'It calls no outside service.' }), undefined)
  assert.equal(why({ bundles: [{ ...app, brief: BRIEF }], needs: ['an API key'] }), undefined)
  assert.equal(why({ bundles: [app, { name: 'crm', role: 'connector', build: false }], needs: ['an API key'] }), undefined, 'the connector holds what was found out')
})

/** apps_plan with a question service that answers as told, in a dsh home of its own. */
async function asking(fn) {
  const { registerTools } = await import('../lib/tools.js')
  const { readRecord, updateRecord } = await import('../lib/runs.js')
  const home = await mkdtemp(join(tmpdir(), 'apps-agree-'))
  const was = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const tools = new Map(), asked = [], next = []
    const userQuestions = { ask: async request => { asked.push(request); const a = await next.shift(); if (a instanceof Error) throw a; return { answers: [{ id: request.questions[0].id, selected: [], ...a }] } } }
    registerTools({ get: name => (name === 'userQuestions' ? userQuestions : undefined), on: () => () => {}, effect: () => {}, tools: { register: t => { tools.set(t.name, t); return () => {} } } }, { evaluator: 'off' })
    const agent = { id: `agree-${home.slice(-6)}` }
    await fn({ asked, next, plan: args => tools.get('apps_plan').execute(args, { agent }), scaffold: () => tools.get('apps_scaffold').execute({ kind: 'tool', name: 'x', dir: join(home, 'x'), title: 'X', description: 'x' }, { agent }), record: () => readRecord(agent.id), turn: () => updateRecord(agent.id, 'apps', r => { (r.turnEnds ??= []).push(new Date(Date.now() + 5).toISOString()) }) })
  } finally { if (was === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = was; await rm(home, { recursive: true, force: true }) }
}
const COUNTER = { summary: 'Counts words.', bundles: [{ name: 'word-count', role: 'plugin' }], examples: [{ input: 'one two', expect: '2' }] }

test('apps_plan puts the plan to the user itself, and their yes is recorded in the same call', () => asking(async ({ asked, next, plan, record }) => {
  next.push({ selected: ['Agree, go ahead'] })
  const said = await plan(COUNTER)
  assert.equal(asked.length, 1)
  assert.match(asked[0].questions[0].detail, /\*\*Plan:\*\* Counts words\./)
  assert.ok(asked[0].agent, 'the question reaches the session it is asked in')
  assert.match(said.summary, /^The user was shown this plan and agreed to it/)
  assert.ok(!said.summary.includes(FOR_USER_OPEN), 'the agent is not told to show it again')
  assert.equal(said.plan.approved, true)
  const r = await record()
  assert.equal(r.answers.length, 1)
  assert.equal(r.answers[0].agreed, true)
  // agreed is agreed: it is not asked again, and changes only when the user speaks
  await plan({})
  assert.equal(asked.length, 1)
  await assert.rejects(plan({ examples: [{ input: 'a', expect: '1' }] }), /has not spoken since/)
}))

test('an agreement the user has not given is asked for, in place of a refusal', () => asking(async ({ asked, next, plan }) => {
  next.push({ selected: ['Agree, go ahead'] })
  const said = await plan({ ...COUNTER, approved: true })
  assert.equal(asked.length, 1)
  assert.equal(said.plan.approved, true)
}))

test('what the user writes is read before anything is built, and one version of a plan is put to them once in a turn', () => asking(async ({ asked, next, plan, scaffold, turn }) => {
  next.push({ custom: 'Also count the lines' })
  const said = await plan(COUNTER)
  assert.match(said.summary, /^The user has not agreed to this plan\. They were shown it and wrote: "Also count the lines"/)
  assert.notEqual(said.plan.approved, true)
  await assert.rejects(scaffold(), /Not scaffolded: .*Call apps_plan with no arguments/)
  assert.match((await plan({})).summary, /^The user has already answered this version/)
  assert.equal(asked.length, 1)
  // the changed plan is a new question, and words that are a yes are recorded by the agent
  next.push({ custom: 'yes, that is it' })
  await plan({ examples: [{ input: 'a line', expect: '1 line' }] })
  assert.equal(asked.length, 2)
  assert.equal((await plan({ approved: true })).plan.approved, true)
  assert.equal(asked.length, 2)
  await turn()
}))

test('a yes to a version the plan has left behind agrees to nothing', () => asking(async ({ asked, next, plan, record }) => {
  let press
  next.push(new Promise(r => { press = () => r({ selected: ['Agree, go ahead'] }) }), { custom: 'wait' })
  const first = plan(COUNTER)
  while (!asked.length) await new Promise(r => setTimeout(r, 2))
  await new Promise(r => setTimeout(r, 5))
  await plan({ examples: [{ input: 'a line', expect: '1 line' }] })
  press()
  await assert.rejects(first, /changed by another call while the user was reading it/)
  assert.notEqual((await record()).plan.approved, true)
  assert.equal((await record()).answers.filter(a => a.agreed).length, 0)
}))

test('a closed question is no answer: nothing counts as agreed, and the next turn asks again', () => asking(async ({ asked, next, plan, turn }) => {
  next.push(Object.assign(new Error('cancelled'), { code: 'ASK_CANCELLED' }))
  assert.match((await plan(COUNTER)).summary, /closed the question with no answer/)
  await plan({})
  assert.equal(asked.length, 1)
  await turn(); await new Promise(r => setTimeout(r, 10))
  next.push({ selected: ['Change something'] })
  assert.match((await plan({})).summary, /chose "Change something"/)
  assert.equal(asked.length, 2)
}))

test('where nobody can be asked, the agent shows the plan and asks as before', () => asking(async ({ next, plan }) => {
  next.push(Object.assign(new Error('no user-questions answerer accepted the request'), { code: 'NO_PROVIDER' }))
  const said = await plan(COUNTER)
  assert.ok(said.summary.includes(FOR_USER_OPEN))
  assert.match(said.summary, /Then ask with `ask_user_question`/)
}))
