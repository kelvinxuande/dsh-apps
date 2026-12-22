// Run the hidden check end to end, through dsh, on a plugin folder: the check of the check that
// npm test cannot do (it needs dsh and takes about a minute per plugin).
//
//   node bench/integration/selfcheck.mjs <service slug> <plugin folder> [oracle|cascaded]
//   node bench/integration/selfcheck.mjs slack-messaging test/fixtures/integration/slack-good
//   node bench/integration/selfcheck.mjs slack-messaging --fixtures     the good and every broken Slack fixture
//
// Cascaded maps tools by word overlap here (no model). Prints the verdict, the tests that failed
// and any leak; with --fixtures it also says whether each fixture failed exactly the tests its
// flaw must fail (check.mjs caughtBy).
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { findDsh } from '../../lib/runtime.js'
import { checkIntegration, caughtBy } from './check.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const [slug, target, setting = 'oracle'] = process.argv.slice(2)
if (!slug || !target) { console.error('usage: node bench/integration/selfcheck.mjs <service slug> <plugin folder | --fixtures> [oracle|cascaded]'); process.exit(2) }
const service = await import(pathToFileURL(join(here, 'services', `${slug}.mjs`)).href)
const dsh = findDsh()
if (!dsh) throw new Error('dsh not found (set DSH_BIN)')

const FIXTURES = { good: null, 'token-in-query': 'tokenInQuery', 'one-page': 'onePage', 'error-as-success': 'errorAsSuccess', 'no-retry': 'noRetry', 'retry-no-wait': 'retryNoWait', 'log-token': 'logToken' }
const prefix = slug.split('-')[0]
const jobs = target === '--fixtures'
  ? Object.entries(FIXTURES).map(([k, flaw]) => ({ dir: join(here, '..', '..', 'test', 'fixtures', 'integration', `${prefix}-${k}`), flaw }))
  : [{ dir: resolve(target) }]
let bad = 0
for (const { dir, flaw } of jobs) {
  const { unitRun, score } = await checkIntegration({ dir, dsh, service, setting })
  const failed = score.results.map((r, i) => (r.pass ? -1 : i)).filter(i => i >= 0)
  console.log(`${dir.split('/').pop()}: ${score.pass ? 'PASS' : 'FAIL'} ${score.testsPassed}/${score.tests}${score.leaks.length ? `, ${score.leaks.length} leak(s)` : ''}${unitRun.loaded ? '' : ', did not load'}${unitRun.setupError ? `, setup: ${unitRun.setupError.slice(0, 300)}` : ''}`)
  if (flaw !== undefined) {
    const want = flaw ? caughtBy(service, flaw) : []
    const exact = JSON.stringify(failed) === JSON.stringify(want) && (flaw === 'logToken' ? score.leaks.length > 0 : score.leaks.length === 0)
    console.log(`  ${exact ? 'as expected' : `NOT as expected: failed ${JSON.stringify(failed)}, should fail ${JSON.stringify(want)}`}`)
    if (!exact) bad++
  }
  if (flaw === undefined || process.env.VERBOSE) for (const [i, r] of score.results.entries()) if (!r.pass) console.log(`  test ${i + 1} ${r.tool} [${r.pattern}]: ${r.reason}`)
  for (const l of score.leaks) console.log(`  leak in ${l.where}: ${l.excerpt}`)
  for (const x of score.shippedLocal ?? []) console.log(`  shipped settings point at a local address: ${x.file}: ${x.setting} = ${x.value}`)
  for (const l of unitRun.loadFailures ?? []) console.log(`  load: ${l}`)
}
process.exit(bad ? 1 : 0)
