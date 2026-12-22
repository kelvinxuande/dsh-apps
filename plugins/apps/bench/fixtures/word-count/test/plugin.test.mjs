import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../index.js'

test('the plugin registers word_count', () => {
  const tools = []
  plugin.apply({ tools: { register: t => { tools.push(t); return () => {} } } })
  assert.deepEqual(tools.map(t => t.name), ['word_count'])
})

test('word_count counts words', () => {
  assert.deepEqual(plugin.countWords('  the quick  brown fox '), { words: 4 })
})
