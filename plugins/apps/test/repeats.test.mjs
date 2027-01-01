/**
 * A trial whose pass rests on a model's words must pass every one of its runs (trial.ts, repeats).
 * What stands for dsh here is a script that answers as a headless run does, a different text each run.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runTrial } from '../lib/trial.js'
import { trialText } from '../lib/tools.js'
import { createServer } from 'node:http'

/** A stand-in for the dsh CLI whose n-th task run answers `answers[n]` (the last one from then on). */
async function fakeDsh(answers, together = false) {
  const root = await mkdtemp(join(tmpdir(), 'apps-repeats-'))
  const dsh = join(root, 'dsh.mjs')
  await writeFile(dsh, `#!${process.execPath}
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args.includes('--help')) { mkdirSync(join(process.env.DSH_HOME, 'profiles', 'trial'), { recursive: true }); process.exit(0) }
if (args[0] === 'plugin') process.exit(0)
const counter = ${JSON.stringify(join(root, 'runs'))}
let n = 0; for (;; n++) try { mkdirSync(counter + '-' + n); break } catch {}
const answers = ${JSON.stringify(answers)}
${together ? "if (n) for (let i = 0; i < 100 && !existsSync(counter + '-2'); i++) await new Promise(r => setTimeout(r, 100))\nif (n && !existsSync(counter + '-2')) answers.fill('alone')" : ''}
console.log(JSON.stringify({ type: 'session', sessionId: 's' + n }))
console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: answers[Math.min(n, answers.length - 1)] }))
`, { mode: 0o755 })
  const dir = join(root, 'word-count')
  await mkdir(dir)
  await writeFile(join(dir, 'package.json'), '{"name":"word-count"}')
  const runs = async () => (await readdir(root)).filter(f => f.startsWith('runs-')).length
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
    assert.match(trialText(some), /^Trial FAILED \(passed 2\/3\)[\s\S]*passed the first time and then failed \(run [23] of 3[\s\S]*A pass that does not repeat is chance/)
    assert.equal(some.evidence, join(flaky.root, 'trials', '1'))

    const none = await never.trial({ repeats: 3 })
    assert.equal(none.ok, false)
    assert.deepEqual(none.passes, { of: 3, passed: 0 })
    assert.equal(await never.runs(), 1, 'a broken twin costs one run')
  } finally { for (const f of [always, flaky, never]) await rm(f.root, { recursive: true, force: true }) }
})

test('the runs after the first go together', async () => {
  // Each of the two answers only once the other has started.
  const pair = await fakeDsh(['It is twelve.'], true)
  try {
    assert.deepEqual((await pair.trial({ repeats: 3 })).passes, { of: 3, passed: 3 })
  } finally { await rm(pair.root, { recursive: true, force: true }) }
})

/** A dsh whose model reads the count from the stand-in the task names, then writes to it: what a mail app that marks a message read does. `say(n)` is the path its n-th run writes to. */
async function writingDsh(paths) {
  const root = await mkdtemp(join(tmpdir(), 'apps-repeats-'))
  const dsh = join(root, 'dsh.mjs')
  await writeFile(dsh, `#!${process.execPath}
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args.includes('--help')) { mkdirSync(join(process.env.DSH_HOME, 'profiles', 'trial'), { recursive: true }); process.exit(0) }
if (args[0] === 'plugin') process.exit(0)
const counter = ${JSON.stringify(join(root, 'runs'))}
let n = 0; for (;; n++) try { mkdirSync(counter + '-' + n); break } catch {}
const paths = ${JSON.stringify(paths)}
const at = args.join(' ').match(/http:[/][/]127.0.0.1:[0-9]+/)[0]
const unread = await (await fetch(at + '/unread')).text()
await fetch(at + paths[Math.min(n, paths.length - 1)], { method: 'POST' })
console.log(JSON.stringify({ type: 'session', sessionId: 's' + n }))
console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: unread + ' unread' }))
`, { mode: 0o755 })
  const dir = join(root, 'mail')
  await mkdir(dir)
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'mail', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  await writeFile(join(dir, 'cordis.patch.yml'), '- insert: [{ id: mail, name: mail }]\n')
  let unread = 12, writes = 0
  const server = createServer((req, res) => { if (req.method === 'POST') { unread--; writes++ } res.end(String(unread)) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const at = `http://127.0.0.1:${server.address().port}`
  const trial = (more = {}) => runTrial({ dir, dsh, resolveKey: async () => undefined, sourceProfileDir: root, task: `read the mail at ${at}`, settings: { baseUrl: at }, expectText: '12 unread', repeats: 3, tap: { keep: () => {} }, ...more })
  return { root, trial, writes: () => writes, close: async () => { server.closeAllConnections(); server.close(); await rm(root, { recursive: true, force: true }) } }
}

test('a trial that writes to its stand-in is repeated on what its first run was answered, so each run starts from the same data', async () => {
  const same = await writingDsh(['/read/1'])
  const other = await writingDsh(['/read/1', '/other/1', '/read/1'])
  try {
    const r = await same.trial()
    assert.equal(r.ok, true, trialText(r))
    assert.deepEqual(r.passes, { of: 3, passed: 3 })
    assert.equal(same.writes(), 1, 'the stand-in was written to once')
    // A run that fails the check on the same answers is still a pass that did not repeat.
    const wrong = await same.trial({ expectText: '12 unread' })
    assert.equal(wrong.ok, false, 'a first run on data another trial changed fails as it is')
    assert.deepEqual(wrong.passes, { of: 3, passed: 0 })
    // One that asks for what the first run did not, and passes, passes.
    assert.deepEqual((await other.trial()).passes, { of: 3, passed: 3 })
  } finally { await same.close(); await other.close() }
})

test('which repeats are answered from the recording', async () => {
  const { repeatsFromRecording } = await import('../lib/rerun.js')
  const e = (method, type = 'application/json') => ({ method, url: '/', answerHeaders: { 'content-type': type } })
  assert.equal(repeatsFromRecording([]), false)
  assert.equal(repeatsFromRecording([e('GET'), e('HEAD')]), false, 'reads leave the stand-in as it was')
  assert.equal(repeatsFromRecording([e('GET'), e('POST')]), true)
  assert.equal(repeatsFromRecording([e('POST', 'text/event-stream')]), false, 'a stream is not kept')
})
