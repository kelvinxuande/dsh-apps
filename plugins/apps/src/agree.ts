/**
 * The user's agreement to a plan, asked by apps_plan itself: the plan is put to them through dsh's question
 * service (`userQuestions`) as the plan reads for them, and their answer comes back in the same call.
 *
 * The answer is recorded by the host as the user gave it, so an agreement is the user's own word and not the
 * agent's report of it, and the agent has no step to take out of order. Where nobody can be asked this way
 * (a dsh without the service, no client that answers, a helper agent) the agent asks, as apps_plan then says.
 */
export const AGREE = 'Agree, go ahead'
export const CHANGE = 'Change something'

/** What apps_plan's answer begins with when the user agreed in that call, and when they did not. compact.ts reads both. */
export const AGREED_NOW = 'The user was shown this plan and agreed to it: their agreement is recorded.'
export const NOT_AGREED = 'The user has not agreed to this plan.'

export interface Questions {
  ask(request: { questions: { id: string; question: string; header?: string; detail?: string; options?: { label: string; description?: string }[] }[]; agent?: unknown; signal?: AbortSignal }): Promise<{ answers: { id: string; selected: string[]; custom?: string }[] }>
}

export type Agreement =
  | { kind: 'agreed' }
  /** They answered, and not with a yes: `words` is what they typed, when they did. */
  | { kind: 'answered'; words?: string }
  /** They put the question away without an answer. */
  | { kind: 'closed' }
  /** Nobody could be asked. */
  | { kind: 'unasked' }

/** Put the plan to the user. `plan` is Markdown, written for them. An aborted call (the user stopped the turn) is passed on as the error it is. */
export async function askAgreement(questions: Questions | undefined, plan: string, exec: { agent?: unknown; signal?: AbortSignal }): Promise<Agreement> {
  if (typeof questions?.ask !== 'function') return { kind: 'unasked' }
  try {
    const { answers } = await questions.ask({
      questions: [{ id: 'agree-to-plan', header: 'Plan', question: 'Do you agree to this plan?', detail: plan, options: [{ label: AGREE, description: 'Apps Agent builds what the plan says.' }, { label: CHANGE, description: 'Say what to change: type it here, or in the chat.' }] }],
      ...(exec.agent !== undefined ? { agent: exec.agent } : {}), ...(exec.signal ? { signal: exec.signal } : {}),
    })
    const answer = answers.find(a => a.id === 'agree-to-plan')
    const words = answer?.custom?.trim()
    // Words typed beside a choice say more than the choice: they are read before anything is built.
    if (words) return { kind: 'answered', words }
    if (answer?.selected.includes(AGREE)) return { kind: 'agreed' }
    // dsh gives a skipped question back with nothing in it.
    return answer?.selected.length ? { kind: 'answered' } : { kind: 'closed' }
  } catch (error) {
    if (exec.signal?.aborted) throw error
    const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
    return { kind: /ASK_CANCELLED/.test(`${String(code)} ${String(message)} ${String(error)}`) ? 'closed' : 'unasked' }
  }
}

/** What the agent is told of an answer that is not a plain yes. */
export function notAgreed(a: Extract<Agreement, { kind: 'answered' | 'closed' }>): string {
  if (a.kind === 'closed') return `${NOT_AGREED} They were shown it and closed the question with no answer. Say in one sentence that the plan waits for them, and end your turn: do not ask again now, and build nothing.`
  return `${NOT_AGREED} ${a.words ? `They were shown it and wrote: "${a.words}"\nIf those words are a yes, call apps_plan with \`approved: true\` on its own. If they ask for a change, record it` : 'They were shown it and chose "Change something". Ask them what to change, then record it'} with apps_plan: that call shows them the new plan and asks again.`
}
