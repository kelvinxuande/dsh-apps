import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { creatorPluginsFromPatch, parseLoaderYaml } from '../lib/preset.js'
import { modeRows, modeId } from '../lib/mode-scaffold.js'
import { scaffold } from '../lib/scaffold.js'

const creator = creatorPluginsFromPatch(await readFile(new URL('../upstream/cordis.preset.yml', import.meta.url), 'utf8'))

test('forbidden tools take out their rows or tool-fs flags; the rest of Creator stays', () => {
  const m = modeRows(creator, ['bash', 'write', 'edit', 'subagent', 'teleport'], 'You are Reviewer.')
  const ids = m.plugins.map(p => p.id)
  for (const gone of ['tool-bash', 'tool-pwsh', 'tool-jobs', 'delegation']) assert.ok(!ids.includes(gone), gone)
  for (const kept of ['tool-fs', 'tool-fs-search', 'tool-ask-user', 'compaction', 'agent-instructions']) assert.ok(ids.includes(kept), kept)
  const fs = m.plugins.find(p => p.id === 'tool-fs')
  assert.equal(fs.config.write, false)
  assert.equal(fs.config.edit, false)
  assert.equal(fs.config.read, undefined, 'read stays on')
  assert.deepEqual(m.unmapped, ['teleport'])
  const fork = modeRows(creator, ['subagent_fork'])
  assert.deepEqual([fork.removed.map(r => r.row), fork.unmapped], [['delegation'], []])
  assert.equal(m.plugins.find(p => p.id === 'persona').config.prefix, 'You are Reviewer.')
  assert.equal(creator.find(p => p.id === 'tool-fs').config.write, undefined, 'Creator rows are not changed')
})

test('kind mode writes a loadable patch: one preset row, !!js expressions kept', async () => {
  const dir = join(await mkdtemp(join(tmpdir(), 'apps-mode-')), 'reviewer')
  const r = await scaffold({ kind: 'mode', name: '@local/reviewer-mode', dir, title: 'Reviewer', description: 'Reads and searches files; never edits or runs commands.', dshVersion: '0.2.2-rc.3', creator, forbidTools: ['bash', 'write', 'edit'] })
  assert.equal(r.mode.id, 'reviewer')
  const text = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
  const patch = parseLoaderYaml(text)
  const row = patch[0].insert[0]
  assert.equal(row.name, '@deepseek-ai/dsh-agent-preset')
  assert.equal(row.config.id, 'reviewer')
  assert.ok(row.config.plugins.length > 10)
  const anyJs = JSON.stringify(row.config.plugins).includes('__jsExpr')
  assert.ok(anyJs && /!!js /.test(text), 'expressions survive')
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
})

test('mode ids come from the package name', () => {
  assert.equal(modeId('@local/reviewer-mode'), 'reviewer')
  assert.equal(modeId('dsh-docs-writer-preset'), 'docs-writer')
})
