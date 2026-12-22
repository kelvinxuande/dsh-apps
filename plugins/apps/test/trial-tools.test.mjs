/**
 * A trial's model has the bundle's tools and a reader, never a shell, an editor or a helper agent
 * (trial.ts, TRIAL_TOOLS_OFF): it reports a failing tool instead of rewriting the bundle under trial.
 * What stands for dsh here keeps the trial profile's patch as the task run found it.
 *
 * These rows govern a headless task trial. A session in a web profile is composed from its agent
 * mode's own child plugins, which a row turned off in the profile does not reach, so it is offered
 * the shell and the editor too; bounding that means editing the mode's own plugin list.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { runTrial, TRIAL_TOOLS_OFF } from '../lib/trial.js'

test('a task trial runs with the shell, the editor and helper agents turned off', async () => {
  const root = await mkdtemp(join(tmpdir(), 'apps-trial-tools-'))
  try {
    const dsh = join(root, 'dsh.mjs')
    await writeFile(dsh, `#!${process.execPath}
import { mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
const profile = join(process.env.DSH_HOME, 'profiles', 'trial')
if (args.includes('--help')) { mkdirSync(profile, { recursive: true }); process.exit(0) }
if (args[0] === 'plugin') process.exit(0)
copyFileSync(join(profile, 'cordis.patch.yml'), ${JSON.stringify(join(root, 'patch.yml'))})
console.log(JSON.stringify({ type: 'session', sessionId: 's' }))
console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'twelve' }))
`, { mode: 0o755 })
    const dir = join(root, 'word-count')
    await mkdir(dir)
    await writeFile(join(dir, 'package.json'), '{"name":"word-count"}')
    await runTrial({ dir, dsh, resolveKey: async () => undefined, sourceProfileDir: root, task: 'count', expectText: 'twelve' })
    const rows = parse(await readFile(join(root, 'patch.yml'), 'utf8'))
    const row = id => rows.find(r => r.id === id)
    for (const id of ['tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-subagent', 'tool-subagent-fork', 'tool-agent-team', 'tool-workflow']) assert.equal(row(id)?.disabled, true, id)
    assert.deepEqual(row('tool-fs').config, { write: false, edit: false, applyPatch: false }, 'it may still read a file it is given')
    assert.equal(TRIAL_TOOLS_OFF.length, rows.filter(r => r.id?.startsWith('tool-')).length)
  } finally { await rm(root, { recursive: true, force: true }) }
})

/**
 * A trial of a bundle that adds no agent mode must open its session in dsh's default mode. It once
 * took every mode of the profile's roster that was not in a list of dsh's own names to be the
 * bundle's, so when dsh 0.3 added `chat`, every app trial ran its task in chat, whose tools are web
 * search and fetch alone: the bundle's own tool never reached the model, `expectTool` could not pass,
 * and install_bundle refused a working app. What a bundle adds is read from the bundle instead.
 */
test('the modes a bundle adds are the ones its own patch adds, not whichever of dsh\'s the profile lists', async () => {
  const { addedModes } = await import('../lib/trial.js')
  const root = await mkdtemp(join(tmpdir(), 'apps-added-modes-'))
  try {
    const bundle = async (name, patch, source) => {
      const dir = join(root, name)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
      await writeFile(join(dir, 'cordis.patch.yml'), patch)
      if (source) await writeFile(join(dir, 'index.js'), source)
      return dir
    }
    const app = await bundle('notes', '- insert:\n    - id: notes\n      name: notes\n', 'export function apply(ctx) { ctx.tools.register({}) }\n')
    assert.deepEqual(await addedModes(app, ['export function apply(ctx) { ctx.tools.register({}) }']), { ids: [], inCode: false },
      'an app adds no mode, whatever dsh ships')

    const mode = await bundle('reviewer', '- insert:\n    - id: preset-reviewer\n      name: \'@deepseek-ai/dsh-agent-preset\'\n      config:\n        id: reviewer\n        name: Reviewer\n', '')
    assert.deepEqual((await addedModes(mode, [])).ids, ['reviewer'], 'a mode bundle adds the id its preset row names')

    const coded = await bundle('coded', '- insert:\n    - id: coded\n      name: coded\n', '')
    assert.deepEqual(await addedModes(coded, ['ctx.agentPresets.register({ id: whatever })']), { ids: [], inCode: true },
      'a bundle that registers a mode in code says so, and the roster decides which')
  } finally { await rm(root, { recursive: true, force: true }) }
})
