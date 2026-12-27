/**
 * When Apps Agent's sessions put the older part of a chat into a summary. A row of Apps Agent's preset, placed
 * inside Creator's `compaction` group, because dsh keeps the compaction service to that group.
 *
 * dsh condenses a chat when it nears the model's context window. A build is far from that window for most of
 * its length, and every request of it reads the whole chat again: what a finished bundle took to build is paid
 * for at each later step. So this row asks dsh's own service for a summary earlier: whenever the chat passes a
 * size; at the first step after the user's agreement to the plan, once research is on record in the plan and
 * no longer needed word for word; and, when the setting says so, at the first step after a bundle is installed. The sizes are in tokens,
 * not a share of the window, so they mean the same on every model. A build that stays under the size is left alone. What was done stays on record
 * outside the chat: the plan and its checklist (apps_plan with `full: true`), the bundle's folder, its entry.
 */
import type { Context } from '@deepseek-ai/cordis'
import { AGREED_NOW, NOT_AGREED } from './agree.js'
import { readRecord, updateRecord } from './runs.js'

export const name = 'dsh-apps-compact'
export const inject = ['compaction', 'tokenMeter']

export interface Config {
  /** Condense at the first step after the user's agreement is recorded when the chat holds at least this many tokens. Default 40000. 0: never. */
  afterAgreement?: number
  /** Condense at the first step after an install when the chat holds at least this many tokens. Default 0: never, since the last install of a build is followed by little more than the report. */
  afterInstall?: number
  /** Condense at any step when the chat holds at least this many tokens. Default 150000. 0: never. */
  limit?: number
}

export const AFTER_AGREEMENT = 40_000
export const AFTER_INSTALL = 0
export const LIMIT = 150_000

/** Whether to condense now: the plan was just agreed or a bundle just installed and the chat is worth condensing, or the chat is past the limit. */
export function due(tokens: number, just: 'agreed' | 'installed' | undefined, config: Config = {}): 'agreed' | 'install' | 'limit' | undefined {
  const afterAgreement = config.afterAgreement ?? AFTER_AGREEMENT
  const afterInstall = config.afterInstall ?? AFTER_INSTALL
  const limit = config.limit ?? LIMIT
  if (limit > 0 && tokens >= limit) return 'limit'
  if (just === 'agreed' && afterAgreement > 0 && tokens >= afterAgreement) return 'agreed'
  if (just === 'installed' && afterInstall > 0 && tokens >= afterInstall) return 'install'
  return undefined
}

interface Session { requestHeader(): unknown }
interface Agent { id?: string; session: Session }
interface Services {
  compaction: { compactIfNeeded(agent: Agent, trigger: 'context-overflow', signal: AbortSignal): Promise<unknown> }
  tokenMeter: { measure(session: Session, header?: unknown): { totalTokens: number } }
  logger?: { info(message: string): void; warn(message: string): void }
  on(event: string, listener: (...args: never[]) => unknown): () => void
}

export function apply(ctx: Context, config: Config = {}): void {
  const { compaction, tokenMeter, logger, on } = ctx as unknown as Services
  const just = new Map<string, 'agreed' | 'installed'>()
  on.call(ctx, 'tools/result', (async (exec: { name: string; arguments?: unknown; agent?: { id?: string } }, result: { isError?: boolean; content?: { text?: unknown }[] }) => {
    const id = exec.agent?.id
    if (!id || result?.isError === true) return
    const args = exec.arguments as { action?: unknown; approved?: unknown } | undefined
    // The user's agreement recorded, asked for by apps_plan itself or given to it: the research behind the plan is on record, and the build starts.
    const said = String(result?.content?.[0]?.text ?? '')
    if (exec.name === 'apps_plan' && (said.startsWith(AGREED_NOW) || (args?.approved === true && !said.startsWith(NOT_AGREED)))) just.set(id, 'agreed')
    // A plugin_manager install that returned without an error: the gate let it through, and the bundle is in.
    if (exec.name === 'plugin_manager' && args?.action === 'install_bundle') just.set(id, 'installed')
  }) as never)
  on.call(ctx, 'agent/pre-step', (async ({ agent, signal }: { agent: Agent; signal: AbortSignal }, next: () => unknown) => {
    try {
      const header = agent.session.requestHeader()
      const id = agent.id ?? ''
      // No request yet: nothing to condense, and nothing to measure against.
      if (header !== undefined && !signal.aborted) {
        const why = due(tokenMeter.measure(agent.session, header).totalTokens, just.get(id), config)
        just.delete(id)
        // dsh's own forced reduction: the whole chat up to this step becomes one summary, whatever the window.
        if (why && await compaction.compactIfNeeded(agent, 'context-overflow', signal)) {
          // The rules of the build's steps went with the chat: they are given again (steps.ts).
          if (id && (await readRecord(id))?.told?.length) await updateRecord(id, 'apps', r => { r.again = [...(r.told ?? [])] })
          logger?.info(`apps: chat condensed (${why === 'agreed' ? 'the plan was agreed' : why === 'install' ? 'a bundle was installed' : 'past the size limit'})`)
        }
      }
    } catch (error) {
      // A longer chat costs tokens; it is never a reason for a step to fail.
      logger?.warn(`apps: chat not condensed: ${(error as Error)?.message ?? error}`)
    }
    return next()
  }) as never)
}
