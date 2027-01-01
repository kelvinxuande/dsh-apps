#!/usr/bin/env node
// Replay the evaluator's journeys of a finished session through the evaluator's rules as they are now,
// from its run record alone: no model is asked and no browser is opened.
//
//   node bench/journeys-replay.mjs <run record folder> [...more] [--json]
//
// A session keeps, for each evaluator run, every journey's steps as the browser did them
// (trials/<n>/journey-<k>/summary.json). For each failed journey this says what the rules do with it now:
//
//   refused when written   the steps cannot pass on any app (lib/evaluator.js, journeyProblem), so the
//                          model is asked again before a screen is opened;
//   the journey's fault    the screen's own words say the journey was wrong (checkFault): it is written
//                          again once, then set aside, and never counted against the app;
//   the app's              neither: the builder is told the step and what the screen showed.
//
// It shows how many failed runs of a recorded build were the evaluator's own doing, and is the same
// count before and after a change to those rules.
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** A step as a trial's summary words it (lib/screen.js, describeStep), back as a step. The trial's own opening steps give undefined. */
export function stepOf(said) {
  let m
  if ((m = /^type "([\s\S]*)" into the field "([\s\S]*)"$/.exec(said))) return { action: 'type', label: m[2], text: m[1] }
  if ((m = /^click "([\s\S]*)"$/.exec(said))) return { action: 'click', text: m[1] }
  // A field that takes several files is given them in one step, named in order.
  if ((m = /^upload (\S+(?:, \S+)*) to the file field "([\s\S]*)"$/.exec(said))) { const files = m[1].split(', '); return { action: 'upload', label: m[2], file: files.length > 1 ? files : files[0] } }
  if ((m = /^(expect|gone) "([\s\S]*?)"(?: within (\d+) s)?$/.exec(said))) return { action: m[1], text: m[2], ...(m[3] ? { within: Number(m[3]) } : {}) }
  return undefined
}

/** What the rules as they are now do with one recorded journey: `refused`, `fault`, `app` or `passed`. */
export function verdict(journey, app, rules) {
  const steps = journey.steps.map(s => stepOf(s.step)).filter(Boolean)
  const refused = rules.journeyProblem(steps, app)
  if (refused) return { kind: 'refused', why: refused }
  if (journey.ok) return { kind: 'passed' }
  const stopped = journey.steps.find(s => !s.ok)
  const fault = rules.checkFault({ detail: stopped?.detail, why: journey.why })
  return fault ? { kind: 'fault', why: fault } : { kind: 'app', why: `${stopped?.step ?? ''}: ${stopped?.detail ?? journey.why ?? ''}`.slice(0, 200) }
}

/** Every evaluator run of a record folder, each journey with what the rules do with it now. */
export async function replay(dir, rules) {
  const record = JSON.parse(await readFile(join(dir, 'run.json'), 'utf8'))
  const numbers = (await readdir(join(dir, 'trials')).catch(() => [])).map(Number).filter(Number.isFinite).sort((a, b) => a - b)
  const runs = []
  for (const n of numbers) {
    const folder = join(dir, 'trials', String(n))
    const names = (await readdir(folder).catch(() => [])).filter(f => /^journey-\d+$/.test(f)).sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)))
    if (!names.length) continue
    const entry = record.trials.find(t => t.folder === folder || t.folder?.endsWith(`/trials/${n}`))
    const app = basename(entry?.dir ?? '')
    const journeys = []
    for (const name of names) {
      const s = JSON.parse(await readFile(join(folder, name, 'summary.json'), 'utf8').catch(() => '{}'))
      const steps = (s.screen ?? []).filter(x => stepOf(x.step))
      journeys.push({ name, ok: s.ok === true, ...verdict({ ok: s.ok === true, steps, why: s.setupError }, app, rules) })
    }
    const failed = journeys.filter(j => !j.ok)
    runs.push({ trial: n, app, ok: failed.length === 0, journeys,
      // A failed run was the evaluator's own doing when no failed journey of it was the app's.
      ...(failed.length ? { cause: failed.some(j => j.kind === 'app') ? 'app' : 'evaluator' } : {}) })
  }
  const failedRuns = runs.filter(r => !r.ok)
  const all = failedRuns.flatMap(r => r.journeys.filter(j => !j.ok))
  return { session: record.sessionId, runs, counts: { runs: runs.length, failedRuns: failedRuns.length, failedRunsOwnDoing: failedRuns.filter(r => r.cause === 'evaluator').length, failedJourneys: all.length, refused: all.filter(j => j.kind === 'refused').length, fault: all.filter(j => j.kind === 'fault').length, app: all.filter(j => j.kind === 'app').length } }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const dirs = args.filter(a => !a.startsWith('--'))
  if (!dirs.length) { console.error('usage: node bench/journeys-replay.mjs <run record folder> [...more] [--json]'); process.exit(2) }
  const rules = await import('../lib/evaluator.js')
  const out = []
  for (const d of dirs) out.push(await replay(d, rules))
  if (args.includes('--json')) console.log(JSON.stringify(out, null, 2))
  else for (const r of out) {
    const c = r.counts
    console.log(`${r.session}: ${c.runs} evaluator runs, ${c.failedRuns} failed; ${c.failedRunsOwnDoing} of those with no failure of the app's`)
    console.log(`  failed journeys: ${c.failedJourneys} (refused when written now: ${c.refused}; the journey's fault, written again or set aside now: ${c.fault}; the app's: ${c.app})`)
    for (const run of r.runs.filter(x => !x.ok)) for (const j of run.journeys.filter(x => !x.ok)) console.log(`  trial ${run.trial} ${j.name}: ${j.kind}${j.why ? ` (${j.why})` : ''}`)
  }
}
