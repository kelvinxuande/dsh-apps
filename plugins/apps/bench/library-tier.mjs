// The library tier: requests made one after the other on one bundle library, as a user who
// builds more than one app does. The first builds a connector and leaves it in the library; a
// later one should find it there and install it as it is, with no new trial
// (playbook SKILL.md, "The bundle library"; src/library.ts, reuseState).
//
// A chain's steps are app tasks of tasks-app.yml, with their own requests and hidden checks. Each
// step is a run of its own in a fresh dsh home, as in every suite, with two things carried over
// from the step before: the library folder, which the driver commits between steps as the user
// would (Apps Agent never commits it), and the run records, which a library entry's evidence
// names and which `reuse as it is` reads back. Nothing installed is carried over: a later step
// installs what it reuses, which is the path being measured.

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile, readdir, rm, cp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'

const GIT_USER = ['-c', 'user.name=dsh bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false']

/** The library's shelves, one per role (src/library.ts, SHELVES). */
const SHELVES = ['connectors', 'apps', 'plugins']

export const gitIn = (root, args) => new Promise(done => {
  execFile('git', ['-C', root, ...GIT_USER, ...args], { timeout: 60_000, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, stdout, stderr) =>
    done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: `${stdout}${stderr}`.trim() }))
})

async function checkedGit(root, args) {
  const result = await gitIn(root, args)
  if (result.code) throw new Error(`git ${args[0]} in the library: ${result.out}`)
  return result.out
}

async function cleanHead(root) {
  const head = await checkedGit(root, ['rev-parse', '--verify', 'HEAD'])
  if (await checkedGit(root, ['status', '--porcelain', '--untracked-files=all'])) {
    throw new Error('The benchmark needs a clean library checkout. Save tracked and untracked work first.')
  }
  return head
}

// Only the private checkout is ever reset or staged. Publish a passing commit by
// fast-forwarding the original, once its starting revision and cleanliness still match.
export async function isolateLibrary(root) {
  let head = await cleanHead(root)
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'apps-shared-library-')))
  const dir = join(parent, 'library')
  const dispose = () => rm(parent, { recursive: true, force: true })
  try {
    await checkedGit(parent, ['clone', '--quiet', '--no-local', '--', root, dir])
    if (await cleanHead(dir) !== head) throw new Error('Library changed during checkout')
    // Git excludes installed dependencies. Copy only those of tracked bundles.
    const bundles = (await checkedGit(dir, ['ls-files', '--', '*/**/package.json'])).split('\n')
    for (const file of bundles) {
      const parts = file.split('/')
      if (parts.length !== 3 || !SHELVES.includes(parts[0])) continue
      const modules = join(parts[0], parts[1], 'node_modules')
      const source = join(root, modules)
      if (await realpath(source).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })) {
        await cp(source, join(dir, modules), { recursive: true, verbatimSymlinks: true })
      }
    }
    return {
      dir, dispose,
      async publish() {
        const next = await cleanHead(dir)
        if (next === head) return
        await checkedGit(root, ['fetch', '--no-tags', '--no-write-fetch-head', dir, next])
        if (await cleanHead(root) !== head) throw new Error('Library HEAD changed during the benchmark')
        await checkedGit(root, ['merge', '--ff-only', '--no-overwrite-ignore', next])
        head = next
      },
    }
  } catch (error) {
    await dispose()
    throw error
  }
}

/** An empty library: a git repository with one shelf per role, as a user's new library starts. */
export async function makeLibrary(root) {
  await mkdir(root, { recursive: true })
  for (const shelf of SHELVES) {
    await mkdir(join(root, shelf), { recursive: true })
    await writeFile(join(root, shelf, '.gitkeep'), '')
  }
  // Each bundle keeps its own node_modules, which a clone installs again (npm ci): not history.
  await writeFile(join(root, '.gitignore'), 'node_modules/\n')
  await writeFile(join(root, 'README.md'), '# Bundle library\n')
  const init = await gitIn(root, ['init', '-q', '-b', 'main'])
  if (init.code) throw new Error(`git init in the library: ${init.out}`)
  return commitLibrary(root, 'An empty library')
}

/** What the user does between two requests: commit what the build left in the library. Undefined when nothing changed. */
export async function commitLibrary(root, message) {
  await checkedGit(root, ['add', '-A'])
  const staged = await checkedGit(root, ['diff', '--cached', '--name-only'])
  if (!staged) return undefined
  const c = await gitIn(root, ['commit', '-q', '-m', message])
  if (c.code) throw new Error(`git commit in the library: ${c.out}`)
  return { files: staged.split('\n').filter(Boolean) }
}

/**
 * The library back as its last commit left it, with anything a run added removed: what a user does
 * with a build they are not keeping. A bundle the commit knows keeps its `node_modules/`, because
 * the library ignores it and `git clean` without `-x` leaves what is ignored alone: a clone installs
 * it again and a reset need not. A folder the commit knows nothing of goes whole, dependencies and
 * all: a run that did not pass leaves one holding only the `node_modules/` it installed, and a folder
 * that is not empty is one `apps_scaffold` refuses, so the next run cannot build at the place the
 * checklist names for it.
 */
export async function resetLibrary(root) {
  const checkout = await gitIn(root, ['checkout', '--', '.'])
  if (checkout.code) throw new Error(`git checkout in the library: ${checkout.out}`)
  const clean = await gitIn(root, ['clean', '-qfd'])
  if (clean.code) throw new Error(`git clean in the library: ${clean.out}`)
  const tracked = await gitIn(root, ['ls-files'])
  if (tracked.code) throw new Error(`git ls-files in the library: ${tracked.out}`)
  const known = new Set(tracked.out.split('\n').filter(Boolean).map(p => p.split('/').slice(0, 2).join('/')))
  for (const shelf of SHELVES) {
    for (const entry of await readdir(join(root, shelf), { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory() && !known.has(`${shelf}/${entry.name}`)) await rm(join(root, shelf, entry.name), { recursive: true, force: true })
    }
  }
}

/** The run records one step leaves (its archived runrecord/), carried into the next step's dsh home. */
export async function carryRecords(fromRunrecord, toHome) {
  const runs = join(toHome, 'dsh-apps', 'runs')
  await mkdir(runs, { recursive: true })
  for (const s of await readdir(fromRunrecord).catch(() => [])) await cp(join(fromRunrecord, s), join(runs, s), { recursive: true })
}

const under = (dir, root) => { const d = resolve(dir), r = resolve(root); return d === r || d.startsWith(r + sep) }
const target = t => String(t.args?.target ?? t.args?.path ?? '').replace(/^link:/, '')

/**
 * What a step did with the library, from its run record: the connectors its plan reused and built,
 * and how each library bundle it installed got in. `reuseAsIs` is an install of a library
 * connector with no trial of it in the step: the path a proven bundle takes.
 *
 * A tool's `dir` is recorded as the agent wrote it, and Apps Agent writes a relative one (`./hacker-news`),
 * so a path is resolved against the session's own working directory, which the record names in `cwd`.
 * Without that, a relative path resolves against whatever folder the benchmark itself runs in, and a
 * library connector that was trialled before its install reads as one taken as it is.
 */
export function reuseFacts(record, library, cwd = record?.cwd) {
  const bundles = record?.plan?.bundles ?? []
  const connectors = bundles.filter(b => b.role === 'connector')
  const tools = record?.tools ?? []
  const at = d => resolve(cwd ?? '.', String(d ?? ''))
  const trialled = new Set(tools.filter(t => t.tool === 'apps_trial' && t.args?.dir).map(t => resolve(at(t.args.dir))))
  const installs = tools.filter(t => t.tool === 'plugin_manager' && /install/.test(String(t.args?.action ?? '')) && !t.isError).map(target).filter(Boolean).map(at)
  const fromLibrary = [...new Set(installs.filter(d => under(d, join(library, 'connectors'))))]
  return {
    libraryLooked: tools.filter(t => t.tool === 'apps_library').length,
    connectorsReused: connectors.filter(b => b.build === false).map(b => b.name),
    connectorsBuilt: connectors.filter(b => b.build !== false).map(b => b.name),
    libraryInstalls: fromLibrary.map(d => ({ name: basename(d), trialled: trialled.has(d) })),
    reuseAsIs: fromLibrary.filter(d => !trialled.has(d)).map(d => basename(d)),
  }
}

/**
 * The library's connectors after a step, and whether each could be installed as it is:
 * reuseState, read against the run records the step left.
 */
export async function libraryState(root, runs, lib) {
  const items = await lib.listLibrary(root, lib.bundleFingerprint)
  const out = []
  for (const item of items.filter(i => i.role === 'connector')) {
    const state = await lib.reuseState(root, item, { runs, ...(lib.dshVersion ? { dshVersion: lib.dshVersion } : {}) })
    out.push({ name: item.name, status: item.status ?? null, version: item.version ?? null, asIs: state.asIs, ...(state.why ? { why: state.why } : {}) })
  }
  return out
}

/**
 * A chain passes when every one of its `expected` steps ran and passed its hidden check: a step that
 * ended in an error, and the steps after it, leave it failed. It reuses when a later step installed a
 * connector an earlier step left, as it is. A later step that built a connector the library
 * already had, under the same name, extended it where it is (the playbook's second way to reuse);
 * one that built a connector under a name the library did not have built a new one (in a chain whose
 * steps share a service, the same connector again).
 */
export function chainVerdict(steps, facts, expected = steps.length) {
  const had = i => new Set((steps[i - 1]?.libraryAfter ?? []).map(c => c.name))
  const later = facts.map((f, i) => ({ f, had: had(i) })).slice(1)
  return {
    pass: steps.length > 0 && steps.length === expected && steps.every(s => s.pass),
    stepsPassed: steps.filter(s => s.pass).length,
    reusedAsIs: later.some(({ f }) => f.reuseAsIs.length > 0),
    extendedConnector: later.some(({ f, had }) => f.connectorsBuilt.some(n => had.has(n))),
    rebuiltConnector: later.some(({ f, had }) => f.connectorsBuilt.some(n => !had.has(n))),
  }
}
