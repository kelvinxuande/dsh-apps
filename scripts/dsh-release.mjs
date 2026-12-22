#!/usr/bin/env node
// Check the plugins against a dsh release other than the one they are pinned to. The daily
// workflow .github/workflows/dsh-release.yml runs it; it also runs by hand, in a clone you can
// throw away, since `move` rewrites the plugins' package.json and deletes their lockfiles.
//
//   node scripts/dsh-release.mjs version         the stable feed's version, the pinned version, and whether they differ
//   node scripts/dsh-release.mjs move <version>  point each plugin's @deepseek-ai packages at that dsh version
//   node scripts/dsh-release.mjs preset <version> whether Creator's preset in that version differs from plugins/apps/upstream/
//
// After `move`, run `npm install` in each plugin and `npm test` at the root: that is the check.
//
// What "pinned" means: the exact version of @deepseek-ai/dsh-tools in plugins/apps/package.json.
// What `move` changes: a direct dependency named @deepseek-ai/dsh-* becomes <version>; a direct
// @deepseek-ai/cordis becomes the version that dsh version's packages ask for as a peer (exact,
// as the plugins pin it, when the peer range is ~x.y.z or ^x.y.z; else the range). Nothing
// else changes. The packages come from the npm registry; a version the registry lacks fails here.
//
// `preset` reads @deepseek-ai/dsh-web-app from the registry, so it needs no installed app
// (`npm run upstream` in plugins/apps compares with the installed app instead). It exits 0 when the
// preset is the same and 3 when it differs.
import { readFile, writeFile, rm, mkdtemp } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FEED = 'https://download.deepseek.com/dsh-desk/feeds/mac-arm64/stable-mac.yml'
const PLUGINS = ['plugins/apps', 'plugins/whitelabel']
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const fail = message => { console.error(`dsh-release: ${message}`); process.exit(1) }
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const npm = (...args) => execFileSync('npm', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

/** The version the stable feed names (the feed installer/install.sh downloads the app from). */
async function feedVersion() {
  const response = await fetch(FEED)
  if (!response.ok) throw new Error(`the feed answered ${response.status}`)
  const version = (await response.text()).match(/^version:\s*['"]?([^'"\s]+)/m)?.[1]
  if (!version || !VERSION.test(version)) throw new Error('the feed named no version')
  return version
}

/** The dsh version the plugins are pinned to. */
const pinnedVersion = async () => (await json(join(repo, 'plugins/apps/package.json'))).dependencies['@deepseek-ai/dsh-tools']

/** A package.json's dependency tables with the @deepseek-ai packages moved to a dsh version. Returns what changed. */
function moved(pkg, version, cordis) {
  const changes = []
  for (const table of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(pkg[table] ?? {})) {
      const to = name.startsWith('@deepseek-ai/dsh-') ? version : name === '@deepseek-ai/cordis' ? cordis : null
      if (!to || pkg[table][name] === to) continue
      changes.push(`${name}: ${pkg[table][name]} -> ${to}`)
      pkg[table][name] = to
    }
  }
  return changes
}

const [command, version] = process.argv.slice(2)
if (command === 'version') {
  const [feed, pinned] = [await feedVersion().catch(e => fail(e.message)), await pinnedVersion()]
  console.log(`feed=${feed}\npinned=${pinned}\nnew=${feed !== pinned}`)
} else if (command === 'move' && VERSION.test(version ?? '')) {
  const peers = JSON.parse(npm('view', `@deepseek-ai/dsh-tools@${version}`, 'peerDependencies', '--json') || '{}')
  const peer = peers['@deepseek-ai/cordis']
  if (!peer) fail(`@deepseek-ai/dsh-tools@${version} is not on the registry, or names no cordis peer`)
  // The plugins pin cordis exactly: a simple ~x.y.z or ^x.y.z peer becomes x.y.z.
  const cordis = /^[~^]\d+\.\d+\.\d+$/.test(peer) ? peer.slice(1) : peer
  for (const plugin of PLUGINS) {
    const path = join(repo, plugin, 'package.json')
    const pkg = await json(path)
    const changes = moved(pkg, version, cordis)
    await writeFile(path, `${JSON.stringify(pkg, null, 2)}\n`)
    await rm(join(repo, plugin, 'package-lock.json'), { force: true })
    console.log(`${plugin}: ${changes.join('; ') || 'nothing to move'}`)
  }
} else if (command === 'preset' && VERSION.test(version ?? '')) {
  const work = await mkdtemp(join(tmpdir(), 'dsh-release-'))
  try {
    const tarball = npm('pack', `@deepseek-ai/dsh-web-app@${version}`, '--silent', '--pack-destination', work).trim().split('\n').pop()
    execFileSync('tar', ['-xzf', join(work, tarball), '-C', work, 'package/presets/cordis.patch.yml'])
    const [theirs, ours] = [await readFile(join(work, 'package/presets/cordis.patch.yml'), 'utf8'), await readFile(join(repo, 'plugins/apps/upstream/cordis.preset.yml'), 'utf8')]
    const bundled = (await json(join(repo, 'plugins/apps/upstream/version.json')))['dsh-web-app']
    if (theirs === ours) console.log(`Creator's preset in dsh ${version} is the same as plugins/apps/upstream/ (from ${bundled}).`)
    else { console.log(`Creator's preset in dsh ${version} differs from plugins/apps/upstream/ (from ${bundled}). Apps Agent's mode is built from it: read the difference, then \`npm run upstream:refresh\` in plugins/apps.`); process.exitCode = 3 }
  } finally { await rm(work, { recursive: true, force: true }) }
} else {
  fail('usage: dsh-release.mjs version | move <version> | preset <version>')
}
