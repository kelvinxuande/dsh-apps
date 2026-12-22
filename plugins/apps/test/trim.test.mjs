/** What a heavy answer of dsh's inspection tools is cut to before it enters the chat (src/trim.ts). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methodName, serviceDirectory, trimmed, WORTH_TRIMMING } from '../lib/trim.js'

const directory = {
  platform: 'host', provider: 'Service', method: 'listService',
  data: { mode: 'catalog', services: Array.from({ length: 40 }, (_, i) => ({
    key: `service${i}`,
    description: `What service ${i} is for.`,
    methods: [
      { signature: 'readonly config: Config' },
      { signature: 'async open<S extends DomainSpec>(spec: S): Promise<Domain<S>>' },
      { signature: '@Remote act(agent: Agent, callId: ToolCallId): Promise<ActionCardResult>' },
      { signature: 'get(name: string): DomainImpl | undefined' },
    ],
  })) },
}
const pretty = value => JSON.stringify(value, null, 2)
const ask = { platform: 'host', provider: 'Service', method: 'listService' }

test('a signature gives its method\'s name, whatever stands before it', () => {
  assert.equal(methodName('async open<S extends DomainSpec>(spec: S): Promise<Domain<S>>'), 'open')
  assert.equal(methodName('@Remote act(agent: Agent): Promise<void>'), 'act')
  assert.equal(methodName('readonly config: Config'), 'config')
  assert.equal(methodName('static async create(id: SessionId): Promise<Agent>'), 'create')
  assert.equal(methodName(''), undefined)
})

test('the directory of services is one line each: key, purpose, method names, and how to ask for one', () => {
  const text = trimmed('cordis_inspect_query', ask, directory, pretty(directory))
  assert.ok(text.length < pretty(directory).length / 3, 'far shorter than the indented JSON')
  assert.match(text, /^- service7: What service 7 is for\. \[config, open, act, get\]$/m)
  assert.equal(text.split('\n').filter(l => l.startsWith('- ')).length, 40, 'every service is there')
  assert.match(text, /input: \{ service: "<key>" \}/)
  assert.ok(!text.includes('Promise<'), 'no signature')
})

test('one service\'s exact contract keeps every character of its value, without the indentation', () => {
  const one = { ...directory, data: { mode: 'contract', service: directory.data.services[0], types: 'x'.repeat(WORTH_TRIMMING) } }
  const text = trimmed('cordis_inspect_query', { ...ask, input: { service: 'service0' } }, one, pretty(one))
  assert.deepEqual(JSON.parse(text), one)
  assert.ok(!text.includes('\n'))
})

test('what is not that directory is not rewritten as one', () => {
  assert.equal(serviceDirectory({ data: { services: [] } }), undefined)
  assert.equal(serviceDirectory({ data: { services: [{ description: 'no key' }] } }), undefined)
  assert.equal(serviceDirectory(undefined), undefined)
})

test('a file, a short answer, another tool\'s answer and a text that is not the value are left alone', () => {
  const big = { rows: Array.from({ length: 300 }, (_, i) => ({ i })) }
  assert.equal(trimmed('read', { file_path: 'package.json' }, big, pretty(big)), undefined, 'an edit must match a file to the character')
  assert.equal(trimmed('plugin_manager', { action: 'list_plugins' }, big, pretty(big)), undefined)
  assert.equal(trimmed('cordis_inspect_list', {}, { a: 1 }, pretty({ a: 1 })), undefined, 'short')
  assert.equal(trimmed('cordis_inspect_list', {}, big, `Rows:\n${pretty(big)}`), undefined, 'the tool wrote words of its own')
  assert.equal(trimmed('cordis_inspect_list', {}, 'x'.repeat(5000), 'x'.repeat(5000)), undefined, 'not an object')
  assert.equal(trimmed('cordis_inspect_list', {}, big, JSON.stringify(big)), undefined, 'already compact')
  assert.equal(trimmed('cordis_inspect_list', {}, big, pretty(big)), JSON.stringify(big))
})
