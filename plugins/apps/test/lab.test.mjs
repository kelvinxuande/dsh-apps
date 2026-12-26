// The folder the bench keeps its libraries and an earlier commit's checkout in (bench/lab.mjs).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { checkoutOf, labDir, newLibraryDir } from '../bench/lab.mjs'

const temp = fn => () => { const root = realpathSync(mkdtempSync(join(tmpdir(), 'apps-lab-'))); try { fn(root) } finally { rmSync(root, { recursive: true, force: true }) } }

test('the lab is beside the repository, or where DSH_APPS_LAB says', () => {
  assert.equal(labDir('/w/dsh-apps', {}), '/w/dsh-lab')
  assert.equal(labDir('/w/dsh-apps', { DSH_APPS_LAB: '/else/lab' }), '/else/lab')
})

test('a new library is dated, and a second one that day does not land in the first', temp(root => {
  const day = new Date('2026-01-02T10:00:00Z')
  const first = newLibraryDir(root, day)
  assert.equal(first, join(root, 'libraries', '2026-01-02'))
  assert.equal(existsSync(first), false, 'its maker makes it')
  mkdirSync(first)
  assert.equal(newLibraryDir(root, day), `${first}-2`)
}))

test('an earlier commit is checked out, prepared, and taken away again, also when it cannot be prepared', temp(root => {
  const repo = join(root, 'repo'), lab = join(root, 'lab'), pkg = join(repo, 'plugins', 'apps', 'package.json')
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim()
  mkdirSync(join(repo, 'plugins', 'apps'), { recursive: true })
  git('init', '-q')
  writeFileSync(pkg, '"earlier"'); git('add', '-A'); git('commit', '-qm', 'one')
  const sha = git('rev-parse', 'HEAD')
  writeFileSync(pkg, '"later"'); git('commit', '-qam', 'two')

  const made = checkoutOf('HEAD~1', { repo, lab, prepare: plugin => writeFileSync(join(plugin, 'built'), '') })
  assert.equal(made.commit, sha)
  assert.equal(basename(made.root), sha.slice(0, 12))
  assert.equal(readFileSync(join(made.plugin, 'package.json'), 'utf8'), '"earlier"')
  assert.ok(existsSync(join(made.plugin, 'built')))
  made.remove(); made.remove()
  const gone = () => { assert.deepEqual(readdirSync(join(lab, 'worktrees')), []); assert.equal(git('worktree', 'list').split('\n').length, 1) }
  gone()
  assert.throws(() => checkoutOf('HEAD', { repo, lab, prepare: () => { throw new Error('npm ci failed') } }), /npm ci failed/)
  gone()
  assert.throws(() => checkoutOf('no-such', { repo, lab }), /--against no-such: this repository has no such commit/)
  assert.equal(readFileSync(pkg, 'utf8'), '"later"', 'the checkout itself is not touched')
}))
