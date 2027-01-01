import test from 'node:test'
import assert from 'node:assert/strict'
import { copyRuns, limitAt, limitRun, NOT_WAITED, retryVariant, sheetWriteVariant } from '../lib/rerun.js'

const ex = (method, url, status = 200) => ({ method, url, status, origin: 'http://127.0.0.1:1', headers: {}, body: '', sha256: '', answerHeaders: {}, answer: Buffer.from('') })
const pages = [ex('POST', '/oauth/token'), ex('GET', '/items?p=1'), ex('GET', '/items?p=2')]
const pass = { ok: true, loaded: true, completed: true }
const fail = { ok: false, loaded: true, completed: true, expectTextFound: false }

test('a user retry varies only the failed read and preserves pacing responses', () => {
  const failed = ex('GET', '/comments/1', 500)
  const other = ex('GET', '/comments/2', 500)
  const paced = { ...ex('GET', '/feed', 503), answerHeaders: { 'retry-after': '1' } }
  const entries = [paced, other, failed, ex('GET', '/comments/1')]
  const { replay, from, to } = retryVariant(entries, [failed, paced])
  assert.deepEqual([from, to], [500, 503])
  assert.deepEqual(replay.exchanges.map(e => e.status), [503, 500, 503, 200])
  assert.equal(failed.status, 500)
  assert.equal(retryVariant(entries, [paced]), undefined)
  const missing = ex('GET', '/comments/1', 404)
  const recovered = ex('GET', '/comments/1')
  const variant = retryVariant([missing, recovered], [missing])
  assert.equal(variant.from, 404)
  assert.equal(variant.to, 503)
  assert.deepEqual(variant.replay.exchanges.map(e => e.status), [503, 200])
  assert.equal(variant.replay.exchanges[1], recovered)
  assert.equal(retryVariant([ex('POST', '/write', 500)], [ex('POST', '/write', 500)]), undefined)
})

test('a single-cell Sheets confirmation changes only the range spelling and never repeats the write', () => {
  const update = { spreadsheetId: 'sheet', updatedRange: "'Team A'!I1", updatedRows: 1, updatedColumns: 1, updatedCells: 1 }
  const write = body => ({ ...ex('PUT', '/v4/spreadsheets/sheet/values/Team%20A!I1?valueInputOption=USER_ENTERED'), answer: Buffer.from(JSON.stringify(body)) })
  const original = write(update)
  const { replay } = sheetWriteVariant([pages[1], original])
  const alternate = replay.exchanges[1]
  assert.equal(replay.exchanges[0], pages[1])
  assert.deepEqual(JSON.parse(alternate.answer), { ...update, updatedRange: "'Team A'!I1:I1" })
  assert.deepEqual(JSON.parse(original.answer), update)
  assert.deepEqual(JSON.parse(sheetWriteVariant([alternate]).replay.exchanges[0].answer), update)
  assert.equal(sheetWriteVariant([write({ ...update, updatedRange: 'Sheet!I1:J1' })]), undefined)
  assert.equal(sheetWriteVariant([write({ ...update, updatedCells: 2 })]), undefined)
  assert.equal(sheetWriteVariant([{ ...original, status: 403 }]), undefined)
  assert.equal(sheetWriteVariant([{ ...original, url: '/other' }]), undefined)
})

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
