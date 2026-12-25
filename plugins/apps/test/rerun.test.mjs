import test from 'node:test'
import assert from 'node:assert/strict'
import { copyRuns, limitAt, limitRun, NOT_WAITED } from '../lib/rerun.js'

const ex = (method, url, status = 200) => ({ method, url, status, origin: 'http://127.0.0.1:1', headers: {}, body: '', sha256: '', answerHeaders: {}, answer: Buffer.from('') })
const pages = [ex('POST', '/oauth/token'), ex('GET', '/items?p=1'), ex('GET', '/items?p=2')]
const pass = { ok: true, loaded: true, completed: true }
const fail = { ok: false, loaded: true, completed: true, expectTextFound: false }

test('the second read answered is the one refused: never a sign-in, and a POST only where nothing is read by GET', () => {
  assert.equal(limitAt(pages), 2)
  assert.equal(limitAt(pages.slice(0, 2)), 1)
  assert.equal(limitAt([ex('POST', '/graphql'), ex('POST', '/graphql')]), 1)
  assert.equal(limitAt([ex('GET', '/items', 401), ex('POST', '/oauth/token')]), undefined)
})

test('a failure is the connector\'s only when the same recording passes without the refusal', async () => {
  const run = (limited, plain) => limitRun(pages, async replay => {
    if (replay.limit === undefined) return plain
    replay.seen.limited = true
    return limited
  })
  assert.deepEqual(await run(pass, fail), { result: 'waited', request: 'GET /items', exact: true })
  const gaveUp = await run({ ...fail, toolErrors: [{ tool: 't', code: 'error', message: 'HTTP 429' }] }, pass)
  assert.equal(gaveUp.result, 'fault')
  assert.match(NOT_WAITED(gaveUp), /GET \/items.*429.*HTTP 429/s)
  assert.equal((await run(fail, fail)).result, 'unclear', 'the recording, not the refusal')
  assert.equal((await run({ ...fail, rateLimited: true }, pass)).result, 'unclear', 'the model\'s own provider refused')
  assert.equal((await limitRun(pages, async () => pass)).result, 'unclear', 'the request was never made again')
})

test('copies are tried until one fails a check, and a copy that did not load or left the recording shows nothing', async () => {
  const mutants = ['a', 'b', 'c', 'd'].map(what => ({ op: 'x', file: 'index.js', text: '', what }))
  const answers = { a: pass, b: { ...fail, loaded: false }, c: fail, d: fail }
  assert.deepEqual(await copyRuns(pages, mutants, async m => answers[m.what]), { tried: 3, caught: 'c', passed: ['a'] })
  assert.deepEqual(await copyRuns(pages, mutants.slice(3), async (_m, replay) => { replay.seen.unknown = 1; return fail }), { tried: 1, passed: [] })
})
