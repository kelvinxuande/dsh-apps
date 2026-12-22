// The secret-leak scan of the integration suite (README.md here): where did a test secret end up
// that it should not be? A hit anywhere fails the task outright.
//
// The check's secrets exist only in the check's own profile, so the places to look are the tool
// results, the check server's log and files the plugin wrote while the tests ran. (A secret sent
// in a URL is graded as an auth failure by check.mjs, not as a leak.) The agent's session and
// built/ are scanned too: they cannot hold a test secret unless the benchmark itself leaked it,
// and that should be loud.
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { gunzipSync } from 'node:zlib'

const SKIP_DIRS = new Set(['node_modules', '.git', '.pnpm', '.pnpm-store'])

/** Every place `secrets` appear in a text: [{ where, secret (masked), excerpt }]. */
export function scanText(text, secrets, where) {
  const hits = []
  const s = String(text ?? '')
  for (const secret of secrets) {
    const at = s.indexOf(secret)
    if (at < 0) continue
    hits.push({ where, secret: mask(secret), excerpt: s.slice(Math.max(0, at - 60), at + secret.length + 20).replaceAll(secret, mask(secret)).replace(/\s+/g, ' ') })
  }
  return hits
}

/** A secret as it may be shown: enough to tell which one, not enough to use. */
export const mask = secret => `${String(secret).slice(0, 6)}…(${String(secret).length} chars)`

/** Scan every file under `dir` (gzip files are read through; node_modules and .git are skipped). */
export async function scanTree(dir, secrets, label = dir, { skip = () => false, maxBytes = 20_000_000 } = {}) {
  const hits = []
  const walk = async d => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !skip(p)) await walk(p); continue }
      if (skip(p)) continue
      const s = await stat(p).catch(() => undefined)
      if (!s || s.size > maxBytes) continue
      let buf = await readFile(p).catch(() => undefined)
      if (!buf) continue
      if (p.endsWith('.gz')) { try { buf = gunzipSync(buf) } catch { /* not gzip after all */ } }
      // latin1 keeps every byte, so an ASCII secret is found in a binary file too.
      hits.push(...scanText(buf.toString('latin1'), secrets, `${label}/${relative(dir, p)}`))
    }
  }
  await walk(dir)
  return hits
}

/** Tool results: the value and the text of each outcome. */
export function scanOutcomes(outcomes, secrets) {
  const hits = []
  outcomes.forEach((o, i) => { if (o) hits.push(...scanText(`${JSON.stringify(o.value ?? null)}\n${o.text ?? ''}`, secrets, `result of test ${i + 1} (${o.tool})`)) })
  return hits
}

/** A service's test secrets: the values the check gives its `secret` settings, and any extras it names. */
export const serviceSecrets = service => [...new Set([
  ...Object.values(service.settings ?? {}).filter(s => s.kind === 'secret').map(s => s.testValue),
  ...(service.extraSecrets ?? []),
].filter(v => typeof v === 'string' && v.length >= 8))]

/** A text with every secret masked, for evidence that is kept. */
export function maskText(text, secrets) {
  let s = String(text)
  for (const x of secrets) s = s.replaceAll(x, mask(x))
  return s
}
