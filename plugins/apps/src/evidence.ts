/**
 * What counts as proof, read from what the host wrote and never from what an agent says.
 *
 * - A broken twin counts only when the record shows it was the same trial (matching full inputs),
 *   run after it, and failed on a line that checks the behaviour: not on a load failure, a failed check, a timeout or a rate limit
 *   (twinProblem). The host's own broken copy (rerun.ts), noted on the passing trial, stands in
 *   its place. The checklist's twin item (plan.ts) and library reuse both go by it.
 * - An entry's `evidence` is held to the run record it names (verifyEvidence): the passing
 *   trial and its twin must be in that record, on the fingerprints the entry gives. A record
 *   that is not on this machine proves nothing here, so such a bundle needs a trial. An entry
 *   that says `proven_against: real` is held to a passing trial that called the service.
 * - Each passing trial also leaves a receipt, by fingerprint, outside the session's folder
 *   (writeReceipt): what was asked, what passed, on which dsh.
 * - A passing trial counts only when it asks what earlier trials of its folder asked
 *   (droppedChecks). The install gate and the checklist both go by it, so an example the
 *   checklist ticks is one the gate takes.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { hasApproval } from './approval-check.js'
import { fingerprintProblem } from './fingerprint.js'
import { appsHome } from './runtime.js'
import { readRecord, runsRoot, writeJson, type KillCount, type RunRecord, type TrialEntry } from './runs.js'

/** One item of an entry's `evidence`, as the entry gives it. */
export interface Proof { session: string; trial: number; fingerprint: string; twin?: { trial: number; fingerprint: string }; /** `broken_copy: host`: the host broke the bundle itself and the trial failed on the copy (rerun.ts). */ hostCopy?: boolean; /** The entry's `proven_against`, when it gives one. */ against?: string }

/** What a record shows a fingerprint was proven against: the real service when a passing trial of it called the service with the user's credential, else a stand-in. */
export const provenAgainst = (record: Pick<RunRecord, 'trials'>, fingerprint: string): 'real' | 'stand-in' =>
  record.trials.some(t => t.ok && t.fingerprint === fingerprint && Boolean(t.real?.length)) ? 'real' : 'stand-in'

/** A trial's number: the name of its folder under the run's `trials/`. A trial stopped by a failing check has none. */
export const trialNumber = (t: Pick<TrialEntry, 'folder'>): number | undefined => { const m = /[\\/]trials[\\/](\d+)[\\/]?$/.exec(t.folder ?? ''); return m ? Number(m[1]) : undefined }

const folderName = (dir: string) => basename(dir.replace(/[\\/]+$/, ''))
const isTwinOf = (twin: string, dir: string) => folderName(twin) === `${folderName(dir)}-twin`

const opensMode = (t: { kind?: string }) => t.kind === 'mode' || t.kind === 'app'
/** A trial that ran a task: kind task, or a mode or app trial given one (it notes the tools that returned). */
const ranTask = (t: Pick<TrialEntry, 'kind' | 'toolsReturned'>) => t.kind === 'task' || (opensMode(t) && Boolean(t.toolsReturned))

/**
 * What a trial left out that other trials of its folder asked: an agent must not drop a required
 * tool, a forbidden one, expect_tool or a connector beside it until the trial passes, nor stop
 * checking the answer. `trials` are the trials of the same folder. Empty when it dropped nothing.
 *
 * - A connector a trial ran beside (`with`) stays part of what is tried. A folder that was not there to read, as a
 *   mistyped one is not, was never part of it.
 * - A mode trial is held to the require_tools and forbid_tools mode trials asked.
 * - A trial that ran a task is held to the expect_tool and expect_text such trials asked. Any
 *   expect_text will do: its value belongs to the trial's task. A check asked by a trial that was
 *   given acceptance examples belongs to those examples: a trial given other examples, and none of
 *   those, is not held to it (the chat example of an app is not shown by the tool its form calls).
 * - A verifier run asks what the plan asks, with a tool and expected values for every example: it drops nothing.
 *
 * `forExamples`: whether `t` counts for the examples it shows, not for the install. The host writes an
 * evaluator's journeys, which cannot ask for a mode's tools, so there they are not held to them.
 */
export function droppedChecks(t: TrialEntry, trials: readonly TrialEntry[], forExamples = false): string[] {
  if (t.verifier) return []
  const mine = new Set(t.examples ?? [])
  // Whether what trial `a` asked of the answer binds `t`: not when both name examples and share none.
  const binds = (a: TrialEntry) => !a.examples?.length || !mine.size || a.examples.some(id => mine.has(id))
  const modeTrials = trials.filter(opensMode)
  const withAsked = new Set(trials.flatMap(x => (x.with ?? []).filter(w => fingerprintProblem(w.fingerprint) !== `${w.dir} cannot be read`).map(w => resolve(w.dir))))
  const require = new Set(modeTrials.flatMap(x => x.requireTools ?? [])), forbid = new Set(modeTrials.flatMap(x => x.forbidTools ?? []))
  const expect = new Set(trials.flatMap(x => ranTask(x) && x.expectTool && binds(x) ? [x.expectTool] : []))
  const textAsked = trials.some(x => x.expectText && binds(x))
  return [
    ...[...withAsked].filter(d => !(t.with ?? []).some(w => resolve(w.dir) === d)).map(d => `the bundle ${d} in \`with\``),
    ...(opensMode(t) && !(forExamples && (t.evaluator || t.journey)) ? [
      ...[...require].filter(x => !(t.requireTools ?? []).includes(x)).map(x => `required tool ${x}`),
      ...[...forbid].filter(x => !(t.forbidTools ?? []).includes(x)).map(x => `forbidden tool ${x}`),
    ] : []),
    ...(ranTask(t) ? [
      ...(expect.size && !(t.expectTool && expect.has(t.expectTool)) ? [`expect_tool ${[...expect].join(' or ')}`] : []),
      ...(textAsked && !t.expectText ? ['expect_text (a value the named tool or final answer must contain)'] : []),
    ] : []),
  ]
}

// Compare the actual arguments, including settings and files, before the recorder
// shortens or redacts them. Only the bundle folder itself changes for a twin.
export function trialKey(args: object, kind: string, withBundles: TrialEntry['with'], files: Record<string, string | Uint8Array> = {}): string {
  const inputs = Object.entries(args).filter(([name]) => name !== 'dir')
  const encoded = JSON.stringify({ inputs: Object.fromEntries(inputs), kind, withBundles, files }, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
  return createHash('sha256').update(encoded).digest('hex')
}

/** The lines of a failed trial that say a check of the behaviour failed. */
const ASSERTION = /expected text in (?:the tool's result(?: or the answer)?|the answer): NO|returned a result: NO|^expected error from \S+: NO|^✗ screen:|required tools NOT offered|forbidden tools offered|✗ service/m
/** A failure that says nothing about the behaviour, in the host's own lines: a screen step or an answer may hold any of these words. */
const NOT_THE_BEHAVIOUR = /^(?:plugin loaded: NO|apps_check fails|trial could not run|not trialled)|^(?:problem|provider error|shutdown): (?!the screen failed at).*(?:did not finish|rate limit|could not run|not trialled)|^whose fault: .*rate limit ended/im

/** Why a failed trial of a broken twin does not count against a passing trial, or undefined when it does. */
export function twinProblem(_record: Pick<RunRecord, 'tools'>, pass: TrialEntry, twin: TrialEntry): string | undefined {
  if (!isTwinOf(twin.dir, pass.dir)) return `its folder is not ${folderName(pass.dir)}-twin`
  if (twin.ok) return 'it passed, so the trial cannot tell a working bundle from a broken one'
  if (!twin.fingerprint) return 'it never ran (it was stopped before the trial began)'
  if (twin.fingerprint === pass.fingerprint) return 'the twin has the same fingerprint as the passing bundle'
  if (twin.at < pass.at) return 'it ran before the passing trial, so it was not that trial that it failed'
  const why = twin.why ?? ''
  if (NOT_THE_BEHAVIOUR.test(why)) return 'it failed to load, failed a check, timed out or hit a rate limit, which says nothing about the behaviour'
  if (!ASSERTION.test(why)) return 'it did not fail on a line that checks the behaviour (expect_tool, expect_text, a screen step, the service\'s log)'
  if (!pass.trialKey || !twin.trialKey) return 'the record lacks complete trial inputs. Run both trials again'
  if (pass.kind !== twin.kind || pass.trialKey !== twin.trialKey) return 'it was not the same trial: the kind or inputs differ'
  return undefined
}

/** Why an evidence item does not stand on this machine, or undefined when the record it names bears it out. */
export async function verifyEvidence(proof: Proof, runs = runsRoot()): Promise<string | undefined> {
  const record = await readRecord(proof.session, runs)
  if (!record) return `its evidence is not on this machine (no run record of ${proof.session})`
  const find = (n: number) => record.trials.find(t => trialNumber(t) === n)
  const pass = find(proof.trial)
  if (!pass) return `the record of ${proof.session} has no trial ${proof.trial}`
  if (!pass.ok) return `trial ${proof.trial} of ${proof.session} did not pass`
  if (pass.fingerprint !== proof.fingerprint) return `trial ${proof.trial} of ${proof.session} was of another fingerprint (${pass.fingerprint ?? 'none'})`
  const protectedApp = record.plan?.bundles?.find(b => b.name === basename(pass.dir) && b.protectedWrites?.length)
  if (protectedApp && !hasApproval(protectedApp, pass)) return 'the trial lacks current host authorization checks for its protected writes'
  if (proof.against === 'real' && provenAgainst(record, proof.fingerprint) !== 'real') return `its entry says it was proven against the real service, and the record of ${proof.session} shows no passing trial of this fingerprint that called it`
  if (proof.hostCopy) return pass.copies?.caught ? undefined : `its evidence says the host's broken copy failed trial ${proof.trial}, and the record of ${proof.session} shows no such copy`
  if (!proof.twin) return 'its evidence names no broken twin'
  const twin = find(proof.twin.trial)
  if (!twin) return `the record of ${proof.session} has no trial ${proof.twin.trial} (the twin)`
  if (twin.fingerprint !== proof.twin.fingerprint) return `the twin trial ${proof.twin.trial} was of another fingerprint (${twin.fingerprint ?? 'none'})`
  const wrong = twinProblem(record, pass, twin)
  return wrong ? `the twin trial ${proof.twin.trial} does not count: ${wrong}` : undefined
}

const receiptsRoot = (env: NodeJS.ProcessEnv = process.env) => join(appsHome(env), 'receipts')

/** What a receipt keeps of one passing trial. Settings are kept by name, never by value. */
export interface Receipt {
  session: string
  trial?: number
  at: string
  dsh?: string
  kind?: string
  task?: string
  expectTool?: string
  expectText?: string
  requireTools?: string[]
  forbidTools?: string[]
  examples?: string[]
  settings?: string[]
  real?: string[]
  with?: { dir: string; fingerprint: string }[]
  toolsReturned?: string[]
  /** For a trial that had to pass more than once: how many runs, and how many passed. */
  passes?: { of: number; passed: number; unclear?: number }
  /** For a verifier run: how many of its specs passed and properties held. */
  verifier?: { specs: number; passed: number; properties: number; held: number; kills?: KillCount }
  /** For an evaluator run: how many of the journeys written from the plan the app's screen answered. */
  evaluator?: { journeys: number; passed: number; kills?: KillCount }
}

export async function readReceipts(fingerprint: string, root = receiptsRoot()): Promise<Receipt[]> {
  try { const v = JSON.parse(await readFile(join(root, `${fingerprint}.json`), 'utf8')) as { trials?: Receipt[] }; return Array.isArray(v.trials) ? v.trials : [] } catch { return [] }
}

/** Keep a passing trial's receipt under its bundle's fingerprint. Never a reason for a trial to fail. */
export async function writeReceipt(fingerprint: string, receipt: Receipt, root = receiptsRoot()): Promise<void> {
  try {
    await mkdir(root, { recursive: true })
    await writeJson(join(root, `${fingerprint}.json`), { fingerprint, trials: [...await readReceipts(fingerprint, root), receipt] })
  } catch { /* the run record still holds the trial */ }
}
