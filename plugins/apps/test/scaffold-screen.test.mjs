// An app scaffolded from the screen the user agreed to: the controls the plan names, in the kinds
// it names, and a host half the screen and the tool both call. The last test is the one that
// matters: the generated screen, in a real browser, against the same contract check every app
// trial runs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { controlKeys, screenDetail, screenSource } from '../lib/scaffold-screen.js'
import { scaffold } from '../lib/scaffold.js'
import { checkBundle } from '../lib/check.js'
import { CONTRACT_STEP, driveScreen, findChrome } from '../lib/screen.js'

const here = dirname(fileURLToPath(import.meta.url))
const tmp = () => mkdtemp(join(tmpdir(), 'apps-screen-scaffold-'))

const SCREEN = {
  controls: [
    { label: 'Keywords', kind: 'field' },
    { label: 'Size', kind: 'list', options: ['1:1', '16:9'] },
    { label: 'Remote only', kind: 'checkbox' },
    { label: 'Resume', kind: 'file' },
    { label: 'Search', kind: 'button' },
    { label: 'Clear', kind: 'button' },
  ],
  shows: ['6 posts', '1 post', 'Company'],
}

const options = { kind: 'app', name: 'hiring-radar', icon: 'file-text', title: 'Hiring radar', description: 'Lists this month\'s hiring posts.', dshVersion: '0.2.2-rc.3' }

test('every control is called by a name made from its label, and two labels never share one', () => {
  assert.deepEqual(controlKeys(SCREEN.controls).map(c => c.key), ['keywords', 'size', 'remoteOnly', 'resume', 'search', 'clear'])
  // Nothing to make a name from, a name a keyword takes, and two labels that reduce to the same name.
  assert.deepEqual(controlKeys([{ label: '???', kind: 'button' }, { label: 'new', kind: 'field' }, { label: 'Keep for', kind: 'field' }, { label: 'keep FOR', kind: 'field' }]).map(c => c.key), ['control1', 'control2', 'keepFor', 'keepFor2'])
  assert.deepEqual(controlKeys([{ label: '3 sizes', kind: 'field' }]).map(c => c.key), ['control1'], 'a name must start with a letter')
})

test('the screen is written from the contract: each control in the kind the plan names, with its words', async () => {
  const dir = join(await tmp(), 'hiring-radar')
  try {
    await scaffold({ ...options, dir, screen: SCREEN })
    const client = await readFile(join(dir, 'client.js'), 'utf8')
    for (const c of SCREEN.controls) assert.match(client, new RegExp(`"${c.label}"`), c.label)
    assert.match(client, /type: 'text', name: "keywords"/)
    assert.match(client, /h\('select', \{ className: 'k-input', name: "size"/)
    assert.match(client, /OPTIONS\.size\.map/)
    assert.match(client, /\{"size":\["1:1","16:9"\]\}/, 'the list offers what the plan says it offers')
    assert.match(client, /className: 'k-check'/)
    assert.match(client, /type: 'checkbox', name: "remoteOnly"/)
    assert.match(client, /type: 'file', name: "resume", 'aria-label': "Resume"/)
    assert.match(client, /h\('button', \{ type: 'submit'.*\}, "Search"\)/)
    assert.match(client, /h\('button', \{ type: 'button'.*onClick: \(\) => press\("Clear"\).*\}, "Clear"\)/)
    // The wording the plan says the screen shows is the operation's work, not the scaffold's: it is
    // named as owed, and nowhere does the screen print it of its own accord.
    assert.match(client, /\/\/ {3}6 posts/)
    const sent = client.slice(client.indexOf('function App()'))
    for (const owed of SCREEN.shows) assert.doesNotMatch(sent, new RegExp(`'${owed}'`), owed)
  } finally { await rm(dirname(dir), { recursive: true, force: true }) }
})

test('the host half is one operation the screen and the tool both call, holding the plan\'s lists and buttons', async () => {
  const dir = join(await tmp(), 'hiring-radar')
  try {
    await scaffold({ ...options, dir, screen: SCREEN })
    const index = await readFile(join(dir, 'index.js'), 'utf8')
    assert.match(index, /ROUTE = '\/hiring-radar\/run'/)
    assert.match(index, /export const OPTIONS = \{\n {2}"size": \[\n {4}"1:1",\n {4}"16:9"\n {2}\]\n\}/)
    assert.match(index, /export const ACTIONS = \["Search","Clear"\]/)
    assert.match(index, /name: 'hiring_radar_run'/)
    assert.match(index, /resume: \{ type: "string", description: "The path of the file for \\"Resume\\"\." \}/, 'a tool sends no bytes, so a file control takes a path')
    assert.match(index, /remoteOnly: \{ type: "boolean"/)
    assert.match(index, /size: \{ type: "string", description: ".*one of \\"1:1\\", \\"16:9\\"/)
    assert.match(index, / \* {3}6 posts/, 'what the plan says the screen shows is written down as owed')
    assert.match(index, /ctx\.inject\(\['webServer'\]/, 'the route is optional, so the tool still loads in headless')
    const detail = await readFile(join(dir, 'docs', 'DETAIL.md'), 'utf8')
    assert.match(detail, /- \*\*Size\*\*: a list of \*\*1:1\*\*, \*\*16:9\*\*/)
    assert.match(detail, /- \*\*Remote only\*\*: a box to tick/)
  } finally { await rm(dirname(dir), { recursive: true, force: true }) }
})

test('a scaffold from a contract passes its own tests and apps_check, with only the example operation to replace', async () => {
  const dir = join(await tmp(), 'hiring-radar')
  // Labels as people write them: the generated test looks for each in the summary.
  const worded = { Keywords: 'Name / company', Size: 'Size (px)', Search: 'Search (all)' }
  const screen = { ...SCREEN, controls: SCREEN.controls.map(c => ({ ...c, label: worded[c.label] ?? c.label })) }
  try {
    await scaffold({ ...options, dir, screen })
    await mkdir(join(dir, 'node_modules', '@deepseek-ai'), { recursive: true })
    await symlink(join(here, '..', 'node_modules', '@deepseek-ai', 'dsh-tools'), join(dir, 'node_modules', '@deepseek-ai', 'dsh-tools'))
    const before = await checkBundle(dir, { dshVersion: '0.2.2-rc.3' })
    assert.deepEqual(before.checks.filter(c => !c.ok).map(c => c.name), ['template text replaced'], JSON.stringify(before.checks.filter(c => !c.ok)))
    // The example operation is held to the same line every other kind is: apps_check refuses it until it goes.
    const index = await readFile(join(dir, 'index.js'), 'utf8')
    assert.match(index, /Replace with what this plugin really does/)
    await writeFile(join(dir, 'index.js'), index.replace(/\n \* This example only says.*\n \* the shape: apps_check refuses a bundle that still holds this line\./s, ''))
    const after = await checkBundle(dir, { dshVersion: '0.2.2-rc.3' })
    assert.equal(after.ok, true, JSON.stringify(after.checks.filter(c => !c.ok)))
  } finally { await rm(dirname(dir), { recursive: true, force: true }) }
})

test('a file control that takes several adds each file chosen to a list, and the operation and the tool get them all', async () => {
  const dir = join(await tmp(), 'image-mixer')
  try {
    const screen = { controls: [{ label: 'Images', kind: 'file', multiple: true }, { label: 'Mix', kind: 'button' }], shows: ['Mixed'] }
    await scaffold({ ...options, name: 'image-mixer', dir, screen })
    const client = await readFile(join(dir, 'client.js'), 'utf8')
    assert.match(client, /type: 'file', multiple: true, name: "images", 'aria-label': "Images"/)
    assert.match(client, /\[\.\.\.values\.images\.filter\(was => !chosen\.some\(file => file\.name === was\.name\)\), \.\.\.chosen\]\.slice\(-MOST_FILES\)/, 'a file chosen is added to those there, one of the same name replaced')
    assert.match(client, /'aria-label': 'Remove ' \+ file\.name/, 'each file has a button that removes it')
    assert.match(client, /images: await Promise\.all\(values\.images\.map\(sent\)\)/)
    assert.match(client, /const \[values, setValues\] = React\.useState\(\{ images: \[\] \}\)/)
    const index = await readFile(join(dir, 'index.js'), 'utf8')
    assert.match(index, /images: \{ type: 'array', items: \{ type: 'string' \}, description: "The paths of the files for \\"Images\\", one or more\." \}/)
    assert.match(index, /body\.length > 16_000_000/, 'the route takes several files of 1 MB in one request')
    await mkdir(join(dir, 'node_modules', '@deepseek-ai'), { recursive: true })
    await symlink(join(here, '..', 'node_modules', '@deepseek-ai', 'dsh-tools'), join(dir, 'node_modules', '@deepseek-ai', 'dsh-tools'))
    const plugin = await import(`${join(dir, 'index.js')}?${Date.now()}`)
    assert.match(plugin.run({ action: 'Mix', images: [{ name: 'a.png', bytes: Buffer.from('ab') }, { name: 'b.png', bytes: Buffer.from('c') }] }).summary, /Images: a\.png \(2 bytes\), b\.png \(1 bytes\)/)
    assert.match(plugin.run({}).summary, /Images: no files/)
    const before = await checkBundle(dir, { dshVersion: '0.2.2-rc.3' })
    assert.deepEqual(before.checks.filter(c => !c.ok).map(c => c.name), ['template text replaced'], JSON.stringify(before.checks.filter(c => !c.ok)))
  } finally { await rm(dirname(dir), { recursive: true, force: true }) }
})

test('a screen is only for an app, and not beside `input`', async () => {
  const root = await tmp()
  try {
    await assert.rejects(scaffold({ ...options, kind: 'tool', dir: join(root, 'a'), screen: SCREEN }), /screen is only for kind app/)
    await assert.rejects(scaffold({ ...options, dir: join(root, 'b'), screen: SCREEN, input: 'file' }), /already says which of its controls take a file/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a screen with no control asks for its answer when it opens, and passes its own tests and apps_check', async () => {
  const dir = join(await tmp(), 'status-board')
  try {
    await scaffold({ ...options, name: 'status-board', dir, screen: { controls: [], shows: ['3 open'] } })
    const client = await readFile(join(dir, 'client.js'), 'utf8')
    assert.match(client, /React\.useEffect\(\(\) => \{ press\(\); \}, \[\]\)/)
    assert.doesNotMatch(client.slice(client.indexOf('function App()'), client.indexOf('return {\n')), /'form'|k-button|Fill the form|setValues/)
    assert.match(await readFile(join(dir, 'docs', 'DETAIL.md'), 'utf8'), /It has no control/)
    await mkdir(join(dir, 'node_modules', '@deepseek-ai'), { recursive: true })
    await symlink(join(here, '..', 'node_modules', '@deepseek-ai', 'dsh-tools'), join(dir, 'node_modules', '@deepseek-ai', 'dsh-tools'))
    const before = await checkBundle(dir, { dshVersion: '0.2.2-rc.3' })
    assert.deepEqual(before.checks.filter(c => !c.ok).map(c => c.name), ['template text replaced'], JSON.stringify(before.checks.filter(c => !c.ok)))
    assert.match(await render(dir), /Result/)
  } finally { await rm(dirname(dir), { recursive: true, force: true }) }
})

test('a screen of nothing but buttons still has a way to press them', () => {
  const only = { controls: [{ label: 'Refresh', kind: 'button' }], shows: ['Last checked'] }
  const source = screenSource({ name: 'ping', title: 'Ping', description: 'Checks the service.', id: 'ping', tool: 'ping_run', screen: only, styles: '', about: '', register: '' })
  assert.match(source.client, /h\('button', \{ type: 'submit'.*\}, "Refresh"\)/)
  assert.doesNotMatch(source.index, /export const OPTIONS/)
  assert.match(source.index, /export const ACTIONS = \["Refresh"\]/)
  assert.deepEqual(source.owes, ['Last checked'])
  assert.match(screenDetail({ name: 'ping', title: 'Ping', description: 'Checks the service.', id: 'ping', tool: 'ping_run', screen: only, styles: '', about: '', register: '' }), /- \*\*Refresh\*\*: a button to press/)
})

/** The element tree a React stand-in builds, as HTML: enough of a page to drive in a browser. */
function html(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (Array.isArray(node)) return node.map(html).join('')
  if (typeof node !== 'object') return String(node)
  if (typeof node.type === 'function') return html(node.type(node.props ?? {}))
  const void_ = ['input', 'br', 'img', 'hr'].includes(node.type)
  const props = node.props ?? {}
  const attrs = Object.entries(props).flatMap(([key, value]) => {
    if (key === 'children' || key === 'key' || key === 'dangerouslySetInnerHTML' || key.startsWith('on')) return []
    if (value === false || value === null || value === undefined) return []
    const name = key === 'className' ? 'class' : key
    return [` ${name}="${String(value === true ? name : value).replace(/"/g, '&quot;')}"`]
  }).join('')
  const inner = props.dangerouslySetInnerHTML ? props.dangerouslySetInnerHTML.__html : html(node.children ?? [])
  return void_ ? `<${node.type}${attrs}>` : `<${node.type}${attrs}>${inner}</${node.type}>`
}

/** The scaffolded screen as a page: loaded as dsh's web client loads it, rendered once. */
async function render(dir) {
  let loaded
  globalThis.window = { __ModuleLoader__: { load: m => { loaded = m } } }
  try { await import(`${join(dir, 'client.js')}?${Date.now()}${Math.random()}`) } finally { delete globalThis.window }
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: init => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
  }
  let App
  loaded.factory(() => React).apply({ slots: { inject: (_owner, add) => add(), register: (_options, component) => { App = component; return () => {} } } })
  return `<!doctype html><html><body>${html(App())}</body></html>`
}

test('the scaffolded screen passes the contract check every app trial runs', { skip: !findChrome() }, async () => {
  const dir = join(await tmp(), 'hiring-radar')
  let site
  try {
    await scaffold({ ...options, dir, screen: SCREEN })
    const page = await render(dir)
    const server = createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(page) })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    site = { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise(r => server.close(r)) }
    const r = await driveScreen({
      chrome: findChrome(), url: site.url,
      steps: [{ action: 'type', label: 'Keywords', text: 'react' }],
      contract: { controls: SCREEN.controls, after: 0 },
    })
    assert.equal(r.steps[0].step, CONTRACT_STEP)
    assert.equal(r.steps[0].ok, true, r.steps[0].detail)
    assert.equal(r.ok, true, JSON.stringify(r.steps))
  } finally {
    await site?.close()
    await rm(dirname(dir), { recursive: true, force: true })
  }
})
