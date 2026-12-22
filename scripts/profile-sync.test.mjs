// profile-sync.mjs push, run on a copy of the repo's layout against a throwaway DSH_HOME:
// a provider added in the app survives a push, and --replace still writes the file whole.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')

function setUp() {
  const root = mkdtempSync(join(tmpdir(), 'profile-sync-'))
  const clone = join(root, 'repo'), home = join(root, 'dsh')
  mkdirSync(join(clone, 'scripts'), { recursive: true })
  cpSync(join(repo, 'scripts', 'profile-sync.mjs'), join(clone, 'scripts', 'profile-sync.mjs'))
  cpSync(join(repo, 'profiles', 'example'), join(clone, 'profiles', 'example'), { recursive: true })
  mkdirSync(join(clone, 'skills'))
  for (const p of ['apps', 'whitelabel']) mkdirSync(join(clone, 'plugins', p), { recursive: true })
  writeFileSync(join(clone, 'plugins', 'apps', 'package.json'), '{}')
  symlinkSync(join(repo, 'plugins', 'apps', 'node_modules'), join(clone, 'plugins', 'apps', 'node_modules'))
  const run = (bin, ...args) => spawnSync(process.execPath, [join(clone, 'scripts', 'profile-sync.mjs'), 'push', ...args], { encoding: 'utf8', env: { ...process.env, DSH_HOME: home, DSH_BIN: bin } })
  const push = (...args) => {
    // DSH_BIN=true stands in for `dsh plugin install`.
    const r = run('true', ...args)
    assert.equal(r.status, 0, r.stderr + r.stdout)
    return r.stdout
  }
  return { patch: join(home, 'profiles', 'desktop', 'cordis.patch.yml'), pkg: join(home, 'profiles', 'desktop', 'package.json'), push, run, root, clone }
}

const qwen = `      alibaba-cloud-model-studio:
        displayName: Alibaba Cloud Model Studio
        apiKeyEnv: ALIBABA_CLOUD_MODEL_STUDIO_API_KEY
        api: openai-completions
        baseURL: https://example.invalid/v1
        models:
          - id: qwen4-max
            name: Qwen4-Max
`

test('a provider and a model added in the app survive a push, and the push names them', () => {
  const { patch, pkg, push } = setUp()
  push()
  const live = readFileSync(patch, 'utf8')
  const added = live
    .replace(/^    providers:\n/m, `    providers:\n${qwen}`)
    .replace('# How the chat is shown', '          - id: my-endpoint\n            name: Mine\n# How the chat is shown')
  assert.notEqual(added, live)
  writeFileSync(patch, added)
  const p = JSON.parse(readFileSync(pkg, 'utf8'))
  p.dsh.profile.bundles.push('my-app')
  writeFileSync(pkg, JSON.stringify(p, null, 2))

  const out = push()
  const after = readFileSync(patch, 'utf8')
  assert.match(after, /alibaba-cloud-model-studio:/)
  assert.match(after, /- id: qwen4-max/)
  assert.match(after, /- id: my-endpoint/)
  assert.match(after, /- id: deepseek-v4-1-flash-261214/, "the repo's own model is still there")
  assert.match(after, /# How the chat is shown/, 'comments are kept')
  assert.match(out, /kept \(only in .*cordis\.patch\.yml\): llm-pi-ai\.config\.providers\.alibaba-cloud-model-studio/)
  assert.ok(JSON.parse(readFileSync(pkg, 'utf8')).dsh.profile.bundles.includes('my-app'), 'an installed app stays in the bundle list')
  assert.match(push(), /unchanged: .*cordis\.patch\.yml/, 'a second push changes nothing')
})

test('a value both files name is set from profiles/, and the push says so', () => {
  const { patch, push } = setUp()
  push()
  writeFileSync(patch, readFileSync(patch, 'utf8').replace('transcriptView: standard', 'transcriptView: compact'))
  assert.match(push(), /set from profiles\/ in .*: ui-chat\.config\.transcriptView: "compact" -> "standard"/)
  assert.match(readFileSync(patch, 'utf8'), /transcriptView: standard/)
})

test('--replace writes profiles/ over the live file whole', () => {
  const { patch, push } = setUp()
  push()
  writeFileSync(patch, readFileSync(patch, 'utf8').replace(/^    providers:\n/m, `    providers:\n${qwen}`))
  push('--replace')
  const after = readFileSync(patch, 'utf8')
  assert.doesNotMatch(after, /alibaba-cloud-model-studio/)
  assert.match(readFileSync(`${patch}.bak`, 'utf8'), /alibaba-cloud-model-studio/)
})

test('a row with no id in the live file leaves the rows with one matched by it', () => {
  const { patch, push } = setUp()
  push()
  writeFileSync(patch, `${readFileSync(patch, 'utf8').replace(/^    providers:\n/m, `    providers:\n${qwen}`)}\n- insert:\n    - id: my-row\n      name: my-plugin\n`)
  push()
  const after = readFileSync(patch, 'utf8')
  assert.equal(after.match(/^- id: llm-pi-ai$/gm).length, 1)
  assert.match(after, /alibaba-cloud-model-studio:/)
  assert.match(after, /- insert:/)
})

test('a push into the empty patch dsh starts a profile with writes profiles/ as it is laid out', () => {
  const { patch, push } = setUp()
  mkdirSync(dirname(patch), { recursive: true })
  writeFileSync(patch, '# Rows of your own\n[]\n')
  push()
  assert.match(readFileSync(patch, 'utf8'), /^\s*- .*plugins\/apps\/lib$/m)
})

test('an install dsh refuses is tried again by the next push', () => {
  const { pkg, push, run, root, clone } = setUp()
  push()
  const modules = join(dirname(pkg), 'node_modules')
  mkdirSync(modules)
  for (const [name, dir] of [['dsh-apps', 'apps'], ['dsh-whitelabel', 'whitelabel']]) symlinkSync(join(clone, 'plugins', dir), join(modules, name))
  assert.match(push(), /unchanged: plugin links/)
  const mine = join(clone, 'profiles', 'desktop', 'package.json')
  const p = JSON.parse(readFileSync(mine, 'utf8'))
  p.dependencies['my-app'] = 'link:/my-app'
  writeFileSync(mine, JSON.stringify(p, null, 2))
  // Answers --version, and refuses the install as dsh does while Desktop is open.
  const refuses = join(root, 'dsh-refuses')
  writeFileSync(refuses, '#!/bin/sh\n[ "$1" = --version ]\n')
  chmodSync(refuses, 0o755)
  assert.equal(run(refuses).status, 1)
  assert.match(push(), /ran dsh plugin --profile desktop install/)
  assert.match(readFileSync(pkg, 'utf8'), /my-app/)
})
