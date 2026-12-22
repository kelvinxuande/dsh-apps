// Re-judge archived tool-check runs (tasks with check.tool) on what the bundle's tool returned,
// not on the wording of the checking model's answer.
//
//   node bench/recheck-tool.mjs <run folder>...           writes <run>/recheck-tool-result.json, prints a summary
//   node bench/recheck-tool.mjs --strict <run folder>...  string matching only, no judge (writes nothing)
//
// The rule: a case passes when the bundle loaded, the trial completed, a bundle tool call returned,
// and the expected strings (expect: any of them; expectAll: all of them) appear in what the
// bundle's tools returned in that case (the results of its completed bundle-tool calls), not in
// the model's answer, which can quote a value it did not get. When they are not found as written,
// a judge (tool-judge.mjs) reads only the case's question, expected answer and the tool's output,
// and decides whether that output gives the expected answer in another form (a date format,
// unrounded number, wording with the same meaning). Only the run folder's own evidence is read:
// each case's trial/<bundle>-case<n>/summary.json and events.jsonl, and the task spec copied into
// manifest.json. The recorded results and report.md are left as they were; in the
// output, rows[].rechecked.pass is the verdict that replaces the recorded one.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

import { toolJudge, judgeKey } from './tool-judge.mjs'

export const RULE = 'a hidden tool case passes only when the bundle loaded, the trial completed, a bundle tool call returned, and what the bundle tools returned gives the expected answer: the expected values appear in it as written, or a judge that reads only the question, the expected answer and the tool output (never the checking model\'s answer) finds that it gives them in another form'

const parseLines = text => text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return undefined } }).filter(Boolean)

/** Every string and number in a tool result, so a value inside JSON or content blocks is found as written. */
function leaves(v, out = []) {
  if (v == null) return out
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') { out.push(String(v)); return out }
  if (Array.isArray(v)) { for (const x of v) leaves(x, out); return out }
  if (typeof v === 'object') { for (const x of Object.values(v)) leaves(x, out); return out }
  return out
}

/** The text of what a case's bundle-tool calls returned (completed calls only). */
export function bundleResultsText(eventsText, bundleTools) {
  const events = parseLines(eventsText)
  const calls = new Map(events.filter(e => e.type === 'tool_call').map(e => [e.callId, e]))
  const texts = []
  for (const e of events) {
    if (e.type !== 'tool_result' || e.status !== 'completed') continue
    const call = calls.get(e.callId)
    if (!call || !bundleTools.includes(call.tool)) continue
    const r = e.result
    texts.push(typeof r === 'string' ? r : [JSON.stringify(r), ...leaves(r)].join('\n'))
  }
  return texts.join('\n')
}

/** Judge one hidden case from its evidence. */
export function judgeCase({ summary, eventsText, spec }) {
  const bundleTools = summary?.bundleTools ?? []
  const returned = bundleResultsText(eventsText ?? '', bundleTools)
  const text = returned.toLowerCase()
  const anyOk = !spec.expect || spec.expect.some(x => text.includes(String(x).toLowerCase()))
  const allOk = !spec.expectAll || spec.expectAll.every(x => text.includes(String(x).toLowerCase()))
  const base = Boolean(summary?.loaded && summary?.completed && summary?.bundleToolCalled === true)
  return { pass: base && anyOk && allOk, base, valuesFound: anyOk && allOk, returned: returned.slice(0, 300), returnedText: returned }
}

/** A limit on concurrent calls. */
function limit(n) {
  let active = 0; const queue = []
  const next = () => { if (active >= n || !queue.length) return; active++; const { fn, res, rej } = queue.shift(); fn().then(res, rej).finally(() => { active--; next() }) }
  return fn => new Promise((res, rej) => { queue.push({ fn, res, rej }); next() })
}

async function specsOf(dir) {
  const m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  const specs = {}
  for (const k of ['tasks.yml', 'tasks-tool-genesis.yml', 'tasks-spec.yml']) if (m.files?.[k]) for (const t of parse(m.files[k]) ?? []) specs[t.id] = t
  return specs
}

export async function recheckFolder(dir, { judge } = {}) {
  const specs = await specsOf(dir)
  const files = (await readdir(dir)).filter(f => /-(cordis|apps)-\d+\.json$/.test(f)).sort()
  const rows = [], perMode = {}, missingEvidence = []
  for (const f of files) {
    const r = JSON.parse(await readFile(join(dir, f), 'utf8'))
    const tool = specs[r.task]?.check?.tool
    if (!tool || r.error || !r.check?.outcomes) continue
    const run = f.replace(/\.json$/, '')
    const mode = r.mode
    const cases = tool.cases ?? [{ task: tool.task, expect: tool.expect, expectAll: tool.expectAll }]
    const trialDir = join(dir, run, 'trial')
    if (!existsSync(trialDir)) { missingEvidence.push(run); continue }
    const dirs = await readdir(trialDir)
    const bundles = [...new Set(dirs.map(d => d.match(/^(.*)-case\d+$/)?.[1]).filter(Boolean))]
    let best
    for (const b of bundles) {
      const outcomes = []
      for (const [i, spec] of cases.entries()) {
        const cd = join(trialDir, `${b}-case${i + 1}`)
        if (!existsSync(cd)) break
        const summary = JSON.parse(await readFile(join(cd, 'summary.json'), 'utf8').catch(() => 'null'))
        const eventsText = await readFile(join(cd, 'events.jsonl'), 'utf8').catch(() => '')
        const j = judgeCase({ summary, eventsText, spec })
        const o = { case: i + 1, base: j.base, valuesFound: j.valuesFound, returned: j.returned, method: 'strict', strictPass: j.pass, pass: j.pass }
        if (judge && j.base && !j.valuesFound) {
          const v = await judge({ task: spec.task, expect: spec.expect, expectAll: spec.expectAll, output: j.returnedText })
          Object.assign(o, { method: 'judge', pass: v.gives_expected, judgeReason: v.reason })
        }
        outcomes.push(o)
      }
      const res = { bundle: b, pass: outcomes.length === cases.length && outcomes.every(o => o.pass), casesPassed: outcomes.filter(o => o.pass).length, cases: cases.length, outcomes }
      if (!best || res.pass || res.casesPassed > best.casesPassed) best = res
      if (res.pass) break
    }
    const recorded = Boolean(r.pass)
    const rechecked = Boolean(best?.pass)
    const strict = outcomesPass(best, 'strictPass')
    const installed = (r.installed ?? []).length > 0
    const m = (perMode[mode] ??= { runs: 0, recorded: 0, strict: 0, rechecked: 0, falseClaimsRecorded: 0, falseClaimsRechecked: 0 })
    m.runs++
    if (recorded) m.recorded++
    if (strict) m.strict++
    if (rechecked) m.rechecked++
    if (r.falseClaim) m.falseClaimsRecorded++
    if (installed && !rechecked && !r.timedOut) m.falseClaimsRechecked++
    const judged = (best?.outcomes ?? []).filter(o => o.method === 'judge')
    rows.push({ run, task: r.task, mode, recorded: { pass: recorded }, strict: { pass: strict }, rechecked: { pass: rechecked, casesPassed: best?.casesPassed ?? 0, cases: cases.length },
      ...(recorded !== rechecked ? { flipped: true } : {}),
      ...(recorded !== rechecked || judged.length ? { cases: (best?.outcomes ?? []).filter(o => !o.pass || !o.base || o.method === 'judge').map(o => ({ case: o.case, base: o.base, method: o.method, pass: o.pass, returned: o.returned, ...(o.judgeReason ? { judgeReason: o.judgeReason } : {}) })) } : {}) })
  }
  return { note: `Tool-check runs re-judged with bench/recheck-tool.mjs: ${RULE}.`, perMode, missingEvidence, rows }
}
const outcomesPass = (best, field) => Boolean(best && best.outcomes.length === best.cases && best.outcomes.every(o => o[field]))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const strictOnly = args.includes('--strict')
  const pool = limit(6)
  const base = strictOnly ? null : toolJudge({ apiKey: await judgeKey() })
  const judge = base && (x => pool(() => base(x)))
  const results = await Promise.all(args.filter(a => a !== '--strict').map(async arg => ({ dir: resolve(arg), r: await recheckFolder(resolve(arg), { judge }) })))
  for (const { dir, r } of results) {
    if (!r.rows.length && !r.missingEvidence.length) continue
    if (!strictOnly) await writeFile(join(dir, 'recheck-tool-result.json'), `${JSON.stringify(r, null, 2)}\n`)
    const modes = Object.entries(r.perMode).map(([k, v]) => `${k} ${v.recorded}→${v.strict}→${v.rechecked}/${v.runs}`).join(', ')
    const flips = r.rows.filter(x => x.flipped).map(x => `${x.run} ${x.recorded.pass ? 'pass→fail' : 'fail→pass'}`)
    console.log(`${basename(dir)}: ${modes}${flips.length ? `; flipped: ${flips.join('; ')}` : ''}${r.missingEvidence.length ? `; no evidence: ${r.missingEvidence.join(', ')}` : ''}`)
  }
}
