/**
 * dsh-apps/mode: a row inside the Apps Agent preset (see preset/mode.yml).
 *
 * Other plugins register tools and system-prompt sections for every mode
 * (a content plugin's tools and their long guidance, for example).
 * In Apps Agent they would crowd out the mode's own instructions, so this row
 * hides them from Apps Agent's agents only:
 * - tools through dsh's per-scope `ctx.tools.restrict({ deny })`;
 * - prompt sections by registering an empty section of the same name in this
 *   scope, which shadows the global one (dsh renders empty sections as nothing).
 * Both stay in effect in every other mode.
 *
 * It also registers Apps Agent's own tools (tools.ts), scoped to this mode, and the install
 * gate (gate.ts): plugin_manager installs a local bundle only after it passed apps_trial.
 * The same listener refuses, in Apps Agent only, every other way to change a profile (a file
 * write into one, `dsh plugin`, a shell command that is not read-only there), any call that
 * reaches Apps Agent's own data (the gate's evidence), and any shell command that stops processes
 * by name (gate.ts: keptWrite, keptShell, killByName).
 * When the app starts and when a session begins it hashes again every bundle the gate let in, turns
 * off one that changed since, and gives Apps Agent's sessions a note to have it trialled again
 * (installed.ts); turning it back on is an install to the gate.
 * When a turn is ending it compares the folders linked into the profile with those the gate let
 * in, and steers the agent once for each that came in another way. And once per session, when a
 * turn is ending with the build not working, it steers the agent with the reason and the next
 * step (continue.ts).
 * Once after it mounts it asks the bundle library's remote what is new (library.ts), and gives
 * Apps Agent's sessions a prompt section when this copy lacks something.
 *
 * A name that is not registered (yet, or at all) is retried for a while, since
 * host plugins can finish registering after the preset mounts, then dropped:
 * an absent plugin is not an error.
 */
import type { Context } from '@deepseek-ai/cordis'
import { registerTools, workspaceOf } from './tools.js'
import { trimmed } from './trim.js'
import { installGate, keptAt, keptPaths, keptShell, keptWrite, killByName, localTarget, readsInstallation, realPath, shellFetches } from './gate.js'
import { isLocalAddress } from './lint.js'
import { READERS, RESEARCH_SPENT, isServiceAddress, researchSpent, serviceBases } from './plan.js'
import { continuation } from './continue.js'
import { loadPrompts } from './prompts.js'
import { researchNote, stepsDue } from './steps.js'
import { gateRecord, readRecord, runsRoot, trialLedger, updateRecord } from './runs.js'
import { bundleFingerprint } from './fingerprint.js'
import { dshVersion, installedInProfile, linkedFolders, packageInProfile, profileDir } from './runtime.js'
import { libraryItem, libraryRoot, reuseState, updates, updatesNote } from './library.js'
import { changedNote, noteIfInstalled, readInstalled, recheck } from './installed.js'
import { arrivals, arrivalText, profileState, sortArrivals, throughGate, type ProfileState } from './outside.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'dsh-apps-mode'
export const inject = ['tools', 'systemPrompt']

export interface Config {
  /** Global tool names Apps Agent's agents should not see. */
  hideTools?: string[]
  /** Global system-prompt section names Apps Agent's agents should not see. */
  hideSections?: string[]
  /** false: do not ask the library's remote for updates when the app starts. */
  checkLibrary?: boolean
  /** false: no `apps_integrations`, so research reads only the service's own pages (integrations.ts). */
  integrations?: boolean
  /** true: run trials outside the sandbox (sandbox.ts). The trial's result and summary say so. For a machine with no sandbox, by the user's choice. */
  unsandboxedTrials?: boolean
  /**
   * `connectors`: a connector of an agreed plan is checked by the verifier (verifier.ts): checks written from the plan by a
   * model that never sees the bundle, run with apps_trial `verifier: true`, and required by the install gate. Default `off`.
   */
  verifier?: 'connectors' | 'off'
  /**
   * `apps`: an app of an agreed plan is checked by the evaluator (evaluator.ts): screen journeys written from the
   * plan by a model that never sees the bundle, run with apps_trial `evaluator: true`, and required by the install
   * gate. This is the default, and `off` is what turns it off: an app's own trial is written by the agent that
   * built the screen, so without the evaluator nothing holds the app to the plan the user agreed to.
   */
  evaluator?: 'apps' | 'off'
  /** The bundle library's folder (library.ts). Default: $DSH_APPS_LIBRARY, else <dsh home>/dsh-apps/library, when that folder exists. */
  library?: string
  /**
   * The model that reads pictures of an app's screen (look.ts), as `<provider>/<model>`, the model
   * id keeping any slash of its own (`openrouter/z-ai/glm-4.6v`). Default: the Harness's own model,
   * when its catalog says it takes images; where it does not, `apps_look` refuses and says so, and
   * the look is left to the builder's own read_image, which such a model cannot do either.
   */
  look?: string
}

interface SystemPrompt {
  section(section: { name: string; order: number; text: string | (() => string) }): unknown
}

interface Tools {
  restrict(filter: { deny: string[] }): () => unknown
}

/** A name no tool has: asking dsh to hide it makes dsh answer with the global tools it knows. */
const NO_TOOL = 'apps:no-such-tool'

/**
 * The names of the global tools this scope could hide, read from dsh's own refusal to hide an unknown one
 * (the registry has no other public list of them). Undefined when dsh words the refusal another way.
 */
export function globalTools(tools: Tools): string[] | undefined {
  try {
    tools.restrict({ deny: [NO_TOOL] })()
  } catch (error) {
    const known = /known global tools: (.*)$/s.exec(String((error as Error)?.message ?? error))?.[1]?.trim()
    if (known === undefined) return undefined
    return known === '(none)' ? [] : known.split(', ').filter(Boolean)
  }
  return undefined
}

const RETRY_MS = 1000
/** How long after the mode mounts the library's remote is asked. */
const START_CHECK_MS = 3000
const GIVE_UP_MS = 60_000
const unknownTool = (error: unknown) => /unknown global tool/.test(String((error as Error)?.message ?? error))

type PostExecute = (exec: { name: string; arguments: unknown; agent?: unknown }, result: { isError?: boolean; value?: unknown; content?: { type?: string; text?: unknown }[] } | undefined, next: () => Promise<unknown>) => Promise<unknown>
type PreExecute = (exec: { name: string; arguments: unknown; agent?: unknown; signal?: AbortSignal }, next: () => Promise<unknown>) => Promise<unknown>

/** Whether a tool call's arguments name Apps Agent's run-record folder (or its runs/ part under a dsh home). */
export function touchesRunRecords(args: unknown, root: string): boolean {
  const text = JSON.stringify(args ?? '')
  return text.includes(root) || /[\\/]dsh-apps[\\/]runs\b/.test(text)
}

/** Every string in a tool call's arguments that is written as a path. */
function pathsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') { if (/^(~|\.{0,2}\/)/.test(value) && value.length < 4096 && !value.includes('\n')) out.push(value) }
  else if (Array.isArray(value)) for (const v of value) pathsIn(v, out)
  else if (value && typeof value === 'object') for (const v of Object.values(value)) pathsIn(v, out)
  return out
}

/** The message that steers an agent whose session linked a folder into the profile past the gate. */
const outsideInstall = (dirs: string[], off = false) => `[Apps Agent] ${dirs.join(', ')} ${dirs.length === 1 ? 'was' : 'were'} installed outside plugin_manager, so no trial stands behind ${dirs.length === 1 ? 'it' : 'them'}.${off ? ` ${dirs.length === 1 ? 'It came' : 'They came'} into the profile while a call of yours ran, and ${dirs.length === 1 ? 'has' : 'have'} been turned off.` : ''} Remove ${dirs.length === 1 ? 'it' : 'each'} (plugin_manager remove_bundle), trial it with apps_trial, and install it with plugin_manager (install_bundle, target = the folder's path). If you stop instead, begin your final reply with "Not installed:" and say which ${off ? 'bundle was turned off untrialled' : 'folder is in the profile untrialled'}.`

/** Who a steered message is from. Never `user`: the run record takes a user's message as the user's own words (recorder.ts). */
const STEER_SOURCE = { kind: 'dsh-apps' }

/**
 * Whether an app is held to the evaluator's journeys: on unless the row turns it off. The verifier,
 * which costs a model call for every check of every connector, stays off until a row asks for it.
 */
export const evaluatorOn = (config: Config): boolean => config.evaluator !== 'off'

export function apply(ctx: Context, config: Config = {}): void {
  const evaluator = evaluatorOn(config)
  registerTools(ctx, { library: config.library, unsandboxedTrials: config.unsandboxedTrials === true, ...(config.integrations === false ? { integrations: false } : {}), ...(config.verifier === 'connectors' ? { verifier: 'connectors' } : {}), ...(evaluator ? { evaluator: 'apps' } : {}), ...(config.look?.trim() ? { look: config.look.trim() } : {}) })
  // Agent-scoped: this row's listener sees only calls made by Apps Agent's agents.
  const on = (ctx as unknown as { on(event: 'tools/pre-execute', listener: PreExecute): () => void }).on.bind(ctx)
  const runningProfile = () => ((ctx as unknown as { get(name: string): unknown }).get('profileContext') as { dir?: string } | undefined)?.dir ?? profileDir()
  const kept = () => keptPaths({ profile: runningProfile(), ...(libraryRoot(config.library) ? { library: libraryRoot(config.library)! } : {}) })
  const { tools, systemPrompt } = ctx as unknown as { tools: Tools; systemPrompt: SystemPrompt }
  // Installed bundles are links to their folders: one that changed since its trial is turned off and named to the agent (installed.ts).
  const manager = () => (ctx as unknown as { get(name: string): unknown }).get('pluginManager') as { setBundleEnabled?(name: string, enabled: boolean): Promise<unknown> } | undefined
  let changedText = ''
  const trackingFailures = new Set<string>()
  // An install that could not be noted stays unnoted; a check that failed is made again, and a good one clears it.
  let recheckFailure = ''
  const trackingMessage = (error: unknown) => {
    const message = 'Installation tracking failed. Tell the user to inspect installed.json and recheck linked bundles. ' + String(error)
    console.error(message)
    return message
  }
  systemPrompt.section({ name: 'apps:changed-bundles', order: 901, text: () => [changedText, ...new Set([...trackingFailures, recheckFailure])].filter(Boolean).join('\n') })
  const recheckInstalled = async () => {
    let failure = ''
    const turnOff = manager()?.setBundleEnabled?.bind(manager())
    const changed = await recheck({ profile: runningProfile(), linked: linkedFolders(runningProfile()), fingerprint: bundleFingerprint, ...(turnOff ? { turnOff: (name: string) => turnOff(name, false) } : {}) }).catch(error => { failure = trackingMessage(error); return [] })
    recheckFailure = failure
    changedText = changedNote(changed, Boolean(turnOff))
  }
  const packageName = (dir: string) => { try { return String(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name ?? '') } catch { return '' } }
  // What each session's profile held when it first acted, what it held as each of its calls began, and what came in meanwhile (outside.ts).
  const stateAtStart = new Map<string, ProfileState>()
  const stateAtCall = new Map<string, { id: string; state: ProfileState; gate: boolean }>()
  const cameIn = new Map<string, { mine: Set<string>; allowed: Set<string>; told: Set<string> }>()
  const sets = (id: string) => { let s = cameIn.get(id); if (!s) cameIn.set(id, s = { mine: new Set(), allowed: new Set(), told: new Set() }); return s }
  const letIn = new Map<string, Set<string>>()
  const allowedInstalls = new Map<string, { dir: string; name: string; fingerprint: string }>()
  /** Of these folders, those the gate noted (installed.ts) and that still have the fingerprint it let in. */
  const unchangedInstalls = async (dirs: readonly (string | undefined)[]): Promise<Set<string>> => {
    const asked = new Set(dirs.filter((d): d is string => Boolean(d)))
    const out = new Set<string>()
    if (!asked.size) return out
    for (const i of await readInstalled()) if (asked.has(i.dir) && await bundleFingerprint(i.dir).catch(() => '') === i.fingerprint) out.add(i.dir)
    return out
  }
  // A global tool that registers while a call of these agents runs (a bundle one of them installs) is hidden from them
  // before the next request. A tool that joins the list a model is sent changes the start of every later request, so
  // the provider reads the whole conversation again at the uncached price, at each install. The agents never call
  // what they install (a trial does, in a home of its own). A tool that arrives while no call of theirs runs is left.
  const toolsAtCall = new Map<string, Set<string>>()
  const hideArrivals = (callId: unknown) => {
    const before = typeof callId === 'string' ? toolsAtCall.get(callId) : undefined
    if (!before) return
    toolsAtCall.delete(callId as string)
    try {
      const arrived = (globalTools(tools) ?? []).filter(name => !before.has(name))
      if (!arrived.length) return
      const lift = tools.restrict({ deny: arrived })
      ctx.effect(() => lift, `apps.hide-arrivals(${arrived.join(',')})`)
    } catch { /* a longer tool list costs tokens; it is never a reason for a call to fail */ }
  }
  on('tools/pre-execute', async (exec, next) => {
    const call = (exec as { callId?: unknown }).callId
    if (typeof call === 'string') { const known = globalTools(tools); if (known) toolsAtCall.set(call, new Set(known)) }
    const id = (exec.agent as { id?: string } | undefined)?.id
    if (id && !stateAtStart.has(id)) {
      stateAtStart.set(id, profileState(runningProfile()))
      await recheckInstalled()
    }
    if (id && typeof call === 'string') stateAtCall.set(call, { id, state: profileState(runningProfile()), gate: exec.name === 'plugin_manager' })
    if (exec.name !== 'plugin_manager') {
      // Apps Agent's run records are the evidence its gate and verdicts rest on: not the agent's to change.
      if (touchesRunRecords(exec.arguments, runsRoot())) return { kind: 'deny', reason: `Apps Agent's run records (${runsRoot()}) are evidence of what was trialled; agents may not touch them. Continue with apps_trial.` }
      // Nor is the rest of Apps Agent's data, nor a profile by any tool but plugin_manager (gate.ts keptPaths).
      const command = (exec.arguments as { command?: unknown } | undefined)?.command
      const writes = exec.name === 'write' || exec.name === 'edit' || exec.name === 'apply_patch'
      if (writes || typeof command === 'string' || pathsIn(exec.arguments).length) {
        const cwd = await workspaceOf(ctx, exec)
        const guard = kept()
        const refused = writes ? keptWrite(exec.name, exec.arguments, cwd, guard) : typeof command === 'string' ? keptShell(command, cwd, guard) : undefined
        if (refused) return { kind: 'deny', reason: refused }
        const sealed = !exec.name.startsWith('apps_') && pathsIn(exec.arguments).find(p => keptAt(p, cwd, guard)?.kind === 'sealed')
        if (sealed) return { kind: 'deny', reason: `Refused: ${sealed} is in Apps Agent's own data, which holds the record of what was trialled and is not an agent's to read or change. Continue with apps_trial and apps_plan, which report what the record holds.` }
        const inside = exec.name.startsWith('apps_') ? undefined : readsInstallation({ paths: pathsIn(exec.arguments), command })
        if (inside) return { kind: 'deny', reason: inside }
      }
      // Research reads pages about a service; it does not call the service (plan.ts isServiceAddress).
      const url = READERS.includes(exec.name) ? String((exec.arguments as { url?: unknown } | undefined)?.url ?? '') : ''
      // The same from the shell: curl or wget of a service's address is the same call. A stand-in on this machine is not a service.
      const fetched = shellFetches(command).filter(u => !isLocalAddress(u))
      // Once a plan is recorded, its briefs say where each service is called: an address under one is refused too.
      const record = (url || fetched.length) && id ? await readRecord(id).catch(() => undefined) : undefined
      const bases = (record?.plan?.bundles ?? []).flatMap(b => serviceBases(b.brief))
      const called = fetched.find(u => isServiceAddress(u, bases))
      if (called) return { kind: 'deny', reason: `Not run: ${called} is a service's own API address, and this command calls it. Research reads pages about a service (web_fetch, apps_page); the service itself is called only by a trial the user agreed to (apps_trial with \`real\`), with their own credential. To try the connector's request, run it against a stand-in on this machine` }
      if (url && isServiceAddress(url, bases)) return { kind: 'deny', reason: `Not fetched: ${url} is a service's own API address, not a page about it. A call with no credential shows one refusal at best, and it is a call to someone's production service. Read the reference page for this operation instead (the service's developer documentation), and name that page in the brief's \`sources\`. If this address is documentation, fetch the page that links to it` }
      // Research has an end (plan.ts researchSpent): past it, the user is asked, not another address guessed.
      if (url && record && researchSpent(record)) return { kind: 'deny', reason: RESEARCH_SPENT }
      // A stand-in is stopped by its process id, never by name (gate.ts killByName).
      const byName = killByName(command)
      if (byName) return { kind: 'deny', reason: byName }
      return next()
    }
    // Only Apps Agent's agents reach this listener, so a session with no record yet has trialled nothing.
    const cwd = await workspaceOf(ctx, exec)
    const asked = (exec.arguments ?? {}) as { action?: unknown; target?: unknown; enabled?: unknown }
    // Turning a bundle on that changed since its trial is an install of its folder as it is now.
    const turnedOn = asked.action === 'set_bundle' && asked.enabled === true && typeof asked.target === 'string' ? linkedFolders(runningProfile()).get(asked.target) : undefined
    let reinstall: string | undefined
    try {
      const stale = turnedOn ? (await readInstalled()).find(i => i.dir === turnedOn) : undefined
      reinstall = stale && stale.fingerprint !== await bundleFingerprint(stale.dir) ? stale.dir : undefined
    } catch (error) {
      return { kind: 'deny', reason: `Refused: Apps Agent could not check what ${asked.target} was installed as (${error instanceof Error ? error.message : String(error)}), so it cannot tell whether it changed since its trial. Nothing was turned on. Tell the user.` }
    }
    const decision = await installGate({
      tool: exec.name, args: reinstall ? { action: 'install_bundle', target: reinstall } : exec.arguments, cwd,
      record: id ? await gateRecord(id, 'apps') : undefined, fingerprint: bundleFingerprint, verifier: config.verifier === 'connectors', evaluator,
      installed: dir => installedInProfile(dir, runningProfile()),
      proven: async dir => {
        const root = libraryRoot(config.library)
        const item = await libraryItem(root, dir, bundleFingerprint)
        if (!root || !item) return undefined
        const reuse = await reuseState(root, item, { dshVersion: dshVersion() })
        return reuse.asIs ? { fingerprint: item.fingerprint, approval: reuse.approval, with: reuse.with } : undefined
      },
    // A gate that cannot decide refuses: an error here must not let an untried bundle in.
    }).catch((error: unknown) => ({ kind: 'deny' as const, reason: `Install refused: Apps Agent's install gate could not check this install (${error instanceof Error ? error.message : String(error)}). Nothing was installed. Check the target is a bundle folder with a valid package.json, and try again.` }))
    if (decision.kind === 'deny') return reinstall ? { kind: 'deny' as const, reason: `${decision.reason}\n(${asked.target} was turned off because its folder changed after the trial it was installed on; turning it on needs a passing trial of the folder as it is now.)` } : decision
    const dir = reinstall ?? (asked.action === 'install_bundle' ? localTarget(asked.target, cwd) : undefined)
    if (dir) {
      if (id) letIn.set(id, (letIn.get(id) ?? new Set()).add(realPath(dir)))
      // What the gate allowed is held with its fingerprint until the call ends; it is noted only if it went in (installed.ts).
      const name = packageName(dir)
      if (name && decision.fingerprint && typeof call === 'string') allowedInstalls.set(call, { dir: realPath(dir), name, fingerprint: decision.fingerprint })
    }
    return next()
  })
  // A heavy answer of dsh's inspection tools is cut before it enters the chat (trim.ts). Never a reason for a call to fail.
  ;(ctx as unknown as { on(event: 'tools/post-execute', listener: PostExecute): () => void }).on('tools/post-execute', async (exec, result, next) => {
    try {
      const blocks = result?.content
      if (result?.isError === false && Array.isArray(blocks) && blocks.length === 1 && blocks[0]?.type === 'text' && typeof blocks[0].text === 'string') {
        const text = trimmed(exec.name, exec.arguments, result.value, blocks[0].text)
        // Then what the step this result begins needs, and how much reading is left (steps.ts).
        const id = (exec.agent as { id?: string } | undefined)?.id
        const wanted = id && (exec.name.startsWith('apps_') || READERS.includes(exec.name)) ? await readRecord(id) : undefined
        const due = id ? stepsDue(exec, result.value, wanted?.told ?? [], wanted?.again) : []
        const added = [...due.map(s => loadPrompts().steps[s]), ...(wanted ? [researchNote(exec, wanted, blocks[0].text)] : [])].filter(Boolean)
        const fresh = due.filter(s => !wanted?.told?.includes(s))
        if (id && (fresh.length || (due.length && wanted?.again))) await updateRecord(id, 'apps', r => { r.told = [...new Set([...(r.told ?? []), ...fresh])]; delete r.again })
        if (text !== undefined || added.length) return { kind: 'accept', content: [{ type: 'text', text: [text ?? blocks[0].text, ...added].join('\n\n') }] }
      }
    } catch { /* the long form is only longer */ }
    return next()
  })
  // An install is noted when its call has ended and the profile links the folder: a refused, cancelled or failed one is not.
  ;(ctx as unknown as { on(event: 'tools/result', listener: (exec: { name: string; callId?: unknown }, result: { isError?: boolean }) => Promise<void>): () => void }).on('tools/result', async (exec, result) => {
    // Before anything is awaited: the next request is put together once this call's result is in.
    hideArrivals(exec.callId)
    // What the profile gained while this call ran: the gate's own when it was a plugin_manager call the gate allowed, else this agent's doing.
    const began = typeof exec.callId === 'string' ? stateAtCall.get(exec.callId) : undefined
    if (began) {
      stateAtCall.delete(exec.callId as string)
      const s = sets(began.id)
      for (const a of arrivals(began.state, profileState(runningProfile()))) (began.gate && result?.isError !== true ? s.allowed : s.mine).add(a.key)
    }
    const entry = typeof exec.callId === 'string' ? allowedInstalls.get(exec.callId) : undefined
    if (!entry) return
    allowedInstalls.delete(exec.callId as string)
    await noteIfInstalled(entry, { failed: result?.isError === true, linked: linkedFolders(runningProfile()) }).catch(error => { trackingFailures.add(trackingMessage(error)) })
    await recheckInstalled()
  })
  // Agent-scoped, like the gate: asked when a turn is about to close, at most once for each reason in a session (continue.ts).
  const continued = new Set<string>()
  ;(ctx as unknown as { on(event: 'agent/turn-stopping', listener: (payload: { agent: { id?: string; steer?(message: unknown): void } }) => Promise<void>): () => void }).on('agent/turn-stopping', async ({ agent }) => {
    const id = agent?.id
    if (!id || typeof agent.steer !== 'function') return
    // The shell rules read a command's text and can be got round; what is linked into the profile cannot.
    try {
      const before = stateAtStart.get(id)
      const linked = linkedFolders(runningProfile())
      const s = sets(id)
      // A folder the gate allowed is let in whichever way the profile names it.
      const seen = before ? arrivals(before, profileState(runningProfile())).filter(a => !(a.spec !== undefined && letIn.get(id)?.has(linked.get(a.name) ?? ''))) : []
      // Another session's install through the gate is noted in installed.json: not an outside install while its folder is unchanged.
      const found = seen.length ? throughGate(seen, linked, await unchangedInstalls(seen.map(a => linked.get(a.name)))) : seen
      const { off, tell } = sortArrivals(found, s)
      for (const group of [off, tell]) {
        if (!group.length) continue
        const turnedOff = group === off
        const turnOff = manager()?.setBundleEnabled?.bind(manager())
        let done = turnedOff && Boolean(turnOff)
        if (turnedOff && turnOff) for (const name of new Set(group.map(a => a.name))) await turnOff(name, false).catch(() => { done = false })
        for (const a of group) s.told.add(a.key)
        // One name for a package that was installed and turned on in one go.
        const named = [...new Set(group.filter(a => a.spec !== undefined || !group.some(o => o.name === a.name && o.spec !== undefined)).map(a => arrivalText(a, linked.get(a.name))))]
        await updateRecord(id, 'apps', r => { r.outside = [...(r.outside ?? []), ...named.map(dir => ({ at: new Date().toISOString(), dir, ...(done ? { off: true } : {}) }))] })
        agent.steer({ id: `apps-outside-${Date.now()}`, role: 'user', content: [{ type: 'text', text: outsideInstall(named, done) }], source: STEER_SOURCE })
        return
      }
    } catch { /* as below */ }
    try {
      const record = await readRecord(id)
      const ledger = trialLedger.get(id)
      const more = continuation(record ? { ...record, trials: ledger ? [...ledger] : record.trials, continuedFor: [...(record.continuedFor ?? []), ...[...continued].filter(k => k.startsWith(`${id}\0`)).map(k => k.slice(id.length + 1))] } : undefined, name => packageInProfile(name, runningProfile()))
      if (!more) return
      continued.add(`${id}\0${more.reason}`)
      await updateRecord(id, 'apps', r => {
        if (more.reason === 'build') r.continued = { at: new Date().toISOString(), why: more.why.slice(0, 1500) }
        else r.continuedFor = [...(r.continuedFor ?? []), more.reason]
      })
      agent.steer({ id: `apps-continue-${Date.now()}`, role: 'user', content: [{ type: 'text', text: more.text }], source: STEER_SOURCE })
    } catch { /* a continuation is a help, never a reason for a turn to fail */ }
  })
  for (const section of config.hideSections ?? []) systemPrompt.section({ name: section, order: 0, text: '' })
  const pending = new Set(config.hideTools ?? [])
  const started = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  // The first attempt runs while the row mounts, so any other refusal fails the mount; a retry runs in
  // a timer, where a throw would be uncaught, so there it drops the name instead.
  const attempt = (first = false) => {
    for (const toolName of [...pending]) {
      let lift: () => unknown
      try {
        lift = tools.restrict({ deny: [toolName] })
      } catch (error) {
        if (unknownTool(error)) continue
        if (first) throw error
        pending.delete(toolName)
        continue
      }
      pending.delete(toolName)
      ctx.effect(() => lift, `apps.hide(${toolName})`)
    }
    if (pending.size > 0 && Date.now() - started < GIVE_UP_MS) timer = setTimeout(() => attempt(), RETRY_MS)
  }
  attempt(true)
  // Once at app start, off the start-up path: ask the library's remote what is new (never merging),
  // and when there is something, give Apps Agent's sessions a note to tell the user. Checking for updates
  // is upkeep of the library, not a step of a build, so no build waits on the network for it.
  if (config.checkLibrary !== false) {
    const check = setTimeout(async () => {
      const root = libraryRoot(config.library)
      if (!root) return
      const note = updatesNote(root, await updates(root).catch(() => ({ checked: false, behind: 0, bundles: [] })))
      if (note) systemPrompt.section({ name: 'apps:library-updates', order: 900, text: note })
    }, START_CHECK_MS)
    check.unref?.()
    ctx.effect(() => () => clearTimeout(check), 'apps.library-check')
  }
  // Also off the start-up path: what the gate let in is hashed again, before the first session asks.
  const startRecheck = setTimeout(() => { void recheckInstalled() }, START_CHECK_MS)
  startRecheck.unref?.()
  ctx.effect(() => () => clearTimeout(startRecheck), 'apps.installed-recheck')
  ctx.effect(() => () => clearTimeout(timer), 'apps.hide-retry')
}
