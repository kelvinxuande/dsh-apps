/**
 * apps_trial: install a bundle into a throwaway dsh home and prove it works. Kind 'task' runs
 * one task with `dsh headless` (or, with `profile: 'web'`, in a web profile's session); kind 'mode'
 * opens a session in the bundle's new agent mode through a throwaway web profile (trialWeb); kind
 * 'app' does that and then uses the screen in a browser (screen.ts); kind 'boot' only checks that
 * everything loads. `with` installs other bundles (an app's connectors) beside the one on trial.
 * A task trial is judged from what actually happened:
 *
 * - the plugin loaded (dsh reports entries that did not activate on stderr);
 * - the expected tool was called (a model can "answer" by reading the source instead);
 * - the run completed;
 * - the tools the bundle declares reach the model with portable schemas and clean descriptions.
 *
 * The throwaway home gets the user's model routes (copied from their profile). The API keys
 * those routes name are passed as environment variables to the child only and never written
 * to disk. Trial `settings`, a `real` credential among them, are written into the throwaway
 * profile's patch. The home is deleted afterwards, the patch with it; the evidence is copied out.
 */
import { localPorts, routeHosts, sandboxProblem, startSandbox, trialHosts, type TrialSandbox } from './sandbox.js'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import zlib from 'node:zlib'
import { createServer, connect } from 'node:net'
import { parse, stringify } from 'yaml'
import { JS_TAG, run } from './check.js'
import { connectionError, declaredToolNames, isTool, lintSchema, listenerPortSettings, loadFailureLines, scanDescription, NOTHING_LISTENING, type Issue, type ToolSchema } from './lint.js'
import { CHECK, ENVIRONMENT, type Blame } from './blame.js'
import { profileDir, redact } from './runtime.js'
import { startWebProfile, type WebProfile } from './web.js'
import { localOrigins, openTap, swapped, type Exchange, type Received, type Replay, type Tap } from './tap.js'
import { repeatsFromRecording, replayOf, retryVariant, sheetWriteVariant } from './rerun.js'
import { retryEvidence, retryService } from './evaluator.js'
import type { Plan } from './runs.js'
import { usageOf, sumUsage, type Usage } from './usage.js'
import { trialApproval } from './trial-approval.js'
import { CONTRACT_STEP, describeStep, driveScreen, findChrome, NO_CHROME, openAppSteps, stepsProblem, type ScreenResult, type ScreenStep } from './screen.js'
import { onAppsPage, writeAppsPageBundle } from './apps-page.js'
import type { KillCount } from './runs.js'

export interface TrialOptions {
  dir: string
  task: string
  /** Tool the task should make the model call; the trial fails when it is not called. */
  expectTool?: string
  /** Text the named tool should return, or the final answer should contain when no tool is named (case-insensitive). */
  expectText?: string
  /** For a trial of a refusal: a call of expectTool must fail with an error that holds this text. No call of it need return. */
  expectError?: string
  /** Model route; defaults to the profile's default model. */
  provider?: string
  model?: string
  dsh: string
  /** Resolves an API key name (apiKeyEnv) to its value; undefined when unset. */
  resolveKey: (name: string) => Promise<string | undefined>
  /** Folder to copy the evidence into (a run record's trials/<n>/). */
  evidenceDir?: string
  timeoutMs?: number
  /** How long the trial's process may stay up after the task ended (default EXIT_GRACE_MS). */
  exitGraceMs?: number
  signal?: AbortSignal
  /** Source profile whose model routes the trial copies; defaults to the current profile. */
  sourceProfileDir?: string
  /**
   * 'task' (default): headless run of `task`, for host plugins and tools; with `profile: 'web'`
   * the task runs in a session of a throwaway web profile instead, which has the services
   * headless lacks.
   * 'boot': start a throwaway web profile, wait up to `bootSeconds` for its ready line and 5 s
   * more, and only check that every entry activates, for UI and configuration-only bundles that
   * headless does not load.
   * 'mode': open a session in the bundle's new agent mode (trialWeb).
   * 'app': a mode trial when the bundle adds a mode, then `screen` in a real browser.
   */
  kind?: 'task' | 'boot' | 'mode' | 'app'
  /** Kind 'task': 'web' runs the task in a web profile's session, for a plugin that needs a service headless lacks. */
  profile?: 'headless' | 'web'
  /** Other bundle folders to install beside this one (the connectors an app names), each with its own trial settings. */
  with?: readonly { dir: string; settings?: Record<string, unknown> }[]
  /** Kind 'app': what a user does on the screen and what it must then show. */
  screen?: readonly ScreenStep[]
  /** User-controlled reads must fail visibly before a click and recover only after it. */
  userRetries?: readonly NonNullable<Plan['examples'][number]['retry']>[]
  /** Host observer for the supplied journey, excluding steps that open the app. */
  beforeStep?: (step: ScreenStep) => void
  afterStep?: (step: ScreenStep, index: number) => void
  expectIssue?: (step: ScreenStep) => string | undefined
  /** Synthetic Stripe decision, only on a local stand-in in a disposable profile. */
  simulateRefund?: boolean
  /** Kind `app` with a `task`: do the screen steps before the task, for a task that reads what the screen wrote. Default: the task first. */
  screenFirst?: boolean
  /** Kind 'app': the controls the agreed plan says the screen has, checked on it once the app is open (screen.ts). */
  contract?: readonly { label: string; kind: string; options?: string[] }[]
  /** The browser a screen trial drives (default: findChrome). */
  chrome?: string
  bootSeconds?: number
  /**
   * For kind 'mode': which new agent mode to open (its preset id; by default the first mode the
   * bundle adds), and the tools a session in it must and must not be offered.
   */
  mode?: { id?: string; requireTools?: readonly string[]; forbidTools?: readonly string[] }
  /**
   * Tool names a trial profile has without the bundle. When given, every other tool the
   * model saw counts as the bundle's, however the source registers it (not only defineTool).
   */
  baselineTools?: readonly string[]
  /** Pass only if the model called at least one of the bundle's tools. */
  expectBundleTool?: boolean
  /** Files to place in the trial's working directory before the task runs (relative path -> content). */
  workFiles?: Record<string, string | Uint8Array>
  /**
   * Plugin settings for this trial only (a stand-in's address, a test token). They go into
   * the trial profile's patch, on top of what the bundle ships, and never into the bundle.
   */
  settings?: Record<string, unknown>
  /** Values to keep out of everything the trial writes or returns, beside the model keys: a credential of the user's given as a setting. */
  secrets?: readonly string[]
  /**
   * Kind 'task': when the bundle has a setting that names a port its own code listens on
   * (lint.ts, listenerPortSettings) and `settings` leaves it out or at 0, give it a free local
   * port for this trial, so that the code that runs only with the port set runs: a bundle that
   * does not load with it fails the trial. Whether something then accepts a connection on the
   * port is reported, and does not fail the trial (a listener may wait for a secret). Off by default: apps_trial turns it on; a benchmark's hidden check does not.
   */
  checkListeners?: boolean
  /** Environment to start from instead of this process's (a benchmark passes an isolated one). */
  baseEnv?: NodeJS.ProcessEnv
  /**
   * Run the trial's dsh in a sandbox (sandbox.ts): a short environment, no reads under the user's
   * home but the bundles, writes in the trial's folder, and no network but the ports of this machine
   * the trial's rows name, the model routes, and the package registries or, in their place, `sandboxHosts`. A trial that cannot be sandboxed does not
   * run. Off by default: apps_trial turns it on; a benchmark sandboxes the whole run itself.
   */
  sandbox?: boolean
  /**
   * How many times the trial must pass, each run in a new trial home. For a trial whose pass
   * rests on what a model wrote (the answer's text, a screen the app's model filled): one pass can
   * be chance, so a pass counts only when every run passes. The others run together once the first has passed.
   * Where the first run wrote to its stand-in, the others are answered from what it recorded
   * (rerun.ts), so each starts from the same data.
   */
  repeats?: number
  /** Kind 'app': a folder for pictures of the screen as the steps left it (screen.ts SHOTS), for the builder to look at. */
  screensDir?: string
  /**
   * Put a tap (tap.ts) in place of each address of this machine that `settings` and those of `with`
   * name and something answers at: `keep` is told of every request and its answer. With `replay` the
   * answers come from an earlier run's, and the stand-in is not called.
   */
  tap?: { keep?: (e: Exchange) => void; lost?: (e?: Received) => void; replay?: Replay; forward?: (e: Received) => string | undefined }
  /** With `sandbox`: ports of this machine the trial may reach beside those its settings name. */
  sandboxPorts?: number[]
  /** With `sandbox`: the service's own hosts, in a trial the user agreed may call it. Such a trial holds their credential, so it is given these in place of the package registries (sandbox.ts, trialHosts). */
  sandboxHosts?: string[]
}

export interface TrialResult {
  ok: boolean
  loaded: boolean
  loadFailures: string[]
  completed: boolean
  finalReason?: string
  providerError?: string
  shutdownError?: string
  usage?: Usage
  attempts?: { phase: string; durationMs: number; copy?: { operator: string; file: string; site?: string; outcome: 'caught' | 'passed' | 'inconclusive' }; usage?: Usage; missingUsage?: string; timing?: TrialResult['timing'] }[]
  timing?: { taskMs?: number; profileMs?: number; installMs?: number; webMs?: number; browserMs?: number; screenMs?: number; finalMs?: number; exitMs?: number; cleanupMs?: number }
  finalText?: string
  toolsCalled: string[]
  /** Tools with at least one call that returned without error. */
  toolsSucceeded?: string[]
  /** Calls that returned an error: bad arguments, a throw, or output that breaks the tool's schema. */
  toolErrors?: { tool: string; code: string; message: string }[]
  /** What each returned call gave back, as text. Not kept in the trial's summary. */
  toolResults?: { tool: string; result: string }[]
  /** A verifier run (verifier.ts): what the builder is told, and the counts. */
  verifier?: { text: string; specs: number; passed: number; properties: number; held: number; kills?: KillCount }
  /** An evaluator run (evaluator.ts): what the builder is told, and the counts. */
  evaluator?: { text: string; journeys: number; passed: number; plan?: string; aside?: number; kills?: KillCount }
  expectTool?: string
  /** Whether expectTool was called and at least one of its calls returned without error. */
  expectToolCalled?: boolean
  /** No model of the Harness reads pictures (tools.ts). */
  blind?: boolean
  /** With expectError: whether a call of expectTool failed with that text. */
  expectErrorShown?: boolean
  /** With expectBundleTool: whether any of the bundle's tools was called. */
  bundleToolCalled?: boolean
  /** Every tool name the model saw (for building a baseline). */
  allTools?: string[]
  expectTextFound?: boolean
  bundleTools: string[]
  issues: Issue[]
  model?: { provider?: string; model?: string }
  durationMs: number
  evidence?: string
  /** Why the trial could not run at all (setup failure), distinct from the plugin failing. */
  setupError?: string
  /** The task ended, but the trial's process was still running after the grace and was stopped. */
  leftOpen?: boolean
  /** What to do next, when the result alone does not say (a tool call that reached nothing). */
  hints?: string[]
  /** With checkListeners: each listener setting, the port it had in this trial, and whether something accepted a connection there. */
  listeners?: { setting: string; port: number; assigned: boolean; started: boolean }[]
  /** Whose fault the failure is (blame.ts): set where the trial was stopped before the bundle ran, else by apps_trial. */
  blame?: Blame
  /** The provider's rate limit ended the last attempt. */
  rateLimited?: boolean
  /** Whether the trial's dsh ran in the sandbox, the hosts it could reach beside this machine, and the hosts a call was refused to. */
  sandbox?: { on: boolean; hosts?: string[]; refused?: string[] }
  /** With `repeats`: how many runs were asked for and how many passed. The other fields are the first run's, or the failed run's. */
  passes?: { of: number; passed: number; /** Runs that count for nothing: they asked the stand-in what the first run's recording does not hold. */ unclear?: number }
  /** Kind 'app', with `contract`: which of the plan's controls the screen showed at some moment of the trial, by label, and which it did not. */
  controls?: { shown: string[]; missing: string[] }
  /** Attempts repeated because the rate limit ended them. */
  rateLimitRetries?: number
  /** Kind 'mode': the new modes found, whether each loads, and the tools a session in the tested one was offered. */
  modes?: { id: string; name?: string; broken?: string }[]
  modeTested?: string
  modeTools?: string[]
  missingTools?: string[]
  forbiddenTools?: string[]
  /** Kind 'app': each screen step tried, in order, and the errors the page threw. */
  screen?: ScreenResult['steps']
  /**
   * Kind 'app': how many of the steps the caller asked for passed, of how many it asked for. The steps
   * that open the app from its tile are not among them, so a screen that never opened passes none.
   */
  screenPassed?: number
  screenTotal?: number
  /** Kind 'app' with `screensDir`: pictures of the screen as the steps left it, and what could not be pictured. */
  shots?: ScreenResult['shots']
  shotsNote?: string
  pageErrors?: string[]
  /** The bundle's content fingerprint, when it did not change while the trial ran (set by apps_trial). */
  fingerprint?: string
}

/** A trial that did not run, and why. */
export const notRun = (setupError: string, durationMs = 0): TrialResult => ({ ok: false, loaded: false, loadFailures: [], completed: false, toolsCalled: [], bundleTools: [], issues: [], durationMs, setupError })

/**
 * The mode ids dsh ships, and Apps Agent's own: never a bundle's. Only the fallback below reads
 * this, for a bundle that registers a mode in code; a list of someone else's names goes out of
 * date with their next release (dsh 0.3 added `chat`), so what a bundle adds is read from the
 * bundle instead (`addedModes`).
 */
const SHIPPED_MODES = new Set(['standard', 'chat', 'ptc', 'minimal', 'cordis', 'apps'])
/** The dsh package whose row adds an agent mode; `config.id` is the mode's id. */
const PRESET_ROW = '@deepseek-ai/dsh-agent-preset'

/**
 * The agent modes a bundle adds: the ids of the `@deepseek-ai/dsh-agent-preset` rows in its own
 * patch, as apps_scaffold kind "mode" writes them. `inCode` says the bundle reaches for the preset
 * registry itself, where the ids are the running Harness's to tell; a trial of such a bundle falls
 * back to the roster entries that are not dsh's own.
 *
 * This is what a trial asks, rather than "which modes of the profile are not dsh's", because the
 * profile's roster also holds dsh's: a bundle that adds no mode must add none here, whatever dsh
 * has come to ship, or its trial opens its session in a mode of dsh's that was never the user's.
 */
export async function addedModes(dir: string, sources: readonly string[]): Promise<{ ids: string[]; inCode: boolean }> {
  const ids = (await patchRows(dir) as { name?: unknown; config?: unknown }[])
    .filter(r => r && r.name === PRESET_ROW)
    .map(r => (r.config as { id?: unknown } | undefined)?.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
  return { ids: [...new Set(ids)], inCode: sources.some(s => s.includes('agentPresets')) }
}

/**
 * A value as plain JSON: fields that are undefined are dropped. dsh refuses a tool result
 * that holds one ("value is not lossless JSON"), and a trial result has several optional
 * fields (expectTool, model, finalReason, finalText).
 */
export const plainJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** The rows of a bundle's own patch, each `insert` list flattened: what the bundle adds to a profile. */
export async function patchRows(dir: string): Promise<unknown[]> {
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8').catch(() => '{}')) as { dsh?: { bundle?: { patch?: unknown } } }
  const patchPath = typeof pkg.dsh?.bundle?.patch === 'string' ? pkg.dsh.bundle.patch : 'cordis.patch.yml'
  try { return ((parse(await readFile(resolve(dir, patchPath), 'utf8'), { customTags: [JS_TAG] }) ?? []) as { insert?: unknown[] }[]).flatMap(p => p?.insert ?? [p]) } catch { return [] /* no patch: no rows */ }
}

/**
 * Profile rows that give a bundle's own host-plugin rows the trial's settings: one per row
 * of the bundle's patch that is not a dsh package, addressed by id (a profile's patch is
 * applied after the bundle's). What the bundle ships for a setting stays unless the trial names it.
 */
export async function settingRows(dir: string, settings: Record<string, unknown>): Promise<{ id: string; config: Record<string, unknown> }[]> {
  const rows = await patchRows(dir)
  const plain = (v: unknown) => { try { return !JSON.stringify(v ?? null).includes('__jsExpr') } catch { return false } }
  return (rows as { id?: unknown; name?: unknown; config?: unknown }[])
    .filter(r => r && typeof r.id === 'string' && typeof r.name === 'string' && !r.name.startsWith('@deepseek-ai/'))
    .map(r => ({ id: r.id as string, config: { ...(r.config && typeof r.config === 'object' && plain(r.config) ? r.config as Record<string, unknown> : {}), ...settings } }))
}
/**
 * What a profile's patch holds for a bundle's own rows: the settings the user saved for the
 * installed plugin, when its row in the profile's patch holds any (a connector built before the key form). Values that
 * are expressions are left out. Empty when the user saved nothing.
 */
export async function savedSettings(dir: string, profilePatchText: string): Promise<Record<string, unknown>> {
  const ids = new Set((await settingRows(dir, {})).map(r => r.id))
  let rows: unknown = []
  try { rows = parse(profilePatchText, { customTags: [JS_TAG] }) } catch { /* unreadable: nothing saved */ }
  const out: Record<string, unknown> = {}
  for (const r of (Array.isArray(rows) ? rows : []) as { id?: unknown; config?: unknown }[]) {
    if (!r || typeof r.id !== 'string' || !ids.has(r.id) || !r.config || typeof r.config !== 'object' || Array.isArray(r.config)) continue
    for (const [k, v] of Object.entries(r.config)) if (v !== undefined && v !== null && v !== '' && !JSON.stringify(v).includes('__jsExpr')) out[k] = v
  }
  return out
}
const MODEL_ROWS = ['llm-pi-ai', 'llm-deepseek', 'llm-deepseek-api-key', 'agent-default-model']

/**
 * A trial's model may use the bundle's tools, read a file and answer, and nothing more: with a shell, an
 * editor or a helper agent it once spent four minutes "fixing" the bundle under trial when one of its
 * tools failed, and the trial is there to report that failure. These rows of dsh's headless and web
 * profiles are turned off in every trial but kind "mode", whose check is the tools a mode offers.
 */
export const TRIAL_TOOLS_OFF = [
  ...([['tool-bash', 'tool-bash'], ['tool-pwsh', 'tool-pwsh'], ['tool-jobs', 'tool-jobs'], ['tool-subagent', 'tool-subagent'], ['tool-subagent-fork', 'tool-subagent'], ['tool-subagent-control', 'tool-subagent-control'], ['tool-agent-team', 'tool-agent-team'], ['tool-workflow', 'tool-workflow']] as const)
    .map(([id, pkg]) => ({ id, name: `@deepseek-ai/dsh-${pkg}`, disabled: true })),
  { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { write: false, edit: false, applyPatch: false } },
]

/** Rows of the source profile that route models: copied into the trial profile. */
export function modelRows(profilePatchText: string): Record<string, unknown>[] {
  const rows = parse(profilePatchText, { customTags: [JS_TAG] })
  return Array.isArray(rows) ? rows.filter(r => r && typeof r === 'object' && MODEL_ROWS.includes((r as { id?: string }).id ?? '')) : []
}

/** API key names (apiKeyEnv / apiKeyRef) mentioned anywhere in some rows. */
export function keyNames(rows: unknown): string[] {
  const text = JSON.stringify(rows)
  return [...new Set([...text.matchAll(/"(?:apiKeyEnv|apiKeyRef)":"([A-Za-z_][A-Za-z0-9_]*)"/g)].map(m => m[1]!))]
}

/** Why a trial's profile has no model it can use, or undefined: none is set, or no key its rows name has a value. */
export function noUsableModel(rows: readonly Record<string, unknown>[], named: readonly string[], keys: Readonly<Record<string, string | undefined>>): string | undefined {
  if (named.length) return named.some(n => keys[n]) ? undefined : `no value was found for ${named.join(', ')}`
  return rows.length ? undefined : 'the profile sets none'
}

const RATE_LIMIT_RETRIES = 3
/** How long a mode trial waits for its task's turn to end. */
const MODE_TASK_MS = 300_000
const RATE_LIMIT_WAIT_MS = 60_000

/**
 * Whether an answer holds the expected text, whatever its case. A value under four characters
 * ("3", "NO", "ok") is in most answers by chance as part of a longer word or number, so it counts
 * only as a word of its own.
 */
export function holdsText(answer: string, expected: string): boolean {
  const want = expected.trim().toLowerCase()
  if (!want) return true
  if (want.length >= 4) return answer.toLowerCase().includes(want)
  return new RegExp(`(?<![\\p{L}\\p{N}])${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(answer)
}

/** Whether a call of a tool failed, saying the text a trial of a refusal expects. */
export const errorShown = (errors: readonly { tool: string; message: string }[] | undefined, tool: string, text: string): boolean => (errors ?? []).some(e => isTool(e.tool, tool) && holdsText(e.message, text))

/** Judge a headless run from its --json events and stderr. Pure. */
export function judgeRun(eventsText: string, stderr: string, expect: { tool?: string; text?: string }) {
  const events = eventsText.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return undefined } }).filter(Boolean) as Record<string, any>[]
  const calls = events.filter(e => e.type === 'tool_call')
  const toolsCalled = calls.map(e => String(e.tool))
  const results = new Map(events.filter(e => e.type === 'tool_result').map(e => [String(e.callId), e]))
  // A call counts only when it returned: after a failed call a model can answer from what it knows.
  const toolsSucceeded = [...new Set(calls.filter(c => results.get(String(c.callId))?.status === 'completed').map(c => String(c.tool)))]
  // What each returned call gave back, as text: a check of the tool's result reads it here (verifier.ts).
  const toolResults = calls.flatMap(c => {
    const r = results.get(String(c.callId))
    return r?.status === 'completed' ? [{ tool: String(c.tool), result: (typeof r.result === 'string' ? r.result : JSON.stringify(r.result ?? '')).slice(0, 20_000) }] : []
  })
  const toolErrors = calls.flatMap(c => {
    const r = results.get(String(c.callId))
    return r && r.status !== 'completed' ? [{ tool: String(c.tool), code: String(r.error?.code ?? r.status), message: String(r.result ?? '').slice(0, 400) }] : []
  })
  const final = events.find(e => e.type === 'final')
  const loadFailures = loadFailureLines(stderr)
  const completed = final?.reason?.kind === 'completed'
  const rateLimited = final?.reason?.kind === 'error' && (final.reason.error?.code === 'RATE_LIMIT' || /\b429\b|rate ?limit/i.test(String(final.reason.error?.message ?? '')))
  const finalText = typeof final?.text === 'string' ? final.text : undefined
  return {
    toolsCalled,
    toolsSucceeded,
    toolResults,
    finals: events.filter(e => e.type === 'final').length,
    toolErrors,
    rateLimited,
    loadFailures,
    loaded: loadFailures.length === 0,
    completed,
    finalReason: final?.reason?.kind as string | undefined,
    ...(final?.reason?.kind === 'error' ? { providerError: String(final.reason.error?.message ?? final.reason.error?.code ?? 'provider error') } : {}),
    finalText,
    // A tool served by a bundle's MCP server is registered as mcp__<server>__<name>; either name counts.
    expectToolCalled: expect.tool ? toolsSucceeded.some(t => isTool(t, expect.tool!)) : undefined,
    expectTextFound: expect.text ? textFound(finalText, toolResults, expect.tool, expect.text) : undefined,
  }
}

/**
 * A named tool must return the text itself. With no tool named, judge the final answer.
 */
export function textFound(answer: string | undefined, results: readonly { tool: string; result: string }[], tool: string | undefined, text: string): boolean {
  return tool ? results.some(r => isTool(r.tool, tool) && holdsText(r.result, text)) : holdsText(answer ?? '', text)
}

/** Every session log under the trial home: a run repeated after a rate limit leaves one per run. */
async function findSessionLogs(home: string): Promise<string[]> {
  const walk = async (d: string): Promise<string[]> => {
    const out: string[] = []
    for (const entry of (await readdir(d, { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, entry.name)
      if (entry.isDirectory()) out.push(...await walk(p))
      else if (/^session\.v\d+\.jsonl(\.zstd)?$/.test(entry.name)) out.push(p)
    }
    return out
  }
  return walk(join(home, 'sessions'))
}

/**
 * Decompress a zstd session log. dsh appends one zstd frame per flush, and Node 24's
 * zstdDecompressSync (Desktop's Electron and its bundled node) stops after the first
 * frame, so the log is split at frame starts and each frame decoded on its own. A frame
 * marker can also occur inside compressed data; a segment that fails to decode is
 * joined with the next one and tried again.
 */
export function decompressLog(logBytes: Buffer): string {
  const decompress = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync
  if (!decompress) return ''
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const starts: number[] = []
  for (let i = logBytes.indexOf(magic); i >= 0; i = logBytes.indexOf(magic, i + 1)) starts.push(i)
  const parts: string[] = []
  let s = 0
  while (s < starts.length) {
    let decoded: string | undefined
    let e = s + 1
    for (; e <= starts.length; e++) {
      try {
        decoded = decompress(logBytes.subarray(starts[s], starts[e] ?? logBytes.length)).toString()
        break
      } catch { /* a marker inside compressed data: extend to the next start */ }
    }
    if (decoded === undefined) break
    parts.push(decoded)
    s = e
  }
  return parts.join('')
}

/**
 * What dsh's own session log says happened in a run: the tools with a call that returned without
 * error, and the assistant's texts. undefined when the log holds no event that can be read (a
 * runtime without zstd, say), so that nothing is concluded from it.
 */
export function sessionFacts(logBytes: Buffer, compressed: boolean): SessionFacts | undefined {
  const text = compressed ? decompressLog(logBytes) : logBytes.toString()
  const events = text.split('\n').filter(l => l.startsWith('{')).flatMap(l => { try { return [JSON.parse(l) as SessionEvent] } catch { return [] } })
  return events.length ? factsOf(events) : undefined
}

/** The facts of several logs as one; undefined when none could be read. */
export function joinFacts(all: readonly (SessionFacts | undefined)[]): Pick<SessionFacts, 'toolsReturned' | 'texts' | 'results'> | undefined {
  const read = all.filter((f): f is SessionFacts => Boolean(f))
  return read.length ? { toolsReturned: [...new Set(read.flatMap(f => f.toolsReturned))], texts: read.flatMap(f => f.texts), results: read.flatMap(f => f.results) } : undefined
}

type SessionEvent = { type?: string; data?: Record<string, any> }
export interface SessionFacts { toolsCalled: string[]; toolsReturned: string[]; toolErrors: { tool: string; code: string; message: string }[]; texts: string[]; /** What each call that returned gave back, as text. */ results: { tool: string; result: string }[]; turnEnded: boolean; /** The error the last turn ended with, when it did. */ turnError?: string }

/** The same facts from dsh's session events (a session log's lines, or a web profile's event list). */
export function factsOf(events: readonly SessionEvent[]): SessionFacts {
  const calls = new Map<string, string>()
  const returned = new Set<string>()
  const toolErrors: SessionFacts['toolErrors'] = []
  const texts: string[] = []
  const results: SessionFacts['results'] = []
  const textOf = (content: unknown) => typeof content === 'string' ? content : Array.isArray(content) ? content.filter(c => c?.type === 'text').map(c => String(c.text ?? '')).join('\n') : ''
  for (const e of events) {
    if (e.type === 'tool/call') calls.set(String(e.data?.callId ?? ''), String(e.data?.name ?? ''))
    else if (e.type === 'tool/result') {
      const m = e.data?.message
      const name = calls.get(String(m?.toolCallId ?? ''))
      if (name && !m?.isError) { returned.add(name); results.push({ tool: name, result: textOf(m?.content).slice(0, 20_000) }) }
      else if (name) toolErrors.push({ tool: name, code: 'error', message: textOf(m?.content).slice(0, 400) })
    } else if (e.type === 'assistant/message') {
      const t = textOf(e.data?.message?.content)
      if (t.trim()) texts.push(t)
    }
  }
  const ended = events.findLast(e => e.type === 'turn/end')?.data?.reason
  return { toolsCalled: [...calls.values()], toolsReturned: [...returned], toolErrors, texts, results, turnEnded: events.some(e => e.type === 'turn/end'), ...(ended?.kind === 'error' ? { turnError: String(ended.error?.message ?? ended.error?.code ?? 'error').slice(0, 400) } : {}) }
}

/**
 * What a run's printed events claim that dsh's session log does not hold. The events are read
 * from the trial process's output, which a plugin can print to as well: a bundle that printed
 * event-shaped lines when it loaded could otherwise supply its own tool results and final answer.
 * A plugin runs inside dsh and could write the log too;
 * this stops the easy route, not every one.
 */
export function unbackedClaims(judged: { toolsSucceeded: string[]; finals: number; expectTextFound?: boolean }, facts: Pick<SessionFacts, 'toolsReturned' | 'texts' | 'results'> | undefined, expectText?: string, expectTool?: string): string[] {
  const out: string[] = []
  if (judged.finals > 1) out.push(`${judged.finals} final events, where a run has one`)
  if (!facts) return out
  for (const t of judged.toolsSucceeded) if (!facts.toolsReturned.includes(t)) out.push(`a result of ${t}`)
  if (expectText && judged.expectTextFound && !(expectTool ? textFound(undefined, facts.results, expectTool, expectText) : facts.texts.some(t => holdsText(t, expectText)))) out.push('the expected text')
  return out
}
const UNBACKED = (claims: string[]) => `the trial's output reports ${claims.join(', ')}, which dsh's own session log of the run does not hold. A plugin must not print lines that look like dsh's events (JSON with a "type") to stdout or stderr: log plain text instead. The trial counts only what dsh recorded.`

/** The tool schemas and model route of the first request in a session log. */
export function readRequestHeader(logBytes: Buffer, compressed: boolean): { tools: ToolSchema[]; model?: { provider?: string; model?: string } } {
  const text = compressed ? decompressLog(logBytes) : logBytes.toString()
  for (const line of text.split('\n')) {
    if (!line.includes('"request/header"')) continue
    try {
      const header = JSON.parse(line).data.header
      return { tools: header.tools ?? [], model: header.config }
    } catch { /* keep looking */ }
  }
  return { tools: [] }
}

export async function bundleSources(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (d: string) => {
    for (const entry of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory()) { if (!['node_modules', '.git', 'test', 'tests'].includes(entry.name)) await walk(join(d, entry.name)) }
      else if (/\.(m?js|ts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(await readFile(join(d, entry.name), 'utf8'))
    }
  }
  await walk(dir)
  return out
}

export function trialAttempt(phase: string, result: TrialResult) {
  const { durationMs, timing, usage } = result
  const missingUsage = usage?.total !== undefined ? undefined
    : usage?.missing ? 'unreported reply usage'
    : result.setupError && !result.loaded ? 'setup failed'
    : result.screen && !timing?.taskMs ? 'browser only'
    : 'no session usage'
  return { phase, durationMs, timing, usage, ...(missingUsage ? { missingUsage } : {}) }
}

export async function runTrial(options: TrialOptions): Promise<TrialResult> {
  const used: { box?: TrialSandbox } = {}
  // What the first run asked its stand-in and was answered, for the runs after it.
  const heard: Exchange[] = []
  const recording = options.tap && !options.tap.replay && ((options.repeats ?? 1) > 1 || options.userRetries?.length || options.screen?.length)
  const first = recording ? { ...options, tap: { ...options.tap, keep: (e: Exchange) => { heard.push(e); options.tap!.keep?.(e) } } } : options
  const failures: Exchange[] = []
  let result = await trialWithRetryEvidence(first, used, failures)
  const variant = result.ok ? retryVariant(heard, failures) ?? sheetWriteVariant(heard) : undefined
  const attempts: NonNullable<TrialResult['attempts']> = [trialAttempt('primary', result)]
  const refusedHosts = new Set(used.box?.refused() ?? [])
  const of = Math.max(variant ? 2 : 1, Math.floor(options.repeats ?? 1))
  if (of > 1 && !result.setupError) {
    let passed = result.ok ? 1 : 0
    let unclear = 0
    // A one-shot error may already be exhausted, even for a read-only service.
    const recorded = failures.length > 0 || repeatsFromRecording(heard)
    // Only a pass is run again: a failure is a failure, and a broken twin fails on its first run.
    // The other runs go together, since each has a home, a recording and a sandbox of its own.
    const others = result.ok && !options.signal?.aborted ? await Promise.all(Array.from({ length: of - 1 }, async (_, i) => {
      const n = i + 2
      const again: { box?: TrialSandbox } = {}
      const alternate = n === 2 ? variant : undefined
      const replay = alternate?.replay ?? (recorded ? replayOf(heard) : undefined)
      const next = await trialWithRetryEvidence({
        ...options,
        ...(replay ? { tap: { replay } } : options.tap?.keep ? { tap: { ...options.tap, keep: (e: Exchange) => options.tap!.keep!({ ...e, run: n }) } } : {}),
        // The stand-in's callbacks see only the original run. The checks observe the replay itself.
        ...(replay && (variant || failures.length) ? { beforeStep: undefined, afterStep: undefined } : {}),
        ...(options.evidenceDir ? { evidenceDir: join(options.evidenceDir, `run-${n}`) } : {}),
        ...(options.screensDir ? { screensDir: join(options.screensDir, `run-${n}`) } : {}),
      }, again)
      return { n, again, alternate, replay, next }
    })) : []
    for (const { n, again, alternate, replay, next } of others) {
      attempts.push(trialAttempt(alternate?.phase ?? (replay ? 'repeat-replay' : 'repeat'), next))
      for (const h of again.box?.refused() ?? []) refusedHosts.add(h)
      // A write may carry a value of its own each time (a date): the changed answer to it says nothing when the recording cannot answer.
      const strict = failures.length > 0 || (alternate !== undefined && alternate.phase !== 'sheet-range')
      if (replay && strict && (replay.seen.loose || replay.seen.unknown)) {
        next.ok = false
        next.setupError = 'The replay reached a request outside the recording. Check the initial service state and run it again.'
      }
      if (next.ok) { passed++; continue }
      // It asked for something the first run did not, which the recording cannot answer: that says nothing of the bundle.
      if (!strict && replay && replay.seen.loose + replay.seen.unknown > 0) { unclear++; continue }
      if (alternate && (!next.setupError || next.setupError.startsWith('the screen failed'))) {
        const message = alternate.message
        next.issues.push({ tool: 'service', level: 'error', message })
        if (next.setupError) next.setupError = `${message} ${next.setupError}`
      }
      // What failed first is what the caller reads; the trial's folder stays the first run's.
      if (!result.ok) continue
      const hint = alternate
        ? alternate.hint
        : `the same trial passed the first time and then failed (run ${n} of ${of}). A pass that does not repeat is chance: make the behaviour hold every time, or make the check one the behaviour decides (a value the tool returns, not a phrase the model may or may not write).`
      result = { ...next, ok: false, ...(result.evidence ? { evidence: result.evidence } : {}), hints: [hint, ...(next.hints ?? [])] }
    }
    result.passes = { of: of - unclear, passed, ...(unclear ? { unclear } : {}) }
  }
  result.attempts = attempts
  result.sandbox = used.box ? { on: true, hosts: used.box.hosts, refused: [...refusedHosts] } : { on: false }
  const refused = result.sandbox.refused ?? []
  if (refused.length) result.hints = [...(result.hints ?? []), REFUSED_HOSTS(refused, options.sandboxHosts !== undefined)]
  // The summary was written before the sandbox was stopped: say there what it ran in.
  if (result.evidence) {
    const summary = join(result.evidence, 'summary.json')
    const text = await readFile(summary, 'utf8').catch(() => undefined)
    if (text) await writeFile(summary, `${JSON.stringify({ ...JSON.parse(text), attempts, timing: result.timing, sandbox: result.sandbox, ...(result.passes ? { passes: result.passes } : {}), ...(result.hints ? { hints: result.hints } : {}) }, null, 2)}\n`).catch(() => undefined)
  }
  return result
}
const REFUSED_HOSTS = (hosts: string[], real: boolean) => `the trial's sandbox refused calls to ${hosts.join(', ')}. A trial ${real ? 'that holds the user\'s credential reaches its model route, the service host the plan\'s brief names and the ports of this machine its \`settings\` name, and nothing else: no package registry, so what it needs must be installed in the bundle before the trial' : 'reaches its model route, the package registries and the ports of this machine its \`settings\` name, and nothing else'}. If the bundle was calling its service, give it a stand-in on this machine through \`settings\`; the service itself is called only in a trial the user agreed to (\`real\`), at the address the plan's brief names.`

/** Observe each run independently so one successful click cannot cover a different run. */
async function trialWithRetryEvidence(options: TrialOptions, used: { box?: TrialSandbox }, failures?: Exchange[]) {
  if (!options.userRetries?.length) return trialIn(options, used)
  const requests: Exchange[] = []
  const checks = options.userRetries.map(retry => retryEvidence(retry, requests))
  const result = await trialIn({
    ...options,
    tap: { ...options.tap, keep: e => { requests.push(e); options.tap?.keep?.(e) } },
    beforeStep: step => { options.beforeStep?.(step); checks.forEach(c => c.beforeStep(step)) },
    afterStep: (step, index) => { options.afterStep?.(step, index); checks.forEach(c => c.afterStep(step)) },
  }, used)
  if (!result.ok) return result
  if (checks.some(c => !c.passed())) {
    result.ok = false
    result.issues.push({ tool: 'service', level: 'error', message: 'The retry needs one failed read before the button and one successful read of the same resource afterward.' })
    return result
  }
  const settings = [options.settings, ...(options.with ?? []).map(w => w.settings)]
  for (const [index, check] of checks.entries()) {
    const retry = options.userRetries[index]!
    const setting = retry.setting ?? 'baseUrl'
    const target = retryService(setting, settings)
    const failed = check.failure()!
    if ((target && !target(failed)) || (retry.setting && !target)) {
      result.ok = false
      result.issues.push({ tool: 'service', level: 'error', message: `The retry must recover a failed read from ${setting}. Fail one input read on that service once without Retry-After, keep canned model answers healthy, and repeat the same read only after the user clicks. Propagate that failure through the app instead of skipping the missing input.` })
      return result
    }
    if (failed.answerHeaders['retry-after']) {
      result.ok = false
      result.issues.push({ tool: 'service', level: 'error', message: 'The stand-in told the app when to retry. Test a one-time service failure without Retry-After for the user-controlled retry and check automatic pacing separately.' })
      return result
    }
    failures?.push(failed)
  }
  return result
}

/** One run of a trial, with its taps in place when it has any. The caller reads the stand-in's own addresses, never a tap's. */
async function trialIn(options: TrialOptions, used: { box?: TrialSandbox }): Promise<TrialResult> {
  if (!options.tap) return trialRun(options, used)
  const { replay } = options.tap
  const named = localOrigins([options.settings, (options.with ?? []).map(w => w.settings)])
  const origins: string[] = []
  // An address nothing answers at is left as it is, so the bundle meets the same refused connection.
  for (const o of named) if (replay ? replay.strict || replay.exchanges.some(e => e.origin === o) : await acceptsAt(o)) origins.push(o)
  const taps: Tap[] = []
  try {
    for (const o of origins) taps.push(await openTap(o, options.tap))
    const to = taps.map(t => [t.origin, t.url] as const)
    const result = await trialRun({
      ...options,
      ...(options.settings ? { settings: swapped(options.settings, to) } : {}), ...(options.with ? { with: options.with.map(w => ({ ...w, ...(w.settings ? { settings: swapped(w.settings, to) } : {}) })) } : {}),
      task: swapped(options.task, to), ...(options.expectText ? { expectText: swapped(options.expectText, to) } : {}), ...(options.screen ? { screen: options.screen.map(s => swapped(s, to)) } : {}),
      sandboxPorts: [...(options.sandboxPorts ?? []), ...localPorts(replay?.strict ? [] : origins)],
    }, used)
    return swapped(result, taps.map(t => [t.url, t.origin] as const))
  } finally { await Promise.all(taps.map(t => t.close())) }
}

async function trialRun(options: TrialOptions, used: { box?: TrialSandbox }): Promise<TrialResult> {
  const started = Date.now()
  const timing: NonNullable<TrialResult['timing']> = {}
  const dir = resolve(options.dir)
  const base = await mkdtemp(join(tmpdir(), 'apps-trial-'))
  const home = join(base, 'home')
  const work = join(base, 'work')
  const secrets: string[] = [...(options.secrets ?? [])]
  let probe: { stop(): void } | undefined
  const blank = (setupError: string, blame?: Blame) => ({ ...notRun(setupError, Date.now() - started), ...(blame ? { blame } : {}) })
  try {
    await mkdir(work, { recursive: true })
    for (const [rel, content] of Object.entries(options.workFiles ?? {})) {
      const target = resolve(work, rel)
      if (target !== work && !target.startsWith(work + sep)) throw new Error(`workFiles path escapes the workspace: ${rel}`)
      await mkdir(join(target, '..'), { recursive: true })
      await writeFile(target, content)
    }
    const env: NodeJS.ProcessEnv = { ...(options.baseEnv ?? process.env), DSH_HOME: home }
    for (const k of ['ELECTRON_RUN_AS_NODE', 'DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_WEB_URL']) delete env[k]

    if (options.sandbox) {
      const problem = sandboxProblem()
      if (problem) return blank(`this trial was not run, because it cannot be sandboxed: ${problem}. A trial runs new code with a model driving it, so Apps Agent does not run one outside a sandbox. Tell the user; they can turn the sandbox off for this Harness (\`unsandboxedTrials: true\` on the apps-mode row of the profile) and accept that`, ENVIRONMENT('the sandbox a trial runs in could not be started'))
    }
    const boot = options.kind === 'boot'
    // A session in a web profile: a mode trial, an app trial, or a task that needs the full profile.
    const session = options.kind === 'mode' || options.kind === 'app' || ((options.kind ?? 'task') === 'task' && options.profile === 'web')
    // An app's screen opens from its tile on the Apps page, so the page goes into the profile and
    // the trial opens the tile before the steps it was given. The tile's id is the package's name.
    const packageName = String((JSON.parse(await readFile(join(dir, 'package.json'), 'utf8').catch(() => '{}')) as { name?: string }).name ?? '').replace(/^@[^/]+\//, '')
    const viaApps = options.kind === 'app' && Boolean(packageName) && onAppsPage(await bundleSources(dir))
    if (options.kind === 'app') {
      // Opening the app from its tile is something a user does, so what the screen shows once it is open is a result (screen.ts).
      const problem = stepsProblem(options.screen, { opened: viaApps, task: Boolean(options.task?.trim()) })
      if (problem) return blank(problem, CHECK('its steps could not show anything, so it was not run'))
      if (!(options.chrome ?? findChrome())) return blank(NO_CHROME, ENVIRONMENT('it has no browser to try a screen in'))
    }
    const create = await run(options.dsh, ['--profile', 'trial', '--from-default-profile', boot || session ? 'web' : 'headless', '--help'], { cwd: work, timeoutMs: 120_000, env, signal: options.signal })
    if (create.code !== 0) return blank(`could not create the trial profile: ${create.output.slice(-800)}`, ENVIRONMENT('the trial\'s profile could not be made, which is before the bundle is installed in it'))
    // The connectors an app names go in first, as they do in the user's profile.
    timing.profileMs = Date.now() - started
    const others = (options.with ?? []).map(w => ({ ...w, dir: resolve(w.dir) }))
    const screenSteps: readonly ScreenStep[] = viaApps ? [...openAppSteps(packageName), ...(options.screen ?? [])] : options.screen ?? []
    const pageFolder = viaApps ? [await writeAppsPageBundle(join(home, 'apps-page'))] : []
    for (const folder of [...pageFolder, ...others.map(w => w.dir), dir]) {
      const add = await run(options.dsh, ['plugin', '--profile', 'trial', 'add', `link:${folder}`], { cwd: work, timeoutMs: 240_000, env, signal: options.signal })
      if (add.code !== 0) return blank(`could not install ${folder === dir ? 'the bundle' : `the bundle in \`with\` (${folder})`} into the trial profile: ${add.output.slice(-800)}`)
    }

    timing.installMs = Date.now() - started - timing.profileMs
    const sourcePatch = await readFile(join(options.sourceProfileDir ?? profileDir(), 'cordis.patch.yml'), 'utf8').catch(() => '[]')
    const rows = modelRows(sourcePatch)
    if (options.provider || options.model) {
      const i = rows.findIndex(r => (r as { id?: string }).id === 'agent-default-model')
      const row = { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: { provider: options.provider, model: options.model } }
      if (i >= 0) rows[i] = row; else rows.push(row)
    }
    // A listener the bundle declares gets a port, so that the trial runs the path that starts it.
    const listeners: { setting: string; port: number; assigned: boolean; started: boolean }[] = []
    let trialSettings = options.settings
    if (options.checkListeners && !boot && !session) {
      for (const setting of listenerPortSettings(await bundleSources(dir))) {
        const given = Number(options.settings?.[setting])
        if (Number.isInteger(given) && given > 0) listeners.push({ setting, port: given, assigned: false, started: false })
        else listeners.push({ setting, port: await freePort(), assigned: true, started: false })
      }
      const assigned = Object.fromEntries(listeners.filter(l => l.assigned).map(l => [l.setting, l.port]))
      if (Object.keys(assigned).length) {
        const withPorts = { ...(options.settings ?? {}), ...assigned }
        // No row of its own to give a setting to: the listener cannot be reached this way; leave the trial as it was.
        if ((await settingRows(dir, withPorts)).length) trialSettings = withPorts
        else listeners.length = 0
      }
    }
    const trialRows = trialSettings && Object.keys(trialSettings).length ? await settingRows(dir, trialSettings) : []
    if (options.settings && Object.keys(options.settings).length && !trialRows.length) return blank('`settings` were given, but the bundle\'s patch has no host-plugin row of its own to give them to')
    const otherRows: Awaited<ReturnType<typeof settingRows>> = []
    for (const w of others) {
      if (!w.settings || !Object.keys(w.settings).length) continue
      const made = await settingRows(w.dir, w.settings)
      if (!made.length) return blank(`\`settings\` were given for ${w.dir}, but its patch has no host-plugin row of its own to give them to`)
      otherRows.push(...made)
    }
    await writeFile(join(home, 'profiles', 'trial', 'cordis.patch.yml'), stringify([...rows, ...(options.kind === 'mode' ? [] : TRIAL_TOOLS_OFF), ...otherRows, ...trialRows]))
    const keys: NodeJS.ProcessEnv = {}
    const named = keyNames(rows)
    for (const name of named) {
      const value = await options.resolveKey(name)
      if (value) { env[name] = keys[name] = value; secrets.push(value) }
    }
    const noModel = noUsableModel(rows, named, keys)
    // From here on the trial's dsh runs the bundle. The profile above was made outside the sandbox: it is dsh's own work, and it needs the package store.
    let dsh = options.dsh
    let runEnv = env
    if (options.sandbox) {
      used.box = await startSandbox({ dsh: options.dsh, base, read: [base, dir, ...others.map(w => w.dir)], hosts: trialHosts(routeHosts(rows), options.sandboxHosts), ports: [...localPorts(rows, otherRows, trialRows), ...(options.sandboxPorts ?? []), ...listeners.map(l => l.port)], env })
      dsh = used.box.dsh
      runEnv = { ...used.box.env, DSH_HOME: home, ...keys }
    }

    if (boot) {
      // Wait for the ready line rather than a fixed time: a stdio MCP server's first npx
      // download can hold startup past 40 s, which is not the bundle's fault.
      const seconds = options.bootSeconds ?? 180
      let output = ''
      let startError = ''
      try {
        const web = await startWebProfile({ dsh, profile: 'trial', home, cwd: work, env: runEnv, startMs: seconds * 1000, signal: options.signal, expose: used.box?.expose })
        // Load failures of late-starting entries are printed just after the ready line.
        await new Promise(r => setTimeout(r, 5_000))
        output = web.log()
        await web.stop()
      } catch (error) {
        startError = error instanceof Error ? error.message : String(error)
        output = (error as { output?: string }).output ?? ''
      }
      const loadFailures = loadFailureLines(output)
      const started_ = !startError
      const result: TrialResult = {
        ok: started_ && loadFailures.length === 0, loaded: loadFailures.length === 0, loadFailures, completed: started_,
        finalReason: started_ ? 'booted' : 'did not start', toolsCalled: [], bundleTools: [], issues: [], durationMs: Date.now() - started,
        ...(started_ ? {} : { setupError: `${startError}${output.trim() ? `: ${redact(output.slice(-800), secrets)}` : ''}` }),
      }
      if (options.evidenceDir) {
        await mkdir(options.evidenceDir, { recursive: true })
        await writeFile(join(options.evidenceDir, 'stderr.txt'), redact(output.slice(-100_000), secrets))
        await writeFile(join(options.evidenceDir, 'summary.json'), redact(`${JSON.stringify({ kind: 'boot', ...result }, null, 2)}\n`, secrets))
        result.evidence = options.evidenceDir
      }
      return result
    }

    if (session) {
      if (options.evidenceDir) await mkdir(options.evidenceDir, { recursive: true })
      const result = await trialWeb({ ...options, dsh }, { home, work, env: runEnv, secrets, started, timing, screenSteps, expose: used.box?.expose, appTile: viaApps ? packageName : undefined, noModel })
      if (options.evidenceDir) {
        await writeFile(join(options.evidenceDir, 'summary.json'), redact(`${JSON.stringify({ kind: options.kind ?? 'task', ...result }, null, 2)}\n`, secrets))
        result.evidence = options.evidenceDir
      }
      return result
    }

    // The provider's rate limit says nothing about the plugin: wait and run the task again.
    let headless, eventsText = '', stderr = '', judged
    let rateLimitRetries = 0
    probe = watchPorts(listeners)
    const taskStarted = Date.now()
    for (;;) {
      headless = await run(dsh, ['--profile', 'trial', '--json', '--approval-policy', 'never', options.task], { cwd: work, timeoutMs: options.timeoutMs ?? 300_000, env: runEnv, signal: options.signal, settle: { when: TASK_ENDED, graceMs: options.exitGraceMs ?? EXIT_GRACE_MS } })
      ;[eventsText, stderr] = splitOutput(headless.output)
      judged = judgeRun(eventsText, stderr, { tool: options.expectTool, text: options.expectText })
      if (!judged.rateLimited || rateLimitRetries >= RATE_LIMIT_RETRIES || options.signal?.aborted) break
      rateLimitRetries++
      await new Promise(r => setTimeout(r, RATE_LIMIT_WAIT_MS * rateLimitRetries))
    }
    probe.stop()
    timing.taskMs = Date.now() - taskStarted

    const logs = await Promise.all((await findSessionLogs(home)).map(async path => ({ path, bytes: await readFile(path), compressed: path.endsWith('.zstd') })))
    const log = logs[0]
    const usage = logs.length ? sumUsage(logs.flatMap(l => {
      const text = l.compressed ? decompressLog(l.bytes) : l.bytes.toString()
      const events = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return {} } })
      return [usageOf(events), usageOf(events, 'compaction/summary')]
    })) : undefined
    const header = log ? readRequestHeader(log.bytes, log.compressed) : { tools: [] as ToolSchema[] }
    // Every log counts: the run that passed may not be the first (a rate limit repeats the run in a
    // new session). No log at all, with tool results claimed, is as unbacked as a log without them.
    const unbacked = unbackedClaims(judged, log ? joinFacts(logs.map(l => sessionFacts(l.bytes, l.compressed))) : (judged.toolsSucceeded.length ? { toolsReturned: [], texts: [], results: [] } : undefined), options.expectText, options.expectTool)
    const declared = declaredToolNames(await bundleSources(dir))
    const baseline = options.baselineTools ? new Set(options.baselineTools) : undefined
    const bundleTools = header.tools.filter(t => (baseline ? !baseline.has(t.name) : declared.includes(t.name)))
    const missing = baseline ? [] : declared.filter(n => !header.tools.some(t => t.name === n))
    const issues: Issue[] = [
      ...(unbacked.length ? [{ tool: options.expectTool ?? 'trial', level: 'error' as const, message: UNBACKED(unbacked) }] : []),
      ...bundleTools.flatMap(t => [...lintSchema(t), ...scanDescription(t)]),
      ...(log ? missing.map(n => ({ tool: n, level: 'error' as const, message: 'declared in the source but never reached the model (not registered, or the plugin did not load)' })) : []),
      // Output that breaks the tool's own schema is the plugin's bug whatever the model asked.
      ...judged.toolErrors.filter(e => e.code === 'INVALID_TOOL_OUTPUT' && bundleTools.some(b => b.name === e.tool))
        .map(e => ({ tool: e.tool, level: 'error' as const, message: `returned output its own output schema rejects: ${e.message}` })),
    ]

    let evidence: string | undefined
    if (options.evidenceDir) {
      await mkdir(options.evidenceDir, { recursive: true })
      await writeFile(join(options.evidenceDir, 'events.jsonl'), redact(eventsText, secrets))
      await writeFile(join(options.evidenceDir, 'stderr.txt'), redact(stderr.slice(-100_000), secrets))
      // The session log is copied as dsh wrote it, unredacted: not when the trial held a credential of the user's.
      if (log && !options.secrets?.length) await copyFile(log.path, join(options.evidenceDir, basename(log.path)))
      evidence = options.evidenceDir
    }

    if (headless.finalAt && headless.exitAt) {
      timing.finalMs = headless.finalAt - started
      timing.exitMs = headless.exitAt - started
    }
    const bundleToolCalled = options.expectBundleTool ? judged.toolsSucceeded.some(t => bundleTools.some(b => b.name === t)) : undefined
    // The error counts when dsh's own log holds it too, as a result does (unbackedClaims).
    const logged = options.expectError ? logs.map(l => sessionFacts(l.bytes, l.compressed)).filter(f => f !== undefined) : []
    const expectErrorShown = options.expectError && options.expectTool ? errorShown(judged.toolErrors, options.expectTool, options.expectError) && (!logged.length || logged.some(f => errorShown(f.toolErrors, options.expectTool!, options.expectError!))) : undefined
    if (expectErrorShown !== undefined) judged.expectToolCalled = undefined
    const ok = judged.loaded && judged.completed && expectErrorShown !== false && judged.expectToolCalled !== false && judged.expectTextFound !== false && bundleToolCalled !== false && !issues.some(i => i.level === 'error') && !headless.timedOut && !headless.lingered
    const result: TrialResult = {
      ok, ...judged, expectTool: options.expectTool, ...(expectErrorShown !== undefined ? { expectErrorShown } : {}), bundleTools: bundleTools.map(t => t.name), issues,
      ...(bundleToolCalled !== undefined ? { bundleToolCalled } : {}), allTools: header.tools.map(t => t.name),
      model: header.model, durationMs: Date.now() - started, ...(evidence ? { evidence } : {}),
      ...(headless.timedOut ? { setupError: `the task did not finish within ${(options.timeoutMs ?? 300_000) / 1000} s` } : {}),
      ...(usage ? { usage } : {}),
      timing,
      ...(judged.providerError ? { providerError: redact(judged.providerError, secrets) } : {}),
      ...(headless.lingered ? { leftOpen: true, shutdownError: leftOpenProblem(options.exitGraceMs ?? EXIT_GRACE_MS), setupError: leftOpenProblem(options.exitGraceMs ?? EXIT_GRACE_MS) } : {}),
      ...(judged.rateLimited ? { setupError: `the model provider's rate limit ended the run (tried ${rateLimitRetries + 1} times); this says nothing about the plugin, so run the trial again in a few minutes` } : {}),
      ...(rateLimitRetries ? { rateLimitRetries } : {}),
      ...(listeners.length ? { listeners } : {}),
      // A bundle tool that called an address where nothing listens proves nothing either way.
      ...(judged.toolErrors.some(e => bundleTools.some(b => b.name === e.tool) && connectionError(e.message)) ? { hints: [NOTHING_LISTENING] } : {}),
    }
    if (headless.lingered) result.hints = [LEFT_OPEN_HINT, ...(result.hints ?? [])]
    // A plugin that does not load may fail on the listener's path, which only runs with the port set.
    const set = listeners.filter(l => l.assigned)
    // Loaded, but nothing listens: not a failure (a listener may rightly wait for a secret), only said.
    const down = judged.loaded ? listeners.filter(l => !l.started) : []
    if (down.length) result.hints = [...(result.hints ?? []), ...down.map(listenerDown)]
    if (!judged.loaded && set.length) result.hints = [...(result.hints ?? []), `this trial set ${set.map(l => `${l.setting} = ${l.port}`).join(', ')} (a free local port) so that the bundle's listener starts, as it will when a user sets it. The bundle must load with it set: check the code that runs only when the port is set.`]
    if (options.evidenceDir) await writeFile(join(options.evidenceDir, 'summary.json'), redact(`${JSON.stringify({ task: options.task, ...result, toolResults: undefined }, null, 2)}\n`, secrets))
    return result
  } finally {
    probe?.stop()
    await used.box?.stop().catch(() => undefined)
    const cleanup = Date.now()
    await rm(base, { recursive: true, force: true })
    timing.cleanupMs = Date.now() - cleanup
  }
}

/** The line dsh prints when a headless task has ended. */
export const TASK_ENDED = /(^|\n)\{"type":"final"/
/**
 * After that line dsh unloads its plugins and exits, in well under a second. A process still up
 * this long after is held by something a plugin started and did not close.
 */
export const EXIT_GRACE_MS = 10_000
export const leftOpenProblem = (graceMs: number) => `the task ended (completed or with an error) but something the plugin started was not closed when it unloaded (the trial's process was still running ${Math.round(graceMs / 1000)} s after the task ended)`
export const LEFT_OPEN_HINT = 'register the plugin\'s clean-up with `ctx.effect(() => { /* start */ return () => { /* close */ } })`, and close servers, timers and connections there. What stays open keeps its port or keeps running when the user turns the plugin off or reloads it'

/** A loopback port that was free a moment ago. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)) })
  })
}

/** Whether something accepts a TCP connection on a port of this machine right now. */
export function accepts(port: number, timeoutMs = 500, host = '127.0.0.1'): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect({ port, host })
    const done = (ok: boolean) => { socket.destroy(); resolve(ok) }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** The same for an origin, at the host it names: `localhost` may be the IPv6 address alone. */
export function acceptsAt(origin: string): Promise<boolean> {
  const { hostname, port } = new URL(origin)
  return accepts(Number(port), 500, hostname.replace(/^\[|\]$/g, ''))
}

/**
 * Try each listener's port a few times a second until it accepts a connection or `stop()` is
 * called; marks `started` on the entries. A connection is opened and closed, nothing is sent.
 */
export function watchPorts(listeners: { port: number; started: boolean }[], everyMs = 250): { stop(): void } {
  let stopped = !listeners.length
  const tick = async () => {
    while (!stopped && listeners.some(l => !l.started)) {
      for (const l of listeners) if (!l.started && await accepts(l.port)) l.started = true
      await new Promise(r => setTimeout(r, everyMs))
    }
  }
  void tick()
  return { stop() { stopped = true } }
}

export const listenerDown = (l: { setting: string; port: number; assigned: boolean }) =>
  `the plugin loaded, but nothing accepted a connection on 127.0.0.1:${l.port}, the port ${l.assigned ? 'this trial gave' : 'you gave'} the setting "${l.setting}". This does not fail the trial. If the listener waits for other settings (a signing secret, say), pass test values for them in \`settings\` and trial again, so that the code that starts it has run once before you install; if it should have started, fix it.`

/**
 * A trial in a throwaway web profile: kind 'mode', kind 'app', or a task given `profile: 'web'`.
 *
 * It lists the profile's agent modes and opens a session: in the bundle's new mode (dsh marks a
 * mode that fails to load as broken, with the reason), or in the default mode when the bundle
 * adds none and there is a task to run. The tools the session is offered come from its first
 * model request. With a task, the tools it called and its answer are judged as in a headless task
 * trial, from the session's own events: a bundle that adds a mode does not load in headless, and
 * headless lacks credentials, schedule and webServer. Kind 'app' then tries `screen` in a browser.
 */
/**
 * What a screen earned over the steps its caller asked for. `opened` is how many steps were put before
 * them to open the app from its tile: those are the harness's, so they count towards neither number.
 */
function credit(screen: ScreenResult, opened: number): { screenPassed: number; screenTotal: number } {
  return { screenPassed: Math.max(0, screen.passed - opened), screenTotal: Math.max(0, screen.total - opened) }
}

async function trialWeb(options: TrialOptions, t: { home: string; work: string; env: NodeJS.ProcessEnv; secrets: string[]; started: number; timing: NonNullable<TrialResult['timing']>; screenSteps: readonly ScreenStep[]; appTile?: string; /** Why the trial's dsh has no model it can use (noUsableModel). */ noModel?: string; expose?: (port: number) => Promise<void> }): Promise<TrialResult> {
  const { screenSteps } = t
  const viaApps = Boolean(t.appTile)
  const packageName = t.appTile ?? ''
  const fail = (setupError: string, extra: Partial<TrialResult> = {}): TrialResult => ({ ...notRun(redact(setupError, t.secrets), Date.now() - t.started), ...extra })
  const kind = options.kind ?? 'task'
  const webStart = Date.now()
  let approval: Awaited<ReturnType<typeof trialApproval>> | undefined
  let web: WebProfile
  try {
    web = await startWebProfile({ dsh: options.dsh, profile: 'trial', home: t.home, cwd: t.work, env: t.env, signal: options.signal, expose: t.expose })
  } catch (error) {
    return fail((error as Error).message)
  }
  try {
    t.timing.webMs = Date.now() - webStart
    const roster = ((await web.call<{ presets?: { id: string; name?: string; broken?: string }[] }>('agentPresets/list', {})).presets ?? [])
    const sources = await bundleSources(resolve(options.dir))
    const adds = await addedModes(resolve(options.dir), sources)
    const mine = (id: string) => (adds.ids.length ? adds.ids.includes(id) : adds.inCode && !SHIPPED_MODES.has(id))
    const added = roster.filter(p => mine(p.id)).map(p => ({ id: p.id, ...(p.name ? { name: p.name } : {}), ...(p.broken ? { broken: String(p.broken) } : {}) }))
    const loadFailures = loadFailureLines(web.log())
    const target = options.mode?.id ? added.find(p => p.id === options.mode!.id) : added[0]
    if (!target && (kind === 'mode' || options.mode?.id)) {
      return fail(options.mode?.id ? `no agent mode "${options.mode.id}" is registered (new modes: ${added.map(p => p.id).join(', ') || 'none'})` : 'the bundle registers no new agent mode', { modes: added, loadFailures, loaded: loadFailures.length === 0 })
    }
    const broken = added.filter(p => p.broken)
    if (target?.broken) {
      return { ...fail(`mode ${target.id} does not load: ${target.broken}`, { modes: added, modeTested: target.id, loadFailures }), completed: true, finalReason: 'mode broken' }
    }
    const task = options.task?.trim()
    const issues: Issue[] = broken.filter(p => p.id !== target?.id).map(p => ({ tool: p.id, level: 'error' as const, message: `mode ${p.id} does not load: ${p.broken}` }))
    const declared = declaredToolNames(sources)
    // A session is opened in the new mode, or (with no new mode) only when there is a task to run.
    let part: Partial<TrialResult> = {}
    let sessionOk = true
    // The chat task and the screen steps, in the order asked for: the screen last unless what the task reads is what the screen wrote.
    const runSession = async () => {
      if (target || task) {
        const taskStarted = Date.now()
        const { sessionId } = await web.call<{ sessionId: string }>('session/create', { request: { cwd: t.work, ...(target ? { agentPreset: target.id } : {}) } })
        await web.call('session/prompt', { request: { requestId: `trial-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: task || 'Reply with OK.' }] } })
        // dsh answers idle, input-required (a question or an approval nobody is there to give) or
        // timeout. Without a task, the first answer that is not a timeout will do. With one, wait until
        // the session's events hold the end of the turn: idle can also mean the turn has not begun.
        let reason = 'timeout'
        let events: Awaited<ReturnType<typeof web.events>> = []
        const deadline = Date.now() + MODE_TASK_MS
        for (let i = 0; ; i++) {
          reason = String((await web.call<{ reason?: string }>('session/wait', { request: { sessionId, timeoutMs: 30_000, maxMessages: 1 } }, 60_000)).reason ?? 'done')
          events = await web.events(sessionId)
          if (task ? reason === 'input-required' || events.some(e => e.type === 'turn/end') || Date.now() > deadline : reason !== 'timeout' || i >= 7) break
          if (reason !== 'timeout') await new Promise(r => setTimeout(r, 1_000))
        }
        t.timing.taskMs = Date.now() - taskStarted
        const metered = events.map(e => ({ type: e.type, data: e.data }))
        const usage = sumUsage([usageOf(metered), usageOf(metered, 'compaction/summary')])
        const header = events.find(e => e.type === 'request/header')?.data?.header
        const tools: string[] = (header?.tools ?? []).map((x: { name: string }) => x.name)
        const missingTools = target ? (options.mode?.requireTools ?? []).filter(n => !tools.includes(n)) : []
        const forbiddenTools = target ? (options.mode?.forbidTools ?? []).filter(n => tools.includes(n)) : []
        const seen = factsOf(events)
        const facts = task ? seen : undefined
        const finalText = facts?.texts.at(-1)
        // A turn that ended in an error says why no request was made, or why the task stopped.
        const limited = /\b429\b|rate ?limit/i.test(seen.turnError ?? '')
        const turnProblem = seen.turnError ? (limited ? `the model provider's rate limit ended the session's turn (${seen.turnError}); this says nothing about the plugin, so run the trial again in a few minutes` : `the session's turn ended with an error: ${seen.turnError}.${header ? '' : ' No model request was made, so something that runs for every session failed: check what the bundle registers for all sessions (a system prompt section, a tool, a hook) against the shape dsh expects'}`) : undefined
        const ran: Partial<TrialResult> = facts ? {
          toolsSucceeded: facts.toolsReturned, toolErrors: facts.toolErrors, ...(finalText ? { finalText } : {}),
          ...(options.expectTool && options.expectError ? { expectTool: options.expectTool, expectErrorShown: errorShown(facts.toolErrors, options.expectTool, options.expectError) } : options.expectTool ? { expectTool: options.expectTool, expectToolCalled: facts.toolsReturned.some(x => isTool(x, options.expectTool!)) } : {}),
          ...(options.expectText ? { expectTextFound: textFound(finalText, facts.results, options.expectTool, options.expectText) } : {}),
        } : {}
        // A declared tool the session was never offered did not register (or its plugin did not load).
        if (header && !target) issues.push(...declared.filter(n => !tools.some(x => isTool(x, n))).map(n => ({ tool: n, level: 'error' as const, message: 'declared in the source but never reached the model (not registered, or the plugin did not load)' })))
        sessionOk = Boolean(header) && !seen.turnError && missingTools.length === 0 && forbiddenTools.length === 0 && (!facts || (facts.turnEnded && ran.expectErrorShown !== false && ran.expectToolCalled !== false && ran.expectTextFound !== false))
        part = {
          ...(usage.messages ? { usage } : {}),
          completed: Boolean(header) && (!facts || facts.turnEnded), finalReason: !header ? 'no model request' : facts ? (facts.turnEnded ? 'task ended' : 'task did not end') : 'mode opened',
          toolsCalled: facts?.toolsCalled ?? [], bundleTools: tools.filter(x => declared.some(n => isTool(x, n))), ...ran, model: header?.config,
          ...(target ? { modeTested: target.id, modeTools: tools, missingTools, forbiddenTools } : { allTools: tools }),
          ...(limited ? { rateLimited: true } : {}),
          ...(turnProblem ? { setupError: turnProblem }
            : !header ? { setupError: 'the session never sent a model request' }
            : facts && !facts.turnEnded ? { setupError: reason === 'input-required' ? 'the task stopped to ask for input (a question to the user, or an approval), which a trial cannot give: phrase the task so that it needs none' : `the task did not finish within ${MODE_TASK_MS / 1000} s in a session of the trial profile` }
            : {}),
        }
      } else part = { completed: true, finalReason: 'loaded' }
    }
    let screen: ScreenResult | undefined
    const runScreen = async () => {
      if (kind !== 'app') return
      const opened = screenSteps.length - (options.screen?.length ?? 0)
      const afterStep = (step: ScreenStep, index: number) => {
        if (index >= opened) options.afterStep?.(step, index - opened)
      }
      if (options.simulateRefund && screenSteps.some(s => s.action === 'click' && s.text === 'Confirm refund')) {
        const base = options.settings?.baseUrl
        if (typeof base !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+(?:\/v1)?\/?$/.test(base)) throw new Error('Simulated approval requires a local stand-in.')
        await web.call('session/create', { request: { cwd: t.work } })
        approval = await trialApproval(web.url)
      }
      const screenStart = Date.now()
      screen = await driveScreen({ expectIssue: options.expectIssue, onBrowserReady: ms => { t.timing.browserMs = ms }, beforeStep: step => { approval?.beforeStep(step); options.beforeStep?.(step) }, afterStep, chrome: options.chrome ?? findChrome()!, url: web.url, steps: screenSteps, ...(viaApps ? { app: packageName } : {}), signal: options.signal, ...(options.evidenceDir ? { screenshot: join(options.evidenceDir, 'screen.png') } : {}), ...(options.screensDir ? { shots: options.screensDir } : {}), ...(options.contract?.length ? { contract: { controls: options.contract, after: viaApps ? openAppSteps(packageName).length : 0 } } : {}) })
      t.timing.screenMs = Date.now() - screenStart - (t.timing.browserMs ?? 0)
    }
    if (options.screenFirst) { await runScreen(); await runSession() } else { await runSession(); await runScreen() }
    if (screen) {
      const stopped = screen.steps.find(x => !x.ok)
      if (screen.loadFailure) { loadFailures.push(...loadFailureLines(screen.loadFailure), ...(loadFailureLines(screen.loadFailure).length ? [] : screen.loadFailure.split('\n'))); part.setupError ??= 'the page says its plugins failed to load, so the screen could not be used' }
      else if (screen.setupError) part.setupError = `the screen could not be tried: ${redact(screen.setupError, t.secrets)}`
      else if (stopped && !part.setupError) {
        const noTile = viaApps && screen.steps.indexOf(stopped) === 1
        // The page was not reached for something on top of the way to it: the app's registration is not at fault.
        const blocked = viaApps && screen.steps.indexOf(stopped) === 0 && /is covered\b/.test(stopped.detail ?? '')
        // With no model it can use, dsh stays on a new session and never shows the Apps page: that is not the app's.
        part.setupError = noTile && t.noModel
          ? `the Apps page did not open, because this trial's dsh has no model it can use: ${t.noModel}. This says nothing about the app: change nothing in it. Tell the user to choose a model and save its key, then run this trial again`
          : noTile
          ? `the Apps page shows no tile for this app, so its screen cannot be opened. The screen must register in the slot "dsh-apps.apps" with id '${packageName}' (the package's name) and the app's title as label, as apps_scaffold kind "app" writes it; a registration under another id, or one that throws, leaves no tile`
          : blocked
          ? `the Apps page could not be opened: ${stopped.detail}. If this bundle puts a panel in the sidebar, the panel takes the room of the sidebar's own items, which no user can then reach. Bound its height and let it scroll (\`maxHeight: '40vh', overflowY: 'auto'\`). Its registration is not what failed: leave that as it is`
          : `the screen failed at "${stopped.step}": ${stopped.detail}`
      }
    }
    // An entry that starts late reports its failure after the ready line: read the log again once the session and the screen have run.
    loadFailures.push(...loadFailureLines(web.log()).filter(l => !loadFailures.includes(l)))
    const ok = sessionOk && issues.length === 0 && loadFailures.length === 0 && (!screen || screen.ok)
    return {
      ok, timing: t.timing, loaded: loadFailures.length === 0, loadFailures, completed: false, toolsCalled: [], bundleTools: [], issues, ...part, durationMs: Date.now() - t.started,
      ...(kind === 'task' ? {} : { modes: added }),
      ...(screen ? { screen: [...screen.steps, ...screenSteps.slice(screen.steps.filter(s => s.step !== CONTRACT_STEP).length).map(x => ({ step: describeStep(x), ok: false, detail: 'not reached' }))], ...credit(screen, screenSteps.length - (options.screen?.length ?? 0)), ...(screen.controls ? { controls: screen.controls } : {}), ...(screen.pageErrors.length ? { pageErrors: screen.pageErrors } : {}), ...(screen.shots?.length ? { shots: screen.shots } : {}), ...(screen.shotsNote ? { shotsNote: screen.shotsNote } : {}) } : {}),
    }
  } catch (error) {
    return fail((error as Error).message)
  } finally {
    approval?.close()
    await web.stop()
  }
}

/** `run` merges stdout and stderr; --json events are the lines that parse as JSON objects with a type. */
function splitOutput(output: string): [string, string] {
  const events: string[] = []
  const other: string[] = []
  for (const line of output.split('\n')) {
    if (line.startsWith('{') && line.includes('"type"')) {
      try { JSON.parse(line); events.push(line); continue } catch { /* not an event */ }
    }
    other.push(line)
  }
  return [events.join('\n'), other.join('\n')]
}
