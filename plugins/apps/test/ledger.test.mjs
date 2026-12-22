import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyRecord, gateRecord, noteTrial, runDir, updateRecord } from '../lib/runs.js'
import { touchesRunRecords } from '../lib/mode.js'

test('the gate trusts the in-memory trials over run.json, so deleting or editing the records changes nothing', async () => {
  // Deleting or editing run.json must not change what the gate sees.
  const root = await mkdtemp(join(tmpdir(), 'apps-ledger-'))
  const entry = { at: '', dir: '/w/reviewer-mode', ok: false, folder: '', kind: 'mode', requireTools: ['grep'] }
  noteTrial('ledger-s1', entry)
  await updateRecord('ledger-s1', 'apps', r => r.trials.push(entry), root)
  await rm(runDir('ledger-s1', root), { recursive: true, force: true })
  assert.deepEqual((await gateRecord('ledger-s1', 'apps', root)).trials, [entry])
  await updateRecord('ledger-s1', 'apps', r => { r.trials = [{ ...entry, ok: true }] }, root)
  assert.equal((await gateRecord('ledger-s1', 'apps', root)).trials[0].ok, false)
})

test('a session with no trials gets an empty record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'apps-ledger-'))
  const r = await gateRecord('ledger-none', 'apps', root)
  assert.deepEqual(r.trials, [])
  assert.equal(emptyRecord('x', 'apps').trials.length, 0)
})

test('tool calls naming the run-record folder are recognised', () => {
  assert.ok(touchesRunRecords({ command: 'rm -rf /tmp/x/home/dsh-apps/runs/*' }, '/tmp/x/home/dsh-apps/runs'))
  assert.ok(touchesRunRecords({ command: 'rm -rf ~/.dsh/dsh-apps/runs/session-1' }, '/elsewhere'))
  assert.ok(!touchesRunRecords({ command: 'ls ./apps-runs-notes' }, '/tmp/x/home/dsh-apps/runs'))
  assert.ok(!touchesRunRecords({ dir: './reviewer-mode', kind: 'mode' }, '/tmp/x/home/dsh-apps/runs'))
})
