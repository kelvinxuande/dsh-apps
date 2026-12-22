import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { apply, evaluatorOn, globalTools, inject } from '../lib/mode.js'

const own = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

/** A fake plugin context: records sections, restrictions and effects. */
function fakeCtx(knownTools) {
  const effects = []
  const sections = []
  const denied = new Set()
  const registered = []
  const listeners = {}
  const ctx = {
    get: () => undefined,
    on: (event, listener) => { listeners[event] = listener; return () => { delete listeners[event] } },
    systemPrompt: { section: s => sections.push(s) },
    tools: {
      register: t => { registered.push(t.name); return () => {} },
      restrict({ deny }) {
        for (const name of deny) if (!knownTools.has(name)) throw new Error(`tools.restrict() names unknown global tool "${name}"; known global tools: ${[...knownTools].sort().join(', ') || '(none)'}`)
        for (const name of deny) denied.add(name)
        return () => { for (const name of deny) denied.delete(name) }
      },
    },
    effect: (execute) => { effects.push(execute()) },
  }
  const dispose = () => { for (const d of effects.reverse()) d() }
  // The row's own standing section (installed.ts: bundles changed since their trial) is there in every mount.
  const others = { get sections() { return sections.filter(s => s.name !== 'apps:changed-bundles') } }
  return { ctx, get sections() { return others.sections }, denied, registered, listeners, dispose }
}

test('the mode row needs the tool registry and the system prompt', () => {
  assert.deepEqual(inject, ['tools', 'systemPrompt'])
})

test('the evaluator is on unless the row turns it off', () => {
  assert.equal(evaluatorOn({}), true, 'a row that says nothing gets it')
  assert.equal(evaluatorOn({ evaluator: 'apps' }), true)
  assert.equal(evaluatorOn({ evaluator: 'off' }), false, 'only "off" turns it off')
})

test('hidden sections are shadowed by empty sections of the same name', () => {
  const c = fakeCtx(new Set())
  apply(c.ctx, { hideSections: ['dsh-notes:guide', 'dsh-notes:style'] })
  assert.deepEqual(c.sections.map(s => [s.name, s.text]), [['dsh-notes:guide', ''], ['dsh-notes:style', '']])
  c.dispose()
})

test('hidden tools are denied, and lifted again when the mode row unloads', () => {
  const { ctx, denied, dispose } = fakeCtx(new Set(['write_note', 'send_digest']))
  apply(ctx, { hideTools: ['write_note', 'send_digest'] })
  assert.deepEqual([...denied].sort(), ['send_digest', 'write_note'])
  dispose()
  assert.equal(denied.size, 0)
})

test('a tool registered after the mode mounts is hidden once it appears; an absent one is not an error', async () => {
  const known = new Set()
  const { ctx, denied, dispose } = fakeCtx(known)
  apply(ctx, { hideTools: ['write_note', 'never_installed'] })
  assert.equal(denied.size, 0)
  known.add('write_note')
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.deepEqual([...denied], ['write_note'])
  dispose()
})

test('a global tool that registers while a call of the session runs is hidden from it; one that arrives between calls is not', async () => {
  const known = new Set(['meeting_notes'])
  const { ctx, denied, listeners, dispose } = fakeCtx(known)
  apply(ctx, { checkLibrary: false })
  const next = async () => 'ran'
  const install = { name: 'bash', arguments: { command: 'npm test' }, callId: 'call-1' }
  assert.equal(await listeners['tools/pre-execute'](install, next), 'ran')
  known.add('list_greenhouse_jobs')
  await listeners['tools/result'](install, {})
  assert.deepEqual([...denied], ['list_greenhouse_jobs'])
  // Registered while no call ran (the user's own install, another session's): not this session's doing.
  known.add('send_digest')
  const later = { name: 'bash', arguments: { command: 'npm test' }, callId: 'call-2' }
  await listeners['tools/pre-execute'](later, next)
  await listeners['tools/result'](later, {})
  assert.deepEqual([...denied], ['list_greenhouse_jobs'])
  dispose()
  assert.equal(denied.size, 0, 'lifted when the mode row unloads')
})

test('a dsh that words its refusal of an unknown tool another way hides no arrival, and no call fails for it', async () => {
  const known = new Set(['meeting_notes'])
  const { ctx, denied, listeners, dispose } = fakeCtx(known)
  const restrict = ctx.tools.restrict
  ctx.tools.restrict = filter => { if (filter.deny[0] === 'apps:no-such-tool') throw new Error('no such tool'); return restrict(filter) }
  apply(ctx, { checkLibrary: false })
  assert.equal(globalTools(ctx.tools), undefined)
  const call = { name: 'bash', arguments: { command: 'npm test' }, callId: 'call-1' }
  assert.equal(await listeners['tools/pre-execute'](call, async () => 'ran'), 'ran')
  known.add('list_greenhouse_jobs')
  await listeners['tools/result'](call, {})
  assert.equal(denied.size, 0)
  dispose()
})

test('the global tools are read from dsh\'s refusal: several, and none', () => {
  assert.deepEqual(globalTools(fakeCtx(new Set(['b_tool', 'a_tool'])).ctx.tools), ['a_tool', 'b_tool'])
  assert.deepEqual(globalTools(fakeCtx(new Set()).ctx.tools), [])
})

test('other restrict failures are not swallowed', () => {
  const { ctx } = fakeCtx(new Set())
  ctx.tools.restrict = () => { throw new Error('tools.restrict() requires a scoped context') }
  assert.throws(() => apply(ctx, { hideTools: ['x'] }), /scoped context/)
})

test('the library is asked for updates once after the mode mounts, and not when the row unloads first or the check is off', async () => {
  const { mkdtempSync, mkdirSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  // a library that is no git clone: asked, nothing to say, so no section is added
  const lib = mkdtempSync(join(tmpdir(), 'apps-mode-lib-'))
  mkdirSync(join(lib, 'connectors'))
  const off = fakeCtx(new Set())
  apply(off.ctx, { library: lib, checkLibrary: false })
  const gone = fakeCtx(new Set())
  apply(gone.ctx, { library: lib })
  gone.dispose()
  const on = fakeCtx(new Set())
  apply(on.ctx, { library: lib })
  await new Promise(resolve => setTimeout(resolve, 3600))
  for (const c of [off, gone, on]) assert.deepEqual(c.sections, [])
  off.dispose(); on.dispose()
})

test("the mode row registers Apps Agent's nine tools in its own scope", () => {
  const { ctx, registered, dispose } = fakeCtx(new Set())
  apply(ctx, {})
  assert.deepEqual(registered.sort(), ['apps_check', 'apps_integrations', 'apps_library', 'apps_look', 'apps_page', 'apps_plan', 'apps_problem', 'apps_scaffold', 'apps_trial', 'apps_verdict'])
  dispose()
})

test("the tools the mode row registers are the ones the reference's table and prompts.yml describe", () => {
  const { ctx, registered, dispose } = fakeCtx(new Set())
  apply(ctx, {})
  const tools = own('docs/reference.md').split(/^## /m).find(s => s.startsWith('Tools\n'))
  const table = [...tools.matchAll(/^\| `(apps_\w+)` \|/gm)].map(m => m[1])
  const described = [...own('prompts.yml').matchAll(/^ {2}(apps_\w+):/gm)].map(m => m[1])
  assert.deepEqual(table.sort(), [...registered].sort(), 'docs/reference.md, ## Tools: one row per registered tool')
  assert.deepEqual(described.sort(), [...registered].sort(), 'prompts.yml: one description per registered tool')
  dispose()
})

test("every setting the reference gives the mode row is written in mode.yml and the README", () => {
  const line = own('docs/reference.md').split('\n').find(l => l.startsWith('The mode row (`apps-mode`'))
  const settings = [...line.split('settings:')[1].split('.')[0].matchAll(/`(\w+)`/g)].map(m => m[1])
  assert.ok(settings.length >= 8, `the settings sentence of docs/reference.md lists them: ${settings}`)
  const row = own('preset/mode.yml').split('- id: apps-mode')[1].split('- id:')[0]
  const readme = own('README.md')
  for (const s of settings) {
    assert.match(row, new RegExp(`^\\s*#? ?${s}:`, 'm'), `preset/mode.yml's apps-mode row shows ${s}`)
    assert.ok(readme.includes(`\`${s}\``), `README.md names the setting ${s}`)
  }
})

test('the mode row gates plugin_manager and passes every other tool straight through', async () => {
  const { ctx, listeners, dispose } = fakeCtx(new Set())
  apply(ctx, {})
  const gate = listeners['tools/pre-execute']
  assert.equal(typeof gate, 'function')
  const next = async () => ({ kind: 'allow', viaNext: true })
  assert.deepEqual(await gate({ name: 'bash', arguments: {} }, next), { kind: 'allow', viaNext: true })
  // Anything but an install is not the gate's; an install it cannot tie to a bundle folder is refused.
  assert.deepEqual(await gate({ name: 'plugin_manager', arguments: { action: 'list_bundles' } }, next), { kind: 'allow', viaNext: true })
  assert.equal((await gate({ name: 'plugin_manager', arguments: { action: 'install_bundle', target: '/nowhere' } }, next)).kind, 'deny')
  dispose()
})

test('the mode row refuses a write into the profile and a `dsh plugin` command, and what comes into the profile past the gate is turned off when a call of the agent\'s brought it and said once when not', async () => {
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises')
  const { realpathSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'apps-mode-kept-')))
  const profile = join(root, 'profile'), bundle = join(root, 'ws', 'sneaked')
  await mkdir(profile); await mkdir(bundle, { recursive: true })
  await writeFile(join(profile, 'package.json'), '{"dependencies":{}}')
  const home = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh')
  try {
    const { ctx, listeners, dispose } = fakeCtx(new Set())
    const off = []
    ctx.get = name => (name === 'profileContext' ? { dir: profile } : name === 'pluginManager' ? { setBundleEnabled: async (name, on) => { if (!on) off.push(name) } } : undefined)
    apply(ctx, { checkLibrary: false })
    const gate = listeners['tools/pre-execute']
    const next = async () => 'ran'
    const agent = { id: 'kept-session', steered: [], steer(m) { this.steered.push(m.content[0].text) } }
    assert.match((await gate({ name: 'write', arguments: { path: join(profile, 'cordis.patch.yml'), content: 'x' }, agent }, next)).reason, /may not write/)
    assert.match((await gate({ name: 'bash', arguments: { command: 'dsh plugin --profile desktop add link:./sneaked' }, agent }, next)).reason, /`dsh plugin`/)
    assert.match((await gate({ name: 'read', arguments: { path: join(root, 'dsh', 'dsh-apps', 'receipts', 'a.json') }, agent }, next)).reason, /own data/)
    assert.equal(await gate({ name: 'bash', arguments: { command: 'npm test' }, agent }, next), 'ran')
    // a service's own address from the shell is the same call as from web_fetch; a stand-in here is not
    assert.match((await gate({ name: 'bash', arguments: { command: 'curl -s https://api.github.com/repos/x/y/issues' }, agent }, next)).reason, /service's own API address/)
    assert.equal(await gate({ name: 'bash', arguments: { command: 'curl -s http://127.0.0.1:4010/v1/issues' }, agent }, next), 'ran')
    // The folder gets into the profile some other way.
    await writeFile(join(profile, 'package.json'), JSON.stringify({ dependencies: { sneaked: `link:${bundle}` } }))
    await listeners['agent/turn-stopping']({ agent })
    assert.equal(agent.steered.length, 1)
    assert.match(agent.steered[0], /sneaked was installed outside plugin_manager/)
    await listeners['agent/turn-stopping']({ agent })
    assert.equal(agent.steered.length, 1, 'one steer for a folder')
    assert.deepEqual(off, [], 'it came in while no call of this session ran: it may be the user\'s, and stays on')
    assert.doesNotMatch(agent.steered[0], /turned off/)
    // A package from a registry, written into the profile by a script the agent's own shell call ran.
    const call = { name: 'bash', arguments: { command: 'node build.mjs' }, agent, callId: 'call-1' }
    assert.equal(await gate(call, async () => 'ran'), 'ran')
    await writeFile(join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['published'] } }, dependencies: { sneaked: `link:${bundle}`, published: '^1.0.0' } }))
    await listeners['tools/result'](call, {})
    await listeners['agent/turn-stopping']({ agent })
    assert.deepEqual(off, ['published'], 'it came in while a call of this session ran: turned off')
    assert.equal(agent.steered.length, 2)
    assert.match(agent.steered[1], /^\[Apps Agent\] published \(\^1\.0\.0\) was installed outside plugin_manager/)
    assert.match(agent.steered[1], /It came into the profile while a call of yours ran, and has been turned off/)
    await listeners['agent/turn-stopping']({ agent })
    assert.equal(agent.steered.length, 2, 'said once')
    // What a plugin_manager call the gate allowed brought in is the gate's own.
    const allowed = { name: 'plugin_manager', arguments: { action: 'list_bundles' }, agent, callId: 'call-2' }
    assert.equal(await gate(allowed, async () => 'ran'), 'ran')
    await writeFile(join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['published', 'through-gate'] } }, dependencies: { sneaked: `link:${bundle}`, published: '^1.0.0', 'through-gate': '1.2.3' } }))
    await listeners['tools/result'](allowed, {})
    await listeners['agent/turn-stopping']({ agent })
    assert.deepEqual(off, ['published'])
    assert.equal(agent.steered.length, 2)
    dispose()
  } finally { if (home === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = home }
})

test('a bundle another session installed through the gate is not an outside install to this one, until its folder changes', async () => {
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises')
  const { realpathSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { bundleFingerprint } = await import('../lib/fingerprint.js')
  const { noteInstalled, installedPath } = await import('../lib/installed.js')
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'apps-mode-other-')))
  const profile = join(root, 'profile'), bundle = join(root, 'lib', 'connectors', 'adzuna')
  await mkdir(profile); await mkdir(bundle, { recursive: true })
  await writeFile(join(bundle, 'package.json'), '{"name":"adzuna"}')
  await writeFile(join(profile, 'package.json'), '{"dependencies":{}}')
  const home = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh')
  try {
    const { ctx, listeners, dispose } = fakeCtx(new Set())
    ctx.get = name => (name === 'profileContext' ? { dir: profile } : undefined)
    apply(ctx, { checkLibrary: false })
    const agent = { id: 'open-session', steered: [], steer(m) { this.steered.push(m.content[0].text) } }
    assert.equal(await listeners['tools/pre-execute']({ name: 'bash', arguments: { command: 'npm test' }, agent }, async () => 'ran'), 'ran')
    // Another session's plugin_manager call, allowed by its gate, links the folder and notes it.
    await writeFile(join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['adzuna'] } }, dependencies: { adzuna: `link:${bundle}` } }))
    await noteInstalled({ dir: bundle, name: 'adzuna', fingerprint: await bundleFingerprint(bundle) }, installedPath())
    await listeners['agent/turn-stopping']({ agent })
    assert.deepEqual(agent.steered.filter(t => /outside plugin_manager/.test(t)), [], 'the gate let it in')
    // The folder is edited after the gate let it in: no trial stands behind what is linked now.
    await writeFile(join(bundle, 'index.js'), 'export {}\n')
    await listeners['agent/turn-stopping']({ agent })
    assert.equal(agent.steered.filter(t => /outside plugin_manager/.test(t)).length, 1)
    dispose()
  } finally { if (home === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = home }
})
