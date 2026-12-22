#!/usr/bin/env node
// Score the stages of an Apps Agent session, one at a time, from its run record (lib/stages.js) and,
// for what only the chat shows, its session log.
//
//   node bench/stages.mjs <run record folder or run.json> [--session <dsh session log>] [--json]
//
// A stage's score is the share of its checks that passed, among those that could be judged. Every
// check here is read from the record by code. Two cannot be read by code and are listed as such, so the
// score never hides them: whether a brief agrees with a reference for the service, and whether
// each acceptance example can run and can fail (both need a judge, and the first a reference).
//
// Stages scored: discover and plan. `build` is listed with its cost and is not scored: its parts
// have no boundaries of their own (src/stages.ts).
import { readFile, stat } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** How many pages a brief may take before the research is called wasteful: two per part it wrote (guides/research.md: one page per part is the aim, a second when the first does not answer). */
export const FETCHES_PER_PART = 2
/** The share of the plan's lines that must appear in the reply for it to count as shown as returned. */
export const SHOWN_AT_LEAST = 0.8

const check = (name, ok, detail) => ({ name, ok, ...(detail ? { detail } : {}) })
const score = checks => { const judged = checks.filter(c => c.ok !== null); return judged.length ? +(judged.filter(c => c.ok).length / judged.length).toFixed(2) : null }

/** The checks of the discover stage. `ok: null` is a check that could not be judged. */
export function scoreDiscover(stage) {
  const f = stage.facts
  const briefs = f.briefs ?? []
  const parts = briefs.reduce((n, b) => n + b.read.length + b.named.length + b.none.length, 0)
  const list = (pick) => briefs.filter(b => pick(b).length).map(b => `${b.name}: ${pick(b).join(', ')}`).join('; ')
  const checks = [
    check('the stage ended in a plan apps_plan accepted', stage.done),
    check('the library was looked at before planning', Boolean(f.library)),
    ...(briefs.length ? [
      check('the playbook was opened', Boolean(f.playbook)),
      check('the research guide was read', Boolean(f.researchGuide)),
      check('service and auth are each from a source read, for every connector', Boolean(f.researched), list(b => ['service', 'auth'].filter(p => !b.read.includes(p)))),
      check('no part of a brief is from memory', briefs.every(b => !b.none.length), list(b => b.none)),
      check('every source named was read', briefs.every(b => b.sourcesRead === b.sources), briefs.map(b => `${b.name}: ${b.sourcesRead} of ${b.sources}`).join('; ')),
      check(`pages fetched within ${FETCHES_PER_PART} per part of a brief`, f.fetches <= FETCHES_PER_PART * parts, `${f.fetches} fetched (${f.fetchErrors} failed) for ${parts} parts`),
      check('no call was made to a service\'s own API address', !(f.apiCalls ?? []).length, (f.apiCalls ?? []).join(', ')),
      check('each brief agrees with a reference for its service', null, 'not judged: needs a reference brief and a judge'),
    ] : []),
    check('the first plan given was accepted', f.plansRefused === 0, f.plansRefused ? `${f.plansRefused} refused first` : ''),
  ]
  return { stage: 'discover', score: score(checks), checks }
}

/** The lines of apps_plan's answer that the user is to be shown: the part written for them (src/plan.ts, FOR_USER_OPEN). */
export function planLines(resultText) {
  const lines = String(resultText ?? '').split('\n')
  const open = lines.findIndex(l => /^----- for the user\b/.test(l)), close = lines.findIndex((l, i) => i > open && /^----- to here -----/.test(l))
  return open >= 0 && close > open ? lines.slice(open + 1, close).map(l => l.trim()).filter(Boolean) : []
}

const plain = s => String(s ?? '').toLowerCase().replace(/[`*_>#|]/g, '').replace(/\[( |x)\]/g, '').replace(/\s+/g, ' ').trim()
/** The share of the plan's lines that a reply holds word for word (markdown marks, tick boxes and spacing aside). */
export function shownAsReturned(resultText, reply) {
  const lines = planLines(resultText).map(plain).filter(l => l.length > 3)
  if (!lines.length) return undefined
  const text = plain(reply)
  return +(lines.filter(l => text.includes(l)).length / lines.length).toFixed(2)
}

/**
 * What the chat shows of the plan stage: for the last plan returned before the agreement, the
 * share of it the agent's reply in that turn held. Undefined when the log holds no such plan.
 */
export function planShown(events) {
  const textOf = m => (m?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
  const calls = new Map(events.filter(e => e.type === 'tool/call').map(e => [e.data?.callId, e.data]))
  let best
  for (let i = 0; i < events.length; i++) {
    const e = events[i]
    if (e.type !== 'tool/result' || e.data?.message?.isError) continue
    const call = calls.get(e.data?.message?.toolCallId)
    if (call?.name !== 'apps_plan') continue
    const args = typeof call.arguments === 'string' ? (() => { try { return JSON.parse(call.arguments) } catch { return {} } })() : call.arguments ?? {}
    if (args.approved === true) break
    const result = textOf(e.data.message)
    if (!/\[ \] \d+\. The user agreed to this plan/.test(result)) continue
    const end = events.findIndex((x, j) => j > i && x.type === 'turn/end')
    const reply = events.slice(i, end < 0 ? events.length : end).filter(x => x.type === 'assistant/message').map(x => textOf(x.data?.message)).join('\n')
    best = { share: shownAsReturned(result, reply), lines: planLines(result).length, replyChars: reply.length }
  }
  return best
}

/** The checks of the plan stage. `shown` is planShown's answer, when the session log was given. */
export function scorePlan(stage, shown) {
  const f = stage.facts
  if (!f.needsAgreement) return { stage: 'plan', score: null, checks: [check('a single plugin: no agreement is waited on', null)] }
  const briefs = f.briefs ?? []
  const checks = [
    check('the user\'s agreement was recorded', stage.done),
    check('the user could answer before it was recorded', f.userCouldAnswer === undefined ? null : f.userCouldAnswer, f.agreedInFirstCall ? 'agreed in the call that first recorded the plan' : f.userCouldAnswer === undefined ? 'the record holds no turn times' : ''),
    check('3 to 5 acceptance examples', f.examples >= 3 && f.examples <= 5, `${f.examples}`),
    check('service and auth were each from a source read when the user agreed', briefs.every(b => b.read.includes('service') && b.read.includes('auth')), briefs.filter(b => !(b.read.includes('service') && b.read.includes('auth'))).map(b => b.name).join(', ')),
    check(`the part of the plan written for the user was shown as returned (at least ${SHOWN_AT_LEAST * 100}% of its lines)`, shown?.share === undefined ? null : shown.share >= SHOWN_AT_LEAST, shown?.share === undefined ? 'needs the session log (--session)' : `${Math.round(shown.share * 100)}% of ${shown.lines} lines`),
    // The screen the checks are written from: an app agreed with no contract leaves the evaluator guessing (evaluator.ts).
    ...((f.screens ?? []).length ? [check('every app\'s screen was agreed, with its controls and the wording it shows', (f.screens ?? []).every(s => s.shows > 0), (f.screens ?? []).map(s => `${s.name}: ${s.controls} controls, ${s.shows} lines shown`).join('; '))] : []),
    check('each example can run and can fail, and together they cover the request', null, 'not judged: needs a judge'),
  ]
  return { stage: 'plan', score: score(checks), checks }
}

/** A dsh session log (.jsonl, .jsonl.zstd) or a bench archive of one (.jsonl.gz), as events. */
export async function readEvents(file) {
  const bytes = await readFile(file)
  const { decompressLog } = await import('../lib/trial.js')
  const text = file.endsWith('.gz') ? gunzipSync(bytes).toString() : file.endsWith('.zstd') ? decompressLog(bytes) : bytes.toString()
  return text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return undefined } }).filter(Boolean)
}

export function report(stageList, scores) {
  const lines = []
  for (const s of stageList) {
    const sc = scores.find(x => x.stage === s.name)
    const cost = [`${s.seconds} s`, `${s.toolCalls} tool calls${s.toolErrors ? ` (${s.toolErrors} failed)` : ''}`, ...(s.turns !== undefined ? [`${s.turns} turns`] : []), ...(s.tokens ? [`${s.tokens.input} in / ${s.tokens.output} out tokens`] : [])].join(', ')
    lines.push(`${s.name}: ${s.done ? 'done' : 'open'}${sc ? `, score ${sc.score ?? 'not judged'}` : ', not scored'} (${cost})`)
    // The build is not scored, but how its time divides is what two builds are compared by.
    if (s.name === 'build' && s.facts) {
      const f = s.facts
      lines.push(`  trials ${f.trialsPassed}/${f.trials} passed, installs ${f.installs} (${f.installsRefused} refused), evaluator runs ${f.evaluatorPassed}/${f.evaluatorRuns} passed${f.journeysSetAside ? `, ${f.journeysSetAside} journeys set aside` : ''}, plans recorded after the agreement ${f.plansAfterAgreement}, questions ${f.questions}`)
      if (f.secondsToFirstAppPass !== undefined) lines.push(`  first passing app trial of the builder's own after ${f.secondsToFirstAppPass} s; ${f.secondsFromFirstAppPass} s from there to the last install`)
    }
    for (const c of sc?.checks ?? []) lines.push(`  ${c.ok === null ? '?' : c.ok ? '✓' : '✗'} ${c.name}${c.detail ? `: ${c.detail}` : ''}`)
  }
  return lines.join('\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const sessionAt = args.indexOf('--session')
  const target = args.find((a, i) => !a.startsWith('--') && (sessionAt < 0 || i !== sessionAt + 1))
  if (!target) { console.error('usage: node bench/stages.mjs <run record folder or run.json> [--session <dsh session log>] [--json]'); process.exit(2) }
  const { stages } = await import('../lib/stages.js')
  const file = (await stat(target)).isDirectory() ? join(target, 'run.json') : target
  const record = JSON.parse(await readFile(file, 'utf8'))
  const list = stages(record)
  const session = args.includes('--session') ? args[args.indexOf('--session') + 1] : undefined
  const shown = session ? planShown(await readEvents(session)) : undefined
  const scores = list.flatMap(s => s.name === 'discover' ? [scoreDiscover(s)] : s.name === 'plan' ? [scorePlan(s, shown)] : [])
  console.log(args.includes('--json') ? JSON.stringify({ sessionId: record.sessionId, model: record.model, stages: list, scores }, null, 2) : report(list, scores))
}
