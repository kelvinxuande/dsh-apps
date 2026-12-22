/**
 * A bundle's content fingerprint: the SHA-256, whole, of every file in the bundle folder except
 * what SKIP names: installed dependencies, git's own folder, coverage output and macOS's
 * `.DS_Store`. A name in SKIP is passed over wherever it lies in the folder. A lockfile in the folder is a file like any other,
 * so a change to what the dependencies resolve to changes the fingerprint. apps_trial records it with each trial, and the install
 * gate (gate.ts) compares it, so a bundle changed after its last passing trial must be
 * trialled again before it is installed.
 *
 * A folder that cannot be hashed whole has no fingerprint: one with a file that cannot be read,
 * with more files than the limit, or with a symbolic link that leads out of it (what the link
 * points at can change with no change here). `bundleFingerprint` then returns a value that says
 * why and equals no fingerprint, so every comparison fails closed; `fingerprintProblem` reads it.
 */
import { createHash } from 'node:crypto'
import { readFile, readdir, readlink, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

const SKIP = new Set(['node_modules', '.git', 'coverage', '.DS_Store'])
export const FILE_LIMIT = 2000
const NONE = 'no fingerprint: '

/** Why a value from bundleFingerprint is not a fingerprint, or undefined when it is one. */
export const fingerprintProblem = (fingerprint: string | undefined): string | undefined => fingerprint?.startsWith(NONE) ? fingerprint.slice(NONE.length) : undefined

export async function bundleFingerprint(dir: string): Promise<string> {
  try { return await hashFolder(dir) } catch (e) { return `${NONE}${(e as Error).message}` }
}

async function hashFolder(dir: string): Promise<string> {
  const root = await realpath(dir).catch(() => { throw new Error(`${dir} cannot be read`) })
  const files: string[] = []
  const links: string[] = []
  const walk = async (d: string) => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => { throw new Error(`${relative(dir, d) || dir} cannot be read`) })
    for (const entry of entries) {
      if (SKIP.has(entry.name)) continue
      const p = join(d, entry.name)
      if (entry.isDirectory()) await walk(p)
      else if (entry.isSymbolicLink()) links.push(p)
      else if (entry.isFile()) files.push(p)
      if (files.length + links.length > FILE_LIMIT) throw new Error(`the folder holds more than ${FILE_LIMIT} files outside node_modules, so it cannot be hashed whole. Move data and build output out of the bundle`)
    }
  }
  await walk(dir)
  const hash = createHash('sha256')
  for (const f of files.sort()) {
    hash.update(relative(dir, f)).update('\0')
    hash.update(await readFile(f).catch(() => { throw new Error(`${relative(dir, f)} cannot be read`) })).update('\0')
  }
  // A link that stays inside the folder is hashed as where it points: the file it reaches is hashed above.
  for (const l of links.sort()) {
    const to = await realpath(l).catch(() => undefined)
    if (!to || !(to === root || to.startsWith(root + sep))) throw new Error(`${relative(dir, l)} is a symbolic link that leads out of the folder${to ? '' : ' or nowhere'}, so what the bundle holds can change with no change here. Copy the file in`)
    hash.update(relative(dir, l)).update('\0link\0').update(await readlink(l)).update('\0')
  }
  return hash.digest('hex')
}
