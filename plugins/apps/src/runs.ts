/**
 * Run records: one folder per Apps Agent session under <dsh home>/dsh-apps/runs/<session id>/,
 * kept for review and for building prompt-tuning fixtures.
 *
 *   run.json       what the session did and how it ended, and its plan (see RunRecord)
 *   checks/<n>.json  each apps_check result
 *   trials/<n>/      each apps_trial: summary.json; a headless task trial adds events.jsonl, stderr.txt
 *                    and the session log (not when the trial held a credential), a boot trial
 *                    stderr.txt, an app trial screen.png
 *
 * The chat itself is not copied: dsh keeps it in <dsh home>/sessions/, and run.json names
 * the session id. Nothing deletes records.
 */
import type { BlamedOn } from './blame.js'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { appsHome, redact } from './runtime.js'
import type { Kills } from './mutants.js'
import type { AddressExample } from './requests.js'

/** What a record keeps of a mutant run (mutants.ts): the counts, not the breaks. */
export type KillCount = Omit<Kills, 'missed'>

export interface ToolUse {
  at: string
  tool: string
  /** Short form of the arguments for tools that matter to the outcome; omitted otherwise. */
  args?: unknown
  isError?: boolean
  /** For a page read (web_fetch, apps_page): how much body its result held (plan.ts bodyWords). */
  words?: number
  /** For a page read: what its example requests put in the address (requests.ts). */
  inAddress?: AddressExample[]
}

export interface RunRecord {
  version: 1
  sessionId: string
  preset: string
  cwd?: string
  startedAt: string
  updatedAt: string
  model?: { provider?: string; model?: string }
  turns: number
  /** When each turn ended: the points at which the user could answer. */
  turnEnds?: string[]
  /** The tokens of each model reply, with its time, so a stage of the build has a cost (stages.ts). */
  usage?: { at: string; summary?: boolean; input: number; output: number; cacheRead?: number }[]
  /** Model requests made by the host outside the assistant's own session. */
  directUsage?: { purpose: string; usage: import('./usage.js').Usage }[]
  /** Decisions at agreement, install or the size limit. No chat contents or credentials. */
  compactions?: { at: string; trigger: string; rule?: string; tokens: number; threshold: number; outcome: string; elapsedMs: number }[]
  /** Entries written using the current installation's evidence. */
  entries?: { at: string; name: string; status: string; proofTrial?: number; reusedProof?: boolean; digest?: string; fingerprint?: string; verdictAt?: string }[]
  /** Every tool call, in order. Arguments are kept for the tools recorder.ts names (KEEP_ARGS). */
  tools: ToolUse[]
  /** Workspace files the agent wrote or edited. */
  files: string[]
  /** Bundles installed or removed through plugin_manager. */
  installs: { at: string; action: string; target?: string; isError?: boolean }[]
  checks: { at: string; dir: string; ok: boolean; file: string }[]
  /** Each apps_trial; `ok` only when it passed and the bundle did not change while it ran. */
  trials: { /** A named local service answered, including through a dependency. */ standIn?: boolean; /** Digest of the full trial inputs before redaction, excluding the bundle under test. */ trialKey?: string; replayKey?: string; reusedReplay?: number; attempts?: import('./trial.js').TrialResult['attempts']; conditions?: { model?: string; fixture?: string; initial?: string; replay?: string }; approvalProof?: string; at: string; dir: string; ok: boolean; folder: string; kind?: string; /** Whose fault a failure was (blame.ts): left out when it is the app's. */ blame?: Exclude<BlamedOn, 'app'>; /** An example's own run (`journey`) that was answered as the shared run was, so nothing the host saw shows its starting point was in place. */ sameStart?: boolean; /** A run of the evaluator's journey for this one example, on the starting point it needs (evaluator.ts, `setup`). */ journey?: string; /** An app trial of a plan's app: the controls of the plan its screen showed, by label (screen.ts). The install needs each of them shown. */ controls?: string[]; /** The settings a trial took from the user's stored credentials (`real`): names only. Such a trial called the real service. */ real?: string[]; fingerprint?: string; requireTools?: string[]; forbidTools?: string[]; expectTool?: string; /** The other bundle folders installed beside this one (`with`: an app's connectors), each with its fingerprint when the trial began. */ with?: { dir: string; fingerprint: string }[]; /** The plan's acceptance examples this trial was given to show, by id. */ examples?: string[]; /** A verifier run (verifier.ts): how many of its specs passed and how many of its properties held. */ verifier?: { plan?: string; specs: number; passed: number; properties: number; held: number; /** The host's broken copies of the connector, run on the same checks (mutants.ts). */ kills?: KillCount }; /** An evaluator run (evaluator.ts): how many of the journeys written from the plan the app's screen answered. */ evaluator?: { journeys: number; passed: number; /** What the plan said when the journeys were written (evaluator.ts, planKey): a run counts for the plan that says the same. */ plan?: string; /** Journeys set aside for a fault of their own, which no run counts. */ aside?: number; /** The journeys that failed (an example's id, or `held`), run first next time. */ failed?: string[]; /** The step each failed journey stopped at, by example: one that stops there again on a changed folder is set aside. */ stops?: Record<string, string>; /** The examples whose journey ran and passed, whatever the run came to. */ answered?: string[]; /** The settings the run was given, as a key (evaluator.ts, settingsKey): never a value. */ given?: string; /** Journeys skipped following a failed check or a proven fixture mismatch. */ notRun?: number; setupMismatch?: 'count' | 'recording'; timing?: Record<string, number>; kills?: KillCount }; /** What the host found when it ran a passing trial again with one read refused by a 429 (rerun.ts). */ limit?: 'waited' | 'fault' | 'unclear'; /** The host's broken copies of a connector, given the same trial (rerun.ts): how many, and the break it failed on. */ copies?: { tried: number; caught?: string }; /** A task trial that checked the answer or a tool's error for a value (`expect_text` or `expect_error`, not blank). */ expectText?: boolean; /** The names (never the values) of the settings the trial gave the bundle: a stand-in's address, a test credential. */ settings?: string[]; /** The bundle's own tools that returned a result in this trial (the install gate needs each declared tool in one passing trial). */ toolsReturned?: string[]; /** For a trial that did not pass: the lines of its result that say why. */ why?: string }[]
  /** The plan recorded with apps_plan (`approved` says whether the user agreed): its bundles, and its acceptance examples, each with an id trials cite. */
  plan?: Plan
  /** What the user answered when apps_plan put the plan to them (agree.ts): written by the host, never by the agent. `closed`: they put the question away with no answer. */
  answers?: { at: string; agreed: boolean; closed?: boolean }[]
  /** The steps of the build whose rules the agent has been given (steps.ts). */
  told?: string[]
  /** Those of `told` that a summary of the chat has since taken, to be given again with the next result of an Apps Agent tool (compact.ts). */
  again?: string[]
  /** The one continuation Apps Agent sent when a turn was ending with the build not working (continue.ts). */
  continued?: { at: string; why: string }
  /** The other reasons a continuation was sent for (continue.ts: `agree:<plan time>`, `verdict`), each once. */
  continuedFor?: string[]
  /** Folders found linked into the profile at a turn's end that the install gate did not let in (mode.ts). */
  outside?: { at: string; dir: string; /** It came in while a call of the session's own ran, and was turned off. */ off?: boolean }[]
  /** The words of the user's own messages that could name a package or an address (recorder.ts, namedIn). The install gate lets a remote source in only when the user named it. */
  named?: string[]
  /** What the user typed, message by message, capped (recorder.ts): the plan's examples quote it (\`from\`), and the plan says which of its sentences no example shows. */
  asked?: string[]
  /** What the agent said was wrong with Apps Agent itself or the machine it ran on, each recorded with apps_problem: for whoever maintains Apps Agent, since nobody watches an unattended build. */
  problems?: { at: string; what: string; tool?: string; stopped?: boolean }[]
  /** The user's verdict, recorded with apps_verdict. */
  verdict?: { at: string; outcome: 'kept' | 'changed' | 'reverted' | 'abandoned'; rating?: number; note?: string }
}

/** The files a patch (apply_patch's `input`) adds, changes, deletes or moves to. */
export const patchFiles = (input: unknown): string[] => typeof input === 'string' ? [...input.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map(m => m[1]!.trim()) : []

/** One bundle of a plan: its folder and package name, what it is to the build, and whether it is built in this session or reused as built (from the library, or already installed). */
export interface ProtectedWrite {
  operation: string
  resource: string
  preview: string[]
  approval: string
}

export interface PlanBundle {
  /** A separate host decision is required for each execution of these operations. */
  protectedWrites?: ProtectedWrite[]
  name: string
  role: 'connector' | 'app' | 'plugin'
  build: boolean
  kind?: string
  /** What was found out about the outside service before the plan was shown. A connector to build has one. */
  brief?: Brief
  /** What the user must provide for this bundle: keys, accounts, sample data. A setting's name, never a value. */
  needs?: string[]
  /** The screen the app puts on the Apps page, as the user agreed to it. An app to build has one. */
  screen?: ScreenContract
}

/** What a control on an app's screen is, as a check works it: the kinds screen.ts can drive. */
export const CONTROL_KINDS = ['field', 'list', 'checkbox', 'file', 'button'] as const
export type ControlKind = typeof CONTROL_KINDS[number]

/** One control of an app's screen: the label the user reads, and the kind it is. */
export interface ScreenControl {
  /** Its label, or for a button the words on it, as the screen shows them. */
  label: string
  kind: ControlKind
  /** For a list: the options it offers, in the words the screen shows. */
  options?: string[]
  /** For a file: the user gives one or more files, and each one chosen is added to those already there. */
  multiple?: boolean
}

/**
 * What an app's screen holds, agreed with the user before it is built: the controls, by label and
 * kind, and the wording the screen itself puts on the page. The evaluator writes its journeys
 * against this, so a journey names a control the app really has, worked the way its kind is worked;
 * and a trial of the app checks the screen against it, so a screen that drops a control fails
 * before any journey runs.
 */
export interface ScreenContract {
  controls: ScreenControl[]
  /** The wording the screen puts on the page itself: counts, headings, messages a check can expect. */
  shows: string[]
}

/** The research behind a connector, in a fixed form, so the user agrees to a plan that says what the service can do and what it costs them. */
export interface Brief {
  /** The service, and the operations of it this build needs. */
  service: string
  /** How a call is authenticated: the method and the setting that holds the credential, never a value. */
  auth: string
  /** The limits that shape the build: rate, page size, quota. */
  limits?: string
  /** What the service calls back, and how such a call is verified. */
  webhook?: string
  /** What a stand-in for the service must answer, taken from the sources. Given when a trial cannot reach the real service. */
  standIn?: string
  /** The address of the service's own machine-readable description (an OpenAPI document, a Google discovery document, a GraphQL schema), which trials hold requests to (spec.ts); or "None found:" and where it was looked for. */
  spec?: string
  /** Additional published descriptions and documented routes, by the setting for each host. */
  surfaces?: { setting: string; spec?: string; routes: string[] }[]
  /** What was read, and which parts of the brief each one told. */
  sources: BriefSource[]
}

/** The parts of a brief a source can stand behind. */
export const BRIEF_PARTS = ['service', 'auth', 'limits', 'webhook', 'stand_in'] as const
export type BriefPart = typeof BRIEF_PARTS[number]
/** A page or entry read for a brief; or, as `at: "request"`, the user's own words (`quote`) about a service of theirs no page describes. */
export interface BriefSource { at: string; covers: BriefPart[]; quote?: string }

export interface Plan {
  at: string
  summary?: string
  /** The bundles of the build; the checklist (plan.ts) has its stages for each. */
  bundles?: PlanBundle[]
  /** What the user must provide: keys, accounts, sample files. */
  needs?: string[]
  /** Apps Agent recorded that the user agreed. It is Apps Agent's word for what they said; apps_plan takes it only after a turn the user had since the plan last changed. */
  approved?: boolean
  /** When what the plan says last changed (its summary, bundles, needs or examples), as against `at`, which the user's agreement also moves. */
  changedAt?: string
  /** The version (its `changedAt`) sent back to the agent for values to check, so never shown to the user (unclearExamples in plan.ts). A plan is sent back once. */
  askedBack?: string
  /** `sent`: the values the outside service must receive when the example runs, word for word; a trial that cites the example checks them against the stand-in's log of requests. */
  examples: { id: string; owner?: string; retry?: { failure: string; button: string; recovery: string; setting?: string }; input: string; expect: string; sent?: string[]; /** The words of the user's request this example shows, quoted as they wrote them. */ from?: string }[]
  /** The number the next example gets: ids are never reused, so a trial cannot cite a replaced example. */
  next: number
}

export function runsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(appsHome(env), 'runs')
}

const safeId = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, '_')
export const runDir = (sessionId: string, root = runsRoot()) => join(root, safeId(sessionId))

export function emptyRecord(sessionId: string, preset: string, now = new Date().toISOString()): RunRecord {
  return { version: 1, sessionId, preset, startedAt: now, updatedAt: now, turns: 0, tools: [], files: [], installs: [], checks: [], trials: [] }
}

export type TrialEntry = RunRecord['trials'][number]

/** What a trial checked, as the install gate compares it with other trials of the folder. Only a trial that ran a task (kind task, or a mode or app trial given one) has an answer to check, and a blank text checks nothing. */
export function trialBar(kind: string, args: { require_tools?: string[]; forbid_tools?: string[]; expect_tool?: string; expect_text?: string; expect_error?: string; task?: string }): Pick<TrialEntry, 'requireTools' | 'forbidTools' | 'expectTool' | 'expectText'> {
  return {
    ...(args.require_tools?.length ? { requireTools: args.require_tools } : {}),
    ...(args.forbid_tools?.length ? { forbidTools: args.forbid_tools } : {}),
    ...(args.expect_tool ? { expectTool: args.expect_tool } : {}),
    ...((kind === 'task' || ((kind === 'mode' || kind === 'app') && args.task?.trim())) && (args.expect_text?.trim() || args.expect_error?.trim()) ? { expectText: true } : {}),
  }
}

/**
 * Every trial of this process, by session, kept in memory as well as in run.json. The
 * install gate reads this copy: the run folder is on disk where the agent's shell can
 * reach it.
 */
export const trialLedger = new Map<string, TrialEntry[]>()

/** The plan of each session of this process, kept in memory for the same reason as the trials. */
export const planLedger = new Map<string, Plan>()

export function noteTrial(sessionId: string, entry: TrialEntry): void {
  const list = trialLedger.get(sessionId) ?? []
  list.push(entry)
  trialLedger.set(sessionId, list)
}

/** After a restart the ledger starts from what run.json holds, so the first trial since does not stand for them all. Call it before noteTrial. */
export async function seedTrials(sessionId: string, root = runsRoot()): Promise<void> {
  if (trialLedger.has(sessionId)) return
  const past = (await readRecord(sessionId, root))?.trials ?? []
  if (!trialLedger.has(sessionId)) trialLedger.set(sessionId, [...past])
}

/** What the install gate trusts: this process's ledger, else run.json (after a restart). */
export async function gateRecord(sessionId: string, preset: string, root = runsRoot()): Promise<RunRecord> {
  const noted = trialLedger.get(sessionId)
  const onDisk = await readRecord(sessionId, root)
  const plan = planLedger.get(sessionId) ?? onDisk?.plan
  return { ...(onDisk ?? emptyRecord(sessionId, preset)), trials: noted ? [...noted] : onDisk?.trials ?? [], ...(plan ? { plan } : {}) }
}

export async function readRecord(sessionId: string, root = runsRoot()): Promise<RunRecord | undefined> {
  try {
    return JSON.parse(await readFile(join(runDir(sessionId, root), 'run.json'), 'utf8'))
  } catch {
    // A library entry may name the session by its id alone, as dsh shows it, without the folder's prefix.
    if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(sessionId)) return readRecord(`session-${sessionId}`, root)
    return undefined
  }
}

/** Write a JSON file atomically (temp file, then rename), redacting credential-looking strings. */
export async function writeJson(path: string, value: unknown, secrets: readonly string[] = []): Promise<void> {
  const text = redact(`${JSON.stringify(value, null, 2)}\n`, secrets)
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(tmp, text)
  await rename(tmp, path)
}

/**
 * Serialize updates per session so concurrent events never interleave a read and a write. The queues
 * are the process's, not this module's: dsh can hold two copies of this module at once (a reload
 * after the plugin's files change), and two queues would let one write overwrite another.
 */
const QUEUES = Symbol.for('dsh-apps.run-record-queues')
const queues: Map<string, Promise<unknown>> = ((globalThis as Record<symbol, unknown>)[QUEUES] ??= new Map<string, Promise<unknown>>()) as Map<string, Promise<unknown>>
export function updateRecord(sessionId: string, preset: string, change: (r: RunRecord) => void, root = runsRoot()): Promise<RunRecord> {
  const previous = queues.get(sessionId) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(async () => {
    const dir = runDir(sessionId, root)
    await mkdir(dir, { recursive: true })
    const record = (await readRecord(sessionId, root)) ?? emptyRecord(sessionId, preset)
    change(record)
    record.updatedAt = new Date().toISOString()
    await writeJson(join(dir, 'run.json'), record)
    return record
  })
  queues.set(sessionId, next)
  void next.finally(() => { if (queues.get(sessionId) === next) queues.delete(sessionId) })
  return next
}

/** The next free numbered entry (1, 2, ...) in a run's sub-folder. */
export async function nextEntry(sessionId: string, sub: 'checks' | 'trials', root = runsRoot()): Promise<{ dir: string; n: number }> {
  const dir = join(runDir(sessionId, root), sub)
  await mkdir(dir, { recursive: true })
  const taken = (await readdir(dir)).map(f => parseInt(f, 10)).filter(Number.isFinite)
  return { dir, n: taken.length ? Math.max(...taken) + 1 : 1 }
}
