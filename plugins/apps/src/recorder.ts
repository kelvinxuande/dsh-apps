/**
 * The run recorder: a host-side listener that keeps a run record (runs.ts) for every
 * session running in Apps Agent. It watches dsh's own session events, so a record
 * exists even when the model never calls an Apps Agent tool.
 */
import { patchFiles, type RunRecord } from './runs.js'
import { READERS, bodyWords } from './plan.js'
import { addressExamples } from './requests.js'

/** The session event fields the recorder reads (dsh session log v4). */
export interface SessionEvent {
  type: string
  time?: number
  data?: Record<string, unknown>
}

/** Tools whose arguments are kept in the record: they decide what was built and installed (the shell included: a command can install), and what was read before the plan (a brief's sources, plan.ts; the skills loaded, stages.ts). The record is written redacted (runs.ts writeJson). */
const KEEP_ARGS = /^(apps_|plugin_manager$|plugin_market$|write$|edit$|apply_patch$|bash$|pwsh$|read$|read_image$|web_fetch$|web_search$|skill$)/
const MAX_ARG_CHARS = 2000

function parseArgs(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** Trim long string values (file contents) so the record stays small. */
function shorten(value: unknown): unknown {
  if (typeof value === 'string') return value.length > MAX_ARG_CHARS ? `${value.slice(0, MAX_ARG_CHARS)}… [${value.length} chars]` : value
  if (Array.isArray(value)) return value.map(shorten)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shorten(v)]))
  return value
}

/** Fold one session event into a run record. Pure apart from mutating `record`. */
export function applyEvent(record: RunRecord, event: SessionEvent): void {
  const at = new Date(event.time ?? Date.now()).toISOString()
  const data = event.data ?? {}
  switch (event.type) {
    case 'request/header': {
      const config = (data.header as { config?: { provider?: string; model?: string } } | undefined)?.config
      if (config) record.model = { provider: config.provider, model: config.model }
      break
    }
    case 'tool/call': {
      const tool = String(data.name ?? '')
      const args = parseArgs(data.arguments) as Record<string, unknown> | undefined
      const use: RunRecord['tools'][number] & { callId?: string } = { at, tool }
      // A patch is cut like any long text, so the files it names are kept beside it.
      const patched = tool === 'apply_patch' ? patchFiles(args?.input ?? args?.patch) : []
      if (KEEP_ARGS.test(tool)) use.args = patched.length ? { ...(shorten(args) as object), files: patched } : shorten(args)
      use.callId = String(data.callId ?? '')
      record.tools.push(use)
      for (const p of [args?.path, args?.file_path, args?.filePath, ...patched]) {
        if ((tool === 'write' || tool === 'edit' || tool === 'apply_patch') && typeof p === 'string' && !record.files.includes(p)) record.files.push(p)
      }
      if (tool === 'plugin_manager') {
        const action = String(args?.action ?? '')
        if (/install|remove|uninstall/.test(action)) {
          record.installs.push({ at, action, target: typeof args?.target === 'string' ? args.target : typeof args?.name === 'string' ? args.name : undefined })
        }
      }
      break
    }
    case 'tool/result': {
      const message = data.message as { toolCallId?: string; isError?: boolean } | undefined
      const callId = message?.toolCallId
      if (!callId) break
      const use = [...record.tools].reverse().find(t => (t as { callId?: string }).callId === callId)
      if (use && message?.isError) use.isError = true
      // A page read is measured: one that came back as menus alone is not a source (plan.ts).
      if (use && !message?.isError && READERS.includes(use.tool)) {
        const content = (message as { content?: unknown } | undefined)?.content
        const text = Array.isArray(content) ? content.map(c => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('\n') : typeof content === 'string' ? content : ''
        use.words = bodyWords(text)
        const inAddress = addressExamples(text)
        if (inAddress.length) use.inAddress = inAddress
      }
      if (use?.tool === 'plugin_manager' && message?.isError) {
        const install = [...record.installs].reverse().find(i => i.at === use.at)
        if (install) install.isError = true
      }
      break
    }
    case 'compaction/summary':
    case 'assistant/message': {
      // What each model reply cost, with its time, so that a stage of the build has a cost (stages.ts).
      const u = data.usage as { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number } | undefined
      if (u) (record.usage ??= []).push({ at, ...(event.type === 'compaction/summary' ? { summary: true } : {}), input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, ...(u.cacheReadTokens ? { cacheRead: u.cacheReadTokens } : {}) })
      break
    }
    case 'user/message': {
      // Only what the user typed: dsh also files tool-made and system-made text as user messages.
      if ((data.source as { kind?: string } | undefined)?.kind !== 'user') break
      const content = data.content
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map(c => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('\n') : ''
      // The request in the user's own words, for the plan's examples to quote and to be checked against.
      const asked = record.asked ?? []
      const room = ASKED_LIMIT - asked.reduce((n, t) => n + t.length, 0)
      if (text.trim() && room > 0) record.asked = [...asked, text.trim().slice(0, room)]
      const named = new Set(record.named ?? [])
      for (const n of namedIn(text)) if (named.size < NAMED_LIMIT) named.add(n)
      if (named.size) record.named = [...named]
      break
    }
    case 'turn/end':
      record.turns += 1
      ;(record.turnEnds ??= []).push(at)
      break
  }
}

/** The most characters of the user's own messages a run record keeps. */
const ASKED_LIMIT = 20_000

/** The event types the recorder acts on; anything else is skipped without touching disk. */
export const RECORDED = new Set(['request/header', 'tool/call', 'tool/result', 'assistant/message', 'user/message', 'turn/end', 'compaction/summary'])

const NAMED_LIMIT = 2000
/**
 * The words of a message that could name a package or an address: a package name with or without a scope, an
 * `npm:` or `github:` spec, a web or git address. Lower case, with the punctuation a sentence puts around a word taken off.
 */
export function namedIn(text: string): string[] {
  const out = new Set<string>()
  for (const raw of text.split(/[\s<>()\[\]{}"'`,;]+/)) {
    const word = raw.replace(/[.:!?]+$/, '').toLowerCase()
    if (/^(?:(?:npm|github|gitlab|bitbucket):)?(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)?(?:@[a-z0-9._^~<>=*-]+)?$/.test(word) || /^(?:git\+)?(?:https?|ssh|git):\/\/\S+$/.test(word)) out.add(word)
  }
  return [...out]
}
