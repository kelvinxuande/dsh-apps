// The Apps page (client/apps.js): what it registers with dsh and how it turns the slot's
// registrations into tiles. How it looks and behaves in a browser is tried in a real dsh.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8'))

/** Loads the browser half the way dsh's web client does, with stand-ins for React and the page. */
async function load() {
  let loaded
  const required = []
  globalThis.window = { __ModuleLoader__: { load: m => { loaded = m } } }
  try { await import(`../client/apps.js?${Date.now()}${Math.random()}`) } finally { delete globalThis.window }
  const React = { createElement: (type, props, ...children) => ({ type, props, children }) }
  const plugin = loaded.factory(name => { required.push(name); return React })
  return { loaded, plugin, required }
}

test('the package tells dsh where the browser half is, and ships it', async () => {
  assert.equal(pkg.exports['./client'], './client/apps.js')
  assert.ok(existsSync(`${root}client/apps.js`))
  assert.ok(pkg.files.includes('client'))
  assert.equal(pkg.dsh.client.platform, 'web')
  const { loaded, required } = await load()
  assert.equal(loaded.id, pkg.name, 'dsh finds a browser half by its package name')
  assert.deepEqual(required, ['react'], 'React is the only module taken from dsh: no dsh client package')
})

test('it adds the sidebar item below Plugins and a page that declares the slot apps join', async () => {
  const { plugin } = await load()
  const registered = []
  const owners = []
  plugin.apply({
    slots: {
      inject: (owner, add) => { owners.push(owner); add() },
      register: (options, component) => { registered.push({ options, component }); return () => {} },
      entriesOfSlot: () => [],
      subscribe: () => () => {},
    },
  })
  assert.deepEqual(owners, ['sidebar.panellist', 'main'])
  const [item, page] = registered
  assert.deepEqual(item.options, { name: 'sidebar.panellist', id: 'dsh-apps.apps', order: 5, label: 'Apps' })
  assert.ok(item.options.order > 0 && item.options.order < 10, 'between Plugins (0) and Automation tasks (10)')
  assert.equal(page.options.name, 'main')
  assert.equal(page.options.key, item.options.id, 'the sidebar item opens the page with the same id')
  assert.deepEqual(page.options.children, { 'dsh-apps.apps': { kind: 'list', scope: 'root' } })
  assert.equal(typeof page.component, 'function')
})

test('tiles come from the registrations: one per id, by order then name, with what the app says about itself', async () => {
  const { plugin } = await load()
  const { appsOf } = plugin.helpers
  const component = app => Object.assign(() => null, app === undefined ? {} : { app })
  const apps = appsOf([
    { options: { id: 'zebra', label: 'Zebra' }, component: component() },
    { options: { id: 'first', label: () => 'Shown first', order: -1 }, component: component({ description: '  Does one\n thing.  ' }) },
    { options: { id: 'alpha', label: 'Alpha' }, component: component({ icon: '<svg viewBox="0 0 1 1"></svg>' }) },
    { options: { id: 'alpha', label: 'A second registration of the same id' }, component: component() },
    { options: { label: 'No id' }, component: component() },
    { options: { id: 'bare' } },
    { options: { id: 'throws', label: () => { throw new Error('no locale yet') } }, component: component() },
  ])
  assert.deepEqual(apps.map(a => a.id), ['first', 'alpha', 'bare', 'throws', 'zebra'])
  assert.equal(apps[0].label, 'Shown first')
  assert.equal(apps[0].description, 'Does one thing.')
  assert.match(apps[1].icon, /^data:image\/svg\+xml;charset=utf-8,%3Csvg/)
  assert.equal(apps[2].label, 'bare', 'an app with no label is shown by its id')
  assert.equal(apps[3].label, 'throws')
  assert.equal(apps[4].description, '')
  assert.equal(apps[4].icon, undefined)
  assert.deepEqual(appsOf(undefined), [])
})

test('an icon is shown only when it is an SVG of a sane size, and a missing one becomes two letters', async () => {
  const { plugin } = await load()
  const { iconSrc, monogram, hueOf, appsOf } = plugin.helpers
  assert.equal(iconSrc('https://example.com/a.png'), undefined)
  assert.equal(iconSrc('<script>alert(1)</script>'), undefined)
  assert.equal(iconSrc({ svg: true }), undefined)
  assert.equal(iconSrc(`<svg>${'x'.repeat(50_000)}</svg>`), undefined)
  assert.ok(iconSrc('  <svg xmlns="http://www.w3.org/2000/svg"/>'))
  assert.equal(monogram('Transcription panel'), 'TP')
  assert.equal(monogram('notes'), 'NO')
  assert.equal(monogram(''), '?')
  assert.equal(hueOf('transcription-panel'), hueOf('transcription-panel'))
  assert.ok(hueOf('transcription-panel') >= 0 && hueOf('transcription-panel') < 360)
  const long = appsOf([{ options: { id: 'a' }, component: Object.assign(() => null, { app: { description: 'word '.repeat(100) } }) }])
  assert.ok(long[0].description.length <= 160)
})

test('a tile carries the id of its app, which is how a trial finds it', () => {
  assert.match(readFileSync(`${root}client/apps.js`, 'utf8'), /'data-apps-app': app\.id/)
})

test('a trial gets the Apps page alone: the same browser half under the same name, and a host half that does nothing', async () => {
  const { onAppsPage, writeAppsPageBundle } = await import('../lib/apps-page.js')
  assert.equal(onAppsPage([`ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps' }, App))`]), true)
  assert.equal(onAppsPage(['ctx.slots.register({ name: "sidebar.footer.action" }, Panel)', 'const note = "see dsh-apps.apps.md"']), false)
  const dir = await mkdtemp(join(tmpdir(), 'apps-page-'))
  try {
    const folder = await writeAppsPageBundle(join(dir, 'page'))
    const written = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'))
    assert.equal(written.name, pkg.name, "dsh loads a browser half under its package's name")
    assert.deepEqual(written.dsh.client, pkg.dsh.client)
    assert.equal(written.engines.dsh, pkg.engines.dsh)
    assert.equal(written.dependencies, undefined, 'nothing to install')
    assert.equal(await readFile(join(folder, written.exports['./client']), 'utf8'), readFileSync(`${root}client/apps.js`, 'utf8'))
    const host = await import(`${join(folder, 'index.js')}?${Date.now()}`)
    assert.equal(host.name, pkg.name)
    assert.equal(host.apply(), undefined)
    assert.match(await readFile(join(folder, 'cordis.patch.yml'), 'utf8'), new RegExp(`name: ${pkg.name}`))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("the plan's app is not tried until its screen is on the Apps page; a connector with a form is not held to it", async () => {
  const { appOffPage } = await import('../lib/apps-page.js')
  const plan = [{ name: 'byteplus-asr', role: 'connector' }, { name: 'transcription-panel', role: 'app' }]
  const old = [`ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({ name: 'sidebar.footer.action', id: 'transcription-panel' }, Panel))`]
  const moved = [`ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: 'transcription-panel', label: 'Transcription panel' }, App))`]
  const why = appOffPage(plan, 'transcription-panel', old)
  assert.match(why, /transcription-panel is this plan's app/)
  assert.match(why, /slot "dsh-apps\.apps"/)
  assert.match(why, /sidebar\.footer\.action/)
  assert.match(why, /unless the request itself asked for a panel in the sidebar: then keep both/)
  assert.equal(appOffPage(plan, 'transcription-panel', moved), undefined)
  assert.equal(appOffPage(plan, 'byteplus-asr', old), undefined, 'a connector whose key form is tried on the Plugins page')
  assert.equal(appOffPage(undefined, 'transcription-panel', old), undefined, 'no plan: a single plugin with a screen is tried as it is')
})

test('uninstalling an app asks dsh to remove that package alone, and says in words when dsh will not', async () => {
  const { plugin } = await load()
  const { uninstallApp } = plugin.helpers
  assert.ok(!plugin.inject.includes('remote'), 'the page loads without the plugin manager')
  assert.match((await uninstallApp(null, 'a')).message, /under Plugins/)
  const removed = []
  const ctx = answer => ({ remote: { pluginManager: { removeBundle: async name => { removed.push(name); return answer } } } })
  assert.deepEqual(await uninstallApp(ctx({ ok: true, value: { application: 'applied' } }), 'transcribe'), { done: true, restart: false })
  assert.deepEqual(removed, ['transcribe'], 'the app by its package name, and nothing else')
  assert.deepEqual(await uninstallApp(ctx({ ok: true, value: { application: 'restart-required' } }), 'a'), { done: true, restart: true })
  const refused = await uninstallApp(ctx({ ok: true, value: { application: 'failed', error: { code: 'not-removable' } } }), 'a')
  assert.equal(refused.done, false)
  assert.match(refused.message, /not-removable.*Plugins/)
  assert.equal((await uninstallApp(ctx({ ok: false, error: { message: 'no access' } }), 'a')).done, false)
  assert.match((await uninstallApp({ remote: {} }, 'a')).message, /under Plugins/)
  assert.match((await uninstallApp({ remote: { pluginManager: { removeBundle: async () => { throw new Error('lost') } } } }, 'a')).message, /lost/)
})

test('each tile has its own uninstall control, beside the tile and not inside it', () => {
  const source = readFileSync(`${root}client/apps.js`, 'utf8')
  assert.match(source, /'data-apps-uninstall-tile': app\.id/)
  assert.match(source, /'aria-label': 'Uninstall ' \+ app\.label/, 'named for a screen reader: the icon has no words')
})

test('a search keeps the apps whose name or description holds every word typed, in the order they had', async () => {
  const { plugin } = await load()
  const { matching } = plugin.helpers
  const apps = [{ id: 'a', label: 'Lead desk', description: 'Saves a lead to the CRM.' }, { id: 'b', label: 'Job radar', description: 'Finds new job posts.' }, { id: 'c', label: 'Meeting notes', description: '' }]
  const ids = query => matching(apps, query).map(app => app.id)
  assert.deepEqual(ids(''), ['a', 'b', 'c'])
  assert.deepEqual(ids('   '), ['a', 'b', 'c'])
  assert.deepEqual(ids('JOB'), ['b'])
  assert.deepEqual(ids('crm lead'), ['a'], 'words in any order, from the name or the description')
  assert.deepEqual(ids('lead radar'), [])
  assert.deepEqual(ids('e'), ['a', 'b', 'c'])
})

test('the page is a list to search: a named search field, one section heading under the page\'s own, and a row that says Open', () => {
  const source = readFileSync(`${root}client/apps.js`, 'utf8')
  assert.match(source, /type: 'search', name: 'apps-search', autoComplete: 'off', spellCheck: false, 'aria-label': 'Search apps'/)
  assert.match(source, /h\('h2', \{ className: 'appspage-section' \}/)
  assert.match(source, /className: 'appspage-open', 'aria-hidden': true \}, 'Open'/, 'the row is the button; Open is what it looks like, not a second control')
  assert.match(source, /role: 'status' \}, 'No app matches /)
  // the bin is out of sight until the row is pointed at or focused, and never on a touch screen
  assert.match(source, /li:hover \.appspage-remove, \.appspage-remove:focus-visible[^{]*\{ opacity: 1; \}/)
  assert.match(source, /@media \(hover: none\) \{ \.appspage-remove \{ opacity: 1; \} \}/)
})
