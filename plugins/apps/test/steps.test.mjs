// The rules of a step, given with the result that begins it (src/steps.ts), and what the mode row adds to a result.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { researchNote, stepsDue } from '../lib/steps.js'
import { RESEARCH_LIMIT } from '../lib/plan.js'
import { stages } from '../lib/stages.js'

const due = (name, args = {}, value = {}, told = []) => stepsDue({ name, arguments: args }, value, told)

test('a step\'s rules come once, with the result that begins it, and again with the whole plan', () => {
  assert.deepEqual(due('apps_plan'), [])
  assert.deepEqual(due('apps_scaffold'), ['build'])
  assert.deepEqual(due('apps_scaffold', {}, {}, ['build']), [])
  assert.deepEqual(due('apps_check'), ['build'], 'a copy is checked and never scaffolded')
  assert.deepEqual(due('apps_trial', { dir: '/w/a' }, { ok: false }, ['build']), [])
  assert.deepEqual(due('apps_trial', { dir: '/w/a' }, { ok: true }, ['build']), ['handover'])
  assert.deepEqual(due('apps_trial', { dir: '/w/a-twin' }, { ok: true }, ['build']), [], 'a broken copy\'s pass begins nothing')
  assert.deepEqual(due('apps_plan', { full: true }, {}, ['build']), ['build'], 'a summary took the chat\'s place')
  assert.deepEqual(due('bash'), [])
})

test('rules a summary took are given again with the next call of an Apps Agent tool, and once', () => {
  const again = (name, value, args = {}) => stepsDue({ name, arguments: args }, value, ['build'], ['build'])
  assert.deepEqual(again('apps_library', {}), ['build'])
  assert.deepEqual(again('apps_trial', { ok: true }, { dir: '/w/a' }), ['build', 'handover'])
  assert.deepEqual(again('bash', {}), [])
})

test('the end of the reading is said before it is met', () => {
  const read = n => ({ tools: Array.from({ length: n }, (_, i) => ({ at: '2', tool: 'web_fetch', args: { url: `https://docs.example.com/${i}` } })), turnEnds: ['1'] })
  const last = { name: 'web_fetch', arguments: { url: 'https://docs.example.com/last#part' } }
  assert.equal(researchNote(last, read(2)), undefined)
  assert.match(researchNote(last, read(RESEARCH_LIMIT - 2)), /^\[Apps Agent\] 1 more page can be read/)
  assert.match(researchNote(last, read(RESEARCH_LIMIT - 1)), /last page this turn can read/)
  assert.equal(researchNote(last, { ...read(RESEARCH_LIMIT), plan: { bundles: [{}] } }), undefined, 'with a plan there is no limit')
  assert.equal(researchNote({ name: 'bash', arguments: {} }, read(RESEARCH_LIMIT)), undefined)
})

test('the mode row adds the rules to the result, once in a session', async () => {
  const { apply } = await import('../lib/mode.js')
  const { loadPrompts } = await import('../lib/prompts.js')
  const { updateRecord } = await import('../lib/runs.js')
  const home = await mkdtemp(join(tmpdir(), 'apps-steps-'))
  const was = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const listeners = {}, disposers = []
  try {
    apply({ get: () => undefined, on: (e, l) => { listeners[e] = l; return () => {} }, effect: f => { disposers.push(f()) }, tools: { register: () => () => {}, restrict: () => () => {} }, systemPrompt: { section: () => () => {} } }, { checkLibrary: false })
    await updateRecord('steps', 'apps', () => {})
    const scaffolded = () => listeners['tools/post-execute']({ name: 'apps_scaffold', arguments: {}, agent: { id: 'steps' } }, { isError: false, value: {}, content: [{ type: 'text', text: 'Created.' }] }, async () => 'as it was')
    const first = await scaffolded()
    assert.equal(first.kind, 'accept')
    assert.equal(first.content[0].text, `Created.\n\n${loadPrompts().steps.build}`)
    assert.equal(await scaffolded(), 'as it was')
    await updateRecord('steps', 'apps', r => { r.again = [...r.told] })
    assert.match((await scaffolded()).content[0].text, /# Writing and trialling a bundle/)
    assert.equal(await scaffolded(), 'as it was', 'given again once for each summary')
  } finally {
    for (const d of disposers) if (typeof d === 'function') d()
    if (was === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = was
    await rm(home, { recursive: true, force: true })
  }
})

test('an agreement apps_plan asked for ends the plan stage when the user answered, in the call that asked', () => {
  const at = s => `2026-01-01T00:00:${String(s).padStart(2, '0')}.000Z`
  const [, plan, build] = stages({ startedAt: at(0), updatedAt: at(50), turnEnds: [], trials: [], installs: [], checks: [], files: [], turns: 0,
    tools: [{ at: at(5), tool: 'apps_plan', args: { bundles: [{ name: 'crm', role: 'connector' }], examples: [{ input: 'a', expect: 'b' }] } }, { at: at(30), tool: 'apps_scaffold', args: {} }],
    answers: [{ at: at(20), agreed: true }] })
  assert.equal(plan.done, true)
  assert.equal(plan.seconds, 15)
  assert.equal(plan.facts.userCouldAnswer, true)
  assert.equal(plan.facts.agreedInFirstCall, false)
  assert.equal(build.facts.scaffolds, 1)
})
