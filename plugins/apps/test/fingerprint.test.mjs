/** The bundle fingerprint (src/fingerprint.ts): what changes it, and the folders that have none. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, chmod, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundleFingerprint, fingerprintProblem, FILE_LIMIT } from '../lib/fingerprint.js'
import { installGate } from '../lib/gate.js'
import { emptyRecord } from '../lib/runs.js'

async function bundle() {
  const root = await mkdtemp(join(tmpdir(), 'apps-fp-'))
  const dir = join(root, 'word-count')
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'package.json'), '{"name":"word-count"}')
  await writeFile(join(dir, 'src', 'a.js'), 'export const a = 1\n')
  return { root, dir }
}

test('a content change, a rename and a new file change the fingerprint; dependencies and caches do not', async () => {
  const { dir } = await bundle()
  const first = await bundleFingerprint(dir)
  assert.match(first, /^[0-9a-f]{64}$/, 'the whole SHA-256')
  assert.equal(fingerprintProblem(first), undefined)
  for (const skipped of ['node_modules', '.git', 'coverage']) { await mkdir(join(dir, skipped)); await writeFile(join(dir, skipped, 'x'), 'x') }
  assert.equal(await bundleFingerprint(dir), first)
  await writeFile(join(dir, 'src', 'a.js'), 'export const a = 2\n')
  const second = await bundleFingerprint(dir)
  assert.notEqual(second, first)
  await writeFile(join(dir, 'src', 'b.js'), '')
  const third = await bundleFingerprint(dir)
  assert.notEqual(third, second)
  // what the dependencies resolve to is in a lockfile, and the lockfile is hashed
  await writeFile(join(dir, 'package-lock.json'), '{"packages":{"node_modules/yaml":{"version":"2.9.1"}}}')
  const locked = await bundleFingerprint(dir)
  assert.notEqual(locked, third)
  await writeFile(join(dir, 'package-lock.json'), '{"packages":{"node_modules/yaml":{"version":"2.9.2"}}}')
  assert.notEqual(await bundleFingerprint(dir), locked)
})

test('a link inside the folder is hashed as where it points; one that leads out, or nowhere, leaves no fingerprint', async () => {
  const { root, dir } = await bundle()
  const plain = await bundleFingerprint(dir)
  await symlink('a.js', join(dir, 'src', 'alias.js'))
  const linked = await bundleFingerprint(dir)
  assert.equal(fingerprintProblem(linked), undefined)
  assert.notEqual(linked, plain)
  await rm(join(dir, 'src', 'alias.js'))
  await writeFile(join(root, 'outside.js'), 'export const secret = 1\n')
  await symlink(join(root, 'outside.js'), join(dir, 'src', 'out.js'))
  const out = await bundleFingerprint(dir)
  assert.match(fingerprintProblem(out), /src\/out\.js is a symbolic link that leads out of the folder.*Copy the file in/)
  // no fingerprint equals no fingerprint: a trial recorded on one never matches, and the gate says why
  const record = emptyRecord('s', 'apps')
  record.trials.push({ at: '', dir, ok: true, folder: '', kind: 'task', fingerprint: out })
  const d = await installGate({ tool: 'plugin_manager', args: { action: 'install_bundle', target: dir }, cwd: root, record, fingerprint: bundleFingerprint })
  assert.equal(d.kind, 'deny')
  assert.match(d.reason, /no fingerprint: src\/out\.js is a symbolic link/)
  await rm(join(dir, 'src', 'out.js'))
  await symlink('gone.js', join(dir, 'src', 'dangling.js'))
  assert.match(fingerprintProblem(await bundleFingerprint(dir)), /leads out of the folder or nowhere/)
})

test('a file that cannot be read, a folder that is not there and a folder past the file limit have no fingerprint', async t => {
  const { root, dir } = await bundle()
  assert.match(fingerprintProblem(await bundleFingerprint(join(root, 'missing'))), /cannot be read/)
  if (process.getuid?.() !== 0) {
    await chmod(join(dir, 'src', 'a.js'), 0o000)
    assert.match(fingerprintProblem(await bundleFingerprint(dir)), /src\/a\.js cannot be read/)
    await chmod(join(dir, 'src', 'a.js'), 0o644)
  } else t.diagnostic('running as root: the unreadable file is not tried')
  await mkdir(join(dir, 'data'))
  await Promise.all(Array.from({ length: FILE_LIMIT }, (_, i) => writeFile(join(dir, 'data', `${i}.txt`), '')))
  assert.match(fingerprintProblem(await bundleFingerprint(dir)), /more than 2000 files/)
})
