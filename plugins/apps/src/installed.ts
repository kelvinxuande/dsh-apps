/**
 * What the install gate let into the profile, and the check that it is still what was trialled.
 *
 * A local bundle is installed as a link to its folder, so an edit there, or a `git pull` in the
 * library, is live at the next start with no trial behind it. Each install the gate allows is
 * noted in <dsh home>/dsh-apps/installed.json with the folder's fingerprint. When the app starts
 * and when a session begins, every noted bundle still linked into the profile is hashed again
 * (recheck). One that changed is turned off through dsh's plugin manager, once for that change,
 * and Apps Agent's sessions carry a note asking the user to let it be trialled again. Turning it
 * back on is then an install to the gate (mode.ts). A user who turns it on themselves on the
 * Plugins page has accepted it as it is, and is not asked again for the same change.
 *
 * Only what the gate let in is noted: a bundle the user linked themselves is theirs.
 */
import { readFile, mkdir, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { appsHome } from './runtime.js'
import { writeJson } from './runs.js'
// A failed profile read cannot confirm that a plugin was disabled.
async function enabled(profile: string, name: string): Promise<boolean> {
  const pkg = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))
  const names = pkg.dsh?.profile?.bundles
  if (!Array.isArray(names)) throw new Error('Cannot confirm enabled bundles in ' + profile)
  return names.includes(name)
}

export interface Installed {
  dir: string
  name: string
  /** The folder's fingerprint when the gate let it in. */
  fingerprint: string
  at: string
  /** The changed fingerprint it was last turned off for, so that one change turns it off once. */
  offFor?: string
}

export const installedPath = (env: NodeJS.ProcessEnv = process.env) => join(appsHome(env), 'installed.json')

export async function readInstalled(path = installedPath()): Promise<Installed[]> {
  let raw: string
  try { raw = await readFile(path, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
  const list: unknown = JSON.parse(raw)
  if (!Array.isArray(list) || !list.every(i => i && ['dir', 'name', 'fingerprint', 'at'].every(k => typeof i[k] === 'string' && i[k]) && (i.offFor === undefined || typeof i.offFor === 'string'))) {
    throw new Error('Invalid installation registry at ' + path)
  }
  return list
}

// Atomic directory creation serializes the entire update across Harness processes.
// A stale lock is reported, never stolen from a potentially active writer.
async function locked<T>(path: string, update: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true })
  const lock = path + '.lock'
  const deadline = Date.now() + 30000
  for (;;) {
    try { await mkdir(lock); break } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() >= deadline) throw e
      await new Promise(resolve => setTimeout(resolve, 25 + Math.random() * 50))
    }
  }
  try { return await update() } finally { await rmdir(lock) }
}

async function save(list: Installed[], path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeJson(path, list)
}

/**
 * Note an install once its call has ended, and only when it went in: the call did not fail and the
 * profile now links the folder. The fingerprint is the one the gate allowed, taken before the call ran.
 * An install that failed leaves no note, so nothing is rechecked or turned off in its name.
 */
export async function noteIfInstalled(entry: { dir: string; name: string; fingerprint: string }, outcome: { failed: boolean; linked: Map<string, string> }, path = installedPath()): Promise<boolean> {
  if (outcome.failed || outcome.linked.get(entry.name) !== entry.dir) return false
  await noteInstalled(entry, path)
  return true
}

/** Note an install the gate allowed: the folder as it is now is what was trialled. */
export async function noteInstalled(entry: { dir: string; name: string; fingerprint: string }, path = installedPath()): Promise<void> {
  await locked(path, async () => {
    const list = (await readInstalled(path)).filter(i => i.dir !== entry.dir)
    await save([...list, { ...entry, at: new Date().toISOString() }], path)
  })
}

export interface Changed extends Installed { now: string; /** Whether the profile still selects it (the user turned it back on, or it could not be turned off). */ on: boolean }

/**
 * The noted bundles, still linked into the profile, whose folder is no longer what the gate let
 * in. Each is turned off (`turnOff`) once per change; `on` says whether the profile selects it after that.
 */
export async function recheck(opts: {
  profile: string
  /** The folders linked into the profile, by package name (runtime.ts linkedFolders). */
  linked: Map<string, string>
  fingerprint: (dir: string) => Promise<string>
  /** Turn a bundle off in the profile; undefined when dsh offers no way. */
  turnOff?: (name: string) => Promise<unknown>
  path?: string
}): Promise<Changed[]> {
  const path = opts.path ?? installedPath()
  return locked(path, () => checkLocked(opts, path))
}

async function checkLocked(opts: Parameters<typeof recheck>[0], path: string): Promise<Changed[]> {
  const list = await readInstalled(path)
  const changed: Changed[] = []
  let wrote = false
  for (const i of list) {
    if (opts.linked.get(i.name) !== i.dir) continue
    const now = await opts.fingerprint(i.dir)
    if (i.fingerprint === now) {
      // Back to what was let in: the same change made again is a new change.
      if (i.offFor) { delete i.offFor; wrote = true }
      continue
    }
    if (i.offFor !== now && opts.turnOff) await opts.turnOff(i.name).catch(() => undefined)
    const on = await enabled(opts.profile, i.name)
    if (i.offFor !== now && opts.turnOff && !on) {
      i.offFor = now
      wrote = true
    }
    changed.push({ ...i, now, on })
  }
  if (wrote) await save(list, path)
  return changed
}

/** The note Apps Agent's sessions carry while an installed bundle is not what was trialled; empty when none is. */
export function changedNote(changed: readonly Changed[], canTurnOff: boolean): string {
  // A bundle the user turned back on is theirs to run as it is.
  const failed = changed.filter(c => canTurnOff && c.on && c.offFor !== c.now)
  const warning = failed.length ? 'Could not turn off changed bundles: ' + failed.map(c => c.name).join(', ') + '. They are still running. Warn the user and retry the check.\n' : ''
  const open = changed.filter(c => !c.on || !canTurnOff)
  if (!open.length) return warning
  const list = open.map(c => `${c.name} (${c.dir})`).join('; ')
  return warning + `# Installed bundles that changed\n\n${open.length === 1 ? 'This installed bundle has' : 'These installed bundles have'} changed since the trial ${open.length === 1 ? 'it was' : 'they were'} installed on: ${list}. ${canTurnOff ? `${open.length === 1 ? 'It has' : 'They have'} been turned off` : `${open.length === 1 ? 'It is' : 'They are'} still running, because this Harness offers no way to turn a bundle off from here`}. Say so to the user in one line at the start of your first reply in a conversation, and ask whether to trial ${open.length === 1 ? 'it' : 'them'} again now. When they agree: run apps_trial on the folder as it is, fix what it reports, then install it with plugin_manager (install_bundle, target = the folder's path), which turns it back on. Do not turn it on any other way.`
}
