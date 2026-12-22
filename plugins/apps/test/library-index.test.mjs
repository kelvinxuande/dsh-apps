/**
 * The bundle library as a dsh plugin index (src/library-index.ts), run against real git repositories in
 * a temp folder and read back with dsh's own index validator.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { marketInstallTarget, parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'
import { libraryIndex, repositoryUrl } from '../lib/library-index.js'
import { bundleFingerprint } from '../lib/fingerprint.js'

const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'apps-index-')))

function bundle(root, shelf, name, extra = {}) {
  const dir = join(root, shelf, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@acme/${name}`, version: '0.1.0', engines: { dsh: '>=0.2.2-rc.5 <0.3.0' }, ...extra }))
  writeFileSync(join(dir, 'index.mjs'), 'export const a = 1\n')
  return dir
}
const entry = (root, shelf, name, front) => writeFileSync(join(root, shelf, `${name}.md`), `---\ntitle: ${name} title\nuse_when: the user wants ${name}\n${front}\ndsh: '>=0.2.2-rc.3 <0.3.0'\n---\n## Do\n- a\n`)
const proven = (fp, against) => `status: proven\nproven_against: ${against}\nevidence:\n  - session: s\n    trial: 1\n    fingerprint: ${fp}\n    twin: { trial: 2, fingerprint: ffff }`

test('a remote is the https address of its repository, whatever form git gives it in', () => {
  assert.equal(repositoryUrl('git@github.com:acme/lib.git'), 'https://github.com/acme/lib')
  assert.equal(repositoryUrl('ssh://git@git.example.com/team/lib'), 'https://git.example.com/team/lib')
  assert.equal(repositoryUrl('https://user:token@github.com/acme/lib.git'), 'https://github.com/acme/lib')
  assert.equal(repositoryUrl('/Users/me/lib'), undefined)
  assert.equal(repositoryUrl('https://github.com/acme'), undefined)
})

test('the index lists each proven, committed and pushed bundle at the commit that holds it, and says why each other is left out', async () => {
  const root = tmp()
  const bare = tmp()
  sh(bare, 'init', '-q', '--bare')
  sh(root, 'init', '-q', '-b', 'main')
  const app = bundle(root, 'apps', 'notes')
  writeFileSync(join(app, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  entry(root, 'apps', 'notes', proven(await bundleFingerprint(app), 'stand-in'))
  const crm = bundle(root, 'connectors', 'crm', { description: 'Reads CRM contacts' })
  entry(root, 'connectors', 'crm', proven(await bundleFingerprint(crm), 'real'))
  bundle(root, 'connectors', 'draft')
  entry(root, 'connectors', 'draft', 'status: proposed')
  const stale = bundle(root, 'plugins', 'moved')
  entry(root, 'plugins', 'moved', proven(await bundleFingerprint(stale), 'real'))
  sh(root, 'add', '-A'); sh(root, 'commit', '-q', '-m', 'a')
  sh(root, 'remote', 'add', 'origin', bare); sh(root, 'push', '-q', 'origin', 'main')
  // Changed after its proof, committed and pushed: the proof is of another folder.
  writeFileSync(join(stale, 'index.mjs'), 'export const a = 2\n')
  sh(root, 'commit', '-q', '-am', 'b'); sh(root, 'push', '-q', 'origin', 'main')
  // Proven but never pushed: nobody else could install the commit.
  const late = bundle(root, 'plugins', 'late')
  entry(root, 'plugins', 'late', proven(await bundleFingerprint(late), 'real'))
  sh(root, 'add', '-A'); sh(root, 'commit', '-q', '-m', 'c')
  sh(root, 'remote', 'set-url', 'origin', 'git@github.com:acme/lib.git')

  const { index, left } = await libraryIndex(root, { fingerprint: bundleFingerprint })
  assert.deepEqual(left.map(l => [l.name, l.why]), [
    ['draft', 'its entry is `proposed`, not `proven`'],
    ['late', 'the commit that holds it is not pushed'],
    ['moved', 'its folder has changed since the trial its entry names'],
  ])
  // dsh's own validator reads it, and installs each version from the commit and folder it was proven at.
  const read = parseMarketIndex(JSON.parse(JSON.stringify(index)), 'https://raw.githubusercontent.com/acme/lib/main/index.json')
  assert.deepEqual(read.plugins.map(p => p.name), ['@acme/notes', '@acme/crm'])
  const [notes, crmPlugin] = read.plugins
  const first = sh(root, 'log', '--format=%H', '--reverse').split('\n')[0]
  assert.deepEqual(marketInstallTarget(notes.name, notes.versions[0]), { spec: `git+https://github.com/acme/lib.git#${first}&path:/apps/notes` })
  assert.equal(notes.versions[0].engines.dsh, '>=0.2.2-rc.5 <0.3.0')
  assert.equal(notes.title, 'notes title')
  assert.equal(notes.description, 'Use when the user wants notes')
  assert.match(notes.icon, /^data:image\/svg\+xml;base64,/)
  assert.deepEqual([notes.metadata.category, notes.metadata.labels], ['app', ['stand-in']])
  assert.deepEqual([crmPlugin.description, crmPlugin.metadata.category, crmPlugin.metadata.labels], ['Reads CRM contacts', 'connector', ['real-service']])
  assert.deepEqual(crmPlugin.repository, { url: 'https://github.com/acme/lib', directory: 'connectors/crm' })
  // A library with no remote on a git host has nothing to install from.
  sh(root, 'remote', 'set-url', 'origin', bare)
  await assert.rejects(libraryIndex(root, { fingerprint: bundleFingerprint }), /no remote "origin" on a git host/)
  rmSync(root, { recursive: true }); rmSync(bare, { recursive: true })
})
