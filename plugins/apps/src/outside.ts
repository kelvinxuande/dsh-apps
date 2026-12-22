/**
 * What came into a profile past the install gate.
 *
 * The rules that keep an agent out of a profile read a call's text, and a path built at run time
 * gets past them. What the profile holds does not: its `package.json` names every installed
 * package and every bundle that is on. The mode row (mode.ts) reads it when a session first
 * acts, around each of that session's own tool calls, and when a turn ends:
 *
 *   - a package or a turned-on bundle that appeared while one of the session's own calls ran,
 *     and that the gate did not let in, is that agent's doing. It is turned off, and the agent
 *     is told to remove it, trial it and install it through `plugin_manager`;
 *   - a package that appeared at another moment may be the user's, from the Plugins page, or
 *     another session's. It is left on, and the agent is told once;
 *   - a linked folder the gate let in for any session (installed.json) and unchanged since is
 *     neither: a session open while another installs through the gate is not told of it.
 *
 * Any kind of package counts (a linked folder, a file, a registry name, an address), since a
 * built bundle could be packed or published and installed from there.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface ProfileState { /** Each installed package and what it is installed from. */ deps: Map<string, string>; /** The bundles that are on. */ bundles: Set<string> }

export function profileState(profile: string): ProfileState {
  try {
    const pkg = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as { dependencies?: Record<string, unknown>; dsh?: { profile?: { bundles?: unknown } } }
    const bundles = pkg.dsh?.profile?.bundles
    return {
      deps: new Map(Object.entries(pkg.dependencies ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string')),
      bundles: new Set(Array.isArray(bundles) ? bundles.filter((b): b is string => typeof b === 'string') : []),
    }
  } catch { return { deps: new Map(), bundles: new Set() } }
}

/** Something a profile holds now and did not before: a package that is new or installed from elsewhere, or a bundle turned on. */
export interface Arrival { key: string; name: string; /** What the package is installed from; absent for a bundle that was only turned on. */ spec?: string }

export function arrivals(before: ProfileState, now: ProfileState): Arrival[] {
  const out: Arrival[] = []
  for (const [name, spec] of now.deps) if (before.deps.get(name) !== spec) out.push({ key: `dep:${name}=${spec}`, name, spec })
  for (const name of now.bundles) if (!before.bundles.has(name)) out.push({ key: `on:${name}`, name })
  return out
}

/** How an arrival is named to the agent: a linked folder by its path, any other package by its name and source. */
export const arrivalText = (a: Arrival, folder?: string): string => folder ?? (a.spec ? `${a.name} (${a.spec})` : a.name)

/**
 * What to do about the arrivals of one session at a turn's end. `mine` came in while one of the
 * session's own calls ran; `allowed` is what the gate let in; `told` what the agent was already told of.
 */
export function sortArrivals(found: readonly Arrival[], sets: { mine: ReadonlySet<string>; allowed: ReadonlySet<string>; told: ReadonlySet<string> }): { off: Arrival[]; tell: Arrival[] } {
  const open = found.filter(a => !sets.allowed.has(a.key) && !sets.told.has(a.key))
  const off = open.filter(a => sets.mine.has(a.key))
  // A bundle someone else turned on is theirs to run (installed.ts); a package from elsewhere is still said.
  const tell = open.filter(a => !sets.mine.has(a.key) && a.spec !== undefined)
  return { off, tell }
}

/**
 * Leave out what the gate let in for any session: a package whose linked folder installed.json notes
 * and that still has the fingerprint the gate allowed (`unchanged`). Without this, a session open
 * while another installs through the gate would take that install for an outside one.
 */
export function throughGate(found: readonly Arrival[], linked: ReadonlyMap<string, string>, unchanged: ReadonlySet<string>): Arrival[] {
  return found.filter(a => { const dir = linked.get(a.name); return !(dir && unchanged.has(dir)) })
}
