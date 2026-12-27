// Read-only inventory. Run after building the plugin, with the library folder as argument.
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { bundleFingerprint } from '../lib/fingerprint.js'
import { listLibrary, reuseState } from '../lib/library.js'

import { dependencies } from './library-dependencies.mjs'
import { libraryRoot } from '../lib/library.js'
const root = resolve(process.argv[2] || libraryRoot() || '../../../dsh-apps-library')
// This script runs outside the host. The plugin checkout's dsh-tools pin can
// differ from Desktop, so never infer the target version from the script path.
const runtime = join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app', 'Contents/Resources/runtime/primary-runtime/runtime.json')
const version = process.argv[3] || await readFile(runtime, 'utf8').then(text => JSON.parse(text).desktopVersion).catch(() => undefined)
if (!version) throw Error('Supply the target dsh version as the second argument')
const items = await listLibrary(root, bundleFingerprint)
if (!items.length) throw Error('No bundles found')
const report = []
for (const item of items) {
  const state = await reuseState(root, item, { dshVersion: version })
  const host = await readFile(join(item.dir, 'index.js'), 'utf8').catch(() => '')
  const dependencyIssues = await dependencies(item.dir)
  const verification = !state.asIs ? 'requires trial' : item.role !== 'connector' ? 'verified' :
    state.against === 'real' ? 'live verified' : 'simulation verified'
  report.push({
    name: item.name, version: item.version, recorded: item.status,
    current: item.evidence.includes(item.fingerprint),
    target: item.provenAgainst, verification, reusable: state.asIs, reason: state.why,
    reader: host.includes('dsh-apps request reader v2') ? 'v2' : /body\s*\+=\s*chunk\b/.test(host) ? 'legacy' : 'other',
    dependencyIssues,
  })
}
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, dsh: version ?? 'unknown', report }, null, 2))
