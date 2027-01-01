import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { refundHost } from '../lib/approval.js'
import { start } from '../bench/stand-ins/stripe.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { refundChecks, proveApproval, hasApproval } from '../lib/approval-check.js'
import { scaffold } from '../lib/scaffold.js'
import { installGate } from '../lib/gate.js'
import { bundleFingerprint } from '../lib/fingerprint.js'
import { emptyRecord, readRecord, updateRecord } from '../lib/runs.js'
import { registerTools } from '../lib/tools.js'
import { completedBuild, handover, proofOf, writeEntry } from '../lib/handover.js'

const bundle = {
  name: 'refund-desk', role: 'app', build: true, screen: {
    controls: ['Refund', 'Cancel', 'Confirm refund'].map(label => ({ kind: 'button', label })), shows: ['Refunded'],
  },
  protectedWrites: [{ operation: 'stripe.refund', resource: 'charge', preview: ['charge', 'amount', 'currency'], approval: 'host' }],
}

test('the protected tool and route enforce approval in an isolated account', refundChecks)

test('a rate-limited read and a lost reply reconcile on restart without a second write', async t => {
  const stripe = await start({ dropReply: true, rateLimit: true })
  t.after(() => stripe.close())
  const journal = new Map()
  const deps = { now: Date.now, randomUUID, createHash, fetch, journal: async () => ({
    get: id => journal.get(id), put: async (id, entry) => journal.set(id, entry),
  }) }
  const service = () => ({ ask: async ({ questions: [q] }) => ({ answers: [{ id: q.id, selected: ['Confirm refund'] }] }) })
  const session = { agent: {} }
  const host = () => refundHost(stripe.settings, service, deps)
  const run = host().execute
  const charge = 'ch_139'
  const preview = await run({ action: 'preview', charge }, session)
  assert.equal(preview.target.amount, 4475)
  assert.equal((await run({ action: 'refund', charge, confirmation: preview.confirmation }, session)).outcome, 'unknown')
  assert.equal(stripe.made.length, 1)
  const reopened = host().execute
  const row = (await reopened({ action: 'list' }, session)).rows.find(c => c.charge === charge)
  assert.equal(row.refunded, true)
  assert.equal((await reopened({ action: 'preview', charge }, session)).outcome, 'refused')
  assert.equal(stripe.received.filter(r => r.method === 'POST').length, 1)
  assert.equal(JSON.stringify([...journal]).includes(stripe.settings.apiKey), false)
})

test('a lost request requires a fresh decision and reuses the same key and parameters', async t => {
  const stripe = await start()
  t.after(() => stripe.close())
  const saved = new Map()
  const writes = []
  let now = 0
  let approvals = 0
  const deps = { now: () => now, randomUUID, createHash, journal: async () => ({
    get: id => saved.get(id), put: async (id, record) => saved.set(id, record),
  }), fetch: async (url, options) => {
    if (options.method === 'POST') {
      writes.push([options.headers['Idempotency-Key'], options.body.toString()])
      if (writes.length === 1) throw new Error('Disconnected')
    }
    return fetch(url, options)
  } }
  const host = () => refundHost(stripe.settings, () => ({ ask: async ({ questions: [q] }) => {
    approvals++
    return { answers: [{ id: q.id, selected: ['Confirm refund'] }] }
  } }), deps)
  const charge = 'ch_139'
  const agent = {}
  const invoke = (run, action, confirmation) => run({ action, charge, confirmation }, { agent })
  const run = host().execute
  const first = await invoke(run, 'preview')
  assert.equal((await invoke(run, 'refund', first.confirmation)).outcome, 'unknown')
  const reopened = host().execute
  assert.equal((await invoke(reopened, 'refund', first.confirmation)).outcome, 'refused')
  assert.equal((await host().execute({ action: 'list' }, { agent })).rows.find(c => c.charge === charge).unknown, true)
  now = 1
  const retry = await invoke(reopened, 'preview')
  assert.match(retry.summary, /Retry original/)
  assert.equal((await invoke(reopened, 'refund', retry.confirmation)).outcome, 'succeeded')
  assert.equal(approvals, 2)
  assert.deepEqual(writes[0], writes[1])
  assert.equal(stripe.made.length, 1)
  const record = [...saved.values()][0]
  saved.set([...saved.keys()][0], { ...record, status: 'unknown', key: 'older-operation' })
  now = 24 * 60 * 60 * 1000
  assert.equal((await invoke(reopened, 'preview')).outcome, 'refused')
  assert.equal(writes.length, 2)
})

test('missing storage, pending status and failed balance checks cannot issue another refund', async t => {
  const stripe = await start({ pending: true })
  t.after(() => stripe.close())
  const records = new Map()
  let failRead = false
  const deps = { now: Date.now, randomUUID, createHash,
    journal: async () => ({ get: id => records.get(id), put: async (id, value) => records.set(id, value) }),
    fetch: async (url, options) => failRead && url.includes('/charges?') ? new Response('', { status: 429, headers: { 'Retry-After': '60' } }) : fetch(url, options),
  }
  const questions = () => ({ ask: async ({ questions: [q] }) => ({ answers: [{ id: q.id, selected: ['Confirm refund'] }] }) })
  const session = { agent: {} }
  const charge = 'ch_139'
  const noStorage = refundHost(stripe.settings, questions, { ...deps, journal: undefined })
  assert.equal((await noStorage.execute({ action: 'preview', charge }, session)).outcome, 'refused')
  const run = refundHost(stripe.settings, questions, deps).execute
  const preview = () => run({ action: 'preview', charge }, session)
  const confirm = confirmation => run({ action: 'refund', charge, confirmation }, session)
  const first = await preview()
  failRead = true
  assert.equal((await confirm(first.confirmation)).outcome, 'refused')
  assert.equal(stripe.made.length, 0)
  failRead = false
  assert.equal((await confirm((await preview()).confirmation)).outcome, 'pending')
  const row = (await run({ action: 'list' }, session)).rows.find(r => r.charge === charge)
  assert.equal(row.pending, true)
  assert.equal(row.refunded, false)
  assert.equal((await preview()).outcome, 'refused')
  assert.equal(stripe.made.length, 1)
})

test('protected installations require proof of this operation, revision, inputs and dependencies', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'approval-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const dir = join(cwd, bundle.name)
  await scaffold({ ...bundle, kind: 'app', dir, title: 'Refund Desk', description: 'Refund charges', dshVersion: '0.2.2-rc.3' })
  const record = emptyRecord('session-test', 'apps')
  record.plan = { at: '1', approved: true, bundles: [bundle], examples: [], next: 1 }
  const trial = { dir, ok: true, kind: 'app', at: '2', folder: '', fingerprint: await bundleFingerprint(dir), trialKey: 'input', controls: bundle.screen.controls.map(c => c.label) }
  record.trials.push(trial)
  const gate = () => installGate({ tool: 'plugin_manager', args: { action: 'install_bundle', target: dir }, cwd, record, fingerprint: bundleFingerprint, declaredTools: async () => [], usesModel: async () => false })
  assert.match((await gate()).reason, /authorization checks/)
  trial.approvalProof = await proveApproval(dir, bundle, trial)
  assert.equal((await gate()).kind, 'allow')
  for (const change of [{ fingerprint: 'other' }, { trialKey: 'different' }, { with: [{ dir: 'connector', fingerprint: 'revision' }] }]) {
    assert.equal(hasApproval(bundle, { ...trial, ...change }), false)
  }
  assert.equal(hasApproval({ ...bundle, protectedWrites: [] }, trial), false)
  const path = join(dir, 'index.js')
  const source = await readFile(path, 'utf8')
  await writeFile(path, source.replace('if (!service?.ask)', 'if (false)'))
  await assert.rejects(proveApproval(dir, bundle, trial), /host changed/)
  assert.equal((await gate()).kind, 'deny')
})

test('handover can use an earlier proof only for the same bundle and dependencies', () => {
  const record = emptyRecord('session-test', 'apps')
  const pass = { at: '1', dir: '/w/panel', kind: 'app', ok: true, fingerprint: 'v1', folder: '/w/trials/1', with: [{ dir: '/w/reader', fingerprint: 'c1' }] }
  const later = { ...pass, at: '2', folder: '/w/trials/2' }
  record.trials.push({ ...pass, copies: { tried: 1, caught: 'stale view' } }, later)
  assert.deepEqual(proofOf(record, later), { session: 'session-test', trial: 1, fingerprint: 'v1', hostCopy: true })
  assert.equal(proofOf(record, { ...later, fingerprint: 'v2' }), undefined)
  assert.equal(proofOf(record, { ...later, with: [{ dir: '/w/reader', fingerprint: 'c2' }] }), undefined)
  assert.equal(proofOf(record, { ...later, dir: '/w/another' }), undefined)
  assert.equal(proofOf(record, { ...later, at: '0' }), undefined)
})

test('handover waits for every install, checks current versions and preserves an existing entry', async t => {
  const root = await mkdtemp(join(tmpdir(), 'handover-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const names = ['reader', 'panel']
  const record = emptyRecord('session-test', 'apps')
  record.plan = { at: '1', approved: true, bundles: names.map(name => ({ name, role: 'app', build: true })), examples: [], next: 1 }
  for (const name of names) {
    const dir = join(root, 'apps', name)
    await scaffold({ kind: 'app', name, dir, title: name, description: name, dshVersion: '0.2.2-rc.3' })
    record.trials.push({ at: '2', dir, ok: true, kind: 'app', folder: '', fingerprint: await bundleFingerprint(dir) })
  }
  const install = i => ({ at: '3', target: record.trials[i].dir, action: 'install_bundle' })
  record.installs.push(install(0), { ...install(1), isError: true })
  assert.equal(await completedBuild(record), undefined)
  record.installs.push(install(1))
  assert.equal((await completedBuild(record)).length, 2)
  record.plan.summary = 'Count words in both panels'
  const status = await handover(record, [])
  assert.match(status, /Count words in both panels/)
  assert.match(status, /reader .*proof missing/)
  assert.match(status, /Verdict: pending/)
  record.installs.push({ ...install(1), action: 'remove_bundle' })
  assert.equal(await handover(record, []), undefined)
  record.installs.pop()
  const simple = { ...record, plan: { ...record.plan, approved: undefined, bundles: [{ name: 'reader', role: 'plugin', build: true }] } }
  assert.equal((await completedBuild(simple)).length, 1)
  assert.equal(await completedBuild({ ...simple, plan: { ...simple.plan, bundles: [{ name: 'reader', role: 'app', build: true }] } }), undefined)
  const entry = { name: 'panel', use_when: 'Count words', explanation: '## Plan\nCount words' }
  await assert.rejects(writeEntry(record, root, entry), /verdict/)
  record.verdict = { at: '4', outcome: 'changed' }
  const saved = await writeEntry(record, root, entry)
  assert.equal(saved.status, 'proposed')
  const body = await readFile(saved.path, 'utf8')
  await assert.rejects(writeEntry(record, root, entry), /already has its own text/)
  assert.equal(await readFile(saved.path, 'utf8'), body)
  await writeFile(join(record.trials[0].dir, 'index.js'), 'export const changed = true')
  assert.equal(await completedBuild(record), undefined)
})

test('a verdict shows compact handover and a partial entry batch can be retried safely', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'handover-batch-')))
  const home = process.env.DSH_HOME
  process.env.DSH_HOME = root
  t.after(async () => {
    if (home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = home
    await rm(root, { recursive: true, force: true })
  })
  const id = 'handover-batch'
  const bundles = ['reader', 'panel'].map(name => ({ name, role: 'app', build: true }))
  const trials = []
  for (const [i, b] of bundles.entries()) {
    const dir = join(root, 'apps', b.name)
    await scaffold({ kind: 'app', name: b.name, dir, title: b.name, description: b.name, dshVersion: '0.2.2-rc.3' })
    trials.push({ at: '2', dir, ok: true, kind: 'app', folder: join(root, 'trials', String(i + 1)), fingerprint: await bundleFingerprint(dir) })
  }
  trials[0].copies = { tried: 1, caught: 'wrong count' }
  trials[1].examples = ['E1']
  trials[1].with = [{ dir: trials[0].dir, fingerprint: trials[0].fingerprint }]
  await updateRecord(id, 'apps', r => {
    r.plan = { at: '1', approved: true, bundles, examples: [{ id: 'E1', owner: 'panel', input: 'a long example', expect: 'a count' }], next: 2 }
    r.trials = trials
    r.installs = trials.map(trial => ({ at: '3', target: trial.dir, action: 'install_bundle' }))
  })
  const tools = new Map()
  registerTools({ get: () => undefined, on: () => () => {}, effect: () => {}, tools: { register: tool => tools.set(tool.name, tool) } }, { library: root })
  const call = (name, args) => tools.get(name).execute(args, { agent: { id } })
  const entries = bundles.map(b => ({ name: b.name, use_when: 'Count words', explanation: '## Plan\nCount words' }))
  const save = () => call('apps_plan', { entries })
  await assert.rejects(save(), /verdict/)
  const { summary } = await call('apps_verdict', { outcome: 'kept' })
  assert.match(summary, /proof verified on trial 1/)
  assert.match(summary, /Examples demonstrated: E1\n/)
  assert.doesNotMatch(summary, /a long example/)
  assert.match(summary, /entries for reader, panel/)
  await assert.rejects(call('apps_plan', { entries: [entries[0], entries[0]] }), /once/)
  assert.match((await call('apps_plan', { full: true })).summary, /a long example/)
  const path = join(root, 'apps', 'panel.md')
  await writeFile(path, 'My own notes')
  const first = await save()
  assert.match(first.summary, /Wrote .*reader.md \(proven\)/)
  assert.match(first.summary, /panel pending: .*own text/)
  assert.equal(await readFile(path, 'utf8'), 'My own notes')
  await rm(path)
  const next = await save()
  assert.match(next.summary, /Already saved .*reader.md/)
  assert.match(next.summary, /Wrote .*panel.md \(proposed\)/)
  assert.deepEqual((await readRecord(id)).entries.map(e => e.name), ['reader', 'panel'])
  await writeFile(path, 'My new notes')
  assert.match((await save()).summary, /panel pending: .*own text/)
  assert.equal(await readFile(path, 'utf8'), 'My new notes')
  await writeFile(join(trials[0].dir, 'index.js'), 'export const changed = true')
  assert.match((await save()).summary, /panel pending: A current passing install/)
})
