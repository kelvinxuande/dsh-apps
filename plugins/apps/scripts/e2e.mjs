#!/usr/bin/env node
// End-to-end check of the builder outside Desktop, through the same functions the
// apps_* tools call: scaffold a tool bundle, install, check, make it real, trial it on
// the profile's default model; scaffold ui and mcp bundles, check both and boot-trial the ui one;
// mode-trial a fixture mode, a broken copy of it, and a mode scaffolded from Creator's rows.
// Not covered: kinds app and mcp-server, and credential: true.
//
//   npm run e2e              (needs the Desktop app, network, and the profile's API key)
//
// Runs under the app's own Electron node (ELECTRON_RUN_AS_NODE) so dsh's shipped
// templates inside app.asar are readable. Work happens in a temp folder, removed after.
import { mkdtemp, readFile, writeFile, rm, cp } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = process.env.DSH_APP || '/Applications/DeepSeek Harness.app'
if (!process.versions.electron) {
  const electron = join(APP, 'Contents', 'MacOS', 'DeepSeek Harness')
  const r = spawnSync(electron, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  process.exit(r.status ?? 1)
}

const { scaffold } = await import('../lib/scaffold.js')
const { checkBundle, run } = await import('../lib/check.js')
const { runTrial } = await import('../lib/trial.js')
const { findDsh, findPackageManager, toolEnv } = await import('../lib/runtime.js')

const dshVersion = JSON.parse(await readFile(join(APP, 'Contents/Resources/runtime/primary-runtime/runtime.json'), 'utf8')).desktopVersion
const templates = join(APP, 'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/templates')
const dsh = findDsh(process.env, join(APP, 'Contents/Resources'))
/** Dev-only key lookup: the value dsh stored for a key name. In Desktop the tool asks dsh's credentials service. */
const resolveKey = async name => {
  const text = await readFile(join(process.env.DSH_HOME || join(homedir(), '.dsh'), '.credentials.yaml'), 'utf8').catch(() => '')
  const m = text.split(/^refs:\s*$/m)[1]?.match(new RegExp(`^\\s+['"]?${name}['"]?:\\s*['"]?([^'"\\n]+)`, 'm'))
  return m?.[1]?.trim() || process.env[name]
}

// Trials run in the sandbox, as apps_trial runs them (src/sandbox.ts); E2E_UNSANDBOXED=1 turns it off.
const sandbox = process.env.E2E_UNSANDBOXED !== '1'
const base = await mkdtemp(join(tmpdir(), 'apps-e2e-'))
const results = []
const step = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `\n    ${detail.replace(/\n/g, '\n    ')}` : ''}`) }
const failed = r => r.checks.filter(c => !c.ok).map(c => `${c.name}: ${c.detail ?? ''}`).join('\n')
try {
  console.log(`dsh ${dshVersion}, work in ${base}\n`)

  // tool bundle
  const dir = join(base, 'word-count')
  await scaffold({ kind: 'tool', name: 'word-count', dir, title: 'Word count', description: 'Counts the words in a piece of text.', dshVersion, shippedTemplates: templates })
  const pm = findPackageManager(process.env, join(APP, 'Contents/Resources'))
  const install = await run(pm.command, [...pm.args, 'install', '--no-audit', '--no-fund'], { cwd: dir, timeoutMs: 240_000, env: toolEnv(pm) })
  step(`tool: scaffold + ${pm.kind} install`, install.code === 0, install.code === 0 ? '' : install.output.slice(-500))
  const first = await checkBundle(dir, { dshVersion })
  step('tool: fresh scaffold fails only on template text', first.checks.filter(c => !c.ok).map(c => c.name).join() === 'template text replaced', failed(first))

  const index = (await readFile(join(dir, 'index.js'), 'utf8'))
    .replace("name: 'word_count_echo'", "name: 'word_count'")
    .replace('Echo a piece of text back with its length. Replace with what this plugin really does.', 'Count the words in a piece of text. Returns the exact count; use it instead of counting yourself.')
    .replace("text: { type: 'string', required: true, description: 'The text to echo back.' }", "text: { type: 'string', required: true, description: 'The text whose words to count.' }")
    .replace("schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' }, length: { type: 'integer' } } }", "schema: { type: 'object', additionalProperties: false, properties: { words: { type: 'integer' } } }")
    .replace('render: (_args, value) => [{ type: \'text\', text: `${value.text} (${value.length} characters)` }]', "render: (_args, value) => [{ type: 'text', text: `${value.words} words` }]")
    .replace('return echo(args.text)', 'return { words: args.text.trim().split(/\\s+/).filter(Boolean).length }')
  await writeFile(join(dir, 'index.js'), index)
  await writeFile(join(dir, 'test/plugin.test.mjs'), "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport * as plugin from '../index.js'\n\ntest('registers word_count', () => {\n  const tools = []\n  plugin.apply({ tools: { register: t => { tools.push(t); return () => {} } } })\n  assert.deepEqual(tools.map(t => t.name), ['word_count'])\n})\n")
  const second = await checkBundle(dir, { dshVersion })
  step('tool: check passes once the example is replaced', second.ok, failed(second))

  const trial = await runTrial({ dir, dsh, resolveKey, sandbox, task: 'How many words are in this sentence: "the quick brown fox jumps over the lazy dog and keeps running"? Use your word counting tool.', expectTool: 'word_count', expectText: '12', evidenceDir: join(base, 'evidence-tool') })
  step('tool: trial on the default model calls word_count and answers 12', trial.ok,
    `loaded=${trial.loaded} completed=${trial.completed} called=${trial.toolsCalled.join(',')} model=${trial.model?.model} issues=${JSON.stringify(trial.issues)}${trial.setupError ? ` setup=${trial.setupError}` : ''}\nanswer: ${(trial.finalText ?? '').slice(0, 200)}`)

  // a broken bundle: the trial must fail it even if the model "answers"
  const broken = join(base, 'broken')
  await scaffold({ kind: 'tool', name: 'broken-tool', dir: broken, title: 'Broken tool', description: 'Never loads: its dependency is not installed.', dshVersion })
  const brokenTrial = await runTrial({ dir: broken, dsh, resolveKey, sandbox, task: 'Use the broken_tool_echo tool to echo "hi".', expectTool: 'broken_tool_echo', evidenceDir: join(base, 'evidence-broken') })
  step('broken: trial fails a bundle that does not load', !brokenTrial.ok && !brokenTrial.loaded, `loadFailures=${brokenTrial.loadFailures.slice(0, 2).join(' | ')}`)

  // ui and mcp bundles from dsh's shipped templates
  for (const kind of ['ui', 'mcp']) {
    const d = join(base, `demo-${kind}`)
    await scaffold({ kind, name: `demo-${kind}`, dir: d, title: kind === 'ui' ? 'Demo badge' : 'Demo connection', description: kind === 'ui' ? 'Shows a small badge under the composer.' : 'Connects a local MCP server.', dshVersion, shippedTemplates: templates })
    const c = await checkBundle(d, { dshVersion })
    step(`${kind}: scaffold from dsh's template passes check`, c.ok, failed(c))
  }
  const ui = await runTrial({ dir: join(base, 'demo-ui'), dsh, resolveKey, sandbox, task: '', kind: 'boot', bootSeconds: 45, evidenceDir: join(base, 'evidence-ui') })
  step('ui: boot trial loads the bundle', ui.ok, `loaded=${ui.loaded} ${ui.loadFailures.join(' | ')} ${ui.setupError ?? ''}`)

  // a new agent mode (the fixture `reviewer-mode`, a Reviewer an agent built): the mode trial
  // must open it and see its tools, and fail the same bundle once a row in it cannot load
  const reviewer = fileURLToPath(new URL('../test/fixtures/reviewer-mode/', import.meta.url))
  const mode = await runTrial({ dir: reviewer, dsh, resolveKey, sandbox, task: '', kind: 'mode', mode: { requireTools: ['read', 'grep'], forbidTools: ['bash', 'write', 'edit'] }, evidenceDir: join(base, 'evidence-mode') })
  step('mode: trial opens the new mode and sees exactly its tools', mode.ok && mode.modeTested === 'reviewer', `modes=${JSON.stringify(mode.modes)} tools=${(mode.modeTools ?? []).join(',')} ${mode.setupError ?? ''}`)
  const wrongTools = await runTrial({ dir: reviewer, dsh, resolveKey, sandbox, task: '', kind: 'mode', mode: { requireTools: ['bash'] } })
  step('mode: a required tool the mode does not offer fails the trial', !wrongTools.ok && wrongTools.missingTools?.join() === 'bash', `missing=${wrongTools.missingTools} ${wrongTools.setupError ?? ''}`)
  const brokenMode = join(base, 'broken-mode')
  await cp(reviewer, brokenMode, { recursive: true })
  const patch = await readFile(join(brokenMode, 'cordis.patch.yml'), 'utf8')
  await writeFile(join(brokenMode, 'cordis.patch.yml'), patch.replace("          - id: tool-ask-user\n", "          - id: tool-todo\n            name: '@deepseek-ai/dsh-tool-todo'\n          - id: tool-ask-user\n"))
  const broke = await runTrial({ dir: brokenMode, dsh, resolveKey, sandbox, task: '', kind: 'mode', mode: { requireTools: ['read'] } })
  step('mode: a mode that does not load fails the trial with dsh\'s reason', !broke.ok && /tool-todo/.test(broke.modes?.[0]?.broken ?? ''), `broken=${broke.modes?.[0]?.broken ?? '-'} ${broke.setupError ?? ''}`)

  // kind mode: Creator's rows minus the forbidden tools must load and offer exactly what was asked
  const { creatorPluginsFromPatch } = await import('../lib/preset.js')
  const creator = creatorPluginsFromPatch(await readFile(new URL('../upstream/cordis.preset.yml', import.meta.url), 'utf8'))
  const scaffolded = join(base, 'scaffolded-mode')
  const made = await scaffold({ kind: 'mode', name: '@local/reviewer-mode', dir: scaffolded, title: 'Reviewer', description: 'Reads and searches files; never edits files or runs commands.', dshVersion, creator, forbidTools: ['bash', 'write', 'edit', 'apply_patch'] })
  const fresh = await runTrial({ dir: scaffolded, dsh, resolveKey, sandbox, task: '', kind: 'mode', mode: { requireTools: ['read', 'glob', 'grep', 'read_image'], forbidTools: ['bash', 'write', 'edit', 'apply_patch'] } })
  step('mode: a scaffolded mode loads and offers exactly the allowed tools', fresh.ok && fresh.modeTested === made.mode.id, `tools=${(fresh.modeTools ?? []).join(',')} removed=${made.mode.removed.map(r => r.row).join(',')} ${fresh.setupError ?? ''}${fresh.modes?.[0]?.broken ?? ''}`)
} finally {
  await rm(base, { recursive: true, force: true })
}
const bad = results.filter(r => !r.ok).length
console.log(bad ? `\n${bad} step(s) failed` : '\nall steps passed')
process.exit(bad ? 1 : 0)
