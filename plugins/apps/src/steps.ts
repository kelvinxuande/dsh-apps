/**
 * The rules of a step of the build, given with the result that begins the step (prompts.yml, `steps`).
 *
 * The persona carries what holds throughout. What only one step needs reaches the agent when that step
 * starts, once in a session, at the end of a tool result: near the work it is about, and never by changing
 * the system prompt or the tool list, which would make the provider read the whole chat again uncached.
 * - `build`: with the first bundle scaffolded, or with the first check or trial of one that was not (a copy);
 * - `handover`: with the first trial that passed, since the install comes next.
 * When the chat was condensed (compact.ts), the rules given before went with it: the next call of one of
 * Apps Agent's own tools gives them again. A call for the whole plan (`full: true`) is made when a summary has taken the chat's place, so it gives
 * again the rules already given.
 */
import type { RunRecord } from './runs.js'
import { isTwin } from './continue.js'
import { READERS, researchLeft, THIN_PAGE, bodyWords } from './plan.js'

export const STEPS = ['build', 'handover'] as const
export type Step = typeof STEPS[number]

/** The steps whose rules go with this result, given those the session already has, and those of them a summary took (`again`). */
export function stepsDue(call: { name: string; arguments: unknown }, value: unknown, told: readonly string[], again: readonly string[] = []): Step[] {
  if (again.length && call.name.startsWith('apps_')) return STEPS.filter(s => again.includes(s) || stepsDue(call, value, told).includes(s))
  const args = (call.arguments ?? {}) as { full?: unknown; dir?: unknown }
  if (call.name === 'apps_plan' && args.full === true) return STEPS.filter(s => told.includes(s))
  const passed = call.name === 'apps_trial' && (value as { ok?: unknown } | undefined)?.ok === true && !isTwin(String(args.dir ?? ''))
  return STEPS.filter(s => !told.includes(s) && (s === 'build' ? ['apps_scaffold', 'apps_check', 'apps_trial'].includes(call.name) : passed))
}

/** How much reading is left, said with the page that brings the end near, so that the limit is planned for and not met. */
export function researchNote(call: { name: string; arguments: unknown }, record: Pick<RunRecord, 'tools' | 'turnEnds' | 'plan'>, text?: string): string | undefined {
  if (!READERS.includes(call.name)) return undefined
  const left = researchLeft(record, String((call.arguments as { url?: unknown } | undefined)?.url ?? ''))
  const measured = text === undefined ? undefined : bodyWords(text)
  if (measured !== undefined && measured < THIN_PAGE) {
    if (left === 0) return `[Apps Agent] This page supplied ${measured} body words of the ${THIN_PAGE} required. The allowance is spent. Ask for the official reference or a saved copy if the brief still lacks the operation or authentication.`
    const next = call.name === 'apps_page' ? 'Use a related official reference or ask the user for a saved copy.' : 'Try apps_page for a rendered read or follow a related official reference.'
    return `[Apps Agent] This page supplied ${measured} body words of the ${THIN_PAGE} required. ${next}${left === undefined ? '' : ` ${left} distinct pages left this turn.`}`
  }
  if (left === undefined || left > 5) return undefined
  return left > 0
    ? `[Apps Agent] ${left} more page${left === 1 ? '' : 's'} can be read in this turn before a plan is recorded. Check which parts of the brief still lack sources: service operations, authentication, limits, callbacks or stand-in behaviour.`
    : '[Apps Agent] That was the last page this turn can read before a plan is recorded: another fetch is refused. Record the plan now with apps_plan. A part no page told begins "None found:" with what you will assume; if the service\'s operations or how a call is let in are still missing, ask the user for the reference page.'
}
