// What came into a profile past the install gate: read from the profile itself, sorted by whether a call of the session's own brought it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { arrivals, arrivalText, profileState, sortArrivals, throughGate } from '../lib/outside.js'

const state = (deps, bundles = []) => ({ deps: new Map(Object.entries(deps)), bundles: new Set(bundles) })

test('a profile\'s packages and turned-on bundles are read from its package.json; one that cannot be read holds nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apps-outside-'))
  assert.deepEqual(profileState(dir), state({}))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['a', 7] } }, dependencies: { a: 'link:/ws/a', b: '^1.0.0', c: 3 } }))
  assert.deepEqual(profileState(dir), state({ a: 'link:/ws/a', b: '^1.0.0' }, ['a']))
})

test('an arrival is a package that is new or installed from elsewhere, of any kind, or a bundle turned on', () => {
  const before = state({ a: 'link:/ws/a', b: '^1.0.0', gone: '1.0.0' }, ['a'])
  const now = state({ a: 'link:/ws/a', b: 'file:../b.tgz', c: 'https://example.com/c.tgz' }, ['a', 'b'])
  assert.deepEqual(arrivals(before, now).map(a => a.key), ['dep:b=file:../b.tgz', 'dep:c=https://example.com/c.tgz', 'on:b'])
  assert.deepEqual(arrivals(now, now), [])
  assert.equal(arrivalText({ key: 'k', name: 'c', spec: '^2.0.0' }), 'c (^2.0.0)')
  assert.equal(arrivalText({ key: 'k', name: 'a', spec: 'link:/ws/a' }, '/ws/a'), '/ws/a')
  assert.equal(arrivalText({ key: 'on:a', name: 'a' }), 'a')
})

test('what a call of the session brought is turned off; what came at another moment is said; what the gate let in, or was said, is neither', () => {
  const found = arrivals(state({}), state({ mine: '1.0.0', theirs: '2.0.0', gate: '3.0.0', old: '4.0.0' }, ['mine', 'theirs']))
  const sorted = sortArrivals(found, { mine: new Set(['dep:mine=1.0.0', 'on:mine']), allowed: new Set(['dep:gate=3.0.0']), told: new Set(['dep:old=4.0.0']) })
  assert.deepEqual(sorted.off.map(a => a.key), ['dep:mine=1.0.0', 'on:mine'])
  assert.deepEqual(sorted.tell.map(a => a.key), ['dep:theirs=2.0.0'], 'a bundle someone else turned on is theirs to run')
})

test('what the gate let in for any session, and is unchanged since, is left out; a changed or unnoted folder is not', () => {
  const found = arrivals(state({}), state({ other: 'link:/lib/other', changed: 'link:/lib/changed', raw: 'link:/lib/raw', reg: '1.0.0' }))
  const linked = new Map([['other', '/lib/other'], ['changed', '/lib/changed'], ['raw', '/lib/raw']])
  assert.deepEqual(throughGate(found, linked, new Set(['/lib/other'])).map(a => a.name), ['changed', 'raw', 'reg'])
  assert.deepEqual(throughGate(found, linked, new Set()).map(a => a.name), ['other', 'changed', 'raw', 'reg'])
})
