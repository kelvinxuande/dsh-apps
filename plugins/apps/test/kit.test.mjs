import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KIT_CLASSES, KIT_MODIFIERS, KIT_MOTION, KIT_ROOT, SCREEN_GLYPHS, kitCss } from '../lib/kit.js'
import { glyphNames } from '../lib/icon.js'
import { screenFindings, SCREEN_FIXES, SCREEN_WARNINGS } from '../lib/lint.js'
import { scaffold } from '../lib/scaffold.js'
import { checkBundle } from '../lib/check.js'

const guide = fileURLToPath(new URL('../playbook/apps-playbook/guides/look.md', import.meta.url))
const screen = body => `window.__ModuleLoader__.load({ id: 'x', factory(require) {\n${body}\n} });\n`

test('the kit styles every class it names, only inside its own app, and only with theme tokens', () => {
  const css = kitCss('word-app')
  for (const name of Object.keys(KIT_CLASSES)) assert.match(css, new RegExp(`\\.${name}\\b`), name)
  for (const rule of css.split('\n')) assert.ok(rule.startsWith('@keyframes') || rule.includes(`.${KIT_ROOT}[data-app="word-app"]`), rule)
  for (const part of css.split('\n').filter(r => !r.startsWith('@')).flatMap(r => r.slice(0, r.indexOf('{')).split(/,(?![^(]*\))/))) assert.ok(part.trim().startsWith(`.${KIT_ROOT}[data-app="word-app"]`), part)
  for (const used of css.match(/\.k-[a-z]+/g)) assert.ok(used.slice(1) in KIT_CLASSES || KIT_MODIFIERS.includes(used.slice(1)), used)
  for (const name of SCREEN_GLYPHS) assert.ok(glyphNames().includes(name), name)
  assert.deepEqual(screenFindings(screen(`const KIT = \`${css}\`;`)), [])
  assert.ok(!/font-size:\s*[\d.]+px/.test(css), 'no font size in px')
  assert.ok(!css.includes('`') && !css.includes('${'), 'safe inside a template string')
  // one length and one curve for what changes, named properties only, and none of it for a user who asked for less motion
  assert.ok(css.includes(`--k-time: ${KIT_MOTION.time}; --k-ease: ${KIT_MOTION.ease};`))
  for (const t of css.match(/transition:[^;]+;/g)) { assert.ok(!/\ball\b/.test(t), t); for (const part of t.slice(11, -1).split(/,(?![^(]*\))/)) assert.match(part, /^\s*[a-z-]+ var\(--k-time, 0\.2s\) var\(--k-ease, ease\)$/, t) }
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^}]*transition-duration: 0s/)
  for (const moving of css.match(/animation: [^;]+;/g)) assert.ok(css.split('\n').find(r => r.includes(moving)).startsWith('@media (prefers-reduced-motion: no-preference)'), moving)
})

test('the guide lists the kit\'s classes, each of them and no other', async () => {
  const text = await readFile(guide, 'utf8')
  const listed = [...text.matchAll(/^\| `(k-[a-z]+)`/gm)].map(m => m[1])
  assert.deepEqual(listed, Object.keys(KIT_CLASSES))
})

test('a screen is checked for what looks foreign in dsh', () => {
  const rules = body => screenFindings(screen(body)).map(f => f.rule)
  assert.deepEqual(rules(`const s = { color: '#1a73e8' };`), ['colour'])
  assert.deepEqual(rules(`.x { background: rgb(0, 0, 0); }`), ['colour'])
  assert.deepEqual(rules(`.x { border: 1px solid hsl(200 50% 50%); }`), ['colour'])
  assert.deepEqual(rules(`.x { font-size: 13px; }\nconst s = { fontSize: 12 };`), ['font size', 'font size'])
  assert.deepEqual(rules(`@media (prefers-color-scheme: dark) { }`), ['theme switch'])
  assert.deepEqual(rules(`h('iframe', { src })`), ['iframe'])
  assert.deepEqual(rules(`const { Button } = require('@deepseek-ai/dsh-client-ui-primitives');`), ['client import'])
})

test('a screen is warned of what does not read as a page of the Harness', () => {
  const rules = body => screenFindings(screen(body)).map(f => f.rule)
  assert.deepEqual(rules(`.hero { background: linear-gradient(90deg, var(--a), var(--b)); }`), ['gradient'])
  assert.deepEqual(rules(`.x { box-shadow: 0 1px 3px var(--dsw-alias-border-l2, rgba(0,0,0,0.2)); }\nconst s = { boxShadow: '0 4px 12px black' };`), ['shadow', 'shadow'])
  assert.deepEqual(rules(`.label { text-transform: uppercase; letter-spacing: 0.08em; }\nconst s = { textTransform: 'uppercase' };`), ['capitals', 'capitals'])
  assert.deepEqual(rules(`h('button', { className: 'k-button' }, '🚀 Launch')\nh('span', null, '✅ Saved')`), ['emoji', 'emoji'])
  assert.deepEqual(rules(`h('input', { type: 'email', className: 'k-input',\n  value })`), ['autocomplete'])
  assert.deepEqual(rules(`h('button', { type: 'button', className: 'k-button k-quiet', onClick: () => remove(row.id) }, Icon('trash-2'))`), ['unnamed button'])
  // a style that does a kit class's work, in a screen built on the kit
  const kit = body => rules(`const root = 'apps-kit';\n${body}`)
  assert.deepEqual(kit(`h('div', { style: { display: 'flex', gap: 8 } }, a, b)`), ['inline style'])
  assert.deepEqual(kit(`h('p', { style: { fontSize: '0.86em', margin: 0 } }, note)`), ['inline style'])
  // every finding is on the line it is written on
  assert.deepEqual(screenFindings(screen(`const a = 1;\nh('input', {\n  className: 'k-input' })`)).map(f => f.line), [3])
  for (const rule of SCREEN_WARNINGS) assert.ok(SCREEN_FIXES[rule], rule)
})

test('what the Harness does itself, and what a rule cannot read, is no warning', () => {
  const rules = body => screenFindings(screen(body)).map(f => f.rule)
  // the kit's moving bar, a drawing, and a line marked artwork
  assert.deepEqual(rules(`.k progress:indeterminate { background: linear-gradient(90deg, transparent 0%, var(--dsw-alias-state-business-primary, #4176e6) 50%, transparent 100%); }`), [])
  assert.deepEqual(rules(`const icon = '<svg><defs><linearGradient id="a"><stop stop-color="#67C7FE"/></linearGradient></defs></svg>';`), [])
  assert.deepEqual(rules(`.chart { background: linear-gradient(var(--a), var(--b)); } /* artwork */`), [])
  assert.deepEqual(rules(`.x { box-shadow: none; }\nconst s = { boxShadow: 'none' };\n.y { box-shadow: 0; }\n.z { box-shadow: var(--dsw-shadow-popover); }`), [])
  assert.deepEqual(rules(`// ✅ done: the copy button\nconst s = { textTransform: 'none' };`), [])
  // a field that is filled by nothing, one that says what it holds, and one whose properties come from elsewhere
  assert.deepEqual(rules(`h('input', { type: 'file', name: 'file' })\nh('input', { type: 'checkbox', checked })\nh('input', { type: 'text', autoComplete: 'off' })\nh('input', { ...field, type: 'text' })`), [])
  // a button with a name, or with words beside its icon
  assert.deepEqual(rules(`h('button', { 'aria-label': 'Remove', onClick }, Icon('trash-2'))\nh('button', { onClick }, Icon('copy'), 'Copy')`), [])
  // a style for what differs per element; and any style in a screen that has no kit
  assert.deepEqual(rules(`const root = 'apps-kit';\nh('span', { className: 'k-skeleton', style: { width: '60%' } })\nh('div', { style: { gridTemplateColumns: '1fr 2fr', aspectRatio: '16 / 9' } })`), [])
  assert.deepEqual(rules(`h('div', { style: { display: 'flex', gap: 8 } }, a, b)`), [])
})

test('a token, its fallback, a drawing and a comment are not findings', () => {
  const rules = body => screenFindings(screen(body)).map(f => f.rule)
  assert.deepEqual(rules(`.x { color: var(--dsw-alias-label-primary, #111); border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); }`), [])
  assert.deepEqual(rules(`const s = { color: 'inherit', background: 'transparent', fontSize: '0.93em', fontWeight: 500, borderRadius: 8 };`), [])
  assert.deepEqual(rules(`const icon = '<svg viewBox="0 0 64 64"><rect fill="hsl(200 45% 42%)"/></svg>';`), [])
  assert.deepEqual(rules(`const bar = { background: '#22c55e' }; // artwork: the chart's own colour`), [])
  // a shape made as an element is a drawing too: the template dsh ships for a ui bundle draws this one
  assert.deepEqual(rules(`}, h('circle', { cx: 32, cy: 32, r: 24, fill: '#247bbf' }));`), [])
  assert.deepEqual(rules(`React.createElement("path", { d: 'M1 1h2', stroke: 'rgb(0,0,0)' })`), [])
  // but not the box around it, nor a colour beside the shape on the same line
  assert.deepEqual(rules(`h('div', { style: { background: '#247bbf' } })`), ['colour'])
  assert.deepEqual(rules(`h('circle', { r: 2, fill: '#fff' }); const s = { color: '#000' };`), ['colour'])
  assert.deepEqual(rules(`// color: #fff was here\n/* background: #000;\n   font-size: 12px */\nconst id = '#abc';`), [])
  assert.deepEqual(rules(`location.hash = '#fff'; const url = 'https://example.com/a#b';`), [])
})

test('a scaffolded app starts with the kit, and a literal colour added to it is refused', async () => {
  const dir = join(await mkdtemp(join(tmpdir(), 'apps-kit-')), 'word-app')
  try {
    await scaffold({ kind: 'app', name: 'word-app', dir, title: 'Word app', description: 'Counts the words in a text.', dshVersion: '0.2.2-rc.3' })
    const file = join(dir, 'client.js')
    const source = await readFile(file, 'utf8')
    assert.match(source, /className: 'apps-kit', 'data-app': 'word-app'/)
    assert.match(source, /className: 'k-button'/)
    assert.match(source, /className: 'k-page'/)
    for (const name of [...source.matchAll(/Icon\('([a-z0-9-]+)'\)/g)].map(m => m[1])) assert.ok(SCREEN_GLYPHS.includes(name), `Icon('${name}') is one the scaffold carries`)
    assert.ok(!/\bstyle: \{/.test(source), 'no inline style in the scaffold')
    assert.deepEqual(screenFindings(source), [])
    const name = 'the screen keeps to dsh\'s look'
    assert.ok(!(await checkBundle(dir)).checks.some(c => c.name === name))
    await writeFile(file, source.replace("className: 'k-result' }", "className: 'k-result', style: { color: '#0a0', fontSize: 12 } }"))
    const after = (await checkBundle(dir)).checks
    const refused = after.find(c => c.name === name)
    assert.equal(refused.ok, false)
    assert.match(refused.detail, /colour: client\.js line \d+/)
    assert.match(refused.fix, /theme token/)
    const size = after.find(c => c.name === 'text size')
    assert.ok(size.ok && size.warn, 'a font size in px is a warning')
    const craft = after.find(c => c.name === 'the screen reads as a page of the Harness')
    assert.ok(craft.ok && /kit class/.test(craft.warn), 'a style that does a kit class\'s work is a warning')
    assert.match(craft.detail, /inline style: client\.js line \d+/)
  } finally { await rm(join(dir, '..'), { recursive: true, force: true }) }
})

test('on a dsh with package-local chunks, an app\'s kit is its own client.kit.js, which the screen fetches', async () => {
  const dir = join(await mkdtemp(join(tmpdir(), 'apps-kit-')), 'word-app')
  try {
    await scaffold({ kind: 'app', name: '@local/word-app', dir, title: 'Word app', description: 'Counts the words in a text.', dshVersion: '0.2.2-rc.5' })
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    assert.ok(pkg.files.includes('client.kit.js'), 'the kit is packed with the app')
    const client = await readFile(join(dir, 'client.js'), 'utf8')
    assert.ok(!client.includes(KIT_ROOT + '[data-app='), 'the stylesheet is not in the screen')
    assert.match(client, /require\.async\('\.\/client\.kit\.js'\)/)
    assert.match(client, /className: 'apps-kit', 'data-app': 'word-app'/)
    // The chunk as dsh's web client loads it: a factory registered as the package's chunk, returning the stylesheet and the icons.
    let loaded
    globalThis.window = { __ModuleLoader__: { load: m => { loaded = m } } }
    try { await import(`${join(dir, 'client.kit.js')}?${Date.now()}`) } finally { delete globalThis.window }
    assert.equal(loaded.id, '@local/word-app')
    assert.equal(loaded.chunk, 'client.kit.js')
    const kit = loaded.factory()
    assert.equal(kit.css, kitCss('word-app'))
    assert.deepEqual(Object.keys(kit.icons), SCREEN_GLYPHS)
    for (const name of [...client.matchAll(/Icon\('([a-z0-9-]+)'\)/g)].map(m => m[1])) assert.ok(SCREEN_GLYPHS.includes(name), `Icon('${name}') is in the kit`)
    assert.deepEqual(screenFindings(await readFile(join(dir, 'client.kit.js'), 'utf8')), [])
    assert.ok(!(await checkBundle(dir)).checks.some(c => c.name === 'the screen keeps to dsh\'s look'))
  } finally { await rm(join(dir, '..'), { recursive: true, force: true }) }
})
