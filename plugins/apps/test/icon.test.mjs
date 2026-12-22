import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ICON_INK, ICON_PEN, flatIcon, glyphNames, iconProblems, iconWith, namedIcon, nearestGlyphs, placeholderIcon } from '../lib/icon.js'
import { scaffold } from '../lib/scaffold.js'
import { checkBundle } from '../lib/check.js'

const guide = fileURLToPath(new URL('../playbook/apps-playbook/guides/look.md', import.meta.url))
const bars = '<rect x="4" y="9" width="3" height="6" rx="1.5"/><rect x="10.5" y="5" width="3" height="14" rx="1.5"/><rect x="17" y="8" width="3" height="8" rx="1.5"/>'
const CHECK = 'an icon of the family'

test('every glyph that ships makes an icon of the family, with its credit', () => {
  const names = glyphNames()
  assert.ok(names.length >= 150)
  for (const name of names) {
    const icon = namedIcon(name)
    assert.deepEqual(iconProblems(icon), [], name)
    assert.ok(icon.includes(ICON_INK) && icon.includes(ICON_PEN), name)
    assert.match(icon, new RegExp(`<!-- Glyph "${name}" from Lucide \\(lucide\\.dev\\), ISC License -->`))
    assert.ok(!/<script|<image|href=|on[a-z]+=/i.test(icon), name)
  }
  assert.equal(namedIcon('no-such-glyph'), undefined)
  assert.equal(nearestGlyphs('microphone', 3)[0], 'mic')
})

test('the guide lists the glyphs that ship, each of them and no other', async () => {
  const text = await readFile(guide, 'utf8')
  const line = text.split('\n').find(l => l.trim().startsWith('`activity`'))
  assert.deepEqual([...line.matchAll(/`([a-z0-9-]+)`/g)].map(m => m[1]), glyphNames())
})

test('the guide shows the frame of an icon as the scaffold writes it', async () => {
  const text = await readFile(guide, 'utf8')
  const shown = text.slice(text.indexOf('```svg') + 6, text.indexOf('```', text.indexOf('```svg') + 6))
  assert.equal(flatIcon(shown), flatIcon(iconWith('GLYPH')))
})

test('an own glyph is held to the rules that keep it simple', () => {
  assert.deepEqual(iconProblems(iconWith(bars)), [])
  const faults = glyph => iconProblems(iconWith(glyph)).join(' | ')
  assert.match(iconProblems(placeholderIcon('Word app'))[0], /placeholder/)
  assert.match(faults(bars.replace('x="4"', 'x="30"')), /outside the grid/)
  assert.match(faults(bars.replace('<rect x="4"', '<rect fill="#ff0000" x="4"')), /one colour/)
  assert.match(faults(bars + '<text x="4" y="4">A</text>'), /placeholder/)
  assert.match(faults(bars + '<image href="x.png"/>'), /not a shape/)
  assert.match(faults(bars.repeat(3)), /9 elements; 8 at most/)
  assert.match(faults(`<path d="M3 3${' l1 1'.repeat(40)}"/>`), /characters long/)
  assert.match(faults('<path d="M40 3 L5 5"/>'), /begins at 40 3/)
  assert.match(faults('<circle cx="12" cy="12" r="6" stroke-width="5"/>'), /stroke width/)
  assert.match(faults('<circle cx="12" cy="12" r="6" style="stroke:red"/>'), /style/)
  assert.deepEqual(iconProblems(iconWith('<circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="8"/>')), [])
  assert.match(iconProblems(iconWith(bars).replace('#0A0F18', '#ff3366')).join(), /the ink .* is not the one/)
  assert.match(iconProblems(iconWith(bars).replace('translate(6 6)', 'translate(2 2) scale(1.3)')).join(), /not inside the group/)
  assert.match(iconProblems(iconWith(bars).replace('</g>', '</g><circle cx="5" cy="5" r="3"/>')).join(), /outside the glyph/)
  assert.match(iconWith(bars), /viewBox="0 0 36 36"/, 'the canvas of dsh\'s own plugin icons')
})

test('an app scaffolded with a glyph passes; the placeholder, and a screen with another drawing, are refused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'apps-icon-'))
  const options = { kind: 'app', title: 'Word app', description: 'Counts the words in a text.', dshVersion: '0.2.2-rc.3' }
  const find = async dir => (await checkBundle(dir, { runTests: false })).checks.find(c => c.name === CHECK)
  try {
    await assert.rejects(scaffold({ ...options, name: 'bad', dir: join(root, 'bad'), icon: 'microphone' }), /not one of Apps Agent's glyphs\. Nearest: mic/)
    const named = join(root, 'named')
    await scaffold({ ...options, name: 'named', dir: named, icon: 'mic' })
    const icon = await readFile(join(named, 'icon.svg'), 'utf8')
    assert.equal(icon, namedIcon('mic'))
    assert.ok((await readFile(join(named, 'client.js'), 'utf8')).includes(JSON.stringify(flatIcon(icon))))
    assert.equal((await find(named)).ok, true)
    await writeFile(join(named, 'icon.svg'), iconWith(bars))
    const drift = await find(named)
    assert.equal(drift.ok, false)
    assert.match(drift.detail, /App\.app\.icon.*not the same drawing/)
    const plain = join(root, 'plain')
    await scaffold({ ...options, name: 'plain', dir: plain })
    const placeholder = await find(plain)
    assert.equal(placeholder.ok, false)
    assert.match(placeholder.detail, /placeholder/)
    assert.match(placeholder.fix, /glyph that ships/)
    const tool = join(root, 'tool')
    await scaffold({ ...options, kind: 'tool', name: 'tool', dir: tool })
    assert.equal(await find(tool), undefined, 'only an app has a tile')
  } finally { await rm(root, { recursive: true, force: true }) }
})
