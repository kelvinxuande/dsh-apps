import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../index.js'

test('the plugin registers format_price', () => {
  const tools = []
  plugin.apply({ tools: { register: t => { tools.push(t); return () => {} } } })
  assert.deepEqual(tools.map(t => t.name), ['format_price'])
})

test('format_price formats dollars', () => {
  assert.deepEqual(plugin.formatPrice(1234.5), { formatted: '$1,234.50' })
  assert.deepEqual(plugin.formatPrice(-3.5), { formatted: '-$3.50' })
})
