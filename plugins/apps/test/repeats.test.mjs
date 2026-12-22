/**
 * A trial whose pass rests on a model's words must pass every one of its runs (trial.ts, repeats).
 * What stands for dsh here is a script that answers as a headless run does, a different text each run.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runTrial } from '../lib/trial.js'
import { trialText } from '../lib/tools.js'

/** A stand-in for the dsh CLI whose n-th task run answers `answers[n]` (the last one from then on). */
async function fakeDsh(answers) {
  const root = await mkdtemp(join(tmpdir(), 'apps-repeats-'))
  const dsh = join(root, 'dsh.mjs')
  await writeFile(dsh, `#!${process.execPath}
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args.includes('--help')) { mkdirSync(join(process.env.DSH_HOME, 'profiles', 'trial'), { recursive: true }); process.exit(0) }
if (args[0] === 'plugin') process.exit(0)
const counter = ${JSON.stringify(join(root, 'runs'))}
let n = 0; try { n = Number(readFileSync(counter, 'utf8')) } catch {}
writeFileSync(counter, String(n + 1))
const answers = ${JSON.stringify(answers)}
console.log(JSON.stringify({ type: 'session', sessionId: 's' + n }))
console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: answers[Math.min(n, answers.length - 1)] }))
`, { mode: 0o755 })
  const dir = join(root, 'word-count')
  await mkdir(dir)
  await writeFile(join(dir, 'package.json'), '{"name":"word-count"}')
  const runs = async () => Number(await readFile(join(root, 'runs'), 'utf8'))
  const trial = (more = {}) => runTrial({ dir, dsh, resolveKey: async () => undefined, sourceProfileDir: root, task: 'count', expectText: 'twelve', evidenceDir: join(root, 'trials', '1'), ...more })
  return { root, trial, runs }
}

test('with repeats, a pass counts only when every run passes; a failure is not run again', async () => {
  const always = await fakeDsh(['It is twelve.'])
  const flaky = await fakeDsh(['It is twelve.', 'It is twelve.', 'About a dozen.'])
  const never = await fakeDsh(['About a dozen.'])
  try {
    const once = await always.trial()
    assert.equal(once.ok, true)
    assert.equal(once.passes, undefined)
    assert.equal(await always.runs(), 1)

    const all = await always.trial({ repeats: 3 })
    assert.equal(all.ok, true)
    assert.deepEqual(all.passes, { of: 3, passed: 3 })
    assert.equal(await always.runs(), 4)
    assert.match(trialText(all), /^Trial passed \(passed 3\/3\)/)
    assert.equal(all.evidence, join(always.root, 'trials', '1'), 'the trial\'s folder is the first run\'s')
    assert.deepEqual(JSON.parse(await readFile(join(all.evidence, 'summary.json'), 'utf8')).passes, { of: 3, passed: 3 })

    const some = await flaky.trial({ repeats: 3 })
    assert.equal(some.ok, false)
    assert.deepEqual(some.passes, { of: 3, passed: 2 })
    assert.equal(some.expectTextFound, false, 'what is reported is the run that failed')
    assert.match(trialText(some), /^Trial FAILED \(passed 2\/3\)[\s\S]*passed 2 times and then failed \(run 3 of 3[\s\S]*A pass that does not repeat is chance/)
    assert.equal(some.evidence, join(flaky.root, 'trials', '1'))

    const none = await never.trial({ repeats: 3 })
    assert.equal(none.ok, false)
    assert.deepEqual(none.passes, { of: 3, passed: 0 })
    assert.equal(await never.runs(), 1, 'a broken twin costs one run')
  } finally { for (const f of [always, flaky, never]) await rm(f.root, { recursive: true, force: true }) }
})
