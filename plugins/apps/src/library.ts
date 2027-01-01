/**
 * The bundle library: one folder, usually a clone of a git repository of its own, that holds every
 * connector, app and plugin Apps Agent has built, so that a later build reuses them instead of starting
 * again. It is not part of this plugin: its path is a setting, and without the folder Apps Agent builds
 * in the working directory.
 *
 *   <library>/connectors/<name>/   a bundle        <library>/connectors/<name>.md   its entry
 *   <library>/apps/<name>/                          <library>/apps/<name>.md
 *   <library>/plugins/<name>/                       <library>/plugins/<name>.md
 *
 * A stand-in for an outside service is kept the same way, beside the folder of the bundle it was
 * written for (a connector, or an app that needs the service to answer otherwise): <name>.stand-in.mjs.
 *
 * An entry is in the playbook's entry format and lies beside its bundle, not inside it, so that
 * writing it does not change the bundle's fingerprint. A bundle's version is its package.json's.
 *
 * Reuse without a new trial rests on git and on the host's own records, not on what an agent
 * wrote: a bundle may be installed as it is only when its entry is `proven` on a fingerprint equal
 * to the folder's now, the running dsh is in the entry's range, both the bundle and the entry are
 * committed and unchanged, and the run record the entry names bears its evidence out
 * (evidence.ts). The commit is the user's (Apps Agent is told never to commit the library), so it
 * is the user's acceptance; the record is the host's, so the trial is not the entry's word.
 */
import { execFile } from 'node:child_process'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { parse } from 'yaml'
import { compareVersions, appsHome, satisfies } from './runtime.js'
import { bundleFingerprint } from './fingerprint.js'
import { trialNumber, provenAgainst, verifyEvidence, type Proof } from './evidence.js'
import { readRecord, type PlanBundle } from './runs.js'

export const SHELVES = { connector: 'connectors', app: 'apps', plugin: 'plugins' } as const
export type Role = keyof typeof SHELVES

/** Where the library is looked for: the setting, else $DSH_APPS_LIBRARY, else <dsh home>/dsh-apps/library. */
const libraryPath = (configured?: string, env: NodeJS.ProcessEnv = process.env) =>
  resolve((configured?.trim() || env.DSH_APPS_LIBRARY?.trim() || join(appsHome(env), 'library')).replace(/^~(?=$|[\\/])/, homedir()))

/** The library folder: the setting, else $DSH_APPS_LIBRARY, else <dsh home>/dsh-apps/library. Undefined when there is no such folder, and when there is one that cannot be read: `libraryFault` says which. */
export function libraryRoot(configured?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const path = libraryPath(configured, env)
  try { return statSync(path).isDirectory() ? realpathSync(path) : undefined } catch { return undefined }
}

/**
 * Why the library a path names cannot be used, in words for the agent to pass on, or undefined when
 * it can be or there is nothing there at all. A folder nobody made and a folder that cannot be
 * reached are both no library to `libraryRoot`, which answers with a path or nothing; only the first
 * is ordinary. A path closed to the process, a link with no target and a file where a folder should
 * be all leave a build with no library and nothing said about it, and
 * the build then goes to the working directory, where what it makes is thrown away with the run.
 */
export function libraryFault(configured?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const path = libraryPath(configured, env)
  const named = configured?.trim() ? 'the `library` setting of the mode row `apps-mode`' : env.DSH_APPS_LIBRARY?.trim() ? 'DSH_APPS_LIBRARY' : undefined
  const from = named ? `, named in ${named},` : ''
  try {
    if (!statSync(path).isDirectory()) return `${path}${from} is where the bundle library is looked for, and it is a file, not a folder.`
    realpathSync(path)
    return undefined
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') try { lstatSync(path) } catch { return undefined }
    return `${path}${from} is where the bundle library is looked for, and it cannot be read (${code === 'ENOENT' ? 'a link whose target is not there' : code ?? 'unknown error'}). This build has no library: nothing built before can be reused and each bundle is built in the working directory, which is thrown away with the run. Tell the user, and say that a library of theirs is there but out of reach, rather than that they have none.`
  }
}

export const bundleDir = (root: string, b: { name: string; role: Role }) => join(root, SHELVES[b.role], b.name)
export const entryPath = (root: string, b: { name: string; role: Role }) => join(root, SHELVES[b.role], `${b.name}.md`)

export interface Item {
  name: string
  role: Role
  dir: string
  entry: string
  version?: string
  /** From the entry's frontmatter; all absent when the bundle has no entry yet. */
  title?: string
  useWhen?: string
  status?: string
  dsh?: string
  /** The entry's `proven_against`: `real` when a passing trial called the service itself, `stand-in` when none did. */
  provenAgainst?: string
  /** Why the entry's frontmatter could not be read: it is there and says nothing until it parses. */
  entryError?: string
  /** Why the bundle's package.json could not be read. */
  packageError?: string
  /** The fingerprints the entry's evidence names. */
  evidence: string[]
  /** The evidence items in full, for the ones that name a session, a trial and a fingerprint. */
  proofs: Proof[]
  /** The folder's fingerprint now. */
  fingerprint: string
}

/** A YAML error in a line, with the usual cause: a value holding ": " that is not in quotes. */
const yamlError = (e: unknown): string => `its frontmatter does not parse as YAML (${String((e as Error)?.message ?? e).split('\n')[0]}). A value that holds ": " or starts with a quote must be in quotes as a whole: use_when: "… Ask HN: Who is hiring? …"`

/** Hosts that say nothing about which service a connector calls. */
const NOT_A_SERVICE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|example\.(com|org|net)|github\.com|raw\.githubusercontent\.com|www\.npmjs\.com|registry\.npmjs\.org|developer\.mozilla\.org)$/i

/** The hosts a text names (https://host/…): what service it is about. */
export const hostsIn = (text: string): Set<string> => new Set([...text.matchAll(/\bhttps?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)].map(m => m[1].toLowerCase()).filter(h => !NOT_A_SERVICE.test(h)))

/** The hosts a library connector calls, as its entry and its own source name them. */
export async function itemHosts(item: Pick<Item, 'dir' | 'entry'>): Promise<Set<string>> {
  const texts = [await readFile(item.entry, 'utf8').catch(() => '')]
  for (const f of await readdir(item.dir).catch(() => [])) if (/\.(m?js|json|ya?ml)$/.test(f) && f !== 'package-lock.json') texts.push(await readFile(join(item.dir, f), 'utf8').catch(() => ''))
  return hostsIn(texts.join('\n'))
}

/** Every bundle on the library's shelves, with what its entry says. */
export async function listLibrary(root: string, fingerprint: (dir: string) => Promise<string>): Promise<Item[]> {
  const items: Item[] = []
  for (const role of Object.keys(SHELVES) as Role[]) {
    for (const e of await readdir(join(root, SHELVES[role]), { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || e.name.endsWith('-twin')) continue
      const dir = join(root, SHELVES[role], e.name)
      // A package.json that does not parse is that bundle's fault to report, not the end of the listing.
      let packageError: string | undefined
      let pkg: { version?: unknown } | null
      try { pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8').catch(() => 'null')) as typeof pkg } catch (e) { pkg = {}; packageError = `its package.json does not parse as JSON (${String((e as Error)?.message ?? e).split('\n')[0]})` }
      if (!pkg) continue
      const entry = entryPath(root, { name: e.name, role })
      let front: Record<string, unknown> = {}
      let entryError: string | undefined
      const text = await readFile(entry, 'utf8').catch(() => undefined)
      // An entry that does not parse says nothing, and is said to: else it reads as no entry at all.
      if (text !== undefined) try { front = (parse(text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '') ?? {}) as Record<string, unknown> } catch (e) { entryError = yamlError(e) }
      const str = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined
      items.push({
        name: e.name, role, dir, entry, fingerprint: await fingerprint(dir), ...(entryError ? { entryError } : {}), ...(packageError ? { packageError } : {}),
        ...(str(pkg.version) ? { version: str(pkg.version)! } : {}),
        ...(str(front.title) ? { title: str(front.title)! } : {}), ...(str(front.use_when) ? { useWhen: str(front.use_when)! } : {}),
        ...(str(front.status) ? { status: str(front.status)! } : {}), ...(str(front.dsh) ? { dsh: str(front.dsh)! } : {}), ...(str(front.proven_against) ? { provenAgainst: str(front.proven_against)! } : {}),
        evidence: (Array.isArray(front.evidence) ? front.evidence : []).map(x => String((x as { fingerprint?: unknown } | null)?.fingerprint ?? '')).filter(Boolean),
        proofs: (Array.isArray(front.evidence) ? front.evidence as (Record<string, unknown> | null)[] : []).flatMap(x => {
          const twin = x?.twin as Record<string, unknown> | undefined
          const n = (v: unknown) => Number.isInteger(Number(v)) && String(v).trim() !== '' ? Number(v) : undefined
          const trial = n(x?.trial), twinTrial = n(twin?.trial)
          return str(x?.session) && trial !== undefined && x?.fingerprint ? [{ session: str(x.session)!, trial, fingerprint: String(x.fingerprint), ...(twin && twinTrial !== undefined && twin.fingerprint ? { twin: { trial: twinTrial, fingerprint: String(twin.fingerprint) } } : {}), ...(x.broken_copy === 'host' ? { hostCopy: true } : {}) }] : []
        }),
      })
    }
  }
  return items.sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name))
}

export type Git = (root: string, args: string[]) => Promise<{ code: number; out: string }>
/** git in the library, never waiting for a password and never for long. */
export const git: Git = (root, args) => new Promise(done => {
  execFile('git', ['-C', root, ...args], { timeout: 20_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -oBatchMode=yes' }, maxBuffer: 4 * 1024 * 1024 },
    (error, stdout) => done({ code: error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as unknown as { code: number }).code : 1) : 0, out: String(stdout ?? '') }))
})

const rel = (root: string, path: string) => relative(root, path).split(sep).join('/')

/** Whether a bundle and its entry are in the library's git history and unchanged since. */
export async function committed(root: string, item: Pick<Item, 'dir' | 'entry'>, run: Git = git): Promise<boolean> {
  const paths = [rel(root, item.dir), rel(root, item.entry)]
  if ((await run(root, ['ls-files', '--error-unmatch', '--', `${paths[0]}/package.json`, paths[1]!])).code !== 0) return false
  const status = await run(root, ['status', '--porcelain', '--', ...paths])
  return status.code === 0 && status.out.trim() === ''
}

/** An evidence fingerprint that is only the start of the folder's: an entry that cut it short names no trial the record can match. */
export const shortenedEvidence = (item: Pick<Item, 'evidence' | 'fingerprint'>): string | undefined =>
  item.evidence.find(f => f.length < item.fingerprint.length && item.fingerprint.startsWith(f))
export const SHORTENED = (f: string) => `its evidence gives fingerprint ${f}, the start of the folder's and not the whole of it, so no trial can be matched to it: give the whole value of the trial's \`bundle fingerprint:\` line`

/** Whether a library bundle may be installed as it is, with no new trial; `why` says what stands in the way. */
export async function reuseState(root: string, item: Item, opts: { dshVersion?: string; git?: Git; /** Where the run records are (default: this dsh home's). */ runs?: string } = {}): Promise<{ asIs: boolean; approval?: PlanBundle['protectedWrites']; why?: string; with?: { dir: string; fingerprint: string }[]; /** With asIs: what the record shows it was proven against. */ against?: 'real' | 'stand-in' }> {
  if (item.packageError) return { asIs: false, why: item.packageError }
  if (item.entryError) return { asIs: false, why: `its entry is there, and ${item.entryError}` }
  if (!item.status) return { asIs: false, why: 'it has no entry' }
  if (item.status !== 'proven') return { asIs: false, why: `its entry is ${item.status}, not proven` }
  const cut = shortenedEvidence(item)
  if (cut && !item.evidence.includes(item.fingerprint)) return { asIs: false, why: SHORTENED(cut) }
  if (!item.evidence.includes(item.fingerprint)) return { asIs: false, why: 'it has changed since the trial its entry names' }
  if (item.dsh && opts.dshVersion && !satisfies(opts.dshVersion, item.dsh)) return { asIs: false, why: `it was proven on dsh ${item.dsh}, and this is ${opts.dshVersion}` }
  if (!(await committed(root, item, opts.git))) return { asIs: false, why: 'it or its entry is not committed in the library' }
  // The entry's word is checked against the run record it names: the trial passed on this fingerprint, and its twin failed the same trial.
  const reasons: string[] = []
  for (const proof of item.proofs.filter(p => p.fingerprint === item.fingerprint)) {
    const wrong = await verifyEvidence({ ...proof, ...(item.provenAgainst ? { against: item.provenAgainst } : {}) }, opts.runs)
    if (wrong) { reasons.push(wrong); continue }
    const record = await readRecord(proof.session, opts.runs)
    if (record) {
      const trial = record.trials.find(t => trialNumber(t) === proof.trial)
      const changed = []
      for (const w of trial?.with ?? []) {
        if (await bundleFingerprint(w.dir) !== w.fingerprint) changed.push(w.dir)
      }
      if (changed.length) { reasons.push('connector changed since the trial: ' + changed.join(', ')); continue }
      const approval = trial?.approvalProof ? record.plan?.bundles?.find(b => b.name === item.name)?.protectedWrites : undefined
      return { asIs: true, ...(approval ? { approval } : {}), against: provenAgainst(record, item.fingerprint), ...(trial?.with?.length ? { with: trial.with } : {}) }
    }
    reasons.push('the verified run record is no longer available')
  }
  return { asIs: false, why: reasons.join('; ') || 'its evidence names no session and trial for the folder as it is' }
}

/** The library bundle a folder is, when it is one. */
export async function libraryItem(root: string | undefined, dir: string, fingerprint: (dir: string) => Promise<string>): Promise<Item | undefined> {
  if (!root) return undefined
  let real = resolve(dir)
  try { real = realpathSync(real) } catch { return undefined }
  return (await listLibrary(root, fingerprint)).find(i => i.dir === real)
}

/** A bundle changed since its last commit whose version is still the committed one. */
export async function unbumped(root: string, item: Item, run: Git = git): Promise<boolean> {
  const path = rel(root, item.dir)
  const head = await run(root, ['show', `HEAD:${path}/package.json`])
  if (head.code !== 0) return false
  let was: string | undefined
  try { was = (JSON.parse(head.out) as { version?: string }).version } catch { return false }
  const status = await run(root, ['status', '--porcelain', '--', path])
  return status.code === 0 && status.out.trim() !== '' && was === item.version
}

export interface Updates {
  /** Whether the remote could be asked. */
  checked: boolean
  why?: string
  /** Commits the remote has that this clone does not. */
  behind: number
  bundles: { role: Role; name: string; from?: string; to?: string; change: 'new' | 'updated' | 'removed' | 'entry' }[]
}

/** When each library's remote was last asked in this run of the app, and whether it answered. */
export const lastAsked = new Map<string, { at: string; ok: boolean }>()

/**
 * What the library's remote has that this clone does not: fetched, never merged. With
 * `fetch: false` it reads what the last fetch left in the clone (the mode asks once at app start),
 * so a build pays for no network call.
 */
export async function updates(root: string, opts: { fetch?: boolean; git?: Git } = {}): Promise<Updates> {
  const run = opts.git ?? git
  const none = (why: string): Updates => ({ checked: false, why, behind: 0, bundles: [] })
  if ((await run(root, ['rev-parse', '--is-inside-work-tree'])).code !== 0) return none('the library is not a git repository')
  if ((await run(root, ['rev-parse', '--abbrev-ref', '@{u}'])).code !== 0) return none('the library has no remote branch to compare with')
  if (opts.fetch !== false) {
    const ok = (await run(root, ['fetch', '--quiet'])).code === 0
    lastAsked.set(root, { at: new Date().toISOString(), ok })
    if (!ok) return none('the remote could not be reached')
  }
  const behind = Number((await run(root, ['rev-list', '--count', 'HEAD..@{u}'])).out.trim()) || 0
  if (!behind) return { checked: true, behind: 0, bundles: [] }
  const seen = new Map<string, Updates['bundles'][number]>()
  const version = async (ref: string, path: string) => { const r = await run(root, ['show', `${ref}:${path}/package.json`]); try { return r.code === 0 ? (JSON.parse(r.out) as { version?: string }).version : undefined } catch { return undefined } }
  for (const file of (await run(root, ['diff', '--name-only', 'HEAD...@{u}'])).out.split('\n').filter(Boolean)) {
    const [shelf, second, ...rest] = file.split('/')
    const role = (Object.keys(SHELVES) as Role[]).find(r => SHELVES[r] === shelf)
    if (!role || !second) continue
    // A file on a shelf belongs to the bundle it is named after: its entry (`<name>.md`) or its stand-in (`<name>.stand-in.mjs`).
    const name = rest.length ? second : second.replace(/\.md$/, '').replace(/\.stand-in\.[a-z]+$/, '')
    const key = `${role}/${name}`
    if (seen.has(key) && (seen.get(key)!.change !== 'entry' || !rest.length)) continue
    if (!rest.length) { seen.set(key, { role, name, change: 'entry' }); continue }
    const [from, to] = [await version('HEAD', `${shelf}/${name}`), await version('@{u}', `${shelf}/${name}`)]
    seen.set(key, { role, name, ...(from ? { from } : {}), ...(to ? { to } : {}), change: !from ? 'new' : !to ? 'removed' : 'updated' })
  }
  return { checked: true, behind, bundles: [...seen.values()].sort((a, b) => a.role.localeCompare(b.role) || a.name.localeCompare(b.name)) }
}

const changeLine = (b: Updates['bundles'][number]) => b.change === 'new' ? `${b.name} ${b.to ?? ''} (${b.role}): new` : b.change === 'removed' ? `${b.name} (${b.role}): removed` : b.change === 'entry' ? `${b.name} (${b.role}): its entry changed` : `${b.name} (${b.role}): ${b.from ?? '?'} → ${b.to ?? '?'}${b.from && b.to && compareVersions(b.to, b.from) <= 0 ? ' (changed without a higher version)' : ''}`

/** The note Apps Agent's sessions carry while the remote has something this copy lacks; undefined when it has nothing. */
export function updatesNote(root: string, up: Updates): string | undefined {
  if (!up.checked || !up.behind || !up.bundles.length) return undefined
  return `# Library updates\n\nThe bundle library's remote has updates this copy does not have: ${up.bundles.map(changeLine).join('; ')}. Say so to the user in one line at the start of your first reply in a conversation, then leave it unless they ask. Take them only when the user says so (\`git -C ${root} pull --ff-only\`). An installed bundle is linked to its folder there, so a pull changes it: one that Apps Agent installed is then turned off at the next start or session until it passes a trial again, so say that before they pull.`
}

export interface Shown extends Item { asIs: boolean; why?: string; against?: 'real' | 'stand-in'; installed: boolean; unbumped: boolean }

/** The library as Apps Agent is shown it: what there is, whether each may be reused as it is, and what the remote has. */
export function renderLibrary(root: string, items: readonly Shown[], up: Updates): string {
  const line = (i: Shown) => `  - ${i.name}${i.version ? ` ${i.version}` : ''} (${i.role}${i.installed ? ', installed here' : ''}): ${i.useWhen ? `use when ${i.useWhen}` : i.entryError ? 'its entry does not parse' : 'no entry yet'}. ${i.asIs ? `Reusable as it is${i.role !== 'connector' ? '' : i.against === 'real' ? ' (proven against the real service)' : ' (proven against a stand-in only: the real service has not answered it, so say so to the user before relying on it)'}` : `Needs a passing trial before it is installed: ${i.why}`}${i.unbumped ? '. Changed since its last commit with the same version: raise the version in its package.json' : ''}. Entry: ${i.entry}`
  return [
    `Library: ${root}`,
    ...(items.length ? items.map(line) : ['  (nothing built yet)']),
    up.checked
      ? up.behind ? `Updates on the remote (${up.behind} commit${up.behind === 1 ? '' : 's'} not in this copy):\n${up.bundles.length ? up.bundles.map(b => `  - ${changeLine(b)}`).join('\n') : '  - no bundle changed'}\nTell the user. Take them only when the user says so: \`git -C ${root} pull --ff-only\`. An installed bundle is linked to its folder here, so a pull changes it: one that Apps Agent installed is then turned off at the next start or session until it passes a trial again.` : 'Updates on the remote: none, this copy is up to date.'
      : `Updates on the remote: not checked (${up.why}).`,
  ].join('\n')
}
