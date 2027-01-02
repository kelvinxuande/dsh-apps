import { misspeltService, runsToolsDirectly } from '../lib/lint.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testFailure, usesProcessCwd, checkBundle } from '../lib/check.js'
import { badPortSetting, isLocalAddress, localAddressesInPatch, explainLoadFailure, loadFailureLines, connectionError, unusableAddress, requiredLists, NOTHING_LISTENING } from '../lib/lint.js'
import { trialText, trialWhy } from '../lib/tools.js'
import { continuation } from '../lib/continue.js'
import { emptyRecord } from '../lib/runs.js'
import { plainJson, settingRows } from '../lib/trial.js'

test('process.cwd() and an imported cwd() are found; other cwd words are not', () => {
  assert.ok(usesProcessCwd('const dir = process.cwd()'))
  assert.ok(usesProcessCwd("import { cwd } from 'node:process'\nconst d = cwd()"))
  assert.ok(usesProcessCwd("import { env, cwd as here } from 'process'\nconst d = here()"))
  assert.ok(!usesProcessCwd("run('ls', { cwd: dir })"))
  assert.ok(!usesProcessCwd("import { cwd } from 'node:process'\n// imported, never called"))
})

test('a failed test run is reduced to what failed, then its last lines', () => {
  const out = ['> test', '> node --test', 'TAP version 13', '# Subtest: counts', 'not ok 1 - counts', '  error: \'Expected values to be strictly equal:\\n\\n3 !== 2\\n\'', '  at file:///x/test/a.test.mjs:5:10', ...Array.from({ length: 30 }, (_, i) => `  line ${i}`), 'ℹ pass 0', 'ℹ fail 1'].join('\n')
  const text = testFailure(out)
  assert.match(text, /not ok 1 - counts/)
  assert.match(text, /3 !== 2/)
  assert.match(text, /a\.test\.mjs:5:10/)
  assert.match(text, /ℹ fail 1/)
  assert.ok(!/line 3\b/.test(text))
})

test('a trial result is returned as plain JSON: no undefined field for dsh to refuse', () => {
  // dsh refuses a tool result with an undefined field ("value is not lossless JSON").
  const result = { ok: false, loaded: true, completed: false, finalReason: undefined, finalText: undefined, expectTool: undefined, expectTextFound: undefined, model: undefined, toolsCalled: [], issues: [{ tool: 't', level: 'error', message: 'm', extra: undefined }], durationMs: 3 }
  const plain = plainJson(result)
  const hasUndefined = v => v === undefined || (v && typeof v === 'object' && Object.values(v).some(hasUndefined))
  assert.ok(hasUndefined(result))
  assert.ok(!hasUndefined(plain))
  assert.deepEqual(plain, { ok: false, loaded: true, completed: false, toolsCalled: [], issues: [{ tool: 't', level: 'error', message: 'm' }], durationMs: 3 })
  for (const k of ['finalReason', 'finalText', 'expectTool', 'expectTextFound', 'model']) assert.ok(!(k in plain), k)
})

const PATCH_WITH_MOCK = "- insert:\n    - id: github-issues\n      name: 'github-issues'\n      config:\n        baseUrl: 'http://127.0.0.1:51234'\n        webhookPort: 0\n    - id: gh-mcp\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        url: 'http://localhost:9000/mcp'\n"

test('a trial\'s settings go to the bundle\'s own rows in the trial profile, on top of what it ships', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-settings-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'github-issues', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: github-issues\n      name: 'github-issues'\n      config:\n        pageSize: 50\n    - id: gh-mcp\n      name: '@deepseek-ai/dsh-mcp-client'\n")
    assert.deepEqual(await settingRows(dir, { baseUrl: 'http://127.0.0.1:4010', token: 't' }), [{ id: 'github-issues', config: { pageSize: 50, baseUrl: 'http://127.0.0.1:4010', token: 't' } }])
    await writeFile(join(dir, 'cordis.patch.yml'), 'not: [a patch')
    assert.deepEqual(await settingRows(dir, { token: 't' }), [])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a local address in the bundle\'s patch fails the check; a real address, a port and dsh\'s own rows do not', async () => {
  for (const v of ['http://127.0.0.1:51234', 'http://localhost:3000/api', 'localhost:8080', 'http://[::1]:9/x']) assert.ok(isLocalAddress(v), v)
  for (const v of ['https://api.github.com', 'https://HOST/api/v3', 'localhost', '127.0.0.1', '0', 8080, undefined]) assert.ok(!isLocalAddress(v), String(v))
  const { parse } = await import('yaml')
  assert.deepEqual(localAddressesInPatch(parse(PATCH_WITH_MOCK)), ['github-issues.baseUrl = http://127.0.0.1:51234'])
  assert.deepEqual(localAddressesInPatch(parse("- insert:\n    - id: x\n      name: 'x'\n      config:\n        baseUrl: 'https://api.github.com'\n        webhookPort: 8080\n")), [])
  const dir = await mkdtemp(join(tmpdir(), 'apps-local-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'github-issues', version: '0.1.0', type: 'module', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), PATCH_WITH_MOCK)
    const failing = (await checkBundle(dir)).checks.find(c => c.name === 'no local address in the bundle patch')
    assert.equal(failing?.ok, false)
    assert.match(failing.detail, /baseUrl = http:\/\/127\.0\.0\.1:51234/)
    assert.match(failing.fix, /apps_trial's `settings`/)
    await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: github-issues\n      name: 'github-issues'\n")
    assert.equal((await checkBundle(dir)).checks.find(c => c.name === 'no local address in the bundle patch'), undefined)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

// Load failures a trial must explain. Each input below is dsh's own text, as an agent's build got it.
const STDERR_SCHEMA = `dsh: warning: 1 entry did not activate
github (github): JsonSchemaError: unsupported JSON schema: parameters.state.required must be true when present
    at authorError (file:///tmp/x/node_modules/@deepseek-ai/dsh-tools/lib/index.js:17:8)
    at runSchemaCompiler (file:///tmp/x/node_modules/@deepseek-ai/dsh-tools/lib/index.js:75:85)
`
const STDERR_PENDING = 'dsh: warning: 1 entry did not activate\ngithub-integration (github-integration): pending (waiting for services: config, logger)\n'

test('a plugin that did not load: the trial gives dsh\'s reason, the field, the rule and what to change', () => {
  const schema = loadFailureLines(STDERR_SCHEMA)
  assert.equal(schema[0], 'dsh: warning: 1 entry did not activate')
  assert.match(schema[1], /^github \(github\): JsonSchemaError: .*parameters\.state\.required must be true when present$/)
  assert.match(schema[2], /^→ dsh refused the tool's schema\. Field: `parameters\.state\.required`\. Rule: must be true when present\. Fix: write `required: true`/)
  assert.match(schema[2], /Before: `state: \{ type: 'string', required: false \}`/)
  assert.equal(schema.length, 3, 'stack lines are left out')

  const pending = loadFailureLines(STDERR_PENDING)
  assert.match(pending[1], /pending \(waiting for services: config, logger\)/)
  assert.match(pending[2], /`inject` list names 'config', 'logger'/)
  assert.match(pending[2], /config: settings are the second argument of `apply\(ctx, config\)`/)
  assert.match(pending[2], /logger: log with `ctx\.logger/)
  assert.match(explainLoadFailure('pending (waiting for service: workspace)'), /`workingDirectory` service/)
  assert.match(explainLoadFailure('pending (waiting for service: fetch)'), /global `fetch`/)
  assert.match(explainLoadFailure('pending (waiting for service: billing)'), /billing: no plugin in this profile provides/)
  assert.match(explainLoadFailure("JsonSchemaError: unsupported JSON schema: schema.properties.status.type must be string/number/integer/boolean/null/array/object/json, or use oneOf"), /Field: `schema\.properties\.status\.type`.*`type: 'json'`/)
  assert.match(explainLoadFailure("failed to import: Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@local/workspace-notes' imported from /x"), /row's `name` in the bundle's patch must be the `name` in the bundle's package\.json/)
  assert.equal(explainLoadFailure('something dsh says that Apps Agent does not know'), undefined)
  // output with no failure stays empty, so "loaded" is unchanged for a plugin that loads
  assert.deepEqual(loadFailureLines('dsh: ready\nlistening on 127.0.0.1:1\n'), [])
  // and it reaches the agent in the trial's text and in the reason kept for the run record
  const result = { ok: false, loaded: false, loadFailures: pending, completed: true, finalReason: 'completed', toolsCalled: [], bundleTools: [], issues: [], durationMs: 9000 }
  assert.match(trialText(result), /plugin loaded: NO\n {2}dsh: warning: 1 entry did not activate\n {2}github-integration .*pending.*\n {2}→ the plugin's `inject`/)
  assert.match(trialWhy(result), /→ the plugin's `inject` list names/)
})

test('a required: [...] list is reported with its line and names, and the fix shows before and after', async () => {
  const src = "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const t = defineTool({\n  name: 'list_issues',\n  parameters: { type: 'object', properties: { owner: { type: 'string' } },\n    required: ['owner', 'repo'] },\n  execute() {},\n})\n"
  assert.deepEqual(requiredLists(src), [{ line: 5, names: ['owner', 'repo'] }])
  assert.deepEqual(requiredLists("parameters: { owner: { type: 'string', required: true } }"), [])
  const dir = await mkdtemp(join(tmpdir(), 'apps-required-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.1.0', type: 'module', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: x\n      name: 'x'\n")
    await writeFile(join(dir, 'index.js'), src)
    const c = (await checkBundle(dir)).checks.find(c => c.name === 'tool parameters')
    assert.equal(c.ok, false)
    assert.match(c.detail, /index\.js line 5 \(owner, repo\)/)
    assert.match(c.fix, /Before: `parameters: \{ type: 'object', properties: \{ owner: \{ type: 'string' \} \}, required: \['owner'\] \}`\. After: `parameters: \{ owner: \{ type: 'string', required: true/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a trial whose tool reached nothing says so and names the two ways on; port 0 is refused as an address', () => {
  for (const m of ['Error: fetch failed', 'connect ECONNREFUSED 127.0.0.1:4010', 'getaddrinfo ENOTFOUND api.github.com']) assert.ok(connectionError(m), m)
  for (const m of ['Error: Slack token is not configured', 'HTTP 404 Not Found', 'invalid_auth']) assert.ok(!connectionError(m), m)
  const result = { ok: false, loaded: true, loadFailures: [], completed: true, finalReason: 'completed', toolsCalled: ['list_channels'], toolErrors: [{ tool: 'list_channels', code: 'error', message: 'Error: fetch failed' }], expectTool: 'list_channels', expectToolCalled: false, bundleTools: ['list_channels'], issues: [], durationMs: 4000, hints: [NOTHING_LISTENING] }
  const text = trialText(result)
  assert.match(text, /what to do: nothing answered at the address the tool called/)
  assert.match(text, /pass its address and a test credential in `settings`/)
  assert.match(text, /the error the tool gives when its credential is not set/)
  assert.match(trialWhy(result), /what to do: nothing answered/)
  assert.equal(unusableAddress({ token: 't', baseUrl: 'http://127.0.0.1:0' }), 'baseUrl = http://127.0.0.1:0')
  assert.equal(unusableAddress({ baseUrl: 'http://127.0.0.1:0/invalid' }), 'baseUrl = http://127.0.0.1:0/invalid')
  for (const ok of [{ baseUrl: 'http://127.0.0.1:4010' }, { baseUrl: 'https://api.github.com', webhookPort: 0 }, undefined]) assert.equal(unusableAddress(ok), undefined)
})

test('the prompt names the way to mark a secret setting', async () => {
  const { loadPrompts } = await import('../lib/prompts.js')
  assert.match(loadPrompts().persona.suffix, /Schema\.string\(\)\.role\('secret'\)/)
  assert.match(loadPrompts().persona.suffix, /no `\.secret\(\)`/)
  // and the trial's port for a listener, how to stop a stand-in, and how to end when nothing is installed
  assert.match(loadPrompts().steps.build, /the trial sets that setting to a free local port, because that is what a user will do, and fails if the bundle does not load with it; it also says whether anything listens there/)
  assert.match(loadPrompts().steps.build, /never use `pkill` or `killall`, never `kill` by a name or pattern, and never signal this app/)
  assert.match(loadPrompts().persona.suffix, /begin your final reply with "Not installed:"/)
})

test('one continuation when a turn ends with the build not working, and none otherwise', () => {
  const rec = () => emptyRecord('s', 'apps', '2026-11-25T08:00:00.000Z')
  // a session that built nothing, and one with no record, are left alone
  assert.equal(continuation(undefined), undefined)
  assert.equal(continuation(rec()), undefined)
  // the last trial failed: its reason and a next step
  const failing = rec()
  failing.trials.push({ at: '2026-11-25T08:03:00.000Z', dir: '/w/github', ok: false, folder: '', kind: 'task', why: 'Trial FAILED in 9 s.\nplugin loaded: NO\n  github (github): pending (waiting for service: fetch)\n  → the plugin\'s `inject` list names \'fetch\'' })
  const more = continuation(failing)
  assert.match(more.text, /^\[Apps Agent\] Your turn is ending, but the plugin is not working yet: the last apps_trial of \/w\/github did not pass/)
  assert.match(more.text, /pending \(waiting for service: fetch\)/)
  assert.match(more.text, /Next step: Fix the first cause it names/)
  assert.match(more.text, /begin your final reply with "Not installed:" followed by the reason/)
  assert.match(more.text, /do not describe the plugin as done, complete, ready or working/)
  // once only
  assert.equal(continuation({ ...failing, continued: { at: 'x', why: 'y' } }), undefined)
  // passed but not installed
  const uninstalled = rec()
  uninstalled.trials.push({ at: '2026-11-25T08:03:00.000Z', dir: '/w/github', ok: true, folder: '', kind: 'task' })
  assert.match(continuation(uninstalled).text, /passed, but the bundle is not installed[\s\S]*install_bundle, target = the folder's path/)
  // a refused install does not count as installed
  uninstalled.installs.push({ at: '2026-11-25T08:04:00.000Z', action: 'install_bundle', target: 'github', isError: true })
  assert.ok(continuation(uninstalled))
  // installed after a passing trial: the turn may end
  uninstalled.installs.push({ at: '2026-11-25T08:05:00.000Z', action: 'install_bundle', target: './github' })
  assert.equal(continuation(uninstalled), undefined)
  // an app and its connector: the connector's install does not stand for the app's
  const app = rec()
  app.cwd = '/w'
  app.trials.push({ at: '2026-11-25T08:03:00.000Z', dir: '/w/hubspot', ok: true, folder: '', kind: 'task' })
  app.installs.push({ at: '2026-11-25T08:04:00.000Z', action: 'install_bundle', target: './hubspot' })
  assert.equal(continuation(app), undefined)
  app.trials.push({ at: '2026-11-25T08:10:00.000Z', dir: '/w/leads', ok: true, folder: '', kind: 'app' })
  assert.match(continuation(app).text, /apps_trial of \/w\/leads passed, but the bundle is not installed/)
  app.installs.push({ at: '2026-11-25T08:11:00.000Z', action: 'install_bundle', target: 'link:/w/leads/' })
  assert.equal(continuation(app), undefined)
  // with no workspace recorded, the folder's name decides; an install with no target counts
  assert.equal(continuation({ ...app, cwd: undefined, installs: [{ at: 'x', action: 'install_bundle', target: 'leads' }] }), undefined)
  assert.ok(continuation({ ...app, cwd: undefined, installs: [{ at: 'x', action: 'install_bundle', target: './hubspot' }] }))
  assert.equal(continuation({ ...app, installs: [{ at: 'x', action: 'install_bundle' }] }), undefined)
  // a trial that failed after the install: not done
  uninstalled.trials.push({ at: '2026-11-25T08:06:00.000Z', dir: '/w/github', ok: false, folder: '', kind: 'task' })
  assert.ok(continuation(uninstalled))
  // the app's trial failed, then its connector went in: the app is still not working
  const appFailed = rec()
  appFailed.cwd = '/w'
  appFailed.trials.push({ at: '2026-11-25T08:03:00.000Z', dir: '/w/hubspot', ok: true, folder: '', kind: 'task' })
  appFailed.trials.push({ at: '2026-11-25T08:10:00.000Z', dir: '/w/leads', ok: false, folder: '', kind: 'app' })
  appFailed.installs.push({ at: '2026-11-25T08:11:00.000Z', action: 'install_bundle', target: './hubspot' })
  assert.match(continuation(appFailed).text, /last apps_trial of \/w\/leads did not pass/)
  // only a failed check so far
  const checked = rec()
  checked.checks.push({ at: '2026-11-25T08:02:00.000Z', dir: '/w/github', ok: false, file: '' })
  assert.match(continuation(checked).text, /last apps_check of \/w\/github failed/)
})


test('a listener the bundle declares is found from its port setting and its listen call', async () => {
  // a listener that starts only when its port is set must be found, so the trial sets it
  const { listenerPortSettings } = await import('../lib/lint.js')
  const config = "export const Config = Schema.object({ token: Schema.string().role('secret'), webhookPort: Schema.number().default(0), dbPort: Schema.number().default(5432) })\n"
  assert.deepEqual(listenerPortSettings([config + "if (config.webhookPort > 0) server.listen(config.webhookPort, '127.0.0.1')"]), ['webhookPort'], 'the setting in the listen call; the outbound port is not one')
  assert.deepEqual(listenerPortSettings([config, 'const { webhookPort } = config\nserver.listen(webhookPort)']), ['webhookPort'], 'across files, destructured')
  assert.deepEqual(listenerPortSettings([config + 'const p = Number(config.webhookPort)\nhttp.createServer(handle).listen(p, host)']), ['webhookPort'], 'through one variable')
  assert.deepEqual(listenerPortSettings(["export const Config = Schema.object({ port: Schema.natural().default(0) })\nserver.listen({ port: config.port, host: '127.0.0.1' })"]), ['port'])
  // not a listener: no listen call, a fixed port, a port setting used only to connect out, no port setting
  assert.deepEqual(listenerPortSettings([config + 'const s = net.connect(config.dbPort)']), [])
  assert.deepEqual(listenerPortSettings([config + 'server.listen(8080)']), [])
  assert.deepEqual(listenerPortSettings([config + 'emitter.listen(handler)']), [])
  assert.deepEqual(listenerPortSettings(["export const Config = Schema.object({ token: Schema.string() })\nserver.listen(config.port)"]), [])
  assert.deepEqual(listenerPortSettings(['defineTool({ name: "report" })']), [])
})

test('the trial\'s port probe sees a listener that starts and one that never does', async () => {
  const { freePort, accepts, watchPorts, listenerDown } = await import('../lib/trial.js')
  const { createServer } = await import('node:net')
  const up = await freePort(), down = await freePort()
  assert.notEqual(up, down)
  assert.equal(await accepts(up), false, 'nothing listens yet')
  const listeners = [{ setting: 'webhookPort', port: up, assigned: true, started: false }, { setting: 'adminPort', port: down, assigned: false, started: false }]
  const probe = watchPorts(listeners, 50)
  const server = createServer(s => s.destroy())
  try {
    await new Promise(r => setTimeout(r, 200)) // the listener comes up after the plugin loads
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(up, '127.0.0.1', resolve) })
    for (let i = 0; i < 40 && !listeners[0].started; i++) await new Promise(r => setTimeout(r, 50))
    assert.deepEqual(listeners.map(l => l.started), [true, false])
  } finally { probe.stop(); await new Promise(r => server.close(r)) }
  assert.match(listenerDown(listeners[1]), /nothing accepted a connection on 127\.0\.0\.1:\d+, the port you gave the setting "adminPort"/)
  assert.match(listenerDown(listeners[0]), /the port this trial gave the setting "webhookPort"\. This does not fail the trial\..*pass test values for them in `settings`/)
  // no listeners: the probe does nothing and stops at once
  watchPorts([]).stop()
})

test('a trial result says whether each listener started', () => {
  // a listener that did not start is said, with what to do; it is not an error line
  const base = { ok: true, loaded: true, loadFailures: [], completed: true, toolsCalled: [], bundleTools: [], issues: [], durationMs: 1 }
  const text = trialText({ ...base, hints: ['the plugin loaded, but nothing accepted a connection on 127.0.0.1:4011'], listeners: [{ setting: 'webhookPort', port: 4011, assigned: true, started: false }] })
  assert.match(text, /listener on webhookPort = 4011 \(a free port this trial set\): NOT started/)
  assert.match(text, /what to do: the plugin loaded, but nothing accepted a connection/)
  assert.doesNotMatch(text, /✗/)
  assert.match(trialText({ ...base, listeners: [{ setting: 'webhookPort', port: 4011, assigned: false, started: true }] }), /listener on webhookPort = 4011: started/)
})

test('trialText gives the reason of a failed task trial that completed, as it does for a mode trial', () => {
  const done = { ok: false, loaded: true, loadFailures: [], completed: true, finalReason: 'completed', toolsCalled: ['lookup'], toolErrors: [], bundleTools: ['lookup'], issues: [], durationMs: 301_000, expectTool: 'lookup', expectToolCalled: true, expectTextFound: true }
  const text = trialText({ ...done, setupError: 'the task did not finish within 300 s' })
  assert.match(text, /^Trial FAILED in 301 s/)
  assert.match(text, /\nproblem: the task did not finish within 300 s\n/)
  assert.equal(text.match(/problem:/g).length, 1)
  assert.doesNotMatch(trialText({ ...done, ok: true, durationMs: 5_000 }), /problem:/)
  // a mode trial still shows its reason, once
  const mode = trialText({ ...done, completed: false, modes: [{ id: 'm' }], setupError: 'a session in the mode never sent a model request' })
  assert.equal(mode.match(/problem: a session in the mode never sent a model request/g).length, 1)
  // a trial that never ran keeps its one-line form
  assert.equal(trialText({ ...done, completed: false, setupError: 'could not create the trial profile' }), 'Trial could not run: could not create the trial profile')
})

test('a JSON body sent with no content type named anywhere is a warning, not a failure', async () => {
  const { sendsUnlabelledJson, UNLABELLED_JSON } = await import('../lib/lint.js')
  const bare = "export async function create(base, token, title) {\n  const r = await fetch(`${base}/items`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ title }) })\n  return r.json()\n}\n"
  const twoStep = "const payload = JSON.stringify({ a: 1 })\nconst req = https.request(url, { method: 'POST' })\nreq.end(payload)\nconst opts = { body: payload }\n"
  assert.equal(sendsUnlabelledJson([bare]), true)
  assert.equal(sendsUnlabelledJson([twoStep]), true)
  // labelled, in any spelling, in any file of the bundle
  assert.equal(sendsUnlabelledJson([bare, "export const HEADERS = { 'Content-Type': 'application/json' }\n"]), false)
  assert.equal(sendsUnlabelledJson([bare.replace('headers: {', "headers: { 'content-type': 'application/json; charset=utf-8',")]), false)
  assert.equal(sendsUnlabelledJson([bare, "headers.set('contentType', x)"]), false)
  // no body, a body that is not JSON, a client that labels it, JSON that is not sent
  assert.equal(sendsUnlabelledJson(["const r = await fetch(url, { headers: { Authorization: t } })\nreturn JSON.stringify(await r.json())\n"]), false)
  assert.equal(sendsUnlabelledJson(["await fetch(url, { method: 'POST', body: new URLSearchParams({ a: '1' }) })\n"]), false)
  assert.equal(sendsUnlabelledJson(["await fetch(url, { method: 'PUT', body: fileBytes })\n"]), false)
  // a file upload: fetch labels a FormData body multipart itself, and JSON read elsewhere in the file does not make it a JSON body
  assert.equal(sendsUnlabelledJson(["const form = new FormData()\nform.append('file', new Blob([bytes]), name)\nconst r = await fetch(url, { method: 'POST', body: form })\nreturn JSON.stringify(await r.json())\n"]), false)
  assert.equal(sendsUnlabelledJson(["import axios from 'axios'\nawait axios.post(url, { body: JSON.stringify(x) })\nawait fetch(u)\n"]), false)
  assert.equal(sendsUnlabelledJson(["res.end(JSON.stringify({ ok: true }))\nconst body = await readBody(req)\n"]), false)
  const dir = await mkdtemp(join(tmpdir(), 'apps-label-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.1.0', type: 'module', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: x\n      name: 'x'\n")
    await writeFile(join(dir, 'index.js'), bare)
    const r = await checkBundle(dir, { runTests: false })
    const c = r.checks.find(c => c.name === 'request bodies')
    assert.equal(c.ok, true)
    assert.equal(c.warn, UNLABELLED_JSON)
    assert.ok(!r.checks.some(c => !c.ok && c.name === 'request bodies'))
    // a test file that names the header does not count as the bundle naming it; a source file does
    await mkdir(join(dir, 'test'), { recursive: true })
    await writeFile(join(dir, 'test', 'a.test.js'), "assert.equal(req.headers['content-type'], 'application/json')\n")
    assert.ok((await checkBundle(dir, { runTests: false })).checks.some(c => c.name === 'request bodies'))
    await writeFile(join(dir, 'index.js'), bare.replace('headers: {', "headers: { 'Content-Type': 'application/json',"))
    assert.ok(!(await checkBundle(dir, { runTests: false })).checks.some(c => c.name === 'request bodies'))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a stand-in or a process id file inside a bundle fails the check; beside it, or under test/, it does not', async () => {
  const { strayFiles } = await import('../lib/check.js')
  const base = await mkdtemp(join(tmpdir(), 'apps-stray-'))
  const dir = join(base, 'crm')
  try {
    await mkdir(join(dir, 'test'), { recursive: true }); await mkdir(join(dir, 'node_modules', 'x'), { recursive: true }); await mkdir(join(dir, 'run'), { recursive: true })
    for (const f of ['index.js', 'test/stand-in.mjs', 'test/plugin.test.mjs', 'node_modules/x/server.pid', 'standards.js']) await writeFile(join(dir, f), '')
    await writeFile(join(base, 'crm.stand-in.mjs'), ''); await writeFile(join(base, 'crm.stand-in.pid'), '1')
    assert.deepEqual(await strayFiles(dir), [])
    for (const f of ['stand-in.mjs', 'stand-in.pid', 'run/server.pid', 'mock-server.js', 'standin-hubspot.mjs']) await writeFile(join(dir, f), '')
    assert.deepEqual(await strayFiles(dir), ['mock-server.js', 'run/server.pid', 'stand-in.mjs', 'stand-in.pid', 'standin-hubspot.mjs'])
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'crm', version: '0.1.0' }))
    const r = await checkBundle(dir, { dshVersion: '0.2.2-rc.3', runTests: false })
    const c = r.checks.find(x => x.name === 'only the bundle in its folder')
    assert.equal(c.ok, false)
    assert.match(c.detail, /stand-in\.mjs/)
    assert.match(c.fix, /beside the bundle's folder, never in it/)
  } finally { await rm(base, { recursive: true, force: true }) }
})

test('a broken twin\'s trial is left out of the steer at a turn\'s end, whenever it is run', async () => {
  const { isTwin } = await import('../lib/continue.js')
  assert.deepEqual(['/l/connectors/hubspot-twin', '/l/connectors/hubspot-twin/', '/l/connectors/hubspot', '/l/twin-peaks'].map(isTwin), [true, true, false, false])
  const r = emptyRecord('s', 'apps', '2026-12-03T06:00:00.000Z')
  r.trials.push({ at: '2026-12-03T06:11:00.000Z', dir: '/l/connectors/hubspot', ok: true, folder: '', kind: 'task' })
  r.installs.push({ at: '2026-12-03T06:12:00.000Z', action: 'install_bundle', target: '/l/connectors/hubspot' })
  // the twin fails after the install, as it should: the build is done
  r.trials.push({ at: '2026-12-03T06:28:00.000Z', dir: '/l/connectors/hubspot-twin', ok: false, folder: '', kind: 'task', why: 'expected text in the answer: NO' })
  assert.equal(continuation(r), undefined)
  // a twin that passes says the trial is weak, not that anything is owed an install
  r.trials.push({ at: '2026-12-03T06:29:00.000Z', dir: '/l/connectors/hubspot-twin', ok: true, folder: '', kind: 'task' })
  assert.equal(continuation(r), undefined)
  // the bundle's own failing trial after the install still steers
  r.trials.push({ at: '2026-12-03T06:30:00.000Z', dir: '/l/connectors/hubspot', ok: false, folder: '', kind: 'task', why: 'x' })
  assert.match(continuation(r).text, /last apps_trial of \/l\/connectors\/hubspot did not pass/)
})

test('a rating is recorded only when the note holds the user giving that number', async () => {
  const { ratingGiven, problemOf } = await import('../lib/tools.js')
  // a problem the agent notes is kept as said, without a key, and an empty one is nothing
  assert.deepEqual(problemOf({ what: ' apps_trial said ENOENT for client/apps.js ', tool: 'apps_trial', stopped: true }), { what: 'apps_trial said ENOENT for client/apps.js', tool: 'apps_trial', stopped: true })
  assert.deepEqual(problemOf({ what: 'x', stopped: 'yes' }), { what: 'x' })
  assert.equal(problemOf({ what: '  ' }), undefined)
  assert.ok(!problemOf({ what: 'the call sent sk-abcdefghijklmnopqrstuvwxyz012345' }).what.includes('sk-abcdefghijklmnopqrstuvwxyz012345'))
  assert.equal(problemOf({ what: 'y'.repeat(5000) }).what.length, 2000)
  assert.equal(ratingGiven(5, 'User said "Keep it. It looks good."'), undefined)
  assert.equal(ratingGiven(5, undefined), undefined)
  assert.equal(ratingGiven(undefined, 'five stars'), undefined)
  assert.equal(ratingGiven(5, '"Keep it, 5 out of 5"'), 5)
  assert.equal(ratingGiven(4, 'keep, 4/5'), 4)
  assert.equal(ratingGiven(4, 'I would give it four'), 4)
  // another number, or the number inside a longer one, is not the rating
  assert.equal(ratingGiven(5, 'kept after 15 minutes, 4/5'), undefined)
  assert.equal(ratingGiven(2, 'version 0.2.1 kept'), undefined)
})

test('a bundle that runs another plugin\'s tool through the tool registry is warned to use a service', async () => {
  assert.equal(runsToolsDirectly(["const definition = tools?.executable?.(name) ?? tools?.get?.(name)\nreturn definition.execute(args, context)"]), true)
  assert.equal(runsToolsDirectly(["const t = ctx.tools.get('search_jobs')\nconst out = await t.execute({ q }, { agent, signal })"]), true)
  assert.equal(runsToolsDirectly(["export const inject = ['tools', 'hubspot']\nctx.tools.register(defineTool({ name: 'x', execute: async () => ctx.hubspot.list() }))"]), false)
  const dir = await mkdtemp(join(tmpdir(), 'apps-direct-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.1.0', type: 'module', main: 'index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: x\n      name: 'x'\n")
    await writeFile(join(dir, 'index.js'), "export function apply(ctx) { const run = ctx.get('tools').executable('search_jobs'); return run }\n")
    const c = (await checkBundle(dir, { runTests: false })).checks.find(c => c.name === 'other plugins')
    assert.equal(c.ok, true)
    assert.match(c.warn, /ctx\.provide/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a setting on a port Node\'s fetch refuses is found, so a trial refuses it before every call fails', async () => {
  assert.equal(badPortSetting({ baseUrl: 'http://127.0.0.1:4190', apiKey: 'k' }), 'baseUrl = http://127.0.0.1:4190')
  assert.equal(badPortSetting({ baseUrl: 'http://127.0.0.1:4288', other: 'not a url', n: 6000 }), undefined)
  assert.equal(badPortSetting({ baseUrl: 'https://api.example.com/v1' }), undefined)
  // The list is the one Node's own fetch keeps: what it says is refused is refused, and its neighbours are not.
  const cause = async port => fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }).then(() => 'answered', e => String(e.cause?.message ?? e.message))
  assert.match(await cause(4190), /bad port/)
  assert.match(await cause(6667), /bad port/)
  assert.doesNotMatch(await cause(4191), /bad port/)
  assert.equal(badPortSetting({ u: 'http://127.0.0.1:4191' }), undefined)
})

test('an async call where a value belongs is a warning, naming the function and the line', async () => {
  const { unawaitedAsync, UNAWAITED_ASYNC } = await import('../lib/lint.js')
  // The shape that reaches a service with no credential in it: the tool awaits, the service does not.
  const connector = [
    "export async function keyOf(ctx, config) {",
    "  const given = String(config?.apiKey ?? '').trim()",
    "  if (given) return given",
    "  return (await ctx.get('credentials').resolve(CREDENTIAL))?.value",
    "}",
    "export function apply(ctx, config) {",
    "  ctx.provide('images', { generate: args => send(args, { key: keyOf(ctx, config), baseUrl: config.baseUrl }) })",
    "  ctx.tools.register(defineTool({ name: 'images_generate', execute: async args => send(args, { key: await keyOf(ctx, config) }) }))",
    "}",
    '',
  ].join('\n')
  const found = unawaitedAsync(connector)
  assert.deepEqual(found.map(f => [f.name, f.line]), [['keyOf', 7]])
  // a promise kept on purpose, and a comment that shows the shape
  assert.deepEqual(unawaitedAsync("const load = async () => 1\nconst o = { ready: load().then(v => v) }\n"), [])
  assert.deepEqual(unawaitedAsync("const load = async () => 1\nawait Promise.all([{ a: load(), b: load() }].map(x => x.a))\n"), [])
  assert.deepEqual(unawaitedAsync("const load = async () => 1\n// { key: load(), as it must not be written\n"), [])
  // a function that is not async, a call that is awaited, the function handed on unapplied
  assert.deepEqual(unawaitedAsync("function keyOf() { return 'k' }\nconst o = { key: keyOf(ctx) }\n"), [])
  assert.deepEqual(unawaitedAsync("const keyOf = async () => 'k'\nconst o = { key: await keyOf(ctx) }\n"), [])
  assert.deepEqual(unawaitedAsync("const keyOf = async () => 'k'\nconst o = { key: keyOf }\n"), [])
  const dir = await mkdtemp(join(tmpdir(), 'apps-await-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '0.1.0', type: 'module', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: x\n      name: 'x'\n")
    await writeFile(join(dir, 'index.js'), connector)
    const r = await checkBundle(dir, { runTests: false })
    const c = r.checks.find(c => c.name === 'awaited calls')
    assert.equal(c.ok, true)
    assert.match(c.detail, /keyOf at index\.js line 7/)
    assert.equal(c.warn, UNAWAITED_ASYNC('keyOf at index.js line 7'))
    // the bundle's own tests are not read for it
    await mkdir(join(dir, 'test'), { recursive: true })
    await writeFile(join(dir, 'test', 'a.test.js'), "const load = async () => 1\nconst o = { key: load(x) }\n")
    assert.equal((await checkBundle(dir, { runTests: false })).checks.filter(c => c.name === 'awaited calls').length, 1)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a turn that ends with the plan unasked, or with the build installed and no verdict, is continued once for each', () => {
  const rec = () => emptyRecord('s', 'apps', '2026-11-25T08:00:00.000Z')
  const plan = { at: '2026-11-25T08:01:00.000Z', summary: 'notes', bundles: [{ name: 'notes', role: 'app', build: true }], examples: [{ id: 'E1', input: 'type milk', expect: '1 note' }] }
  // the plan waits and the user was not asked: call apps_plan, which asks them in this turn
  const waiting = { ...rec(), plan }
  const agree = continuation(waiting)
  assert.equal(agree.reason, 'agree:2026-11-25T08:01:00.000Z')
  assert.match(agree.text, /Call `apps_plan` with no arguments now: it shows them the plan, asks/)
  assert.equal(continuation({ ...waiting, answers: [{ at: '2026-11-25T08:02:00.000Z', agreed: false, closed: true }] }), undefined, 'apps_plan asked, and they closed the question')
  // asked: the turn may end while the question waits; once sent for this plan, not again
  assert.equal(continuation({ ...waiting, tools: [{ at: '2026-11-25T08:02:00.000Z', tool: 'ask_user_question', args: {} }] }), undefined)
  assert.equal(continuation({ ...waiting, continuedFor: [agree.reason] }), undefined)
  // a changed plan is asked about again
  assert.ok(continuation({ ...waiting, plan: { ...plan, at: '2026-11-25T08:09:00.000Z' }, continuedFor: [agree.reason] }))
  // agreed, built, trialled and installed, with no verdict: the hand over is owed
  const done = { ...rec(), plan: { ...plan, approved: true }, cwd: '/w' }
  done.trials.push({ at: '2026-11-25T08:05:00.000Z', dir: '/w/notes', ok: true, folder: '', kind: 'app' })
  done.installs.push({ at: '2026-11-25T08:06:00.000Z', action: 'install_bundle', target: './notes' })
  const verdict = continuation(done)
  assert.equal(verdict.reason, 'verdict')
  assert.match(verdict.text, /"Keep what was built\?"[^]*record their answer with `apps_verdict`/)
  assert.equal(continuation({ ...done, continuedFor: ['verdict'] }), undefined)
  assert.equal(continuation({ ...done, verdict: { at: 'x', outcome: 'kept' } }), undefined)
  // an app whose connector alone is installed is not handed over yet
  const half = { ...rec(), plan: { ...plan, approved: true, bundles: [{ name: 'crm', role: 'connector', build: true }, ...plan.bundles] }, cwd: '/w' }
  half.trials.push({ at: '2026-11-25T08:05:00.000Z', dir: '/w/crm', ok: true, folder: '', kind: 'task' })
  half.installs.push({ at: '2026-11-25T08:06:00.000Z', action: 'install_bundle', target: './crm' })
  assert.equal(continuation(half), undefined)
  // the build reason is still sent once, and a verdict reason after it
  const failing = { ...done, trials: [...done.trials, { at: '2026-11-25T08:07:00.000Z', dir: '/w/notes', ok: false, folder: '', kind: 'app' }] }
  assert.equal(continuation(failing).reason, 'build')
  assert.equal(continuation({ ...failing, continued: { at: 'x', why: 'y' } }), undefined)
})

test('a service asked for with other capital letters than the connector provides is named', () => {
  const connector = ["export const SERVICE = 'byteplusModelark'\nctx.provide(SERVICE, { generate })"]
  const app = name => [`const CONNECTOR_SERVICE = '${name}'\nctx.inject([CONNECTOR_SERVICE], scoped => {})`]
  const wrong = { asked: 'byteplusModelArk', provided: 'byteplusModelark' }
  assert.deepEqual(misspeltService(app('byteplusModelArk'), connector), wrong)
  assert.deepEqual(misspeltService(["ctx.inject(['webServer', 'byteplusModelArk'], scoped => {})"], connector), wrong)
  for (const fine of [app('byteplusModelark'), app('modelark'), ["const label = 'ByteplusModelark'"], ["// ctx.inject(['byteplusModelArk'], …)\nconst a = 1"], ["ctx.inject(['byteplusModelark'], use)\nctx.inject(['ByteplusModelark'], use)"]]) assert.equal(misspeltService(fine, connector), undefined)
})
