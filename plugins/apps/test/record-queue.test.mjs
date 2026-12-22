// The run record is written by more than one copy of runs.js when dsh reloads the plugin: their
// updates must still not overwrite each other.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('two copies of the record module writing at once both keep their change', async () => {
  const a = await import('../lib/runs.js?copy=a')
  const b = await import('../lib/runs.js?copy=b')
  assert.notEqual(a, b, 'two module instances, as after a reload')
  const root = await mkdtemp(join(tmpdir(), 'apps-record-'))
  try {
    const jobs = []
    for (let i = 0; i < 20; i++) {
      jobs.push(a.updateRecord('s1', 'apps', r => { r.tools.push({ at: new Date().toISOString(), tool: `a${i}` }) }, root))
      jobs.push(b.updateRecord('s1', 'apps', r => { if (i === 10) r.verdict = { at: new Date().toISOString(), outcome: 'kept' } }, root))
    }
    await Promise.all(jobs)
    const record = await a.readRecord('s1', root)
    assert.equal(record.tools.length, 20)
    assert.equal(record.verdict?.outcome, 'kept', 'the verdict written between two tool entries is still there')
  } finally { await rm(root, { recursive: true, force: true }) }
})
