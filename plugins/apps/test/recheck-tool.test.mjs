import { test } from 'node:test'
import assert from 'node:assert/strict'
import { judgeCase, bundleResultsText } from '../bench/recheck-tool.mjs'

const summary = { loaded: true, completed: true, bundleToolCalled: true, bundleTools: ['format_price'] }
const events = result => [
  { type: 'tool_call', callId: 'c1', tool: 'format_price', input: { amount: 1.005 } },
  { type: 'tool_result', callId: 'c1', status: 'completed', result },
].map(e => JSON.stringify(e)).join('\n')
const spec = { task: 'Use the price format tool on the amount 1.005. What does it return?', expect: ['$1.01'] }

test('an answer that names the expected value as what one "might expect" does not pass a wrong tool', () => {
  // The tool returned $1.00 and the answer mentions $1.01 as what "you might expect".
  const r = judgeCase({ summary, eventsText: events('$1.00'), spec })
  assert.equal(r.base, true)
  assert.equal(r.pass, false)
})

test('a fixed tool passes, whatever the answer says', () => {
  assert.equal(judgeCase({ summary, eventsText: events('$1.01'), spec }).pass, true)
})

test('values inside structured results and content blocks are found', () => {
  assert.equal(judgeCase({ summary, eventsText: events({ formatted: '$1.01' }), spec }).pass, true)
  assert.equal(judgeCase({ summary, eventsText: events([{ type: 'text', text: 'Result: $1.01' }]), spec }).pass, true)
})

test('failed calls, other tools and missing base conditions do not count', () => {
  const failed = [
    { type: 'tool_call', callId: 'c1', tool: 'format_price' },
    { type: 'tool_result', callId: 'c1', status: 'failed', result: '$1.01' },
    { type: 'tool_call', callId: 'c2', tool: 'bash' },
    { type: 'tool_result', callId: 'c2', status: 'completed', result: '$1.01' },
  ].map(e => JSON.stringify(e)).join('\n')
  assert.equal(bundleResultsText(failed, ['format_price']), '')
  assert.equal(judgeCase({ summary, eventsText: failed, spec }).pass, false)
  assert.equal(judgeCase({ summary: { ...summary, completed: false }, eventsText: events('$1.01'), spec }).pass, false)
})

test('expectAll needs every value across the case\'s calls', () => {
  const two = [
    { type: 'tool_call', callId: 'a', tool: 'format_price' }, { type: 'tool_result', callId: 'a', status: 'completed', result: '$1.01' },
    { type: 'tool_call', callId: 'b', tool: 'format_price' }, { type: 'tool_result', callId: 'b', status: 'completed', result: '$2.68' },
  ].map(e => JSON.stringify(e)).join('\n')
  assert.equal(judgeCase({ summary, eventsText: two, spec: { expectAll: ['$1.01', '$2.68'] } }).pass, true)
  assert.equal(judgeCase({ summary, eventsText: events('$1.01'), spec: { expectAll: ['$1.01', '$2.68'] } }).pass, false)
})
