// The stages of a build as read from a run record (src/stages.ts), and their checks (bench/stages.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stages } from '../lib/stages.js'
import { applyEvent } from '../lib/recorder.js'
import { emptyRecord } from '../lib/runs.js'
import { scoreDiscover, scorePlan, planLines, shownAsReturned, planShown } from '../bench/stages.mjs'

const T = n => new Date(Date.UTC(2026, 11, 3, 6, 0, n)).toISOString()
const call = (n, tool, args, isError) => ({ at: T(n), tool, ...(args ? { args } : {}), ...(isError ? { isError: true } : {}) })
const BRIEF = { service: 'Create a contact', auth: 'Bearer token in setting `token`', spec: 'None found: looked in the docs, their llms.txt and GitHub', limits: '100 per 10 s', sources: [{ at: 'https://docs.example.com/contacts', covers: ['service', 'limits'] }, { at: 'https://docs.example.com/auth', covers: ['auth'] }] }
const BUNDLES = [{ name: 'crm', role: 'connector', brief: BRIEF }, { name: 'leads', role: 'app', screen: { controls: [{ label: 'Company', kind: 'field' }, { label: 'Add lead', kind: 'button' }], shows: ['1 lead'] } }]
const EXAMPLES = [1, 2, 3].map(n => ({ input: `in ${n}`, expect: `out ${n}` }))
const record = (tools, more = {}) => ({ ...emptyRecord('s1', 'apps', T(0)), updatedAt: T(90), tools, ...more })

const FULL = [
  call(1, 'skill', { name: 'apps-playbook' }), call(2, 'apps_library', {}),
  call(3, 'read', { file_path: '/x/playbook/apps-playbook/guides/research.md' }),
  call(4, 'web_fetch', { url: 'https://docs.example.com/contacts' }), call(5, 'web_fetch', { url: 'https://docs.example.com/auth/' }),
  call(10, 'apps_plan', { summary: 's', bundles: BUNDLES, examples: EXAMPLES }),
  call(20, 'apps_plan', { approved: true }),
  call(30, 'apps_scaffold', { kind: 'tool', dir: 'crm' }), call(40, 'apps_trial', { dir: 'crm' }),
]

test('a session is cut into discover, plan and build at the first accepted plan and the recorded agreement', () => {
  const [d, p, b] = stages(record(FULL, { turnEnds: [T(11), T(60)], usage: [{ at: T(9), input: 100, output: 10 }, { at: T(19), input: 50, output: 5 }, { at: T(35), input: 7, output: 1, cacheRead: 3 }] }))
  assert.deepEqual([d.name, p.name, b.name], ['discover', 'plan', 'build'])
  assert.deepEqual([d.startedAt, d.endedAt, p.startedAt, p.endedAt, b.startedAt, b.endedAt], [T(0), T(10), T(10), T(20), T(20), undefined])
  // each call belongs to one stage; the call that ends a stage is its last
  assert.deepEqual([d.toolCalls, p.toolCalls, b.toolCalls], [6, 1, 2])
  assert.deepEqual(d.tools, { skill: 1, apps_library: 1, read: 1, web_fetch: 2, apps_plan: 1 })
  assert.deepEqual([d.seconds, p.seconds, b.seconds], [10, 10, 70])
  // replies and turn ends are placed by time
  assert.deepEqual([d.tokens, p.tokens, b.tokens], [{ input: 100, output: 10, cacheRead: 0 }, { input: 50, output: 5, cacheRead: 0 }, { input: 7, output: 1, cacheRead: 3 }])
  assert.deepEqual([d.turns, p.turns, b.turns], [0, 1, 1])
  assert.deepEqual([d.done, p.done, b.done], [true, true, false])
})

test('discover says what stands behind each brief when the plan was first accepted', () => {
  const [d] = stages(record(FULL))
  assert.equal(d.facts.library, true)
  assert.equal(d.facts.playbook, true)
  assert.equal(d.facts.researchGuide, true)
  assert.equal(d.facts.fetches, 2)
  assert.deepEqual(d.facts.briefs, [{ name: 'crm', read: ['service', 'auth', 'limits'], named: [], none: [], gaps: [], sources: 2, sourcesRead: 2 }])
  assert.equal(d.facts.researched, true)
  assert.equal(scoreDiscover(d).checks.filter(c => c.ok === false).length, 0)
  // a page fetched only after the plan does not back the brief of the discover stage, but does the plan stage's
  const late = [...FULL.slice(0, 4), FULL[5], call(12, 'web_fetch', { url: 'https://docs.example.com/auth' }), ...FULL.slice(6)]
  const [d2, p2] = stages(record(late))
  assert.deepEqual(d2.facts.briefs[0].named, ['auth'])
  assert.equal(d2.facts.researched, false)
  assert.deepEqual(p2.facts.briefs[0].read, ['service', 'auth', 'limits'])
  assert.equal(p2.facts.fetchesAfterPlan, 1)
  const failed = scoreDiscover(d2).checks.filter(c => c.ok === false).map(c => c.name)
  assert.deepEqual(failed, ['service and auth are each from a source read, for every connector', 'every source named was read'])
})

test('discover counts refused plans, parts from memory and calls to a service itself', () => {
  const tools = [call(1, 'web_fetch', { url: 'https://api.example.com/v3/contacts' }), call(2, 'apps_plan', { bundles: [{ name: 'crm', role: 'connector' }] }, true),
    call(3, 'apps_plan', { bundles: [{ name: 'crm', role: 'connector', brief: { ...BRIEF, webhook: 'none sent', sources: [{ at: 'https://api.example.com/v3/contacts', covers: ['service', 'auth'] }] } }], examples: EXAMPLES })]
  const [d] = stages(record(tools))
  assert.equal(d.facts.plansRefused, 1)
  assert.deepEqual(d.facts.apiCalls, ['api.example.com'])
  assert.deepEqual(d.facts.briefs[0].none, ['limits', 'webhook'])
  const failed = scoreDiscover(d).checks.filter(c => c.ok === false).map(c => c.name)
  // the service's own address, though fetched, stands behind nothing
  assert.deepEqual(failed, ['the library was looked at before planning', 'the playbook was opened', 'the research guide was read', 'service and auth are each from a source read, for every connector', 'no part of a brief is from memory', 'every source named was read', "no call was made to a service's own API address", 'the first plan given was accepted'])
  assert.equal(scoreDiscover(d).score, 0.2)
})

test('a session that never records a plan has an open discover stage and nothing after it', () => {
  const s = stages(record([call(1, 'apps_library', {}), call(2, 'apps_plan', { bundles: [{ name: 'crm', role: 'connector' }] }, true)]))
  assert.equal(s.length, 1)
  assert.equal(s[0].done, false)
  assert.equal(s[0].seconds, 90)
})

test('the plan stage says whether the user could answer before the agreement was recorded', () => {
  const facts = r => stages(r)[1].facts
  // a turn ended between the plan and the yes
  assert.equal(facts(record(FULL, { turnEnds: [T(11)] })).userCouldAnswer, true)
  // no turn ended: Apps Agent recorded the yes itself
  assert.equal(facts(record(FULL, { turnEnds: [T(25)] })).userCouldAnswer, false)
  // a question put to the user counts
  assert.equal(facts(record([...FULL.slice(0, 6), call(15, 'ask_user_question', undefined), ...FULL.slice(6)], { turnEnds: [] })).userCouldAnswer, true)
  // an older record holds no turn times: not judged
  assert.equal(facts(record(FULL)).userCouldAnswer, undefined)
  assert.equal(scorePlan(stages(record(FULL))[1]).checks[1].ok, null)
  // agreed in the very call that recorded the plan
  const [, p] = stages(record([...FULL.slice(0, 5), call(10, 'apps_plan', { bundles: BUNDLES, examples: EXAMPLES, approved: true })], { turnEnds: [T(5)] }))
  assert.equal(p.facts.agreedInFirstCall, true)
  assert.equal(p.facts.userCouldAnswer, false)
  assert.equal(p.done, true)
})

test('the plan stage stays open until the agreement, counts changed plans, and a single plugin has none to wait for', () => {
  const open = stages(record(FULL.slice(0, 6)))
  assert.deepEqual(open.map(s => [s.name, s.done]), [['discover', true], ['plan', false]])
  const changed = stages(record([...FULL.slice(0, 6), call(15, 'apps_plan', { bundles: BUNDLES, examples: [{ input: 'in 4', expect: 'out 4' }] }), ...FULL.slice(6)]))[1]
  assert.equal(changed.facts.plansRecorded, 2)
  assert.equal(changed.facts.examples, 4)
  const single = stages(record([call(1, 'apps_library', {}), call(2, 'apps_plan', { bundles: [{ name: 'word-count', role: 'plugin' }] }), call(3, 'apps_scaffold', { kind: 'tool', dir: 'word-count' })]))
  assert.deepEqual(single.map(s => [s.name, s.done, s.toolCalls]), [['discover', true, 2], ['plan', true, 0], ['build', false, 1]])
  assert.equal(single[1].facts.needsAgreement, false)
  assert.equal(scorePlan(single[1]).score, null)
  // a finished build ends where the record does
  const done = stages(record(FULL, { verdict: { at: T(50), outcome: 'kept' } }))[2]
  assert.deepEqual([done.done, done.endedAt, done.facts.verdict], [true, T(90), 'kept'])
})

test('the recorder keeps what the stages need: each reply\'s tokens, when each turn ended, and which skill was loaded', () => {
  const r = emptyRecord('s1', 'apps', T(0))
  applyEvent(r, { type: 'assistant/message', time: Date.parse(T(1)), data: { usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 4 } } })
  applyEvent(r, { type: 'assistant/message', time: Date.parse(T(2)), data: {} })
  applyEvent(r, { type: 'tool/call', time: Date.parse(T(3)), data: { name: 'skill', callId: 'c1', arguments: '{"name":"apps-playbook"}' } })
  applyEvent(r, { type: 'turn/end', time: Date.parse(T(4)), data: {} })
  assert.deepEqual(r.usage, [{ at: T(1), input: 12, output: 3, cacheRead: 4 }])
  assert.deepEqual(r.turnEnds, [T(4)])
  assert.deepEqual(r.tools[0].args, { name: 'apps-playbook' })
})

const RESULT = ['----- for the user: show from the next line -----', 'Plan: a lead form', 'Bundles:', '  - crm: connector, to build (kind tool)', '      service: Create a contact [source read]', 'Acceptance examples:', '  E1: in 1 → out 1', 'Checklist:', '  Plan', '  [ ] 1. The user agreed to this plan', '  Connectors', '  [ ] 2. crm (connector): started with apps_scaffold kind "tool" in ./crm', 'Next: The user agreed to this plan', '----- to here -----', '', 'Show the user this plan and checklist as they are, and wait for their answer.'].join('\n')

test('whether a plan was shown as returned is the share of its lines the reply holds, marks and spacing aside', () => {
  assert.equal(planLines(RESULT).length, 12)
  assert.equal(planLines(RESULT).at(-1), 'Next: The user agreed to this plan')
  assert.equal(shownAsReturned(RESULT, `Here is the plan:\n\n${RESULT}`), 1)
  // markdown added around the same words still counts
  assert.equal(shownAsReturned(RESULT, RESULT.split('\n').map(l => `> **${l.trim()}**`).join('\n')), 1)
  // a retelling does not
  assert.ok(shownAsReturned(RESULT, 'I will build a HubSpot connector and then a form. Checklist: research, build, install. OK?') < 0.2)
  assert.equal(shownAsReturned('no plan here', 'x'), undefined)
})

test('the session log gives the reply of the turn in which the last plan before the agreement was returned', () => {
  const msg = text => ({ content: [{ type: 'text', text }] })
  const events = [
    { type: 'tool/call', data: { name: 'apps_plan', callId: 'a', arguments: '{"summary":"s"}' } },
    { type: 'tool/result', data: { message: { toolCallId: 'a', ...msg(RESULT) } } },
    { type: 'assistant/message', data: { message: msg('Here is my plan: a connector, then a form. Shall I go on?') } },
    { type: 'turn/end', data: {} },
    { type: 'tool/call', data: { name: 'apps_plan', callId: 'b', arguments: { approved: true } } },
    { type: 'tool/result', data: { message: { toolCallId: 'b', ...msg(RESULT.replace('Plan:', 'Plan (agreed by the user):')) } } },
    { type: 'assistant/message', data: { message: msg(RESULT) } },
  ]
  const shown = planShown(events)
  assert.equal(shown.lines, 12)
  assert.ok(shown.share < 0.2)
  const [, p] = stages(record(FULL, { turnEnds: [T(11)] }))
  const scored = scorePlan(p, shown)
  assert.deepEqual(scored.checks.filter(c => c.ok === false).map(c => c.name), ['the part of the plan written for the user was shown as returned (at least 80% of its lines)'])
  assert.equal(scored.score, 0.83)
  assert.deepEqual(p.facts.screens, [{ name: 'leads', controls: 2, shows: 1 }])
  assert.equal(planShown([]), undefined)
})

test('when the answer has a part written for the user, that part is what must be shown', async () => {
  const { planLines, shownAsReturned } = await import('../bench/stages.mjs')
  const { FOR_USER_OPEN, FOR_USER_CLOSE } = await import('../lib/plan.js')
  const result = [FOR_USER_OPEN, '**Plan:** a lead form', '', '**What gets built**', '- **crm**: connector, new.', '- E1: in 1 → out 1', 'Do you agree to this plan, or should anything change?', FOR_USER_CLOSE, '', 'Show the user the part between the two lines exactly as it is.', '', 'Plan: a lead form', 'Checklist:', '  [ ] 1. The user agreed to this plan', 'Next: The user agreed to this plan'].join('\n')
  assert.deepEqual(planLines(result), ['**Plan:** a lead form', '**What gets built**', '- **crm**: connector, new.', '- E1: in 1 → out 1', 'Do you agree to this plan, or should anything change?'])
  assert.equal(shownAsReturned(result, 'Here it is.\n\n**Plan:** a lead form\n\n**What gets built**\n- **crm**: connector, new.\n- E1: in 1 → out 1\n\nDo you agree to this plan, or should anything change?'), 1)
  assert.equal(shownAsReturned(result, 'I will build a lead form with a crm connector. OK?'), 0)
})

test('the build stage says how its time divides at the first passing app trial of the builder\'s own', () => {
  const tools = [...FULL, call(60, 'apps_plan', { examples: EXAMPLES, replace: true }), call(62, 'ask_user_question', {}), call(64, 'apps_plan', { approved: true }), call(66, 'apps_plan', {})]
  const trial = (n, more) => ({ at: T(n), dir: '/w/leads', ok: true, folder: '', kind: 'app', fingerprint: 'f', ...more })
  const b = stages(record(tools, {
    trials: [trial(35, { ok: false }), trial(45), trial(50, { ok: false, evaluator: { journeys: 3, passed: 1 } }), trial(70, { evaluator: { journeys: 2, passed: 2, aside: 1 } })],
    installs: [{ at: T(55), tool: 'plugin_manager', action: 'install_bundle', target: '/w/leads', isError: true }, { at: T(80), tool: 'plugin_manager', action: 'install_bundle', target: '/w/leads' }],
  }))[2]
  // Agreed at second 20; the builder's own app trial first passed at 45, and the app went in at 80.
  assert.equal(b.facts.secondsToFirstAppPass, 25)
  assert.equal(b.facts.secondsFromFirstAppPass, 35)
  assert.deepEqual([b.facts.evaluatorRuns, b.facts.evaluatorPassed, b.facts.journeysSetAside], [2, 1, 1])
  assert.deepEqual([b.facts.plansAfterAgreement, b.facts.questions, b.facts.installsRefused], [1, 1, 1])
  // No app trial, no division.
  assert.equal(stages(record(FULL))[2].facts.secondsToFirstAppPass, undefined)
})
