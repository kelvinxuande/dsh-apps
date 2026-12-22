/**
 * A continuation when a turn is ending before the build is: so that no one has to tell Apps Agent to
 * carry on.
 *
 * dsh asks its plugins before a turn closes (`agent/turn-stopping`). Apps Agent answers, at most once
 * for each reason in a session, then lets the turn end:
 * - `agree`: the plan waits for the user's agreement and they were not asked with ask_user_question,
 *   whose answer comes back in the same turn (once for each version of the plan);
 * - `build`: the last trial failed, or a passing bundle is not installed, with the reason the trial
 *   or check gave and the next step;
 * - `verdict`: every bundle of the plan is installed and working, and the user's verdict is not
 *   recorded: the report and the question "Keep what was built?" are owed.
 * It says nothing in a session that built nothing and recorded no plan.
 *
 * A build can be several bundles (an app and its connectors, each installed in turn), so an
 * install counts only for the folder it names: a connector installed earlier does not make an
 * app that passed its trial count as installed.
 */
import { basename, isAbsolute, resolve } from 'node:path'
import type { RunRecord } from './runs.js'
import { expandHome } from './runtime.js'
import { awaitsAgreement } from './plan.js'

/**
 * Whether an install's target names a trialled folder. The target is what the agent passed
 * (`./app`, an absolute path, `link:...`), resolved from the session's workspace when that is
 * known; otherwise the folder's name decides. An install with no target recorded counts for any
 * folder, so that an unreadable record never asks for a second install.
 */
export function installs(target: string | undefined, dir: string, cwd?: string): boolean {
  if (!target?.trim()) return true
  const path = expandHome(target.trim().replace(/^(link|file):/, '').replace(/[\\/]+$/, ''))
  if (isAbsolute(path)) return resolve(path) === resolve(dir)
  return cwd ? resolve(cwd, path) === resolve(dir) : basename(path) === basename(dir)
}

/** Whether a folder is a bundle's broken copy (`<name>-twin`). */
export const isTwin = (dir: string) => /-twin$/.test(basename(dir.replace(/[\\/]+$/, '')))

/** Whether a plan bundle has an install that names its folder (`./name`, `link:/…/name/`, `name`). */
const installedBundle = (name: string, record: Pick<RunRecord, 'installs'>) =>
  record.installs.some(i => i.action === 'install_bundle' && !i.isError && basename((i.target ?? '').replace(/^(link|file):/, '').replace(/[\\/]+$/, '')) === name)

/** The message to steer the agent with, and its reason (each is sent once in a session), or undefined when the turn may end. */
export function continuation(record: RunRecord | undefined): { reason: string; why: string; text: string } | undefined {
  if (!record) return undefined
  const sent = new Set(record.continuedFor ?? [])
  if (record.continued) sent.add('build')
  const plan = record.plan
  if (plan && awaitsAgreement(plan)) {
    const reason = `agree:${plan.at}`
    const asked = record.tools.some(t => t.tool === 'ask_user_question' && !t.isError && t.at > plan.at)
    if (asked || sent.has(reason)) return undefined
    const why = 'the plan waits for the user\'s agreement, and they have not been asked for it'
    return { reason, why, text: `[Apps Agent] Your turn is ending, but ${why}. Ask now with \`ask_user_question\`: one question, "Do you agree to this plan?", with the options "Agree, go ahead" and "Change something". Their answer comes back in this turn: do not end it to wait. On their agreement call \`apps_plan\` with \`approved: true\` and go on with the checklist.` }
  }
  const built = working(record)
  if (built !== true) {
    if (!built || sent.has('build')) return undefined
    return { reason: 'build', ...built }
  }
  if (!plan || record.verdict || sent.has('verdict') || !(plan.bundles ?? []).every(b => installedBundle(b.name, record))) return undefined
  const why = 'every bundle of the plan is installed, and the user\'s verdict is not recorded'
  return { reason: 'verdict', why, text: `[Apps Agent] Your turn is ending, but ${why}. Finish the hand over now, in this turn: report briefly as step 6 says (unless you already have), then ask with \`ask_user_question\`: "Keep what was built?", with the options "Keep it", "Change something" and "Revert it", and record their answer with \`apps_verdict\`. Then call \`apps_plan\` with no arguments, and end your turn only when its checklist has nothing left but what waits on the user.` }
}

/** Whether the build works (true), has nothing to judge (undefined), or why it does not and what to do next. */
function working(record: RunRecord): true | { why: string; text: string } | undefined {
  if (!record.trials.length && !record.checks.length) return undefined
  // A broken twin is trialled to fail (the playbook's *Broken twin*): its result says nothing about
  // whether the build works, whenever it is run. The build is judged by the trials of its own folders.
  const lastTrial = record.trials.filter(t => !isTwin(t.dir)).at(-1)
  // Installed, and nothing has failed since: the build is done. A passing trial is done only when
  // its own folder was installed: with an app's connector installed first, the app is still owed.
  const installed = record.installs.filter(i => i.action === 'install_bundle' && !i.isError)
  const lastInstall = installed.at(-1)
  if (lastInstall && (!lastTrial || (!lastTrial.ok && installed.some(i => i.at >= lastTrial.at && installs(i.target, lastTrial.dir, record.cwd))))) return true
  if (lastTrial?.ok && installed.some(i => installs(i.target, lastTrial.dir, record.cwd))) return true
  const lastCheck = record.checks.at(-1)
  let why: string, next: string
  if (lastTrial && !lastTrial.ok) {
    why = `the last apps_trial of ${lastTrial.dir} did not pass${lastTrial.why ? `:\n${lastTrial.why}` : ''}`
    next = 'Fix the first cause it names in the bundle, run apps_trial again, and install the bundle once it passes.'
  } else if (lastTrial?.ok) {
    why = `apps_trial of ${lastTrial.dir} passed, but the bundle is not installed`
    next = 'Install it now with plugin_manager (install_bundle, target = the folder\'s path). If it changed since the trial, trial it again first.'
  } else if (lastCheck && !lastCheck.ok) {
    why = `the last apps_check of ${lastCheck.dir} failed and the bundle has not been trialled`
    next = 'Run apps_check again, fix the first failing check from its `fix` line, then run apps_trial and install.'
  } else {
    why = 'the bundle has not been trialled or installed'
    next = 'Run apps_trial on it (kind "task" for a tool), fix what it reports, and install it once it passes.'
  }
  const text = `[Apps Agent] Your turn is ending, but the plugin is not working yet: ${why}\n\nNext step: ${next}\n\nKeep going now. If you stop without the plugin installed, begin your final reply with "Not installed:" followed by the reason the last trial or check gave, and do not describe the plugin as done, complete, ready or working.`
  return { why, text }
}
