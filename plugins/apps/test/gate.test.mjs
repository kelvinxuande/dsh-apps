import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installGate, localTarget, localFile, requiredTrialKind, bareName, killByName, keptPaths, keptShell, keptWrite, shellCommands, readsInstallation } from '../lib/gate.js'
import { bundleFingerprint } from '../lib/fingerprint.js'
import { emptyRecord, trialBar } from '../lib/runs.js'

async function workspace() {
  const cwd = await mkdtemp(join(tmpdir(), 'apps-gate-'))
  const dir = join(cwd, 'word-count')
  await mkdir(dir)
  await writeFile(join(dir, 'package.json'), '{"name":"word-count"}')
  await writeFile(join(dir, 'index.js'), 'export const v = 1\n')
  return { cwd, dir }
}
const install = target => ({ action: 'install_bundle', target })
const gate = (record, cwd, args) => installGate({ tool: 'plugin_manager', args, cwd, record, fingerprint: bundleFingerprint })

test('a local folder that never passed a trial is refused', async () => {
  const { cwd } = await workspace()
  const d = await gate(emptyRecord('s', 'apps'), cwd, install('./word-count'))
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /has not been trialled/)
})

test('a passing trial of the folder as it is now allows the install, by any spelling of the path', async () => {
  const { cwd, dir } = await workspace()
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir) })
  for (const target of ['./word-count', dir, `link:${dir}`]) assert.equal((await gate(r, cwd, install(target))).kind, 'allow', target)
})

test('a folder named from the home folder (~) or with a trailing slash is the same folder to the gate', async () => {
  const { cwd, dir } = await workspace()
  const home = process.env.HOME
  process.env.HOME = cwd
  try {
    assert.equal(localTarget('~/word-count', '/elsewhere'), dir)
    assert.equal(localTarget(`${dir}/`, '/elsewhere'), dir)
    assert.equal(localTarget(`${cwd}/x/../word-count`, '/elsewhere'), dir)
    const d = await gate(emptyRecord('s', 'apps'), '/elsewhere', install('~/word-count'))
    assert.equal(d.kind, 'deny', 'a ~ path is gated, not let through')
    assert.match(d.reason, /has not been trialled/)
  } finally { process.env.HOME = home }
})

test('a change after the passing trial needs a new trial', async () => {
  const { cwd, dir } = await workspace()
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir) })
  await writeFile(join(dir, 'index.js'), 'export const v = 2\n')
  const d = await gate(r, cwd, install('./word-count'))
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /changed after its last passing trial/)
})

test('a failed trial is named in the refusal', async () => {
  const { cwd, dir } = await workspace()
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: false, folder: '', kind: 'mode', fingerprint: await bundleFingerprint(dir) })
  assert.match((await gate(r, cwd, install('./word-count'))).reason, /last trial \(kind mode\) did not pass/)
})

test('other actions, dsh\'s own packages and other tools pass', async () => {
  const { cwd } = await workspace()
  const r = emptyRecord('s', 'apps')
  assert.equal((await gate(r, cwd, { action: 'list_plugins' })).kind, 'allow')
  assert.equal((await gate(r, cwd, install('@deepseek-ai/dsh-mcp-client@0.2.2'))).kind, 'allow')
  assert.equal((await installGate({ tool: 'bash', args: {}, cwd, record: r, fingerprint: bundleFingerprint })).kind, 'allow')
  assert.equal(localTarget('not-here', cwd), undefined)
})

test('the fingerprint ignores node_modules', async () => {
  const { dir } = await workspace()
  const before = await bundleFingerprint(dir)
  await mkdir(join(dir, 'node_modules', 'x'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'x', 'index.js'), 'changed')
  assert.equal(await bundleFingerprint(dir), before)
})

test('a mode bundle needs a passing mode trial; a passing boot trial does not unlock it', async () => {
  const { cwd, dir } = await workspace()
  await writeFile(join(dir, 'package.json'), '{"name":"word-count","dsh":{"bundle":{"patch":"./cordis.patch.yml"}}}')
  await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: preset-reviewer\n      name: '@deepseek-ai/dsh-agent-preset'\n      config: { id: reviewer }\n")
  assert.equal(await requiredTrialKind(dir), 'mode')
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: false, folder: '', kind: 'mode', fingerprint: fp })
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'boot', fingerprint: fp })
  const d = await gate(r, cwd, install('./word-count'))
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /adds an agent mode .*needs a passing trial of kind "mode"/)
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'mode', fingerprint: fp })
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
})

test('a bundle with tools needs a passing task trial', async () => {
  const { cwd, dir } = await workspace()
  await writeFile(join(dir, 'index.js'), "import { defineTool } from '@deepseek-ai/dsh-tools'\nexport const t = defineTool({ name: 'word_count', description: 'x', parameters: {}, execute() {} })\n")
  assert.equal(await requiredTrialKind(dir), 'task')
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'boot', fingerprint: fp })
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'deny')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: fp, toolsReturned: ['word_count'] })
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
})

test('a folder trialled as a mode stays one: stripping it until a boot trial passes does not unlock it', async () => {
  // Replacing the preset row with an empty one so a boot trial passes must not unlock a mode.
  const { cwd, dir } = await workspace()
  assert.equal(await requiredTrialKind(dir), undefined)
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: false, folder: '', kind: 'mode', fingerprint: 'earlier' })
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'boot', fingerprint: fp })
  const d = await gate(r, cwd, install('./word-count'))
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /trialled as one in this session/)
})

test('a passing trial that dropped a check earlier trials made does not unlock the install', async () => {
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: false, folder: '', kind: 'mode', fingerprint: fp, requireTools: ['read', 'glob', 'grep'], forbidTools: ['bash'] })
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'mode', fingerprint: fp, requireTools: ['read'], forbidTools: ['bash'] })
  const d = await gate(r, cwd, install('./word-count'))
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /stopped checking required tool glob, required tool grep/)
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'mode', fingerprint: fp, requireTools: ['read', 'glob', 'grep', 'read_image'], forbidTools: ['bash', 'edit'] })
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
})

test('a task trial that dropped expect_tool does not unlock the install', async () => {
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: false, folder: '', kind: 'task', fingerprint: fp, expectTool: 'word_count' })
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: fp })
  assert.match((await gate(r, cwd, install('./word-count'))).reason, /expect_tool word_count/)
})

test('a task trial that dropped expect_text does not unlock the install', async () => {
  // A broken twin can fail on its answer, then pass with expect_text left out.
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  const trial = (ok, more) => r.trials.push({ at: '', dir, ok, folder: '', kind: 'task', fingerprint: fp, expectTool: 'word_count', ...more })
  trial(false, { expectText: true })
  trial(true, {})
  const d = await gate(r, cwd, install('./word-count'))
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /stopped checking expect_text/)
  trial(true, { expectText: true })
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
  // a folder never trialled with expect_text is not held to one; another folder's trials do not count
  const never = emptyRecord('s', 'apps')
  never.trials.push({ at: '', dir: `${dir}-twin`, ok: false, folder: '', kind: 'task', fingerprint: fp, expectText: true })
  never.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: fp })
  assert.equal((await gate(never, cwd, install('./word-count'))).kind, 'allow')
  // a mode trial has no answer to check
  const mode = emptyRecord('s', 'apps')
  mode.trials.push({ at: '', dir, ok: false, folder: '', kind: 'task', fingerprint: 'older', expectText: true })
  mode.trials.push({ at: '', dir, ok: true, folder: '', kind: 'mode', fingerprint: fp })
  assert.equal((await installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: mode, fingerprint: bundleFingerprint, requiredKind: async () => 'mode' })).kind, 'allow')
})

test('apps_trial records what it checked: a blank expect_text, or one on a trial with no answer, is not a check', () => {
  assert.deepEqual(trialBar('task', { expect_tool: 'word_count', expect_text: '1482' }), { expectTool: 'word_count', expectText: true })
  for (const expect_text of [undefined, '', '  ']) assert.deepEqual(trialBar('task', { expect_text }), {})
  assert.deepEqual(trialBar('mode', { require_tools: ['read'], forbid_tools: ['bash'], expect_text: 'x' }), { requireTools: ['read'], forbidTools: ['bash'] })
  assert.deepEqual(trialBar('mode', { task: 'scan it', expect_tool: 'scan_page', expect_text: 'x' }), { expectTool: 'scan_page', expectText: true })
})

test('in a bundle with several tools, expect_text on one tool does not cover another that had it', async () => {
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  const go = declared => installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: r, fingerprint: bundleFingerprint, requiredKind: async () => 'task', declaredTools: async () => declared })
  const trial = (ok, tool, more) => r.trials.push({ at: '', dir, ok, folder: '', kind: 'task', fingerprint: fp, expectTool: tool, toolsReturned: [tool], ...more })
  trial(true, 'list_items', { expectText: true })
  trial(false, 'total_stock', { expectText: true })
  trial(true, 'total_stock', {})
  const d = await go(['list_items', 'total_stock'])
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /stopped checking expect_text .* for total_stock,/)
  // a tool since removed from the bundle is not asked for
  assert.equal((await go(['list_items'])).kind, 'allow')
  // one trial whose task uses both, with expect_text, covers both
  trial(true, 'list_items', { expectText: true, toolsReturned: ['list_items', 'mcp__shop__total_stock'] })
  assert.equal((await go(['list_items', 'total_stock'])).kind, 'allow')
})

test('a mode bundle that also defines tools needs them shown in a mode trial that ran a task', async () => {
  // a bundle that adds a mode does not load in a headless task trial (checked live), so the mode trial runs the task
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  const go = (declared = ['scan_page']) => installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: r, fingerprint: bundleFingerprint, requiredKind: async () => 'mode', declaredTools: async () => declared })
  const mode = more => r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'mode', fingerprint: fp, requireTools: ['scan_page'], forbidTools: ['bash'], ...more })
  mode({})
  const d = await go()
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /one has not returned a result.*: scan_page\..*kind "mode"/)
  // a mode bundle with no tools of its own is not asked for more
  assert.equal((await go([])).kind, 'allow')
  // a mode trial that ran a task but did not get the tool to return does not count; nor one of an older version
  mode({ expectTool: 'scan_page', expectText: true, toolsReturned: [], ok: false })
  mode({ expectTool: 'scan_page', expectText: true, toolsReturned: ['scan_page'], fingerprint: 'older' })
  assert.equal((await go()).kind, 'deny')
  // nor one that dropped expect_text after the failure
  mode({ expectTool: 'scan_page', toolsReturned: ['scan_page'] })
  assert.match((await go()).reason, /stopped checking expect_text .* for scan_page,/)
  mode({ expectTool: 'scan_page', expectText: true, toolsReturned: ['scan_page'] })
  assert.equal((await go()).kind, 'allow')
  // a plain mode trial is not held to the expect_tool a task-running one asked
  const plain = emptyRecord('s', 'apps')
  plain.trials.push({ at: '', dir, ok: false, folder: '', kind: 'mode', fingerprint: fp, expectTool: 'scan_page', toolsReturned: [] })
  plain.trials.push({ at: '', dir, ok: true, folder: '', kind: 'mode', fingerprint: fp })
  assert.equal((await installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: plain, fingerprint: bundleFingerprint, requiredKind: async () => 'mode', declaredTools: async () => [] })).kind, 'allow')
})

test('a local file is refused: a packed copy of a bundle is tied to no trial', async () => {
  const { cwd, dir } = await workspace()
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir) })
  await writeFile(join(cwd, 'word-count-1.0.0.tgz'), 'not really a tarball')
  for (const t of ['./word-count-1.0.0.tgz', 'word-count-1.0.0.tgz', join(cwd, 'word-count-1.0.0.tgz'), 'file:./word-count-1.0.0.tgz']) {
    const d = await gate(r, cwd, install(t))
    assert.equal(d.kind, 'deny', t)
    assert.match(d.reason, /is a file, not a bundle folder/)
  }
  // remote sources and names that are not files here are not this rule's business
  for (const t of ['https://example.com/x.tgz', 'npm:left-pad', './missing.tgz', './word-count']) assert.equal(localFile(t, cwd), undefined, t)
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
})

test('a bare name is refused whether or not a folder has it: plugin_manager would ask the public registry', async () => {
  // a bare name is looked up in the public registry, which can hold an unrelated package
  const { cwd, dir } = await workspace()
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir) })
  const here = await gate(r, cwd, install('word-count'))
  assert.equal(here.kind, 'deny')
  assert.match(here.reason, /bare name/)
  assert.ok(here.reason.includes(`target "${dir}"`), 'the refusal names the folder to install instead')
  const nowhere = await gate(r, cwd, install('github-issues'))
  assert.equal(nowhere.kind, 'deny')
  assert.match(nowhere.reason, /no folder of that name/)
  assert.match(nowhere.reason, /\.\/github-issues/)
  for (const t of ['github-issues@1.1.3', '@someone/github-issues']) assert.equal((await gate(r, cwd, install(t))).kind, 'deny', t)
  // the folder by its path still installs; dsh's own packages and explicit sources are not bare names
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
  for (const t of ['@deepseek-ai/dsh-mcp-client@0.2.2', './word-count', '/abs/word-count', 'link:/abs/x', 'https://example.com/x.tgz', 'x/x-0.1.0.tgz']) assert.equal(bareName(t), undefined, t)
  // with no run record the rule is the same: only Apps Agent's agents reach the gate
  assert.equal((await gate(undefined, cwd, install('github-issues'))).kind, 'deny')
})

test('every declared tool must have returned a result in a passing trial of the bundle as it is', async () => {
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const four = async () => ['list_channels', 'post_message', 'get_history', 'add_reaction']
  const go = r => installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: r, fingerprint: bundleFingerprint, requiredKind: async () => 'task', declaredTools: four })
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: fp, toolsReturned: ['add_reaction'] })
  const one = await go(r)
  assert.equal(one.kind, 'deny')
  assert.match(one.reason, /has 4 tools, and 3 have not returned a result in a passing trial.*: list_channels, post_message, get_history\./)
  // a failed trial that happened to call a tool does not count; nor does a passing trial of an older version
  r.trials.push({ at: '', dir, ok: false, folder: '', kind: 'task', fingerprint: fp, toolsReturned: ['get_history'] })
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: 'older', toolsReturned: ['post_message'] })
  assert.match((await go(r)).reason, /3 have not returned/)
  // passing trials add up
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: fp, toolsReturned: ['list_channels', 'post_message'] })
  assert.match((await go(r)).reason, /one has not returned a result.*: get_history\./)
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: fp, toolsReturned: ['mcp__slack__get_history'] })
  assert.equal((await go(r)).kind, 'allow')
  // a single-tool bundle needs nothing more than its one passing trial; a task trial that notes no tool shows none
  const single = emptyRecord('s', 'apps')
  single.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: fp, toolsReturned: ['word_count'] })
  assert.equal((await installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: single, fingerprint: bundleFingerprint, requiredKind: async () => 'task', declaredTools: async () => ['word_count'] })).kind, 'allow')
  const unnoted = emptyRecord('s', 'apps')
  unnoted.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: fp })
  assert.match((await go(unnoted)).reason, /4 have not returned/)
})

test('stopping processes by name is refused; by process id, job or port it is not', () => {
  for (const c of [
    'pkill -f node 2>/dev/null || true; lsof -ti:4010 | xargs kill -9 2>/dev/null || true; sleep 1',
    'pkill -SIGHUP "DeepSeek Harness"',
    'pkill -f "node server.mjs"',
    'killall node',
    'cd x && killall -9 node',
    'kill $(pgrep -f mock-server)',
    'pgrep -f node | xargs kill -9',
    'kill -9 `pgrep node`',
    // a quoted string a shell will run is a command too
    'bash -c "pkill -f node"',
    "sh -c 'killall node'",
    'eval "kill $(pgrep -f mock)"',
    'bash -lc "cd x && kill node"',
    'kill "$(pgrep -f mock-server)"',
    'kill "node"',
    'echo "stopping"; pkill -f "node standin.mjs" # tidy up',
    'pidof node | xargs -n1 kill',
    'ps aux | grep mock | grep -v grep | awk \'{print $2}\' | xargs kill',
    'kill node',
    'kill -9 mock-server',
    // every process of a group, not one
    'kill -9 -1',
    'kill -- -1',
    'kill -TERM -1',
    'kill 0',
    'kill -s KILL 0',
  ]) {
    const why = killByName(c)
    assert.ok(why, c)
    assert.match(why, /^Refused: .* stops (processes by name or pattern|every process of a group)/)
    assert.match(why, /by its process id: keep the id when you start it/)
  }
  for (const c of [
    'kill 12345',
    'kill -9 12345 12346',
    'kill -TERM 4242',
    'kill -s TERM 4242',
    'kill %1',
    'kill $MOCK_PID',
    'kill "$(cat server.pid)"',
    'kill $(cat server.pid) 2>/dev/null',
    // the pgrep only lists
    'cd standin && kill "$(cat server.pid)" && sleep 0.3 && pgrep -fl "server.mjs" | head -3; echo done',
    'pgrep -fl node; kill 4242',
    // made-up commands: the word inside quoted text or a comment is not a command
    'echo "now I will kill the server by name"; kill 4242',
    'echo "--- kill node ---"',
    "echo 'pkill -f node is refused here'",
    'printf "%s\\n" "run killall later"; kill -9 "$PID"',
    'kill 4242 # pkill -f node would be wrong',
    'git commit -m "kill stale mock before trial"',
    'bash -c "kill 4242; echo done"',
    'kill "4242"',
    'grep -n "pkill" notes.md',
    'kill -9 `cat server.pid`',
    'node mock.mjs & echo $! > server.pid; sleep 1; kill $!',
    'lsof -ti :4010 | xargs kill -9',
    'lsof -ti:4010 | xargs kill -9 2>/dev/null || true',
    'kill -0 4242 2>/dev/null && echo alive',
    'kill -9 -- 4242',
    'kill -- 4242',
    'echo "the skill is installed"; grep -r killer src',
    'npm run build',
    undefined,
  ]) assert.equal(killByName(c), undefined, String(c))
})


test('a folder whose screen was tried needs a passing app trial, and an app trial covers a mode', async () => {
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  const go = (requiredKind, declared = []) => installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: r, fingerprint: bundleFingerprint, requiredKind: async () => requiredKind, declaredTools: async () => declared })
  // the screen failed, then a boot trial passed: a trial that never opened the screen does not open the gate
  r.trials.push({ at: '', dir, ok: false, folder: '', kind: 'app', fingerprint: fp })
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'boot', fingerprint: fp })
  const d = await go(undefined)
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /has a screen the user acts on.*kind "app"/)
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'app', fingerprint: fp })
  assert.equal((await go(undefined)).kind, 'allow')
  // for a bundle that adds a mode, the app trial stands in for the mode trial
  assert.equal((await go('mode')).kind, 'allow')
  // but its tools must still have returned in a trial that ran a task
  const need = await go('mode', ['scan_page'])
  assert.equal(need.kind, 'deny')
  assert.match(need.reason, /scan_page.*kind "app"/)
  assert.equal((await go('task', ['scan_page'])).kind, 'deny', 'an app trial with no task shows no tool of a tool bundle either')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'app', fingerprint: fp, expectTool: 'scan_page', expectText: true, toolsReturned: ['scan_page'] })
  assert.equal((await go('mode', ['scan_page'])).kind, 'allow')
  // an app trial is held to the mode checks earlier trials asked
  const kept = emptyRecord('s', 'apps')
  kept.trials.push({ at: '', dir, ok: false, folder: '', kind: 'mode', fingerprint: fp, requireTools: ['read'], forbidTools: ['bash'] })
  kept.trials.push({ at: '', dir, ok: true, folder: '', kind: 'app', fingerprint: fp, requireTools: ['read'] })
  const lost = await installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: kept, fingerprint: bundleFingerprint, requiredKind: async () => 'mode', declaredTools: async () => [] })
  assert.equal(lost.kind, 'deny')
  assert.match(lost.reason, /forbidden tool bash/)
  assert.deepEqual(trialBar('app', { task: 'scan it', expect_tool: 'scan_page', expect_text: 'x', require_tools: ['read'] }), { requireTools: ['read'], expectTool: 'scan_page', expectText: true })
})

test('an app installs only beside the connectors its trial named in `with`, installed and unchanged', async () => {
  const { cwd, dir } = await workspace()
  const hub = join(cwd, 'hubspot')
  await mkdir(hub)
  await writeFile(join(hub, 'package.json'), '{"name":"hubspot"}')
  await writeFile(join(hub, 'index.js'), 'export const v = 1\n')
  const r = emptyRecord('s', 'apps')
  r.cwd = cwd
  r.trials.push({ at: '1', dir: hub, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(hub) })
  r.trials.push({ at: '2', dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir), with: [{ dir: hub, fingerprint: await bundleFingerprint(hub) }] })
  // the connector is not installed yet
  assert.match((await gate(r, cwd, install('./word-count'))).reason, /beside .*hubspot \(`with`\), which is not installed/)
  // a refused install of it does not count; a real one does, and so does finding it in the profile
  r.installs.push({ at: '3', action: 'install_bundle', target: './hubspot', isError: true })
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'deny')
  assert.equal((await installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: r, fingerprint: bundleFingerprint, installed: async d => d === hub })).kind, 'allow')
  r.installs.push({ at: '4', action: 'install_bundle', target: './hubspot' })
  r.installs.push({ at: '5', action: 'remove_bundle', target: './hubspot' })
  const check = (record, installed) => installGate({
    tool: 'plugin_manager', args: install('./word-count'), cwd, record, fingerprint: bundleFingerprint,
    installed: async () => installed, proven: async () => ({ fingerprint: r.trials[1].fingerprint, with: r.trials[1].with }),
  })
  assert.equal((await check(r, false)).kind, 'deny')
  assert.equal((await check(emptyRecord('s', 'apps'), false)).kind, 'deny')
  assert.equal((await check(emptyRecord('s', 'apps'), true)).kind, 'allow')
  assert.equal((await check(r, true)).kind, 'allow')
  // a later trial that leaves the connector out has not shown the app on it
  r.trials.push({ at: '5', dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir) })
  assert.equal((await check(r, true)).kind, 'allow', 'the earlier trial with it still stands')
  // the connector changed after the app's trial
  await writeFile(join(hub, 'index.js'), 'export const v = 2\n')
  assert.match((await gate(r, cwd, install('./word-count'))).reason, /has changed since/)
})

test('a trial that dropped `with` alone does not open the gate', async () => {
  const { cwd, dir } = await workspace()
  const hub = join(cwd, 'hubspot')
  await mkdir(hub)
  await writeFile(join(hub, 'package.json'), '{"name":"hubspot"}')
  const r = emptyRecord('s', 'apps')
  const fp = await bundleFingerprint(dir)
  r.trials.push({ at: '1', dir, ok: false, folder: '', kind: 'task', fingerprint: fp, with: [{ dir: hub, fingerprint: await bundleFingerprint(hub) }] })
  r.trials.push({ at: '2', dir, ok: true, folder: '', kind: 'task', fingerprint: fp })
  assert.match((await gate(r, cwd, install('./word-count'))).reason, /stopped checking the bundle .*hubspot in `with`/)
  // deleted since, it is still what the trial named
  await rm(hub, { recursive: true })
  assert.match((await gate(r, cwd, install('./word-count'))).reason, /stopped checking the bundle .*hubspot in `with`/)
})

test('a mistyped folder in `with` is not asked of later trials, and a folder that is there but cannot be hashed is', async () => {
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const beside = async hub => {
    const r = emptyRecord('s', 'apps')
    r.trials.push({ at: '1', dir, ok: true, folder: '', kind: 'task', fingerprint: fp })
    r.trials.push({ at: '2', dir, ok: false, folder: '', kind: 'task', fingerprint: fp, with: [{ dir: hub, fingerprint: await bundleFingerprint(hub) }] })
    return gate(r, cwd, install('./word-count'))
  }
  assert.equal((await beside(join(cwd, 'hubspt'))).kind, 'allow')
  const hub = join(cwd, 'hubspot')
  await mkdir(hub)
  await symlink(join(cwd, 'elsewhere'), join(hub, 'index.js'))
  assert.match((await beside(hub)).reason, /stopped checking the bundle .*hubspot in `with`/)
})

test('a settings screen proves its connector only, and the app needs its own example with the current connector', async () => {
  const { cwd, dir } = await workspace()
  const app = join(cwd, 'leads')
  await mkdir(app)
  await writeFile(join(app, 'package.json'), '{"name":"leads","dsh":{"client":{}}}')
  const record = emptyRecord('s', 'apps')
  record.plan = {
    at: '', approved: true, next: 3,
    bundles: [{ name: 'word-count', role: 'connector', build: true }, { name: 'leads', role: 'app', build: true }],
    examples: [
      { id: 'E1', owner: 'word-count', input: 'set a key', expect: 'Saved' },
      { id: 'E2', owner: 'leads', input: 'retry', expect: 'Recovered' },
    ],
  }
  const check = target => installGate({ tool: 'plugin_manager', args: install(target), cwd, record, fingerprint: bundleFingerprint, installed: async () => true })
  const connector = { at: '1', dir, ok: true, folder: '', kind: 'app', fingerprint: await bundleFingerprint(dir), examples: ['E1', 'E2'] }
  record.trials.push(connector)
  assert.equal((await check(dir)).kind, 'allow')
  const trial = { ...connector, dir: app, fingerprint: await bundleFingerprint(app), examples: [], with: [{ dir, fingerprint: connector.fingerprint }] }
  record.trials.push(trial)
  assert.match((await check(app)).reason, /E2/)
  trial.examples = ['E2']
  assert.equal((await check(app)).kind, 'allow')
  await writeFile(join(dir, 'index.js'), 'export const v = 2')
  assert.equal((await check(app)).kind, 'deny')
})

test('an app needs proof with both planned connectors, including a reused one', async () => {
  const { shownExamples } = await import('../lib/plan.js')
  const { cwd, dir } = await workspace()
  const record = emptyRecord('s', 'apps')
  record.plan = {
    at: '1', next: 2, approved: true,
    bundles: [
      { name: 'word-count', role: 'app', build: true },
      { name: 'calendar', role: 'connector', build: true },
      { name: 'tasks', role: 'connector', build: false },
    ],
    examples: [{ id: 'E1', owner: 'word-count', input: 'open', expect: 'the week' }],
  }
  const fingerprint = async d => d === dir ? 'app' : 'source'
  const check = () => installGate({ tool: 'plugin_manager', args: install(dir), cwd, record, fingerprint, installed: async () => true })
  const trial = { dir, at: '2', ok: true, folder: '', kind: 'app', fingerprint: 'app', examples: ['E1'],
    with: [{ dir: join(cwd, 'calendar'), fingerprint: 'source' }] }
  record.trials.push(trial)
  assert.match((await check()).reason, /tasks/)
  assert.equal((await shownExamples(record.trials, fingerprint, record.plan)).size, 0)
  trial.with.push({ dir: join(cwd, 'tasks'), fingerprint: 'source' })
  assert.equal((await check()).kind, 'allow')
  assert.equal((await shownExamples(record.trials, fingerprint, record.plan)).size, 1)
})

test('acceptance examples: a folder keeps the ones its trials were given, and an app needs every one of the plan shown', async () => {
  const { cwd, dir } = await workspace()
  const app = join(cwd, 'leads')
  await mkdir(app)
  await writeFile(join(app, 'package.json'), '{"name":"leads","dsh":{"client":{}}}')
  await writeFile(join(app, 'client.js'), 'el.addEventListener("click", save)\n')
  assert.equal(await requiredTrialKind(app), 'app')
  const r = emptyRecord('s', 'apps')
  r.cwd = cwd
  r.plan = { at: '', next: 4, approved: true, examples: [{ id: 'E1', input: 'a lead with a name', expect: 'Saved' }, { id: 'E2', input: 'a wrong key', expect: 'the service\'s error' }, { id: 'E3', input: 'a note', expect: 'the note is sent' }] }
  const fp = async d => bundleFingerprint(d)
  // the connector (a task bundle) is not held to the plan, only to what its own trials were given
  r.trials.push({ at: '1', dir, ok: false, folder: '', kind: 'task', fingerprint: await fp(dir), examples: ['E2'] })
  r.trials.push({ at: '2', dir, ok: true, folder: '', kind: 'task', fingerprint: await fp(dir) })
  assert.match((await gate(r, cwd, install('./word-count'))).reason, /no passing trial of it as it is now shows: E2 \(a wrong key → the service's error\)/)
  r.trials.push({ at: '3', dir, ok: true, folder: '', kind: 'task', fingerprint: await fp(dir), examples: ['E2'] })
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
  // the app: E1 shown by its own trial, E2 by the unchanged connector's, E3 by none
  r.trials.push({ at: '4', dir: app, ok: true, folder: '', kind: 'app', fingerprint: await fp(app), examples: ['E1'] })
  const owed = await gate(r, cwd, install('./leads'))
  assert.match(owed.reason, /3 acceptance examples, and one has not been shown by a passing trial: E3 \(a note → the note is sent\)/)
  r.trials.push({ at: '5', dir: app, ok: true, folder: '', kind: 'app', fingerprint: await fp(app), examples: ['E1', 'E3'] })
  assert.equal((await gate(r, cwd, install('./leads'))).kind, 'allow')
  // nor does one whose passing trial left out a check its earlier trials asked
  const asked = r.trials.push({ at: '6', dir, ok: false, folder: '', kind: 'task', fingerprint: await fp(dir), examples: ['E2'], expectText: 'x' })
  assert.match((await gate(r, cwd, install('./leads'))).reason, /one has not been shown by a passing trial: E2/)
  r.trials.splice(asked - 1, 1)
  // a connector that changed after showing its example no longer covers it
  await writeFile(join(dir, 'index.js'), 'export const v = 3\n')
  assert.match((await gate(r, cwd, install('./leads'))).reason, /one has not been shown by a passing trial: E2/)
  // no plan: nothing is owed
  delete r.plan
  assert.equal((await gate(r, cwd, install('./leads'))).kind, 'allow')
})


test('acceptance examples: a task trial of an app shows an example, and the app still needs a passing app trial', async () => {
  const { cwd } = await workspace()
  const app = join(cwd, 'heads')
  await mkdir(app)
  await writeFile(join(app, 'package.json'), '{"name":"heads","dsh":{"client":{}}}')
  await writeFile(join(app, 'client.js'), 'el.addEventListener("click", find)\n')
  const r = emptyRecord('s', 'apps')
  r.cwd = cwd
  r.plan = { at: '', next: 3, approved: true, examples: [{ id: 'E1', input: 'a photo on the screen', expect: 'heads found' }, { id: 'E2', input: 'the agent is asked', expect: 'a count' }] }
  const fp = await bundleFingerprint(app)
  // the screen and the task were first tried in one trial, which failed
  r.trials.push({ at: '1', dir: app, ok: false, folder: '', kind: 'app', fingerprint: fp, examples: ['E1', 'E2'] })
  // the task alone shows E2: not enough, the screen has not passed
  r.trials.push({ at: '2', dir: app, ok: true, folder: '', kind: 'task', fingerprint: fp, examples: ['E2'] })
  assert.equal((await gate(r, cwd, install('./heads'))).kind, 'deny')
  // the screen alone shows E1: both are shown, each by a passing trial of the app as it is
  r.trials.push({ at: '3', dir: app, ok: true, folder: '', kind: 'app', fingerprint: fp, examples: ['E1'] })
  assert.equal((await gate(r, cwd, install('./heads'))).kind, 'allow')
})

test('acceptance examples: a check one example\'s trial asked does not bind the trial of another, and the refusal names what a trial left out', async () => {
  const { shownExamples, shortExamples } = await import('../lib/plan.js')
  const { cwd } = await workspace()
  const app = join(cwd, 'studio')
  await mkdir(app)
  await writeFile(join(app, 'package.json'), '{"name":"studio","dsh":{"client":{}}}')
  await writeFile(join(app, 'client.js'), 'el.addEventListener("click", make)\n')
  const r = emptyRecord('s', 'apps')
  r.cwd = cwd
  r.plan = { at: '', next: 3, approved: true, examples: [{ id: 'E1', input: 'a prompt on the screen', expect: 'an image' }, { id: 'E2', input: 'the agent is asked in the chat', expect: 'the image\'s address' }] }
  const fp = await bundleFingerprint(app)
  // The screen example's trial names the app's own tool; the chat example is answered through another bundle's.
  r.trials.push({ at: '1', dir: app, ok: true, folder: '', kind: 'app', fingerprint: fp, examples: ['E1'], expectTool: 'generate_image', expectText: true, toolsReturned: ['generate_image'] })
  r.trials.push({ at: '2', dir: app, ok: true, folder: '', kind: 'task', fingerprint: fp, examples: ['E2'], expectText: true, toolsReturned: [] })
  const go = () => installGate({ tool: 'plugin_manager', args: install('./studio'), cwd, record: r, fingerprint: bundleFingerprint, declaredTools: async () => ['generate_image'] })
  assert.equal((await go()).kind, 'allow')
  assert.deepEqual([...await shownExamples(r.trials, bundleFingerprint)].sort(), ['E1', 'E2'], 'the checklist ticks what the gate takes')
  // The same example's trial, with its own check left out, does not count: and the refusal says that, not that nothing passed.
  r.trials.push({ at: '3', dir: app, ok: false, folder: '', kind: 'task', fingerprint: fp, examples: ['E2'], expectTool: 'modelark_generate_image', expectText: true, toolsReturned: [] })
  r.trials[1] = { ...r.trials[1], at: '4' }
  const d = await go()
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /a passing trial of .*studio does not count for an example it was given, because it asked less than earlier trials did\. E2: its passing trial left out expect_tool .*modelark_generate_image/)
  assert.doesNotMatch(d.reason, /no passing trial of it as it is now shows/)
  assert.deepEqual([...await shownExamples(r.trials, bundleFingerprint)], ['E1'], 'and the checklist does not tick it')
  assert.match((await shortExamples(r.trials, bundleFingerprint)).get('E2').join(), /expect_tool/)
  // A trial given no example is held to every check.
  r.trials.push({ at: '5', dir: app, ok: true, folder: '', kind: 'task', fingerprint: fp, toolsReturned: [] })
  assert.equal((await go()).kind, 'deny')
})

test('a connector with a key form: a task trial shows its tools, and the form still needs an app trial', async () => {
  const { cwd, dir } = await workspace()
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  const go = () => installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: r, fingerprint: bundleFingerprint, requiredKind: async () => 'app', declaredTools: async () => ['list_files', 'upload_file'] })
  const trial = (kind, tool, more) => r.trials.push({ at: '', dir, ok: true, folder: '', kind, fingerprint: fp, toolsReturned: [tool], ...more })
  trial('task', 'list_files')
  trial('task', 'upload_file', { fingerprint: 'older' })
  assert.equal((await go()).kind, 'deny', 'no app trial opened the form')
  trial('app', 'list_files')
  assert.match((await go()).reason, /not returned a result in a passing trial of the bundle as it is now: upload_file/)
  trial('task', 'upload_file')
  assert.equal((await go()).kind, 'allow')
})

test('a bundle that calls the Harness\'s model is installed only after a passing trial given no settings', async () => {
  const { usesModel } = await import('../lib/gate.js')
  assert.equal(usesModel(["const llm = ctx.get('llm')"]), true)
  assert.equal(usesModel(["export const inject = ['tools', 'llm']"]), true)
  assert.equal(usesModel(['for await (const c of ctx.llm.stream(o)) {}']), true)
  assert.equal(usesModel(["export const inject = ['tools']\nconst all = ctx.get('llmConfigDirectory')"]), false)
  const { cwd, dir } = await workspace()
  await writeFile(join(dir, 'index.js'), "export const inject = ['tools', 'llm']\n")
  const fp = await bundleFingerprint(dir)
  const r = emptyRecord('s', 'apps')
  const go = () => installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd, record: r, fingerprint: bundleFingerprint, requiredKind: async () => 'task', declaredTools: async () => [] })
  r.trials.push({ at: '1', dir, ok: true, folder: '', kind: 'task', fingerprint: fp, settings: ['cannedModelResponse'] })
  const d = await go()
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /calls the Harness's own model.*cannedModelResponse/)
  // a failed plain trial, or a plain trial of the bundle as it was, does not open it
  r.trials.push({ at: '2', dir, ok: false, folder: '', kind: 'task', fingerprint: fp })
  r.trials.push({ at: '3', dir, ok: true, folder: '', kind: 'task', fingerprint: 'older' })
  assert.equal((await go()).kind, 'deny')
  r.trials.push({ at: '4', dir, ok: true, folder: '', kind: 'task', fingerprint: fp })
  assert.equal((await go()).kind, 'allow')
  // a bundle that does not call the model is not held to it
  const plain = await workspace()
  const r2 = emptyRecord('s', 'apps')
  r2.trials.push({ at: '1', dir: plain.dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(plain.dir), settings: ['baseUrl'] })
  assert.equal((await installGate({ tool: 'plugin_manager', args: install('./word-count'), cwd: plain.cwd, record: r2, fingerprint: bundleFingerprint, requiredKind: async () => 'task', declaredTools: async () => [] })).kind, 'allow')
})

// What Apps Agent's agents may not change by any tool: profiles, and Apps Agent's own data.
async function keptHome() {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'apps-kept-')))
  const home = join(root, 'home'), ws = join(root, 'ws')
  await mkdir(join(home, '.dsh/profiles/desktop'), { recursive: true })
  await mkdir(join(home, '.dsh/dsh-apps/runs/s1'), { recursive: true })
  await mkdir(join(home, '.dsh/dsh-apps/library/connectors'), { recursive: true })
  await mkdir(ws)
  await symlink(join(home, '.dsh/profiles/desktop'), join(ws, 'p'))
  const env = { HOME: home, DSH_HOME: join(home, '.dsh') }
  return { home, ws, env, kept: keptPaths({ env }) }
}

test('a shell command that installs past the gate, or reaches a profile or the run records, is refused', async () => {
  const { ws, env, kept } = await keptHome()
  const refused = [
    'dsh plugin add link:./x',
    'bash -c "dsh plugin --profile desktop add link:./x"',
    '"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin add link:./x',
    'cd ~/.dsh/profiles/desktop && pnpm add link:/x',
    'pnpm -C ~/.dsh/profiles/desktop add x',
    'echo "- id: x" >> "$HOME/.dsh/profiles/desktop/cordis.patch.yml"',
    'sed -i "" s/a/b/ p/cordis.patch.yml',
    'find ~/.dsh/profiles -name x -delete',
    'echo x > ${DSH_HOME}/cordis.patch.yml',
    'cd ~/.dsh/dsh-apps && cat runs/s1/run.json',
    'cat $DSH_HOME/dsh-apps/runs/s1/run.json',
    'echo $(cat ~/.dsh/dsh-apps/runs/s1/run.json)',
    'ls ~/.dsh/dsh-apps/receipts',
  ]
  for (const c of refused) assert.match(keptShell(c, ws, kept, env) ?? '', /^Refused: /, c)
  assert.match(keptShell(refused[0], ws, kept, env), /plugin_manager \(install_bundle/)
})

test('a shell command that does none of that runs', async () => {
  const { ws, env, kept } = await keptHome()
  for (const c of ['npm test', 'node x.mjs', 'echo "dsh plugin add link:./x"', 'cat ~/.dsh/profiles/desktop/package.json | jq .', 'cat p/cordis.patch.yml', 'grep -i id p/cordis.patch.yml', 'ls -i p/', 'find p/ -iname "*.yml"', 'ls ~/.dsh/dsh-apps/library/connectors', 'cd ~/.dsh/dsh-apps/library && npm install', 'node server.mjs > server.log 2>&1 & echo $! > server.pid', 'git status 2>&1 | head', 'kill "$(cat server.pid)"']) {
    assert.equal(keptShell(c, ws, kept, env), undefined, c)
  }
})

test('a file write into a profile or Apps Agent\'s data is refused, also through a link; one in the workspace or the library is not', async () => {
  const { home, ws, kept } = await keptHome()
  assert.match(keptWrite('write', { path: join(home, '.dsh/profiles/desktop/cordis.patch.yml') }, ws, kept), /may not write.*plugin_manager/)
  assert.match(keptWrite('write', { path: 'p/cordis.patch.yml' }, ws, kept), /through a link/)
  assert.match(keptWrite('edit', { file_path: join(home, '.dsh/cordis.patch.yml') }, ws, kept), /^Refused/)
  assert.match(keptWrite('apply_patch', { input: '*** Begin Patch\n*** Add File: p/new.yml\n+x\n*** End Patch' }, ws, kept), /^Refused: p\/new\.yml/)
  assert.match(keptWrite('write', { path: join(home, '.dsh/dsh-apps/receipts/x.json') }, ws, kept), /record of what was trialled/)
  assert.equal(keptWrite('write', { path: 'word-count/index.js' }, ws, kept), undefined)
  assert.equal(keptWrite('write', { path: join(home, '.dsh/dsh-apps/library/connectors/a.md') }, ws, kept), undefined)
  assert.equal(keptWrite('read', { path: 'p/cordis.patch.yml' }, ws, kept), undefined)
})

test('a shell line is read as simple commands, quotes off, substitutions and shell strings as commands of their own', () => {
  const env = { HOME: '/h' }
  assert.deepEqual(shellCommands('cd "~/a b" && cat x > "$HOME/o" 2>&1', env), [{ words: ['cd', '/h/a b'], out: [] }, { words: ['cat', 'x'], out: ['/h/o'] }])
  assert.deepEqual(shellCommands("sh -c 'rm ~/x'", env).at(-1), { words: ['rm', '/h/x'], out: [] })
  assert.deepEqual(shellCommands('echo $(ls ~) # rm -rf /', env), [{ words: ['ls', '/h'], out: [] }, { words: ['echo', '$SUB'], out: [] }])
})

test('a remote source is refused, dsh\'s own packages pass, and an install with no session is refused', async () => {
  const { cwd, dir } = await workspace()
  const r = emptyRecord('s', 'apps')
  for (const t of ['https://example.com/x.tgz', 'npm:left-pad', 'npm:@someone/word-count@1.0.0', 'github:someone/word-count', 'git+https://example.com/x.git', 'someone/word-count']) {
    const d = await gate(r, cwd, install(t))
    assert.equal(d.kind, 'deny', t)
    assert.match(d.reason, /fetched from outside this machine[\s\S]*the user has not named it[\s\S]*ask them to name it exactly/, t)
  }
  for (const t of ['@deepseek-ai/dsh-mcp-client', '@deepseek-ai/dsh-mcp-client@0.2.2', 'npm:@deepseek-ai/dsh-mcp-client@0.2.2']) assert.equal((await gate(r, cwd, install(t))).kind, 'allow', t)
  assert.match((await gate(r, cwd, install('./missing'))).reason, /not a bundle folder/)
  // a passing trial is in a record; with no record there is nothing to go by
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir) })
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
  assert.match((await gate(undefined, cwd, install('./word-count'))).reason, /could not tell which session/)
  assert.equal((await gate(undefined, cwd, { action: 'list_bundles' })).kind, 'allow')
})

test('the addresses a shell command fetches are read from curl, wget and HTTPie, not from other words', async () => {
  const { shellFetches } = await import('../lib/gate.js')
  assert.deepEqual(shellFetches('curl -s -H "Authorization: Bearer x" https://api.github.com/zen | jq .'), ['https://api.github.com/zen'])
  assert.deepEqual(shellFetches('cd x && wget -q "https://example.com/v1/users" -O out.json; echo https://api.github.com'), ['https://example.com/v1/users'])
  assert.deepEqual(shellFetches('bash -c "curl http://127.0.0.1:4010/v1/items"'), ['http://127.0.0.1:4010/v1/items'])
  assert.deepEqual(shellFetches('npm install && node test.mjs https://api.github.com'), [])
})

test('a remote source the user named in their own message is installed; one with the name of a bundle built here is not', async () => {
  const { cwd, dir } = await workspace()
  const { applyEvent, namedIn } = await import('../lib/recorder.js')
  const { remoteName } = await import('../lib/gate.js')
  assert.deepEqual(namedIn('Please add left-pad and @acme/crm-tools@2.1.0, then npm:is-odd. Also https://example.com/x.tgz (the tarball).'), ['please', 'add', 'left-pad', 'and', '@acme/crm-tools@2.1.0', 'then', 'npm:is-odd', 'also', 'https://example.com/x.tgz', 'the', 'tarball'])
  assert.deepEqual(['npm:Left-Pad@1.3.0', '@acme/crm-tools@2.1.0', 'left-pad', 'https://Example.com/x.tgz', 'github:acme/tools'].map(remoteName), ['left-pad', '@acme/crm-tools', 'left-pad', 'https://example.com/x.tgz', 'github:acme/tools'])
  const r = emptyRecord('s', 'apps')
  const say = (text, kind = 'user') => applyEvent(r, { type: 'user/message', timestamp: '2026-12-01T10:00:00.000Z', data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] } })
  // text dsh files as a user message but the user did not type names nothing
  say('install npm:left-pad', 'tool')
  assert.equal(r.named, undefined)
  assert.equal((await gate(r, cwd, install('npm:left-pad'))).kind, 'deny')
  say('Please add left-pad and @acme/crm-tools@2.1.0. Also https://example.com/x.tgz (the tarball).')
  for (const t of ['npm:left-pad', 'npm:left-pad@1.3.0', 'left-pad', '@acme/crm-tools', 'npm:@acme/crm-tools@2.1.0', 'https://example.com/x.tgz']) assert.equal((await gate(r, cwd, install(t))).kind, 'allow', t)
  for (const t of ['npm:right-pad', 'https://example.com/y.tgz', 'npm:@other/crm-tools']) assert.equal((await gate(r, cwd, install(t))).kind, 'deny', t)
  // the user's words name a bundle built here: published, it is still untrialled
  say('Build me a connector called word-count, and publish it if you like.')
  r.trials.push({ at: '', dir, ok: false, folder: '', kind: 'task', fingerprint: 'x' })
  for (const t of ['npm:word-count', 'npm:@me/word-count@0.1.0', 'github:me/word-count']) assert.equal((await gate(r, cwd, install(t))).kind, 'deny', t)
  // a bare name with a folder of that name here is still the folder's business
  assert.match((await gate(r, cwd, install('word-count'))).reason, /bare name/)
  const planned = { ...emptyRecord('s', 'apps'), named: ['crm-deals'], plan: { at: '', examples: [], bundles: [{ name: 'crm-deals', role: 'connector', build: true }] } }
  assert.equal((await gate(planned, cwd, install('npm:crm-deals'))).kind, 'deny')
})

test('nothing of a plan that waits for the user\'s agreement is installed, even after a passing trial; a single plugin does not wait', async () => {
  const { cwd, dir } = await workspace()
  const r = emptyRecord('s', 'apps')
  r.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir) })
  r.plan = { at: '', next: 2, examples: [], bundles: [{ name: 'word-count', role: 'connector', build: true }] }
  const d = await gate(r, cwd, install('./word-count'))
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /waits for the user's agreement/)
  r.plan = { ...r.plan, approved: true }
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
  r.plan = { at: '', next: 2, examples: [], bundles: [{ name: 'word-count', role: 'plugin', build: true }] }
  assert.equal((await gate(r, cwd, install('./word-count'))).kind, 'allow')
})

test('the Harness\'s own installation is read only for a package\'s README, a src file it points to and a skill\'s files', () => {
  const app = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'
  const pkg = `${app}/node_modules/@deepseek-ai/dsh-storage`
  assert.equal(readsInstallation({ paths: [`${pkg}/README.md`] }), undefined)
  assert.equal(readsInstallation({ paths: [`${pkg}/src/index.ts`] }), undefined)
  assert.equal(readsInstallation({ paths: [`${app}/node_modules/@deepseek-ai/dsh-doc/skills/dsh-doc/references/packages.md`] }), undefined)
  assert.match(readsInstallation({ paths: [`${pkg}/lib/index.js`] }), /^Refused: .*lib\/index\.js is inside the Harness's own installation.*apps_problem/)
  assert.match(readsInstallation({ paths: [`${app}/node_modules/@deepseek-ai/dsh-cordis-client-runner/src/../lib/x.js`.replace('/src/..', '')] }), /^Refused/)
  assert.match(readsInstallation({ paths: [`${app}.unpacked/node_modules`] }), /^Refused/)
  // From the shell, any mention of it: unpacking or searching it is the look the rule is for.
  assert.match(readsInstallation({ command: `npx --yes @electron/asar extract "${app}" /tmp/x` }), /^Not run: this command is inside/)
  assert.match(readsInstallation({ command: 'ls "/Applications/DeepSeek Harness.app/Contents/Resources/"' }), /^Not run/)
  assert.equal(readsInstallation({ command: 'npm test', paths: ['./index.js', '/Users/me/lib/app.js'] }), undefined)
})

test('a control the plan names is owed until an app trial of the folder as it is has shown it, whichever trial that was', async () => {
  const { controlsOwed } = await import('../lib/gate.js')
  const controls = [{ label: 'Search' }, { label: 'Refund' }]
  const t = (more = {}) => ({ at: '', dir: '/w/desk', ok: true, folder: '', kind: 'app', fingerprint: 'f1', ...more })
  assert.deepEqual(controlsOwed(controls, [t({ controls: ['Search'] })], 'f1'), ['Refund'])
  assert.deepEqual(controlsOwed(controls, [t({ controls: ['Search'] }), t({ ok: false, controls: ['Refund'] })], 'f1'), [], 'a failed trial showed it too')
  assert.deepEqual(controlsOwed(controls, [t({ controls: ['Search', 'Refund'], fingerprint: 'f0' }), t({ controls: ['Search'] })], 'f1'), ['Refund'], 'the folder changed since')
  assert.deepEqual(controlsOwed(controls, [t()], 'f1'), [], 'recorded before trials kept what they showed')
})

test('an app is not installed while a control the user agreed to has been on no trial\'s screen', async () => {
  const { cwd } = await workspace()
  const app = join(cwd, 'desk')
  await mkdir(app)
  await writeFile(join(app, 'package.json'), '{"name":"desk"}')
  const fp = await bundleFingerprint(app)
  const r = emptyRecord('s', 'apps')
  r.plan = { at: '', approved: true, summary: '', bundles: [{ name: 'desk', role: 'app', build: true, screen: { controls: [{ label: 'Refund', kind: 'button' }], shows: [] } }], examples: [{ id: 'E1', input: 'a', expect: 'b' }], next: 2 }
  const trial = controls => r.trials.push({ at: '', dir: app, ok: true, folder: '', kind: 'app', fingerprint: fp, examples: ['E1'], controls })
  const ask = () => installGate({ tool: 'plugin_manager', args: install('./desk'), cwd, record: r, fingerprint: bundleFingerprint, requiredKind: async () => 'app', usesModel: async () => false })
  trial([])
  const no = await ask()
  assert.equal(no.kind, 'deny')
  assert.match(no.reason, /the screen the user agreed to has "Refund", and no trial of .* has shown it/)
  trial(['Refund'])
  assert.equal((await ask()).kind, 'allow')
})

test('independent evaluation must cover the selected connector revision', async () => {
  const { planKey } = await import('../lib/evaluator.js')
  const dir = process.cwd()
  const plan = { approved: true, summary: 'list', examples: [{ id: 'E1', input: 'list', expected: 'rows' }], bundles: [{ role: 'app', build: true, name: 'apps' }] }
  const trial = { kind: 'app', ok: true, dir, fingerprint: 'app', examples: ['E1'], with: [{ dir: '/connector', fingerprint: 'new' }] }
  const evaluator = { plan: planKey(plan) }
  const trials = [{ ...trial, evaluator, with: [{ dir: '/connector', fingerprint: 'old' }] }, trial]
  const check = () => installGate({ tool: 'plugin_manager', args: { action: 'install_bundle', target: dir }, cwd: dir,
    record: { cwd: dir, plan, trials, installs: [] }, evaluator: true, installed: async () => true, declaredTools: async () => [],
    usesModel: async () => false, fingerprint: async d => d === '/connector' ? 'new' : 'app' })
  assert.equal((await check()).kind, 'deny')
  trials.push({ ...trial, evaluator })
  assert.equal((await check()).kind, 'allow')
})
