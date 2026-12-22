/** The reasoning effort a benchmark run asks its route for, checked against the profile (bench/effort.mjs). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effortProblem } from '../bench/effort.mjs'

const WHERE = 'the gateway route in <profile>/cordis.patch.yml'
const route = { provider: 'gateway', model: 'a-reasoner' }
const declared = {
  gateway: {
    baseURL: 'https://gateway.example.com/api/v3',
    models: [{ id: 'a-reasoner', reasoningEfforts: { off: null, low: 'low', high: 'high' } }, { id: 'plain' }],
  },
}
const problem = (providers, r, effort) => effortProblem(providers, r, effort, WHERE)

test('a level the route declares is asked for', () => {
  for (const id of ['off', 'low', 'high']) assert.equal(problem(declared, route, id), undefined, id)
})

test('a level the route does not declare is refused, with the ones it has', () => {
  const why = problem(declared, route, 'max')
  assert.match(why, /declares a-reasoner with the levels off, low, high, not max/)
  assert.ok(why.startsWith(WHERE), 'it names the file to change')
})

test('a model the profile declares itself with no levels is refused, with what to add', () => {
  const why = problem(declared, { provider: 'gateway', model: 'plain' }, 'low')
  assert.match(why, /gives it no reasoningEfforts, so dsh refuses every effort for it/)
  assert.match(why, /Add the levels to that model entry/)
})

test('a built-in route is left alone: its levels are the installed catalog\'s, which this cannot read', () => {
  // No row for it in the profile at all
  assert.equal(problem(declared, { provider: 'anthropic', model: 'claude-opus-5-5' }, 'high'), undefined)
  assert.equal(problem(undefined, route, 'high'), undefined)
  // Named as a provider, but with no baseURL of its own and no model entry: the catalog's
  assert.equal(problem({ anthropic: { models: [] } }, { provider: 'anthropic', model: 'claude-opus-5-5' }, 'high'), undefined)
  assert.equal(problem({ anthropic: { models: [{ id: 'claude-opus-5-5' }] } }, { provider: 'anthropic', model: 'claude-opus-5-5' }, 'high'), undefined)
})
