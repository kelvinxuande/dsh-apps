#!/usr/bin/env node
// Checks that this repo's plugins are installed and loadable on this machine, and says
// how to fix what is not. Read-only: it changes nothing. Exit code 1 when a check fails;
// missing API keys are warnings (the plugins load without them).
//
//   npm run doctor
//
// Environment: DSH_HOME (default ~/.dsh), DSH_APP (default /Applications/DeepSeek Harness.app).
import { readFile, readdir, realpath, readlink, access } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
const app = process.env.DSH_APP || '/Applications/DeepSeek Harness.app'
const profileDir = join(home, 'profiles', 'desktop')
const exists = p => access(p).then(() => true, () => false)
const readJson = async p => JSON.parse(await readFile(p, 'utf8'))

let failed = 0
const ok = m => console.log(`  ✓ ${m}`)
const fail = (m, fix) => { failed++; console.log(`  ✗ ${m}\n      fix: ${fix}`) }
const warn = (m, fix) => console.log(`  ! ${m}\n      ${fix}`)

/** Compare dsh-style versions (1.2.3-rc.4). Returns <0, 0, >0. */
function cmp(a, b) {
  const [ma, pa] = a.split('-', 2), [mb, pb] = b.split('-', 2)
  const na = ma.split('.').map(Number), nb = mb.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (na[i] !== nb[i]) return na[i] - nb[i]
  if (pa === pb) return 0
  if (!pa) return 1
  if (!pb) return -1
  const xa = pa.split('.'), xb = pb.split('.')
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    if (xa[i] === undefined) return -1
    if (xb[i] === undefined) return 1
    const da = /^\d+$/.test(xa[i]), db = /^\d+$/.test(xb[i])
    if (da && db && +xa[i] !== +xb[i]) return +xa[i] - +xb[i]
    if (da !== db) return da ? -1 : 1
    if (xa[i] !== xb[i]) return xa[i] < xb[i] ? -1 : 1
  }
  return 0
}
/**
 * Does version v satisfy a range like ">=0.2.2-rc.3 <0.3.0 || >=0.3.0-0 <0.4.0"? As npm does, a
 * pre-release satisfies a set only when one of its comparators names a pre-release of the same x.y.z.
 */
const satisfies = (v, range) => range.split('||').some(set => {
  const clauses = set.split(/\s+/).filter(Boolean)
  const ok = clauses.length > 0 && clauses.every(c => {
    const [, op, w] = c.match(/^(>=|<=|>|<|=)?(.+)$/)
    const d = cmp(v, w)
    return { '>=': d >= 0, '<=': d <= 0, '>': d > 0, '<': d < 0, '=': d === 0, undefined: d === 0 }[op]
  })
  if (!ok || !v.includes('-')) return ok
  return clauses.some(c => c.includes('-') && c.replace(/^[<>=]+/, '').split('-')[0] === v.split('-')[0])
})

// The repo's plugins: folder -> package.json
const plugins = []
for (const name of await readdir(join(repo, 'plugins'))) {
  const pj = join(repo, 'plugins', name, 'package.json')
  if (await exists(pj)) plugins.push({ dir: join(repo, 'plugins', name), pkg: await readJson(pj) })
}

console.log('DeepSeek Harness')
const nodeMajorMinor = process.versions.node.split('.').map(Number)
if (nodeMajorMinor[0] > 22 || (nodeMajorMinor[0] === 22 && nodeMajorMinor[1] >= 19)) ok(`Node.js ${process.versions.node}`)
else fail(`Node.js ${process.versions.node} is older than 22.19`, 'brew install node')
let dshVersion = null
const runtime = join(app, 'Contents', 'Resources', 'runtime', 'primary-runtime', 'runtime.json')
if (await exists(runtime)) {
  dshVersion = (await readJson(runtime)).desktopVersion
  ok(`Desktop app ${dshVersion}`)
} else fail(`no Desktop app at ${app}`, 'brew install --cask deepseek-harness (or set DSH_APP)')
if (await exists(join(profileDir, 'package.json'))) ok(`profile ${profileDir}`)
else fail('the desktop profile does not exist yet', 'run ./scripts/bootstrap.sh (it opens Desktop once to create the profile)')

console.log('Plugins')
const profilePkg = await readJson(join(profileDir, 'package.json')).catch(() => null)
const profilePatch = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8').catch(() => '')
for (const { dir, pkg } of plugins) {
  const name = pkg.name
  const range = pkg.engines?.dsh
  const problems = []
  if (dshVersion && range && !satisfies(dshVersion, range)) problems.push([`needs dsh ${range}, the app is ${dshVersion}`, 'brew upgrade --cask deepseek-harness'])
  if (!(await exists(join(dir, pkg.main ?? 'lib/index.js')))) problems.push([`not built (${pkg.main ?? 'lib/index.js'} missing)`, 'npm run build'])
  if (!(await exists(join(dir, 'node_modules')))) problems.push(['dependencies not installed', `npm --prefix ${dir} ci`])
  if (profilePkg) {
    if (!profilePkg.dsh?.profile?.bundles?.includes(name)) problems.push(['not in the profile bundle list', 'npm run profile:push'])
    const link = await realpath(join(profileDir, 'node_modules', name)).catch(() => null)
    if (link !== await realpath(dir)) problems.push([link ? `profile link points to ${link}` : 'not linked into the profile', 'quit Desktop, npm run profile:push'])
    if (!profilePatch.includes(join(dir, 'lib'))) problems.push(['live reload does not watch its lib/', 'npm run profile:push'])
  }
  if (problems.length === 0) ok(`${name} ${pkg.version}`)
  for (const [m, fix] of problems) fail(`${name}: ${m}`, fix)
}

console.log('Skills')
const skillsLink = await readlink(join(home, 'skills')).catch(() => null)
if (skillsLink && resolve(home, skillsLink) === join(repo, 'skills')) ok(`${join(home, 'skills')} -> ${skillsLink}`)
else fail(`${join(home, 'skills')} is not linked to this repo's skills/`, 'npm run profile:push (it leaves a real folder, or a link to somewhere else, alone: move that away first)')

console.log('Bundle library')
// Where dsh-apps looks: $DSH_APPS_LIBRARY, else <dsh home>/dsh-apps/library (the mode row's `library` setting is not read here). Optional: without one Apps Agent builds in the working directory.
const libraryPath = process.env.DSH_APPS_LIBRARY || join(home, 'dsh-apps', 'library')
const library = await realpath(libraryPath).catch(() => null)
if (library) ok(`Apps Agent's bundle library: ${library}`)
else warn(`no bundle library at ${libraryPath}, so Apps Agent reuses nothing it built before`, `link a git repository of your own (docs/development.md, Setup): ln -s <its folder> ${join(home, 'dsh-apps', 'library')}`)

console.log('API keys')
// Key names the profile and the plugins' bundle patches refer to; values are never read.
const patches = [profilePatch, ...await Promise.all(plugins.map(p => readFile(join(p.dir, 'cordis.patch.yml'), 'utf8').catch(() => '')))]
const keyNames = [...new Set(patches.flatMap(t => [...t.matchAll(/\b(?:apiKeyEnv|apiKeyRef):\s*['"]?([A-Z][A-Z0-9_]*)/g)].map(m => m[1])))]
const credentials = await readFile(join(home, '.credentials.yaml'), 'utf8').catch(() => '')
const refs = new Set([...(credentials.split(/^refs:\s*$/m)[1] ?? '').matchAll(/^\s+['"]?([A-Za-z0-9_]+)['"]?\s*:/gm)].map(m => m[1]))
if (keyNames.length === 0) ok('no API keys referenced')
for (const key of keyNames) {
  if (refs.has(key) || process.env[key]) ok(`${key} is set`)
  else warn(`${key} is not set`, 'open Desktop, Settings -> Models, and enter the key for the provider that uses it')
}

if (spawnSync('pgrep', ['-f', `${app}/Contents/MacOS/DeepSeek Harness`]).status === 0) {
  console.log('\nDesktop is running: restart it (Cmd+Q, reopen) after a profile push to load the changes.')
}
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.')
process.exitCode = failed ? 1 : 0
