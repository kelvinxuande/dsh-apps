// A finished session's journeys, read back from its run record and put to the evaluator's rules (bench/journeys-replay.mjs).
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { replay, stepOf, verdict } from '../bench/journeys-replay.mjs'
import * as rules from '../lib/evaluator.js'
import { describeStep } from '../lib/screen.js'

test('a step is read back from the words a trial keeps for it', () => {
  for (const s of [{ action: 'type', label: 'New note', text: 'buy "oat" milk' }, { action: 'click', text: 'Add note' }, { action: 'expect', text: '2 notes' }, { action: 'expect', text: 'hello world', within: 90 }, { action: 'upload', label: 'Recording', file: 'hello.wav' }, { action: 'upload', label: 'Input images', file: ['a.png', 'b.png'] }]) assert.deepEqual(stepOf(describeStep(s)), s)
  assert.equal(stepOf('open the app from its tile on the Apps page'), undefined, 'the trial\'s own opening steps are not the journey\'s')
})

test('each failed journey is the rules\' to refuse, the journey\'s own fault, or the app\'s', async () => {
  const step = (s, ok = true, detail) => ({ step: describeStep(s), ok, ...(detail ? { detail } : {}) })
  const opens = { ok: false, steps: [step({ action: 'click', text: 'Open Show HN Digest.' }, false, 'nothing visible on the page matches the text "Open Show HN Digest."'), step({ action: 'expect', text: '20 summaries' }, false, 'not reached')] }
  assert.equal(verdict(opens, 'show-hn-digest', rules).kind, 'refused')
  const already = { ok: false, steps: [step({ action: 'type', label: 'Format', text: 'JPEG' }), step({ action: 'click', text: 'Generate' }), step({ action: 'expect', text: 'jpeg' }, false, '"jpeg" was already on the page before the step that came before this one, so it shows nothing about what that step did. Expect text that only the result shows')] }
  assert.equal(verdict(already, 'image-studio', rules).kind, 'fault')
  const late = { ok: false, steps: [step({ action: 'click', text: 'Generate' }), step({ action: 'expect', text: 'Download' }, false, 'not shown within 10 s. Shown instead: Generate')] }
  assert.equal(verdict(late, 'image-studio', rules).kind, 'app')
  assert.equal(verdict({ ok: true, steps: [step({ action: 'click', text: 'Generate' }), step({ action: 'expect', text: 'Download' })] }, 'image-studio', rules).kind, 'passed')

  // From a record folder: a run with no failure of the app's is counted as the evaluator's own doing.
  const dir = await mkdtemp(join(tmpdir(), 'apps-replay-'))
  const keep = async (n, k, journey) => { await mkdir(join(dir, 'trials', String(n), `journey-${k}`), { recursive: true }); await writeFile(join(dir, 'trials', String(n), `journey-${k}`, 'summary.json'), JSON.stringify({ ok: journey.ok, screen: [{ step: 'open the Apps page from the sidebar', ok: true }, ...journey.steps] })) }
  await writeFile(join(dir, 'run.json'), JSON.stringify({ sessionId: 's1', trials: [{ dir: '/lib/apps/image-studio', folder: join(dir, 'trials', '1') }, { dir: '/lib/apps/image-studio', folder: join(dir, 'trials', '2') }] }))
  await keep(1, 1, already)
  await keep(2, 1, already)
  await keep(2, 2, late)
  const out = await replay(dir, rules)
  assert.deepEqual(out.counts, { runs: 2, failedRuns: 2, failedRunsOwnDoing: 1, failedJourneys: 3, refused: 0, fault: 2, app: 1 })
  assert.deepEqual(out.runs.map(r => r.cause), ['evaluator', 'app'])
  await rm(dir, { recursive: true, force: true })
})
