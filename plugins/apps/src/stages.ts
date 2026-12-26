/**
 * The stages of a build, read from a session's run record: each a span with a start, an end, what
 * it cost (tool calls, tokens, turns) and the facts about it that code can tell. A stage is found
 * from the record's tool calls, as the checklist's ticks are (plan.ts), never from what the agent
 * says, so a stage can be evaluated on its own and compared between sessions.
 *
 * The shape is a trace's: a session is the trace, a stage a span, and each tool call inside its
 * time a child. Nothing here sends anything anywhere.
 *
 * Three stages. `discover` and `plan` are split out; everything after the user's agreement is one
 * stage, `build`: its parts (each connector, its broken copy, the app, hand over) have no
 * boundaries of their own.
 *
 *   discover  from the session's start to the first plan `apps_plan` accepts: the request taken in,
 *             the library and the playbook looked at, each connector's service researched into a brief
 *   plan      from that plan to the call that records the user's agreement: the plan shown,
 *             changed if the user asks, and agreed to. A build that needs no agreement (a single
 *             plugin) has a plan stage with no length
 *   build     from there to the end of the record
 *
 * Pure: the record in, the stages out.
 */
import { READERS, backing, briefFromArgs, briefGaps, isServiceAddress, serviceBases, sourcesRead } from './plan.js'
import type { BriefPart, RunRecord, ToolUse } from './runs.js'

const STAGES = ['discover', 'plan', 'build'] as const
export type StageName = typeof STAGES[number]

export interface Stage {
  name: StageName
  startedAt: string
  /** Absent while the stage is open: the session ended, or has not yet got, past it. */
  endedAt?: string
  done: boolean
  /** From start to end, or to the record's last update while open. */
  seconds: number
  toolCalls: number
  toolErrors: number
  /** Calls by tool name. */
  tools: Record<string, number>
  /** Turns that ended inside the stage. Absent when the record does not hold turn times. */
  turns?: number
  /** Absent when the record does not hold usage. */
  tokens?: { input: number; output: number; cacheRead: number }
  facts: Record<string, unknown>
}

/** What stands behind one connector's brief at a point in the session. */
export interface BriefFacts { name: string; read: BriefPart[]; named: BriefPart[]; none: BriefPart[]; gaps: string[]; sources: number; sourcesRead: number }

type PlanArgs = { bundles?: unknown; examples?: unknown; approved?: unknown }
const argsOf = (t: ToolUse) => (t.args && typeof t.args === 'object' ? t.args : {}) as PlanArgs
const isPlan = (t: ToolUse) => t.tool === 'apps_plan' && !t.isError
const hasBundles = (t: ToolUse) => Array.isArray(argsOf(t).bundles) && (argsOf(t).bundles as unknown[]).length > 0
const mentions = (t: ToolUse, text: string) => JSON.stringify(t.args ?? '').includes(text)

/** The connectors a `apps_plan` call names to build with a brief, each with what stands behind its parts given the calls made so far. */
function briefsOf(call: ToolUse | undefined, before: readonly ToolUse[], asked: readonly string[] = []): BriefFacts[] {
  const bundles = call ? argsOf(call).bundles : undefined
  if (!Array.isArray(bundles)) return []
  const out: BriefFacts[] = []
  for (const b of bundles as { name?: unknown; reuse?: unknown; brief?: unknown }[]) {
    const brief = b?.reuse === true ? undefined : briefFromArgs(b?.brief)
    if (!brief) continue
    const back = backing(brief, [...before], asked)
    out.push({ name: String(b.name ?? ''), ...back, gaps: briefGaps(brief), sources: brief.sources.length, sourcesRead: sourcesRead(brief, [...before], asked).length })
  }
  return out
}

export function stages(record: RunRecord): Stage[] {
  const tools = record.tools
  const last = record.updatedAt
  const firstPlan = tools.findIndex(t => isPlan(t) && hasBundles(t))
  // The plan that is in force when the user is asked: the last one recorded with bundles before the agreement.
  // An agreement apps_plan asked for itself (agree.ts) belongs to the call that asked, and came when the user answered.
  const yes = firstPlan < 0 ? undefined : record.answers?.find(a => a.agreed && a.at >= tools[firstPlan]!.at)
  const agreedAt = firstPlan < 0 ? -1 : yes ? tools.findLastIndex(t => t.tool === 'apps_plan' && t.at <= yes.at) : tools.findIndex((t, i) => i >= firstPlan && isPlan(t) && argsOf(t).approved === true)
  const plans = tools.map((t, i) => ({ t, i })).filter(({ t, i }) => isPlan(t) && hasBundles(t) && (agreedAt < 0 || i <= agreedAt))
  const shown = plans.at(-1)
  const bundles = (shown ? argsOf(shown.t).bundles : []) as { role?: unknown }[]
  const examplesGiven = tools.filter((t, i) => isPlan(t) && (agreedAt < 0 || i <= agreedAt)).reduce((n, t) => n + (Array.isArray(argsOf(t).examples) ? (argsOf(t).examples as unknown[]).length : 0), 0)
  // A single plugin with no examples is built without waiting (plan.ts): its plan stage has no length.
  const needsYes = firstPlan >= 0 && (examplesGiven > 0 || bundles.some(b => b?.role !== 'plugin'))

  // A call belongs to the stage it was made in, and the call that ends a stage is its last. Replies
  // and turn ends are placed by time: after the stage's start (the session's, for the first) up to its end.
  const span = (name: StageName, from: string, to: string | undefined, mine: readonly ToolUse[], facts: Record<string, unknown>): Stage => {
    const until = to ?? last
    const within = (at: string) => (name === 'discover' || at > from) && at <= until
    const counts: Record<string, number> = {}
    for (const t of mine) counts[t.tool] = (counts[t.tool] ?? 0) + 1
    const usage = record.usage?.filter(u => within(u.at))
    return {
      name, startedAt: from, ...(to ? { endedAt: to } : {}), done: Boolean(to),
      seconds: seconds(from, until),
      toolCalls: mine.length, toolErrors: mine.filter(t => t.isError).length, tools: counts,
      ...(record.turnEnds ? { turns: record.turnEnds.filter(within).length } : {}),
      ...(usage ? { tokens: { input: usage.reduce((s, u) => s + u.input, 0), output: usage.reduce((s, u) => s + u.output, 0), cacheRead: usage.reduce((s, u) => s + (u.cacheRead ?? 0), 0) } } : {}),
      facts,
    }
  }

  const out: Stage[] = []
  const discoverEnd = firstPlan >= 0 ? tools[firstPlan]!.at : undefined
  const before = firstPlan >= 0 ? tools.slice(0, firstPlan) : tools
  const inDiscover = firstPlan >= 0 ? tools.slice(0, firstPlan + 1) : tools
  const briefs = briefsOf(firstPlan >= 0 ? tools[firstPlan] : undefined, before, record.asked ?? [])
  // Where the first plan's briefs say each service is called: a fetch under one was a call to it.
  const bases = (firstPlan >= 0 && Array.isArray(argsOf(tools[firstPlan]!).bundles) ? argsOf(tools[firstPlan]!).bundles as { brief?: unknown }[] : []).flatMap(b => serviceBases(briefFromArgs(b?.brief)))
  out.push(span('discover', record.startedAt, discoverEnd, inDiscover, {
    /** apps_library was called before the plan. */
    library: before.some(t => t.tool === 'apps_library' && !t.isError),
    /** The playbook skill was loaded, or a file of it read. */
    playbook: before.some(t => (t.tool === 'skill' || t.tool === 'read') && !t.isError && mentions(t, 'apps-playbook')),
    researchGuide: before.some(t => t.tool === 'read' && !t.isError && /guides[\\/]+research\.md/.test(JSON.stringify(t.args ?? ''))),
    fetches: before.filter(t => READERS.includes(t.tool)).length,
    fetchErrors: before.filter(t => READERS.includes(t.tool) && t.isError).length,
    searches: before.filter(t => t.tool === 'web_search').length,
    /** Fetches of a service's own API address, not a page about it (plan.ts, isServiceAddress; guides/research.md, Don't). */
    apiCalls: before.filter(t => READERS.includes(t.tool)).map(t => String((t.args as { url?: unknown } | undefined)?.url ?? '')).filter(u => isServiceAddress(u, bases)).map(u => new URL(u).host),
    /** Plans apps_plan refused before it accepted one (a brief missing, a source that covers nothing). */
    plansRefused: before.filter(t => t.tool === 'apps_plan' && t.isError).length,
    /** Each connector to build, as its brief stood in the first plan accepted. */
    briefs,
    /** The research item's tick, for every connector: service and auth each from a source read. */
    researched: briefs.every(b => !b.gaps.length && b.read.includes('service') && b.read.includes('auth')),
  }))
  if (firstPlan < 0) return out

  const planStart = discoverEnd!
  const planEnd = !needsYes ? planStart : agreedAt >= 0 ? yes?.at ?? tools[agreedAt]!.at : undefined
  const during = tools.filter((_, i) => i > firstPlan && (agreedAt < 0 || i <= agreedAt))
  const turnsBetween = record.turnEnds?.filter(at => at >= planStart && (planEnd === undefined || at <= planEnd)).length
  const asked = during.some(t => t.tool === 'ask_user_question' && !t.isError)
  out.push(span('plan', planStart, planEnd, needsYes ? during : [], {
    needsAgreement: needsYes,
    /** The agreement was recorded in the very call that first recorded the plan: the user cannot have seen it. */
    agreedInFirstCall: needsYes && !yes && agreedAt === firstPlan,
    /**
     * Whether the user had a chance to answer between the plan and the recorded agreement: a turn
     * ended, or a question was put to them. Undefined when the record holds no turn times.
     */
    userCouldAnswer: !needsYes ? undefined : yes ? true : agreedAt === firstPlan ? false : asked || (turnsBetween === undefined ? undefined : turnsBetween > 0),
    /** Plans recorded with bundles up to the agreement; more than one means the plan was changed. */
    plansRecorded: plans.length,
    examples: examplesGiven,
    bundles: bundles.length,
    /** Each app to build in the plan the user agreed to, with the controls and wording its screen contract names (plan.ts, screenGaps). */
    screens: (bundles as { name?: unknown; role?: unknown; reuse?: unknown; screen?: { controls?: unknown[]; shows?: unknown[] } }[])
      .filter(b => b?.role === 'app' && b?.reuse !== true)
      .map(b => ({ name: String(b.name ?? ''), controls: Array.isArray(b.screen?.controls) ? b.screen!.controls!.length : 0, shows: Array.isArray(b.screen?.shows) ? b.screen!.shows!.length : 0 })),
    /** Reading done after the first plan: what its answer asked for, or what the user did. */
    fetchesAfterPlan: during.filter(t => READERS.includes(t.tool)).length,
    /** Each connector's brief as it stood when the user agreed (or stands now, while the stage is open). */
    briefs: shown ? briefsOf(shown.t, agreedAt >= 0 ? tools.slice(0, agreedAt) : tools, record.asked ?? []) : [],
  }))
  if (planEnd === undefined) return out

  const after = tools.filter((_, i) => i > (needsYes ? agreedAt : firstPlan))
  // Hand over goes on after the verdict (the entry is written then), so a finished build ends where the record does.
  out.push(span('build', planEnd, record.verdict ? last : undefined, after, {
    /** Not split into each connector, its broken copy, the app and hand over. */
    split: false,
    scaffolds: after.filter(t => t.tool === 'apps_scaffold' && !t.isError).length,
    trials: record.trials.filter(t => t.at >= planEnd).length,
    trialsPassed: record.trials.filter(t => t.at >= planEnd && t.ok).length,
    installs: record.installs.filter(i => i.at >= planEnd && i.action === 'install_bundle' && !i.isError).length,
    installsRefused: record.installs.filter(i => i.at >= planEnd && i.action === 'install_bundle' && i.isError).length,
    continued: Boolean(record.continued),
    verdict: record.verdict?.outcome,
    ...afterFirstPass(record, planEnd, last),
  }))
  return out
}

const seconds = (from: string, to: string) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000))

/**
 * How a build's time divides at the first passing trial of an app's screen that its builder wrote:
 * up to there the app is being made, and from there to the last install it is being checked and let
 * in (the evaluator's runs, the gate's refusals, plans recorded again). A build with no app trial has
 * none of these. Read from the record alone, so two builds can be compared by it.
 */
function afterFirstPass(record: RunRecord, planEnd: string, last: string): Record<string, unknown> {
  const trials = record.trials.filter(t => t.at >= planEnd)
  const evaluator = trials.filter(t => t.evaluator)
  const first = trials.find(t => t.ok && t.kind === 'app' && !t.evaluator)?.at
  const installed = record.installs.filter(i => i.at >= planEnd && i.action === 'install_bundle' && !i.isError).at(-1)?.at
  const after = record.tools.filter(t => t.at >= planEnd)
  return {
    /** Seconds from the agreement to the first passing app trial of the builder's own; undefined when there is none. */
    ...(first ? { secondsToFirstAppPass: seconds(planEnd, first), secondsFromFirstAppPass: seconds(first, installed && installed > first ? installed : last) } : {}),
    evaluatorRuns: evaluator.length,
    evaluatorPassed: evaluator.filter(t => t.ok).length,
    /** Journeys the evaluator set aside for a fault of their own, in its last run. */
    journeysSetAside: evaluator.at(-1)?.evaluator?.aside ?? 0,
    /** Plans recorded after the agreement: each is a change the user is asked to agree to again. */
    plansAfterAgreement: after.filter(t => t.tool === 'apps_plan' && !t.isError && ['summary', 'bundles', 'examples', 'replace'].some(k => (t.args as Record<string, unknown> | undefined)?.[k] !== undefined)).length,
    questions: after.filter(t => t.tool === 'ask_user_question' && !t.isError).length,
  }
}
