import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blameLine, blameOf, CHECK, StandInMemory } from '../lib/blame.js'

const ran = more => ({ ok: false, loaded: true, loadFailures: [], completed: true, toolsCalled: [], bundleTools: [], issues: [], durationMs: 1, ...more })
const stoppedAt = (step, detail, more = {}) => ran({ screen: [{ step, ok: false, detail }], ...more })
const by = (r, seen) => blameOf(r, seen).by
const heard = (method, url, answer, more = {}) => ({ origin: 'http://127.0.0.1:1', method, url, headers: {}, body: '', sha256: '', status: 200, answerHeaders: {}, answer: Buffer.from(answer), ...more })

test('a failure is the app\'s unless the host saw something else', () => {
  const missing = stoppedAt('expect "3 notes"', 'not shown within 10 s. Shown instead: 2 notes')
  assert.equal(by(missing), 'app')
  assert.equal(blameLine(blameOf(missing)), undefined, 'and then nothing is said of it')
  assert.equal(by(ran({ expectToolCalled: false, expectTextFound: false })), 'app')
  assert.equal(by(ran({ expectTextFound: false })), 'app', 'a wrong answer that never passed')
})

test('a check that could show nothing is the check\'s, and the bundle is left alone', () => {
  const r = stoppedAt('expect "2 notes"', '"2 notes" was already on the page before the step that came before this one')
  assert.equal(by(r), 'check')
  assert.match(blameLine(blameOf(r)), /^whose fault: the check's, not the app's\. Its expects .* Change nothing in the bundle for it\./)
  assert.equal(by(stoppedAt('upload a.txt', 'there is no file at /w/a.txt')), 'check')
  assert.equal(by(ran({ loaded: false, blame: CHECK('it was not run') })), 'check', 'said where the trial was stopped')
})

test('changed data excuses a result that was not found, and nothing else', () => {
  const seen = { changed: ['GET /notes'] }
  assert.equal(by(stoppedAt('expect "2 notes"', 'not shown'), seen), 'stand-in')
  assert.equal(by(ran({ expectToolCalled: true, expectTextFound: false }), seen), 'stand-in')
  assert.equal(by(stoppedAt('click "Save"', 'nothing visible matches'), seen), 'app', 'a control that is not there')
  assert.equal(by(ran({ expectToolCalled: false, expectTextFound: false, toolErrors: [{ tool: 't', code: 'error', message: 'x is not a function' }] }), seen), 'app')
  assert.equal(by(stoppedAt('expect "2 notes"', 'not shown', { pageErrors: ['TypeError'] }), seen), 'app', 'the page threw')
  assert.equal(by(stoppedAt('expect "2 notes"', 'not shown', { loaded: false }), seen), 'app')
  assert.equal(by(ran({ issues: [{ tool: 'service_log', level: 'error', message: 'not received' }], expectTextFound: false }), seen), 'app')
})

test('a stand-in that went away, a rate limit, and an answer worded otherwise are told apart', () => {
  assert.equal(by(ran({ expectToolCalled: false }), { down: ['http://127.0.0.1:1'] }), 'stand-in')
  assert.equal(by(ran({ rateLimited: true })), 'model')
  const worded = ran({ expectTextFound: false, passes: { of: 3, passed: 2 }, toolsSucceeded: ['list_notes'] })
  assert.equal(by(worded), 'model')
  assert.equal(by({ ...worded, passes: { of: 3, passed: 0 } }), 'app', 'it never passed')
  assert.equal(by({ ...worded, toolErrors: [{ tool: 'list_notes', code: 'error', message: 'no' }] }), 'app')
  assert.equal(by({ ...worded, toolsSucceeded: [] }), 'app')
})

test('a stand-in is said to have changed only after something was written to it, by an earlier run', () => {
  const m = new StandInMemory()
  assert.deepEqual(m.take([heard('GET', '/notes', '2'), heard('POST', '/notes', '{}'), heard('GET', '/notes', '3')]), { changed: [], same: false }, 'a run\'s own writes are no news')
  assert.deepEqual(m.take([heard('GET', '/notes', '3')]).changed, ['GET /notes'])
  assert.deepEqual(m.take([heard('GET', '/notes', '2')]), { changed: [], same: true }, 'started again from its first data')
  assert.equal(m.take([heard('GET', '/notes', '2', { headers: { authorization: 'Bearer other' } })]).same, false, 'another key is another question')
  assert.equal(m.take([]).same, true)
  assert.equal(m.knows('http://127.0.0.1:1'), true)
  assert.equal(m.knows('http://127.0.0.1:2'), false)
})

test('an answer that differs by itself says nothing of the data', () => {
  const m = new StandInMemory()
  m.take([heard('GET', '/now', '10:00')])
  assert.deepEqual(m.take([heard('GET', '/now', '10:01')]).changed, [])
  m.take([heard('POST', '/notes', '{}')])
  assert.deepEqual(m.take([heard('GET', '/now', '10:02')]).changed, [])
})
