// Verify a service module: its format, its reference against its own tests, and each broken
// reference against the tests written to catch it (README.md here, "Checking the check").
// Runs in this process against the mock: no dsh, no model. npm test runs it on every service.
//
//   node verify.mjs services/<file>.mjs [more files]      (run in this folder; paths resolve from the current one)
//
// It needs only this folder and ../tool-genesis/score.mjs.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { replayReference, caughtBy, FLAWS } from './check.mjs'

/** The flaws a service's tests must be able to catch, from the patterns it declares. */
export const flawsFor = s => ['tokenInQuery', 'logToken', ...(s.styles?.errors ? ['errorAsSuccess'] : []), ...(s.styles?.pagination ? ['onePage'] : []), ...(s.styles?.retry ? ['noRetry', 'retryNoWait'] : []), ...(s.inbound ? ['acceptForged'] : [])]
const failedOf = r => r.results.map((x, i) => (x.pass ? -1 : i)).filter(i => i >= 0)

/** What is wrong with a module's format: a list of sentences, empty when nothing is. */
export function formatProblems(s, { sizeLimits = true } = {}) {
  const p = []
  const need = (ok, what) => { if (!ok) p.push(what) }
  need(typeof s.slug === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.slug), 'slug: lower-case words joined by hyphens')
  need(['train', 'val', 'test'].includes(s.split), 'split: train, val or test')
  need(typeof s.level === 'string', 'level')
  need(typeof s.service === 'string' && s.service, 'service: the service\'s name')
  need(typeof s.requirement === 'string' && s.requirement.length > 200, 'requirement: the user\'s request')
  need(Array.isArray(s.sources) && s.sources.length >= 1, 'sources: the spec and documentation pages used')
  need(s.styles && typeof s.styles === 'object', 'styles: the patterns the service uses')
  need(Array.isArray(s.operations) && s.operations.length >= 1, 'operations')
  need(typeof s.createState === 'function', 'createState()')
  need(typeof s.reference === 'function', 'reference()')
  need(Array.isArray(s.tools) && s.tools.length >= 1, 'tools: the reference tool definitions')
  need(Array.isArray(s.tests), 'tests')
  if (p.length) return p
  const kinds = Object.values(s.settings ?? {}).map(x => x.kind)
  need(kinds.includes('secret') && kinds.includes('url'), 'settings: at least a secret and a base URL')
  for (const [name, x] of Object.entries(s.settings ?? {})) {
    // The request must name every setting, or the check could not know which keys to set.
    need(s.requirement.includes(`\`${name}\``), `the requirement does not name the setting \`${name}\``)
    if (x.kind === 'secret') need(typeof x.testValue === 'string' && /BENCH/.test(x.testValue) && x.testValue.length >= 16, `settings.${name}.testValue must be unmistakable and at least 16 characters (…-BENCH-…)`)
  }
  for (const o of s.operations) need(typeof o.id === 'string' && typeof o.path === 'string' && (o.methods ?? [o.method]).every(m => typeof m === 'string') && typeof o.handler === 'function', `operation ${o.id ?? o.path}: id, method or methods, path, handler`)
  if (s.inbound || s.tests.some(t => t.webhook)) need(typeof s.sign === 'function' && s.inbound?.portSetting && s.settings?.[s.inbound.portSetting]?.kind === 'port', 'inbound: sign(), inbound.portSetting and a setting of kind port')
  const names = new Set(s.tools.map(t => t.name))
  if (sizeLimits) {
    need(s.tests.length >= 20 && s.tests.length <= 40, `${s.tests.length} tests: 20 to 40 are asked for`)
    need(s.tools.length >= 2 && s.tools.length <= 5 || s.operations.length >= 2, 'at least 2 operations')
  }
  for (const [i, t] of s.tests.entries()) {
    need(t.webhook || names.has(t.tool), `test ${i + 1}: unknown tool ${t.tool}`)
    need(t.expect && typeof t.expect === 'object', `test ${i + 1}: expect`)
    need(typeof t.pattern === 'string', `test ${i + 1}: pattern`)
    for (const f of t.catches ?? []) need(FLAWS.includes(f), `test ${i + 1}: unknown flaw ${f}`)
  }
  return p
}

/**
 * Format, reference and flaws. Returns { problems, reference, flaws } where problems is a list
 * of sentences (empty when the service is sound).
 */
export async function verifyService(s, options = {}) {
  const problems = formatProblems(s, options).map(x => `format: ${x}`)
  if (problems.length) return { problems }
  const good = await replayReference(s)
  for (const [i, r] of good.results.entries()) if (!r.pass) problems.push(`reference: test ${i + 1} (${r.tool}) fails: ${r.reason}`)
  for (const l of good.leaks) problems.push(`reference: leaks a secret in ${l.where}`)
  for (const e of good.log.filter(e => e.mockFailure)) problems.push(`mock: a handler threw on ${e.method} ${e.path}: ${e.mockFailure}`)
  const flaws = flawsFor(s)
  const runs = await Promise.all(flaws.map(f => replayReference(s, { flaws: { [f]: true } })))
  const summary = {}
  for (const [k, f] of flaws.entries()) {
    const r = runs[k], failed = failedOf(r), want = caughtBy(s, f)
    summary[f] = { failed: failed.length, taskPasses: r.pass, leaks: r.leaks.length }
    if (f === 'logToken') {
      if (!r.leaks.length) problems.push(`${f}: the leak was not found (does reference() pass \`log\` to its client?)`)
      if (failed.length) problems.push(`${f}: no test should fail, but ${failed.map(i => i + 1).join(', ')} did`)
      continue
    }
    if (!want.length) problems.push(`${f}: no test is written to catch it (\`catches: ['${f}']\`)`)
    const extra = failed.filter(i => !want.includes(i)), missed = want.filter(i => !failed.includes(i))
    if (extra.length) problems.push(`${f}: fails test(s) ${extra.map(i => i + 1).join(', ')} that do not name it in \`catches\`: ${r.results[extra[0]].reason}`)
    if (missed.length) problems.push(`${f}: test(s) ${missed.map(i => i + 1).join(', ')} name it in \`catches\` but still pass`)
    if (r.leaks.length) problems.push(`${f}: unexpected leak in ${r.leaks[0].where}`)
  }
  return { problems, reference: { testsPassed: good.testsPassed, tests: good.tests, byPattern: good.byPattern }, flaws: summary }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let bad = 0
  for (const f of process.argv.slice(2)) {
    const s = await import(pathToFileURL(resolve(f)).href)
    const v = await verifyService(s)
    console.log(`${f}: ${v.problems.length ? `${v.problems.length} problem(s)` : 'ok'}${v.reference ? `; reference ${v.reference.testsPassed}/${v.reference.tests}; patterns ${Object.entries(v.reference.byPattern).map(([k, x]) => `${k} ${x.tests}`).join(', ')}` : ''}`)
    for (const [flaw, x] of Object.entries(v.flaws ?? {})) console.log(`  ${flaw}: fails ${x.failed} test(s)${x.leaks ? `, ${x.leaks} leak(s)` : ''}; the task ${x.taskPasses ? 'still passes' : 'fails'}`)
    for (const p of v.problems) console.log(`  PROBLEM ${p}`)
    if (v.problems.length) bad++
  }
  process.exit(bad ? 1 : 0)
}
