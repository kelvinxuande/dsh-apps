import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requestBody } from '../lib/request-body.js'

test('the generated reader preserves every split and enforces byte limits', async () => {
  const bytes = Buffer.from(JSON.stringify({ text: '中文🚗' }))
  const read = Function('return async req => { ' + requestBody(String(bytes.length), 'return 413') + '; return JSON.parse(body).text }')()
  for (let i = 0; i <= bytes.length; i++) {
    assert.equal(await read([bytes.subarray(0, i), bytes.subarray(i)]), '中文🚗')
  }
  assert.equal(await read([bytes, ' ']), 413)
  await assert.rejects(read([Buffer.from([255])]))
})
