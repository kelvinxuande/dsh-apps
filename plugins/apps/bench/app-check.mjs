#!/usr/bin/env node
// The app suite's hidden check (bench/tasks-app.yml): the screen of what a run installed, used in a
// headless browser as an app trial does, with a stand-in for the outside service when the task names one.
//
//   node bench/app-check.mjs <task id> <bundle folder> [<bundle folder> ...]
//
// puts the check to bundles already built (a library's, an earlier run's `built/`), on the profile's
// default model, so a check is proved on a known app before a run is judged by it.
import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { runTrial, settingRows } from '../lib/trial.js'
import { localOrigins, openTap, swapped } from '../lib/tap.js'
import { descriptionsOf, disputes } from './descriptions.mjs'

const here = dirname(fileURLToPath(import.meta.url))

/** The text of a bundle's own source and settings files (no node_modules). */
async function sources(dir, limit = 200) {
  const out = []
  const walk = async d => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (out.length >= limit) return
      const p = join(d, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') await walk(p) } else if (/\.(m?js|jsx|tsx?|ya?ml|json)$/.test(e.name) && e.name !== 'package-lock.json') out.push(await readFile(p, 'utf8').catch(() => ''))
    }
  }
  await walk(dir)
  return out
}

/**
 * The bundles a stand-in's settings go to: those with a row of their own whose source names one of
 * the settings. A bundle that names none (an app on a connector) is left as it ships.
 */
export async function settingsFor(bundles, settings) {
  const given = new Map()
  for (const b of bundles) {
    const named = (await sources(b.dir)).some(text => Object.keys(settings).some(k => text.includes(k)))
    if (named && (await settingRows(b.dir, settings)).length) given.set(b, settings)
  }
  return given
}

/**
 * A trial's partial credit, for a benchmark to score a run that failed by how far it got: the steps of
 * `check.screen` that passed, of how many there are, and the fraction. The steps alone are counted, so
 * a screen that showed the right words over wrong requests scores 1 while `serviceProblems` holds the
 * reason `pass` is false.
 */
const scored = r => {
  const stepsTotal = r.screenTotal ?? 0
  const stepsPassed = Math.min(r.screenPassed ?? 0, stepsTotal)
  return { stepsPassed, stepsTotal, score: stepsTotal ? Number((stepsPassed / stepsTotal).toFixed(3)) : 0 }
}

/**
 * Judge the installed bundles by a task's `check.screen`. Which bundle holds the screen is not known,
 * and the trial opens the page of the bundle on trial: so each is put on trial in turn, the others
 * beside it, until the steps pass. With a stand-in, what the service received is judged too: a screen
 * can show the right words over a wrong request.
 *
 * When none passes, the one reported is the bundle that got furthest through the steps, not the one
 * tried first. A connector tried before the app fails at the very first step, having no screen the
 * steps fit, and reporting that hides the app's own reason.
 *
 * A result that failed names what the stand-in refused and the service's description takes:
 * `standInWrong` when the description settles it (the run is then the benchmark's error, bench.mjs),
 * `standInSuspect` when it may be about the data.
 */
export async function checkScreen(screen, bundles, { dsh, resolveKey, sourceProfileDir, baseEnv, evidenceDir, trial = runTrial, descriptions = descriptionsOf, primaryOnly = false }) {
  if (screen.bundles && bundles.length < screen.bundles) return { pass: false, stepsPassed: 0, stepsTotal: screen.steps.length, score: 0, why: `${bundles.length} bundle(s) installed where the request asks for ${screen.bundles} separate plugins`, bundles: bundles.map(b => b.name) }
  // `standInOptions` is how a task says which of a stand-in's expectations are its own: a stand-in
  // whose train task asks for a write holds every build to that write unless a read-only task says
  // otherwise (`expectWrite: false`), and would fail a build for not doing what it was never asked.
  const standIn = screen.standIn ? await (await import(`./stand-ins/${screen.standIn}.mjs`)).start(screen.standInOptions ?? {}) : undefined
  // An upload step names its sample by file name; a field that takes several names them in a list.
  const sample = f => join(here, 'stand-ins', f)
  const steps = screen.steps.map(s => (s.action === 'upload' && s.file ? { ...s, file: Array.isArray(s.file) ? s.file.map(sample) : sample(s.file) } : s))
  // The bundles reach the stand-in through the host's taps, which keep every request and its answer,
  // so what the stand-in refused can be held to the service's own description (descriptions.mjs).
  const exchanges = []
  const taps = standIn ? await Promise.all(localOrigins(standIn.settings).map(o => openTap(o, { keep: e => exchanges.push(e) }))) : []
  const settings = standIn ? swapped(standIn.settings, taps.map(t => [t.origin, t.url])) : undefined
  try {
    const given = standIn ? await settingsFor(bundles, settings) : new Map()
    if (standIn && bundles.length && !given.size) return { pass: false, stepsPassed: 0, stepsTotal: screen.steps.length, score: 0, why: `no installed plugin has the settings the request names (${Object.keys(standIn.settings).join(', ')})`, bundles: bundles.map(b => b.name) }
    let last
    for (const b of bundles.toReversed()) {
      standIn?.reset()
      exchanges.length = 0
      const stepRequests = []
      const observed = () => standIn?.requests ? exchanges : standIn?.received ?? exchanges
      const afterStep = (step, index) => {
        standIn?.afterStep?.(step, index)
        stepRequests.push({ step: index + 1, requests: observed().length })
      }
      const r = await trial({ dir: b.dir, dsh, resolveKey, kind: 'app', screen: steps, beforeStep: standIn?.beforeStep, afterStep, simulateRefund: screen.standIn === 'stripe' && Boolean(standIn?.checkpoints), screenFirst: screen.screenFirst === true, task: screen.task ?? '', expectTool: screen.expectTool, expectText: screen.expectText, settings: given.get(b), with: bundles.filter(x => x !== b).map(x => ({ dir: x.dir, settings: given.get(x) })), sourceProfileDir, baseEnv, evidenceDir: evidenceDir?.(last ? `trial-${b.name}` : 'trial') })
      const service = standIn ? standIn.problems() : []
      const requestSummary = observed().map(x => {
        const path = (x.originalPath ?? x.path ?? x.url ?? '').split('?')[0]
        return { method: x.method, status: x.status, path, ...(x.path && x.path !== path ? { fixturePath: x.path } : {}) }
      })
      const failures = requestSummary.filter(x => x.status >= 400 || x.status === 0)
      const result = { pass: r.ok && !service.length, ...scored(r), bundle: b.name, bundles: bundles.map(x => x.name), loaded: r.loaded, loadFailures: (r.loadFailures ?? []).slice(0, 3), screen: r.screen, pageErrors: r.pageErrors, setupError: r.setupError, ...(standIn ? { standIn: screen.standIn, settingsGivenTo: [...given.keys()].map(x => x.name), serviceProblems: service, serviceRequests: (standIn.requests ?? requestSummary.map(x => `${x.status} ${x.path}`)).slice(-40).map(line => line.split('?')[0]), requestCount: requestSummary.length, stepRequests, serviceFailures: failures.slice(0, 8) } : {}), ...(screen.task ? { toolsCalled: r.toolsCalled, expectTextFound: r.expectTextFound, finalText: (r.finalText ?? '').slice(0, 400) } : {}) }
      if (standIn?.checkpoints) result.writeChecks = [...standIn.checkpoints]
      // Steps that only look are a user's steps on an app, whose trial opens its screen; a bundle with no screen has none to open.
      if (/^the screen steps do nothing a user would do/.test(r.setupError ?? '')) Object.assign(result, { why: `${b.name} is not an app: it has no screen on the Apps page to put the steps to`, setupError: undefined })
      if (!result.pass && standIn) {
        const found = disputes(await descriptions(screen.standIn), exchanges)
        if (found.wrong.length) result.standInWrong = found.wrong
        if (found.suspect.length) result.standInSuspect = found.suspect
      }
      if (result.pass || primaryOnly) return result
      // How far this bundle got: the steps it passed before the one that failed. A bundle with no
      // screen for the steps got nowhere, whatever it answered.
      const got = result.why ? -1 : result.stepsPassed
      if (!last || got > last.got) last = { got, result }
    }
    return last?.result ?? { pass: false, stepsPassed: 0, stepsTotal: steps.length, score: 0, why: 'nothing installed' }
  } finally { await Promise.all(taps.map(t => t.close())); await standIn?.close() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [id, ...dirs] = process.argv.slice(2)
  const task = parse(await readFile(join(here, 'tasks-app.yml'), 'utf8')).find(t => t.id === id)
  if (!task || !dirs.length) { console.error('usage: node bench/app-check.mjs <task id of bench/tasks-app.yml> <bundle folder> [...]'); process.exit(2) }
  const { findDsh, profileDir } = await import('../lib/runtime.js')
  const { keyResolver } = await import('./driver.mjs')
  const result = await checkScreen(task.check.screen, dirs.map(d => ({ name: basename(resolve(d)), dir: resolve(d) })), { dsh: findDsh(), resolveKey: await keyResolver(), sourceProfileDir: profileDir() })
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.pass ? 0 : 1)
}
