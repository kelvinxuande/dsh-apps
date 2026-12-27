/**
 * What the gate let in is checked again (src/installed.ts): a bundle whose folder changed after
 * its install is turned off once, named to Apps Agent's sessions, and let back in only by the gate.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { noteInstalled, readInstalled, recheck, changedNote } from '../lib/installed.js'
import { bundleFingerprint } from '../lib/fingerprint.js'
import { installedInProfile, linkedFolders } from '../lib/runtime.js'
import { apply } from '../lib/mode.js'
import { noteTrial } from '../lib/runs.js'

function home() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'apps-installed-')))
  const profile = join(root, 'profile'), dir = join(root, 'ws', 'word-count')
  mkdirSync(profile); mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"name":"word-count"}')
  writeFileSync(join(dir, 'index.js'), 'export const v = 1\n')
  const select = on => writeFileSync(join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: on ? ['word-count'] : [] } }, dependencies: { 'word-count': `link:${dir}` } }))
  select(true)
  return { root, profile, dir, select, path: join(root, 'dsh', 'dsh-apps', 'installed.json') }
}

test('a linked but disabled connector cannot satisfy the install gate', async () => {
  const { profile, dir, select } = home()
  mkdirSync(join(profile, 'node_modules'))
  symlinkSync(dir, join(profile, 'node_modules', 'word-count'), 'dir')
  assert.equal(await installedInProfile(dir, profile), true)
  select(false)
  assert.equal(await installedInProfile(dir, profile), false)
})

test('a bundle changed after its install is turned off once, and named until it is installed again', async () => {
  const { profile, dir, select, path } = home()
  await noteInstalled({ dir, name: 'word-count', fingerprint: await bundleFingerprint(dir) }, path)
  const off = []
  const check = () => recheck({ profile, linked: linkedFolders(profile), fingerprint: bundleFingerprint, turnOff: async name => { off.push(name); select(false) }, path })
  assert.deepEqual(await check(), [], 'unchanged: nothing to say')
  writeFileSync(join(dir, 'index.js'), 'export const v = 2\n')
  const changed = await check()
  assert.deepEqual(changed.map(c => [c.name, c.on]), [['word-count', false]])
  assert.deepEqual(off, ['word-count'])
  assert.match(changedNote(changed, true), /word-count .* turned off.*apps_trial.*install_bundle/s)
  // the same change does not turn it off twice: a user who turns it on again has accepted it
  select(true)
  const again = await check()
  assert.deepEqual(off, ['word-count'])
  assert.equal(changedNote(again, true), '')
  // a further change does
  writeFileSync(join(dir, 'index.js'), 'export const v = 3\n')
  await check()
  assert.deepEqual(off, ['word-count', 'word-count'])
  // put back as it was let in, then the same change made again: that is a new change
  select(true)
  writeFileSync(join(dir, 'index.js'), 'export const v = 1\n')
  assert.deepEqual(await check(), [])
  writeFileSync(join(dir, 'index.js'), 'export const v = 3\n')
  await check()
  assert.deepEqual(off, ['word-count', 'word-count', 'word-count'])
  // installed again through the gate: noted as it is now, nothing to say
  await noteInstalled({ dir, name: 'word-count', fingerprint: await bundleFingerprint(dir) }, path)
  assert.deepEqual(await check(), [])
  assert.equal((await readInstalled(path)).length, 1)
  // with no way to turn a bundle off, the note says it is still running
  writeFileSync(join(dir, 'index.js'), 'export const v = 4\n')
  assert.match(changedNote(await recheck({ profile, linked: linkedFolders(profile), fingerprint: bundleFingerprint, path }), false), /still running/)
})

test('the mode row notes an install the gate allows, turns a changed bundle off at the next session, and gates turning it on', async () => {
  const { root, profile, dir, select } = home()
  const before = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh')
  try {
    const listeners = {}, sections = [], off = []
    const ctx = {
      get: name => name === 'profileContext' ? { dir: profile } : name === 'pluginManager' ? { setBundleEnabled: async (name, on) => { if (!on) { off.push(name); select(false) } } } : undefined,
      on: (event, listener) => { listeners[event] = listener; return () => {} },
      systemPrompt: { section: s => sections.push(s) },
      tools: { register: () => () => {}, restrict: () => () => {} },
      effect: () => {},
    }
    apply(ctx, { checkLibrary: false })
    const note = () => sections.find(s => s.name === 'apps:changed-bundles').text()
    const gate = listeners['tools/pre-execute']
    const next = async () => 'ran'
    const pass = async session => noteTrial(session, { at: new Date().toISOString(), dir, ok: true, folder: '', kind: 'task', fingerprint: await bundleFingerprint(dir) })
    await pass('one')
    // the call as dsh runs it: the gate decides, the tool runs, the result is observed
    let calls = 0
    const call = async (exec, then = next, result = {}) => { const e = { ...exec, callId: `call-${++calls}` }; const decision = await gate(e, then); if (decision === 'ran') await listeners['tools/result'](e, result); return decision }
    const install = { name: 'plugin_manager', arguments: { action: 'install_bundle', target: dir }, agent: { id: 'one' } }
    // an install the gate allows and that then fails is not noted
    assert.equal(await call(install, next, { isError: true }), 'ran')
    assert.deepEqual(await readInstalled(), [])
    // nor is one that ended without the profile linking the folder
    const linked = readFileSync(join(profile, 'package.json'), 'utf8')
    writeFileSync(join(profile, 'package.json'), '{}')
    assert.equal(await call(install), 'ran')
    assert.deepEqual(await readInstalled(), [])
    writeFileSync(join(profile, 'package.json'), linked)
    const approved = await bundleFingerprint(dir)
    assert.equal(await call(install, async () => {
      writeFileSync(join(dir, 'index.js'), 'export const v = 2\n')
      return 'ran'
    }), 'ran')
    assert.equal((await readInstalled())[0].fingerprint, approved)
    assert.deepEqual(off, ['word-count'])
    writeFileSync(join(dir, 'index.js'), 'export const v = 1\n')
    select(true)
    off.length = 0
    assert.equal(await call(install), 'ran')
    assert.equal((await readInstalled()).length, 1)
    assert.equal(note(), '')
    // edited after the install; the next session's first call finds it
    writeFileSync(join(dir, 'index.js'), 'export const v = 2\n')
    assert.equal(await gate({ name: 'bash', arguments: { command: 'ls' }, agent: { id: 'two' } }, next), 'ran')
    assert.deepEqual(off, ['word-count'])
    assert.match(note(), /word-count/)
    // turning it on is an install: refused untrialled, allowed after a passing trial of it as it is
    const turnOn = { name: 'plugin_manager', arguments: { action: 'set_bundle', target: 'word-count', enabled: true }, agent: { id: 'two' } }
    assert.match((await call(turnOn, next)).reason, /has not been trialled[\s\S]*turned off because its folder changed/)
    await pass('two')
    assert.equal(await call(turnOn, async () => { select(true); return 'ran' }), 'ran')
    assert.equal(note(), '')
  } finally { if (before === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = before }
})

test('concurrent writers preserve entries and corrupt history is never overwritten', async () => {
  const { path, dir } = home()
  const note = n => noteInstalled({ dir: dir + n, name: 'sample' + n, fingerprint: 'x' }, path)
  await Promise.all([1, 2, 3, 4].map(note))
  assert.equal((await readInstalled(path)).length, 4)
  writeFileSync(path, '{')
  await assert.rejects(note(5))
  assert.equal(readFileSync(path, 'utf8'), '{')
})

test('a failed disable warns and retries', async () => {
  const { path, dir, profile, select } = home()
  await noteInstalled({ dir, name: 'word-count', fingerprint: 'old' }, path)
  const check = turnOff => recheck({ path, profile, linked: linkedFolders(profile), fingerprint: bundleFingerprint, turnOff })
  assert.match(changedNote(await check(async () => { throw Error('busy') }), true), /still running/)
  assert.equal((await check(async () => select(false)))[0].on, false)
})
