import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { carryRecords, chainVerdict, commitLibrary, gitIn, isolateLibrary, libraryState, makeLibrary, resetLibrary, reuseFacts } from '../bench/library-tier.mjs'

test('shared runs reject dirty input and isolate resets and commits from later user work', async t => {
  const root = await mkdtemp(join(tmpdir(), 'apps-shared-test-'))
  await makeLibrary(root)
  const note = join(root, 'notes.txt')
  await writeFile(note, 'before')
  await assert.rejects(isolateLibrary(root), /clean library/)
  await commitLibrary(root, 'Keep the note')
  const shared = await isolateLibrary(root)
  t.after(shared.dispose)
  await writeFile(join(shared.dir, 'apps', 'rejected.md'), 'failed')
  await writeFile(note, 'edited')
  await resetLibrary(shared.dir)
  assert.equal(await readFile(note, 'utf8'), 'edited')
  await writeFile(join(shared.dir, 'apps', 'accepted.md'), 'passed')
  await commitLibrary(shared.dir, 'Accept')
  await assert.rejects(shared.publish(), /clean library/)
  assert.equal(await readFile(note, 'utf8'), 'edited')
  await writeFile(note, 'before')
  await shared.publish()
  assert.equal(await readFile(join(root, 'apps', 'accepted.md'), 'utf8'), 'passed')
  assert.deepEqual(await readdir(join(root, 'apps')), ['.gitkeep', 'accepted.md'])
})

test('a chain starts on an empty library in git, and the driver commits what each step left in it, node_modules aside', async () => {
  const root = await mkdtemp(join(tmpdir(), 'apps-library-test-'))
  await makeLibrary(root)
  assert.deepEqual((await readdir(root)).sort(), ['.git', '.gitignore', 'README.md', 'apps', 'connectors', 'plugins'])
  assert.match((await gitIn(root, ['log', '--oneline'])).out, /An empty library/)
  assert.equal(await commitLibrary(root, 'nothing'), undefined, 'nothing changed: no commit')
  await mkdir(join(root, 'connectors', 'hacker-news', 'node_modules', 'x'), { recursive: true })
  await writeFile(join(root, 'connectors', 'hacker-news', 'package.json'), '{"name":"hacker-news","version":"0.1.0"}')
  await writeFile(join(root, 'connectors', 'hacker-news', 'node_modules', 'x', 'index.js'), '')
  await writeFile(join(root, 'connectors', 'hacker-news.md'), '---\nstatus: proven\n---\n')
  const c = await commitLibrary(root, 'After step 1')
  assert.deepEqual(c.files.sort(), ['connectors/hacker-news.md', 'connectors/hacker-news/package.json'])
  assert.equal((await gitIn(root, ['status', '--porcelain'])).out, '')
})

test('a library of many files is read whole: git\'s answer is not cut short', async () => {
  const root = join(await mkdtemp(join(tmpdir(), 'bench-library-')), 'library')
  await makeLibrary(root)
  // More paths than Node's default output buffer holds: `git ls-files` must still answer, or a reset
  // of the library would read git's own failure as an empty library and delete what it does not see.
  const many = join(root, 'connectors', 'big')
  await mkdir(many, { recursive: true })
  await Promise.all(Array.from({ length: 12_000 }, (_, i) => writeFile(join(many, `f${i}${'-'.repeat(80)}.txt`), 'x')))
  await commitLibrary(root, 'A big connector')
  const tracked = await gitIn(root, ['ls-files'])
  assert.equal(tracked.code, 0, tracked.out.slice(0, 200))
  assert.ok(tracked.out.length > 1_000_000, `${tracked.out.length} characters`)
  await resetLibrary(root)
  assert.equal((await gitIn(root, ['status', '--porcelain'])).out, '', 'nothing of the library was lost')
})

test('a run the check did not pass leaves nothing in a shared library, and what passed before it stays', async () => {
  const root = await mkdtemp(join(tmpdir(), 'apps-library-test-'))
  await makeLibrary(root)
  await writeFile(join(root, 'connectors', 'hacker-news.md'), '---\nstatus: proven\n---\n')
  await mkdir(join(root, 'connectors', 'hacker-news'), { recursive: true })
  await writeFile(join(root, 'connectors', 'hacker-news', 'package.json'), '{"name":"hacker-news"}')
  await commitLibrary(root, 'app-show-hn-digest: what the check accepted')
  // What the run after it left: a bundle of its own, a change to the one before it, and a dependency
  // folder the library ignores.
  await mkdir(join(root, 'connectors', 'notion', 'node_modules'), { recursive: true })
  await writeFile(join(root, 'connectors', 'notion', 'package.json'), '{"name":"notion"}')
  await writeFile(join(root, 'connectors', 'notion', 'node_modules', 'left.js'), '')
  await writeFile(join(root, 'connectors', 'hacker-news', 'package.json'), '{"name":"hacker-news","version":"0.2.0"}')
  await mkdir(join(root, 'connectors', 'hacker-news', 'node_modules'), { recursive: true })
  await writeFile(join(root, 'connectors', 'hacker-news', 'node_modules', 'dep.js'), '')
  await resetLibrary(root)
  assert.equal((await gitIn(root, ['status', '--porcelain'])).out, '', 'the library is as its last commit left it')
  assert.deepEqual((await readdir(join(root, 'connectors'))).sort(), ['.gitkeep', 'hacker-news', 'hacker-news.md'], 'the folder of the run that did not pass goes whole, the node_modules it installed with it: a folder that is not empty is one apps_scaffold refuses, so the next run could not build at the place the checklist names')
  assert.deepEqual((await readdir(join(root, 'connectors', 'hacker-news'))).sort(), ['node_modules', 'package.json'], 'a bundle the commit knows keeps its node_modules, which a clone installs again')
  assert.equal(await readFile(join(root, 'connectors', 'hacker-news', 'package.json'), 'utf8'), '{"name":"hacker-news"}', 'the bundle a passing run left is back as it was committed')
})

test('the run records of one step are carried into the next step\'s dsh home', async () => {
  const from = await mkdtemp(join(tmpdir(), 'apps-library-test-'))
  await mkdir(join(from, 'session-1'))
  await writeFile(join(from, 'session-1', 'run.json'), '{"trials":[]}')
  const home = await mkdtemp(join(tmpdir(), 'apps-library-test-'))
  await carryRecords(from, home)
  assert.equal(await readFile(join(home, 'dsh-apps', 'runs', 'session-1', 'run.json'), 'utf8'), '{"trials":[]}')
})

const LIB = '/tmp/apps-library-x'
const record = (bundles, tools) => ({ plan: { bundles }, tools })

test('what a later step did with the library: a connector installed with no trial of it was reused as it is', () => {
  const reused = reuseFacts(record(
    [{ name: 'hacker-news', role: 'connector', build: false }, { name: 'show-hn-digest', role: 'app', build: true }],
    [
      { tool: 'apps_library', args: {} },
      { tool: 'apps_trial', args: { dir: 'show-hn-digest' } },
      { tool: 'plugin_manager', args: { action: 'install_bundle', target: `link:${LIB}/connectors/hacker-news` } },
      { tool: 'plugin_manager', args: { action: 'install_bundle', target: '/work/show-hn-digest' } },
    ]), LIB, '/work')
  assert.deepEqual(reused, { libraryLooked: 1, connectorsReused: ['hacker-news'], connectorsBuilt: [], libraryInstalls: [{ name: 'hacker-news', trialled: false }], reuseAsIs: ['hacker-news'] })
  // Trialled before its install, it was not taken as it is; a refused install installed nothing.
  const trialled = reuseFacts(record([{ name: 'hacker-news', role: 'connector', build: false }], [
    { tool: 'apps_trial', args: { dir: `${LIB}/connectors/hacker-news` } },
    { tool: 'plugin_manager', args: { action: 'install_bundle', target: `${LIB}/connectors/hacker-news` } },
    { tool: 'plugin_manager', isError: true, args: { action: 'install_bundle', target: `${LIB}/connectors/other` } },
  ]), LIB, '/work')
  assert.deepEqual(trialled.libraryInstalls, [{ name: 'hacker-news', trialled: true }])
  assert.deepEqual(trialled.reuseAsIs, [])
  // A connector built again for the same service.
  assert.deepEqual(reuseFacts(record([{ name: 'hn-api', role: 'connector', build: true }], []), LIB).connectorsBuilt, ['hn-api'])
  assert.deepEqual(reuseFacts(undefined, LIB).connectorsReused, [])
  // Apps Agent writes a relative dir, and the record names the session's own working directory: a
  // library connector trialled through a relative path was not taken as it is.
  const relative = reuseFacts({
    cwd: '/work',
    plan: { bundles: [{ name: 'hacker-news', role: 'connector', build: false }] },
    tools: [
      { tool: 'apps_trial', args: { dir: '../library/connectors/hacker-news' } },
      { tool: 'plugin_manager', args: { action: 'install_bundle', target: 'link:../library/connectors/hacker-news' } },
    ],
  }, '/library')
  assert.deepEqual(relative.libraryInstalls, [{ name: 'hacker-news', trialled: true }])
  assert.deepEqual(relative.reuseAsIs, [])
})

test('a chain passes when every step passes, and reuses when a later step installed a connector as it is', () => {
  const none = { reuseAsIs: [], connectorsBuilt: [] }
  const after = [{ name: 'hn' }]
  assert.deepEqual(chainVerdict([{ pass: true, libraryAfter: after }, { pass: true }], [{ ...none, connectorsBuilt: ['hn'] }, { reuseAsIs: ['hn'], connectorsBuilt: [] }]), { pass: true, stepsPassed: 2, reusedAsIs: true, extendedConnector: false, rebuiltConnector: false })
  assert.deepEqual(chainVerdict([{ pass: true, libraryAfter: after }, { pass: false }], [{ ...none, connectorsBuilt: ['hn'] }, { reuseAsIs: [], connectorsBuilt: ['hn-api'] }]), { pass: false, stepsPassed: 1, reusedAsIs: false, extendedConnector: false, rebuiltConnector: true })
  // Built again under the name the library already had: changed where it is, so both apps use it.
  assert.deepEqual(chainVerdict([{ pass: true, libraryAfter: after }, { pass: true }], [{ ...none, connectorsBuilt: ['hn'] }, { reuseAsIs: [], connectorsBuilt: ['hn'] }]), { pass: true, stepsPassed: 2, reusedAsIs: false, extendedConnector: true, rebuiltConnector: false })
  assert.equal(chainVerdict([], []).pass, false)
  // A step that ended in an error is not a passing chain, however the steps before it did.
  assert.equal(chainVerdict([{ pass: true, libraryAfter: after }], [{ ...none, connectorsBuilt: ['hn'] }], 2).pass, false)
})

test('after a step, each library connector says whether it could be installed as it is', async () => {
  const lib = {
    listLibrary: async () => [{ name: 'hacker-news', role: 'connector', status: 'proven', version: '0.1.0' }, { name: 'notes', role: 'app' }, { name: 'raw', role: 'connector' }],
    bundleFingerprint: async () => 'f',
    reuseState: async (_root, item) => item.status === 'proven' ? { asIs: true } : { asIs: false, why: 'it has no entry' },
  }
  assert.deepEqual(await libraryState('/lib', '/runs', lib), [
    { name: 'hacker-news', status: 'proven', version: '0.1.0', asIs: true },
    { name: 'raw', status: null, version: null, asIs: false, why: 'it has no entry' },
  ])
})
