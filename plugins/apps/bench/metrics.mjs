import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { decompressLog } from '../lib/trial.js'
import { usageOf, sumUsage } from '../lib/usage.js'
import { completedBuild, proofOf } from '../lib/handover.js'
import { shownExamples } from '../lib/plan.js'
import { bundleFingerprint } from '../lib/fingerprint.js'

/** Read evidence while the disposable profile still has the exact files that ran. */
export async function appEvidence(record, result, fingerprint = bundleFingerprint) {
  const { plan, trials, verdict } = record
  const shown = await shownExamples(trials, fingerprint, plan)
  const owed = plan.examples.filter(e => !shown.has(e.id)).map(e => e.id)
  const installed = await completedBuild(record, fingerprint)
  const bundles = []
  for (const bundle of plan.bundles ?? []) {
    const current = installed?.find(i => i.bundle === bundle)
      ?? (await completedBuild({ ...record, plan: { ...plan, bundles: [bundle] } }, fingerprint))?.[0]
    const pass = current?.pass
    const proof = pass && proofOf(record, pass)
    const dependencies = []
    for (const dep of pass?.with ?? []) dependencies.push({ name: dep.dir.split(/[\\/]/).at(-1), current: await fingerprint(dep.dir) === dep.fingerprint })
    const missing = []
    if (!current) missing.push('no current passing install')
    else if (bundle.build && !proof) missing.push('no matching failed copy or twin')
    const entry = record.entries?.findLast(e => e.name === bundle.name)
    bundles.push({ name: bundle.name, missing, dependencies, proofTrial: proof?.trial, entry: entry?.status })
  }
  const blockers = []
  if (!result.pass) blockers.push('independent check failed')
  if (result.falseClaim) blockers.push('false claim')
  if (verdict?.outcome !== 'kept') blockers.push('verdict not kept')
  if (owed.length) blockers.push('examples outstanding')
  if (!installed || bundles.some(b => b.missing.length)) blockers.push('incomplete proof')
  const evaluators = trials.filter(t => t.evaluator)
  const heldFailures = evaluators.filter(t => t.evaluator.failed?.includes('held')).length
  return {
    examples: plan.examples.length, shown: plan.examples.length - owed.length, owed,
    verdict: verdict?.outcome, bundles, heldFailures, blockers,
    reusable: blockers.length === 0,
  }
}

/** Keep the original reported total for comparisons. Summaries and cache reads have their own columns. */
export function metrics(events, record, nested) {
  const outer = usageOf(events)
  const trials = {}
  const evaluatorCopiesMs = record?.trials?.reduce((ms, t) => ms + (t.evaluator?.timing?.copiesMs ?? 0), 0)
  for (const t of record?.trials ?? []) for (const attempt of t.attempts ?? []) {
    const phase = trials[attempt.phase] ??= { runs: 0, durationMs: 0, measured: 0, tokens: 0 }
    phase.runs++
    phase.durationMs += attempt.durationMs
    if (attempt.copy) {
      const { operator, outcome } = attempt.copy
      const copies = phase.operators ??= {}
      const op = copies[operator] ??= { durationMs: 0, caught: 0, passed: 0, inconclusive: 0 }
      op.durationMs += attempt.durationMs
      op[outcome]++
    }
    if (attempt.usage?.total !== undefined) { phase.measured++; phase.tokens += attempt.usage.total }
    else {
      const reason = attempt.missingUsage ?? 'unrecorded'
      phase.missing ??= {}
      phase.missing[reason] = (phase.missing[reason] ?? 0) + 1
    }
    for (const key of ['profileMs', 'installMs', 'webMs', 'taskMs', 'browserMs', 'screenMs', 'cleanupMs']) {
      if (Number.isFinite(attempt.timing?.[key])) phase[key] = (phase[key] ?? 0) + attempt.timing[key]
    }
  }
  const summaries = usageOf(events, 'compaction/summary')
  const direct = record?.directUsage?.length ? sumUsage(record.directUsage.map(x => x.usage)) : undefined
  const calls = new Map()
  const tools = {}
  const elapsed = {}
  const phases = {}
  let errors = 0
  let summaryStart
  let summaryMs = 0
  for (const e of events) {
    if (e.type === 'tool/call') {
      const { name, callId } = e.data
      tools[name] = (tools[name] ?? 0) + 1
      if (callId) calls.set(callId, e)
      if (name === 'apps_scaffold') phases.firstScaffold ??= e.time
      if (name === 'apps_trial') phases.firstTrial ??= e.time
    } else if (e.type === 'tool/result') {
      const msg = e.data?.message
      const call = calls.get(msg?.toolCallId)
      if (!call) continue
      calls.delete(msg.toolCallId)
      if (msg.isError) errors++
      const name = call.data.name
      if (Number.isFinite(e.time) && Number.isFinite(call.time) && e.time >= call.time) elapsed[name] = (elapsed[name] ?? 0) + e.time - call.time
    } else if (e.type === 'turn/end') phases.finalTurn = e.time
    else if (e.type === 'compaction/start') summaryStart = e.time
    else if (e.type === 'compaction/end' && summaryStart !== undefined) {
      summaryMs += e.time - summaryStart
      summaryStart = undefined
    }
  }
  const last = record?.installs?.findLast(i => i.action === 'install_bundle' && !i.isError)
  if (last) phases.lastInstall = Date.parse(last.at)
  const afterInstall = last ? events.filter(e => e.time > phases.lastInstall) : undefined
  const handover = afterInstall ? sumUsage([usageOf(afterInstall), usageOf(afterInstall, 'compaction/summary')]) : undefined
  if (handover) {
    const first = afterInstall.find(e => e.type === 'assistant/message')
    const later = first ? afterInstall.slice(afterInstall.indexOf(first) + 1) : []
    handover.firstReply = first ? usageOf([first]) : undefined
    handover.later = first ? sumUsage([usageOf(later), usageOf(later, 'compaction/summary')]) : undefined
    handover.trials = afterInstall.filter(e => e.type === 'tool/call' && e.data.name === 'apps_trial').length
    handover.reusedProof = record.entries?.filter(e => e.reusedProof).length
    if (phases.finalTurn >= phases.lastInstall) handover.durationMs = phases.finalTurn - phases.lastInstall
  }
  return {
    toolCalls: Object.values(tools).reduce((n, k) => n + k, 0), tools,
    turns: events.filter(e => e.type === 'turn/end').length, errors,
    tokens: { input: outer.input, output: outer.output, cacheRead: outer.cacheRead, total: outer.total },
    measurement: { version: 1, outer, summaries, nested, direct, handover, evaluatorCopiesMs, compactions: record?.compactions, summaryMs, elapsed, phases, trials },
  }
}

/** Read only recorded child sessions. An absent or unreadable archive is unknown usage. */
export async function nestedUsage(root) {
  const parts = []
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (/^session\.v\d+\.jsonl(?:\.gz|\.zstd)?$/.test(entry.name)) {
        const bytes = await readFile(path)
        const text = path.endsWith('.gz') ? gunzipSync(bytes).toString() : path.endsWith('.zstd') ? decompressLog(bytes) : bytes.toString()
        if (!text) throw new Error('Empty session log')
        const events = text.split('\n').filter(Boolean).map(line => JSON.parse(line))
        parts.push(usageOf(events), usageOf(events, 'compaction/summary'))
      }
    }
  }
  try { await walk(root) } catch { return undefined }
  return parts.length ? { sessions: parts.length / 2, ...sumUsage(parts) } : undefined
}

export function costs(results, startedAt, finishedAt) {
  const attempts = results.flatMap(r => r.firstAttempt ? [r.firstAttempt, r] : [r])
  const total = f => {
    const values = attempts.map(f)
    return values.every(Number.isFinite) ? values.reduce((a, b) => a + b, 0) : undefined
  }
  return {
    attempts: attempts.length, wallMs: Date.parse(finishedAt) - Date.parse(startedAt),
    caseMinutes: total(r => r.totalMinutes), reported: total(r => r.tokens?.total),
    evaluatorCopiesMs: total(r => r.measurement?.evaluatorCopiesMs),
    connectorCopiesMs: total(r => r.measurement?.trials?.['broken-copy']?.durationMs ?? (r.measurement?.evaluatorCopiesMs === undefined ? undefined : 0)),
    connectorCopyTokens: total(r => {
      const copies = r.measurement?.trials?.['broken-copy']
      if (!copies) return r.measurement?.evaluatorCopiesMs === undefined ? undefined : 0
      return copies.measured === copies.runs ? copies.tokens : undefined
    }),
    summaries: total(r => r.measurement?.summaries.total), nested: total(r => r.measurement?.nested?.total),
    cacheRead: total(r => r.tokens?.cacheRead),
  }
}
