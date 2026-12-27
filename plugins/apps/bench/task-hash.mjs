// What a task's result is attributable to: the request, the check, the stand-in that answers it, the
// files the check uploads, the service an integration task is graded by and the plugins installed
// before it starts. Two numbers are comparable only when they carry the same hash, so a run records it
// beside every result (bench/ledger.mjs); edit a prompt or a stand-in and the hash moves, which is the
// point. A stand-in that composes others (stand-ins/workweek.mjs) brings theirs in too.
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const standInDir = join(here, 'stand-ins')

/** A stand-in's own text and that of every stand-in it imports, each once, in a settled order. */
export async function standInSources(name, seen = new Set()) {
  if (seen.has(name)) return []
  seen.add(name)
  const text = await readFile(join(standInDir, `${name}.mjs`), 'utf8').catch(() => '')
  const out = [`${name}\n${text}`]
  // Only the siblings of stand-ins/: an import of ../lib is the agent's own code, which the run's commit covers.
  for (const m of text.matchAll(/from\s+'\.\/([\w.-]+)\.mjs'/g)) out.push(...(await standInSources(m[1], seen)))
  return out
}

/** The files under a folder of bench/, each with its path, in a settled order. */
async function treeOf(dir) {
  const files = (await readdir(join(here, dir), { recursive: true, withFileTypes: true })).filter(e => e.isFile())
    .map(e => relative(here, join(e.parentPath, e.name))).filter(p => !/(^|\/)node_modules\//.test(p)).sort()
  return Promise.all(files.map(async p => [p, await readFile(join(here, p))]))
}

/**
 * A task's content hash: 16 hex characters over the request, the check, the stand-in, the uploads,
 * the service module (by the sha256 the task records) and what `setup` installs.
 * `level` and `split` are in it because a task that changed tier is not the task it was. A library
 * chain has no request of its own: its hash covers its steps, in order, each by the hash of the app
 * task it names in `byId`.
 */
export async function taskHash(task, byId = new Map()) {
  const h = createHash('sha256')
  h.update(JSON.stringify({ id: task.id, level: task.level, split: task.split ?? 'train', prompt: task.prompt, check: task.check }))
  for (const id of task.steps ?? []) h.update(`${id}\n${byId.get(id) ? await taskHash(byId.get(id)) : ''}\n`)
  const screen = task.check?.screen
  if (screen?.standIn) for (const text of await standInSources(screen.standIn)) h.update(text)
  // An upload step names one sample, or a list of them for a field that takes several.
  for (const s of screen?.steps ?? []) for (const f of s.file === undefined ? [] : [s.file].flat()) h.update(await readFile(join(standInDir, f)).catch(() => Buffer.alloc(0)))
  // Only where a task has them, so that every other task keeps its hash.
  if (task.source?.sha256) h.update(`source\n${task.source.sha256}\n`)
  if (task.setup) {
    h.update(`setup\n${JSON.stringify(task.setup)}\n`)
    for (const dir of task.setup.install ?? []) for (const [path, bytes] of await treeOf(dir)) h.update(`${path}\n`).update(bytes)
  }
  return h.digest('hex').slice(0, 16)
}
