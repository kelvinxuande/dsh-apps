/**
 * Broken copies of a bundle, made by the host, to find out whether its checks can fail.
 *
 * A check that passes proves something only if it would have failed on a broken bundle. The
 * builder's own broken twin is one copy, broken where the builder chose. Here the host breaks the
 * bundle's source itself, one change per copy (a mutant). A connector's code is broken in the ways
 * connectors go wrong:
 *
 *   first-page        a loop that pages through results stops after its first pass
 *   no-credential     the Authorization header is sent empty
 *   error-as-success  a check of the response's status is skipped
 *   drop-field        a field is left out of a mapped object
 *   swap-fields       two fields of a mapped object change places
 *
 * and an app's screen (its `client.js`, from the `App` component on, so that the look kit above it is
 * left alone) in the ways screens do:
 *
 *   dead-control      a button, a form or a field no longer does anything when used
 *   stale-screen      what the screen was given is not put on it
 *   unsent-field      a field is left out of what the screen sends
 *
 * The verifier's specs (verifier.ts) are run on each copy of a connector, and the evaluator's journeys
 * (evaluator.ts) on each copy of an app, where the count is reported and binds nothing. A copy that fails one is killed. A copy
 * that does not load shows nothing and is left out, and so is a copy of a connector that answers every spec
 * and calls the service exactly as the unbroken connector did. A broken screen that passes is never left
 * out: a user would meet the break, so the journeys missed it. The kill rate is killed over (killed + survived).
 *
 * Text operators, not a parser: a site they cannot find is skipped, and a change that breaks the
 * syntax makes a copy that does not load, which is left out.
 */

import type { Written } from './evaluator.js'
import { isCheck } from './screen.js'
import type { Exchange } from './tap.js'

export interface Mutant { control?: Change['control']; site?: string; paging?: boolean; op: string; file: string; text: string; /** The change, for the record: never shown to the builder. */ what: string; /** A break in a screen, which a user would meet: a copy that passes is a miss, never left out. */ seen?: true }

const isQuote = (c: string) => c === '"' || c === "'" || c === '`'

/** The index of the quote that closes the string opening at `i`, escapes skipped. */
function stringEnd(text: string, i: number, to = text.length): number {
  const q = text[i]
  for (i++; i < to && text[i] !== q; i++) if (text[i] === '\\') i++
  return i
}

/** The indexes of the commas between `from` and `to` on the level they start at, strings skipped. */
function topCommas(text: string, from: number, to: number): number[] {
  const cuts: number[] = []
  for (let i = from, depth = 0; i < to; i++) {
    const c = text[i]!
    if (isQuote(c)) { i = stringEnd(text, i, to); continue }
    if ('({['.includes(c)) depth++
    else if (')}]'.includes(c)) depth--
    else if (c === ',' && depth === 0) cuts.push(i)
  }
  return cuts
}

/** The index of the brace that closes the one at `open`, strings, templates and comments skipped; -1 when there is none. */
export function closing(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const c = text[i]!
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return -1; continue }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2); if (i < 0) return -1; i++; continue }
    if (isQuote(c)) { i = stringEnd(text, i); continue }
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i
  }
  return -1
}

const lineOf = (text: string, at: number) => text.slice(0, at).split('\n').length

/** Every loop whose body can run more than once on what the service answers: `while`, `do`, `for (;;)`, `for await`. */
function firstPage(text: string): Change[] {
  const out: Change[] = []
  for (const m of text.matchAll(/\b(?:while\s*\([^)]*\)|for\s*(?:await\s*)?\([^)]*\)|do)\s*\{/g)) {
    // A loop over a list in hand (`for (const x of xs)`) is not paging; `for await` and a `for` with a test are.
    if (/^for\s*\(\s*(?:const|let|var)\s+[^;]*\b(?:of|in)\b/.test(m[0])) continue
    // Nor is reading the body of a request sent to the bundle: a small one comes in one piece.
    if (/\bof\s+(?:req|request)\s*\)/.test(m[0])) continue
    const open = m.index + m[0].length - 1
    const close = closing(text, open)
    if (close < 0) continue
    const line = lineOf(text, m.index)
    const name = text.slice(0, m.index).match(/\bfunction\s+\w+\s*\(/g)?.at(-1)?.match(/\bfunction\s+(\w+)/)?.[1]
    out.push({ text: `${text.slice(0, close)}; break }${text.slice(close + 1)}`, what: `the loop at line ${line} stops after its first pass`, site: name ? `${name}:${line}` : String(line), loop: text.slice(m.index, close) })
  }
  return out
}

function noCredential(text: string): { text: string; what: string }[] {
  const m = /(['"`]?authorization['"`]?\s*:\s*)(`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|[^,}\n]+)/i.exec(text)
  return m ? [{ text: `${text.slice(0, m.index)}${m[1]}''${text.slice(m.index + m[0].length)}`, what: `the Authorization header at line ${lineOf(text, m.index)} is sent empty` }] : []
}

function errorAsSuccess(text: string): { text: string; what: string }[] {
  const out: { text: string; what: string }[] = []
  for (const m of text.matchAll(/\bif\s*\(\s*(![\w$.?]+\.ok|[\w$.?]+\.status(?:Code)?\s*(?:>=\s*[34]\d\d|!==?\s*2\d\d|>\s*[23]\d\d))\s*\)/g)) {
    out.push({ text: `${text.slice(0, m.index)}if (false)${text.slice(m.index + m[0].length)}`, what: `the status check at line ${lineOf(text, m.index)} is skipped` })
  }
  return out
}

/** The properties of the object a `=> ({ ... })` mapping returns, when each is on one level. */
function mapped(text: string): { at: number; open: number; close: number; props: string[] }[] {
  const out: { at: number; open: number; close: number; props: string[] }[] = []
  for (const m of text.matchAll(/=>\s*\(\s*\{/g)) {
    const open = m.index + m[0].length - 1
    const close = closing(text, open)
    if (close < 0) continue
    const body = text.slice(open + 1, close)
    const props: string[] = []
    let start = 0
    for (const i of topCommas(body, 0, body.length)) { props.push(body.slice(start, i)); start = i + 1 }
    if (body.slice(start).trim()) props.push(body.slice(start))
    if (props.length >= 2 && props.every(p => /^\s*[\w$'"]+\s*:/.test(p))) out.push({ at: m.index, open, close, props })
  }
  return out
}

function dropField(text: string): { text: string; what: string }[] {
  return mapped(text).map(o => {
    const name = o.props.at(-1)!.split(':')[0]!.trim()
    return { text: `${text.slice(0, o.open + 1)}${o.props.slice(0, -1).join(',')}${text.slice(o.close)}`, what: `the field ${name} is left out of the object mapped at line ${lineOf(text, o.at)}` }
  })
}

function swapFields(text: string): { text: string; what: string }[] {
  return mapped(text).flatMap(o => {
    const [a, b] = o.props.map(p => { const i = p.indexOf(':'); return { key: p.slice(0, i), value: p.slice(i + 1) } })
    if (!a || !b || a.value.trim() === b.value.trim()) return []
    const swapped = [`${a.key}:${b.value}`, `${b.key}:${a.value}`, ...o.props.slice(2)]
    return [{ text: `${text.slice(0, o.open + 1)}${swapped.join(',')}${text.slice(o.close)}`, what: `the fields ${a.key.trim()} and ${b.key.trim()} change places in the object mapped at line ${lineOf(text, o.at)}` }]
  })
}

type Change = { text: string; what: string; /** It shows a failure. */ failure?: boolean; site?: string; loop?: string; control?: { change: boolean; label?: string } }
type Operator = [string, (text: string) => Change[]]

const OPERATORS: Operator[] = [
  ['first-page', firstPage], ['no-credential', noCredential], ['error-as-success', errorAsSuccess], ['drop-field', dropField], ['swap-fields', swapFields],
]

/** Where an expression that starts at `from` ends: the comma or closing bracket of its own level. */
function expressionEnd(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const c = text[i]!
    if (isQuote(c)) { i = stringEnd(text, i); continue }
    if ('({['.includes(c)) depth++
    else if (')}]'.includes(c)) { if (depth === 0) return i; depth-- }
    else if (c === ',' && depth === 0) return i
  }
  return -1
}

/** Where the screen's own code starts: the `App` component, below the look kit the scaffold wrote. */
const screenStart = (text: string) => Math.max(0, text.search(/\bfunction\s+App\s*\(|\b(?:const|let|var)\s+App\s*=/))

/** A handler of a click, a submit or a change does nothing. A form still does not leave the page. */
function deadControl(text: string): Change[] {
  const out: Change[] = []
  const from = screenStart(text)
  for (const m of text.slice(from).matchAll(/\b(onClick|onSubmit|onChange)\s*:\s*/g)) {
    const start = from + m.index + m[0].length
    let end = expressionEnd(text, start)
    while (end > start && /\s/.test(text[end - 1]!)) end--
    if (end <= start) continue
    const label = /^\s*,?\s*}\s*,\s*(?:Icon\([^)]*\)\s*,\s*)?['"]([^'"]+)['"]/.exec(text.slice(end))?.[1]
    const control = { change: m[1] === 'onChange', ...(label ? { label } : {}) }
    out.push({ control, text: `${text.slice(0, start)}event => { event?.preventDefault?.() }${text.slice(end)}`, what: `the ${m[1]} handler at line ${lineOf(text, start)} does nothing` })
  }
  return out
}

/** A value that only empties or resets a piece of state: not something the screen was given. */
const RESET = /^\s*(?:''|""|``|true|false|null|undefined|\[\s*\]|\{\s*\}|-?\d+)\s*$/

/** A fixed text that says to wait: the answer takes its place, so no check can count on seeing it. */
const WAITING = /^\s*(['"`])[^'"`]*(?:…|\.\.\.)\1\s*$/

/** A call that puts into the screen's state what it was given (an answer, a list, a count) is left out. */
function staleScreen(text: string): Change[] {
  const out: Change[] = []
  const from = screenStart(text)
  // A sidebar can name its component something other than App. The look kit's own state is styling.
  const kitSetter = text.includes('client.kit.js') ? text.match(/\[\s*\w+\s*,\s*(set\w+)\s*\]\s*=\s*React\.useState\(kit\)/)?.[1] : undefined
  // State the screen never reads shows nothing, whatever is put into it.
  const unread = new Set([...text.matchAll(/\[\s*(\w+)\s*,\s*(set\w+)\s*\]\s*=\s*React\.useState\(/g)].filter(s => text.match(new RegExp(`(?<![\\w$.])${s[1]}(?![\\w$])`, 'g'))!.length === 1).map(s => `${s[2]}(`))
  for (const m of text.slice(from).matchAll(/(?<![\w$.])set[A-Z][\w$]*\(/g)) {
    if (m[0] === kitSetter + '(' || unread.has(m[0])) continue
    const open = from + m.index + m[0].length - 1
    const close = expressionEnd(text, open + 1)
    if (close < 0 || text[close] !== ')') continue
    const given = text.slice(open + 1, close)
    // What the user typed is the field's own doing (dead-control); a reset shows nothing new.
    if (RESET.test(given) || WAITING.test(given) || /\.target\.(?:value|checked|files)\b/.test(given)) continue
    const failure = /\berror\s*:(?!\s*(?:''|""|null\b|undefined\b))/.test(given)
    out.push({ ...(failure ? { failure } : {}), text: `${text.slice(0, from + m.index)}void 0${text.slice(close + 1)}`, what: `${m[0].slice(0, -1)} at line ${lineOf(text, open)} no longer puts on the screen what it was given` })
  }
  // What the screen was asked for comes before what it says when something fails: a journey seldom meets a failure.
  const fails = (c: Change) => c.failure || /^set\w*(?:Error|Fail|Problem|Warning)/i.test(c.what)
  return [...out.filter(c => !fails(c)), ...out.filter(fails)]
}

/** The last field of an object the screen sends as JSON is left out. */
function unsentField(text: string): Change[] {
  const out: Change[] = []
  const from = screenStart(text)
  for (const m of text.slice(from).matchAll(/JSON\.stringify\(\s*\{/g)) {
    const open = from + m.index + m[0].length - 1
    const close = closing(text, open)
    if (close < 0) continue
    const last = topCommas(text, open + 1, close).at(-1)
    if (last === undefined || !text.slice(last + 1, close).trim()) continue
    const name = /^\s*['"]?([\w$]+)/.exec(text.slice(last + 1, close))?.[1] ?? 'the last one'
    // An object that names the button pressed is sent by that button alone.
    const label = /\baction\s*:\s*(['"`])([^'"`]+)\1/.exec(text.slice(open, close))?.[2]
    out.push({ ...(label ? { control: { change: false, label } } : {}), text: `${text.slice(0, last)} ${text.slice(close)}`, what: `the field ${name} is left out of what is sent at line ${lineOf(text, open)}` })
  }
  return out
}

const SCREEN_OPERATORS: Operator[] = [['dead-control', deadControl], ['stale-screen', staleScreen], ['unsent-field', unsentField]]

/** A bundle's screen: the browser half the scaffold names `client.js`. */
export const isScreen = (file: string) => /(^|[\\/])client\.js$/.test(file)

/**
 * The mutants of a bundle's source files, at most `limit`: one of each operator first, then
 * further sites, so that a short list still covers every kind of break the source has a place for.
 * A screen is broken as a screen, before the other files are broken as a connector's code.
 */
export function mutantsOf(sources: readonly { file: string; text: string }[], limit = 8, markers: readonly string[] = []): Mutant[] {
  const made = (ops: Operator[], files: typeof sources, seen: boolean): Mutant[][] => ops.map(([op, make]) => files.flatMap(s =>
    make(s.text).filter(m => m.text !== s.text).map(({ loop, failure: _, ...m }) => ({
      op, file: s.file, ...m, ...(seen ? { seen: true as const } : {}),
      ...(loop && markers.some(key => loop.includes(key)) ? { paging: true } : {}),
    }))))
  const byOp = [...made(SCREEN_OPERATORS, sources.filter(s => isScreen(s.file)), true), ...made(OPERATORS, sources.filter(s => !isScreen(s.file)), false)]
  for (const list of byOp) list.sort((a, b) => Number(!!b.paging) - Number(!!a.paging))
  const out: Mutant[] = []
  for (let round = 0; out.length < limit && byOp.some(list => list.length > round); round++) for (const list of byOp) if (list[round] && out.length < limit) out.push(list[round]!)
  return out
}

/** Use only a pagination field that led to another read of the same collection. The
 * value is transient, so only the field name is used for prioritizing loops.
 */
export function pageMarkers(recorded: readonly Exchange[]): string[] {
  const keys = new Set<string>()
  for (const [i, page] of recorded.entries()) {
    const next = recorded[i + 1]
    if (!next || page.method !== 'GET' || next.method !== 'GET' || page.origin !== next.origin || page.status !== 200 || next.status !== 200) continue
    const from = URL.parse(page.url, page.origin)
    const to = URL.parse(next.url, next.origin)
    if (!from || !to || from.pathname !== to.pathname || from.search === to.search) continue
    let body: unknown
    try { body = JSON.parse(page.answer.toString('utf8')) } catch { continue }
    if (!body || typeof body !== 'object') continue
    for (const [key, value] of Object.entries(body)) {
      if (typeof value !== 'string' || !value || !/next|cursor|continuation/i.test(key)) continue
      if (value === to.href || value === next.url || [...to.searchParams.values()].includes(value)) keys.add(key)
    }
  }
  return [...keys]
}

/** Prefer the affected control. A surviving copy must still face every applicable journey. */
export function journeysForCopy(written: Written, mutant: Mutant): Written {
  if (!mutant.seen || mutant.op === 'stale-screen') return written
  const priority = (j: Written['journeys'][number]) => {
    const actions = j.steps.filter(s => !isCheck(s))
    const label = mutant.control?.label?.toLowerCase()
    if (label && actions.some(s => [s.label, s.text].some(t => t?.toLowerCase() === label))) return 3
    const field = actions.some(s => s.action === 'type' || s.action === 'upload')
    if (mutant.control?.change || mutant.op === 'unsent-field') return field ? 2 : actions.length ? 1 : 0
    return actions.some(s => s.action === 'click') ? 2 : 0
  }
  return { ...written, journeys: [...written.journeys].sort((a, b) => priority(b) - priority(a)) }
}

/** The broken control is used only by journeys with a starting point of their own, which no copy is run on. */
export function onlyApart(written: Written, mutant: Mutant): boolean {
  const label = mutant.control?.label?.toLowerCase()
  if (!label) return false
  const uses = written.journeys.filter(j => j.steps.some(s => !isCheck(s) && [s.label, s.text].some(t => t?.toLowerCase() === label)))
  return uses.length > 0 && uses.every(j => j.setup)
}

/** What a run of the specs on one copy showed. */
export interface CopyRun { /** Some spec could not run because the copy did not load. */ unloadable: boolean; /** It loaded, and its run says nothing of the break: it sent a request the recording lacks, or no journey that uses the broken control is run on copies. */ unscored?: boolean; /** Every spec passed and every property held. */ passed: boolean; /** What the tools returned and what the service was sent, to tell a copy that changed nothing. */ trace: string }
export interface Kills { made: number; killed: number; survived: number; equivalent: number; unloadable: number; /** Copies that loaded and could not be scored; absent when there are none. */ unscored?: number; /** killed / (killed + survived); undefined when no copy showed anything. */ rate?: number; /** The breaks the checks did not catch, for the record. */ missed: string[] }

/** A kill count without the breaks it missed: what a trial's record keeps. */
export const killCounts = (k: Kills): Omit<Kills, 'missed'> => ({ made: k.made, killed: k.killed, survived: k.survived, equivalent: k.equivalent, unloadable: k.unloadable, ...(k.unscored ? { unscored: k.unscored } : {}), ...(k.rate !== undefined ? { rate: k.rate } : {}) })

/** The least kill rate at which a connector's checks are taken to tell a working connector from a broken one. */
export const KILL_RATE = 0.6

/** Run the checks on every mutant and count. `original` is the unbroken connector's run of the same checks. */
export async function countKills(mutants: readonly Mutant[], original: Pick<CopyRun, 'trace'>, runOn: (m: Mutant) => Promise<CopyRun>, workers: 1 | 2 = 1): Promise<Kills> {
  const k: Kills = { made: mutants.length, killed: 0, survived: 0, equivalent: 0, unloadable: 0, missed: [] }
  // Every copy in this check runs. Wait for both workers before releasing the trial's resources.
  const results: CopyRun[] = []
  for (let i = 0; i < mutants.length; i += workers) {
    const batch = await Promise.allSettled(mutants.slice(i, i + workers).map(runOn))
    for (const item of batch) {
      if (item.status === 'rejected') throw item.reason
      results.push(item.value)
    }
  }
  for (const [index, r] of results.entries()) {
    const m = mutants[index]!
    if (r.unloadable) k.unloadable++
    else if (r.unscored) k.unscored = (k.unscored ?? 0) + 1
    else if (!r.passed) k.killed++
    else if (!m.seen && r.trace === original.trace) k.equivalent++
    else { k.survived++; k.missed.push(`${m.op}: ${m.what} (${m.file})`) }
  }
  if (k.killed + k.survived > 0) k.rate = k.killed / (k.killed + k.survived)
  return k
}

/** Whether a kill count lets the checks stand as proof. No copy that showed anything is no proof either way. */
export const killsEnough = (k: Pick<Kills, 'rate'> | undefined): boolean => k?.rate !== undefined && k.rate >= KILL_RATE

/**
 * The count, for the builder. `what` is what was broken and `checks` what was run on it. `proves`:
 * the rate decides whether a library entry may say `proven` (a connector's does; an app's does not,
 * because a journey covers only what the plan's examples do, evaluator.ts).
 */
export const killsText = (k: Kills, o: { what?: string; checks?: string; proves?: boolean } = {}): string => {
  const what = o.what ?? 'connector'
  const checks = o.checks ?? 'checks'
  const left = k.equivalent + k.unloadable + (k.unscored ?? 0)
  return `Broken copies: the host broke this ${what} ${k.made} way${k.made === 1 ? '' : 's'} and ran the same ${checks} on each. ${k.killed} failed them, ${k.survived} passed them${left ? ` (${left} left out: ${k.equivalent} changed nothing the ${checks} could see, ${k.unloadable} did not load${k.unscored ? `, ${k.unscored} could not be scored` : ''})` : ''}.${k.rate === undefined ? ' That shows nothing either way.' : ` Kill rate ${Math.round(k.rate * 100)}%${killsEnough(k) || o.proves === false ? '' : `, under the ${Math.round(KILL_RATE * 100)}% at which the ${checks} count as proof: the library entry stays \`proposed\`. This is a weakness of the ${checks}, not of the ${what}, and not yours to fix`}.`}${o.proves === false ? ' Nothing is held to this count: it says what these breaks showed, and no more.' : ''}`
}
