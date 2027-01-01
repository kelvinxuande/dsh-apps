import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AFTER_AGREEMENT, apply, due, inject, LIMIT } from '../lib/compact.js'
import { readRecord, updateRecord } from '../lib/runs.js'

/** The install rule is off unless a size is set for it. */
const AFTER_INSTALL = 40_000

/** A fake of what the row is given inside Creator's compaction group. */
function fake(tokens, { fails = false } = {}) {
  const listeners = {}
  const condensed = []
  const warned = []
  const ctx = {
    on(event, listener) { listeners[event] = listener; return () => {} },
    tokenMeter: { measure: () => ({ totalTokens: tokens.value }) },
    compaction: { compactIfNeeded: async (agent, trigger) => { if (fails) throw new Error('busy'); condensed.push([agent.id, trigger]); return { shadowedSeqs: [1] } } },
    logger: { info() {}, warn: m => warned.push(m) },
  }
  const agent = { id: 's1', session: { requestHeader: () => ({}) } }
  const step = () => listeners['agent/pre-step']({ agent, signal: new AbortController().signal }, () => 'next')
  const result = (name, args, isError = false, text) => listeners['tools/result']({ name, arguments: args, agent }, { isError, ...(text ? { content: [{ type: 'text', text }] } : {}) })
  return { ctx, agent, step, result, condensed, warned }
}

test('the row needs the services Creator keeps to its compaction group', () => {
  assert.deepEqual(inject, ['compaction', 'tokenMeter'])
})

test('a chat is condensed past the limit, or after an install once it is worth it; 0 turns a rule off', () => {
  assert.equal(due(LIMIT, undefined), 'limit')
  assert.equal(due(LIMIT - 1, undefined), undefined)
  assert.equal(due(AFTER_INSTALL, 'installed'), undefined, 'the install rule is off by default')
  assert.equal(due(AFTER_INSTALL, 'installed', { afterInstall: AFTER_INSTALL }), 'install')
  assert.equal(due(AFTER_INSTALL - 1, 'installed', { afterInstall: AFTER_INSTALL }), undefined)
  assert.equal(due(AFTER_INSTALL, undefined, { afterInstall: AFTER_INSTALL }), undefined)
  assert.equal(due(500_000, 'installed', { limit: 0, afterInstall: 0 }), undefined)
  assert.equal(due(10_000, 'installed', { afterInstall: 5_000 }), 'install')
  // The agreement rule is on by default: research is on record once the plan is agreed.
  assert.equal(due(AFTER_AGREEMENT, 'agreed'), 'agreed')
  assert.equal(due(AFTER_AGREEMENT - 1, 'agreed'), undefined)
  assert.equal(due(AFTER_AGREEMENT, 'agreed', { afterAgreement: 0 }), undefined)
  assert.equal(due(AFTER_AGREEMENT, 'installed'), undefined)
})

test('the first step after an install that went through condenses the chat, once; a refused install and other calls do not', async () => {
  const tokens = { value: AFTER_INSTALL + 1 }
  const f = fake(tokens)
  apply(f.ctx, { afterInstall: AFTER_INSTALL })
  assert.equal(await f.step(), 'next')
  await f.result('plugin_manager', { action: 'list_bundles' })
  await f.result('plugin_manager', { action: 'install_bundle', target: './x' }, true)
  await f.result('bash', { command: 'npm test' })
  await f.step()
  assert.deepEqual(f.condensed, [])
  await f.result('plugin_manager', { action: 'install_bundle', target: './x' })
  assert.equal(await f.step(), 'next')
  assert.deepEqual(f.condensed, [['s1', 'context-overflow']])
  await f.step()
  assert.equal(f.condensed.length, 1, 'once for an install')
  // an install while the chat is short is not owed a summary later, when the chat has grown for another reason
  tokens.value = 1_000
  await f.result('plugin_manager', { action: 'install_bundle', target: './y' })
  await f.step()
  tokens.value = AFTER_INSTALL + 1
  await f.step()
  assert.equal(f.condensed.length, 1)
  tokens.value = LIMIT
  await f.step()
  assert.equal(f.condensed.length, 2, 'past the limit, with no install')
})

test('a summary that fails, and a session with no request yet, leave the step to go on', async () => {
  const f = fake({ value: LIMIT }, { fails: true })
  apply(f.ctx)
  assert.equal(await f.step(), 'next')
  assert.match(f.warned[0], /not condensed: busy/)
  const g = fake({ value: LIMIT })
  g.agent.session.requestHeader = () => undefined
  apply(g.ctx)
  assert.equal(await g.step(), 'next')
  assert.deepEqual(g.condensed, [])
})

test('the first step after the user\'s agreement is recorded condenses the chat; a refused agreement and other plan calls do not', async () => {
  const tokens = { value: AFTER_AGREEMENT + 1 }
  const f = fake(tokens)
  apply(f.ctx)
  await f.result('apps_plan', { summary: 'x', bundles: [] })
  await f.result('apps_plan', { approved: true }, true)
  await f.step()
  assert.deepEqual(f.condensed, [])
  await f.result('apps_plan', { approved: true })
  await f.step()
  assert.deepEqual(f.condensed, [['s1', 'context-overflow']])
  await f.step()
  assert.equal(f.condensed.length, 1, 'once for an agreement')
})

test('an agreement apps_plan asked for itself condenses as one given to it does, and a no does not', async () => {
  const { AGREED_NOW, NOT_AGREED } = await import('../lib/agree.js')
  const f = fake({ value: AFTER_AGREEMENT })
  apply(f.ctx, {})
  await f.result('apps_plan', { approved: true }, false, `${NOT_AGREED} They wrote: "no"`)
  await f.step()
  assert.equal(f.condensed.length, 0)
  await f.result('apps_plan', { summary: 'x' }, false, `${AGREED_NOW}\n\nPlan`)
  await f.step()
  assert.equal(f.condensed.length, 1)
})

test('the rules a session was given are owed again once its chat is condensed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'apps-compact-'))
  const was = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const g = fake({ value: LIMIT })
    apply(g.ctx)
    await g.step()
    assert.equal(await readRecord('s1'), undefined, 'a session with nothing given is owed nothing')
    await updateRecord('s1', 'apps', r => { r.told = ['build'] })
    await g.step()
    assert.deepEqual((await readRecord('s1')).again, ['build'])
    assert.equal((await readRecord('s1')).compactions[0].outcome, 'condensed')
    const finish = fake({ value: 90000 })
    apply(finish.ctx, { afterInstall: 0 })
    finish.result('plugin_manager', { action: 'install_bundle' })
    await finish.step()
    const decision = (await readRecord('s1')).compactions.at(-1)
    assert.equal(decision.outcome, 'disabled')
    assert.equal(decision.tokens, 90000)
    assert.equal(decision.threshold, 0)
  } finally {
    if (was === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = was
    await rm(home, { recursive: true, force: true })
  }
})
