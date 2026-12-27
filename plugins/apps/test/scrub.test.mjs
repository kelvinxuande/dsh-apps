import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { scrubTree } from '../bench/scrub.mjs'

test('an archive is scrubbed file by file, and a link in it is left alone with what it names', async () => {
  const root = await mkdtemp(join(tmpdir(), 'scrub-'))
  try {
    const secret = 'made-up-secret-value'
    await mkdir(join(root, 'archive', 'deep'), { recursive: true })
    await writeFile(join(root, 'outside.txt'), secret)
    await writeFile(join(root, 'archive', 'deep', 'a.txt'), `key ${secret}`)
    await symlink(join(root, 'outside.txt'), join(root, 'archive', 'link'))
    // What a browser leaves in its profile: a link to a device or a socket, which is no folder.
    await symlink('/dev/null', join(root, 'archive', 'SingletonSocket'))
    assert.deepEqual(await scrubTree(join(root, 'archive'), [secret]), [join(root, 'archive', 'deep', 'a.txt')])
    assert.doesNotMatch(await readFile(join(root, 'archive', 'deep', 'a.txt'), 'utf8'), /made-up/)
    assert.equal(await readFile(join(root, 'outside.txt'), 'utf8'), secret)
  } finally { await rm(root, { recursive: true, force: true }) }
})
