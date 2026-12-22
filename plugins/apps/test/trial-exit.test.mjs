// A trial whose task ended but whose process stays up is stopped after a short grace and
// fails with a reason. The stand-ins below are made-up programs, not benchmark plugins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../lib/check.js'
import { TASK_ENDED, EXIT_GRACE_MS, LEFT_OPEN_HINT, leftOpenProblem } from '../lib/trial.js'
import { trialText } from '../lib/tools.js'

const FINAL = '{"type":"final","sessionId":"s","reason":{"kind":"completed"},"text":"done"}'
async function program(body) {
  const dir = await mkdtemp(join(tmpdir(), 'apps-exit-'))
  const file = join(dir, 'p.mjs')
  await writeFile(file, body)
  return { dir, file }
}
const settle = { when: TASK_ENDED, graceMs: 400 }

test('a process that ends its task and exits is not stopped', async () => {
  const p = await program(`console.log('{"type":"status"}'); console.log(${JSON.stringify(FINAL)})\n`)
  const r = await run(process.execPath, [p.file], { cwd: p.dir, timeoutMs: 10_000, settle })
  assert.equal(r.lingered, false); assert.equal(r.timedOut, false); assert.equal(r.code, 0)
  await rm(p.dir, { recursive: true, force: true })
})

test('a process kept up by an open server after its task ended is stopped after the grace, not the limit', async () => {
  const p = await program(`import { createServer } from 'node:http'\ncreateServer(() => {}).listen(0, '127.0.0.1', () => console.log(${JSON.stringify(FINAL)}))\n`)
  const t = Date.now()
  const r = await run(process.execPath, [p.file], { cwd: p.dir, timeoutMs: 20_000, settle })
  assert.equal(r.lingered, true); assert.equal(r.timedOut, false)
  assert.ok(Date.now() - t < 5_000, 'stopped long before the 20 s limit')
  assert.match(r.output, /"type":"final"/)
  await rm(p.dir, { recursive: true, force: true })
})

test('the same for a timer left running, and for a final line split across two writes', async () => {
  const p = await program(`setInterval(() => {}, 1000)\nconst f = ${JSON.stringify(FINAL)}\nprocess.stdout.write('{"type":"status"}\\n' + f.slice(0, 9)); setTimeout(() => process.stdout.write(f.slice(9) + '\\n'), 100)\n`)
  const r = await run(process.execPath, [p.file], { cwd: p.dir, timeoutMs: 20_000, settle })
  assert.equal(r.lingered, true)
  await rm(p.dir, { recursive: true, force: true })
})

test('a server closed, or unref-ed, before the task ends does not count', async () => {
  for (const how of ['s.close()', 's.unref()']) {
    const p = await program(`import { createServer } from 'node:http'\nconst s = createServer(() => {}).listen(0, '127.0.0.1', () => { ${how}; console.log(${JSON.stringify(FINAL)}) })\n`)
    const r = await run(process.execPath, [p.file], { cwd: p.dir, timeoutMs: 10_000, settle })
    assert.equal(r.lingered, false, how)
    await rm(p.dir, { recursive: true, force: true })
  }
})

test('a process that never ends its task still runs into the limit, and is not called left open', async () => {
  const p = await program(`setInterval(() => {}, 1000); console.log('{"type":"status"}')\n`)
  const r = await run(process.execPath, [p.file], { cwd: p.dir, timeoutMs: 700, settle })
  assert.equal(r.timedOut, true); assert.equal(r.lingered, false)
  await rm(p.dir, { recursive: true, force: true })
})

test('the final line is read as an event of its own, not inside another event\'s text, and only on stdout', async () => {
  assert.ok(TASK_ENDED.test(`{"type":"status"}\n${FINAL}\n`))
  assert.ok(TASK_ENDED.test(FINAL))
  assert.ok(!TASK_ENDED.test(JSON.stringify({ type: 'tool', text: FINAL })))
  const p = await program(`setTimeout(() => {}, 1500); console.error(${JSON.stringify(FINAL)})\n`)
  const r = await run(process.execPath, [p.file], { cwd: p.dir, timeoutMs: 10_000, settle })
  assert.equal(r.lingered, false)
  await rm(p.dir, { recursive: true, force: true })
})

test('without settle, run waits for the process to exit', async () => {
  const p = await program(`console.log(${JSON.stringify(FINAL)}); setTimeout(() => {}, 800)\n`)
  const r = await run(process.execPath, [p.file], { cwd: p.dir, timeoutMs: 10_000 })
  assert.equal(r.lingered, false); assert.equal(r.code, 0)
  await rm(p.dir, { recursive: true, force: true })
})

test('the trial text names the fault and what to do, and names no kind of plugin', () => {
  assert.equal(EXIT_GRACE_MS, 10_000)
  const r = { ok: false, loaded: true, loadFailures: [], completed: true, finalReason: 'completed', toolsCalled: ['lookup'], toolErrors: [], bundleTools: ['lookup'], issues: [], durationMs: 16_000, expectTool: 'lookup', expectToolCalled: true, expectTextFound: true, leftOpen: true, setupError: leftOpenProblem(EXIT_GRACE_MS), hints: [LEFT_OPEN_HINT] }
  const text = trialText(r)
  assert.match(text, /^Trial FAILED in 16 s/)
  assert.match(text, /problem: the task ended \(completed or with an error\) but something the plugin started was not closed when it unloaded \(the trial's process was still running 10 s after the task ended\)/)
  assert.doesNotMatch(leftOpenProblem(EXIT_GRACE_MS), /task completed but/)
  assert.match(text, /what to do: register the plugin's clean-up with `ctx\.effect\(/)
  assert.match(text, /close servers, timers and connections there/)
  assert.doesNotMatch(text, /webhook|github|slack/i)
})

test('a task that ended with an error and left the process up is stopped the same way', async () => {
  const ended = '{"type":"final","sessionId":"s","reason":{"kind":"error","error":{"message":"400 limit"}},"text":""}'
  assert.ok(TASK_ENDED.test(`{"type":"status"}\n${ended}\n`))
  const p = await program(`import { createServer } from 'node:http'\ncreateServer(() => {}).listen(0, '127.0.0.1', () => console.log(${JSON.stringify(ended)}))\n`)
  const r = await run(process.execPath, [p.file], { cwd: p.dir, timeoutMs: 20_000, settle })
  assert.equal(r.lingered, true)
  await rm(p.dir, { recursive: true, force: true })
})

test('a trial result shows the bundle fingerprint, which playbook entries cite as evidence', () => {
  const base = { ok: true, loaded: true, loadFailures: [], completed: true, finalReason: 'completed', toolsCalled: [], bundleTools: [], issues: [], durationMs: 1000 }
  assert.match(trialText({ ...base, fingerprint: '0123456789abcdef', evidence: '/h/dsh-apps/runs/s-1/trials/2' }), /evidence: \/h\/dsh-apps\/runs\/s-1\/trials\/2\nbundle fingerprint: 0123456789abcdef/)
  assert.doesNotMatch(trialText(base), /fingerprint/)
})
