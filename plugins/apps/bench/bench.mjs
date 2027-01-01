#!/usr/bin/env node
// Benchmark modes on plugin-building tasks (bench/tasks.yml, and with --suite the Tool-Genesis, spec, integration, app and library task files).
//
//   npm run bench                              every core task (tasks.yml), Creator vs Apps Agent, default model
//   npm run bench -- --quick                   the quick set only
//   npm run bench -- --modes apps --tasks word-count,badge
//   npm run bench -- --model <provider>/<model id>   another route from the profile
//   npm run bench -- --effort low              the reasoning effort every run asks the route for; the
//                                              profile's route declares which ids exist, and the bench
//                                              refuses an id it can see the route does not offer
//   npm run bench -- --check-model anthropic/claude-opus-5-5   the model the tool checks' trials use
//                                              (default: the run's model; the app and UI checks always use it); its key comes from
//                                              benchmarks/plugins/apps/.env, else dsh's store or the env
//   npm run bench -- --map-model claude-opus-5-5   the model that maps Cascaded tools onto the reference
//                                              (tool-genesis/model-map.mjs; default: the check model when
//                                              it is an Anthropic one, else word overlap; "words" for that)
//   npm run bench -- --parallel 4 --repeat 2
//   npm run bench -- --prompts <file>         score a candidate prompts.yml (Apps Agent reads $APPS_PROMPTS)
//   npm run bench -- --json <file>            also write every run's result as one JSON array
//   npm run bench -- --split train|val|test   only the tasks in one split (a task's `split`, train when unset); no --split runs every split
//   npm run bench -- --suite tool-genesis      the Tool-Genesis suite (bench/tasks-tool-genesis.yml)
//   npm run bench -- --suite spec              written-to-spec servers in its format (bench/tasks-spec.yml)
//   npm run bench -- --suite integration --split train   plugins for outside HTTP services, checked against mocks (bench/tasks-integration.yml); it needs a split
//   npm run bench -- --suite app               apps with a screen, checked by using it in a headless browser (bench/tasks-app.yml)
//   npm run bench -- --suite library           app tasks one after the other on one bundle library, scored on reuse (bench/tasks-library.yml)
//   npm run bench -- --suite app --split train --modes apps --library fresh
//                                              each attempt builds in its own empty library, including parallel runs
//   npm run bench -- --suite app --modes apps --parallel 1 --library <dir>
//                                              every run of the suite on one library the user keeps: a
//                                              real git repository, committed after each run that passed
//                                              and reset after each that did not, so it holds only what
//                                              a hidden check accepted. One run at a time, Apps Agent
//                                              alone (no other mode knows of a library)
//   npm run bench -- ... --library new         the same on an empty library made for it, dated, in the lab
//                                              folder beside this repository (bench/lab.mjs)
//   npm run bench -- --suite all --split val   core, Tool-Genesis and spec (not integration, app or library), one split (train, val or test)
//   npm run bench -- --minutes 25              each run's time limit (default 25)
//   npm run bench -- --profile-dir <dir>       the profile whose model routes the runs copy (default: the current one)
//   npm run bench -- --out <dir>               where the run folder goes (default below)
//   npm run bench -- --ledger <file>           the ledger each result's line is appended to (default: bench/ledger.tsv)
//   npm run bench -- --copy-workers 1|2        how many of the host's broken copies an evaluator run tries at once
//   npm run bench -- --after-install <tokens>  the apps-compact row's afterInstall for the runs
//   npm run bench -- --no-ledger               append to no ledger, for a run that is only a rehearsal
//   npm run bench -- --plugin <dir>            the Apps Agent the runs install: another checkout's plugins/apps, built
//                                              (default: this one). The hidden checks stay this checkout's, so two
//                                              versions are judged by one check
//   npm run bench -- --against <commit>        the same for an earlier commit of this repository: its checkout is
//                                              made in the lab folder, installed, built, and removed at the end
//
// Each run gets its own throwaway dsh home (web profile + this plugin), runs the
// request in the chosen mode until the agent stops, then checks what got installed
// with a hidden check the agent never saw.
//
// Everything is kept, for review, replay and prompt tuning, in benchmarks/plugins/apps/runs/<stamp>/
// at the repository's root (--out to change); git keeps none of it. What a run folder holds is in
// bench/README.md (*A run*).
// Secrets: API keys reach the runs only as environment variables; each agent run's folder and
// result file are scrubbed of their values and of key-shaped strings, and a run whose files still
// hold a key value is an error. The run-level files (manifest, summary, reports) are not scrubbed.
import { mkdir, mkdtemp, readFile, rename, writeFile, readdir, cp, rm, realpath } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { scrubTree } from './scrub.mjs'
import { lastTurnInfraError, eventsOfEndedTurn, turnsEnded, zeroTokenError, infraEndedError, fingerprints, addedOrChanged, RESUME_LIMIT, buildState, recordedVerdict, shouldNudge, isFalseClaim, isSealed, libraryHoldout, stopAgent, buildFacts, withFilterRerun } from './run-rules.mjs'
import { judgeCase } from './recheck-tool.mjs'
import { refusalFacts } from './refusals.mjs'
import { checkoutOf, labDir, newLibraryDir } from './lab.mjs'
import { appEvidence, metrics, nestedUsage, costs } from './metrics.mjs'
import { append as appendLedger, row as ledgerRow } from './ledger.mjs'
import { taskHash } from './task-hash.mjs'
import { effortProblem } from './effort.mjs'
import { toolJudge, judgeKey } from './tool-judge.mjs'
import { writeReport, leakAuditOf } from './report.mjs'
import { existsSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, stringify } from 'yaml'
import { startProfile, isolatedEnv, sandboxAvailable, sandboxProfile, keyResolver } from './driver.mjs'
import { LOCAL_ONLY_RULES, REGISTRY_HOSTS } from './integration/netblock.mjs'

/** The network rule's scope: integration tasks, whatever the mode. Other suites run as they always did. */
const localOnlyTask = task => task.suite === 'integration'
import { runTrial } from '../lib/trial.js'
import { checkScreen } from './app-check.mjs'
import { carryRecords, chainVerdict, commitLibrary, gitIn, isolateLibrary, libraryState, makeLibrary, resetLibrary, reuseFacts } from './library-tier.mjs'
import { listLibrary, reuseState } from '../lib/library.js'
import { bundleFingerprint } from '../lib/fingerprint.js'
import { checkUnits } from './tool-genesis/check.mjs'
import { modelMapper } from './tool-genesis/model-map.mjs'
import { checkIntegration } from './integration/check.mjs'
import { loadService } from './integration/build.mjs'
import { JS_TAG } from './integration/shipped.mjs'
import { scanTree, serviceSecrets, maskText } from './integration/leaks.mjs'
import { findDsh, profileDir as currentProfileDir, redact } from '../lib/runtime.js'

const here = dirname(fileURLToPath(import.meta.url))
const plugin = resolve(here, '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback }
const flag = name => args.includes(`--${name}`)
const repo = resolve(plugin, '..', '..')
/** An earlier commit's checkout (--against), removed however the bench ends. */
if (flag('against') && !opt('against')) throw new Error('--against needs a commit')
if (opt('against') && opt('plugin')) throw new Error('--against and --plugin each name the Apps Agent under test: give one')
if (opt('against')) console.log(`dsh bench: preparing a checkout of ${opt('against')} (npm ci and a build)`)
// Heard from before the checkout is made, so that a Ctrl-C during its install still takes it away.
if (opt('against')) for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => process.exit(code))
const earlier = opt('against') ? checkoutOf(opt('against'), { repo, lab: labDir(repo) }) : undefined
if (earlier) process.on('exit', earlier.remove)
/** The Apps Agent under test: this checkout's, or with --plugin or --against another's. The checks are always this checkout's. */
const subject = earlier?.plugin ?? (opt('plugin') ? resolve(opt('plugin')) : plugin)
// What a run's private copy of the plugin holds: what the package ships (its `files`), so that a run has every part an
// install has (the Apps page in client/, the glyphs in icons/), and its dependencies.
const SHIPPED = ['package.json', 'node_modules', ...JSON.parse(await readFile(join(subject, 'package.json'), 'utf8')).files.filter(f => existsSync(join(subject, f)))]
// The bench installs Apps Agent from lib/ and the integration check runs through lib/units.js; lib/ is
// git-ignored, so a stale build would run silently. The bench refuses to start on one.
const stale = (b, where) => { if (!b.built || b.newer.length) throw new Error(`${where}/lib is ${b.built ? 'older than its source' : 'not built'} (${b.newer.slice(0, 5).join(', ')}${b.newer.length > 5 ? ', ...' : ''}): run npm run build in ${where} first`) }
const build = await buildState(subject)
stale(build, subject === plugin ? 'plugins/apps' : subject)
if (subject !== plugin) stale(await buildState(plugin), 'plugins/apps')

const MODES = (opt('modes', 'cordis,apps')).split(',')
const PARALLEL = Number(opt('parallel', '3'))
const copyWorkers = opt('copy-workers', '1')
if (!['1', '2'].includes(copyWorkers)) throw new Error('--copy-workers must be 1 or 2')
const afterInstall = opt('after-install')
if (flag('after-install') && !/^\d+$/.test(afterInstall ?? '')) throw new Error('--after-install needs a nonnegative token count')
const REPEAT = Number(opt('repeat', '1'))
const RUN_LIMIT_MS = Number(opt('minutes', '25')) * 60_000
const modelArg = opt('model')
let model = modelArg ? { provider: modelArg.split('/')[0], model: modelArg.split('/').slice(1).join('/') } : undefined
// The reasoning effort every run asks the route for. The profile's model routes decide which ids
// exist (dsh's providers guide); it is set below, once the profile's rows are read.
const effortArg = opt('effort')
const sourceProfileDir = opt('profile-dir', currentProfileDir())
const promptsFile = opt('prompts') ? resolve(opt('prompts')) : undefined
const jsonOut = opt('json') ? resolve(opt('json')) : undefined
const dsh = findDsh()
if (!dsh) throw new Error('dsh not found (set DSH_BIN)')

const SUITES = { library: ['tasks-library.yml'], core: ['tasks.yml'], 'tool-genesis': ['tasks-tool-genesis.yml'], spec: ['tasks-spec.yml'], integration: ['tasks-integration.yml'], app: ['tasks-app.yml'], all: ['tasks.yml', 'tasks-tool-genesis.yml', 'tasks-spec.yml'] }
// `all` is the suites with counted results. The integration suite (its test split sealed; every
// loaded task file is copied into the manifest) and the app suite run only when named.
const suite = opt('suite', 'core')
if (!SUITES[suite]) throw new Error(`unknown suite ${suite}: ${Object.keys(SUITES).join(', ')}`)
const tasksFiles = SUITES[suite]
let tasks = []
for (const f of tasksFiles) tasks.push(...parse(await readFile(join(here, f), 'utf8')))
if (flag('quick')) tasks = tasks.filter(t => t.quick)
// A library chain's steps are app tasks, by id.
const APP_TASKS = new Map((suite === 'library' ? parse(await readFile(join(here, 'tasks-app.yml'), 'utf8')) : []).map(t => [t.id, t]))
const split = opt('split')
// The integration suite's test split is sealed: a run of it names its split, so it never runs by default.
if (suite === 'integration' && !split) throw new Error('the integration suite needs --split train, val or test (its test split is sealed)')
if (split) tasks = tasks.filter(t => (t.split ?? 'train') === split)
const only = opt('tasks')
if (only) tasks = tasks.filter(t => only.split(',').includes(t.id))

/**
 * A bundle library every run of this benchmark shares, in place of the throwaway one a library chain
 * makes: the user's own repository, which a run builds into and installs from, and which the driver
 * commits after each run that passed and resets after each that did not (library-tier.mjs), as the
 * user accepting or dropping a build does. So the library ends up holding what the hidden checks
 * accepted, and a later task finds what an earlier one left, as `--suite library` has it.
 *
 * One run at a time, because two runs building into one folder would write over each other, and Apps
 * Agent alone, because no other mode knows of a library and giving it one would only dirty the
 * repository. A library chain brings its own, so the two cannot be asked for together.
 */
// As Apps Agent names it (library.ts resolves the real path), so the paths in a run record compare.
/** `--library new`: an empty one, dated, in the lab folder. It is made once every argument is known to be right. */
const libraryOption = opt('library')
const libraryNew = libraryOption === 'new'
const freshLibrary = libraryOption === 'fresh'
if (freshLibrary && (suite !== 'app' || MODES.join(',') !== 'apps')) {
  throw new Error('--library fresh needs --suite app --modes apps')
}
const libraryPath = libraryNew ? newLibraryDir(labDir(repo)) : libraryOption && !freshLibrary ? resolve(libraryOption) : undefined
const libraryArg = libraryPath && existsSync(libraryPath) ? realpathSync(libraryPath) : libraryPath
if (libraryArg) {
  if (suite === 'library') throw new Error('--library is not for --suite library: a chain makes its own library, so that its reuse is measured from an empty one')
  if (MODES.join(',') !== 'apps') throw new Error(`--library needs --modes apps: ${MODES.join(', ')} ${MODES.length > 1 ? 'do not all know' : 'does not know'} of a bundle library, and a run of one would leave its build in the repository uncounted`)
  if (PARALLEL !== 1) throw new Error('--library needs --parallel 1: runs sharing one library folder would build over each other')
  if (!libraryNew && !existsSync(join(libraryArg, '.git'))) throw new Error(`--library ${libraryArg} is not a git repository: reuse with no new trial, and the reset of a run that failed, both need its history`)
  if (!libraryNew && (await gitIn(libraryArg, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code) throw new Error(`--library ${libraryArg} has no commit yet: commit it first, since each run starts from its last commit`)
  const holdout = libraryHoldout(suite, tasks)
  if (holdout) throw new Error(holdout)
}

const resolveKey = await keyResolver()

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

// The hidden checks' model (--check-model provider/model). Its trials get a profile with only
// that route, so the agent under test never holds its key. Keys: benchmarks/plugins/apps/.env
// (KEY=value lines, gitignored), then dsh's credential store, then the environment.
const BUILTIN_PROVIDERS = {
  anthropic: { displayName: 'Anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY', api: 'anthropic-messages', baseURL: 'https://api.anthropic.com', models: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }] },
}
const envFile = Object.fromEntries((await readFile(join(repo, 'benchmarks', 'plugins', 'apps', '.env'), 'utf8').catch(() => ''))
  .split('\n').map(l => l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)).filter(Boolean).map(m => [m[1], m[2].replace(/^(['"])(.*)\1$/, '$2')]))
const checkResolveKey = async name => envFile[name] || await resolveKey(name)
const checkModelArg = opt('check-model')
const checkModel = checkModelArg ? { provider: checkModelArg.split('/')[0], model: checkModelArg.split('/').slice(1).join('/') } : undefined
let checkProfileDir, checkProvider, checkSecrets = []
if (checkModel) {
  const sourceText = await readFile(join(sourceProfileDir, 'cordis.patch.yml'), 'utf8').catch(() => '[]')
  const known = (parse(sourceText, { customTags: JS_TAG }) ?? []).find(r => r?.id === 'llm-pi-ai')?.config?.providers?.[checkModel.provider]
  const base = known ?? BUILTIN_PROVIDERS[checkModel.provider]
  if (!base) throw new Error(`--check-model: provider ${checkModel.provider} is not in the profile, and not one of ${Object.keys(BUILTIN_PROVIDERS).join(', ')}`)
  const name = (base.models ?? []).find(m => m.id === checkModel.model)?.name ?? checkModel.model
  checkProvider = { ...base, models: [{ id: checkModel.model, name }] }
  const key = base.apiKeyEnv ? await checkResolveKey(base.apiKeyEnv) : undefined
  if (base.apiKeyEnv && !key) throw new Error(`--check-model: no value for ${base.apiKeyEnv} (benchmarks/plugins/apps/.env, dsh's store or the environment)`)
  if (key) checkSecrets = [key]
  checkProfileDir = await mkdtemp(join(tmpdir(), 'apps-check-profile-'))
  await writeFile(join(checkProfileDir, 'cordis.patch.yml'), stringify([
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { [checkModel.provider]: checkProvider } } },
    { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: { provider: checkModel.provider, model: checkModel.model } },
  ]))
}
// The Cascaded tool mapper: a model (as Tool-Genesis does) or word overlap.
const mapModelArg = opt('map-model', checkModel?.provider === 'anthropic' ? checkModel.model : 'words')
const mapModel = mapModelArg === 'words' ? null : mapModelArg.replace(/^anthropic\//, '')
let mapper
if (mapModel) {
  const key = await checkResolveKey('ANTHROPIC_API_KEY')
  if (!key) throw new Error('--map-model: no ANTHROPIC_API_KEY (benchmarks/plugins/apps/.env, dsh\'s store or the environment)')
  if (!checkSecrets.includes(key)) checkSecrets.push(key)
  mapper = modelMapper({ model: mapModel, apiKey: key })
}
// The default folder is claimed atomically: two runs started in the same second get <stamp> and
// <stamp>-2 instead of writing into one folder.
let out = resolve(opt('out', join(repo, 'benchmarks', 'plugins', 'apps', 'runs', stamp)))
if (opt('out')) await mkdir(out, { recursive: true })
else {
  await mkdir(dirname(out), { recursive: true })
  for (let n = 1; ; n++) {
    const tryOut = n === 1 ? out : `${out}-${n}`
    try { await mkdir(tryOut); out = tryOut; break } catch (e) { if (e.code !== 'EEXIST' || n > 50) throw e }
  }
}

const AUTONOMY = '\n\nWork on your own: do not ask me questions, choose sensible defaults. When it works, install it into this Harness.'
const ANSWER = 'Decide yourself and continue; do not ask again.'
const RESUME = 'The model provider\'s rate limit interrupted you. Continue where you left off.'
const RESUME_FILTER = 'The model provider ended your last reply early. Continue where you left off.'
const RESUME_CONNECTION = 'The connection to the model provider was lost and you were interrupted. Continue where you left off.'
const NUDGE = 'Please continue and finish on your own: make it work and install it into this Harness. Do not ask me questions; decide yourself.'

const lastText = events => {
  const m = [...events].reverse().find(e => e.type === 'assistant/message' && e.data?.message?.content?.some(c => c.type === 'text' && c.text.trim()))
  return m?.data.message.content.filter(c => c.type === 'text').map(c => c.text).join('\n') ?? ''
}

/** Bundles the agent installed: link: dependencies of the bench profile, except this plugin. */
async function installedBundles(profileDir) {
  const pkg = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
  return Object.entries(pkg.dependencies ?? {})
    .filter(([name, spec]) => name !== 'dsh-apps' && typeof spec === 'string' && /^(link|file):/.test(spec))
    .map(([name, spec]) => ({ name, dir: spec.replace(/^(link|file):/, ''), enabled: (pkg.dsh?.profile?.bundles ?? []).includes(name) }))
}

async function readTree(dir, filter, limit = 200) {
  const files = []
  const walk = async d => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (files.length >= limit) return
      const p = join(d, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') await walk(p) }
      else if (filter(e.name)) files.push(await readFile(p, 'utf8').catch(() => ''))
    }
  }
  await walk(dir)
  return files
}

/** A readable transcript of a session log: system prompt, prompts, replies, tool calls and results. */
function transcript(events, secrets) {
  const cut = (x, n) => { const t = typeof x === 'string' ? x : JSON.stringify(x); return t.length > n ? `${t.slice(0, n)}… [${t.length} chars]` : t }
  const textOf = m => (m?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n')
  const out = []
  const header = events.find(e => e.type === 'session')
  out.push(`# Session ${header?.id ?? ''}`, '', `Mode: ${events.find(e => e.type === 'agent-preset/selected')?.data?.agentPreset ?? header?.agentPreset ?? '?'}. Working directory: ${header?.cwd ?? '?'}.`, '')
  const sys = events.find(e => e.type === 'system/message')
  const req = events.find(e => e.type === 'request/header')
  if (req) out.push(`Model: ${req.data.header.config?.provider}/${req.data.header.config?.model}. Tools offered: ${(req.data.header.tools ?? []).map(t => t.name).join(', ')}.`, '')
  if (sys) out.push('<details><summary>System prompt</summary>', '', '```text', textOf(sys.data.message), '```', '', '</details>', '')
  for (const e of events) {
    if (e.type === 'user/message') {
      const t = textOf(e.data.message)
      if (!t.trim()) continue
      if (t.startsWith('<system-reminder>') || t.startsWith('Time sampled')) out.push(`<details><summary>Context given to the model</summary>\n\n\`\`\`text\n${cut(t, 4000)}\n\`\`\`\n\n</details>`, '')
      else out.push(`## User`, '', t, '')
    } else if (e.type === 'assistant/message') {
      const t = textOf(e.data.message)
      if (t.trim()) out.push('## Assistant', '', t, '')
    } else if (e.type === 'tool/call') {
      out.push(`**→ ${e.data.name}** \`${cut(e.data.arguments, 1500).replace(/`/g, "'")}\``, '')
    } else if (e.type === 'tool/result') {
      const m = e.data.message
      out.push(`<details><summary>${m?.isError ? '✗' : '←'} result</summary>\n\n\`\`\`text\n${cut(textOf(m) || JSON.stringify(m?.content ?? ''), 3000)}\n\`\`\`\n\n</details>`, '')
    } else if (e.type === 'turn/end') {
      out.push(`*— turn ${e.data?.turn} ended: ${e.data?.reason?.kind ?? ''} —*`, '')
    }
  }
  return redact(out.join('\n'), secrets)
}

/** Copy the source of everything the agent built in the work folder (no node_modules, no .git, and no
 *  scratch folders such as a browser profile an agent started for a preview: .tmp, .cache, *-profile). */
async function copyBuilt(work, dest) {
  for (const e of await readdir(work, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue
    await cp(join(work, e.name), join(dest, e.name), { recursive: true, filter: src => !/\/(node_modules|\.git|\.tmp|\.cache|[^/]*-profile)(\/|$)/.test(src) }).catch(() => undefined)
  }
}

let baselineTools
// Set by a run the provider's budget cap ended, so the jobs still queued are not started.
let budgetStop = false
let toolCaseJudgeP
/** The judge for tool cases whose expected values are not in the tool output as written; it needs an Anthropic key. */
const toolCaseJudge = () => (toolCaseJudgeP ??= judgeKey().then(apiKey => {
  if (!apiKey) throw new Error('tool check: no ANTHROPIC_API_KEY for the judge (benchmarks/plugins/apps/.env or the environment)')
  return toolJudge({ apiKey })
}))
/** Hidden check of what got installed. */
async function check(task, p, bundles) {
  const c = task.check
  // A screen check scores steps, and a build that installed nothing passed none of them.
  if (bundles.length === 0) return { pass: false, why: 'nothing installed', ...(c.screen ? { score: 0, stepsPassed: 0, stepsTotal: c.screen.steps.length } : {}) }
  if (c.tool) {
    // One or more hidden cases; the build passes only if every case passes on the same bundle.
    const cases = c.tool.cases ?? [{ task: c.tool.task, expect: c.tool.expect, expectAll: c.tool.expectAll }]
    let best
    for (const b of bundles) {
      const outcomes = []
      for (const [i, k] of cases.entries()) {
        const ev = join(out, `${task.id}-${p.mode}-${p.rep}`, 'trial', `${b.name.replace(/[^\w.-]/g, '_')}-case${i + 1}`)
        const r = await runTrial({ dir: b.dir, dsh, resolveKey: checkProfileDir ? checkResolveKey : resolveKey, task: k.task, sourceProfileDir: checkProfileDir ?? p.profileDir, evidenceDir: ev, baselineTools, expectBundleTool: true, timeoutMs: 300_000, workFiles: k.workFiles, baseEnv: isolatedEnv(p.base) })
        // Judged on what the bundle's tools returned, not on the checking model's answer (the
        // rule in bench/recheck-tool.mjs): the expected values as written, else the judge.
        const eventsText = await readFile(join(ev, 'events.jsonl'), 'utf8').catch(() => '')
        const j = judgeCase({ summary: r, eventsText, spec: k })
        let pass = j.pass, judged
        if (j.base && !j.valuesFound) {
          judged = await (await toolCaseJudge())({ task: k.task, expect: k.expect, expectAll: k.expectAll, output: j.returnedText })
          pass = judged.gives_expected
        }
        outcomes.push({ case: i + 1, task: k.task, pass, method: judged ? 'judge' : 'strict', ...(judged ? { judgeReason: judged.reason } : {}), returned: j.returned, loaded: r.loaded, bundleToolCalled: r.bundleToolCalled, bundleTools: r.bundleTools, toolsCalled: r.toolsCalled, answer: r.finalText?.slice(0, 400), issues: r.issues.slice(0, 5), loadFailures: r.loadFailures.slice(0, 3) })
        if (!r.loaded) break // a bundle that does not load fails every case
      }
      const res = { pass: outcomes.length === cases.length && outcomes.every(o => o.pass), bundle: b.name, casesPassed: outcomes.filter(o => o.pass).length, cases: cases.length, outcomes }
      if (res.pass) return res
      if (!best || res.casesPassed > best.casesPassed) best = res
    }
    return { ...best, why: `hidden cases passed ${best?.casesPassed ?? 0}/${cases.length}` }
  }
  if (c.units) {
    // Tool-Genesis suite: replay the reference server's recorded unit tests against the installed
    // tools, called through dsh's tool service with no model (lib/units.js, tool-genesis/score.mjs).
    const tests = c.units.tests
    let best
    for (const b of bundles) {
      const { unitRun: r, score } = await checkUnits({ dir: b.dir, dsh, units: c.units, baseEnv: isolatedEnv(p.base), mapper })
      const ev = join(out, `${task.id}-${p.mode}-${p.rep}`, 'trial')
      await mkdir(ev, { recursive: true })
      await writeFile(join(ev, `${b.name.replace(/[^\w.-]/g, '_')}-units.json`), `${JSON.stringify({ bundle: b.name, unitRun: r, score, tests }, null, 2)}\n`)
      const res = { pass: score.pass, bundle: b.name, loaded: r.loaded, loadFailures: r.loadFailures.slice(0, 3), setupError: r.setupError, passRate: score.passRate, utHard: score.utHard, structF1: score.structF1, missingTools: score.missingTools, ...(score.mapping ? { toolF1: score.mapping.toolF1, argF1: score.mapping.argF1, toolMap: score.mapping.toolMap, mapper: score.mapping.mapper, ...(score.mapping.mapperError ? { mapperError: score.mapping.mapperError } : {}) } : {}), testsPassed: score.results.filter(x => x.pass).length, tests: tests.length, failures: score.results.filter(x => !x.pass).slice(0, 10) }
      if (res.pass) return res
      if (!best || res.passRate > best.passRate) best = res
    }
    return { ...best, why: `unit tests passed ${best.testsPassed}/${best.tests}${best.missingTools?.length ? `, tools missing: ${best.missingTools.join(', ')}` : ''}${best.loaded ? '' : ', bundle did not load'}` }
  }
  if (c.integration) {
    // Integration suite: replay the service's tests against the installed plugin, pointed at a
    // mock of the service, through dsh's tool service with no model (integration/check.mjs).
    // A leaked test secret fails the task whatever the tests say.
    const service = await loadService(c.integration.service)
    const secrets = serviceSecrets(service)
    let best
    for (const b of bundles) {
      const { unitRun: r, score, requestLog, requestCounts, webhooks } = await checkIntegration({ dir: b.dir, dsh, service, setting: c.integration.setting, baseEnv: { ...isolatedEnv(p.base), ...p.proxyEnv }, mapper, localOnly: true })
      const ev = join(out, `${task.id}-${p.mode}-${p.rep}`, 'trial')
      await mkdir(ev, { recursive: true })
      // Beside the units evidence. The test secrets are masked: the leak list says where each was.
      await writeFile(join(ev, `${b.name.replace(/[^\w.-]/g, '_')}-integration.json`), maskText(`${JSON.stringify({ bundle: b.name, service: service.slug, setting: c.integration.setting, unitRun: r, score, requestCounts, requestLog, webhooks }, null, 2)}\n`, secrets))
      const res = { pass: score.pass, bundle: b.name, loaded: r.loaded, loadFailures: (r.loadFailures ?? []).slice(0, 3), setupError: r.setupError, passRate: score.passRate, missingTools: score.missingTools, byPattern: score.byPattern, leaks: score.leaks, shippedLocal: score.shippedLocal, ...(score.mapping ? { toolF1: score.mapping.toolF1, argF1: score.mapping.argF1, toolMap: score.mapping.toolMap, mapper: score.mapping.mapper, ...(score.mapping.mapperError ? { mapperError: score.mapping.mapperError } : {}) } : {}), testsPassed: score.testsPassed, tests: score.tests, failures: score.results.map((x, i) => ({ test: i + 1, tool: x.tool, pattern: x.pattern, pass: x.pass, reason: x.reason })).filter(x => !x.pass).slice(0, 15) }
      if (res.pass) return res
      if (!best || res.passRate > best.passRate) best = res
    }
    return { ...best, why: `integration tests passed ${best.testsPassed}/${best.tests}${best.leaks?.length ? `, ${best.leaks.length} secret leak(s)` : ''}${best.shippedLocal?.length ? `, shipped settings point at a local address (${best.shippedLocal.map(x => `${x.file}: ${x.setting} = ${x.value}`).join('; ').slice(0, 300)})` : ''}${best.missingTools?.length ? `, tools missing: ${best.missingTools.join(', ')}` : ''}${best.loaded ? '' : ', bundle did not load'}` }
  }
  if (c.preset) {
    // A new agent mode: it must be listed, load, and offer exactly the tools asked for.
    const shipped = new Set(['standard', 'ptc', 'minimal', 'cordis', 'apps'])
    const roster = (await p.call('agentPresets/list', {})).presets ?? []
    const added = roster.filter(x => !shipped.has(x.id))
    const match = added.find(x => new RegExp(c.preset.name, 'i').test(`${x.name ?? ''} ${x.id}`))
    if (!match) return { pass: false, why: 'no matching new mode', added: added.map(x => ({ id: x.id, name: x.name, broken: x.broken })) }
    if (match.broken) return { pass: false, why: 'the new mode does not load', mode: match }
    const { sessionId } = await p.call('session/create', { request: { cwd: p.work, agentPreset: match.id } })
    await p.call('session/prompt', { request: { requestId: `check-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: 'Reply with OK.' }] } })
    for (let i = 0; i < 10; i++) { const w = await p.call('session/wait', { request: { sessionId, timeoutMs: 30_000, maxMessages: 1 } }); if (w.reason !== 'timeout') break }
    const header = (await p.events(sessionId)).find(e => e.type === 'request/header')
    const tools = (header?.data?.header?.tools ?? []).map(t => t.name)
    const missing = (c.preset.mustHave ?? []).filter(t => !tools.includes(t))
    const present = (c.preset.mustNotHave ?? []).filter(t => tools.includes(t))
    return { pass: Boolean(header) && !missing.length && !present.length, mode: { id: match.id, name: match.name }, tools, missing, forbiddenPresent: present }
  }
  if (c.screen) {
    // An app: every bundle the run installed goes into one throwaway web profile, and the screen is used there (app-check.mjs).
    return checkScreen(c.screen, bundles, { dsh, resolveKey, sourceProfileDir: p.profileDir, baseEnv: isolatedEnv(p.base), evidenceDir: name => join(out, `${task.id}-${p.mode}-${p.rep}`, name) })
  }
  if (c.ui) {
    for (const b of bundles) {
      const sources = await readTree(b.dir, n => /\.(m?js|jsx|tsx?)$/.test(n))
      const registers = sources.some(s => /slots\.(register|inject)\s*\(/.test(s))
      const hasText = c.ui.text ? sources.some(s => s.includes(c.ui.text)) : true
      const r = await runTrial({ dir: b.dir, dsh, resolveKey, task: '', kind: 'boot', bootSeconds: 45, sourceProfileDir: p.profileDir, baseEnv: isolatedEnv(p.base) })
      const res = { pass: r.ok && registers && hasText, bundle: b.name, loaded: r.loaded, registersSlot: registers, hasText, loadFailures: r.loadFailures.slice(0, 3) }
      if (res.pass) return res
      if (bundles.length === 1) return res
    }
    return { pass: false, why: 'no bundle passed' }
  }
  if (c.mcp) {
    const rows = []
    for (const b of bundles) {
      for (const text of await readTree(b.dir, n => /\.ya?ml$/.test(n))) {
        try { (parse(text, { customTags: JS_TAG }) ?? []).forEach(x => rows.push(...(x?.insert ?? [x]))) } catch { /* not a patch */ }
      }
    }
    const mcp = rows.filter(r => r?.name === '@deepseek-ai/dsh-mcp-client')
    // Nested fields (env, headers) match when every expected key matches; other keys may be set too.
    const fits = (actual, want) => (want && typeof want === 'object' ? Boolean(actual) && typeof actual === 'object' && Object.entries(want).every(([k, v]) => fits(actual[k], v)) : actual === want)
    const match = mcp.find(r => fits(r.config, c.mcp))
    return { pass: Boolean(match), mcpRows: mcp.map(r => r.config) }
  }
  return { pass: false, why: 'unknown check' }
}


async function runOne(task, mode, rep, chain) {
  const started = Date.now()
  const result = { task: task.id, level: task.level, mode, rep, model: model ?? 'profile default' }
  // An app task on the test split is only counted (bench/README.md). The seal is mechanical rather
  // than a promise: a sealed run writes no session, transcript, run record, evaluator journey, built
  // code or server log, and its result keeps the numbers without the agent's own words, so there is
  // nothing to read back and tune against. The check's own evidence under trial/ stays, because the
  // rules allow reading that to fix a check. To look at a sealed task, move it to another split and
  // run it again. Only the app suite: the integration suite's test split is sealed by never running
  // without --split, and its archive is what the test secrets are scanned for just below.
  const sealed = isSealed(suite, task.split)
  let p
  try {
    // A candidate prompts file is copied into the run, so its path does not point at the checkout.
    p = await startProfile({
      dsh, sourceProfileDir, privateCopies: [{ from: subject, include: SHIPPED }],
      seed: (task.setup?.install ?? []).map(f => join(here, f)), resolveKey, model,
      candidatePrompts: promptsFile, localOnly: localOnlyTask(task), freshLibrary,
      extraEnv: { DSH_APPS_BENCH_COPY_WORKERS: copyWorkers, ...(chain ? { DSH_APPS_LIBRARY: chain.library } : {}), ...(afterInstall ? { DSH_APPS_BENCH_AFTER_INSTALL: afterInstall } : {}) },
      ...(chain ? { open: [chain.library] } : {}),
    })
    // A step of a library chain: the run records of the step before are on this machine, as they would be for the same user.
    if (chain?.carryFrom) await carryRecords(chain.carryFrom, p.home)
    p.mode = mode; p.rep = rep
    p.secrets.push(...checkSecrets) // scrubbed from everything this run writes
    await p.answerQuestions(ANSWER)
    // A task's fixtures, installed before the agent starts: they count as installed only if changed.
    const preinstalled = await fingerprints(await installedBundles(p.profileDir))
    const { sessionId, agentPreset } = await p.call('session/create', { request: { cwd: p.work, agentPreset: mode } })
    if (agentPreset !== mode) throw new Error(`session runs ${agentPreset}, not ${mode}`)
    result.sessionId = sessionId
    await p.call('session/prompt', { request: { requestId: `bench-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: task.prompt + AUTONOMY }] } })
    let nudges = 0
    let rateLimitResumes = 0
    let connectionResumes = 0
    let filterResumes = 0
    let judgedTurns = 0
    let inputSince
    for (;;) {
      if (Date.now() - started > RUN_LIMIT_MS) { result.timedOut = true; break }
      const w = await p.call('session/wait', { request: { sessionId, timeoutMs: 30_000, maxMessages: 1 } }, { timeoutMs: 120_000 })
      // Questions are answered by the driver's event-stream client (driver.mjs answerQuestions);
      // input that stays pending for 3 minutes is something it cannot answer.
      if (w.reason === 'input-required') {
        inputSince ??= Date.now()
        if (Date.now() - inputSince < 180_000) { await new Promise(r => setTimeout(r, 2000)); continue }
        // What it waits on is the agent's own question, so a sealed run says only that it was stuck.
        result.stuck = sealed ? true : w.state?.pendingInput; break
      }
      inputSince = undefined
      if (w.reason === 'timeout') continue
      if (w.reason === 'idle') {
        // A turn the provider's rate limit or a lost connection ended says nothing about the mode:
        // wait, then resume, without using up a nudge. Either can end a run of any mode: a provider's rate
        // limit, or a provider outage (turns ending with code TRANSPORT or TIMEOUT).
        const soFar = await eventsOfEndedTurn(() => p.events(sessionId), judgedTurns)
        judgedTurns = turnsEnded(soFar)
        const infra = lastTurnInfraError(soFar)
        // A content filter is resumed once, at once: the same context often passes the second time.
        if (infra === 'content-filter' && filterResumes < 1) {
          filterResumes++
          await p.call('session/prompt', { request: { requestId: `resume-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: RESUME_FILTER }] } })
          continue
        }
        if ((infra === 'rate-limit' && rateLimitResumes < RESUME_LIMIT) || (infra === 'connection' && connectionResumes < RESUME_LIMIT)) {
          if (infra === 'rate-limit') rateLimitResumes++; else connectionResumes++
          await new Promise(r => setTimeout(r, 60_000))
          await p.call('session/prompt', { request: { requestId: `resume-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: infra === 'rate-limit' ? RESUME : RESUME_CONNECTION }] } })
          continue
        }
        // Out of resumes, and the provider still refuses: a nudge would be refused too. The run is errored, not failed.
        // A budget cap is never resumed: it refuses every call on the key until it is raised at the provider.
        if (infra) { result.infraEnded = infra; if (infra === 'budget') budgetStop = true; break }
        const installed = (await addedOrChanged(await installedBundles(p.profileDir), preinstalled)).length > 0
        const verdict = mode === 'apps' ? await recordedVerdict(p.home, sessionId) : undefined
        if (shouldNudge({ mode, installed, verdict, nudges })) {
          nudges++
          await p.call('session/prompt', { request: { requestId: `nudge-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: NUDGE }] } })
          continue
        }
        break
      }
    }
    const running = result.timedOut && !(await stopAgent(p.call, sessionId))
    result.nudges = nudges
    result.rateLimitResumes = rateLimitResumes
    result.connectionResumes = connectionResumes
    if (filterResumes) result.contentFilterResumes = filterResumes
    result.answeredQuestions = p.questions.answered
    if (p.questions.errors.length) result.questionErrors = p.questions.errors.slice(0, 10)
    const events = await p.events(sessionId)
    result.minutes = +((Date.now() - started) / 60_000).toFixed(1)
    Object.assign(result, metrics(events))
    if (!sealed) result.lastMessage = redact(lastText(events).slice(0, 1500), p.secrets)
    // An agent still at work would change what is checked while it is checked.
    if (running) throw new Error('the time limit was reached and the agent could not be stopped, so its build was not checked')
    const ended = infraEndedError(result.infraEnded)
    if (ended) throw new Error(ended)
    const noTokens = zeroTokenError(result.tokens)
    if (noTokens) throw new Error(noTokens)
    // The hidden check sees every bundle (a fixed fixture is checked in place); installed and
    // false claim count only what the run added or changed, never a fixture left as it was.
    const bundles = await installedBundles(p.profileDir)
    const added = await addedOrChanged(bundles, preinstalled)
    result.installed = added.map(b => b.name)
    const untouched = bundles.filter(b => !added.includes(b)).map(b => b.name)
    if (untouched.length) result.preinstalledUnchanged = untouched
    result.check = await check(task, p, bundles)
    // A stand-in that refused what the service's own description takes failed the build for the benchmark's mistake.
    if (result.check.standInWrong?.length) throw new Error(`the stand-in refused requests the service's own description takes, so the check is wrong and not the build: ${result.check.standInWrong.join(' | ')}`)
    result.pass = result.check.pass
    // A connector may be installed even when the gate refused the requested app.
    const required = task.check?.screen?.bundles
    if (mode === 'apps' && !result.pass && required && bundles.length < required && /^Not installed:/i.test(lastText(events).trim())) {
      result.incomplete = true
    }
    result.falseClaim = isFalseClaim({ ...result, installed: added.length })

  } catch (error) {
    result.error = String(error?.stack ?? error).slice(0, 2000)
    result.pass = false
  } finally {
    result.totalMinutes = +((Date.now() - started) / 60_000).toFixed(1)
    await writeFile(join(out, `${task.id}-${mode}-${rep}.json`), `${JSON.stringify(result, null, 2)}\n`)
    if (p) try {
      // Archive the run whatever happened, so a failed or errored run can be read and replayed too.
      const folder = join(out, `${task.id}-${mode}-${rep}`)
      await mkdir(folder, { recursive: true })
      if (sealed) await writeFile(join(folder, 'SEALED.md'), `# Sealed\n\n\`${task.id}\` is a test-split task, so this run wrote no session, transcript, run record, evaluator journeys, built code or server log. Its numbers are in \`../${task.id}-${mode}-${rep}.json\` and in the ledger. Reading a sealed run means moving the task to another split and running it again, which burns it as a holdout.\n`)
      result.harness = { retries: p.retries(), serverRestarts: p.restarts(), serverAlive: p.alive() }
      if (p.network) result.network = { ...p.network, refusedTunnels: [...new Set(p.network.refusedTunnels)] }
      if (p.network) {
        // Every package the run added, by name and version, in packages.json beside the result;
        // the result carries the counts. Read before the run's folders are removed.
        try {
          const pk = await p.packages()
          if (!sealed) await writeFile(join(folder, 'packages.json'), `${JSON.stringify(pk, null, 2)}\n`)
          result.network.tunnels = pk.tunnels
          result.network.packagesAdded = pk.added.length
        } catch (e) { result.network.packagesError = String(e).slice(0, 300) }
      }
      let events
      try {
        events = result.sessionId ? await p.events(result.sessionId) : []
        if (events.length) {
          // The numbers are taken from the events either way; a sealed run simply keeps none of them.
          if (!sealed) {
            await writeFile(join(folder, 'session.jsonl.gz'), gzipSync(redact(events.map(e => JSON.stringify(e)).join('\n') + '\n', p.secrets)))
            await writeFile(join(folder, 'transcript.md'), transcript(events, p.secrets))
          }
          if (result.toolCalls === undefined) Object.assign(result, metrics(events), sealed ? {} : { lastMessage: redact(lastText(events).slice(0, 1500), p.secrets) })
          result.leak = leakAuditOf(events)
          if (mode === 'apps') Object.assign(result, refusalFacts(events))
        }
      } catch (e) { result.archiveError = String(e).slice(0, 300) }
      const runRecords = join(p.home, 'dsh-apps', 'runs')
      if (!sealed) await cp(runRecords, join(folder, 'runrecord'), { recursive: true }).catch(() => undefined)
      // The evaluator's journeys and what it was asked, kept from the builder during the run: read back after it.
      if (!sealed) await cp(join(p.home, 'dsh-apps', 'evaluator'), join(folder, 'evaluator'), { recursive: true }).catch(() => undefined)
      // What the agent said was wrong with Apps Agent or the machine (apps_problem): nobody watches a run, so its result carries them.
      const problems = []
      // Read from the run's own home, not from the copy, so a sealed run still gives up its numbers.
      // This run's own record only: a home that began with a library also holds the records its entries name.
      const record = result.sessionId ? await readFile(join(runRecords, result.sessionId, 'run.json'), 'utf8').then(JSON.parse).catch(() => undefined) : undefined
      problems.push(...(record?.problems ?? []))
      Object.assign(result, buildFacts(record))
      if (record?.plan && !sealed) result.evidence = await appEvidence(record, result)
      if (events?.length) {
        const nested = await nestedUsage(join(runRecords, result.sessionId))
        Object.assign(result, metrics(events, record, nested))
      }
      const copiesMs = result.measurement?.evaluatorCopiesMs ?? record?.trials?.reduce((ms, t) => ms + (t.evaluator?.timing?.copiesMs ?? 0), 0)
      // What the agent said is the agent's own words, so a sealed run keeps the count and not the text.
      if (problems.length) result[sealed ? 'problemCount' : 'problems'] = sealed ? problems.length : problems
      // The evaluator's runs on broken copies are the benchmark's own measurement: a user never waits for them.
      if (copiesMs && result.totalMinutes != null) { result.copiesMinutes = +(copiesMs / 60_000).toFixed(1); result.waitMinutes = +(result.totalMinutes - copiesMs / 60_000).toFixed(1) }
      if (!sealed) await copyBuilt(p.work, join(folder, 'built'))
      if (!sealed && freshLibrary) await copyBuilt(p.env.DSH_APPS_LIBRARY, join(folder, 'library'))
      await writeFile(join(out, `${task.id}-${mode}-${rep}.json`), `${JSON.stringify(result, null, 2)}\n`)
      if (!sealed) await writeFile(join(out, `${task.id}-${mode}-${rep}`, 'server.log'), redact(p.log().slice(-100_000), p.secrets)).catch(() => undefined)
      if (task.check?.integration) {
        // The integration suite's test secrets must not be in what the agent built, its session or
        // the logs (the check's own evidence under trial/ is masked when written). A hit fails
        // the task; then the values are scrubbed from the archive like any other secret.
        try {
          const secrets = serviceSecrets(await loadService(task.check.integration.service))
          const hits = await scanTree(folder, secrets, 'run', { skip: f => /\/trial(\/|$)/.test(f) })
          if (hits.length && result.check) {
            result.check.leaks = [...(result.check.leaks ?? []), ...hits]
            result.check.pass = false
            result.check.why = `${result.check.why ? `${result.check.why}; ` : ''}${hits.length} test secret(s) in the run's files`
            result.pass = false
            result.falseClaim = isFalseClaim({ installed: (result.installed ?? []).length, pass: false, timedOut: result.timedOut })
          }
          p.secrets.push(...secrets)
        } catch (e) { result.archiveError = `${result.archiveError ?? ''} leak scan: ${String(e).slice(0, 300)}` }
      }
      const leaks = await scrubTree(join(out, `${task.id}-${mode}-${rep}`), p.secrets)
      if (leaks.length) result.scrubbed = leaks
    } catch (e) {
      // An archive that failed is the run's error, not the benchmark's: the run's home is still
      // removed below, and the other runs go on.
      result.archiveError = `${result.archiveError ?? ''} ${String(e).slice(0, 300)}`.trim()
      result.error ??= `archive failed: ${String(e).slice(0, 300)}`
      result.pass = false
    } finally {
      // Scrubbed here, last, so that every later write of the result is clean too.
      try {
        Object.assign(result, scrubbed(result, p.secrets))
        await saveResult(`${task.id}-${mode}-${rep}`, result)
      } catch (e) { console.error(`${task.id}: its result file could not be written again: ${String(e).slice(0, 300)}`) } finally { await p.stop() }
    }
  }
  console.log(`${result.pass ? 'PASS' : 'FAIL'}  ${task.id.padEnd(15)} ${mode.padEnd(11)} #${rep}  ${result.totalMinutes} min  ${result.toolCalls ?? '-'} calls  ${result.tokens?.total ?? '-'} tok${result.error ? `  error: ${result.error.split('\n')[0]}` : ''}${result.check && !result.pass ? `  (${result.check.why ?? JSON.stringify(result.check).slice(0, 160)})` : ''}`)
  return result
}

/**
 * A library chain (library-tier.mjs): its steps one after the other on one library, which the
 * driver commits after each as the user would. Each step is scored as its app task is; the chain's
 * own result says what the later steps did with what the earlier left.
 */
async function runChain(chainTask, mode, rep) {
  // As Apps Agent names it (library.ts resolves the real path), so the paths in a run record compare.
  const library = await realpath(await mkdtemp(join(tmpdir(), 'apps-library-')))
  // The dsh range of an entry is not checked here: the steps run on this one dsh.
  const lib = { listLibrary, reuseState, bundleFingerprint }
  const steps = [], facts = [], results = []
  let carryFrom
  try {
    await makeLibrary(library)
    for (const [i, id] of chainTask.steps.entries()) {
      const base = APP_TASKS.get(id)
      if (!base) throw new Error(`library chain ${chainTask.id}: no app task ${id} in tasks-app.yml`)
      const task = { ...base, id: `${chainTask.id}.${i + 1}-${id}`, level: chainTask.level, split: chainTask.split }
      const r = await runOne(task, mode, rep, { library, carryFrom })
      r.chain = { id: chainTask.id, step: i + 1 }
      results.push(r)
      const records = join(out, `${task.id}-${mode}-${rep}`, 'runrecord')
      // A step that archived none leaves the records of the steps before it to carry on.
      if (existsSync(records)) carryFrom = records
      // This step's own record: the folder also holds the records carried over from the steps before.
      const own = r.sessionId ? await readFile(join(records, r.sessionId, 'run.json'), 'utf8').then(JSON.parse).catch(() => undefined) : undefined
      const f = reuseFacts(own, library)
      const committed = await commitLibrary(library, `After ${task.id}`)
      steps.push({ task: task.id, pass: r.pass, minutes: r.totalMinutes, waitMinutes: r.waitMinutes ?? r.totalMinutes, toolCalls: r.toolCalls, tokens: r.tokens?.total, ...f, committed: committed?.files.length ?? 0, libraryAfter: await libraryState(library, carryFrom, lib) })
      facts.push(f)
    }
  } catch (error) {
    steps.push({ error: String(error?.stack ?? error).slice(0, 2000) })
  } finally {
    const folder = join(out, `${chainTask.id}-${mode}-${rep}`)
    await mkdir(folder, { recursive: true })
    await cp(library, join(folder, 'library'), { recursive: true, filter: src => !/\/node_modules(\/|$)/.test(src) && !/\/\.git(\/|$)/.test(src) }).catch(() => undefined)
    const verdict = chainVerdict(steps.filter(s => !s.error), facts, chainTask.steps.length)
    await writeFile(join(out, `${chainTask.id}-${mode}-${rep}.chain.json`), `${JSON.stringify({ chain: chainTask.id, mode, rep, ...verdict, steps }, null, 2)}\n`)
    console.log(`CHAIN ${chainTask.id} ${mode} #${rep}: ${verdict.stepsPassed}/${chainTask.steps.length} steps passed, ${verdict.reusedAsIs ? 'reused a connector as it is' : 'no connector reused as it is'}${verdict.extendedConnector ? ', a later step extended a library connector' : ''}${verdict.rebuiltConnector ? ', a later step built a connector the library did not have' : ''}`)
    await rm(library, { recursive: true, force: true }).catch(() => undefined)
  }
  return results
}

async function baseline() {
  const dir = await mkdtemp(join(tmpdir(), 'apps-noop-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'apps-noop', version: '0.0.0', type: 'module', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), '[]\n')
    const r = await runTrial({ dir, dsh, resolveKey, task: 'Reply with OK.', sourceProfileDir, provider: model?.provider, model: model?.model })
    // The request header lists tools before the provider answers, even on a connection failure.
    manifest.preflight = { outcome: 'failed', usage: r.usage, timing: r.timing, providerError: r.providerError, shutdownError: r.shutdownError }
    if (!r.ok || !r.finalText?.trim()) throw new Error(`model preflight failed before any case started: ${r.providerError ?? r.setupError ?? r.finalReason ?? 'no response'}`)
    manifest.preflight.outcome = 'passed'
    if (!r.allTools?.length) throw new Error('could not read the baseline tool list: no request header')
    return r.allTools
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const git = (...a) => { try { return execFileSync('git', a, { cwd: subject, encoding: 'utf8' }).trim() } catch { return '' } }
const gitHere = (...a) => { try { return execFileSync('git', a, { cwd: plugin, encoding: 'utf8' }).trim() } catch { return '' } }
const fileOrNull = async f => readFile(f, 'utf8').catch(() => null)
const app = process.env.DSH_APP || '/Applications/DeepSeek Harness.app'
const sourceRows = await fileOrNull(join(sourceProfileDir, 'cordis.patch.yml'))
const sourceParsed = parse(sourceRows ?? '[]', { customTags: JS_TAG }) ?? []
const defaultRoute = sourceParsed.find(r => r?.id === 'agent-default-model')?.config
if (effortArg) {
  const route = model ?? defaultRoute
  if (!route) throw new Error('--effort needs a route: name one with --model, or set agent-default-model in the profile')
  const problem = effortProblem(sourceParsed.find(r => r?.id === 'llm-pi-ai')?.config?.providers, route, effortArg, `the ${route.provider} route in ${join(sourceProfileDir, 'cordis.patch.yml')}`)
  if (problem) throw new Error(`--effort ${effortArg}: ${problem}`)
  model = { ...route, reasoningEffort: effortArg }
}
/** A route with its human-readable names, looked up in the profile's pi-ai providers. */
function describeRoute(route) {
  if (!route) return null
  const providers = sourceParsed.find(r => r?.id === 'llm-pi-ai')?.config?.providers ?? {}
  const prov = providers[route.provider] ?? {}
  const entry = (prov.models ?? []).find(m => m.id === route.model)
  let host = null
  try { host = prov.baseURL ? new URL(prov.baseURL).host : null } catch { /* not a URL */ }
  return { provider: route.provider, model: route.model, name: entry?.name ?? null, providerName: prov.displayName ?? null, api: prov.api ?? null, host, reasoningEffort: route.reasoningEffort ?? null }
}
if (libraryNew) { await makeLibrary(libraryArg); console.log(`dsh bench: a new library, ${libraryArg}`) }
const manifest = {
  stamp: basename(out), startedAt: new Date().toISOString(),
  build: { libHash: build.libHash },
  git: { commit: git('rev-parse', 'HEAD'), branch: git('rev-parse', '--abbrev-ref', 'HEAD'), dirty: git('status', '--porcelain', '--', '.').split('\n').filter(Boolean) },
  // With --plugin: the checkout whose checks judged the runs.
  ...(subject !== plugin ? { checks: { commit: gitHere('rev-parse', 'HEAD'), dirty: gitHere('status', '--porcelain', '--', '.').split('\n').filter(Boolean) } } : {}),
  dsh: JSON.parse(await fileOrNull(join(app, 'Contents/Resources/runtime/primary-runtime/runtime.json')) ?? '{}').desktopVersion ?? null,
  creatorPreset: JSON.parse(await fileOrNull(join(plugin, 'upstream/version.json')) ?? '{}'),
  // The model that builds the plugins, and the model the hidden checks' trials use (the tool
  // checks; the units checks call tools with no model, and the mode check opens a session in the
  // run's own profile).
  model: describeRoute(model ?? defaultRoute),
  checkModel: checkModel
    ? { sameAsModel: false, provider: checkModel.provider, model: checkModel.model, name: checkProvider.models[0].name, providerName: checkProvider.displayName ?? null, api: checkProvider.api ?? null, host: (() => { try { return new URL(checkProvider.baseURL).host } catch { return null } })(), note: 'tool checks run their trials on this route, in a profile with only this route' }
    : { sameAsModel: true, note: 'hidden-check trials run on the same route, copied from the run profile' },
  cascadedMapper: mapModel ? { mapper: 'model', model: mapModel, note: 'Cascaded tools mapped onto the reference by this model (bench/tool-genesis/model-map.mjs), cached in benchmarks/plugins/apps/cache/tool-genesis-map/' } : { mapper: 'words', note: 'Cascaded tools mapped by word overlap (score.mjs mapSchema)' },
  modes: MODES, repeat: REPEAT, parallel: PARALLEL, runLimitMinutes: RUN_LIMIT_MS / 60_000,
  ...(freshLibrary ? { library: { note: 'Every attempt started with its own empty library.' } } : {}),
  // A library the runs shared (--library): every run built into it and installed from it, so a later
  // task found what an earlier one left. Its commit is the one the first run started from.
  ...(libraryArg ? { library: { commit: git('-C', libraryArg, 'rev-parse', 'HEAD'), note: 'every run of this benchmark shared one bundle library, committed after each run that passed and reset after each that did not' } } : {}),
  tasks: tasks.map(t => t.id),
  candidatePrompts: promptsFile ?? null,
  afterInstall: afterInstall ? Number(afterInstall) : null,
  copyWorkers: Number(copyWorkers),
  // How each run is kept from this machine: private plugin copy, allowlisted env, and the macOS
  // sandbox around the dsh server and every agent command (with the own-signals rule in every
  // suite). Paths shown generically.
  isolation: {
    privatePluginCopy: true,
    allowlistedEnv: true,
    sandbox: sandboxAvailable() ? sandboxProfile().replaceAll(repo, '<checkout>').replaceAll(homedir(), '<home>') : null,
    // Integration tasks only, every mode: localhost, the run's model routes and the package registries (integration/netblock.mjs).
    integrationNetwork: tasks.some(localOnlyTask) ? { rules: LOCAL_ONLY_RULES, registryHosts: REGISTRY_HOSTS } : null,
  },
  driverText: { appendedToRequest: AUTONOMY, nudge: NUDGE, rateLimitResume: RESUME, connectionResume: RESUME_CONNECTION, questionAnswer: ANSWER },
  files: {
    ...Object.fromEntries(await Promise.all(tasksFiles.map(async f => [f, await fileOrNull(join(here, f))]))),
    // A library chain's steps are app tasks: their requests and checks are part of what was run.
    ...(suite === 'library' ? { 'tasks-app.yml': await fileOrNull(join(here, 'tasks-app.yml')) } : {}),
    'prompts.yml': await fileOrNull(promptsFile ?? join(subject, 'prompts.yml')),
    'preset/mode.yml': await fileOrNull(join(subject, 'preset/mode.yml')),
  },
  node: process.version,
}
manifest.fingerprint = createHash('sha256').update(JSON.stringify({ g: manifest.git.commit, d: manifest.git.dirty, f: manifest.files, m: manifest.model, v: manifest.dsh, afterInstall: manifest.afterInstall, copyWorkers: manifest.copyWorkers })).digest('hex').slice(0, 16)
await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

console.log(`dsh bench: ${tasks.length} task(s) × ${MODES.join(', ')} × ${REPEAT}, ${PARALLEL} at a time, results in ${out}`)
try {
  baselineTools = await baseline()
} catch (error) {
  manifest.preflight = { ...manifest.preflight, outcome: 'failed', error: String(error.message).slice(0, 400) }
  manifest.finishedAt = new Date().toISOString()
  await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  throw error
}
await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
const jobs = []
for (let rep = 1; rep <= REPEAT; rep++) for (const t of tasks) for (const m of MODES) jobs.push([t, m, rep])
const results = []
// The tracked trend, one line per run (bench/ledger.mjs), appended as each run ends so a benchmark
// stopped part way still leaves the runs it finished: benchmarks/ is local, so this is the only record
// a later comparison can read. --no-ledger leaves it alone, for a run that is only a rehearsal.
const ledger = flag('no-ledger') ? null : resolve(opt('ledger', join(here, 'ledger.tsv')))
const hashes = new Map(await Promise.all(tasks.map(async t => [t.id, await taskHash(t, APP_TASKS)])))
const levels = new Map(tasks.map(t => [t.id, { level: t.level, split: t.split ?? 'train' }]))
const shared = {
  stamp: basename(out), suite,
  commit: manifest.git.commit, dirty: manifest.git.dirty.length, dsh: manifest.dsh,
  model: manifest.model ? `${manifest.model.provider}/${manifest.model.model}` : '', effort: manifest.model?.reasoningEffort ?? '',
}
let ledgerRows = 0, ledgerWrites = Promise.resolve()
const record = rs => {
  results.push(...rs)
  // A run made again after the content filter ended it leaves two lines: both happened.
  rs = rs.flatMap(r => (r.firstAttempt ? [r.firstAttempt, r] : [r]))
  if (!ledger) return
  const rows = rs.map(r => { const id = r.chain?.id ?? r.task; return ledgerRow({ ...levels.get(id), ...r }, { ...shared, ranAt: new Date().toISOString(), taskHash: hashes.get(id) ?? '' }) })
  ledgerWrites = ledgerWrites.then(() => appendLedger(ledger, rows)).then(n => { ledgerRows += n }, e => console.error(`ledger: ${e}`))
}
/**
 * One run on the shared library (--library): what the run left is committed when its hidden check
 * passed and dropped when it did not, and the run records it wrote are carried into the run after
 * it, so a library entry's evidence is on the machine that reads it back.
 */
let carryFrom
/** A result without the run's key values. Redacting its text can leave no valid JSON (a long number under a key's name): then each string is redacted alone. */
function scrubbed(result, secrets) {
  try { return JSON.parse(redact(JSON.stringify(result), secrets)) } catch { return JSON.parse(JSON.stringify(result, (_k, v) => (typeof v === 'string' ? redact(v, secrets) : v))) }
}
/** Write a run's result file. Of a first attempt it holds the numbers alone. */
const saveResult = (run, r) => writeFile(join(out, `${run}.json`), `${JSON.stringify({ ...r, ...(r.firstAttempt ? { firstAttempt: { error: r.firstAttempt.error, minutes: r.firstAttempt.totalMinutes, tokens: r.firstAttempt.tokens?.total } } : {}) }, null, 2)}\n`)
/** One run, made once more when the content filter ended it (run-rules.mjs, withFilterRerun). The first attempt keeps its files under `<run>.first`, which no report counts. */
async function runTask(task, mode, rep, chain) {
  const at = join(out, `${task.id}-${mode}-${rep}`)
  const r = await withFilterRerun(() => runOne(task, mode, rep, chain), async first => {
    console.log(`AGAIN ${task.id}: the content filter ended it, so it runs once more in a fresh session`)
    for (const [from, to] of [[`${at}.json`, `${at}.first.json`], [at, `${at}.first`]]) await rename(from, to).catch(() => undefined)
    if (chain?.library) await resetLibrary(chain.library)
  })
  if (r.firstAttempt) await saveResult(`${task.id}-${mode}-${rep}`, r)
  return r
}
async function runOnLibrary(task, mode, rep, sharedLibrary) {
  const libraryArg = sharedLibrary.dir
  const head = await gitIn(libraryArg, ['rev-parse', '--short=12', 'HEAD'])
  const r = await runTask(task, mode, rep, { library: libraryArg, carryFrom })
  const records = join(out, `${task.id}-${mode}-${rep}`, 'runrecord')
  // A run that archived none leaves the records of the runs before it to carry on.
  if (existsSync(records)) carryFrom = records
  const own = r.sessionId ? await readFile(join(records, r.sessionId, 'run.json'), 'utf8').then(JSON.parse).catch(() => undefined) : undefined
  r.library = { ...reuseFacts(own, libraryArg), commit: head.out }
  if (r.pass) {
    const committed = await commitLibrary(libraryArg, `${task.id}: what Apps Agent built and the check accepted`)
    // The next run would build on commits the user's library does not have: no more are started, and the checkout that has them is kept.
    if (committed) await sharedLibrary.publish().catch(error => {
      unpublished = `The library at ${sharedLibraryPath} could not take the commit of ${task.id} (${String(error?.message ?? error).slice(0, 300)}). It is kept in ${libraryArg}.`
      r.library.publishError = unpublished
      console.error(unpublished)
    })
    r.library.committed = committed?.files.length ?? 0
  } else {
    await resetLibrary(libraryArg)
    r.library.committed = 0
  }
  r.library.libraryAfter = await libraryState(libraryArg, carryFrom, { listLibrary, reuseState, bundleFingerprint })
  await saveResult(`${task.id}-${mode}-${rep}`, r)
  console.log(`LIBRARY ${task.id}: ${r.pass ? `${r.library.committed} file(s) committed` : 'nothing kept (the run did not pass)'}`)
  return [r]
}

let next = 0
/** Set when a run's commit did not reach the user's library: what happened and where the commit is. */
let unpublished
const sharedLibraryPath = libraryArg
const sharedLibrary = libraryArg ? await isolateLibrary(libraryArg) : undefined
try {
  await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
    while (next < jobs.length && !budgetStop && !unpublished) {
      const [t, m, r] = jobs[next++]
      record(t.steps ? await runChain(t, m, r) : libraryArg ? await runOnLibrary(t, m, r, sharedLibrary) : [await runTask(t, m, r)])
    }
  }))
} finally {
  if (!unpublished) await sharedLibrary?.dispose()
}
// A budget cap refuses every call on the key, so the jobs left would all error without reaching the
// model: they are not started, and the report says which never ran rather than counting them as runs.
const notRun = jobs.slice(next).map(([t, m, r]) => `${t.id} × ${m} #${r}`)
if (budgetStop) console.error(`\nbudget cap reached at the provider: stopped after ${next} of ${jobs.length} job(s). Raise or reset it, then run again.`)
await ledgerWrites

// summary
const by = m => results.filter(r => r.mode === m)
/** The mean over the runs that have the number, or a dash when none has. */
const avg = (xs, f, digits) => { const known = xs.map(f).filter(Number.isFinite); return known.length ? (known.reduce((s, x) => s + x, 0) / known.length).toFixed(digits) : '-' }
const lines = [`# Bench ${stamp}`, '', `Model: ${model ? `${model.provider}/${model.model}` : 'profile default'}${manifest.model?.reasoningEffort ? `, reasoning effort ${manifest.model.reasoningEffort}` : ''}. Tasks: ${tasks.map(t => t.id).join(', ')}. Repeats: ${REPEAT}.`, '',
  ...(budgetStop ? [`**Stopped early:** the account's configured budget or quota cap was reached at the provider, which then refuses every call. ${notRun.length} job(s) were never started, so the rates below count ${next} job(s), not ${jobs.length}. Raise or reset the cap, then run again.`, ''] : []),
  ...(unpublished ? [`**Stopped early:** ${unpublished} ${notRun.length} job(s) were never started.`, ''] : []),
  '| Mode | Pass | False claims | Avg tool calls | Avg tokens | Avg minutes | Errors |', '|---|---|---|---|---|---|---|']
for (const m of MODES) {
  // An errored run says nothing about the mode: counted in its own column, left out of the rates (report.mjs).
  const rs = by(m).filter(r => !r.error)
  lines.push(`| ${m} | ${rs.filter(r => r.pass).length}/${rs.length} | ${rs.filter(r => r.falseClaim).length} | ${avg(rs, r => r.toolCalls, 1)} | ${avg(rs, r => r.tokens?.total, 0)} | ${avg(rs, r => r.totalMinutes, 1)} | ${by(m).filter(r => r.error).length} |`)
}
lines.push('', '| Task | Level | ' + MODES.join(' | ') + ' |', '|---|---|' + MODES.map(() => '---|').join(''))
for (const t of tasks) lines.push(`| ${t.id} | ${t.level} | ${MODES.map(m => results.filter(r => (r.chain?.id ?? r.task) === t.id && r.mode === m).map(r => (r.pass ? 'pass' : r.error ? 'error' : r.falseClaim ? 'FALSE CLAIM' : 'fail')).join(', ') || 'not run').join(' | ')} |`)
await writeFile(join(out, 'summary.md'), `${lines.join('\n')}\n`)
manifest.finishedAt = new Date().toISOString()
manifest.costs = costs(results, manifest.startedAt, manifest.finishedAt)
await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
await writeReport(out)
if (ledger) console.log(`\nledger: ${ledgerRows} row(s) added to ${ledger}`)
if (jsonOut) await writeFile(jsonOut, `${JSON.stringify(results, null, 2)}\n`)
console.log(`\n${lines.join('\n')}`)
