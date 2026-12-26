// The calls Apps Agent refused in a run, from its session's events: how many, and how many of them the host
// could have spared the agent. A refusal costs a step, and one whose answer was settled before the call was
// made is the harness's to remove, not the agent's to learn. The run record says only that a call failed, so
// the kinds are told apart by the refusal's own words; test/refusals.test.mjs holds each to the source that
// writes it, so a refusal that is worded anew cannot drop out of the count unseen.

/** Refusals whose answer the host had before the call: each with the words that mark it. */
export const PREDICTABLE = {
  // The user has not been asked about the plan, or the call that changes it also agrees to it.
  'agreed-early': /the user has not had a turn since: nothing they said|records the user's agreement to it at once/,
  'waiting-for-agreement': /the plan recorded in this session waits for the user's agreement/,
  'no-plan-yet': /no plan is recorded yet: give `summary`/,
  'research-spent': /pages were read in this turn and no plan is recorded/,
  'no-picture-model': /does not declare image input|does not take images, and the Harness names no other/,
  'run-records': /are evidence of what was trialled; agents may not touch them/,
  'examples-owed': /the plan the user approved has \d+ acceptance examples/,
}

/** What a guard's or the gate's refusal of another tool's call begins with. */
const GUARD = /^(?:Error: )?(?:Install refused: |Not fetched: |Not run: |Refused: |Apps Agent's run records )/

const textOf = message => (Array.isArray(message?.content) ? message.content : []).map(c => (typeof c?.text === 'string' ? c.text : '')).join('\n')

/** `refusals` (every apps_* call that failed, and every other call a guard refused), `predictableRefusals`, and the count of each kind. Empty for a session with no events. */
export function refusalFacts(events) {
  if (!events?.length) return {}
  const tool = new Map()
  const kinds = {}
  let refusals = 0
  for (const e of events) {
    if (e.type === 'tool/call') tool.set(e.data?.callId, String(e.data?.name ?? ''))
    if (e.type !== 'tool/result' || !e.data?.message?.isError) continue
    const text = textOf(e.data.message)
    const kind = Object.keys(PREDICTABLE).find(k => PREDICTABLE[k].test(text))
    if (!kind && !GUARD.test(text) && !(tool.get(e.data.message.toolCallId) ?? '').startsWith('apps_')) continue
    refusals++
    if (kind) kinds[kind] = (kinds[kind] ?? 0) + 1
  }
  return { refusals, predictableRefusals: Object.values(kinds).reduce((a, b) => a + b, 0), refusalKinds: kinds }
}
