import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { buildPreset, creatorPluginsFromPatch, parseLoaderYaml, parseMode, withSkillDirs } from '../lib/preset.js'
import { readInstalled, paths } from '../scripts/refresh-upstream.mjs'

const read = p => readFile(new URL(`../${p}`, import.meta.url), 'utf8')
const creator = async () => creatorPluginsFromPatch(await read('upstream/cordis.preset.yml'))
const mode = async () => parseMode(await read('preset/mode.yml'))

test('the bundle patch adds only the host row and never touches Creator', async () => {
  const patch = parse(await read('cordis.patch.yml'))
  assert.deepEqual(patch, [{ insert: [{ id: 'dsh-apps', name: 'dsh-apps' }] }])
})

test('Apps Agent declares its mode fields and sits after Creator', async () => {
  const { definition, warnings } = buildPreset(await creator(), await mode())
  assert.deepEqual(warnings, [])
  assert.equal(definition.id, 'apps')
  assert.equal(definition.name, 'Apps Agent')
  assert.match(definition.description, /\S/)
  const creatorOrder = parseLoaderYaml(await read('upstream/cordis.preset.yml'))[0].insert[0].config.order
  assert.ok(definition.order > creatorOrder, 'listed after Creator')
})

test("Apps Agent keeps Creator's rows in order, !!js expressions included, minus the ones mode.yml removes, and applies mode.yml", async () => {
  const all = await creator()
  const m = await mode()
  const { definition, warnings } = buildPreset(all, m)
  assert.deepEqual(warnings, [])
  // what Apps Agent leaves out of Creator is named in mode.yml, each a row Creator has
  assert.deepEqual(m.remove, ['tool-schedule', 'delegation', 'tool-todo', 'present'])
  for (const id of m.remove) assert.ok(all.some(r => r.id === id), id)
  const rows = all.filter(r => !m.remove.includes(r.id))
  assert.deepEqual(definition.plugins.map(p => p.id), [...rows.map(p => p.id), ...(m.append ?? []).map(p => p.id)])
  const replaced = new Set((m.replace ?? []).map(r => r.id))
  // a group mode.yml adds rows into keeps Creator's own rows first, as they are
  const grown = new Map((m.into ?? []).map(i => [i.group, i.rows.length]))
  for (const row of rows.filter(r => !replaced.has(r.id))) {
    const built = definition.plugins.find(p => p.id === row.id)
    assert.deepEqual(grown.has(row.id) ? { ...built, config: built.config.slice(0, -grown.get(row.id)) } : built, row)
  }
  for (const row of m.replace ?? []) assert.deepEqual(definition.plugins.find(p => p.id === row.id), row)
  const exprs = JSON.stringify(definition.plugins).match(/"__jsExpr"/g) ?? []
  assert.ok(exprs.length >= 5, "Creator's !!js rows arrive as { __jsExpr } for the Loader to evaluate")
})

test('buildPreset leaves its input alone', async () => {
  const rows = await creator()
  const before = structuredClone(rows)
  buildPreset(rows, await mode())
  assert.deepEqual(rows, before)
})

test('a dsh update that renames rows degrades the mode with warnings instead of failing', async () => {
  const rows = (await creator()).filter(r => r.id !== 'persona')
  const { definition, warnings } = buildPreset(rows, { id: 'apps', remove: ['tool-gone'], replace: [{ id: 'persona', name: 'x' }], append: [{ id: 'tool-fs', name: 'x' }] })
  assert.equal(warnings.length, 3)
  assert.match(warnings[0], /removes "tool-gone", which Creator no longer has/)
  assert.match(warnings[1], /no longer has/)
  assert.match(warnings[2], /already has/)
  assert.deepEqual(definition.plugins.map(p => p.id), rows.map(p => p.id))
})

test('mode.yml must name a valid preset id', () => {
  assert.throws(() => parseMode('name: x'), /id/)
  assert.throws(() => parseMode('id: Apps Agent'), /id/)
})

test('the bundled Creator copy parses (fallback when Creator is not registered)', async () => {
  assert.ok((await creator()).length > 5)
  assert.throws(() => creatorPluginsFromPatch('- insert: []'), /preset-cordis/)
})

test('upstream/ vs the installed app: informational only, the plugin copies Creator live', async t => {
  const installed = await readInstalled()
  if (!installed) return t.skip('no installed DeepSeek Harness app')
  const bundled = JSON.parse(await readFile(paths.upstreamVersion, 'utf8'))['dsh-web-app']
  if (installed.version !== bundled || installed.text !== await readFile(paths.upstream, 'utf8')) {
    t.diagnostic(`upstream/ is from dsh-web-app ${bundled}, the app ships ${installed.version}; run npm run upstream:refresh`)
  }
})

test('the host entry exports a Cordis plugin that needs the preset registry', async () => {
  const mod = await import('../lib/index.js')
  assert.equal(mod.name, 'dsh-apps')
  assert.deepEqual(mod.inject, ['agentPresets'])
  assert.equal(typeof mod.apply, 'function')
})

test('the playbook is its own skill loader in Apps Agent, scanning only the playbook folder; Creator\'s loader is untouched', async () => {
  const rows = await creator()
  const m = await mode()
  const row = (m.append ?? []).find(r => r.id === 'apps-playbook')
  assert.ok(row, 'mode.yml appends the apps-playbook row')
  assert.equal(row.name, '@deepseek-ai/dsh-skill-filesystem')
  assert.equal(row.config.providerName, 'apps-playbook', 'a provider name of its own, beside Creator\'s "filesystem"')
  assert.equal(row.config.includeDefaultRoots, false, 'the project and user roots stay with Creator\'s loader')
  const { playbookRoot, PLAYBOOK_ROW } = await import('../lib/index.js')
  assert.equal(PLAYBOOK_ROW, row.id)
  const { definition, warnings } = buildPreset(rows, withSkillDirs(m, PLAYBOOK_ROW, [playbookRoot()]))
  assert.deepEqual(warnings, [])
  assert.deepEqual(definition.plugins.find(p => p.id === 'apps-playbook').config.customSkillDirs, [playbookRoot()])
  assert.deepEqual(definition.plugins.find(p => p.id === 'skill-filesystem'), rows.find(p => p.id === 'skill-filesystem'))
})

test('withSkillDirs fills only the named row and leaves its input alone', async () => {
  const m = { id: 'x', replace: [{ id: 'a', name: 'p', config: { k: 1 } }], append: [{ id: 'b', name: 'q' }] }
  const before = structuredClone(m)
  const out = withSkillDirs(m, 'b', ['/d'])
  assert.deepEqual(out.append, [{ id: 'b', name: 'q', config: { customSkillDirs: ['/d'] } }])
  assert.deepEqual(out.replace, m.replace)
  assert.deepEqual(m, before)
  assert.deepEqual(withSkillDirs(m, 'none', ['/d']), m)
})

test('the playbook folder holds only skill bundles dsh will find, and ships with the package', async () => {
  const { readdir } = await import('node:fs/promises')
  const { playbookRoot } = await import('../lib/index.js')
  const entries = await readdir(playbookRoot(), { withFileTypes: true })
  assert.ok(entries.length > 0)
  for (const e of entries) {
    assert.ok(e.isDirectory(), `${e.name}: only <name>/SKILL.md bundles at the top (a loose .md would load as a skill of its own)`)
    const text = await readFile(new URL(`../playbook/${e.name}/SKILL.md`, import.meta.url), 'utf8')
    const front = parse(text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '')
    assert.equal(front?.name, e.name, 'name matches the folder')
    assert.match(String(front?.description ?? ''), /\S/)
  }
  assert.ok(JSON.parse(await read('package.json')).files.includes('playbook'))
})

test('mode.yml adds a row into one of Creator\'s groups, after the group\'s own; a group Creator no longer has is skipped with a warning', async () => {
  const rows = [{ id: 'a', name: 'p' }, { id: 'compaction', name: 'cordis:group', group: true, config: [{ id: 'compaction-basic', name: 'b' }] }]
  const row = { id: 'apps-compact', name: 'dsh-apps/compact', config: {} }
  const { definition, warnings } = buildPreset(rows, { id: 'apps', into: [{ group: 'compaction', rows: [row, { id: 'compaction-basic', name: 'again' }] }, { group: 'gone', rows: [row] }, { group: 'a', rows: [row] }] })
  assert.deepEqual(definition.plugins[1].config, [{ id: 'compaction-basic', name: 'b' }, row])
  assert.equal(rows[1].config.length, 1, "Creator's own rows are not changed")
  assert.equal(warnings.length, 3)
  assert.match(warnings.join('\n'), /"compaction-basic" into "compaction", which already has it/)
  assert.match(warnings.join('\n'), /into "gone", which Creator no longer has as a group/)
  // the shipped mode.yml puts its row into a group the shipped copy of Creator has
  const built = buildPreset(await creator(), await mode())
  assert.deepEqual(built.warnings, [])
  assert.ok(built.definition.plugins.find(p => p.id === 'compaction').config.some(p => p.name === 'dsh-apps/compact'))
})
