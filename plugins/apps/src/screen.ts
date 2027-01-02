/**
 * A screen trial: open a throwaway web profile's page in the installed Chrome, headless, and do
 * what a user would (click, type, choose a file), then check what the page shows. A boot trial
 * shows only that a UI bundle loads; a panel whose button is not wired up loads just as well.
 *
 * Chrome is driven over its debugging protocol with Node's own WebSocket: no new dependency. The
 * Desktop app's Electron is not an option, since plugins run in its Node mode, which has no
 * windows. The Chrome found may be newer than the Desktop app's Chromium.
 */
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

/** One thing a user does or sees. An element is named by `selector` (CSS), or as a user would: a field by its `label`, a button or link by its visible `text`. */
export interface ScreenStep {
  /** reopen: leave the app, load the page afresh and open the app from its tile again. What the app saved is still there. */
  action: 'open' | 'reopen' | 'click' | 'type' | 'upload' | 'expect' | 'gone'
  /** open: a path in the app (`/`, `/settings`). */
  path?: string
  selector?: string
  /** click, expect: identify a repeated control or result by visible text in its row. */
  row?: string
  /** type, click: the field's label, placeholder or aria-label. */
  label?: string
  /** click: the visible text of what to click. type: the text the field is left holding, in place of what it held. expect: text that must be shown (in `selector` when given, else anywhere on the page). gone: text the act before it must have taken off the page. */
  text?: string
  /** upload: the file to choose, an absolute path, or several of them for a field that takes more than one. The file field is named by `selector` or `label` (dsh's own page has a file field, so it is seldom the only one). */
  file?: string | string[]
  /** expect, gone: how many seconds the text may take to show, or to go (default 10, at most MAX_WITHIN), for a result a model or a service takes time over. */
  within?: number
  /** What the step is, in words, for a step whose selector says little to a reader. Set by the trial for its own steps. */
  says?: string
}

/**
 * What a user does to reach an app's screen: the Apps item in the sidebar, then the app's tile.
 * A trial of an app on the Apps page takes these before the steps it was given.
 */
export const openAppSteps = (id: string): ScreenStep[] => [
  { action: 'click', selector: 'button[aria-label="Apps"]', says: 'open the Apps page from the sidebar' },
  { action: 'click', selector: `[data-apps-app=${JSON.stringify(id)}]`, says: `open the app from its tile on the Apps page` },
]

/** The steps that check the screen; every other is something the user does. */
export const isCheck = (s: { action?: string }): boolean => s.action === 'expect' || s.action === 'gone'

/** How many seconds an "expect" that names none waits in an app whose own model call may write what it looks for. */
const MODEL_WITHIN = 120

/**
 * The steps of an app that calls the Harness's model, with time for the model in each "expect" that
 * names none. After a "reopen" the usual wait stays: what was saved is there at once, and a screen that
 * has it written again is not.
 */
export const withModelTime = (steps: readonly ScreenStep[]): ScreenStep[] => steps.map((s, i) =>
  !isCheck(s) || s.within !== undefined || steps.slice(0, i).findLast(x => !isCheck(x))?.action === 'reopen' ? s : { ...s, within: MODEL_WITHIN })

/**
 * How often a page's text shows a wanted text, whatever its case. Text that runs on into a longer
 * word or number is another text: "1 charge" is not shown by "1 charges", nor "2 notes" by "12 notes".
 * Only a letter beside a letter or a digit beside a digit runs on, so a count set against its word with
 * no space ("3notes") still shows "3", and a script written without spaces is matched as it stands.
 * It also runs in the page, from its source: it may use nothing outside itself.
 */
export function timesShown(page: string, wanted: string): number {
  const text = page.toLowerCase()
  const want = wanted.trim().toLowerCase()
  if (!want) return 0
  const kinds = [/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u, /\p{Nd}/u]
  const runsOn = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && kinds.some(k => k.test(a) && k.test(b))
  let times = 0
  for (let at = text.indexOf(want); at >= 0;) {
    const end = at + want.length
    const whole = !runsOn(text[at - 1], want[0]) && !runsOn(want[want.length - 1], text[end])
    if (whole) times++
    at = text.indexOf(want, whole ? end : at + 1)
  }
  return times
}

/** The longest an "expect" step waits, in seconds. */
const MAX_WITHIN = 180

/** One picture of the screen as the steps left it. */
export interface ScreenShot { /** `wide-light`, `wide-dark` or `narrow-light`. */ name: string; path: string; width: number; height: number; scheme: 'light' | 'dark' }

/** The pictures a trial takes for the builder to look at: the window a user has, the same in dark, and a narrow one. */
export const SHOTS: readonly { name: string; width: number; scheme: 'light' | 'dark' }[] = [
  { name: 'wide-light', width: 1280, scheme: 'light' },
  { name: 'wide-dark', width: 1280, scheme: 'dark' },
  { name: 'narrow-light', width: 480, scheme: 'light' },
]

export interface ScreenResult {
  ok: boolean
  /** With `shots`: the pictures taken, and what could not be taken. */
  shots?: ScreenShot[]
  shotsNote?: string
  /** note: what a step that passed could not tell apart, such as two controls with the words it clicked. */
  steps: { step: string; ok: boolean; detail?: string; note?: string }[]
  /**
   * How many of the steps asked for passed, of how many there were: a screen's partial credit, for a
   * benchmark to score a run that failed by how far it got. The contract check is not one of them, so
   * `passed` is at most `total`; a screen that never opened scores 0.
   */
  passed: number
  total: number
  /** Uncaught errors the page threw while the steps ran. */
  pageErrors: string[]
  /** With `contract`: the plan's controls the screen showed at some moment of the steps, by label, and those it did not. */
  controls?: { shown: string[]; missing: string[] }
  /** dsh's own notice that the page's plugins did not load, with its reasons. */
  loadFailure?: string
  setupError?: string
}

const CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
]

/** A Chromium-family browser on this machine ($APPS_CHROME names one), or undefined. */
export function findChrome(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return [env.APPS_CHROME, ...CANDIDATES].find(p => p && existsSync(p))
}

export const NO_CHROME = 'no Chrome, Chromium, Edge or Brave was found on this machine, so the screen cannot be tried (set APPS_CHROME to a Chromium-family browser). Tell the user the screen is untested; do not call it working'

/** The files an "upload" step chooses: one field may take several, so `file` is a path or a list of them. */
export const filesOf = (s: ScreenStep): string[] => (s.file === undefined ? [] : Array.isArray(s.file) ? s.file : [s.file])

export const describeStep = (s: ScreenStep) => s.says ? s.says : s.action === 'open' ? `open ${s.path ?? '/'}`
  : s.action === 'reopen' ? 'leave the app and open it again'
  : s.action === 'type' ? (s.text ? `type "${s.text.slice(0, 60)}" into ` : 'clear ') + (s.selector ?? `the field "${s.label ?? ''}"`)
  : s.action === 'click' ? `click ${s.selector ?? `"${s.text ?? s.label ?? ''}"`}${s.row ? ` in the row "${s.row}"` : ''}`
  : s.action === 'upload' ? `upload ${filesOf(s).map(f => basename(f)).join(', ')} to ${s.selector ?? (s.label ? `the file field "${s.label}"` : 'the file field')}`
  : `${s.action} "${(s.text ?? '').slice(0, 80)}"${s.row ? ` in the row "${s.row}"` : ''}${s.selector ? ` in ${s.selector}` : ''}${s.within ? ` within ${s.within} s` : ''}`

/**
 * Why a list of steps cannot be a screen trial, or undefined when it can.
 *
 * `opened`: the trial opens the app from its tile on the Apps page before these steps. That is
 * something a user does, so an "expect" may come first: what the app shows once it is open (a
 * list it loads, a count) is the result of opening it. `task`: the trial was also given a task,
 * so a refusal for want of steps says how a task is run without a screen.
 */
export function stepsProblem(steps: readonly ScreenStep[] | undefined, opts: { opened?: boolean; task?: boolean } = {}): string | undefined {
  if (!steps?.length) return `kind "app" needs \`screen\`: the steps a user takes and what the screen must then show${opts.task ? '. To run a task with no screen (an example the user asks for in the chat), give `kind: "task"` with the same task, `expect_tool` and `expect_text`: it counts for the example it names' : ''}`
  for (const s of steps) {
    if (!['open', 'reopen', 'click', 'type', 'upload', 'expect', 'gone'].includes(s.action)) return `screen step action "${String(s.action)}" is not one of open, reopen, click, type, upload, expect, gone`
    if (s.action === 'reopen' && !opts.opened) return 'a "reopen" step is for an app on the Apps page, which the trial opens from its tile'
    if (s.action === 'upload' && (!filesOf(s).length || filesOf(s).some(f => !f?.trim()) || (!s.label && !s.selector))) return 'an "upload" step needs `file` (the path of the file to choose, or a list of paths for a field that takes several: small samples kept with the bundle\'s tests) and `label` or `selector` (the file field: dsh\'s own page has one too, so it must be named)'
    if (s.within !== undefined && (!isCheck(s) || !(s.within > 0 && s.within <= MAX_WITHIN))) return `\`within\` is for an "expect" step or a "gone" one: the seconds its text may take to show or to go, up to ${MAX_WITHIN}`
    if (s.action === 'type' && ((!s.selector && !s.label) || typeof s.text !== 'string')) return 'a "type" step needs `selector` or `label` (the field), and `text` (what to type)'
    if (s.row !== undefined && (!['click', 'expect'].includes(s.action) || !s.row.trim() || !s.text?.trim() || s.selector || s.label)) return 'a row needs a click or expect with visible text and a nonempty row identifier'
    if (s.action === 'click' && !s.selector && !s.text && !s.label) return 'a "click" step needs `selector`, or `text` (the visible text of what to click)'
    if (s.action === 'expect' && !s.text?.trim()) return 'an "expect" step needs `text`: what the screen must show'
    if (s.action === 'gone' && (!s.text?.trim() || s.selector || s.label)) return 'a "gone" step needs `text` and nothing else to name it: what the step before it must take off the screen'
  }
  // A screen that went blank shows nothing either, so text that went proves something only beside text that is there.
  for (const [i, s] of steps.entries()) if (s.action === 'gone') {
    const act = steps.slice(0, i).findLast(x => !isCheck(x))
    if (!act || act.action === 'open' || act.action === 'reopen') return 'a "gone" step says what a click, type or upload took off the screen: put it after one'
    const rest = steps.slice(i + 1), next = rest.findIndex(x => !isCheck(x))
    const after = (next < 0 ? rest : rest.slice(0, next)).filter(x => x.action === 'expect')
    if (!after.length) return `the "gone" step for "${s.text!.trim()}" needs an "expect" after it, before the next step: what the screen still shows, since a screen that went blank has lost that text too`
    if (after.some(x => timesShown(x.text ?? '', s.text!) > 0)) return `"${s.text!.trim()}" cannot be both gone and shown after the same step`
  }
  // A screen trial that only clicks proves nothing: something a user did must change what is shown.
  // Opening the app is such a thing, so steps that only read what the opened app shows are a trial of that.
  const lastAct = steps.findLastIndex(s => s.action === 'reopen' || s.action === 'click' || s.action === 'type' || s.action === 'upload')
  if (lastAct < 0 && !opts.opened) return 'the screen steps do nothing a user would do: add a "click", "type" or "upload" step before the "expect"'
  if (lastAct < 0 && !steps.some(s => s.action === 'expect')) return 'the screen steps check nothing: add an "expect" step that says what the screen must show'
  if (!steps.slice(lastAct + 1).some(s => s.action === 'expect')) return 'the screen steps end without an "expect" after the last click, type, upload or reopen: say what the screen must show once the user has acted'
  // What the page shows before anyone acts is no result.
  const own = steps.flatMap(s => [s.action === 'click' ? s.text : undefined, !isCheck(s) ? s.label : undefined]).filter((t): t is string => Boolean(t?.trim())).map(t => t.toLowerCase())
  const idle = steps.slice(lastAct + 1).filter(s => s.action === 'expect' && !s.selector).find(s => own.some(t => t.includes(s.text!.trim().toLowerCase())))
  if (idle && !steps.slice(lastAct + 1).some(s => s.action === 'gone' || s.action === 'expect' && s !== idle && !own.some(t => t.includes(s.text!.trim().toLowerCase())))) return `the "expect" step's text "${idle.text!.trim()}" is part of a button's or a field's own text in these steps, so the page shows it before anything is done. Expect text that only the result shows (a count's label, a saved name, an error's wording)`
  return undefined
}

// In-page source: whether an element is visible, and what a click by words looks among.
const SHOWN = `el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' }`
const CONTROLS = `'button, a, [role=button], [role=tab], [role=menuitem], input[type=submit], input[type=button], summary, label'`

// Runs in the page. Finds one visible element: by CSS selector, a field by its label, or a control by its text.
const FIND = `(sel, label, text, row) => {
  const shown = ${SHOWN}
  if (sel) return [...document.querySelectorAll(sel)].find(shown) ?? null
  const norm = v => String(v ?? '').trim().toLowerCase()
  const pick = (all, name, want) => all.find(el => name(el) === want) ?? all.find(el => name(el).includes(want)) ?? null
  // An open dialog is all a user can reach: what it holds comes before the page behind it (an app opened from its tile is
  // one, and its button may carry the words of the tile it was opened from).
  const dialog = [...document.querySelectorAll('[aria-modal=true]')].filter(shown).at(-1)
  if (row) {
    const root = dialog ?? document.body
    const controls = [...root.querySelectorAll(${CONTROLS})].filter(shown)
      .filter(el => norm(el.getAttribute('aria-label') ?? el.textContent ?? el.value) === norm(text))
    // Use the smallest visible group containing the identifier and just this matching control.
    const matches = controls.filter(el => {
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        if (controls.some(other => other !== el && parent.contains(other))) return false
        if ((${timesShown})((parent.innerText ?? '').replace(/\\s+/g, ' '), row.replace(/\\s+/g, ' ')) === 1) return true
        if (parent === root) break
      }
      return false
    })
    return matches.length === 1 ? matches[0] : null
  }
  const within = root => {
    if (label) {
      const fields = [...root.querySelectorAll('input, textarea, select, [contenteditable=""], [contenteditable=true], [role=textbox]')].filter(shown)
      const name = el => norm([el.getAttribute('aria-label'), ...[...(el.labels ?? [])].map(l => l.textContent), (el.getAttribute('aria-labelledby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' '), el.getAttribute('placeholder'), el.getAttribute('name')].filter(Boolean).join(' | '))
      const exact = fields.find(el => name(el).split(' | ').includes(norm(label)))
      return exact ?? pick(fields, name, norm(label))
    }
    const controls = [...root.querySelectorAll(${CONTROLS})].filter(shown)
    return pick(controls, el => norm(el.getAttribute('aria-label') ?? el.textContent ?? el.value), norm(text))
  }
  return (dialog && within(dialog)) ?? within(document)
}`

/**
 * How many shown controls a click by words could mean: those whose name is exactly those words, where
 * FIND looks (an open dialog, else the page). FIND presses the first; a person could have meant any.
 */
const SAME_NAME = `(text) => {
  const shown = ${SHOWN}
  const norm = v => String(v ?? '').trim().toLowerCase()
  const dialog = [...document.querySelectorAll('[aria-modal=true]')].filter(shown).at(-1)
  const count = root => [...root.querySelectorAll(${CONTROLS})].filter(shown).filter(el => norm(el.getAttribute('aria-label') ?? el.textContent ?? el.value) === norm(text)).length
  return (dialog && count(dialog)) || count(document)
}`

/**
 * What a click at an element's centre lands on instead of it, in words, or '' when it lands. The
 * element itself, what it holds, what holds it and a label's own box all count as landing.
 */
const COVERED = `el => {
  const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
  if (hit && (hit === el || el.contains(hit) || hit.contains(el) || el.control === hit)) return ''
  if (!hit) return 'nothing: it is outside the window'
  const words = (hit.getAttribute('aria-label') || hit.innerText || hit.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 60)
  return '<' + hit.tagName.toLowerCase() + '>' + (words ? ' "' + words + '"' : '')
}`

/** The note on a click whose words more than one control has. */
const sameNameNote = (text: string, n: number) => `${n} controls on the screen read "${text}", and the first of them in the page's order was pressed. If they do different things, a person cannot tell which one to use either: give each its own words`

// Runs in the page before its own scripts: counts the fetch and XMLHttpRequest calls that have not been answered yet
// (a fetch is answered when its response begins, so a stream the page keeps open does not count for long).
const WATCH = `(() => {
  if (window.__appsOut !== undefined) return
  window.__appsOut = 0
  const done = () => { window.__appsOut = Math.max(0, window.__appsOut - 1) }
  const f = window.fetch
  if (f) window.fetch = function (...args) { window.__appsOut += 1; const p = f.apply(this, args); p.then(done, done); return p }
  const send = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.send = function (...args) { window.__appsOut += 1; this.addEventListener('loadend', done, { once: true }); return send.apply(this, args) }
})()`

/** How long the page must have been still, and the longest a step waits for that, in ms. */
const STILL_MS = 250
const SETTLE_MS = 5_000

// Runs in the page after a step acted: resolves once no request is out and nothing on the page has changed for a
// moment, or when the wait is up. A person sees the answer to a click before the next one; steps a few milliseconds
// apart would type into a field the page is about to empty, or press a button that is still greyed out.
/** What counts as a row of a list or a table. */
const ROWS = 'tr, [role=row], li, article, [role=listitem]'

/** In the page: the rows that hold an identifier once, among some elements with their texts. A row inside another is the one meant. The page puts a tab between two cells, where an identifier taken from both has a space. */
const ROW_OF = `(pairs, row) => {
  const times = ${timesShown.toString()}
  const spaced = v => v.replace(/\\s+/g, ' ')
  const held = pairs.filter(([el, t]) => el.matches(${JSON.stringify(ROWS)}) && times(spaced(t), spaced(row)) === 1).map(([el]) => el)
  return held.filter(el => !held.some(other => other !== el && el.contains(other)))
}`

/**
 * What the page shows, kept just before a user acts, so that an "expect" after it can tell what the
 * act changed: each shown element and the text it shows. Kept in the page, which a later step reads.
 */
const SNAPSHOT = `(() => { window.__appsBeforeText = document.body.innerText; window.__appsBefore = [...document.body.querySelectorAll('*')].filter(el => !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(el.tagName) && el.checkVisibility?.() !== false).map(el => [el, el.innerText ?? '', ![...el.children].some(c => (c.innerText ?? '').trim()), el.closest(${JSON.stringify(ROWS)})]); return true })()`

/**
 * Whether the act before an "expect" changed what shows its text: the smallest elements that hold the
 * text, read as the words each holds, include words more often now than before the act. So a row
 * that went from "Not refunded" to "Refunded" shows "Refunded" anew, though the page holds the word
 * as often as it did; and a page drawn again from scratch, with the same words, shows nothing new.
 * With `row`, only what that row shows is compared, with what it showed before.
 */
const CHANGED = `(want, row) => {
  const times = ${timesShown.toString()}
  const shown = () => [...document.body.querySelectorAll('*')].filter(el => !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(el.tagName) && el.checkVisibility?.() !== false).map(el => [el, el.innerText ?? ''])
  const smallest = pairs => { const holding = pairs.filter(([, t]) => times(t, want) > 0); return holding.filter(([el]) => !holding.some(([other]) => other !== el && el.contains(other))).map(([, t]) => t.trim().toLowerCase().replace(/\\s+/g, ' ')) }
  const count = list => list.reduce((m, t) => m.set(t, (m.get(t) ?? 0) + 1), new Map())
  // The panel an app opens in is new with the act that opened it, and so is all it shows, whatever the page behind it shows too.
  const old = new Set((window.__appsBefore ?? []).map(([el]) => el))
  if ([...document.querySelectorAll('.appspage-body')].some(el => !old.has(el) && times(el.innerText ?? '', want) > 0)) return true
  let before = window.__appsBefore ?? [], now = shown()
  if (row) {
    const rowOf = ${ROW_OF}
    const were = rowOf(before, row), are = rowOf(now, row)
    before = before.filter(([el, , , within]) => were.some(r => r.contains(el) || (within && r.contains(within))))
    now = now.filter(([el]) => are.some(r => r.contains(el)))
  }
  const was = count(smallest(before))
  for (const [t, n] of count(smallest(now))) if (n > (was.get(t) ?? 0)) return true
  return false
}`

/** The texts the page shows now and did not, or not as often, before the last act: what an "expect" after it could name. */
const NEW_TEXTS = `(() => {
  const leaf = el => ![...el.children].some(c => (c.innerText ?? '').trim())
  const texts = pairs => pairs.map(([, t]) => t.trim().replace(/\\s+/g, ' ')).filter(t => t && t.length <= 120)
  const count = list => list.reduce((m, t) => m.set(t, (m.get(t) ?? 0) + 1), new Map())
  const was = count(texts((window.__appsBefore ?? []).filter(([, , alone]) => alone)))
  const now = count(texts([...document.body.querySelectorAll('*')].filter(el => !/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|OPTION)$/.test(el.tagName) && el.checkVisibility?.() !== false && leaf(el)).map(el => [el, el.innerText ?? ''])))
  return [...now].filter(([t, n]) => n > (was.get(t) ?? 0)).map(([t]) => t).slice(0, 6)
})()`

const SETTLED = `new Promise(resolve => {
  const start = performance.now()
  let last = start
  const seen = new MutationObserver(() => { last = performance.now() })
  seen.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  const look = () => {
    const now = performance.now()
    if (window.__appsOut > 0 && now - start < ${SETTLE_MS}) { last = now; return setTimeout(look, 50) }
    if (now - last >= ${STILL_MS} || now - start >= ${SETTLE_MS}) { seen.disconnect(); return resolve(true) }
    setTimeout(look, 50)
  }
  setTimeout(look, 50)
})`

// Runs in the page. Finds a file field, shown or not (a styled upload hides the real one): by CSS selector, by its label, or the only one there is.
const FIND_FILE = `(sel, label) => {
  const all = [...document.querySelectorAll('input[type=file]')]
  if (sel) { const el = document.querySelector(sel); return el && el.matches('input[type=file]') ? el : el?.querySelector?.('input[type=file]') ?? null }
  if (!label) return all.length === 1 ? all[0] : null
  const norm = v => String(v ?? '').trim().toLowerCase()
  const name = el => norm([el.getAttribute('aria-label'), ...[...(el.labels ?? [])].map(l => l.textContent), el.getAttribute('name'), el.closest('label')?.textContent].filter(Boolean).join(' | '))
  return all.find(el => name(el).split(' | ').includes(norm(label))) ?? all.find(el => name(el).includes(norm(label))) ?? null
}`

// Runs in the page. For each control the plan names, says what is on the screen in its place: its
// own kind, another kind, or nothing. A file field is looked for whether it is shown or not, as a
// styled upload hides the real one; everything else must be visible, since a user acts on it.
const CONTRACT = `controls => {
  const norm = v => String(v ?? '').trim().toLowerCase()
  const shown = ${SHOWN}
  const dialog = [...document.querySelectorAll('[aria-modal=true]')].filter(shown).at(-1)
  const root = dialog ?? document
  const kindOf = el => {
    // A label is not a control: it is the words of the one it labels, which a user acts on.
    if (el.tagName === 'LABEL') { const inner = el.control ?? el.querySelector('input, textarea, select'); if (inner) return kindOf(inner) }
    if (el.tagName === 'SELECT' || el.getAttribute('role') === 'combobox' || el.getAttribute('role') === 'listbox') return 'list'
    if (el.tagName === 'INPUT' && el.type === 'file') return 'file'
    if ((el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) || el.getAttribute('role') === 'switch' || el.getAttribute('role') === 'checkbox') return 'checkbox'
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable || el.getAttribute('role') === 'textbox') return 'field'
    return 'button'
  }
  const name = el => norm([el.getAttribute('aria-label'), ...[...(el.labels ?? [])].map(l => l.textContent), (el.getAttribute('aria-labelledby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' '), el.getAttribute('placeholder'), el.getAttribute('name'), el.closest('label')?.textContent].filter(Boolean).join(' | '))
  const pick = (all, of, want) => all.find(el => norm(of(el)).split(' | ').includes(want)) ?? all.find(el => norm(of(el)).includes(want)) ?? null
  const fields = [...root.querySelectorAll('input, textarea, select, [contenteditable=""], [contenteditable=true], [role=textbox], [role=combobox], [role=switch], [role=checkbox]')].filter(el => (el.tagName === 'INPUT' && el.type === 'file') || shown(el))
  const buttons = [...root.querySelectorAll('button, a, [role=button], input[type=submit], input[type=button], summary, label')].filter(shown)
  return controls.map(c => {
    const want = norm(c.label)
    const field = pick(fields, name, want)
    const button = pick(buttons, el => el.getAttribute('aria-label') ?? el.textContent ?? el.value, want)
    // A label element carries its field's words, so for a field the field itself comes first; for a button, the button.
    const el = c.kind === 'button' ? (button ?? field) : (field ?? button)
    const options = el && el.tagName === 'SELECT' ? [...el.options].map(o => o.text.trim()) : []
    return { label: c.label, kind: c.kind, ...(el ? { is: kindOf(el), ...(options.length ? { options } : {}) } : {}) }
  })
}`

/** The step a contract check is recorded as, among the steps a screen trial took. */
export const CONTRACT_STEP = 'the screen has the controls the plan names'

/** What one control of the plan's screen is on the page: the kind it is (`is`), or nothing found. */
export interface ControlOnScreen { label: string; kind: string; is?: string; options?: string[] }

/**
 * What is wrong between the screen the plan names and the screen as it is, in words a builder can
 * act on; empty when every control is there as its kind. A list is also held to the options the
 * plan says it offers.
 */
export function contractProblems(found: readonly ControlOnScreen[], controls: readonly { label: string; kind: string; options?: string[] }[] = []): string[] {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const out: string[] = []
  for (const c of found) {
    if (!c.is) { out.push(`the screen has nothing labelled "${c.label}", which the plan says is ${c.kind === 'button' ? 'a button' : `a ${c.kind}`}`); continue }
    if (c.is !== c.kind) out.push(`"${c.label}" is ${c.is === 'button' ? 'a button' : `a ${c.is}`} on the screen, and the plan says ${c.kind === 'button' ? 'a button' : `a ${c.kind}`}`)
    const want = controls.find(x => same(x.label, c.label))?.options ?? []
    const missing = want.filter(o => !(c.options ?? []).some(h => same(h, o)))
    if (c.is === 'list' && want.length && missing.length) out.push(`the list "${c.label}" does not offer ${missing.map(o => `"${o}"`).join(', ')}, which the plan says it offers${c.options?.length ? ` (it offers ${c.options.map(o => `"${o}"`).join(', ')})` : ''}`)
  }
  return out
}

type DriveOptions = {
  chrome: string; url: string; steps: readonly ScreenStep[]; stepMs?: number; screenshot?: string
  /** The app's id on the Apps page, for a "reopen". */
  app?: string
  /** A folder for pictures of the screen as the steps left it (SHOTS), for the builder to look at. */
  shots?: string
  /** The controls the plan names, checked on the screen once `after` steps have been taken (the steps that open the app). */
  contract?: { controls: readonly { label: string; kind: string; options?: string[] }[]; after: number }
  signal?: AbortSignal
  onBrowserReady?: (ms: number) => void
  beforeStep?: (step: ScreenStep) => void
  /** An observed fixture mismatch can end an expectation before its timeout. */
  expectIssue?: (step: ScreenStep) => string | undefined
  afterStep?: (step: ScreenStep, index: number) => void
}

/**
 * Do the steps in a headless browser. A browser that dies before any step is tried once more with
 * its own sandbox off: inside another sandbox (macOS sandbox-exec, as the benchmark runs Apps Agent; some
 * containers) Chrome cannot start its own and exits. The page it then opens is the trial's own
 * throwaway dsh profile on loopback.
 */
export async function driveScreen(options: DriveOptions): Promise<ScreenResult> {
  const first = await drive(options, [])
  if (!first.setupError || first.steps.length || options.signal?.aborted) return first
  const second = await drive(options, ['--no-sandbox', '--disable-gpu'])
  return second.setupError ? { ...second, setupError: `${first.setupError}; and with the browser's own sandbox off: ${second.setupError}` } : second
}

async function drive(options: DriveOptions, flags: readonly string[]): Promise<ScreenResult> {
  const started = Date.now()
  const stepMs = options.stepMs ?? 10_000
  const data = await mkdtemp(join(tmpdir(), 'apps-screen-'))
  const child = spawn(options.chrome, ['--headless=new', ...flags, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', '--disable-background-networking', '--disable-component-update', '--disable-sync', `--user-data-dir=${data}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH, HOME: data } })
  const abort = () => { child.kill('SIGKILL') }
  options.signal?.addEventListener('abort', abort, { once: true })
  const done: ScreenResult['steps'] = []
  /** The partial credit of what has run so far: the steps asked for that passed, the contract check apart. */
  const credit = () => ({ passed: done.filter(d => d.step !== CONTRACT_STEP && d.ok).length, total: options.steps.length })
  const pageErrors: string[] = []
  let socket: WebSocket | undefined
  try {
    const endpoint = await new Promise<string>((resolve, reject) => {
      let err = ''
      const timer = setTimeout(() => reject(new Error(`the browser did not start within 30 s: ${err.slice(-300)}`)), 30_000)
      child.stderr!.on('data', (b: Buffer) => { err += b.toString(); const m = err.match(/DevTools listening on (ws:\S+)/); if (m) { clearTimeout(timer); resolve(m[1]!) } })
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`the browser exited (${code}) before it started: ${err.slice(-300)}`)) })
    })
    const ws = socket = new WebSocket(endpoint)
    // Bounded, as every other wait on the browser is: a socket that closes without an error would leave the trial waiting for ever.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('could not connect to the browser within 30 s')), 30_000)
      ws.onopen = () => { clearTimeout(timer); resolve() }
      ws.onerror = ws.onclose = () => { clearTimeout(timer); reject(new Error('could not connect to the browser')) }
    })
    let id = 0
    const pending = new Map<number, [(v: any) => void, (e: Error) => void]>()
    ws.onmessage = event => {
      const m = JSON.parse(String(event.data)) as { id?: number; error?: { message: string }; result?: unknown; method?: string; params?: any }
      if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (p) m.error ? p[1](new Error(m.error.message)) : p[0](m.result) }
      else if (m.method === 'Runtime.exceptionThrown') pageErrors.push(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? '').slice(0, 300))
    }
    // Every command has a limit: a browser that stops answering must fail the trial, not hang it.
    const send = (method: string, params: unknown = {}, sessionId?: string) => new Promise<any>((resolve, reject) => {
      const n = ++id
      const timer = setTimeout(() => { pending.delete(n); reject(new Error(`the browser did not answer ${method} within 30 s`)) }, 30_000)
      pending.set(n, [v => { clearTimeout(timer); resolve(v) }, e => { clearTimeout(timer); reject(e) }])
      ws.send(JSON.stringify({ id: n, method, params, sessionId }))
    })
    ws.onclose = () => { for (const [, p] of pending) p[1](new Error('the browser closed')); pending.clear() }
    const { targetInfos } = await send('Target.getTargets') as { targetInfos: { type: string; targetId: string }[] }
    const { sessionId } = await send('Target.attachToTarget', { targetId: targetInfos.find(t => t.type === 'page')!.targetId, flatten: true }) as { sessionId: string }
    const page = (method: string, params?: unknown) => send(method, params, sessionId)
    await page('Page.enable'); await page('Runtime.enable')
    // Requests the page starts are counted from its first script on, so that a step can wait for the ones it set off.
    await page('Page.addScriptToEvaluateOnNewDocument', { source: WATCH })
    await page('Emulation.setDeviceMetricsOverride', { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false })
    const evaluate = async (expression: string) => (await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }) as { result: { value: unknown } }).result.value
    const until = async <T>(expression: string, ms: number, stop?: () => boolean): Promise<T | undefined> => {
      const end = Date.now() + ms
      for (;;) {
        const v = await evaluate(expression).catch(() => undefined)
        if (v) return v as T
        if (stop?.() || Date.now() > end) return undefined
        await new Promise(r => setTimeout(r, 200))
      }
    }
    const origin = new URL(options.url).origin
    const open = async (url: string) => {
      await page('Page.navigate', { url })
      await until('document.readyState === "complete" && !!document.body', stepMs)
      // Late notices are also checked before each action. Avoid a fixed wait on every page without one.
      if (await until(`!!${NOTICE}`, 350)) await dismiss()
    }
    // dsh covers a fresh profile's page with its preview notice; a user dismisses it once. It can
    // appear after the page is up, so it is looked for before every step, not only on opening.
    // An app opened on the Apps page is a dialog too (client/apps.js): a button of its own with
    // those words is the app's, and only a step presses it.
    const NOTICE = `[...document.querySelectorAll('[role=dialog] button, dialog button')].find(b => !b.closest('.appspage-dialog') && /^(continue|got it|ok)$/i.test(b.textContent.trim()))`
    const dismiss = async () => { if (await evaluate(`!!${NOTICE}`).catch(() => false)) { await evaluate(`${NOTICE}.click()`).catch(() => undefined); await new Promise(r => setTimeout(r, 800)) } }
    options.onBrowserReady?.(Date.now() - started)
    await open(options.url)
    // dsh shows this in place of the app when a client plugin fails to load; no step can pass then.
    const failed = String(await evaluate(`/failed to load plugins/i.test(document.body.innerText) ? document.body.innerText.slice(0, 1200) : ''`).catch(() => '') ?? '')
    if (failed) return { ok: false, ...credit(), steps: done, pageErrors: pageErrors.slice(0, 10), loadFailure: failed.split('\n').map(l => l.trim()).filter(Boolean).filter(l => !/^harness$/i.test(l)).join('\n') }
    // Runs `body` (a function of the element, as source) on the element a step names; null when there is none.
    const onElement = (s: ScreenStep, body: string) => `(() => { const el = (${FIND})(${JSON.stringify(s.selector ?? null)}, ${JSON.stringify(s.label ?? null)}, ${JSON.stringify(s.text ?? '')}, ${JSON.stringify(s.row)}); return el ? (${body})(el) : null })()`
    const centre = (s: ScreenStep) => until<{ x: number; y: number }>(onElement(s, `el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }`), stepMs)
    const click = async (at: { x: number; y: number }) => { for (const type of ['mousePressed', 'mouseReleased']) await page('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 }) }
    // Whether the page was kept (SNAPSHOT) before the last thing the user did, and whether an "expect"
    // since then has shown something that act changed. After an act, the expects up to the next act
    // must between them show its result; each on its own need only be on the page (a row that stayed
    // after a filter), so the last of them waits for the result when none before it showed one.
    let acted = false
    let shownSince = false
    const newTexts = async () => {
      const texts = await evaluate(NEW_TEXTS).catch(() => []) as string[] | undefined
      return texts?.length ? `. What that step changed on the page: ${texts.map(t => `"${t}"`).join(', ')}` : '. That step changed no text on the page'
    }
    // The controls the plan names, looked for from the time the app is open to the last step. One that
    // is there only with something to act on (a row's button, a retry) is not on every screen the app
    // shows, so one not seen is reported and owed to another trial (gate.ts), and is no failure of this
    // one. One that is there as another kind, or a list short of an option, fails it.
    const contract = options.contract
    const seen = new Map<string, ControlOnScreen>()
    const right = (c: ControlOnScreen | undefined) => Boolean(c?.is) && !contractProblems([c!], contract!.controls).length
    let contractAt = -1
    let extra = 0
    const lookForControls = async () => {
      if (!contract || contractAt < 0 || contract.controls.every(c => right(seen.get(c.label)))) return
      const found = await evaluate(`(${CONTRACT})(${JSON.stringify(contract.controls)})`).catch(() => undefined) as ControlOnScreen[] | undefined
      for (const c of found ?? []) if (c.is && !right(seen.get(c.label))) seen.set(c.label, c)
    }
    const startContract = async () => {
      contractAt = done.length
      extra = 1
      done.push({ step: CONTRACT_STEP, ok: true })
      await dismiss()
      await lookForControls()
    }
    const endContract = async (): Promise<ScreenResult['controls']> => {
      if (!contract || contractAt < 0) return undefined
      const missing = () => contract.controls.filter(c => !seen.has(c.label)).map(c => c.label)
      // The last step may have been answered before the rest of the screen was drawn.
      for (let n = 0; n < 5 && missing().length && done.every(d => d.ok); n++) { await new Promise(r => setTimeout(r, 200)); await lookForControls() }
      const problems = contractProblems([...seen.values()], contract.controls)
      const absent = missing()
      done[contractAt] = { step: CONTRACT_STEP, ok: !problems.length, ...(problems.length ? { detail: problems.join('; ') } : {}), ...(absent.length ? { note: `not on the screen during these steps: ${absent.map(l => `"${l}"`).join(', ')}` } : {}) }
      return { shown: contract.controls.map(c => c.label).filter(l => right(seen.get(l))), missing: absent }
    }
    if (contract && contract.after <= 0) await startContract()
    for (const [i, s] of options.steps.entries()) {
      if (contract && contract.after === i && i > 0) await startContract()
      options.beforeStep?.(s)
      const step = describeStep(s)
      await dismiss()
      let detail: string | undefined
      let note: string | undefined
      if (s.action === 'open' || s.action === 'reopen') acted = false
      else if (!isCheck(s)) { acted = Boolean(await evaluate(SNAPSHOT).catch(() => false)); shownSince = false }
      if (s.action === 'open') await open(new URL(s.path ?? '/', origin).href)
      else if (s.action === 'reopen') {
        await open(new URL('/', origin).href)
        for (const press of openAppSteps(options.app ?? '')) {
          await dismiss()
          // What the app shows once it is open again is the step's result, so the page is kept before its tile is pressed.
          acted = Boolean(await evaluate(SNAPSHOT).catch(() => false))
          shownSince = false
          const at = await centre(press)
          if (!at) { detail = `could not ${press.says}: it is not on the page`; break }
          await until(`(${onElement(press, COVERED)}) === ''`, 2_000)
          await click(await centre(press) ?? at)
          await evaluate(SETTLED).catch(() => undefined)
        }
      }
      else if (s.action === 'expect') {
        const want = JSON.stringify(s.text!.trim().toLowerCase())
        const row = s.row ? JSON.stringify(s.row) : undefined
        const inRows = (then: string) => `(() => {
          const shown = ${SHOWN}
          const rows = (${ROW_OF})([...document.querySelectorAll(${JSON.stringify(ROWS)})].filter(shown).map(el => [el, el.innerText]), ${row})
          return ${then}
        })()`
        const where = row ? inRows(`rows.length === 1 ? rows[0].innerText : ''`) : s.selector ? `[...document.querySelectorAll(${JSON.stringify(s.selector)})].map(e => /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) ? String(e.value ?? '') : (e.innerText ?? e.textContent ?? '')).join('\\n')` : 'document.body.innerText'
        const waitMs = s.within ? Math.min(s.within, MAX_WITHIN) * 1000 : stepMs
        const present = `(${timesShown})(${where}, ${want}) > 0`
        const changed = `(${CHANGED})(${want}, ${row ?? 'undefined'})`
        // A selector names where the result goes, so what it holds is taken as the result.
        const owed = acted && !s.selector && !shownSince
        const last = !options.steps[i + 1] || !isCheck(options.steps[i + 1]!)
        const notShown = async () => {
          // Without the one row there is nothing of it to show, so it is the row that is said to be missing.
          const rows = row ? Number(await evaluate(inRows('rows.length')).catch(() => 1)) : 1
          if (rows !== 1) return `not shown within ${waitMs / 1000} s: ${rows ? `${rows} rows on the screen show "${s.row}", so it does not say which` : `no row on the screen (of a table or a list) shows "${s.row}" once, in those words`}. Shown instead: ${String(await evaluate(`document.body.innerText.trim().split(/\\s*\\n\\s*/).filter(Boolean).join(' | ').slice(-400)`).catch(() => '') ?? '') || '(nothing)'}`
          const shown = String(await evaluate(`(${where}).trim().split(/\\s*\\n\\s*/).filter(Boolean).join(' | ').slice(-400)`).catch(() => '') ?? '')
          return s.selector && !await evaluate(`!!document.querySelector(${JSON.stringify(s.selector)})`).catch(() => false) ? `nothing on the page matches ${s.selector}` : `not shown within ${waitMs / 1000} s${await evaluate(`!(${present}) && (${where}).toLowerCase().includes(${want})`).catch(() => false) ? ' as words of its own: the page has it only as part of a longer word or number' : ''}. Shown instead: ${shown || '(nothing)'}`
        }
        const mismatch = () => options.expectIssue?.(s)
        if (!owed || !last) {
          if (!await until(present, waitMs, () => Boolean(mismatch()))) detail = mismatch() ?? await notShown()
          // Not the last: it may show the result, given a moment to; if not, a later expect must.
          else if (owed && await until(changed, Math.min(waitMs, 2_000))) shownSince = true
          else if (s.selector) shownSince = true
        } else if (await until(`(${present}) && ${changed}`, waitMs, () => Boolean(mismatch()))) shownSince = true
        else if (mismatch()) detail = mismatch()
        else if (await evaluate(present).catch(() => false)) detail = `"${s.text!.trim()}" was already on the page before the step that came before this one, in the same words and as often, and no "expect" since that step shows anything it changed, so nothing shows what that step did. Expect text that only the result shows${await newTexts()}`
        else detail = await notShown()
      } else if (s.action === 'gone') {
        const want = JSON.stringify(s.text!.trim().toLowerCase())
        const waitMs = s.within ? Math.min(s.within, MAX_WITHIN) * 1000 : stepMs
        const count = async (text: string) => Number(await evaluate(`(${timesShown})(${text}, ${want})`).catch(() => 0))
        const was = acted ? await count(`window.__appsBeforeText ?? ''`) : 0
        if (!was) detail = `"${s.text!.trim()}" was not on the page before the step that came before this one, so that step cannot have taken it away`
        else if (await until(`(${timesShown})(document.body.innerText, ${want}) === 0`, waitMs)) shownSince = true
        else {
          const left = await count('document.body.innerText')
          detail = left < was ? `"${s.text!.trim()}" is on the page in other places too: that step took away ${was - left} of ${was}, so it does not say what went` : `still shown after ${waitMs / 1000} s: the step before this one did not take "${s.text!.trim()}" off the page`
        }
      } else if (s.action === 'upload') {
        const files = filesOf(s)
        const missing = files.find(f => { try { statSync(f); return false } catch { return true } })
        if (missing !== undefined) detail = `there is no file at ${missing}`
        else {
          const found = `(${FIND_FILE})(${JSON.stringify(s.selector ?? null)}, ${JSON.stringify(s.label ?? null)})`
          await until(`!!${found}`, stepMs)
          const { result } = await page('Runtime.evaluate', { expression: found }) as { result: { objectId?: string } }
          if (!result.objectId) detail = s.selector || s.label ? `no file field (input type="file") on the page matches ${s.selector ?? `the label "${s.label}"`}` : `the page has ${Number(await evaluate(`document.querySelectorAll('input[type=file]').length`).catch(() => 0))} file fields (input type="file"): name the one to use by its \`label\` or \`selector\``
          else {
            // As a user choosing the file would: the field gets it, and its change event fires. Several
            // files are chosen at once, as the picker gives them, since choosing again replaces them.
            // A page may empty the field once it has read the file, so the field is not looked at again.
            await page('DOM.setFileInputFiles', { files, objectId: result.objectId })
          }
        }
      } else {
        const target = s.action === 'type' ? { ...s, text: undefined } : s
        // A click on words no button has, which are an option of a list on the screen, chooses that option: it is what a person
        // told to "click 16:9" does with a list of sizes. Looked for only once no button was found, so a button comes first.
        const CHOOSE = `(() => {
          const want = ${JSON.stringify((s.text ?? '').trim().toLowerCase())}
          if (!want) return false
          const shown = ${SHOWN}
          const dialog = [...document.querySelectorAll('[aria-modal=true]')].filter(shown).at(-1)
          for (const el of [...(dialog ?? document).querySelectorAll('select')].filter(shown)) {
            const option = [...el.options].find(o => o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want)
            if (!option || el.disabled) continue
            el.focus()
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, option.value)
            el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }))
            return true
          }
          return false
        })()`
        const at = await centre(target)
        // Looked for before the act too: pressing a row's button may take it off the screen.
        await lookForControls()
        // A list's own label holds its options' words too, so a click that found only a label or the list itself is tried as a choice first.
        const onList = at && s.action === 'click' && !s.selector ? Boolean(await evaluate(onElement(target, `el => el.tagName === 'LABEL' || el.tagName === 'SELECT'`)).catch(() => false)) : false
        const picked = (!at || onList) && s.action === 'click' && !s.selector && !s.row && Boolean(await evaluate(CHOOSE).catch(() => false))
        // A field for a file takes no typing: the step would type into whatever had the caret before it.
        const fileField = s.action === 'type' && at ? Boolean(await evaluate(onElement(target, `el => el.tagName === 'INPUT' && el.type === 'file'`)).catch(() => false)) : false
        if (picked) { /* chosen from a list */ }
        else if (fileField) detail = `${s.selector ?? `the field labelled "${s.label}"`} is a file field: nothing can be typed into it. A file is chosen with an "upload" step that names a sample file`
        else if (!at && s.row) detail = `expected one visible "${s.text}" in the row "${s.row}". Check the identifier and the control's wording`
        else if (!at) detail = `nothing visible on the page matches ${s.selector ?? (s.label ? `a field labelled "${s.label}"` : `the text "${s.text}"`)}`
        else {
          // A list to choose from takes no typing: the option whose text or value is `text` is chosen, as a user picking it would.
          const chosen = s.action === 'type' ? await evaluate(onElement(target, `el => {
            if (el.tagName !== 'SELECT') return 'not a list'
            const want = ${JSON.stringify((s.text ?? '').trim().toLowerCase())}
            const options = [...el.options]
            const option = options.find(o => o.text.trim().toLowerCase() === want || o.value.toLowerCase() === want) ?? options.find(o => o.text.trim().toLowerCase().includes(want))
            if (!option) return 'no option: ' + options.map(o => o.text.trim()).join(', ')
            el.focus()
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, option.value)
            el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }))
            return 'chosen'
          }`)) as string : 'not a list'
          if (chosen === 'chosen') { /* done */ }
          else if (chosen?.startsWith('no option')) detail = `the list has no option "${s.text}". Its options: ${chosen.slice(11)}`
          else {
            if (s.action === 'click' && !s.selector && !s.row && s.text?.trim()) {
              const n = Number(await evaluate(`(${SAME_NAME})(${JSON.stringify(s.text)})`).catch(() => 0))
              if (n > 1) note = sameNameNote(s.text.trim(), n)
            }
            // A mouse press goes to whatever is on top at that point. A cover that is on its way out is waited for.
            const clear = s.action === 'click' ? await until(`(${onElement(target, COVERED)}) === ''`, 2_000) : true
            if (!clear) {
              const over = String(await evaluate(onElement(target, COVERED)).catch(() => '') ?? '')
              if (over) detail = `${s.selector ?? `"${s.text ?? s.label}"`} is covered: a press on it lands on ${over}. A person cannot press it either`
            }
            if (!detail) await click(s.action === 'click' ? await centre(target) ?? at : at)
          }
          if (s.action === 'type' && chosen === 'not a list') {
            // The click must have put the caret in the field, and the text must end up in it: a field
            // under an overlay takes neither, and a step that typed into nothing must not pass.
            // Typed only when the caret is in that field: text sent elsewhere lands in the field the user was in before.
            // What the field held is selected first, so the text replaces it, as a person who selects a filled field and types over it.
            const focused = await evaluate(onElement(target, `el => { if (document.activeElement !== el) el.focus(); const ok = document.activeElement === el || el.contains(document.activeElement); if (ok) document.execCommand('selectAll'); return ok }`))
            // No text clears the field, as a person selects what a field holds and presses delete: a
            // filter taken off again is a step of its own, and inserting nothing deletes nothing.
            if (focused && s.text) await page('Input.insertText', { text: s.text })
            else if (focused) for (const type of ['keyDown', 'keyUp']) await page('Input.dispatchKeyEvent', { type, key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, nativeVirtualKeyCode: 46 })
            const has = s.text
              ? `el => String(el.value ?? el.textContent ?? '').includes(${JSON.stringify(s.text)})`
              : `el => String(el.value ?? el.textContent ?? '') === ''`
            if (!await until(onElement(target, has), 2_000)) detail = s.text
              ? `the field did not take the text. It holds: "${String(await evaluate(onElement(target, `el => String(el.value ?? el.textContent ?? '').slice(0, 120)`)).catch(() => '') ?? '')}". Something may cover it, or it may be read-only or disabled`
              : `the field did not clear. It holds: "${String(await evaluate(onElement(target, `el => String(el.value ?? el.textContent ?? '').slice(0, 120)`)).catch(() => '') ?? '')}". Something may cover it, or it may be read-only or disabled`
          }
        }
      }
      // A user acts on what the last action left: not while its request is out, nor while the page is still changing.
      if (!detail && (s.action === 'click' || s.action === 'type' || s.action === 'upload')) await evaluate(SETTLED).catch(() => undefined)
      options.afterStep?.(s, i)
      done.push({ step, ok: !detail, ...(detail ? { detail } : {}), ...(note ? { note } : {}) })
      await lookForControls()
      if (detail) break
    }
    const controls = await endContract()
    if (options.screenshot) {
      const shot = await page('Page.captureScreenshot', { format: 'png' }).catch(() => undefined) as { data?: string } | undefined
      if (shot?.data) await writeFile(options.screenshot, Buffer.from(shot.data, 'base64')).catch(() => undefined)
    }
    // What the builder looks at: the screen as the steps left it, passed or not. dsh's theme follows
    // the system's light or dark until the user chooses one, so the browser is told which the system has.
    const shots: ScreenShot[] = []
    let shotsNote: string | undefined
    if (options.shots && done.length) {
      const height = 850
      // How light the page's own surface is, 0 to 1: the first of html, body and dsh's root that has a fill.
      const LIGHT = `(() => { for (const el of [document.body, document.documentElement, document.querySelector('#root, #app, main')]) { if (!el) continue; const m = getComputedStyle(el).backgroundColor.match(/[\\d.]+/g); if (m && (m[3] === undefined || Number(m[3]) > 0)) return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255 } return 1 })()`
      await mkdir(options.shots, { recursive: true }).catch(() => undefined)
      const lightness: Record<string, number> = {}
      for (const want of SHOTS) {
        try {
          await page('Emulation.setDeviceMetricsOverride', { width: want.width, height, deviceScaleFactor: 1, mobile: false })
          await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: want.scheme }] })
          await new Promise(r => setTimeout(r, 500))
          lightness[want.scheme] ??= Number(await evaluate(LIGHT).catch(() => 1))
          // A page that stayed as light in dark as in light did not switch: its picture would say dark and show light.
          if (want.scheme === 'dark' && !(lightness.dark! < (lightness.light ?? 1) - 0.25)) { shotsNote = 'the page did not turn dark when the browser asked for dark, so there is no picture of it in dark: say that dark was not looked at'; continue }
          const shot = await page('Page.captureScreenshot', { format: 'png' }) as { data?: string }
          if (!shot?.data) continue
          const path = join(options.shots, `${want.name}.png`)
          await writeFile(path, Buffer.from(shot.data, 'base64'))
          shots.push({ name: want.name, path, width: want.width, height, scheme: want.scheme })
        } catch { /* a picture is a help, never a reason for a trial to fail */ }
      }
    }
    return { ok: done.length === options.steps.length + extra && done.every(d => d.ok), ...credit(), steps: done, pageErrors: pageErrors.slice(0, 10), ...(controls ? { controls } : {}), ...(shots.length ? { shots } : {}), ...(shotsNote ? { shotsNote } : {}) }
  } catch (error) {
    return { ok: false, ...credit(), steps: done, pageErrors, setupError: (error as Error).message }
  } finally {
    options.signal?.removeEventListener('abort', abort)
    try { socket?.close() } catch { /* already closed */ }
    if (child.exitCode === null) {
      child.kill('SIGTERM')
      await new Promise<void>(resolve => { const hard = setTimeout(() => { child.kill('SIGKILL'); resolve() }, 5_000); child.once('exit', () => { clearTimeout(hard); resolve() }) })
    }
    await rm(data, { recursive: true, force: true }).catch(() => undefined)
  }
}
