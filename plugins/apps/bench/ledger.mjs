// One line per run, appended to a file that is tracked. benchmarks/ is not part of the repository, so
// without this a comparison with an earlier run has nothing to read: the runs themselves are local and
// are archived or wiped. The line holds what a trend needs and nothing a transcript would hold —
// numbers, the task's content hash (bench/task-hash.mjs) and what the run ran against.
//
// A row is written whatever the outcome, errors included, so a suite that got slower cannot hide by
// failing. Read it with any spreadsheet, or `sort`, `awk` and `cut`.
import { appendFile, readFile } from 'node:fs/promises'

/** The columns, in order. Append new ones at the end: a reader keyed by name then still reads old rows. */
export const COLUMNS = [
  'ranAt', 'stamp', 'suite', 'task', 'taskHash', 'split', 'level', 'mode', 'rep',
  'pass', 'score', 'stepsPassed', 'stepsTotal', 'falseClaim', 'error',
  'minutes', 'tokens', 'toolCalls', 'turns', 'nudges',
  'commit', 'dirty', 'model', 'effort', 'dsh',
  // A library chain writes one row per step, all of them under the chain's id and hash: `step` is
  // which of its steps the row is, and is empty for every other suite.
  'step',
  // The commit a library the user keeps was at when the run began (--library), and empty for a run
  // without one: a run that may reuse earlier builds is not measured against the same work.
  'library',
  // How the build went, from the run's own record (run-rules.mjs, buildFacts).
  'bundlesTried', 'firstTrialPassed', 'failedTrials', 'installMinutes',
  // What the harness got wrong or could have spared the agent (run-rules.mjs, buildFacts; refusals.mjs).
  'falseFailures', 'refusals', 'predictableRefusals',
  'measurementVersion', 'summaryTokens', 'cacheRead', 'nestedTokens', 'trialMs', 'handoverInput',
  'identicalRetries', 'changedCheck', 'changedBundle', 'indeterminate',
]

/** A cell: one line, no tabs, and nothing for what a run did not measure. */
const cell = v => (v === undefined || v === null ? '' : String(typeof v === 'boolean' ? (v ? 1 : 0) : v).replace(/[\t\r\n]+/g, ' ').trim())

/**
 * The row a result becomes. `run` carries what the whole run shares: the stamp, the suite, the commit
 * and the model. A task's hash comes from the caller, which has the task itself.
 */
export function row(result, { stamp, suite, taskHash, commit, dirty, model, effort, dsh, ranAt }) {
  return {
    ranAt: ranAt ?? new Date().toISOString(), stamp, suite,
    task: result.chain?.id ?? result.task, taskHash, split: result.split ?? 'train', level: result.level,
    mode: result.mode, rep: result.rep,
    pass: result.pass === true, score: result.check?.score, stepsPassed: result.check?.stepsPassed, stepsTotal: result.check?.stepsTotal,
    falseClaim: result.falseClaim === true, error: result.error ? 1 : 0,
    minutes: result.totalMinutes ?? result.minutes, tokens: result.tokens?.total, toolCalls: result.toolCalls, turns: result.turns, nudges: result.nudges,
    commit, dirty, model, effort, dsh,
    step: result.chain?.step,
    library: result.library?.commit,
    bundlesTried: result.bundlesTried, firstTrialPassed: result.firstTrialPassed, failedTrials: result.failedTrials, installMinutes: result.installMinutes,
    measurementVersion: result.measurement?.version, summaryTokens: result.measurement?.summaries.total,
    cacheRead: result.tokens?.cacheRead, nestedTokens: result.measurement?.nested?.total,
    trialMs: result.measurement?.elapsed.apps_trial, handoverInput: result.measurement?.handover?.input,
    identicalRetries: result.retries?.identical, changedCheck: result.retries?.changedCheck,
    changedBundle: result.retries?.changedBundle, indeterminate: result.retries?.indeterminate,
    falseFailures: result.falseFailures, refusals: result.refusals, predictableRefusals: result.predictableRefusals,
  }
}

/** Append rows, writing the header first when the file is new. Nothing is ever rewritten. */
export async function append(path, rows) {
  if (!rows.length) return 0
  const had = await readFile(path, 'utf8').catch(() => '')
  const head = had.trim() ? '' : `${COLUMNS.join('\t')}\n`
  const columns = had.trim() ? had.split(/\r?\n/, 1)[0].split('\t') : COLUMNS
  await appendFile(path, head + rows.map(r => columns.map(c => cell(r[c])).join('\t')).join('\n') + '\n')
  return rows.length
}
