/**
 * What a passing trial against a stand-in does not show, found out by the host by running it again
 * on the answers it recorded (tap.ts), so the stand-in is not called and what it holds stays.
 *
 * - `limitRun`: one read is refused once with 429 and `Retry-After: 1`. Services do this to a
 *   connector that did nothing wrong, and a stand-in seldom does.
 * - `copyRuns`: the bundle is broken by the host (mutants.ts), and the same trial must fail on a
 *   copy. A trial that no break can fail proves nothing.
 */
import type { Exchange, Replay } from './tap.js'
import type { Mutant } from './mutants.js'
import type { TrialResult } from './trial.js'

/** The trial again, answered from a recording. */
export type Again = (replay: Replay) => Promise<Pick<TrialResult, 'ok' | 'loaded' | 'completed' | 'rateLimited' | 'expectToolCalled' | 'expectTextFound' | 'screen' | 'toolErrors' | 'setupError' | 'finalText'>>

/** A recording to answer a run from, with nothing seen of that run yet. */
export const replayOf = (exchanges: readonly Exchange[], limit?: number): Replay => ({ exchanges, ...(limit === undefined ? {} : { limit }), seen: { limited: false, loose: 0, unknown: 0 } })

/** A missing resource can recover on the user's click too. Exercise a temporary service failure
 * on that same input so an automatic 5xx retry cannot conceal the failure from the screen.
 */
export function retryVariant(exchanges: readonly Exchange[], failures: readonly Exchange[]) {
  const failed = failures.find(e => e.method === 'GET' && [404, 500, 502, 503, 504].includes(e.status) && !e.answerHeaders['retry-after'] && exchanges.includes(e))
  if (!failed) return undefined
  const to = failed.status === 503 ? 500 : 503
  const replay = replayOf(exchanges.map(e => e === failed ? { ...e, status: to } : e))
  return {
    replay, from: failed.status, to, phase: 'retry-variant',
    message: `The user-controlled retry failed when the same read returned HTTP ${to} instead of ${failed.status}. Surface the first failed read to the screen and wait for a click before retrying that item.`,
    hint: `The retry replay changed HTTP ${failed.status} to ${to} on the failed read. Check the connector's retry policy for that operation.`,
  }
}

/** The same single-cell Sheets update can be reported as a cell or an explicit range. */
export function sheetWriteVariant(exchanges: readonly Exchange[]) {
  for (const e of exchanges) {
    if (e.method !== 'PUT' || e.status !== 200 || !/\/v4\/spreadsheets\/[^/]+\/values\/[^/]+$/.test(e.url.split('?')[0]!)) continue
    let body
    try { body = JSON.parse(e.answer.toString('utf8')) } catch { continue }
    if (body?.updatedCells !== 1 || body.updatedRows !== 1 || body.updatedColumns !== 1 || typeof body.updatedRange !== 'string') continue
    const cell = /^(.*!)?([A-Z]+[1-9]\d*)(?::\2)?$/.exec(body.updatedRange)
    if (!cell) continue
    const single = (cell[1] ?? '') + cell[2]
    const updatedRange = body.updatedRange === single ? `${single}:${cell[2]}` : single
    const answer = Buffer.from(JSON.stringify({ ...body, updatedRange }))
    const replay = replayOf(exchanges.map(entry => entry === e ? { ...entry, answer } : entry))
    return {
      replay, phase: 'sheet-range',
      message: 'The same Google Sheets write failed when updatedRange used the equivalent single-cell range. Accept both A1 and A1:A1 for the intended sheet and cell, and still check the spreadsheet ID and update counts.',
      hint: 'Check the confirmation of the write. The replay changed only the spelling of the single-cell range.',
    }
  }
  return undefined
}

/** A sign-in is not a read of the service: what it refuses is told apart by its own rules. */
const SIGN_IN = /oauth|\btoken\b|\/connect\/|sign-?in|log-?in/i

/** The request to refuse once: the second read that was answered, since a later one is what a first page's care does not cover, else the first. A GET is a read; a service without one reads by POST. */
export function limitAt(exchanges: readonly Exchange[]): number | undefined {
  const good = exchanges.map((e, i) => ({ e, i })).filter(({ e }) => e.status >= 200 && e.status < 300 && !SIGN_IN.test(e.url.split('?')[0]!))
  const reads = good.filter(({ e }) => e.method === 'GET')
  const from = reads.length ? reads : good.filter(({ e }) => e.method === 'POST')
  return (from[1] ?? from[0])?.i
}

export interface LimitRun {
  /** `waited`: it passed. `fault`: it failed, and passed again without the refusal. `unclear`: the recording could not tell. */
  result: 'waited' | 'fault' | 'unclear'
  /** The request refused, as method and path. */
  request?: string
  /** What the trial showed when it failed. */
  why?: string
  /** Every request of the bundle was one the recording holds, word for word: only then can a broken copy be told from a request that differs by itself (a date, an id made up). */
  exact: boolean
}

export async function limitRun(exchanges: readonly Exchange[], again: Again): Promise<LimitRun> {
  const at = limitAt(exchanges)
  if (at === undefined) return { result: 'unclear', exact: false }
  const request = `${exchanges[at]!.method} ${exchanges[at]!.url.split('?')[0]}`
  const replay = replayOf(exchanges, at)
  const r = await again(replay)
  const exact = r.ok && replay.seen.loose === 0 && replay.seen.unknown === 0
  if (r.ok) return { result: replay.seen.limited ? 'waited' : 'unclear', request, exact }
  if (!replay.seen.limited || r.rateLimited || !r.loaded) return { result: 'unclear', request, exact }
  // Without the refusal the same recording must pass: else it was the recording, or chance, that failed.
  const control = await again(replayOf(exchanges))
  return control.ok ? { result: 'fault', request, exact, why: (r.toolErrors?.at(-1)?.message ?? r.setupError ?? r.finalText ?? '').slice(0, 400) } : { result: 'unclear', request, exact }
}

/**
 * Whether a repeat of a trial is answered from the first run's recording: the bundle sent the stand-in
 * something that can change what it holds (a write, a sign-in that spends its token), so a second run
 * against it would start from what the first one left, and a right bundle would fail. A stream of
 * events is not kept in a recording, so a trial that read one is repeated on the stand-in itself.
 */
export const repeatsFromRecording = (exchanges: readonly Exchange[]): boolean =>
  exchanges.some(e => !/^(GET|HEAD|OPTIONS)$/i.test(e.method)) && !exchanges.some(e => /event-stream/i.test(String(e.answerHeaders['content-type'] ?? '')))

/** What a trial says of a connector that gave up at the refusal. */
export const NOT_WAITED = (r: LimitRun): string => `the trial passed, and then failed when the host ran it again with one difference: \`${r.request}\` was refused once with status 429 and \`Retry-After: 1\`${r.why ? ` (it said: ${r.why})` : ''}. A service paces its callers that way when nothing is wrong. Wait the seconds \`Retry-After\` names and send the same request again, a few times at most, for every call the bundle makes: put it in the one function that calls the service. The stand-in needs no change for this`

/** Whether a copy failed on what the trial checks, not by failing to load or to run. */
export const caught = (r: Awaited<ReturnType<Again>>, replay: Replay): boolean =>
  !r.ok && r.loaded && !r.rateLimited && replay.seen.unknown === 0
  && (r.expectToolCalled === false || r.expectTextFound === false || Boolean(r.screen?.some(s => !s.ok)))

export interface CopyRuns { /** The breaks tried. */ tried: number; /** The break the trial failed on. */ caught?: string; /** The breaks it passed with. */ passed: string[] }

/** The same trial on broken copies, until one fails it. `on` runs it on a copy. */
export async function copyRuns(exchanges: readonly Exchange[], mutants: readonly Mutant[], on: (m: Mutant, replay: Replay) => ReturnType<Again>): Promise<CopyRuns> {
  const out: CopyRuns = { tried: 0, passed: [] }
  for (const m of mutants) {
    const replay = replayOf(exchanges)
    const r = await on(m, replay)
    out.tried++
    if (caught(r, replay)) { out.caught = m.what; break }
    if (r.ok) out.passed.push(m.what)
  }
  return out
}
