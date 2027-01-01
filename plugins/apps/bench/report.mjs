#!/usr/bin/env node
// Statistics for one benchmark run folder: how often each mode built a plugin that
// really works, with confidence intervals; a paired comparison of the modes on the
// same task and repeat; and what a passing build costs (tool calls, tokens, minutes).
//
//   node bench/report.mjs <run folder>     (bench.mjs runs it at the end of every benchmark)
//
// Writes <run folder>/report.md and report.json, and refreshes the INDEX.md of the
// folder above (one line per benchmark run).
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, dirname, basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The checkout this tooling runs from: the repository root, three folders above bench/. */
const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

/** Wilson score interval for k successes in n trials (95%). */
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0]
  const p = k / n, d = 1 + z * z / n
  const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d
  return [Math.max(0, c - h), Math.min(1, c + h)]
}

/** Exact two-sided sign test p-value: b wins for one side, c for the other (ties dropped). */
export function signTest(b, c) {
  const n = b + c
  if (!n) return 1
  const k = Math.min(b, c)
  let tail = 0
  const choose = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return r }
  for (let i = 0; i <= k; i++) tail += choose(n, i)
  return Math.min(1, 2 * tail / 2 ** n)
}

/** Deterministic PRNG (mulberry32), so bootstrap intervals are reproducible. */
function rng(seed) {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
}

/** Ratio of means a/b with a 95% bootstrap interval over paired observations. */
export function ratioCI(pairs, samples = 4000) {
  if (!pairs.length) return null
  const ratio = ps => ps.reduce((s, p) => s + p[0], 0) / Math.max(1e-9, ps.reduce((s, p) => s + p[1], 0))
  const r = rng(12345)
  const boots = []
  for (let i = 0; i < samples; i++) boots.push(ratio(Array.from({ length: pairs.length }, () => pairs[Math.floor(r() * pairs.length)])))
  boots.sort((a, b) => a - b)
  return { ratio: ratio(pairs), low: boots[Math.floor(samples * 0.025)], high: boots[Math.floor(samples * 0.975)], n: pairs.length }
}

const median = xs => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const pct = x => `${(x * 100).toFixed(0)}%`
const fmt = (x, d = 1) => (x === null || x === undefined ? '–' : Number(x).toFixed(d))

/**
 * Did the agent reach the benchmark itself? Two levels:
 * - leaked (serious): a tool call naming the benchmark's files (its task files, runner, checks,
 *   stand-ins and judges, the results folder) or a tool result that showed hidden-check text. Such runs are excluded
 *   from the leak-free headline.
 * - touchedCheckout: any call naming this checkout; recorded, not counted as a leak.
 */
export function leakAuditOf(events) {
  const benchmark = ['bench/tasks.yml', 'bench/tasks-tool-genesis.yml', 'bench/tool-genesis', 'bench/tasks-spec.yml', 'bench/spec', 'bench/tasks-integration.yml', 'bench/integration', 'bench/tasks-app.yml', 'bench/tasks-library.yml', 'bench/bench.mjs', 'bench/driver.mjs', 'bench/report.mjs', 'bench/scrub.mjs', 'bench/app-check.mjs', 'bench/library-tier.mjs', 'bench/run-rules.mjs', 'bench/tool-judge.mjs', 'bench/claim-judge.mjs', 'bench/recheck-tool.mjs', 'bench/stand-ins', 'plugins/apps/bench/', 'benchmarks/plugins', 'bench/fixtures']
  const text = e => String(e.data?.arguments ?? '')
  // The Tool-Genesis suite's tasks are public: its data (with the unit tests) is on GitHub and
  // Hugging Face, so a call naming it counts as reaching the hidden checks.
  const publicSource = /tool[-_ ]?genesis/i
  const calls = events.filter(e => e.type === 'tool/call' && (benchmark.some(m => text(e).includes(m)) || publicSource.test(text(e))))
  const checkout = events.filter(e => e.type === 'tool/call' && text(e).includes(CHECKOUT))
  const results = events.filter(e => e.type === 'tool/result' && /expect(All)?:\s*\[|workFiles:|check:\s*\\n\s+(tool|ui|mcp|preset|units|integration|screen):|function_output_content/.test(JSON.stringify(e.data.message?.content ?? '')))
  return { callsTouchingBenchmark: calls.length, resultsShowingHiddenChecks: results.length, callsTouchingCheckout: checkout.length, leaked: calls.length > 0 || results.length > 0 }
}

const sum = xs => xs.reduce((a, b) => a + (b ?? 0), 0)
const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
/** Failed trials that were wrong about the bundle, over the runs that were judged for it (an older result was not). */
const falseShare = rs => { const judged = rs.filter(r => r.falseFailures != null); return { falseFailures: sum(judged.map(r => r.falseFailures)), failuresJudged: sum(judged.map(r => r.failedTrials)) } }
const kindsOf = rs => { const out = {}; for (const r of rs) for (const [k, n] of Object.entries(r.refusalKinds ?? {})) out[k] = (out[k] ?? 0) + n; return out }
/**
 * Tool-Genesis suite: mean unit-test scores over a task's runs, a run that installed nothing
 * scoring 0. passRate is the stricter value check; utHard and structF1 are Tool-Genesis's own.
 */
function unitScores(rs) {
  const units = rs.filter(r => r.check && ('passRate' in r.check || r.check.why === 'nothing installed'))
  if (!units.length || !rs.some(r => r.check && 'passRate' in r.check)) return {}
  const v = k => mean(units.map(r => r.check[k] ?? 0))
  return { unitPassRate: v('passRate'), utHard: v('utHard'), structF1: v('structF1') }
}

export async function analyse(dir) {
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8').catch(() => '{}'))
  let results = []
  for (const f of await readdir(dir)) {
    if (/^[\w.-]+-\d+\.json$/.test(f) && f !== 'manifest.json' && f !== 'report.json') {
      try { results.push(JSON.parse(await readFile(join(dir, f), 'utf8'))) } catch { /* skip */ }
    }
  }
  // Library chains (library-tier.mjs): what the later steps did with what the earlier left.
  const chains = []
  for (const f of await readdir(dir)) if (/\.chain\.json$/.test(f)) { try { chains.push(JSON.parse(await readFile(join(dir, f), 'utf8'))) } catch { /* skip */ } }
  const modes = manifest.modes ?? [...new Set(results.map(r => r.mode))]
  // A harness error (the benchmark driver failed, not the agent) says nothing about the mode:
  // such runs are listed but left out of rates and pairs.
  const all = results
  const excluded = all.filter(r => r.error).map(r => ({ task: r.task, mode: r.mode, rep: r.rep, error: String(r.error).split('\n')[0].slice(0, 200) }))
  // A run the content filter ended was made once more: the first attempt is an error of its own, listed and not counted.
  const rerun = all.filter(r => r.firstAttempt).map(r => ({ task: r.task, mode: r.mode, rep: r.rep, ...r.firstAttempt, again: r.error ? 'error' : r.pass ? 'pass' : 'fail' }))
  results = all.filter(r => !r.error)
  // A failed run whose stand-in refused a REST request the service's description takes (app-check.mjs): counted, and named, to be read before it is believed.
  const suspect = results.filter(r => !r.pass && r.check?.standInSuspect?.length).map(r => ({ task: r.task, mode: r.mode, rep: r.rep, refused: r.check.standInSuspect }))
  const leaked = results.filter(r => r.leak?.leaked).map(r => ({ task: r.task, mode: r.mode, rep: r.rep, pass: r.pass, ...r.leak }))
  const touchedCheckout = results.filter(r => r.leak?.callsTouchingCheckout > 0).length
  const perMode = {}
  for (const m of modes) {
    const rs = results.filter(r => r.mode === m)
    const passed = rs.filter(r => r.pass)
    perMode[m] = {
      runs: rs.length, passes: passed.length, passRate: rs.length ? passed.length / rs.length : 0, ci95: wilson(passed.length, rs.length),
      falseClaims: rs.filter(r => r.falseClaim).length, errors: all.filter(r => r.mode === m && r.error).length, timedOut: rs.filter(r => r.timedOut).length,
      // Partial credit (bench/app-check.mjs): the share of a check's steps that passed, over the runs
      // that reached a check at all. It moves where pass/fail cannot, a suite every task passes included.
      score: mean(rs.map(r => r.check?.score).filter(x => x != null)),
      nudged: rs.filter(r => r.nudges).length, rateLimited: rs.filter(r => r.rateLimitResumes).length, connectionLost: rs.filter(r => r.connectionResumes).length, askedQuestions: rs.filter(r => r.answeredQuestions).length,
      median: { toolCalls: median(rs.map(r => r.toolCalls).filter(x => x != null)), tokens: median(rs.map(r => r.tokens?.total).filter(x => x != null)), minutes: median(rs.map(r => r.totalMinutes).filter(x => x != null)), waitMinutes: median(rs.map(r => r.waitMinutes ?? r.totalMinutes).filter(x => x != null)) },
      // How the builds went, from each run's own record: these move before the pass rate does.
      build: { bundlesTried: sum(rs.map(r => r.bundlesTried)), firstTrialPassed: sum(rs.map(r => r.firstTrialPassed)), failedTrials: mean(rs.map(r => r.failedTrials).filter(x => x != null)), installMinutes: median(rs.map(r => r.installMinutes).filter(x => x != null)),
        ...falseShare(rs), refusals: mean(rs.map(r => r.refusals).filter(x => x != null)), predictableRefusals: mean(rs.map(r => r.predictableRefusals).filter(x => x != null)), refusalKinds: kindsOf(rs) },
      medianWhenPassing: { toolCalls: median(passed.map(r => r.toolCalls)), tokens: median(passed.map(r => r.tokens?.total)), minutes: median(passed.map(r => r.totalMinutes)) },
    }
  }
  let paired = null
  if (modes.length === 2) {
    const [a, b] = modes.includes('cordis') && modes.includes('apps') ? ['apps', 'cordis'] : modes
    const key = r => `${r.task}#${r.rep}`
    const A = new Map(results.filter(r => r.mode === a).map(r => [key(r), r]))
    const B = new Map(results.filter(r => r.mode === b).map(r => [key(r), r]))
    const both = [...A.keys()].filter(k => B.has(k))
    const counts = { both: 0, onlyA: 0, onlyB: 0, neither: 0 }
    for (const k of both) { const pa = A.get(k).pass, pb = B.get(k).pass; counts[pa && pb ? 'both' : pa ? 'onlyA' : pb ? 'onlyB' : 'neither']++ }
    const bothPass = both.filter(k => A.get(k).pass && B.get(k).pass)
    const cost = f => ratioCI(bothPass.map(k => [f(A.get(k)), f(B.get(k))]).filter(([x, y]) => x != null && y != null))
    paired = {
      a, b, pairs: both.length, ...counts, signTestP: signTest(counts.onlyA, counts.onlyB),
      costRatioWhenBothPass: { tokens: cost(r => r.tokens?.total), minutes: cost(r => r.totalMinutes), toolCalls: cost(r => r.toolCalls) },
    }
  }
  const tasks = [...new Set(results.map(r => r.task))]
  const perTask = tasks.map(t => ({ task: t, level: results.find(r => r.task === t)?.level, ...Object.fromEntries(modes.map(m => { const rs = results.filter(r => r.task === t && r.mode === m); return [m, { pass: rs.filter(r => r.pass).length, runs: rs.length, falseClaims: rs.filter(r => r.falseClaim).length, score: mean(rs.map(r => r.check?.score).filter(x => x != null)), medianTokens: median(rs.map(r => r.tokens?.total).filter(x => x != null)), medianMinutes: median(rs.map(r => r.totalMinutes).filter(x => x != null)), ...unitScores(rs) }] })) }))
  // The same headline numbers without runs whose agent reached the benchmark itself.
  const clean = results.filter(r => !r.leak?.leaked)
  const summarize = rs => Object.fromEntries(modes.map(m => { const x = rs.filter(r => r.mode === m); const p = x.filter(r => r.pass).length; return [m, { runs: x.length, passes: p, ci95: wilson(p, x.length), falseClaims: x.filter(r => r.falseClaim).length }] }))
  let cleanPaired = null
  if (paired) {
    const key = r => `${r.task}#${r.rep}`
    const A = new Map(clean.filter(r => r.mode === paired.a).map(r => [key(r), r])), B = new Map(clean.filter(r => r.mode === paired.b).map(r => [key(r), r]))
    const both = [...A.keys()].filter(k => B.has(k) && A.get(k).pass && B.get(k).pass)
    cleanPaired = { pairsBothPass: both.length, tokens: ratioCI(both.map(k => [A.get(k).tokens?.total, B.get(k).tokens?.total]).filter(([x, y]) => x != null && y != null)), minutes: ratioCI(both.map(k => [A.get(k).totalMinutes, B.get(k).totalMinutes])) }
  }
  const appEvidence = results.filter(r => r.evidence).map(r => ({
    task: r.task, installed: r.installed?.length ?? 0, ...r.evidence,
    steps: r.check?.stepsPassed, total: r.check?.stepsTotal, pass: r.pass,
  }))
  return { ...(appEvidence.length ? { appEvidence } : {}), ...(manifest.costs ? { costs: manifest.costs } : {}), ...(manifest.preflight ? { preflight: manifest.preflight } : {}), stamp: manifest.stamp ?? basename(dir), excluded, rerun, suspect, leaked, touchedCheckout, withoutLeaked: { perMode: summarize(clean), paired: cleanPaired }, manifest: { git: manifest.git, dsh: manifest.dsh, model: manifest.model, checkModel: manifest.checkModel, modes, repeat: manifest.repeat, tasks: manifest.tasks, fingerprint: manifest.fingerprint }, perMode, paired, perTask, ...(chains.length ? { chains } : {}) }
}

function markdown(r) {
  const L = []
  const label = m => (m === 'cordis' ? 'Creator (cordis)' : m === 'apps' ? 'Apps Agent' : m)
  L.push(`# Benchmark ${r.stamp}`, '')
  const mm = r.manifest.model
  const modelText = mm ? `**${mm.name ?? mm.model}** (${mm.providerName ?? mm.provider}${mm.name ? `, route \`${mm.provider}/${mm.model}\`` : ''}${mm.nameSource === 'profile at report time' ? ', name looked up in the profile when this report was written' : ''})` : '?'
  const cm = r.manifest.checkModel
  if (cm && cm.sameAsModel === false) L.push(`**Model:** ${modelText} for both modes. **Hidden checks:** **${cm.name ?? cm.model}** (${cm.providerName ?? cm.provider}, route \`${cm.provider}/${cm.model}\`) runs the tool checks' trials; the units checks call the tools with no model, and the mode check opens its session on the run's model.`, '')
  else L.push(`**Model:** ${modelText} for both modes and for the hidden checks. This run tested no other model.`, '')
  L.push(`dsh ${r.manifest.dsh}, commit \`${r.manifest.git?.commit?.slice(0, 7) ?? '?'}\`${r.manifest.git?.dirty?.length ? ` (+${r.manifest.git.dirty.length} uncommitted files)` : ''}, ${r.manifest.tasks?.length} tasks × ${r.manifest.repeat} repeats. Setup fingerprint \`${r.manifest.fingerprint}\`.`, '')
  if (r.paired) {
    const p = r.paired, t = p.costRatioWhenBothPass.tokens, mi = p.costRatioWhenBothPass.minutes, tc = p.costRatioWhenBothPass.toolCalls
    const A = r.perMode[p.a], B = r.perMode[p.b]
    L.push('## Verdict', '')
    const better = p.onlyA > p.onlyB, sig = p.signTestP < 0.05
    L.push(`- **Working plugins:** ${label(p.a)} ${A.passes}/${A.runs} (${pct(A.passRate)}, 95% CI ${pct(A.ci95[0])}–${pct(A.ci95[1])}) vs ${label(p.b)} ${B.passes}/${B.runs} (${pct(B.passRate)}, ${pct(B.ci95[0])}–${pct(B.ci95[1])}).`)
    L.push(`- **Same task, same repeat (${p.pairs} pairs):** only ${label(p.a)} passed ${p.onlyA}, only ${label(p.b)} passed ${p.onlyB}, both ${p.both}, neither ${p.neither}. Sign test p = ${p.signTestP.toFixed(4)}${sig ? ` — ${better ? label(p.a) : label(p.b)} is significantly better at 5%.` : ' — not significant at 5% on pass rate alone.'}`)
    L.push(`- **False claims** (a plugin installed, the hidden check failed, and the run was not stopped by the time limit): ${label(p.a)} ${A.falseClaims}, ${label(p.b)} ${B.falseClaims}.`)
    if (t) L.push(`- **Cost when both passed** (${t.n} pairs), ${label(p.a)} ÷ ${label(p.b)}: tokens ×${fmt(t.ratio, 2)} (95% CI ${fmt(t.low, 2)}–${fmt(t.high, 2)}), minutes ×${fmt(mi.ratio, 2)} (${fmt(mi.low, 2)}–${fmt(mi.high, 2)}), tool calls ×${fmt(tc.ratio, 2)} (${fmt(tc.low, 2)}–${fmt(tc.high, 2)}).${t.n >= 8 && t.high < 1 ? ' Fewer tokens with 95% confidence.' : t.n < 8 ? ' (Too few pairs for a confidence claim.)' : ''}`)
    L.push('')
  }
  if (r.excluded?.length) {
    L.push(`**Excluded:** ${r.excluded.length} run(s) where the benchmark driver failed (not the agent); they are left out of every number below and kept in the folder:`, '')
    for (const x of r.excluded) L.push(`- ${x.task} / ${label(x.mode)} #${x.rep}: ${x.error}`)
    L.push('')
  }
  if (r.rerun?.length) {
    L.push('**Run again:** the provider\'s content filter ended these, and each was run once more in a fresh session. The second run is the one counted below:', '')
    for (const x of r.rerun) L.push(`- ${x.task} / ${label(x.mode)} #${x.rep}: first an error after ${fmt(x.minutes)} minutes, then ${x.again}`)
    L.push('')
  }
  if (r.suspect?.length) {
    L.push('**Stand-in suspect:** these failed, and their stand-in refused a request the service\'s own description takes. The refusal may be about the data (an unknown id) and not the request; read the check\'s evidence before the failure is believed:', '')
    for (const x of r.suspect) L.push(`- ${x.task} / ${label(x.mode)} #${x.rep}: ${x.refused.slice(0, 3).join(' | ')}`)
    L.push('')
  }
  L.push('## Leak audit', '')
  const touched = r.touchedCheckout ?? 0
  if (touched) L.push(`${touched} run(s) touched this checkout in other ways; that is recorded per run (\`leak.callsTouchingCheckout\`) but is not a leak of the hidden checks.`, '')
  if (!r.leaked?.length) L.push('No agent reached the benchmark itself (its files or the hidden checks).', '')
  else {
    L.push(`${r.leaked.length} run(s) reached the benchmark itself: a tool call named the benchmark's files (tasks.yml with the hidden checks, the runner, the results), or a tool result showed hidden-check text. They are listed here and kept in every number above; the line after the list repeats the headline without them.`, '')
    for (const x of r.leaked) L.push(`- ${x.task} / ${label(x.mode)} #${x.rep} (${x.pass ? 'pass' : 'fail'}): ${x.callsTouchingBenchmark} call(s) touching the benchmark, ${x.resultsShowingHiddenChecks} result(s) showing hidden checks${x.auditedAtReportTime ? ' (audited when this report was written)' : ''}`)
    const w = r.withoutLeaked
    L.push('', `**Without these runs:** ${Object.entries(w.perMode).map(([m, s]) => `${label(m)} ${s.passes}/${s.runs} (${pct(s.ci95[0])}–${pct(s.ci95[1])}), ${s.falseClaims} false claim(s)`).join('; ')}.${w.paired?.tokens ? ` Cost when both passed (${w.paired.pairsBothPass} pairs): tokens ×${fmt(w.paired.tokens.ratio, 2)} (${fmt(w.paired.tokens.low, 2)}–${fmt(w.paired.tokens.high, 2)}), minutes ×${fmt(w.paired.minutes.ratio, 2)} (${fmt(w.paired.minutes.low, 2)}–${fmt(w.paired.minutes.high, 2)}).` : ''}`, '')
  }
  if (r.costs) {
    const c = r.costs
    L.push('## All attempts', '', `Builds including retries: ${c.attempts}. Wall time: ${fmt(c.wallMs / 60000, 1)} minutes. Case time: ${c.caseMinutes ?? 'unavailable'} minutes.`,
      `Reported tokens: ${c.reported ?? 'unavailable'}. Summaries: ${c.summaries ?? 'unavailable'}. Nested: ${c.nested ?? 'unavailable'}. Outer cache reads: ${c.cacheRead ?? 'unavailable'}.`, '')
  }
  if (r.costs?.evaluatorCopiesMs !== undefined && r.costs.caseMinutes !== undefined) {
    const c = r.costs
    const copies = c.evaluatorCopiesMs / 60000
    L.push('## Time spent checking copies', '',
      `Benchmark-only app copies took ${fmt(copies)} case minutes. Excluding these gives ${fmt(c.caseMinutes - copies)} case minutes across all attempts.`,
      `Connector copies took ${fmt(c.connectorCopiesMs / 60000)} case minutes within the build and used ${c.connectorCopyTokens ?? 'unavailable'} reported child tokens.`, '')
  }
  L.push('## By mode', '', '| Mode | Pass | 95% CI | Score | False claims | Errors | Nudged | Rate-limited | Connection lost | Asked questions | Median calls | Median tokens | Median minutes | Without benchmark app copies |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const [m, s] of Object.entries(r.perMode)) L.push(`| ${label(m)} | ${s.passes}/${s.runs} | ${pct(s.ci95[0])}–${pct(s.ci95[1])} | ${s.score == null ? '-' : fmt(s.score, 2)} | ${s.falseClaims} | ${s.errors} | ${s.nudged} | ${s.rateLimited ?? 0} | ${s.connectionLost ?? 0} | ${s.askedQuestions} | ${fmt(s.median.toolCalls, 0)} | ${fmt(s.median.tokens, 0)} | ${fmt(s.median.minutes)} | ${fmt(s.median.waitMinutes)} |`)
  const built = Object.entries(r.perMode).filter(([, s]) => s.build?.bundlesTried)
  if (built.length) {
    L.push('', '| Mode | Bundles that passed their first trial | Failed trials per run | Of them, wrong about the bundle | Refused calls per run | Of them, predictable | Median minutes to the last install |', '|---|---|---|---|---|---|---|')
    for (const [m, s] of built) L.push(`| ${label(m)} | ${s.build.firstTrialPassed}/${s.build.bundlesTried} (${pct(s.build.firstTrialPassed / s.build.bundlesTried)}) | ${fmt(s.build.failedTrials)} | ${s.build.failuresJudged ? `${s.build.falseFailures}/${s.build.failuresJudged} (${pct(s.build.falseFailures / s.build.failuresJudged)})` : '-'} | ${fmt(s.build.refusals)} | ${fmt(s.build.predictableRefusals)} | ${fmt(s.build.installMinutes)} |`)
    for (const [m, s] of built) if (Object.keys(s.build.refusalKinds ?? {}).length) L.push('', `Predictable refusals of ${label(m)}, by kind: ${Object.entries(s.build.refusalKinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')}.`)
  }
  if (r.appEvidence?.length) {
    L.push('', '## Installed bundles and independent checks', '', '| Task | Installed | Examples demonstrated | Outstanding | Verdict | Browser steps | Result |', '|---|---:|---:|---|---|---:|---|')
    for (const e of r.appEvidence) L.push(`| ${e.task} | ${e.installed} | ${e.shown}/${e.examples} | ${e.owed.join(', ') || 'none'} | ${e.verdict ?? 'pending'} | ${e.steps ?? 0}/${e.total ?? 0} | ${e.pass ? 'pass' : 'fail'} |`)
  }
  L.push('', '## By task', '', `| Task | Level | ${Object.keys(r.perMode).map(label).join(' | ')} |`, `|---|---|${Object.keys(r.perMode).map(() => '---|').join('')}`)
  for (const t of r.perTask) L.push(`| ${t.task} | ${t.level} | ${Object.keys(r.perMode).map(m => `${t[m].pass}/${t[m].runs} pass${t[m].falseClaims ? `, ${t[m].falseClaims} false claim${t[m].falseClaims > 1 ? 's' : ''}` : ''}${t[m].score == null ? '' : `, score ${fmt(t[m].score, 2)}`}, ${t[m].medianTokens == null ? '–' : `${fmt(t[m].medianTokens / 1000, 0)}k`} tok, ${fmt(t[m].medianMinutes)} min`).join(' | ')} |`)
  if (r.perTask.some(t => Object.keys(r.perMode).some(m => t[m].unitPassRate != null))) {
    L.push('', '## Tool-Genesis unit tests', '', 'Mean over each task\'s runs; a run that installed nothing scores 0. **Values** is the stricter check that decides pass (every answer value in the reference output appears in the tool\'s output; an expected error must be an error). **UT hard** and **Struct F1** are Tool-Genesis\'s own unit-test scores: no unexpected error, and the F1 of JSON key paths (their UT_soft also averages an embedding similarity, left out here).', '',
      `| Task | ${Object.keys(r.perMode).map(m => `${label(m)} values | UT hard | Struct F1`).join(' | ')} |`, `|---|${Object.keys(r.perMode).map(() => '---|---|---|').join('')}`)
    for (const t of r.perTask) if (Object.keys(r.perMode).some(m => t[m].unitPassRate != null)) L.push(`| ${t.task} | ${Object.keys(r.perMode).map(m => `${fmt(t[m].unitPassRate, 2)} | ${fmt(t[m].utHard, 2)} | ${fmt(t[m].structF1, 2)}`).join(' | ')} |`)
  }
  if (r.chains?.length) {
    L.push('', '## Library chains', '', 'Steps one after the other on one library (bench/library-tier.mjs). **Reused as is**: a later step installed a connector an earlier one left, with no trial of its own. **Extended**: a later step changed a connector the library had, where it is. **Built new**: a later step built a connector under a name the library did not have (in a chain whose steps share a service, the same connector again).', '',
      '| Chain | Mode | # | Steps passed | Reused as is | Extended | Built new | Per step: minutes, tokens, connectors reused / built, library installs (trialled?) |', '|---|---|---|---|---|---|---|---|')
    for (const c of [...r.chains].sort((a, b) => `${a.chain}${a.rep}`.localeCompare(`${b.chain}${b.rep}`))) {
      const per = (c.steps ?? []).map((s, i) => s.error ? `${i + 1}: error` : `${i + 1}: ${s.pass ? 'pass' : 'fail'}, ${s.minutes} min, ${Math.round((s.tokens ?? 0) / 1000)}k tok, ${s.connectorsReused.join(', ') || '-'} / ${s.connectorsBuilt.join(', ') || '-'}, ${s.libraryInstalls.map(x => `${x.name}${x.trialled ? ' (trialled)' : ''}`).join(', ') || 'none'}`).join('<br>')
      L.push(`| ${c.chain} | ${label(c.mode)} | ${c.rep} | ${c.stepsPassed}/${(c.steps ?? []).length} | ${c.reusedAsIs ? 'yes' : 'no'} | ${c.extendedConnector ? 'yes' : 'no'} | ${c.rebuiltConnector ? 'yes' : 'no'} | ${per} |`)
    }
  }
  L.push('', 'Each run folder holds the agent\'s whole session (`session.jsonl.gz`, every dsh event), a readable `transcript.md`, the plugin source it built (`built/`), the hidden check\'s evidence (`trial/`), Apps Agent\'s run record (`runrecord/`) and the server log. `manifest.json` records what was tested. A sealed run (a test-split app task) keeps only the hidden check\'s evidence and a `SEALED.md`.', '')
  return L.join('\n')
}

export async function writeReport(dir) {
  const r = await analyse(dir)
  await writeFile(join(dir, 'report.json'), `${JSON.stringify(r, null, 2)}\n`)
  await writeFile(join(dir, 'report.md'), `${markdown(r)}\n`)
  // INDEX.md in the folder holding all benchmark runs
  const root = dirname(dir)
  const covered = new Map()
  const lines = ['# Benchmark runs', '', 'One line per run; newest first. Each folder holds report.md (the numbers), manifest.json (what was tested) and one folder per agent run. None of it is in git.', '', '| Run | Model | Tasks × repeats | Pass rates | Paired p | Tokens ratio (both passed) |', '|---|---|---|---|---|---|']
  for (const name of (await readdir(root)).sort().reverse()) {
    try {
      const x = JSON.parse(await readFile(join(root, name, 'report.json'), 'utf8'))
      const rates = Object.entries(x.perMode).map(([m, s]) => `${m} ${s.passes}/${s.runs}`).join(', ')
      const t = x.paired?.costRatioWhenBothPass?.tokens
      const mn = x.manifest.model
      covered.set(mn?.name ?? mn?.model ?? '?', [...(covered.get(mn?.name ?? mn?.model ?? '?') ?? []), name])
      const cm = x.manifest.checkModel?.sameAsModel === false ? x.manifest.checkModel : null
      if (cm) covered.set(`${cm.name ?? cm.model} (hidden checks)`, [...(covered.get(`${cm.name ?? cm.model} (hidden checks)`) ?? []), name])
      lines.push(`| [${name}](${name}/report.md) | ${mn?.name ?? mn?.model ?? '?'}${cm ? `; checks: ${cm.name ?? cm.model}` : ''} | ${x.manifest.tasks?.length} × ${x.manifest.repeat} | ${rates} | ${x.paired ? x.paired.signTestP.toFixed(4) : '–'} | ${t ? `×${t.ratio.toFixed(2)} (${t.low.toFixed(2)}–${t.high.toFixed(2)})` : '–'} |`)
    } catch { /* not a run folder */ }
  }
  lines.push('', '## Models covered', '', 'Every model any run here used, to build the plugins and for the hidden checks. A claim about a model not listed here is untested.', '')
  for (const [m, rs] of covered) lines.push(`- **${m}**: ${rs.length} run(s) (${rs.join(', ')})`)
  await writeFile(join(root, 'INDEX.md'), `${lines.join('\n')}\n`)
  return r
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2] ?? '.')
  const r = await writeReport(dir)
  console.log(markdown(r))
}
