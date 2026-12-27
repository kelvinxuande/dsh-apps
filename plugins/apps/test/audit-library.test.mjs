import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('offline audit separates status, source, decoder and installed dependency versions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'apps', 'demo')
  await mkdir(join(dir, 'node_modules', 'sample'), { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }))
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/sample': { version: '1.0.0' } } }))
  await writeFile(join(dir, 'node_modules/sample/package.json'), JSON.stringify({ version: '2.0.0' }))
  await writeFile(join(dir, 'index.js'), 'let body = ""; body += chunk')
  await writeFile(dir + '.md', '---\nstatus: proposed\n---\n')
  const script = fileURLToPath(new URL('../scripts/audit-library.mjs', import.meta.url))
  const result = JSON.parse(execFileSync(process.execPath, [script, root, '0.3.0-rc.4'], { encoding: 'utf8' }))
  assert.equal(result.dsh, '0.3.0-rc.4')
  assert.equal(result.report[0].verification, 'requires trial')
  assert.equal(result.report[0].reader, 'legacy')
  assert.deepEqual(result.report[0].dependencyIssues, ['node_modules/sample: version mismatch'])
})
