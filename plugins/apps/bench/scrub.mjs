// Scrub a benchmark run's files of secrets before they are kept.
//
// Every text file has the run's API key values (and key-shaped strings) replaced.
// zstd session logs (copied from dsh) are decoded, scrubbed and stored as gzip JSONL,
// which any tool reads. A binary file that contains a key value is
// deleted. After scrubbing, the tree is scanned again; a key value that survives throws.
import { lstat, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { redact } from '../lib/runtime.js'
import { decompressLog } from '../lib/trial.js'

const looksText = buf => !buf.subarray(0, 8000).includes(0)

/** The files of a tree. A link is left alone: what it names is outside the archive, and may be neither a file nor a folder (a browser's socket). */
async function files(path) {
  const s = await lstat(path).catch(() => undefined)
  if (!s) return []
  if (s.isFile()) return [path]
  if (!s.isDirectory()) return []
  const out = []
  for (const e of await readdir(path, { withFileTypes: true })) out.push(...await files(join(path, e.name)))
  return out
}

/** Scrub `path` (a file or folder) in place. Returns the files in which a key value was found and removed. */
export async function scrubTree(path, secrets) {
  const keys = secrets.filter(s => s && s.length >= 8)
  const found = []
  for (const file of await files(path)) {
    let buf = await readFile(file)
    if (file.endsWith('.zstd')) {
      const text = decompressLog(buf)
      if (keys.some(k => text.includes(k))) found.push(file)
      await writeFile(file.replace(/\.zstd$/, '.gz'), gzipSync(redact(text, keys)))
      await rm(file)
      continue
    }
    if (file.endsWith('.gz')) {
      const text = gunzipSync(buf).toString()
      const clean = redact(text, keys)
      if (clean !== text) { if (keys.some(k => text.includes(k))) found.push(file); await writeFile(file, gzipSync(clean)) }
      continue
    }
    if (!looksText(buf)) {
      if (keys.some(k => buf.includes(Buffer.from(k)))) { found.push(file); await rm(file) }
      continue
    }
    const text = buf.toString()
    const clean = redact(text, keys)
    if (clean !== text) {
      if (keys.some(k => text.includes(k))) found.push(file)
      await writeFile(file, clean)
    }
  }
  // Verify: no key value anywhere, compressed or not.
  for (const file of await files(path)) {
    const buf = await readFile(file)
    const text = file.endsWith('.gz') ? gunzipSync(buf).toString() : buf.toString()
    for (const k of keys) if (text.includes(k)) throw new Error(`a key value survived scrubbing in ${file}`)
  }
  return found
}
