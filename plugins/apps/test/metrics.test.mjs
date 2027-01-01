import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appEvidence, costs, metrics } from '../bench/metrics.mjs'
import { conditionFacts, retryFacts } from '../bench/run-rules.mjs'
import { guideSection } from '../lib/playbook.js'
import { researchNote } from '../lib/steps.js'

test('benchmark evidence follows current dependencies, independent results and the recorded verdict', async () => {
  const dir = '/build/panel'
  const record = {
    sessionId: 'test', cwd: '/build', verdict: { outcome: 'kept' },
    plan: { approved: true, bundles: [{ name: 'panel', build: true, role: 'app' }],
      examples: [{ id: 'E1', owner: 'panel', input: 'open', expect: 'rows' }] },
    installs: [{ action: 'install_bundle', target: dir, at: '2' }],
    trials: [{ dir, ok: true, at: '1', folder: '/run/trials/1', fingerprint: 'app', examples: ['E1'],
      with: [{ dir: '/build/source', fingerprint: 'old' }], copies: { caught: 'missing rows' } }],
  }
  const current = async d => d === dir ? 'app' : 'old'
  assert.equal((await appEvidence(record, { pass: true }, current)).reusable, true)
  assert.equal((await appEvidence(record, { pass: false }, current)).reusable, false)
  const stale = await appEvidence(record, { pass: true }, async d => d === dir ? 'app' : 'new')
  assert.deepEqual(stale.owed, ['E1'])
  assert.equal(stale.reusable, false)
  assert.ok(stale.blockers.includes('incomplete proof'))
  assert.deepEqual(stale.bundles[0].missing, ['no current passing install'])
  record.verdict.outcome = 'changed'
  assert.equal((await appEvidence(record, { pass: true }, current)).reusable, false)
})

test('separate summaries, deduplicate results and keep unknown usage out of totals', () => {
  const usage = { inputTokens: 10, outputTokens: 3, totalTokens: 123, cacheReadTokens: 110 }
  const call = { type: 'tool/call', time: 1, data: { name: 'apps_trial', callId: 'a' } }
  const result = { type: 'tool/result', time: 11, data: { message: { toolCallId: 'a', isError: true } } }
  const events = [call, result, { ...result, time: 12 }, { type: 'assistant/message', data: { usage } },
    { type: 'compaction/summary', data: { usage } }]
  const m = metrics(events)
  assert.equal(m.errors, 1)
  assert.equal(m.measurement.elapsed.apps_trial, 10)
  assert.equal(m.tokens.total, 13)
  assert.equal(m.measurement.summaries.total, 13)
  assert.equal(m.tokens.cacheRead, 110)
  assert.equal(metrics([...events, { type: 'assistant/message' }]).tokens.total, undefined)
  const all = costs([{ ...m, totalMinutes: 3, firstAttempt: { ...m, totalMinutes: 2 } }], 0, 100)
  assert.equal(all.attempts, 2)
  assert.equal(all.caseMinutes, 5)
  assert.equal(all.reported, 26)
  assert.equal(all.nested, undefined)
})

test('handover separates first reply, later summaries, trials and proof reuse', () => {
  const usage = { inputTokens: 50, outputTokens: 4, cacheReadTokens: 20 }
  const record = {
    installs: [{ action: 'install_bundle', at: new Date(10).toISOString() }],
    entries: [{ reusedProof: true }], compactions: [{ outcome: 'disabled' }],
    trials: [{ attempts: [{ phase: 'primary', durationMs: 7, timing: { screenMs: 3 }, missingUsage: 'browser only' }] }],
  }
  const events = [
    { type: 'assistant/message', time: 8, data: { usage } },
    { type: 'assistant/message', time: 11, data: { usage } },
    { type: 'tool/call', time: 12, data: { name: 'apps_trial' } },
    { type: 'compaction/summary', time: 13, data: { usage } },
    { type: 'assistant/message', time: 14, data: { usage } },
    { type: 'turn/end', time: 17 },
  ]
  const { handover, trials, compactions } = metrics(events, record).measurement
  assert.equal(handover.firstReply.input, 50)
  assert.equal(handover.later.input, 100)
  assert.equal(handover.cacheRead, 60)
  assert.equal(handover.trials, 1)
  assert.equal(handover.reusedProof, 1)
  assert.equal(handover.durationMs, 7)
  assert.deepEqual(trials.primary.missing, { 'browser only': 1 })
  assert.equal(trials.primary.screenMs, 3)
  assert.deepEqual(compactions, record.compactions)
})

test('changed trial inputs, dependencies and plan conditions do not count as identical retries', () => {
  const t = { dir: 'a', fingerprint: 'one', kind: 'app', trialKey: 'x', ok: false }
  const compare = change => retryFacts([t, { ...t, ...change, ok: true }])
  assert.equal(compare({}).identical, 1)
  assert.equal(compare({ trialKey: undefined }).indeterminate, 1)
  assert.equal(compare({ trialKey: 'y' }).changedCheck, 1)
  assert.equal(compare({ evaluator: { plan: 'new' } }).changedCheck, 1)
  assert.equal(compare({ with: [{ fingerprint: 'two' }] }).changedCheck, 1)
  assert.equal(compare({ fingerprint: 'two' }).changedBundle, 1)
})

test('copy costs preserve the difference between benchmark time and child trial usage', () => {
  const copy = { phase: 'broken-copy', durationMs: 80, copy: { operator: 'first-page', outcome: 'caught' }, usage: { total: 27 } }
  const run = attempt => metrics([], { trials: [{ evaluator: { timing: { copiesMs: 300 } } }, { attempts: [attempt] }] })
  const result = run(copy)
  const c = costs([result, { ...result, firstAttempt: result }], 0, 100)
  assert.equal(c.evaluatorCopiesMs, 900)
  assert.equal(c.connectorCopiesMs, 240)
  assert.equal(c.connectorCopyTokens, 81)
  assert.deepEqual(result.measurement.trials['broken-copy'].operators['first-page'], { durationMs: 80, caught: 1, passed: 0, inconclusive: 0 })
  assert.equal(costs([result, run({ ...copy, usage: undefined })], 0, 100).connectorCopyTokens, undefined)
  assert.equal(costs([result, {}], 0, 100).evaluatorCopiesMs, undefined)
})

test('a matching check without fixture identity has indeterminate conditions', () => {
  const trial = { dir: 'a', kind: 'task', fingerprint: 'one', trialKey: 'x', ok: false }
  const conditions = { model: 'm', fixture: 'f', initial: 'state', replay: 'primary' }
  assert.equal(conditionFacts([trial, { ...trial, ok: true }]).indeterminate, 1)
  const first = { ...trial, conditions }
  assert.equal(conditionFacts([first, { ...first, ok: true }]).identical, 1)
  assert.equal(conditionFacts([first, { ...first, ok: true, conditions: { ...conditions, initial: 'changed' } }]).changed, 1)
})

test('guide sections point to their source and short pages explain the measured gap', async () => {
  for (const section of ['research', 'design', 'screen', 'layout', 'review', 'recipes']) {
    const text = await guideSection(section)
    assert.match(text, /Full guide: .*\.md/)
    assert.ok(text.length < 12000)
  }
  const note = researchNote({ name: 'web_fetch', arguments: { url: 'https://example.com' } }, { tools: [] }, 'one two three four five six seven eight')
  assert.match(note, /8 body words of the 120 required/)
  assert.match(note, /apps_page/)
})
