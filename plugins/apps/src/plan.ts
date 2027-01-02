/**
 * The plan of a build and its checklist. `apps_plan` records the plan in a fixed form (the bundles
 * and their roles, the acceptance examples, what is needed from the user); the checklist is made
 * here from that form, so every build has the same stages in the same order, and each tick is read
 * from the session's run record (a source read, a scaffold call, a passing trial of the bundle as
 * it is now, a failing trial of its broken copy, an install, an example shown, the verdict), never
 * from what the agent says it did. The items are grouped in phases (PHASES): what is found out
 * about each outside service comes before the user is asked to agree, and connectors before the app.
 *
 * Pure: the caller passes the record and the facts that are not in it (PlanFacts).
 */
import { basename, resolve } from 'node:path'
import { installs } from './continue.js'
import { evaluatedPlan } from './evaluator.js'
import { droppedChecks, twinProblem } from './evidence.js'
import { isLocalAddress } from './lint.js'
import { BRIEF_PARTS, CONTROL_KINDS, patchFiles, type Brief, type BriefPart, type BriefSource, type ControlKind, type Plan, type PlanBundle, type RunRecord, type ScreenContract } from './runs.js'
import { isIntegrationSource } from './integrations.js'
import { xeroOAuth } from './requests.js'
import { isCheck } from './screen.js'

/** The parts of a build, in the order they are worked. Every item of the checklist belongs to one. */
const PHASES = ['Discover', 'Plan', 'Connectors', 'App', 'Plugin', 'Hand over'] as const
export type Phase = typeof PHASES[number]

export interface ChecklistItem { text: string; done: boolean; phase: Phase; /** Not needed for the build to go on: never the item named as next. */ optional?: boolean }

export interface PlanFacts {
  /** A bundle folder's fingerprint now. */
  fingerprint: (dir: string) => Promise<string>
  /** Whether a package of this name is installed in the running profile (a connector to reuse). */
  installedByName: (name: string) => Promise<boolean>
  /** Where a bundle's folder is, as the checklist names it: its place in the library, else ./<name>. */
  folder?: (b: PlanBundle) => string
  /** What is wrong with a built bundle's entry in the library, in words the agent can act on; undefined when it is in order or there is nothing to say yet. */
  entry?: (b: PlanBundle) => Promise<string | undefined>
  /** Whether a bundle folder calls the Harness's own model (gate.ts, usesModel). */
  usesModel?: (dir: string) => Promise<boolean>
  /** The trial kind a bundle folder needs, read from its files (gate.ts, requiredTrialKind): a connector with its own key form needs "app". */
  trialKind?: (dir: string) => Promise<string | undefined>
  /** The verifier is on: a connector to build needs a passing verifier run (verifier.ts). */
  verifier?: boolean
  /** The evaluator is on: an app to build needs a passing evaluator run (evaluator.ts). */
  evaluator?: boolean
  /** No model here reads pictures: the look is not on the checklist. */
  blind?: boolean
  /** What is wrong with a file the agent wrote, when it is a template or pattern of the playbook (playbook.ts); undefined for any other file, or one in order. */
  playbook?: (file: string) => Promise<string | undefined>
}

export const ROLES = ['connector', 'app', 'plugin'] as const
export const BUNDLE_NAME = /^[a-z][a-z0-9-]{1,60}$/

/** The scaffold kind a bundle starts from, and the trial kind that proves it. */
export const scaffoldKind = (b: PlanBundle) => b.kind ?? (b.role === 'app' ? 'app' : 'tool')
export const trialKind = (b: PlanBundle) => b.role === 'app' ? 'app' : ({ ui: 'boot', mcp: 'boot', mode: 'mode', app: 'app' } as Record<string, string>)[scaffoldKind(b)] ?? 'task'

/** Connectors first, as they are built and installed, then the rest in the order given. */
export const ordered = (bundles: readonly PlanBundle[]) => [...bundles.filter(b => b.role === 'connector'), ...bundles.filter(b => b.role !== 'connector')]

/** The file a `sent` value names (`file: samples/hello.wav`), or undefined when it is a plain value. */
export const sentFile = (v: string): string | undefined => v.match(/^\s*file:\s*(.+?)\s*$/i)?.[1]

/**
 * The values an example says the service must receive that the stand-in's log of requests does not
 * hold, by example. `log` is what the stand-in wrote during the trial. A value is looked for as it
 * is, and as it reads inside a JSON body or a query string, since a log may hold either. A value
 * that names a file (`file: <path>`) is looked for as the SHA-256 of the file's bytes, which
 * `digests` gives by path: the stand-in logs that of each file or body it receives, since the
 * bytes themselves do not belong in a log.
 */
export function sentMissing(examples: Plan['examples'], log: string, digests: Record<string, string | undefined> = {}): { id: string; missing: string[] }[] {
  const forms = (v: string) => [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v), encodeURIComponent(v).replace(/%20/g, '+')]
  const lower = log.toLowerCase()
  // The record keeps no credential, so one a plan names comes back as `[redacted]`: what stands around it is looked for.
  const holds = (x: string) => x.includes('[redacted]') ? new RegExp(x.split('[redacted]').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\S+')).test(log) : log.includes(x)
  const out: { id: string; missing: string[] }[] = []
  for (const e of examples) {
    const missing = (e.sent ?? []).filter(v => { const f = sentFile(v); return f !== undefined ? !(digests[f] && lower.includes(digests[f]!.toLowerCase())) : !forms(v).some(holds) })
    if (missing.length) out.push({ id: e.id, missing })
  }
  return out
}

/** Each moment the user could speak: a turn ended, the agent put a question to them, or they answered one apps_plan put (agree.ts). */
export const userTurns = (record: Pick<RunRecord, 'turnEnds' | 'tools' | 'answers'>): string[] =>
  [...(record.turnEnds ?? []), ...record.tools.filter(t => t.tool === 'ask_user_question' && !t.isError).map(t => t.at), ...(record.answers ?? []).filter(a => !a.closed).map(a => a.at)]

/**
 * Whether the user has had the chance to answer since a moment. An agreement recorded with none is the
 * agent's own, not the user's.
 */
export const userCouldAnswerSince = (since: string, record: Pick<RunRecord, 'turnEnds' | 'tools' | 'answers'>): boolean => userTurns(record).some(at => at > since)

/**
 * What `apps_plan` says of an app whose plan has no example seen on its screen: its evaluator would
 * have nothing to run and the app could not be installed, and an agreed plan is not changed to get
 * past that. `reasons` is what the evaluator said of each example.
 */
export const noScreenExample = (app: string, reasons: readonly string[]): string =>
  `no example of this plan is seen on the screen of ${app}, so nothing could check that screen and ${app} could not be installed${reasons.length ? `. The evaluator, which writes those checks, said:\n${reasons.map(r => `  - ${r}`).join('\n')}\n` : '. '}Call apps_plan with \`examples\`: for each thing the request says the user sees or does in ${app}, one whose \`input\` is what they do there (opening it, when the request says it shows something) and whose \`expect\` is what its screen then shows, in the wording of its \`screen\`. They are added to the examples recorded; those about a connector stay`

/**
 * What `apps_plan` says of examples an app's screen shows and nothing can check, because the plan
 * gives no value to type or to expect. Said once for a plan: one that still lacks them goes to the
 * user with the evaluator's question beside it.
 */
export const unclearExamples = (app: string, unclear: readonly { example: string; needs: string }[]): string =>
  `the evaluator, which writes the checks of ${app}'s screen, could write no sound check for ${unclear.map(u => u.example).join(', ')}, because the plan gives no value to check:\n${unclear.map(u => `  - ${u.example}: ${u.needs}`).join('\n')}\nCall apps_plan with \`replace: true\` and every example, these written with values: what is typed or pressed, on which row, and the count and one item, by name, the screen then shows, all from the data your stand-in will hold. Never give the wording of a text a model writes (a summary, a reply), which is another each time: name what stays the same, such as the item's title or a count. Change no more than that: give every other example in the words it had. When an example can have no such value, call apps_plan with no arguments and the plan goes to the user as it is`

/**
 * Why an agreed plan may not change now, or undefined: the user agreed to it at `plan.at` and has had
 * no chance to speak since. A plan changed to get a trial or the evaluator past a failure is no longer
 * what the user agreed to, so it changes only once they have had a turn.
 */
export const agreedPlanFrozen = (plan: Pick<Plan, 'at' | 'approved'>, record: Pick<RunRecord, 'turnEnds' | 'tools' | 'answers'>): string | undefined =>
  plan.approved && !userCouldAnswerSince(plan.at, record) ? 'the user agreed to this plan, and has not spoken since: it changes only when they ask. If a trial or the evaluator fails, change the app so that it does what the plan says. If you think the plan itself is wrong, tell the user why and ask with `ask_user_question` whether to change it (end your turn only when that tool is not offered)' : undefined

/** How many trials of one bundle may fail between two turns of the user before the user is asked. */
export const FAIL_LIMIT = 8
/** How many may fail whoever is at fault: a check or a stand-in that is never put right is for the user too. */
export const ANY_FAIL_LIMIT = 16
/**
 * The trials of a folder that ran and failed since the user last could answer. Retrying against a
 * check until it passes is how a check gets gamed, so past the limit the user decides whether to go on.
 * A broken twin is its own folder and is meant to fail; a trial a failing check stopped never ran.
 * One that failed for a fault not the app's (blame.ts) is counted only towards `any`.
 */
export function failedSinceUser(dir: string, trials: readonly { at: string; dir: string; ok: boolean; fingerprint?: string; blame?: string }[], record: Pick<RunRecord, 'turnEnds' | 'tools' | 'answers'> | undefined): { app: number; any: number } {
  const since = record ? userTurns(record).sort().at(-1) ?? '' : ''
  const failed = trials.filter(t => resolve(t.dir) === resolve(dir) && !t.ok && Boolean(t.fingerprint) && t.at > since)
  return { app: failed.filter(t => !t.blame).length, any: failed.length }
}

/** How many things a trial checks: the answer's text, each "expect" and "gone" step on the screen, and the service's log for each example that names what is sent. */
export const trialChecks = (args: { expect_text?: string; screen?: { action?: string }[] }, cited: Plan['examples']): number =>
  (args.expect_text?.trim() ? 1 : 0) + (args.screen ?? []).filter(s => s && isCheck(s)).length + cited.filter(e => e.sent?.length).length

/**
 * The name a connector keeps the user's credential under in dsh's credential store, read from its
 * sources (`export const CREDENTIAL = '...'`, as apps_scaffold's `credential: true` writes it).
 */
export const credentialOf = (sources: readonly string[]): string | undefined => {
  for (const s of sources) { const m = /^export const CREDENTIAL\s*=\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/m.exec(s); if (m) return m[1] }
  return undefined
}

/**
 * The plan's examples that a passing trial, of a bundle unchanged since, was given to show. A trial
 * that left out a check earlier trials of its folder asked does not count, as the install gate
 * does not count it (evidence.ts, droppedChecks): what is ticked here is what the gate takes.
 */
export async function shownExamples(trials: RunRecord['trials'], fingerprint: PlanFacts['fingerprint'], plan?: Plan): Promise<Set<string>> {
  const shown = new Set<string>()
  const now = new Map<string, string>()
  const current = async (dir: string) => {
    if (!now.has(dir)) now.set(dir, await fingerprint(dir))
    return now.get(dir)!
  }
  for (const t of trials) {
    if (!t.ok || !t.examples?.length || !t.fingerprint) continue
    if (await current(t.dir) !== t.fingerprint || droppedChecks(t, trials.filter(x => resolve(x.dir) === resolve(t.dir)), true).length) continue
    const name = basename(t.dir)
    const bundle = plan?.bundles?.find(b => b.name === name)
    if (plan?.examples.some(e => e.owner)) {
      if (bundle?.role === 'app' && missingConnectors(plan, t).length) continue
      if (t.evaluator && !evaluatedPlan(t, planForBundle(plan, name), bundle?.screen)) continue
      if (t.verifier && t.verifier.plan !== (plan.changedAt ?? plan.at)) continue
      if (!(await currentDependencies(t, current))) continue
    }
    for (const id of t.examples) {
      const owner = plan?.examples.find(e => e.id === id)?.owner
      if (!owner || owner === name) shown.add(id)
    }
  }
  return shown
}

/** Older plans have no owners and retain their original shared coverage. */
export function planForBundle(plan: Plan, name: string): Plan {
  return { ...plan, examples: plan.examples.filter(e => !e.owner || e.owner === name) }
}

export function missingConnectors(plan: Plan, trial: RunRecord['trials'][number]): string[] {
  const tested = new Set((trial.with ?? []).map(w => basename(w.dir)))
  return (plan.bundles ?? []).filter(b => b.role === 'connector' && !tested.has(b.name)).map(b => b.name)
}

async function currentDependencies(trial: RunRecord['trials'][number], fingerprint: PlanFacts['fingerprint']): Promise<boolean> {
  for (const w of trial.with ?? []) if (await fingerprint(w.dir) !== w.fingerprint) return false
  return true
}

/** For each example a passing trial of a bundle as it is now was given and does not count for: what that trial left out. */
export async function shortExamples(trials: RunRecord['trials'], fingerprint: PlanFacts['fingerprint'], plan?: Plan): Promise<Map<string, string[]>> {
  const short = new Map<string, string[]>()
  const shown = await shownExamples(trials, fingerprint, plan)
  for (const t of trials) {
    if (!t.ok || !t.examples?.length || !t.fingerprint || (await fingerprint(t.dir)) !== t.fingerprint) continue
    const left = droppedChecks(t, trials.filter(x => resolve(x.dir) === resolve(t.dir)), true)
    if (left.length) for (const id of t.examples) if (!shown.has(id)) short.set(id, left)
  }
  return short
}

const folderName = (p: string) => basename(resolve(p))

/** The folder a connector's broken copy is trialled in (the playbook's *Broken twin*). */
const twinName = (name: string) => `${name}-twin`

/** The tools that read a page: dsh's own, and Apps Agent's for a page that draws itself in the browser (page.ts). */
export const READERS: readonly string[] = ['web_fetch', 'apps_page']
const isUrl = (s: string) => /^https?:\/\//i.test(s)
/** A page's address as two readings of it are compared: no query, no fragment, no trailing slash. */
const page = (s: string) => { try { const u = new URL(s); return `${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}` } catch { return s.trim() } }
const strings = (v: unknown): string[] => typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []

const DOC_PATH = /(^|[\/._-])(docs?|documentation|reference|developers?|guides?|openapi|swagger|specs?|schemas?|catalog)([\/._-]|$)/i
const DOC_HOST = /^(docs?|developers?|dev|learn|help|support)\./i
/** Hosts that begin `api.` and hold documentation: the reference of a library, or of a service whose API is called elsewhere (Slack's is slack.com/api). */
const API_DOC_HOSTS = new Set(['api.slack.com', 'api.jquery.com', 'api.flutter.dev', 'api.dart.dev', 'api.rubyonrails.org', 'api.drupal.org', 'api.emberjs.com', 'api.highcharts.com'])

/**
 * Whether an address is a service's own API and not a page about it. A call there with no
 * credential shows one refusal at best and is a call to someone's production service
 * (guides/research.md).
 *
 * Told two ways. By its shape, before any brief exists: a host that begins `api.`, or a path that
 * begins with a version (`/v1/...`) or holds `api/v<n>`. And by the brief, once there is one: an
 * address under a base address the brief's `service` or `auth` names (`bases`, from serviceBases),
 * since many services are at neither shape (`ark.<region>.example.com/api/v3`, `example.com/api`).
 * Never a page on a documentation host or path, a machine-readable description of the API, or a
 * host known to hold documentation under an `api.` name (API_DOC_HOSTS).
 */
export function isServiceAddress(at: string, bases: readonly string[] = []): boolean {
  try {
    const u = new URL(at)
    if (DOC_PATH.test(u.pathname) || DOC_HOST.test(u.host) || API_DOC_HOSTS.has(u.host.toLowerCase())) return false
    // Used as a callback (`urls.filter(isServiceAddress)`), the second argument is an index, not a list.
    const under = (Array.isArray(bases) ? bases : []).some(b => { const base = new URL(b); const path = base.pathname.replace(/\/+$/, ''); return base.host.toLowerCase() === u.host.toLowerCase() && (u.pathname === path || u.pathname.startsWith(`${path}/`)) })
    return under || /^api\./i.test(u.host) || /(^|\/)api\/v\d/i.test(u.pathname) || /^\/v\d+(\/|$)/i.test(u.pathname)
  } catch { return false }
}

/**
 * How much body a fetched page has: the words on its lines of eight words or more, images and link
 * addresses taken out. Menus, breadcrumbs and footers are short lines; a page's own text is
 * sentences, table rows or code. A documentation site that draws its pages in the browser answers
 * 200 with its menus alone, and for an address it has no page at.
 */
export function bodyWords(text: string): number {
  const plain = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\]\([^)]*\)/g, '] ').replace(/data:[^\s)]+/g, ' ')
  // A script written without spaces (Chinese, Japanese) has no words to count: two of its characters stand for one.
  const words = (l: string) => l.trim().split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length + Math.floor((l.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length / 2)
  return plain.split('\n').map(words).filter(n => n >= 8).reduce((a, b) => a + b, 0)
}
/** Fewer body words than this, and a fetched page told nothing: it is not a source read. */
export const THIN_PAGE = 120
/** A page read whose result was recorded as holding no body. One with no measure recorded counts as read. */
const thin = (t: RunRecord['tools'][number]) => typeof t.words === 'number' && t.words < THIN_PAGE

/** How many pages may be read in one turn before a plan is recorded. */
export const RESEARCH_LIMIT = 10
/**
 * Whether this turn's research is spent: no plan with bundles is recorded yet, and RESEARCH_LIMIT
 * different pages were read (or tried) since the user last spoke; a page read twice counts once.
 * Past that, more reads are guesses, and the user often knows the page's address. Counted by turn,
 * so an address the user then gives can be read.
 */
export const researchSpent = (record: Pick<RunRecord, 'tools' | 'turnEnds' | 'plan'>): boolean => researchLeft(record) === 0
/** How many more pages this turn may read, counting one just read (`url`) that the record may not hold yet; undefined once a plan with bundles is recorded, when there is no limit. */
export function researchLeft(record: Pick<RunRecord, 'tools' | 'turnEnds' | 'plan'>, url?: string): number | undefined {
  if (record.plan?.bundles?.length) return undefined
  const since = (record.turnEnds ?? []).at(-1) ?? ''
  const page = (address: string) => address.trim().replace(/[#?].*$/, '').replace(/\/$/, '')
  const pages = new Set(record.tools.filter(t => READERS.includes(t.tool) && t.at > since).map(t => page(String((t.args as { url?: unknown } | undefined)?.url ?? t.at))))
  if (url) pages.add(page(url))
  return Math.max(0, RESEARCH_LIMIT - pages.size)
}
export const RESEARCH_SPENT = `Not fetched: ${RESEARCH_LIMIT} pages were read in this turn and no plan is recorded. More guessing will not find the page. Stop reading and do one of two things. (Follow a documentation's own links, which apps_page lists, rather than guessing addresses: that is how the page is found inside the limit.) If the pages you read tell the service's operations and how a call is let in, for this service and not a sister product or another region's edition of it, write the brief from them and call apps_plan. Otherwise end your turn and ask the user for the address of the service's reference page for what they asked (they often know it), or for a saved copy of it; say in one line what you looked for and did not find.`

/** The base addresses a brief says the service is called at: every address in its `service` and `auth` that is not documentation. */
export function serviceBases(brief: Pick<Brief, 'service' | 'auth'> | undefined): string[] {
  const found = `${brief?.service ?? ''}\n${brief?.auth ?? ''}`.match(/https?:\/\/[^\s"'`<>)\]]+/gi) ?? []
  return [...new Set(found.map(a => a.replace(/[.,;:]+$/, '')).filter(a => { try { const u = new URL(a); return !DOC_PATH.test(u.pathname) && !DOC_HOST.test(u.host) } catch { return false } }))]
}

/** A part of a brief that says the documentation does not tell it: it needs no source, and is shown as that. */
export const noneFound = (text: string | undefined): boolean => /^\s*(none|nothing|not) (was )?(found|documented|stated|given)\b/i.test(text ?? '')
const textOf = (brief: Brief, p: BriefPart) => p === 'stand_in' ? brief.standIn : brief[p]
/** A part that needs no source because it says the documentation does not tell it. Never the stand-in: what it answers is what the reference page of each operation says the service answers. */
const assumed = (brief: Brief, p: BriefPart) => p !== 'stand_in' && noneFound(textOf(brief, p))

/** The sources a brief names that this session did not read, a service's own address aside (briefGaps speaks of those). */
export const sourcesUnread = (brief: Brief, tools: RunRecord['tools'], asked: readonly string[] = []): string[] => {
  const read = new Set(sourcesRead(brief, tools, asked).map(s => s.at))
  return brief.sources.map(s => s.at).filter(at => !read.has(at) && !(isUrl(at) && isServiceAddress(at, serviceBases(brief))))
}
/** The sources a brief names that were fetched and came back with no body: menus alone, or an empty frame. */
export const sourcesEmpty = (brief: Brief, tools: RunRecord['tools']): string[] => {
  const full = new Set(tools.filter(t => READERS.includes(t.tool) && !t.isError && !thin(t)).flatMap(t => strings(t.args)).filter(isUrl).map(page))
  const empty = new Set(tools.filter(t => READERS.includes(t.tool) && !t.isError && thin(t)).flatMap(t => strings(t.args)).filter(isUrl).map(page))
  return brief.sources.map(s => s.at).filter(at => isUrl(at) && empty.has(page(at)) && !full.has(page(at)))
}
/** The pages this session fetched, to name in place of one that was not. */
export const pagesFetched = (tools: RunRecord['tools']): string[] => [...new Set(tools.filter(t => READERS.includes(t.tool) && !t.isError && !thin(t)).flatMap(t => strings(t.args)).filter(isUrl).filter(u => !isServiceAddress(u)))]

/** The parts a brief has something to say about. */
const partsOf = (brief: Brief): BriefPart[] => BRIEF_PARTS.filter(p => (p === 'stand_in' ? brief.standIn : brief[p])?.trim())

/** The sources of a brief that this session read: a page fetched with web_fetch, an entry opened with read. */
export function sourcesRead(brief: Brief, tools: RunRecord['tools'], asked: readonly string[] = []): BriefSource[] {
  const fetched = new Set(tools.filter(t => READERS.includes(t.tool) && !t.isError && !thin(t)).flatMap(t => strings(t.args)).filter(isUrl).map(page))
  const bases = serviceBases(brief)
  const opened = tools.filter(t => t.tool === 'read' && !t.isError).flatMap(t => strings(t.args)).map(p => p.replace(/\\/g, '/'))
  // A file this session wrote is the agent's own words, not a source about the service.
  const written = tools.filter(t => WRITERS.includes(t.tool)).flatMap(t => strings(t.args)).flatMap(s => [s, ...patchFiles(s)]).map(p => p.replace(/\\/g, '/'))
  const names = (list: string[], at: string) => { const want = at.replace(/\\/g, '/').replace(/^\.\//, ''); return want.length > 3 && list.some(p => p === want || p.endsWith(`/${want}`)) }
  return brief.sources.filter(({ at, quote }) => isRequest(at) ? fromRequest(quote, asked) : isUrl(at) ? !isServiceAddress(at, bases) && fetched.has(page(at)) : names(opened, at) && !names(written, at))
}
/** The tools whose calls write a file: a file one of them wrote in the session is no source for a brief. */
const WRITERS: readonly string[] = ['write', 'edit', 'apply_patch']
/** A source that is the user's own request rather than a page. */
export const isRequest = (at: string): boolean => /^(the )?(user'?s? )?request$/i.test(at.trim())
/** Whether a request source quotes the user: words of their own messages, at least four, so that a stock phrase is not enough. */
const fromRequest = (quote: string | undefined, asked: readonly string[]): boolean => Boolean(quote) && words(quote!).split(' ').length >= 4 && quotesUser(quote!, asked)

/** How each part of a brief is backed: by a source read in this session, by a source named and not read, or by none. */
export function backing(brief: Brief, tools: RunRecord['tools'], asked: readonly string[] = []): Record<'read' | 'named' | 'none', BriefPart[]> {
  const own = (s: BriefSource) => !isIntegrationSource(s.at)
  const read = new Set(sourcesRead(brief, tools, asked).filter(own).flatMap(s => s.covers))
  const named = new Set(brief.sources.filter(own).flatMap(s => s.covers))
  const parts = partsOf(brief)
  return { read: parts.filter(p => read.has(p)), named: parts.filter(p => !read.has(p) && named.has(p)), none: parts.filter(p => !named.has(p) && !assumed(brief, p)) }
}

/** The two parts every connector is built on: what the service does and how a call is let in. */
const CORE: readonly BriefPart[] = ['service', 'auth']

/** What the user must provide that only a service outside needs: a credential, or its address. */
const SERVICE_NEED = /\b(?:api[ -]?key|(?:access|refresh|api|bearer|personal|secret)[ -]?token|token|client ?(?:id|secret)|credentials?|password|base ?url|endpoint)\b/i
/**
 * Why a bundle that is no connector needs a brief, or undefined: with no connector in the plan and a
 * credential or a service's address to provide, it calls the service itself, and is built on what was
 * found out about it as a connector is. `asked`: the user's words, where an app's may name the
 * service by an address.
 */
export function callsService(b: PlanBundle, plan: { bundles: readonly PlanBundle[]; needs?: readonly string[]; summary?: string }, asked: readonly string[]): string | undefined {
  if (b.build && !b.brief && b.protectedWrites?.length) return 'the protected host calls Stripe directly'
  if (!b.build || b.brief || b.role === 'connector' || plan.bundles.some(x => x.role === 'connector') || /\bcalls no outside service\b/i.test(plan.summary ?? '')) return undefined
  const need = [...(b.needs ?? []), ...(plan.needs ?? [])].find(n => SERVICE_NEED.test(n))
  if (need) return `it needs "${need.slice(0, 120)}" from the user`
  const named = b.role === 'app' ? asked.join('\n').match(/https?:\/\/[^\s"'<>)\]]+/)?.[0] : undefined
  return named ? `the request names ${named}` : undefined
}

/** What a brief still lacks, in words the agent can act on; empty when it is complete. */
export function briefGaps(brief: Brief | undefined): string[] {
  if (!brief) return ['a `brief`']
  const sources = brief.sources
  // An integration's code (Activepieces, n8n) tells what to look for; only the service's own reference backs a part (integrations.ts).
  const covered = new Set(sources.filter(s => !isIntegrationSource(s.at)).flatMap(s => s.covers))
  const written = partsOf(brief)
  const leaning = [...new Set(sources.filter(s => isIntegrationSource(s.at)).flatMap(s => s.covers))].filter(p => written.includes(p) && !covered.has(p) && !(p !== 'stand_in' && noneFound(textOf(brief, p))))
  return [
    ...(brief.surfaces ?? []).flatMap(s => !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(s.setting) || (s.spec && !/^https:\/\/\S+$/.test(s.spec)) || (!s.spec && !s.routes.length) || s.routes.some(route => !/^(GET|POST|PATCH|PUT|DELETE|HEAD) \/[^?#\s]*$/.test(route)) ? ['each surface needs a setting and a description URL or documented routes such as GET /items'] : []),
    ...(xeroOAuth(brief) && !/\bBasic\b/i.test(brief.auth) ? ['the token exchange in auth: use HTTP Basic for the client ID and secret, with grant_type and refresh_token in the form. Check https://developer.xero.com/documentation/guides/oauth2/token-types/'] : []),
    ...(xeroOAuth(brief) && /\/Connections\b/.test([brief.service, ...(brief.surfaces ?? []).flatMap(s => s.routes)].join(' ')) ? ['the tenant lookup in service and routes: use GET /connections as shown in https://developer.xero.com/documentation/best-practices/managing-connections/connections/. The identity schema uses a different case'] : []),
    ...leaning.map(p => `a page of the service's own reference that covers \`${p}\`: an integration's code (Activepieces or n8n) told you what to look for, and is named as a source only beside the page that confirms it`),
    // The stand-in shares the connector's mistakes; the service's own description does not. Its address, or that none was found and where.
    ...(brief.surfaces?.some(s => s.spec) || /^https:\/\/\S+$/.test(brief.spec?.trim() ?? '') || (noneFound(brief.spec) && words(brief.spec!).split(' ').length >= 5) ? [] : ['`spec`: the https address of the service\'s own machine-readable description (an OpenAPI document, a Google discovery document or a GraphQL schema), or "None found:" and where you looked (the research guide, *The description*, says where they are)']),
    ...(brief.service.trim() ? [] : ['`service`']), ...(brief.auth.trim() ? [] : ['`auth`']),
    // What the service does and how a call is let in are never assumed: a connector built on a guess of either passes every trial against its own stand-in and fails at the user's first call.
    ...CORE.filter(p => noneFound(brief[p as 'service' | 'auth'])).map(p => `\`${p}\` from a page that tells it: it cannot be assumed. End your turn and ask the user for the address of the service's reference page, or a saved copy of it`),
    ...(sources.length ? [] : ['at least one of `sources`']),
    ...(sources.some(s => !s.covers.length) ? [`\`covers\` for each source (which of ${BRIEF_PARTS.join(', ')} it told you)`] : []),
    ...(sources.length && sources.every(s => s.covers.length) ? CORE.filter(p => !covered.has(p) && !leaning.includes(p)).map(p => `a source that covers \`${p}\``) : []),
    // The service's own address is not a page about it.
    ...sources.filter(s => isUrl(s.at) && isServiceAddress(s.at, serviceBases(brief))).map(s => `a page about the service in place of ${s.at}, which is the service's own API address: do not call it, and name the documentation page that tells ${s.covers.join(', ') || 'this'} instead`),
    // Every other part written says where it is from, or that the documentation does not tell it.
    ...(sources.length && sources.every(s => s.covers.length) ? partsOf(brief).filter(p => !CORE.includes(p) && !covered.has(p) && !leaning.includes(p) && !assumed(brief, p)).map(p => p === 'stand_in' ? 'a source that covers `stand_in` (the reference page of each operation says what the service answers and refuses: the stand-in is written from that, so that page covers it)' : `a source that covers \`${p}\` (the page it is from; or, when no page tells it, begin the part with "None found:" and say what you will assume)`) : []),
  ]
}

/**
 * What an app's screen contract still lacks, in words the agent can act on; empty when it is
 * complete. The contract is what a check may name, so each control needs a label and a kind, a
 * list needs the options it offers, and the screen must show wording of its own: a screen whose
 * every word is one the user typed or a button they pressed can be checked by nothing.
 */
export function screenGaps(screen: ScreenContract | undefined): string[] {
  if (!screen) return ['a `screen`: the controls the user acts on, by label and kind, and the wording the screen shows']
  const controls = screen.controls ?? []
  const shows = screen.shows ?? []
  const named = controls.filter(c => c.label.trim())
  return [
    ...(controls.some(c => !c.label.trim()) ? ['a `label` for every control, as the screen shows it'] : []),
    ...(controls.filter(c => !(CONTROL_KINDS as readonly string[]).includes(c.kind)).map(c => `a \`kind\` for "${c.label}", one of ${CONTROL_KINDS.join(', ')}`)),
    ...(controls.filter(c => c.kind === 'list' && !(c.options ?? []).filter(o => o.trim()).length).map(c => `the \`options\` the list "${c.label}" offers, in the words the screen shows`)),
    ...(controls.filter(c => c.multiple && c.kind !== 'file').map(c => `no \`multiple\` on "${c.label}": only a file control takes several`)),
    ...(new Set(named.map(c => c.label.trim().toLowerCase())).size === named.length ? [] : ['one row per control: two of them have the same label']),
    ...(shows.filter(s => s.trim()).length ? [] : ['at least one line in `shows`: the wording the screen itself puts on the page (a count, a heading, a message), which a check can expect. Text the user typed and the words on a button show nothing about what the screen did']),
  ]
}

/** A screen contract as `apps_plan` is given it, in the form the record keeps. */
export function screenFromArgs(v: unknown): ScreenContract | undefined {
  if (!v || typeof v !== 'object') return undefined
  const r = v as Record<string, unknown>
  const list = (x: unknown) => (Array.isArray(x) ? x : []).map(y => String(y).trim()).filter(Boolean)
  const controls = (Array.isArray(r.controls) ? r.controls : []).map(x => {
    const c = (x ?? {}) as Record<string, unknown>
    const options = list(c.options)
    return { label: String(c.label ?? '').trim(), kind: String(c.kind ?? '').trim() as ControlKind, ...(options.length ? { options } : {}), ...(c.multiple === true ? { multiple: true } : {}) }
  }).filter(c => c.label || c.kind)
  return { controls, shows: list(r.shows) }
}

/** An app's screen contract as the plan shows it: one line a control, then what the screen shows. */
export const screenLines = (screen: ScreenContract): string[] => [
  ...screen.controls.map(c => `      ${c.kind}${c.multiple ? ' (several)' : ''}: ${c.label}${c.options?.length ? ` (${c.options.join(', ')})` : ''}`),
  ...(screen.shows.length ? [`      the screen shows: ${screen.shows.join('; ')}`] : []),
]

/** A brief as `apps_plan` is given it (`stand_in`, sources as `{ at, covers }` or a bare address), in the form the record keeps. */
export function briefFromArgs(v: unknown): Brief | undefined {
  if (!v || typeof v !== 'object') return undefined
  const r = v as Record<string, unknown>
  const opt = (k: string) => String(r[k] ?? '').trim()
  const list = (x: unknown) => (Array.isArray(x) ? x : []).map(y => String(y).trim()).filter(Boolean)
  const surfaces = (Array.isArray(r.surfaces) ? r.surfaces : []).map((item: { setting?: string; spec?: string; routes?: string[] }) => ({
    setting: String(item?.setting ?? '').trim(), ...(item?.spec ? { spec: String(item.spec).trim() } : {}), routes: list(item?.routes),
  }))
  const sources = (Array.isArray(r.sources) ? r.sources : [])
    .map(x => typeof x === 'string' ? { at: x, covers: [] as BriefPart[] } : { at: String((x as { at?: unknown } | null)?.at ?? ''), covers: list((x as { covers?: unknown } | null)?.covers).filter((c): c is BriefPart => (BRIEF_PARTS as readonly string[]).includes(c)), ...(String((x as { quote?: unknown } | null)?.quote ?? '').trim() ? { quote: String((x as { quote?: unknown }).quote).trim() } : {}) })
    // The address alone: a note after it would match no fetch.
    .map(x => ({ ...x, at: x.at.trim().split(/\s+/)[0] ?? '' })).filter(x => x.at)
  return { ...(surfaces.length ? { surfaces } : {}), service: opt('service'), auth: opt('auth'), ...(opt('limits') ? { limits: opt('limits') } : {}), ...(opt('webhook') ? { webhook: opt('webhook') } : {}), ...(opt('stand_in') ? { standIn: opt('stand_in') } : {}), ...(opt('spec') ? { spec: opt('spec') } : {}), sources }
}

/** A brief as it is kept beside its connector in the library, between two markers so that apps_plan can replace it. */
export const BRIEF_OPEN = '<!-- brief: written by apps_plan when the user agreed to the plan; edit it through apps_plan -->'
export const BRIEF_CLOSE = '<!-- /brief -->'
export function briefBlock(brief: Brief, date: string): string {
  const row = (k: string, v: string | undefined) => v?.trim() ? [`- **${k}:** ${v.trim().replace(/\s*\n\s*/g, ' ')}`] : []
  return [
    BRIEF_OPEN, '## Brief', '',
    `As found on ${date}, before the build. What the build then proved is under the headings below.`, '',
    ...row('Service', brief.service), ...row('Auth', brief.auth), ...row('Limits', brief.limits), ...row('Webhook', brief.webhook), ...row('Stand-in', brief.standIn), ...row('Description', brief.spec),
    ...(brief.surfaces ?? []).map(s => `- **${s.setting}:** ${[s.spec, ...s.routes].filter(Boolean).join(', ')}`),
    '- **Sources:**', ...brief.sources.map(s => `  - ${s.at}${s.covers.length ? ` (${s.covers.join(', ')})` : ''}`),
    BRIEF_CLOSE,
  ].join('\n')
}

/**
 * The entry of a connector with its brief in it. With no entry yet, a `proposed` one that holds only
 * the brief; with one, the brief replaced where it is, or put after the frontmatter. Nothing else of
 * an existing entry is touched, and the same brief gives the same text (undefined: nothing to write).
 */
export function entryWithBrief(existing: string | undefined, b: PlanBundle, facts: { date: string; dshVersion?: string }): string | undefined {
  if (!b.brief) return undefined
  if (existing === undefined) {
    const block = briefBlock(b.brief, facts.date)
    const one = (v: string) => JSON.stringify(v.replace(/\s+/g, ' ').trim().slice(0, 200))
    return ['---', `title: ${one(b.name)}`, `use_when: ${one(`an app needs ${b.brief.service.split(/(?<=[.:;])\s/)[0]!.replace(/[.:;]$/, '').slice(0, 120)}`)}`, 'status: proposed', ...(facts.dshVersion ? [`dsh: ${one(facts.dshVersion)}`] : []), `checked: ${facts.date}`, '---', '',
      'Proposed: written from research, when the user agreed to the plan. The connector had not been built or trialled then. Replace this line, the title and `use_when` at hand over, and keep the brief.', '', block, ''].join('\n')
  }
  const open = existing.indexOf(BRIEF_OPEN), close = existing.indexOf(BRIEF_CLOSE)
  if (open >= 0 && close > open) {
    // The date of a brief that did not change stays, so recording the same plan twice changes nothing.
    const was = existing.slice(open, close + BRIEF_CLOSE.length)
    const date = was.match(/^As found on (\S+),/m)?.[1]
    if (date && briefBlock(b.brief, date) === was) return undefined
    return existing.slice(0, open) + briefBlock(b.brief, facts.date) + existing.slice(close + BRIEF_CLOSE.length)
  }
  const block = briefBlock(b.brief, facts.date)
  const front = existing.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? ''
  return `${front}${front ? '\n' : ''}${block}\n${existing.slice(front.length).replace(/^\n*/, '\n')}`
}

export async function checklist(plan: Plan, record: RunRecord, facts: PlanFacts): Promise<ChecklistItem[]> {
  const items: ChecklistItem[] = []
  const bundles = ordered(plan.bundles ?? [])
  const phaseOf = (b: PlanBundle): Phase => b.role === 'connector' ? 'Connectors' : b.role === 'app' ? 'App' : 'Plugin'
  // What was found out about each outside service, before the user is asked to agree.
  for (const b of bundles) {
    if (!b.build || !b.brief) continue
    const back = backing(b.brief, record.tools, record.asked ?? [])
    const said = [`from a source read: ${back.read.join(', ') || 'nothing'}`, ...(back.named.length ? [`source named, not read: ${back.named.join(', ')}`] : []), ...(back.none.length ? [`no source: ${back.none.join(', ')}`] : [])].join('; ')
    items.push({ phase: 'Discover', text: `${b.name}: researched, with service and auth each from a source read in this session (web_fetch for a page, read for an entry). So far ${said}`, done: briefGaps(b.brief).length === 0 && CORE.every(p => back.read.includes(p)) })
  }
  // A single plugin is built without waiting; anything with a connector, an app or examples is agreed first.
  if (needsAgreement(plan)) items.push({ phase: 'Plan', text: 'The user agreed to this plan', done: Boolean(plan.approved) })
  const installed = record.installs.filter(i => i.action === 'install_bundle' && !i.isError && Boolean(i.target))
  // The connectors a passing trial, on the bundle as it is now, called the real service for.
  const real = new Set<string>()
  for (const b of bundles) {
    const where = facts.folder?.(b) ?? `./${b.name}`
    const phase = phaseOf(b)
    if (!b.build) {
      const here = installed.some(i => folderName(i.target!.replace(/^(link|file):/, '')) === b.name) || await facts.installedByName(b.name).catch(() => false)
      items.push({ phase, text: `${b.name} (${b.role}): reused as built, not rebuilt; installed in this Harness${facts.folder ? ` from ${where}` : ''}`, done: here })
      continue
    }
    // Work on the bundle, at the place the checklist names. With a library that place is the one
    // that counts: a bundle built anywhere else goes with the folder the build worked in, so the
    // library keeps nothing of it and the next request for the same thing builds it again. The
    // folder's name is the same either way, so only the place it resolves to tells them apart.
    // Without a library any folder of the bundle's name is its own; so is one in a record that kept
    // no working folder, so an unreadable record never asks for a second scaffold.
    const atPlace = (d: string) => (facts.folder ? installs(d, where, record.cwd) : folderName(d) === b.name)
    const trials = record.trials.filter(t => atPlace(t.dir))
    const started = trials.length > 0 || record.checks.some(c => atPlace(c.dir))
      || record.tools.some(t => t.tool === 'apps_scaffold' && !t.isError && typeof (t.args as { dir?: unknown } | undefined)?.dir === 'string' && atPlace((t.args as { dir: string }).dir))
    const dir = trials.at(-1)?.dir
    const need = dir && await facts.trialKind?.(dir).catch(() => undefined)
    let passed: (typeof trials)[number] | undefined
    let fits = false
    let standIn = false
    for (const t of trials) if (t.ok && t.fingerprint && (await facts.fingerprint(t.dir)) === t.fingerprint) { passed ??= t; if (!need || t.kind === need || t.kind === 'app') fits = true; if (t.real?.length) real.add(b.name); else if (t.settings?.length) standIn = true }
    const inside = installed.some(i => dir ? installs(i.target, dir, record.cwd) : folderName(i.target!.replace(/^(link|file):/, '')) === b.name)
    items.push({ phase, text: `${b.name} (${b.role}): started with apps_scaffold kind "${scaffoldKind(b)}" in ${where}`, done: started })
    // The gate's rule (gate.ts, fits): a trial of the kind the folder needs, or an app trial, which does what the others do.
    const kind = need || trialKind(b)
    items.push({ phase, text: `${b.name}: apps_trial kind "${kind}" passed on it as it is now`, done: fits })
    // A bundle whose result the model writes: one passing trial with nothing canned (gate.ts holds the install to it).
    if (dir && await facts.usesModel?.(dir).catch(() => false)) {
      let plain = false
      for (const t of trials) if (t.ok && t.fingerprint && !t.settings?.length && (await facts.fingerprint(t.dir)) === t.fingerprint) plain = true
      items.push({ phase, text: `${b.name}: a passing trial of it as it is now was given no \`settings\`, so its own call to the Harness's model ran (a canned answer skips it)`, done: plain })
    }
    // A trial against a stand-in: the passing trial was given settings (the stand-in's address, a test credential).
    if (b.brief?.standIn) items.push({ phase, text: `${b.name}: that trial ran against a stand-in for the service, its address and a test credential given in \`settings\``, done: standIn })
    // Checks its builder did not write: the verifier's, on the folder as it is now (the gate holds the install to it).
    if (facts.verifier && b.role === 'connector') {
      let verified = false
      for (const t of trials) if (t.ok && t.verifier && (!plan.examples.some(e => e.owner) || t.verifier.plan === (plan.changedAt ?? plan.at)) && t.fingerprint && (await facts.fingerprint(t.dir)) === t.fingerprint) verified = true
      items.push({ phase, text: `${b.name}: the verifier's checks passed on it as it is now (apps_trial with \`verifier: true\`, its address setting given as "$VERIFIER_URL" and its credential setting as "$VERIFIER_KEY")`, done: verified })
    }
    // Journeys its builder did not write: the evaluator's, on the folder as it is now (the gate holds the install to it).
    if (facts.evaluator && b.role === 'app') {
      let evaluated = false
      for (const t of trials) if (t.ok && t.evaluator && evaluatedPlan(t, planForBundle(plan, b.name), b.screen) && t.fingerprint && (await facts.fingerprint(t.dir)) === t.fingerprint) evaluated = true
      items.push({ phase, text: `${b.name}: the evaluator's journeys passed on its screen as it is now, for the plan as it is now (apps_trial with \`evaluator: true\`)`, done: evaluated })
    }
    // A trial that cannot fail proves nothing: the same trial, run on a broken copy, loaded and failed.
    if (b.role === 'connector') {
      // It counts against any passing trial of the connector it was the same trial as (evidence.ts twinProblem).
      const passes = record.trials.filter(t => folderName(t.dir) === b.name && t.ok)
      const own = passes.some(t => t.copies?.caught)
      const twins = record.trials.filter(t => folderName(t.dir) === twinName(b.name) && !t.ok)
      const twin = twins.some(t => passes.some(p => !twinProblem(record, p, t)))
      // The last twin's shortcoming, said once a twin was tried: an agent is otherwise left guessing why the item stays open.
      const short = !twin && passes.length && twins.length ? twinProblem(record, passes.filter(p => p.at <= twins.at(-1)!.at).at(-1) ?? passes[0]!, twins.at(-1)!) : undefined
      items.push({ phase, ...(inside ? { optional: true } : {}), text: passes.length && !own ? `${b.name}: the same trial (matching inputs and settings) failed on a broken copy in ${facts.folder ? where.replace(/[^\\/]+$/, twinName(b.name)) : `./${twinName(b.name)}`}, before the install${short ? `. The last trial of the copy does not count: ${short}` : ''}` : `${b.name}: a trial of it was shown to fail on a broken copy. The host makes the copies itself when a trial against the stand-in passes: nothing to do unless its result says none failed`, done: own || twin })
    }
    // A screen is looked at, not only driven: the trial's pictures, read after the trial that took them.
    if (b.role === 'app' && passed && !facts.blind) {
      const looked = lookedAt(record, b.name, passed.at)
      items.push({ phase, optional: true, text: `${b.name}: its screen was looked at after that trial (read_image of the pictures the trial names, in light and in dark, or apps_look where a model that reads pictures is set up), and reviewed as the screens guide's *Look at it* says. Optional: a model that cannot read images, with no apps_look, says in the report that the look was not checked`, done: looked })
    }
    items.push({ phase, text: `${b.name}: installed with plugin_manager`, done: inside })
  }
  const shown = await shownExamples(record.trials, facts.fingerprint, plan)
  const last: Phase = bundles.some(b => b.role === 'app') ? 'App' : bundles.length ? phaseOf(bundles.at(-1)!) : 'Plugin'
  const short = await shortExamples(record.trials, facts.fingerprint, plan)
  for (const e of plan.examples) {
    const owner = bundles.find(b => b.name === e.owner)
    const phase = owner ? phaseOf(owner) : last
    const item = { phase, text: `${e.owner ? `${e.owner}: ` : ''}${e.id} shown by a passing trial: ${e.input.slice(0, 100)} → ${e.expect.slice(0, 100)}${short.has(e.id) ? `. Its passing trial does not count: it left out ${short.get(e.id)!.join(', ')}, which earlier trials of the folder asked. Run it again with that put back` : ''}`, done: shown.has(e.id) }
    const install = owner && items.findIndex(i => i.text === `${owner.name}: installed with plugin_manager`)
    if (install !== undefined && install >= 0) items.splice(install, 0, item)
    else items.push(item)
  }
  // Trials run against stand-ins, so the report says which connectors met the real service and which did not.
  const built = bundles.filter(b => b.build && b.role === 'connector')
  // A stand-in is written from the documentation, so it shares the connector's mistakes about the service. Only a call to the service shows them.
  for (const b of built) if (b.brief) items.push({ phase: 'Hand over', optional: true, text: `${b.name}: one trial called the real service with the user's own credential (apps_trial with \`real: true\`, after the install and once the user has saved it in the connector's form on its page under Plugins). Optional: without their credential the report says it was not checked`, done: real.has(b.name) })
  items.push({ phase: 'Hand over', text: `Reported to the user${built.length ? `, saying for ${built.map(b => b.name).join(', ')} whether it was checked against the real service or only a stand-in` : ''}, and their answer recorded with apps_verdict`, done: Boolean(record.verdict) })
  if (bundles.some(b => b.role !== 'plugin')) {
    const wrote = record.files.some(f => /[\\/](templates|patterns|connectors|apps|plugins)[\\/][^\\/]+\.md$/.test(f))
    // An entry is checked against its bundle once entries are being written: a `proven` one that
    // names another fingerprint than the folder's now cannot be reused, and reads as if it could.
    const wrong: string[] = []
    if (wrote && facts.entry) for (const b of bundles) { if (!b.build) continue; const w = await facts.entry(b).catch(() => undefined); if (w) wrong.push(`${b.name}: ${w}`) }
    // A template or pattern is checked as the playbook's own test checks it, its row in SKILL.md's index included.
    if (wrote && facts.playbook) for (const f of record.files) { const w = await facts.playbook(resolve(record.cwd ?? '.', f)).catch(() => undefined); if (w) wrong.push(w) }
    items.push({ phase: 'Hand over', text: `Entry written or updated for what this build proved (each bundle built, beside it in the library; a template or pattern, in the playbook)${wrong.length ? `. Not in order yet: ${wrong.join('; ')}` : ''}`, done: wrote && !wrong.length })
  }
  return items
}

/** Whether a picture of a bundle's screen (tools.ts screensDir: `apps-screens/<session>/<bundle>/`) was read with read_image since a moment. */
export const lookedAt = (record: Pick<RunRecord, 'tools'>, bundle: string, since: string): boolean =>
  record.tools.some(t => t.tool === 'read_image' && !t.isError && t.at >= since && JSON.stringify(t.args ?? '').split(/[\\/]+/).some((part, i, all) => part === 'apps-screens' && all[i + 2] === bundle))
  // Or a model that reads pictures was asked to look at them in the builder's place (look.ts).
  || record.tools.some(t => t.tool === 'apps_look' && !t.isError && t.at >= since && folderName(String((t.args as { dir?: unknown } | undefined)?.dir ?? '')) === bundle)

/** The lines that open and close the part of apps_plan's answer written for the user (bench/stages.mjs reads them too). */
export const FOR_USER_OPEN = '----- for the user: show from the next line -----'
export const FOR_USER_CLOSE = '----- to here -----'

/** Text compared as words: case, quotes, dashes and spacing aside. */
const words = (t: string) => t.toLowerCase().replace(/[‘’“”"'`]/g, '').replace(/[–—-]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The archive state of a Notion page and its workflow status are independent.
 * https://developers.notion.com/reference/query-a-data-source#archived-pages
 */
export function notionActiveProblem(bundles: readonly PlanBundle[], examples: Plan['examples'], asked: readonly string[]) {
  const request = words(asked.join(' '))
  if (!/\bactive (?:tasks|pages)\b/.test(request)) return undefined
  if (/\b(?:exclude|excluding|omit|without|except|ignore|hide|leave out|skip|no|not) (?:the )?(?:done|complete|completed|closed|finished)\b/.test(request)) return undefined
  if (/\b(?:unfinished|incomplete|open tasks)\b/.test(request)) return undefined
  const notion = bundles.find(b => b.build && b.brief && /\bnotion(?:\.com|[ -]version)\b/i.test([b.brief.service, b.brief.auth, ...b.brief.sources.map(s => s.at)].join(' ')))
  if (!notion) return undefined
  const brief = notion.brief!
  const service = words(brief.service)
  const fields = [service, words(brief.standIn ?? ''), ...examples.map(e => words(e.expect))]
  const exclusion = /\b(?:exclude[sd]?|excluding|omit[st]?|omitting|leave[sd]? out|filter(?:s|ed)? out|without|no|not|never|absent) (?:any |the |a |all |tasks with |status |a status of )?(?:done|complete|completed|closed)\b/
  const missing = /\b(?:done|complete|completed|closed) (?:tasks? |pages? |rows? )?(?:are |is )?(?:absent|excluded|omitted|left out|not shown|not included)\b/
  const excludesStatus = fields.some(field => exclusion.test(field) || missing.test(field))
  const hasArchiveRule = /\b(?:archive status|archive_status|non archived|unarchived|not archived)\b/.test(service) || /\bis_archived\b/i.test(brief.service)
  const doneExample = examples.some(e => /\bdone\b/i.test(e.expect) && !/\b(?:none|no|without) done\b/i.test(e.expect) && !/\b(?:0|zero|no) tasks\b/i.test(e.expect))
  if (hasArchiveRule && !excludesStatus && doneExample) return undefined
  return `${notion.name}: Notion's active pages are non-archived pages. See https://developers.notion.com/reference/query-a-data-source#archived-pages. Use archive_status "active" or its default. Keep all statuses, including Done, unless the user specifies a filter. Describe that rule in the service brief and use a stand-in with both a non-archived Done task and an archived task. Give an example that shows the Done task in the list. Apply any requested Status filter only when the user selects it.`
}

/** A service retry needs an example that proves the failure, the click and the recovery together. */
export function missingRetry(bundles: readonly PlanBundle[], examples: Plan['examples']) {
  const hasConnector = bundles.some(b => b.role === 'connector')
  for (const app of bundles) {
    if (app.role !== 'app' || !app.build || app.protectedWrites?.length || !(app.brief || hasConnector)) continue
    for (const control of app.screen?.controls ?? []) {
      if (control.kind !== 'button' || !/\b(?:retry|try again)\b/.test(words(control.label))) continue
      if (!examples.some(e => e.owner === app.name && e.retry?.button === control.label)) {
        return `${app.name}: the "${control.label}" button needs one example with retry.failure, retry.button and retry.recovery. Fail an input read from the data service once without Retry-After, then repeat that read only after the click. Keep the model healthy.`
      }
    }
  }
  return undefined
}

/** Whether `from` is the user's own words: found, as words, in something they typed. */
export const quotesUser = (from: string, asked: readonly string[]): boolean => Boolean(words(from)) && asked.some(t => ` ${words(t)} `.includes(` ${words(from)} `))

/**
 * The sentences of the user's request that no example quotes from: what they asked for that no
 * trial will show unless the plan says so. A sentence is cut at ", and" and ";" too, since one
 * sentence often asks for two things. Short ones (an answer to a question, "yes, go ahead") are not
 * requests of their own and are left out.
 */
export function unshownAsks(asked: readonly string[], examples: Plan['examples']): string[] {
  const froms = examples.map(e => words(e.from ?? '')).filter(Boolean)
  const sentences = asked.flatMap(t => t.split(/(?<=[.!?])\s+|\n+|,\s+and\s+|;\s+/)).map(x => x.trim()).filter(x => words(x).split(' ').length >= 6)
  return [...new Set(sentences.filter(x => !froms.some(f => ` ${words(x)} `.includes(` ${f} `) || ` ${f} `.includes(` ${words(x)} `))))]
}

/**
 * The plan as the user is asked to agree to it: what gets built, what is needed from them, each
 * acceptance example in full, how it is checked and what is not. Written to be shown as it is.
 * The full form (briefs, sources, the checklist with its folders) is the agent's and too long to
 * show: a retelling drops the examples' values, what the user must provide and that nothing meets
 * the real service.
 */
/** The evaluator's journeys for one app, as the user is shown them before agreeing (evaluator.ts). */
export interface ChecksForUser { app: string; journeys: { example: string; steps: { action: string; label?: string; text?: string; file?: string | string[] }[]; held?: boolean; setup?: string }[]; questions?: string[] }

/** One journey's steps in the user's words. */
const stepWords = (s: ChecksForUser['journeys'][number]['steps'][number]): string =>
  s.action === 'type' ? `type "${s.text ?? ''}" in ${s.label ?? ''}` : s.action === 'click' ? `press ${s.text ?? s.label ?? ''}` : s.action === 'upload' ? `choose ${s.file ?? ''} in ${s.label ?? ''}` : s.action === 'reopen' ? 'open the app again' : s.action === 'gone' ? `see that "${s.text ?? ''}" is gone` : `see "${s.text ?? ''}"`

export function planForUser(plan: Plan, tools: RunRecord['tools'] = [], asked: readonly string[] = [], checks: readonly ChecksForUser[] = []): string {
  const bundles = ordered(plan.bundles ?? [])
  const built = bundles.filter(b => b.build && b.role === 'connector')
  // A connector whose brief says a call carries no credential has no key form, so the user is not asked for a key.
  const keyless = built.filter(b => takesNoKey(b.brief?.auth))
  const keyed = built.filter(b => !keyless.includes(b))
  const described = built.filter(b => /^https:/.test(b.brief?.spec?.trim() ?? '') || b.brief?.surfaces?.some(s => s.spec))
  const research = (b: PlanBundle): string => {
    if (!b.brief) return ''
    const back = backing(b.brief, tools, asked)
    const say = (label: string, parts: BriefPart[]) => parts.length ? `${label}: ${parts.map(x => x.replace('_', '-')).join(', ')}` : ''
    // A part only the user's own words stand behind is said to be from them, so they can tell it from a page read.
    const yours = new Set(b.brief.sources.filter(s => isRequest(s.at) && fromRequest(s.quote, asked)).flatMap(s => s.covers))
    const paged = new Set(sourcesRead(b.brief, tools, asked).filter(s => !isRequest(s.at)).flatMap(s => s.covers))
    const mine = back.read.filter(p => yours.has(p) && !paged.has(p))
    return ` Research: ${[say('from your own request', mine), say('read from a source', back.read.filter(p => !mine.includes(p))), say('source named but not read', back.named), say('from memory, no source', back.none)].filter(Boolean).join('; ')}.`
  }
  const needs = [...new Set([...bundles.flatMap(b => b.needs ?? []), ...(plan.needs ?? [])])]
  const anySent = plan.examples.some(e => e.sent?.length)
  /** Text as one cell of a Markdown table. */
  const cell = (t: string) => t.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()
  return [
    `**Plan:** ${plan.summary ?? '(no summary given)'}`,
    '',
    '**What gets built**',
    ...bundles.map(b => `- **${b.name}**: ${b.role === 'connector' ? 'connector' : b.role}, ${b.build ? 'new' : 'reused as it was built before, not rebuilt'}.${b.build ? research(b) : ''}`),
    // The screen is agreed in the same breath as the examples: the checks are written from it, so a
    // control the user wanted and does not see here is one they must ask for now.
    ...bundles.filter(b => b.build && b.screen && (b.screen.controls.length || b.screen.shows.length)).flatMap(b => ['', `**The screen of ${b.name}**`,
      ...b.screen!.controls.map(c => `- ${c.label}: ${c.kind === 'field' ? 'a box you type in' : c.kind === 'list' ? `a list you choose from (${(c.options ?? []).join(', ')})` : c.kind === 'checkbox' ? 'a box you tick' : c.kind === 'file' ? (c.multiple ? 'files you choose, one or more' : 'a file you choose') : 'a button you press'}`),
      ...(b.screen!.shows.length ? [`- It shows: ${b.screen!.shows.join('; ')}`] : [])]),
    ...bundles.flatMap(b => (b.protectedWrites ?? []).map(w => `- ${b.name} will preview ${w.preview.join(', ')} for each ${w.resource}. The host asks you to approve each ${w.operation} separately before sending it.`)),
    ...(needs.length ? ['', '**What I need from you**', ...needs.map(n => `- ${n}`)] : []),
    // A table: one row an example, so four or five of them can be compared at a glance. The values a
    // service must receive have a column of their own, shown only when an example names any.
    ...(plan.examples.length ? ['', '**It is done when each of these works**', '', `| | You do | You get |${anySent ? ' The service receives |' : ''}`, `|---|---|---|${anySent ? '---|' : ''}`, ...plan.examples.map(e => `| ${[e.owner ? `${e.id} (${e.owner})` : e.id, cell(e.input), cell(e.expect), ...(anySent ? [e.sent?.length ? cell(e.sent.map(v => `"${v}"`).join(', ')) : ''] : [])].join(' | ').trimEnd()} |`)] : []),
    ...plan.examples.flatMap(e => e.retry ? [`- ${e.id}: see “${e.retry.failure}”, press “${e.retry.button}” once, then see “${e.retry.recovery}”.${e.retry.setting ? ` Retry the read from ${e.retry.setting}.` : ''}`] : []),
    // What the user asked for that no example shows: no trial will check it unless an example does.
    ...(() => { const left = plan.examples.length ? unshownAsks(asked, plan.examples) : []; return left.length ? ['', '**From your request, not shown by an example** (say if any of these must be checked too)', ...left.slice(0, 8).map(x => `- "${x}"`)] : [] })(),
    '',
    '**How it is checked**',
    ...(plan.examples.length ? ['- Each example above is shown by a trial that passes before anything with a screen is installed.'] : ['- Each bundle passes a trial before it is installed.']),
    // What the app will be held to, written from this plan by a model that never sees the app: the user
    // agrees to these steps, so a wrong one is changed now and not found after the build.
    ...checks.flatMap(c => c.journeys.some(j => !j.held) ? [`- On the screen of ${c.app}, these steps are done in a browser, and each must end as it says:`, ...c.journeys.filter(j => !j.held).map(j => `  - ${j.example}${j.setup ? ` (from: ${j.setup})` : ''}: ${j.steps.map(stepWords).join(' → ')}`), ...(c.journeys.some(j => j.held) ? ['  - and one more check, not shown, does two of the examples one after the other.'] : [])] : []),
    ...(() => { const q = checks.flatMap(c => c.questions ?? []); return q.length ? ['', '**What the plan does not say yet** (answer these, or say they need no answer)', ...q.map(x => `- ${x}`)] : [] })(),
    ...(built.length ? [`- Not checked against the real service: ${built.map(b => b.name).join(', ')} ${built.length === 1 ? 'is' : 'are'} tried against a stand-in written from the documentation.${described.length ? ` What ${described.map(b => b.name).join(' and ')} ${described.length === 1 ? 'sends is' : 'send is'} also held to the service's own published description.` : ''} The report will say so again.`, ...(keyed.length ? [`- To check ${keyed.length === built.length ? 'it' : keyed.map(b => b.name).join(' and ')} for real: once it is installed, open Plugins, choose it, and save your own key in the form on its page (never in this chat). Tell me when it is done, and one trial will call the real service once.`] : []), ...(keyless.length ? [`- ${keyless.map(b => b.name).join(', ')} ${keyless.length === 1 ? 'needs' : 'need'} no key: the research found the service takes calls with no credential, so there is nothing for you to save.`] : []), '- A deliberately broken copy of each new connector must fail the same trial.'] : []),
    '',
    'Do you agree to this plan, or should anything change?',
  ].join('\n')
}

/** The plan and its checklist in full: one fixed form for every build. */
export function renderPlan(plan: Plan, items: readonly ChecklistItem[], tools: RunRecord['tools'] = [], o: { checklistOnly?: boolean; asked?: readonly string[] } = {}): string {
  const bundles = ordered(plan.bundles ?? [])
  const next = items.find(i => !i.done && !i.optional)
  // A plan the user agrees to is shown in phases; a single plugin's four lines need no headings.
  const phased = items.some(i => i.phase === 'Plan')
  const brief = (b: PlanBundle): string[] => {
    const r = b.brief
    // Each part says what stands behind it, so the user can tell a fact that was read from one that was remembered.
    const back = r ? backing(r, tools, o.asked) : undefined
    const mark = (p: BriefPart) => back!.read.includes(p) ? ' [source read]' : back!.named.includes(p) ? ' [source named, not read in this session]' : assumed(r!, p) ? ' [not in the documentation: an assumption]' : ' [no source: from memory]'
    const part = (label: string, p: BriefPart, v: string | undefined): [string, string | undefined] => [label, v?.trim() ? `${v.trim()}${mark(p)}` : undefined]
    const read = r ? new Set(sourcesRead(r, tools, o.asked).map(s => s.at)) : new Set<string>()
    const rows: [string, string | undefined][] = r ? [part('service', 'service', r.service), part('auth', 'auth', r.auth), part('limits', 'limits', r.limits), part('webhook', 'webhook', r.webhook), part('stand-in', 'stand_in', r.standIn), ['description', r.spec], ['sources', r.sources.map(s => `${isRequest(s.at) ? `the user's request, "${s.quote ?? ''}"` : s.at} (${s.covers.join(', ') || 'covers nothing named'}; ${read.has(s.at) ? 'read' : 'not read'})`).join('; ')]] : []
    return [...[...rows, ['needed from the user', b.needs?.join('; ')] as [string, string | undefined]].filter(([, v]) => v?.trim()).map(([k, v]) => `      ${k}: ${v}`), ...(b.screen ? ['      screen:', ...screenLines(b.screen)] : [])]
  }
  const lines: string[] = []
  items.forEach((i, n) => {
    if (phased && i.phase !== items[n - 1]?.phase) lines.push(`  ${i.phase}`)
    lines.push(`  [${i.done ? 'x' : i.optional ? '-' : ' '}] ${n + 1}. ${i.text}`)
  })
  // Where the build stands, without the plan it repeats: every later step reads the chat again, and the plan is in it once already.
  if (o.checklistOnly) return [`Plan${plan.approved ? ' (agreed by the user)' : ''}, unchanged since it was last shown: call apps_plan with \`full: true\` to see it whole (its bundles, briefs, screen and examples).`, 'Checklist:', ...lines, next ? `Next: ${next.text}` : 'Every item is done.'].join('\n')
  return [
    `Plan${plan.approved ? ' (agreed by the user)' : ''}: ${plan.summary ?? '(no summary given)'}`,
    ...(bundles.length ? ['Bundles:', ...bundles.flatMap(b => [`  - ${b.name}: ${b.role}, ${b.build ? `to build (kind ${scaffoldKind(b)})` : 'reused as built'}`, ...brief(b)])] : []),
    ...(plan.needs?.length ? ['Needed from the user:', ...plan.needs.map(n => `  - ${n}`)] : []),
    ...(plan.examples.length ? ['Acceptance examples:', ...plan.examples.map(e => `  ${e.owner ? `${e.owner} ` : ''}${e.id}: ${e.input} → ${e.sent?.length ? e.expect.replace(/\.+$/, '') : e.expect}${e.sent?.length ? `. The service receives: ${e.sent.map(v => `"${v}"`).join(', ')}` : ''}${e.from ? ` (from the request: "${e.from}")` : ''}`)] : []),
    'Checklist:',
    ...lines,
    next ? `Next: ${next.text}` : 'Every item is done.',
  ].join('\n')
}

/** A name a credential is stored under in dsh: shaped as an environment variable's, since it is resolved through one too. */
const CREDENTIAL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/** The first setting whose value is an address on this machine (a stand-in's), as `name = value`. */
export const localAddress = (settings: Record<string, unknown> = {}): string | undefined => { const e = Object.entries(settings).find(([, v]) => isLocalAddress(v)); return e ? `${e[0]} = ${String(e[1])}` : undefined }

/**
 * `real` as `apps_trial` is given it: for each setting, the name the user's credential is stored
 * under. The host looks the value up; the model gives and sees the name only. Returns the names, or
 * what is wrong. A trial with `real` calls the service itself, so a setting that points at this
 * machine (a stand-in's address) is refused: the credential would go to the stand-in, and the trial
 * would be recorded as having met the service.
 */
export function realSettings(real: unknown, settings: Record<string, unknown> = {}): { names: Record<string, string> } | { problem: string } {
  const shape = '`real` must be an object that gives, for each setting that holds a credential, the name the user stored it under, e.g. {"apiKey": "ACME_API_KEY"}'
  if (!real || typeof real !== 'object' || Array.isArray(real)) return { problem: shape }
  const names: Record<string, string> = {}
  for (const [k, v] of Object.entries(real)) {
    if (typeof v !== 'string' || !CREDENTIAL_NAME.test(v.trim())) return { problem: `${shape}. "${k}" is given ${typeof v === 'string' ? 'something that is not a name (letters, digits and _ only): if it is the credential itself, it must not be here. Ask the user to store it and give you its name' : 'no name'}` }
    if (k in settings) return { problem: `the setting "${k}" is in both \`settings\` and \`real\`: give it in one` }
    names[k] = v.trim()
  }
  if (!Object.keys(names).length) return { problem: shape }
  const local = localAddress(settings)
  if (local) return { problem: `\`settings\` gives ${local}, an address on this machine, and \`real\` asks for the user's own credential: it would be sent to the stand-in, not the service. Leave the address out so the connector calls the service's own` }
  return { names }
}

/** Whether a plan is agreed with the user before its build: a single plugin with no examples is not; anything with a connector, an app or examples is. */
export const needsAgreement = (plan: Pick<Plan, 'examples' | 'bundles'>): boolean => plan.examples.length > 0 || (plan.bundles ?? []).some(b => b.role !== 'plugin')
/** Whether a plan is recorded and still waits for the user's agreement, so nothing of it is built or installed yet. */
export const awaitsAgreement = (plan: Plan | undefined): boolean => Boolean(plan && !plan.approved && needsAgreement(plan))
/** What apps_scaffold and the install gate say while the plan waits for the user's agreement. */
export const AWAITING_AGREEMENT = 'the plan recorded in this session waits for the user\'s agreement, and nothing of it is built or installed before they give it: a change they ask for would throw the work away, and an install would put into their Harness what they have not agreed to. Call apps_plan with no arguments: it shows the user the plan, asks whether they agree and returns their answer. Start once it says they agreed'

/** Whether a brief's `auth` says the service takes calls with no credential ("None: every endpoint is public"). */
export const takesNoKey = (auth: string | undefined): boolean => /^\s*(none|no ((api |access )?(credential|key|token)s?|auth\w*))\b(?!\s+((was|were)\s+)?(found|documented|stated|given))/i.test(auth ?? '')

/**
 * What a passing trial says about the plan's examples no passing trial has shown yet. For an app
 * whose evaluator has not passed on it as it is (`evaluate`, its folder's name), the evaluator's trial
 * comes next: its journeys show the examples they cover, so a trial of the builder's own per example
 * is work the evaluator does again.
 */
export function owedHint(owed: readonly string[], evaluate?: string): string {
  return evaluate
    ? `acceptance examples no passing trial has shown yet: ${owed.join('; ')}. Do not trial them one by one: run the evaluator's trial on ${evaluate} next (\`evaluator: true\`). Its journeys show the examples they cover, and its result names any still owed: trial only those yourself, with \`examples\`.`
    : `acceptance examples no passing trial has shown yet: ${owed.join('; ')}. Give each to a trial with \`examples\`; a bundle with a screen or a mode installs only once all are shown.`
}
