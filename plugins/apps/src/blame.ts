/**
 * Whose fault a failed trial is: the app's, unless something the host saw itself says otherwise. A
 * failure with no such sign is the app's, so a bug is never excused for want of evidence; one that
 * has it tells the builder to leave the bundle alone, and does not count towards the trials that may
 * fail before the user is asked (plan.ts, failedSinceUser).
 *
 * - `check`: the trial's own steps could show nothing, whatever the app does.
 * - `stand-in`: it stopped answering, or it holds other data than it began with because earlier
 *   trials wrote to it.
 * - `model`: the provider ended the run, or a tool returned the value and the answer left it out.
 * - `environment`: this machine could not run the trial.
 */
import { createHash } from 'node:crypto'
import type { Exchange } from './tap.js'
import type { TrialResult } from './trial.js'

export type BlamedOn = 'app' | 'check' | 'stand-in' | 'model' | 'environment'
/** `why` is what the host saw; `next` is what to do about it. The app's carries neither: the result's own lines say what is wrong with it. */
export interface Blame { by: BlamedOn; why?: string; next?: string }

const READ = /^(GET|HEAD|OPTIONS)$/i
const digest = (...parts: (string | Buffer)[]) => { const h = createHash('sha256'); for (const p of parts) h.update(p).update('\0'); return h.digest('hex') }
const keyOf = (e: Exchange) => digest(e.method.toUpperCase(), e.url, e.headers.authorization ?? '')
const answerOf = (e: Exchange) => READ.test(e.method) ? digest(String(e.status), e.answer) : String(e.status)

/** What each stand-in of a session answered the first time it was asked, so a later trial can tell that it changed. */
export class StandInMemory {
  private readonly at = new Map<string, { first: Map<string, string>; /** Reads whose answer differs by itself: a time, a made-up id. */ restless: Set<string>; wrote: boolean }>()

  /** Whether the stand-in at this address ever answered. */
  knows(origin: string): boolean { return this.at.has(origin) }

  /**
   * Take in what one run heard. `changed` is the reads the run began with that were answered otherwise
   * than at first, after something was written: a run's own writes are no news, so nothing it read after
   * one counts. `same` says that all it was answered had been answered so before.
   */
  take(heard: readonly Exchange[]): { changed: string[]; same: boolean } {
    const changed = new Set<string>()
    let same = true
    const writing = new Set<string>()
    const wroteBefore = new Set([...this.at].filter(([, s]) => s.wrote).map(([o]) => o))
    for (const e of heard) {
      const s = this.at.get(e.origin) ?? { first: new Map<string, string>(), restless: new Set<string>(), wrote: false }
      this.at.set(e.origin, s)
      const key = keyOf(e), answer = answerOf(e), was = s.first.get(key)
      if (was !== answer) same = false
      if (!READ.test(e.method)) { s.wrote = true; writing.add(e.origin) }
      if (was === undefined) { if (!writing.has(e.origin) && !wroteBefore.has(e.origin) || !READ.test(e.method)) s.first.set(key, answer); continue }
      if (was === answer || !READ.test(e.method) || writing.has(e.origin)) continue
      if (!wroteBefore.has(e.origin)) s.restless.add(key)
      else if (!s.restless.has(key)) changed.add(`${e.method} ${e.url.split('?')[0]}`)
    }
    return { changed: [...changed], same }
  }
}

/** Why a step failed that no app could have passed, in the screen's own words for it (screen.ts). Undefined when the step was a fair one. */
export const stepFault = (said: string): string | undefined =>
  /was already on the page before the step/.test(said) ? 'its expects after a step name only text the screen already showed before it, so nothing shows what the step did'
    : /was not on the page before the step that came before this one/.test(said) ? 'it says a step took away text that the screen did not show before it'
    : /is on the page in other places too: that step took away/.test(said) ? 'it says a step took away text that the screen shows in other places too'
    : /is a file field: nothing can be typed into it/.test(said) ? 'it types into a field that takes a file'
    : /there is no file at /.test(said) ? 'it uploads a file that is not there'
    : undefined

const LEAVE = 'Change nothing in the bundle for it.'
export const CHECK = (why: string): Blame => ({ by: 'check', why, next: `${LEAVE} Correct the trial's steps and run it again.` })
export const ENVIRONMENT = (why: string): Blame => ({ by: 'environment', why, next: `${LEAVE} If the same comes back on a second try, tell the user.` })
export const STAND_IN_CHANGED = (reads: readonly string[]): Blame => ({ by: 'stand-in', why: `it no longer holds the data it began with: ${reads.slice(0, 3).map(r => `\`${r}\``).join(', ')} is answered otherwise than at first, and earlier trials wrote to it`, next: `${LEAVE} Start the stand-in again from its first data (best is one that can be put back by a request), then run the same trial. If it fails on fresh data, the fault is the app's. If you changed the data yourself, make the trial expect what it holds now.` })
export const STAND_IN_DOWN = (origins: readonly string[]): Blame => ({ by: 'stand-in', why: `nothing answers at ${origins.join(', ')} now, and it answered in an earlier trial`, next: `${LEAVE} Start the stand-in again, then run the same trial.` })

/** What the host knows beside the result. */
export interface Seen { /** Reads answered otherwise than at first (StandInMemory). */ changed?: readonly string[]; /** Addresses the settings name that answered before and do not now. */ down?: readonly string[]; /** The text the trial looked for in the answer. */ expectText?: string }

/** Whose fault a failed trial is. */
export function blameOf(r: TrialResult, seen: Seen = {}): Blame {
  if (r.blame) return r.blame
  if (r.rateLimited) return { by: 'model', why: 'the model provider\'s rate limit ended the run', next: `${LEAVE} Run the same trial again in a few minutes.` }
  // From here the bundle ran. One that did not load, threw, or was refused by a check of the host's own is at fault itself.
  if (!r.loaded || r.issues.some(i => i.level === 'error') || r.pageErrors?.length) return { by: 'app' }
  const stopped = r.screen?.find(s => !s.ok)
  const fault = stopped && stepFault(stopped.detail ?? '')
  if (fault) return CHECK(fault)
  if (seen.down?.length) return STAND_IN_DOWN(seen.down)
  // Other data explains a result that was looked for and not found. It does not explain a missing control or a failed call.
  const notFound = stopped ? /^expect /.test(stopped.step) : r.expectTextFound === false && r.expectToolCalled !== false && !r.toolErrors?.length
  if (notFound && seen.changed?.length) return STAND_IN_CHANGED(seen.changed)
  // With an expected tool the text is looked for in what the tool returned, which no model words.
  if (!r.expectTool && !r.screen?.length && r.completed && r.expectTextFound === false && r.expectToolCalled !== false && !r.toolErrors?.length && r.passes && r.passes.passed > 0 && r.toolsSucceeded?.length) {
    return { by: 'model', why: `the same trial passed ${r.passes.passed} time${r.passes.passed === 1 ? '' : 's'}, every tool call returned a result, and only the words of the answer differed`, next: `${LEAVE} Look for a value the tool itself returns: give \`expect_tool\` with an \`expect_text\` copied from its result, not from how the model words the answer.` }
  }
  return { by: 'app' }
}

/** The line of a result that says it. Nothing for the app: its own lines say what to fix. */
export const blameLine = (b: Blame | undefined): string | undefined =>
  b && b.by !== 'app' ? `whose fault: ${b.by === 'model' ? 'the model\'s' : b.by === 'environment' ? 'this machine\'s' : `the ${b.by}'s`}, not the app's. ${b.why![0]!.toUpperCase()}${b.why!.slice(1)}. ${b.next}` : undefined
