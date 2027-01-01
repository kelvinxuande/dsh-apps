export interface Usage {
  messages: number
  missing: number
  input?: number
  output?: number
  cacheRead?: number
  total?: number
}

type Event = { type: string; data?: { usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number } } }

/** Add reported components once. A missing reply is distinct from a reply reporting zero tokens. */
export function usageOf(events: readonly Event[], type = 'assistant/message'): Usage {
  const replies = events.filter(e => e.type === type)
  const measured = replies.map(e => e.data?.usage).filter(u => Number.isFinite(u?.inputTokens) && Number.isFinite(u?.outputTokens))
  const counts: Usage = { messages: replies.length, missing: replies.length - measured.length }
  if (counts.missing) return counts
  const input = measured.reduce((n, u) => n + u!.inputTokens!, 0)
  const output = measured.reduce((n, u) => n + u!.outputTokens!, 0)
  const cacheRead = measured.reduce((n, u) => n + (u!.cacheReadTokens ?? 0), 0)
  return { ...counts, input, output, cacheRead, total: input + output }
}

export function sumUsage(parts: Usage[]): Usage {
  const messages = parts.reduce((n, u) => n + u.messages, 0)
  const missing = parts.reduce((n, u) => n + u.missing, 0)
  if (parts.some(u => u.total === undefined)) return { messages, missing }
  const input = parts.reduce((n, u) => n + u.input!, 0)
  const output = parts.reduce((n, u) => n + u.output!, 0)
  return { messages, missing, input, output, cacheRead: parts.reduce((n, u) => n + u.cacheRead!, 0), total: input + output }
}
