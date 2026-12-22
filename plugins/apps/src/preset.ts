/**
 * Builds the Apps Agent preset definition from Creator's plugin list and
 * preset/mode.yml. Pure: no I/O, so tests can run it on any Creator list.
 */
import { parse } from 'yaml'
import { JS_TAG } from './check.js'

/** A Loader entry as the preset registry stores it; `!!js` scalars are `{ __jsExpr }` objects. */
export interface Entry {
  id?: string
  name: string
  [key: string]: unknown
}

export interface PresetDefinition {
  id: string
  name?: string
  description?: string
  order?: number
  plugins: Entry[]
}

export interface Mode {
  id: string
  name?: string
  description?: string
  order?: number
  /** Creator rows left out, by id (top-level rows only: a row inside a group is changed by replacing the group). */
  remove?: string[]
  /** Creator rows replaced whole, matched by id. */
  replace?: Entry[]
  /** Rows added after Creator's list. */
  append?: Entry[]
  /** Rows added at the end of one of Creator's groups, by the group's id: for a row that needs a service the group keeps to itself. */
  into?: { group: string; rows: Entry[] }[]
}


/** Parse a YAML entry list (or patch file) the way dsh's Loader reads it. */
export function parseLoaderYaml(text: string): unknown {
  return parse(text, { customTags: [JS_TAG] })
}

export function parseMode(text: string): Mode {
  const mode = parse(text) as Mode
  if (!mode || typeof mode.id !== 'string' || !/^[a-z0-9-]+$/.test(mode.id)) {
    throw new Error('preset/mode.yml needs an id of lowercase letters, digits and hyphens')
  }
  return mode
}

/**
 * Creator's preset plugins from a shipped preset patch (`- insert: [{ id: preset-cordis, ... }]`).
 * Used when the live registry has no Creator to copy.
 */
export function creatorPluginsFromPatch(patchText: string, row = 'preset-cordis'): Entry[] {
  const patches = parseLoaderYaml(patchText)
  if (Array.isArray(patches)) {
    for (const patch of patches) {
      for (const entry of (patch as { insert?: Entry[] })?.insert ?? []) {
        const config = entry.config as { plugins?: Entry[] } | undefined
        if (entry.id === row && Array.isArray(config?.plugins)) return config.plugins
      }
    }
  }
  throw new Error(`no ${row} insert row with a plugins list`)
}

/**
 * mode.yml with the skill roots of one of its rows set, by row id. mode.yml cannot name a
 * folder inside the installed plugin (it moves with the install), so the host plugin
 * fills it in at start, as it does the persona texts. A row id mode.yml does not have
 * leaves the mode as it is.
 */
export function withSkillDirs(mode: Mode, rowId: string, dirs: readonly string[]): Mode {
  const fill = (row: Entry): Entry => (row.id === rowId ? { ...row, config: { ...(row.config as object ?? {}), customSkillDirs: [...dirs] } } : row)
  return { ...mode, ...(mode.replace ? { replace: mode.replace.map(fill) } : {}), ...(mode.append ? { append: mode.append.map(fill) } : {}) }
}

/**
 * Creator's plugins with mode.yml applied. A remove or replace naming a row Creator no
 * longer has, or an append naming a row it already has, is skipped with a
 * warning, so a dsh update that renames a row degrades the mode instead of
 * removing it.
 */
export function buildPreset(creator: readonly Entry[], mode: Mode): { definition: PresetDefinition; warnings: string[] } {
  const warnings: string[] = []
  let plugins = creator.map(entry => structuredClone(entry))
  for (const id of mode.remove ?? []) {
    if (!plugins.some(p => p.id === id)) warnings.push(`mode.yml removes "${id}", which Creator no longer has; skipped`)
    plugins = plugins.filter(p => p.id !== id)
  }
  for (const row of mode.replace ?? []) {
    const i = plugins.findIndex(p => p.id === row.id)
    if (i < 0) warnings.push(`mode.yml replaces "${row.id}", which Creator no longer has; skipped`)
    else plugins[i] = structuredClone(row)
  }
  for (const row of mode.append ?? []) {
    if (plugins.some(p => p.id === row.id)) warnings.push(`mode.yml appends "${row.id}", which Creator already has; skipped (use replace)`)
    else plugins.push(structuredClone(row))
  }
  for (const { group, rows } of mode.into ?? []) {
    const target = plugins.find(p => p.id === group)
    if (!target || !Array.isArray(target.config)) { warnings.push(`mode.yml adds rows into "${group}", which Creator no longer has as a group; skipped`); continue }
    for (const row of rows) {
      if ((target.config as Entry[]).some(p => p.id === row.id)) warnings.push(`mode.yml adds "${row.id}" into "${group}", which already has it; skipped`)
      else (target.config as Entry[]).push(structuredClone(row))
    }
  }
  const definition: PresetDefinition = { id: mode.id, plugins }
  if (mode.name !== undefined) definition.name = mode.name
  if (mode.description !== undefined) definition.description = mode.description
  if (mode.order !== undefined) definition.order = mode.order
  return { definition, warnings }
}
