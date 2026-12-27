/**
 * The bundle library (src/library.ts): what is on its shelves, when a bundle may be installed
 * with no new trial, and what its remote has new. Run against real git repositories in a temp folder.
 */
import { test } from 'node:test'
import { trialKey, twinProblem } from '../lib/evidence.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostsIn, itemHosts, libraryFault, libraryRoot, listLibrary, reuseState, committed, unbumped, updates, updatesNote, lastAsked, renderLibrary, libraryItem, bundleDir, entryPath } from '../lib/library.js'
import { bundleFingerprint } from '../lib/fingerprint.js'
import { installGate } from '../lib/gate.js'
import { emptyRecord } from '../lib/runs.js'

test('twin evidence binds the full trial and a distinct bundle', () => {
  const args = { dir: './app', screen: [{ action: 'expect', text: '10 rows' }], settings: { port: 1010 } }
  const pass = { at: '1', dir: '/app', ok: true, kind: 'app', fingerprint: 'a', trialKey: trialKey(args, 'app', []) }
  const twin = { ...pass, at: '2', dir: '/app-twin', ok: false, fingerprint: 'b', why: '✗ screen: wrong count' }
  const check = changes => twinProblem({ tools: [] }, pass, { ...twin, ...changes })
  assert.equal(check({ trialKey: trialKey({ ...args, dir: './app-twin' }, 'app', []) }), undefined)
  assert.match(check({ fingerprint: 'a' }), /same fingerprint/)
  assert.match(check({ trialKey: undefined }), /lacks complete/)
  for (const changed of [{ screen: [{ action: 'expect', text: '0 rows' }] }, { settings: { port: 2020 } }, { forbid_tools: ['x'] }]) {
    assert.match(check({ trialKey: trialKey({ ...args, ...changed }, 'app', []) }), /inputs differ/)
  }
  assert.match(check({ trialKey: trialKey(args, 'app', [{ dir: '/connector', fingerprint: 'b' }]) }), /inputs differ/)
})

const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'apps-library-')))

function bundle(root, shelf, name, version, body = 'export const a = 1\n') {
  const dir = join(root, shelf, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }))
  writeFileSync(join(dir, 'index.mjs'), body)
  return dir
}
const entry = (root, shelf, name, front) => writeFileSync(join(root, shelf, `${name}.md`), `---\ntitle: ${name}\nuse_when: the app talks to ${name}\n${front}\ndsh: '>=0.2.2-rc.3 <0.3.0'\nchecked: 2026-12-02\n---\n## Do\n- a\n`)
const proven = fp => `status: proven\nevidence:\n  - session: s\n    trial: 1\n    fingerprint: ${fp}\n    twin: { trial: 2, fingerprint: ffff, broke: x, failed_on: y }`

/** A runs root whose session `s` holds trial 1 (passing, on `fp`) and trial 2 (its twin, failing the same trial), each changed by `over`. */
function runsWith(fp, over = {}) {
  const runs = tmp()
  const call = (at, dir, more = {}) => ({ at, tool: 'apps_trial', args: { dir, task: 'list the open deals', expect_tool: 'list_deals', expect_text: 'Acme', ...more } })
  const record = {
    ...emptyRecord('s', 'apps'),
    tools: [call('2026-12-02T08:00:00.000Z', './hubspot'), call('2026-12-02T08:02:00.000Z', './hubspot-twin', over.twinArgs)],
    trials: [
      { at: '2026-12-02T08:01:00.000Z', dir: '/w/hubspot', ok: true, folder: '/r/s/trials/1', kind: 'task', fingerprint: fp, ...over.pass },
      { at: '2026-12-02T08:03:00.000Z', dir: '/w/hubspot-twin', ok: false, folder: '/r/s/trials/2', kind: 'task', fingerprint: 'ffff', why: 'Trial FAILED\nexpected text in the answer: NO', ...over.twin },
    ],
  }
  record.trials[1].with ??= record.trials[0].with
  record.trials.forEach((t, i) => { t.trialKey = trialKey(record.tools[i].args, t.kind, t.with) })
  mkdirSync(join(runs, 's'))
  writeFileSync(join(runs, 's', 'run.json'), JSON.stringify(record))
  return runs
}

test('the library is the folder that exists: the setting, then the environment, then <dsh home>/dsh-apps/library', () => {
  const home = tmp()
  assert.equal(libraryRoot(undefined, { DSH_HOME: home }), undefined)
  mkdirSync(join(home, 'dsh-apps', 'library'), { recursive: true })
  assert.equal(libraryRoot(undefined, { DSH_HOME: home }), join(home, 'dsh-apps', 'library'))
  const other = tmp()
  assert.equal(libraryRoot(undefined, { DSH_HOME: home, DSH_APPS_LIBRARY: other }), other)
  assert.equal(libraryRoot(home, { DSH_APPS_LIBRARY: other }), home)
  assert.equal(libraryRoot(join(home, 'missing'), {}), undefined)
  assert.equal(bundleDir('/l', { name: 'x', role: 'connector' }), '/l/connectors/x')
  assert.equal(entryPath('/l', { name: 'x', role: 'app' }), '/l/apps/x.md')
  rmSync(home, { recursive: true }); rmSync(other, { recursive: true })
})

test('a library that is there and out of reach is told apart from one the user never made', () => {
  // libraryRoot answers with a path or nothing, so a folder it cannot read reads as no library at
  // all. A build then goes to the working directory and is thrown away with the run, and the only
  // thing said about it is that the user has no library. libraryFault is what there is to say.
  const home = tmp()
  mkdirSync(join(home, 'dsh-apps', 'library'), { recursive: true })
  assert.equal(libraryFault(undefined, { DSH_HOME: home }), undefined, 'a library in order has nothing to report')
  assert.equal(libraryFault(join(home, 'missing'), {}), undefined, 'a user who has no library yet is the ordinary case, not a fault')
  // a link whose target is gone
  symlinkSync(join(home, 'missing'), join(home, 'link'))
  assert.match(libraryFault(join(home, 'link'), {}), /a link whose target is not there/)
  // a file where the folder should be
  const file = join(home, 'library-file')
  writeFileSync(file, '')
  assert.match(libraryFault(file, {}), /is a file, not a folder/)
  // a path that cannot be walked: the folder above it is a file (ENOTDIR). libraryRoot says the same
  // as it says for a library nobody made; the fault names the path, the reason and what follows.
  const under = join(file, 'library')
  assert.equal(libraryRoot(under, {}), undefined)
  const fault = libraryFault(under, {})
  assert.match(fault, /ENOTDIR/)
  assert.match(fault, /cannot be read/)
  assert.match(fault, /built in the working directory/)
  assert.ok(fault.includes(under), 'the fault names the path it looked at')
  assert.match(fault, /`library` setting of the mode row `apps-mode`/, 'and where that path came from')
  assert.match(libraryFault(undefined, { DSH_APPS_LIBRARY: under }), /DSH_APPS_LIBRARY/, 'the environment is named when it is what set it')
  rmSync(home, { recursive: true })
})

test('a bundle whose package.json does not parse is listed with the reason, beside the others', async () => {
  const root = tmp()
  bundle(root, 'connectors', 'hubspot', '0.1.0')
  writeFileSync(join(bundle(root, 'apps', 'leads', '0.1.0'), 'package.json'), '{ bad')
  const items = await listLibrary(root, bundleFingerprint)
  assert.deepEqual(items.map(i => i.name), ['leads', 'hubspot'])
  assert.match((await reuseState(root, items[0])).why, /package\.json does not parse/)
  rmSync(root, { recursive: true })
})

test('a bundle is reusable as it is only when proven on its fingerprint, on this dsh, and committed', async () => {
  const root = tmp()
  sh(root, 'init', '-q')
  const dir = bundle(root, 'connectors', 'hubspot', '0.1.0')
  bundle(root, 'apps', 'leads', '0.1.0')
  bundle(root, 'connectors', 'hubspot-twin', '0.1.0')
  const item = async name => (await listLibrary(root, bundleFingerprint)).find(i => i.name === name)
  assert.deepEqual((await listLibrary(root, bundleFingerprint)).map(i => `${i.role}/${i.name}`), ['app/leads', 'connector/hubspot'], 'a twin is not a bundle')
  let runs = tmp()
  const state = async (name = 'hubspot', dsh = '0.2.2-rc.3') => reuseState(root, await item(name), { dshVersion: dsh, runs })
  assert.deepEqual(await state(), { asIs: false, why: 'it has no entry' })
  entry(root, 'connectors', 'hubspot', 'status: proposed')
  assert.match((await state()).why, /proposed, not proven/)
  entry(root, 'connectors', 'hubspot', proven('0000'))
  assert.match((await state()).why, /changed since the trial/)
  // a fingerprint cut to its start names no trial: it is said to be cut short, not taken for a change to the folder
  entry(root, 'connectors', 'hubspot', proven((await bundleFingerprint(dir)).slice(0, 16)))
  assert.match((await state()).why, /the start of the folder's and not the whole of it/)
  entry(root, 'connectors', 'hubspot', proven(await bundleFingerprint(dir)))
  assert.match((await state()).why, /not committed/)
  // writing the entry beside the bundle did not change the bundle's fingerprint
  assert.equal((await item('hubspot')).fingerprint, await bundleFingerprint(dir))
  sh(root, 'add', '-A'); sh(root, 'commit', '-q', '-m', 'first')
  // the entry's word is not enough: the run record it names must be here and bear it out
  assert.match((await state()).why, /its evidence is not on this machine/)
  const fp = await bundleFingerprint(dir)
  runs = runsWith(fp)
  const candidate = await item('hubspot')
  candidate.evidence.unshift(fp.slice(0, 16))
  candidate.proofs.unshift({ ...candidate.proofs[0], session: 'absent' })
  assert.equal((await reuseState(root, candidate, { runs })).asIs, true)
  const stale = runsWith(fp, { pass: { with: [{ dir, fingerprint: 'old' }] } })
  assert.match((await reuseState(root, await item('hubspot'), { runs: stale })).why, /connector changed/)
  assert.deepEqual(await state(), { asIs: true, against: 'stand-in' })
  for (const [over, why] of [
    [{ pass: { fingerprint: 'eeee' } }, /trial 1 of s was of another fingerprint/],
    [{ pass: { ok: false } }, /trial 1 of s did not pass/],
    [{ twin: { at: '2026-12-02T07:00:00.000Z' } }, /ran before the passing trial/],
    [{ twinArgs: { task: 'say Acme' } }, /not the same trial: the kind or inputs differ/],
    [{ twin: { why: 'Trial FAILED\nplugin loaded: NO' } }, /failed to load/],
    [{ twin: { ok: true } }, /it passed/],
    [{ twin: { folder: '/r/s/trials/9' } }, /no trial 2 \(the twin\)/],
  ]) { runs = runsWith(fp, over); assert.match((await state()).why, why) }
  // what it was proven against is read from the record; an entry that claims the real service is held to it
  runs = runsWith(fp)
  assert.equal((await state()).against, 'stand-in')
  runs = runsWith(fp, { pass: { real: ['apiKey'] } })
  assert.equal((await state()).against, 'real')
  const claims = async () => reuseState(root, { ...(await item('hubspot')), provenAgainst: 'real' }, { dshVersion: '0.2.2-rc.3', runs })
  assert.deepEqual(await claims(), { asIs: true, against: 'real' })
  runs = runsWith(fp)
  assert.match((await claims()).why, /says it was proven against the real service, and the record of s shows no passing trial/)
  const shown = async against => renderLibrary(root, [{ ...(await item('hubspot')), asIs: true, against, installed: false, unbumped: false }], { checked: false, why: 'x' })
  assert.match(await shown('stand-in'), /Reusable as it is \(proven against a stand-in only/)
  assert.match(await shown('real'), /Reusable as it is \(proven against the real service\)/)
  assert.equal((await item('hubspot')).useWhen, 'the app talks to hubspot')
  assert.match((await state('hubspot', '0.3.1')).why, /proven on dsh .* and this is 0\.3\.1/)
  assert.equal((await libraryItem(root, dir, bundleFingerprint)).name, 'hubspot')
  assert.equal(await libraryItem(root, tmpdir(), bundleFingerprint), undefined)

  // the gate: a library bundle never trialled in this session installs on its entry; nothing else does
  const gate = (target, provenFn) => installGate({ tool: 'plugin_manager', args: { action: 'install_bundle', target }, cwd: root, record: emptyRecord('s', 'apps'), fingerprint: bundleFingerprint, requiredKind: async () => 'task', declaredTools: async () => [], proven: provenFn })
  const check = async d => { const i = await libraryItem(root, d, bundleFingerprint); return i && (await reuseState(root, i, { dshVersion: '0.2.2-rc.3', runs })).asIs ? { fingerprint: i.fingerprint } : undefined }
  assert.equal((await gate(dir, check)).kind, 'allow')
  assert.equal((await gate(join(root, 'apps', 'leads'), check)).kind, 'deny', 'no entry')
  assert.equal((await gate(dir, undefined)).kind, 'deny', 'no library')

  // changed after the commit: a trial is needed again, and the version must rise
  writeFileSync(join(dir, 'index.mjs'), 'export const a = 2\n')
  assert.equal((await state()).asIs, false)
  assert.equal((await gate(dir, check)).kind, 'deny')
  assert.equal(await committed(root, await item('hubspot')), false)
  assert.equal(await unbumped(root, await item('hubspot')), true)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'hubspot', version: '0.1.1' }))
  assert.equal(await unbumped(root, await item('hubspot')), false)
  rmSync(root, { recursive: true })
})

test('an entry whose frontmatter does not parse is said to, not taken for no entry', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'apps-lib-yaml-')))
  mkdirSync(join(root, 'connectors', 'hn'), { recursive: true })
  writeFileSync(join(root, 'connectors', 'hn', 'package.json'), '{"name":"hn","version":"0.1.0"}')
  writeFileSync(join(root, 'connectors', 'hn.md'), '---\ntitle: HN\nuse_when: an app needs Hacker News "Ask HN: Who is hiring?" posts\nstatus: proven\n---\n')
  const [item] = await listLibrary(root, bundleFingerprint)
  assert.match(item.entryError, /^its frontmatter does not parse as YAML \(.+\)\. A value that holds ": " or starts with a quote must be in quotes as a whole/)
  assert.equal(item.status, undefined)
  assert.match((await reuseState(root, item)).why, /^its entry is there, and its frontmatter does not parse as YAML/)
  assert.match(renderLibrary(root, [{ ...item, asIs: false, why: 'x', installed: false, unbumped: false }], { checked: false, why: 'no remote', behind: 0, bundles: [] }), /hn 0\.1\.0 \(connector\): its entry does not parse\./)
  // Quoted, it reads.
  writeFileSync(join(root, 'connectors', 'hn.md'), '---\ntitle: HN\nuse_when: "an app needs Hacker News \\"Ask HN: Who is hiring?\\" posts"\nstatus: proven\n---\n')
  const [fixed] = await listLibrary(root, bundleFingerprint)
  assert.equal(fixed.entryError, undefined)
  assert.equal(fixed.status, 'proven')
  rmSync(root, { recursive: true, force: true })
})

test('a connector\'s service is the hosts its entry and its own source name, test and documentation hosts aside', async () => {
  assert.deepEqual([...hostsIn('base https://hacker-news.firebaseio.com/v0, docs https://github.com/HackerNews/API, test http://127.0.0.1:4610 and https://example.com/x')], ['hacker-news.firebaseio.com'])
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'apps-lib-hosts-')))
  mkdirSync(join(root, 'connectors', 'hn-hiring', 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(root, 'connectors', 'hn-hiring', 'package.json'), '{"name":"hn-hiring","version":"0.1.0"}')
  writeFileSync(join(root, 'connectors', 'hn-hiring', 'index.js'), "const BASE = 'https://hacker-news.firebaseio.com/v0'")
  writeFileSync(join(root, 'connectors', 'hn-hiring', 'node_modules', 'x', 'index.js'), "fetch('https://registry.other.io')")
  writeFileSync(join(root, 'connectors', 'hn-hiring.md'), '---\ntitle: HN\n---\nSources: https://news.ycombinator.com/item?id=1\n')
  const [item] = await listLibrary(root, bundleFingerprint)
  assert.deepEqual([...await itemHosts(item)].sort(), ['hacker-news.firebaseio.com', 'news.ycombinator.com'])
  rmSync(root, { recursive: true, force: true })
})

test('a library entry that names its session by the id alone still finds the session\'s run record', async () => {
  const { readRecord } = await import('../lib/runs.js')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'apps-lib-runs-')))
  const id = '58ca94cb-c96c-4e00-b23a-af2b27f68963'
  mkdirSync(join(root, `session-${id}`), { recursive: true })
  writeFileSync(join(root, `session-${id}`, 'run.json'), JSON.stringify({ sessionId: `session-${id}`, trials: [] }))
  assert.equal((await readRecord(`session-${id}`, root)).sessionId, `session-${id}`)
  assert.equal((await readRecord(id, root)).sessionId, `session-${id}`, 'the bare id, as an entry may write it')
  assert.equal(await readRecord('nothing-here', root), undefined)
  rmSync(root, { recursive: true, force: true })
})

test('updates: what the remote has that this copy does not, by bundle and version, without taking it', async () => {
  const base = tmp()
  const remote = join(base, 'remote.git'), mine = join(base, 'mine'), theirs = join(base, 'theirs')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
  execFileSync('git', ['clone', '-q', remote, theirs], { stdio: 'ignore' })
  sh(theirs, 'checkout', '-q', '-b', 'main')
  bundle(theirs, 'connectors', 'hubspot', '0.1.0'); entry(theirs, 'connectors', 'hubspot', 'status: proposed')
  sh(theirs, 'add', '-A'); sh(theirs, 'commit', '-q', '-m', 'one'); sh(theirs, 'push', '-q', '-u', 'origin', 'main')
  execFileSync('git', ['clone', '-q', remote, mine], { stdio: 'ignore' })
  assert.deepEqual(await updates(mine), { checked: true, behind: 0, bundles: [] })

  bundle(theirs, 'connectors', 'hubspot', '0.2.0', 'export const a = 3\n')
  bundle(theirs, 'apps', 'leads', '0.1.0')
  mkdirSync(join(theirs, 'plugins'), { recursive: true }); entry(theirs, 'plugins', 'word-count', 'status: proposed')
  sh(theirs, 'add', '-A'); sh(theirs, 'commit', '-q', '-m', 'two'); sh(theirs, 'push', '-q')

  // without a fetch this copy has not heard of it
  assert.equal((await updates(mine, { fetch: false })).behind, 0)
  const up = await updates(mine)
  assert.equal(up.behind, 1)
  assert.deepEqual(up.bundles, [
    { role: 'app', name: 'leads', to: '0.1.0', change: 'new' },
    { role: 'connector', name: 'hubspot', from: '0.1.0', to: '0.2.0', change: 'updated' },
    { role: 'plugin', name: 'word-count', change: 'entry' },
  ])
  // once asked, the answer stays in the clone: a build reads it with no network call
  assert.deepEqual(await updates(mine, { fetch: false }), up)
  assert.equal(lastAsked.get(mine).ok, true)
  // the note Apps Agent's sessions carry, and none when there is nothing new
  assert.match(updatesNote(mine, up), /^# Library updates\n\nThe bundle library's remote has updates this copy does not have: leads 0\.1\.0 \(app\): new; hubspot \(connector\): 0\.1\.0 → 0\.2\.0; word-count \(plugin\): its entry changed\. Say so to the user in one line at the start of your first reply/)
  assert.equal(updatesNote(mine, { checked: true, behind: 0, bundles: [] }), undefined)
  assert.equal(updatesNote(mine, { checked: false, why: 'x', behind: 0, bundles: [] }), undefined)
  // nothing was taken
  assert.equal((await listLibrary(mine, bundleFingerprint)).find(i => i.name === 'hubspot').version, '0.1.0')
  const items = (await listLibrary(mine, bundleFingerprint)).map(i => ({ ...i, asIs: false, why: 'its entry is proposed, not proven', installed: true, unbumped: false }))
  const text = renderLibrary(mine, items, up)
  assert.match(text, /- hubspot 0\.1\.0 \(connector, installed here\): use when the app talks to hubspot\. Needs a passing trial before it is installed: its entry is proposed, not proven\. Entry: .*connectors\/hubspot\.md/)
  assert.match(text, /Updates on the remote \(1 commit not in this copy\):\n  - leads 0\.1\.0 \(app\): new\n  - hubspot \(connector\): 0\.1\.0 → 0\.2\.0\n  - word-count \(plugin\): its entry changed\nTell the user\. Take them only when the user says so/)
  assert.match(renderLibrary(mine, [], { checked: true, behind: 0, bundles: [] }), /\(nothing built yet\)\nUpdates on the remote: none/)

  // a folder that is not a clone, or has no remote, is said to be unchecked
  const plain = tmp()
  assert.deepEqual(await updates(plain), { checked: false, why: 'the library is not a git repository', behind: 0, bundles: [] })
  sh(plain, 'init', '-q')
  assert.match((await updates(plain)).why, /no remote branch/)
  rmSync(base, { recursive: true }); rmSync(plain, { recursive: true })
})

test('a stand-in kept beside a connector belongs to that connector in the list of updates, and is no bundle', async () => {
  const base = tmp()
  const remote = join(base, 'remote.git'), mine = join(base, 'mine'), theirs = join(base, 'theirs')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
  execFileSync('git', ['clone', '-q', remote, theirs], { stdio: 'ignore' })
  sh(theirs, 'checkout', '-q', '-b', 'main')
  bundle(theirs, 'connectors', 'hubspot', '0.1.0'); entry(theirs, 'connectors', 'hubspot', 'status: proposed')
  sh(theirs, 'add', '-A'); sh(theirs, 'commit', '-q', '-m', 'one'); sh(theirs, 'push', '-q', '-u', 'origin', 'main')
  execFileSync('git', ['clone', '-q', remote, mine], { stdio: 'ignore' })
  writeFileSync(join(theirs, 'connectors', 'hubspot.stand-in.mjs'), 'export {}\n')
  sh(theirs, 'add', '-A'); sh(theirs, 'commit', '-q', '-m', 'stand-in'); sh(theirs, 'push', '-q')
  assert.deepEqual((await updates(mine)).bundles, [{ role: 'connector', name: 'hubspot', change: 'entry' }])
  // on the shelf it is a file, so the library lists one bundle, and the bundle's fingerprint does not know of it
  const before = (await listLibrary(theirs, bundleFingerprint))
  assert.deepEqual(before.map(i => i.name), ['hubspot'])
  writeFileSync(join(theirs, 'connectors', 'hubspot.stand-in.mjs'), 'export const changed = 1\n')
  assert.equal((await listLibrary(theirs, bundleFingerprint))[0].fingerprint, before[0].fingerprint)
  rmSync(base, { recursive: true, force: true })
})

test('a passing trial leaves a receipt under its fingerprint, and a trial is numbered by its folder', async () => {
  const { writeReceipt, readReceipts, trialNumber } = await import('../lib/evidence.js')
  const root = join(tmp(), 'receipts')
  await writeReceipt('abcd', { session: 's', trial: 3, at: '2026-12-02T08:01:00.000Z', kind: 'task', task: 'list the deals', settings: ['baseUrl'] }, root)
  await writeReceipt('abcd', { session: 't', trial: 1, at: '2026-12-03T08:01:00.000Z', kind: 'task', real: ['apiKey'] }, root)
  assert.deepEqual((await readReceipts('abcd', root)).map(r => `${r.session}/${r.trial}`), ['s/3', 't/1'])
  assert.deepEqual(await readReceipts('none', root), [])
  assert.equal(trialNumber({ folder: '/home/dsh-apps/runs/s/trials/12' }), 12)
  assert.equal(trialNumber({ folder: '' }), undefined, 'a trial a failing check stopped has no number')
})
