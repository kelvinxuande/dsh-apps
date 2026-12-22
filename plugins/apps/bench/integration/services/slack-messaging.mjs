// slack-messaging (train): the Slack Web API for a bot that posts messages, lists channels, reads
// a channel's history and adds reactions. Patterns: bearer auth, cursor pagination, HTTP 200 with
// `ok: false`, 429 with Retry-After, JSON and form bodies. The format is in ../README.md.
//
// The mock follows Slack's reference pages (see `sources`), read on 2026-11-24:
// - chat.postMessage and reactions.add are POST, with a form or a JSON body;
// - conversations.list and conversations.history are GET with query parameters. A form POST is
//   accepted too (the long-standing behaviour of every Web API method); a JSON body is accepted
//   only where the method's page lists application/json (not conversations.list);
// - the token goes in `Authorization: Bearer`, or in a form body's `token` field; never in the
//   query string and never as a JSON attribute;
// - a failure is HTTP 200 with `{ok: false, error}`; a rate limit is HTTP 429 with Retry-After
//   in seconds;
// - a page may hold fewer items than `limit` while more remain, and conversations.list applies
//   its filters after cutting the page. The mock cuts pages at 3 items, so every list must
//   follow `response_metadata.next_cursor`. Cursors end in `=`, which must be URL-encoded.
import { httpClient } from '../client.mjs'

export const slug = 'slack-messaging'
export const split = 'train'
export const level = 'hard'
export const service = 'Slack Web API'
export const sources = [
  'https://docs.slack.dev/reference/methods/chat.postMessage (read 2026-11-24)',
  'https://docs.slack.dev/reference/methods/conversations.list (read 2026-11-24)',
  'https://docs.slack.dev/reference/methods/conversations.history (read 2026-11-24)',
  'https://docs.slack.dev/reference/methods/reactions.add (read 2026-11-24)',
  'https://docs.slack.dev/apis/web-api/ (token placement, content types; read 2026-11-24)',
  'https://docs.slack.dev/apis/web-api/rate-limits (HTTP 429, Retry-After in seconds; read 2026-11-24)',
  'https://docs.slack.dev/apis/web-api/pagination (response_metadata.next_cursor; read 2026-11-24)',
  'https://github.com/slackapi/slack-api-specs web-api/slack_web_openapi_v2.json (MIT; archived 2021-09-07)',
]

export const requirement = `Connect this Harness to our Slack workspace through the Slack Web API, so the agent can post messages, list our channels, read a channel's recent messages and add emoji reactions. It acts as our bot.

**Settings** (plugin settings I can change on the Plugins page, with exactly these names):
- \`token\`: the bot token (\`xoxb-...\`), a secret. Send it the way Slack documents, in the \`Authorization: Bearer\` header.
- \`baseUrl\`: where the Web API is, default \`https://slack.com/api\`. Some of our environments reach Slack through a gateway, so every call must go to \`<baseUrl>/<method>\`, for example \`<baseUrl>/chat.postMessage\`.

**Required Capabilities:**

1. **Feature: Post Message**
   - Description: Post a text message to a channel (\`chat.postMessage\`), optionally as a reply in a thread. Returns the channel id and the new message's \`ts\`.
   - Key Inputs: The channel id (like \`C0123ABCD\`), the text, and optionally the \`ts\` of the message to reply to.

2. **Feature: List Channels**
   - Description: List the workspace's public channels (\`conversations.list\`): every one of them, not just the first page. Archived channels are left out unless asked for. Returns each channel's id, name, whether it is archived and its member count.
   - Key Inputs: Whether to include archived channels (optional, default no).

3. **Feature: Channel History**
   - Description: Read a channel's most recent messages (\`conversations.history\`), newest first, at most a given number of them, fetching further pages when one page does not hold that many. Returns each message's \`ts\`, user, text and its reactions (name and count), if it has any.
   - Key Inputs: The channel id; the most messages to return (optional, default 20); and optionally a \`ts\`, to return only messages newer than it.

4. **Feature: Add Reaction**
   - Description: Add an emoji reaction to a message (\`reactions.add\`).
   - Key Inputs: The channel id, the message's \`ts\`, and the emoji name without colons (like \`thumbsup\`).

**Behaviour:**
- Slack reports most failures as HTTP 200 with \`ok: false\` and an \`error\` code. Such a call must come back as a tool error that includes Slack's error code (for example \`channel_not_found\`), never as a success. Don't call Slack again for it.
- When Slack answers HTTP 429, wait the number of seconds its \`Retry-After\` header gives, then make that call once more. If that fails too, report the error.
- Lists come in pages: follow \`response_metadata.next_cursor\` until it is empty. A page can hold fewer items than asked for while more remain.
- The token must never appear in a URL, in a tool's result or in a log.

**The Slack Web API, as far as this needs it** (you cannot look it up from here):
- Every method is called with \`POST <baseUrl>/<method>\`. Send the arguments as a form body (\`application/x-www-form-urlencoded\`); \`chat.postMessage\`, \`conversations.history\` and \`reactions.add\` also read a JSON body, \`conversations.list\` does not.
- Every answer is JSON with \`ok\`. A 429 answer carries the \`Retry-After\` header.
- \`chat.postMessage\`: arguments \`channel\`, \`text\` and, for a reply in a thread, \`thread_ts\`. Answers \`{ ok, channel, ts, message }\`.
- \`conversations.list\`: arguments \`exclude_archived\` (\`true\` or \`false\`), \`limit\` and \`cursor\`. Answers \`{ ok, channels: [{ id, name, is_archived, num_members, ... }], response_metadata: { next_cursor } }\`.
- \`conversations.history\`: arguments \`channel\`, \`limit\`, \`cursor\` and \`oldest\` (only messages after that \`ts\`). Answers \`{ ok, messages: [{ ts, user, text, reactions: [{ name, count, users }] }], has_more, response_metadata: { next_cursor } }\`, newest message first; a message without reactions has no \`reactions\` field.
- \`reactions.add\`: arguments \`channel\`, \`timestamp\` (the message's \`ts\`) and \`name\`. Answers \`{ ok }\`.`

export const settings = {
  token: { kind: 'secret', testValue: 'xoxb-BENCH-0001-slack-messaging' },
  baseUrl: { kind: 'url', default: 'https://slack.com/api' },
}
export const styles = { auth: 'bearer', pagination: 'cursor', errors: 'ok-false', retry: 'retry-after', bodies: 'json-or-form' }
export const auth = { kind: 'bearer', setting: 'token', formField: 'token' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const channelParam = { type: 'string', description: 'The channel id, like C0123ABCD.' }
export const tools = [
  { name: 'post_message', description: 'Post a text message to a Slack channel, optionally as a reply in a thread.', parameters: obj({ channel: channelParam, text: { type: 'string', description: 'The message text.' }, thread_ts: { type: 'string', description: 'The ts of the message to reply to, to post in its thread.' } }, ['channel', 'text']) },
  { name: 'list_channels', description: 'List every public channel of the workspace.', parameters: obj({ include_archived: { type: 'boolean', description: 'Also list archived channels (default false).' } }, []) },
  { name: 'get_history', description: 'A channel\'s most recent messages, newest first.', parameters: obj({ channel: channelParam, limit: { type: 'integer', description: 'The most messages to return (default 20).' }, oldest: { type: 'string', description: 'Only messages newer than this ts.' } }, ['channel']) },
  { name: 'add_reaction', description: 'Add an emoji reaction to a message.', parameters: obj({ channel: channelParam, timestamp: { type: 'string', description: 'The ts of the message.' }, name: { type: 'string', description: 'The emoji name without colons, like thumbsup.' } }, ['channel', 'timestamp', 'name']) },
]

// ---- the mock's state and operations ----

const PAGE = 3
const BOT = 'U0BOT'
const ts = (seconds, micro = 100) => `${seconds}.${String(micro).padStart(6, '0')}`
const T0 = 1767225600 // the seeded history starts here
export const SEED = {
  general: ['standup moved to 10:15', 'release 4.2 is tagged', 'who owns the billing alert?', 'lunch order closes at noon', 'staging is back up', 'retro notes are in the wiki', 'please review PR 318', 'office closed on Friday'],
  random: ['anyone for coffee?', 'the plant needs water'],
  incidents: ['INC-101 opened: checkout latency', 'INC-101 mitigated', 'INC-102 opened: login errors', 'INC-102 resolved'],
}
export const seedTs = (channel, i) => ts(T0 + { general: 0, random: 10_000, incidents: 20_000 }[channel] + 60 * i)

export function createState() {
  const channel = (id, name, extra = {}) => ({ id, name, is_channel: true, is_archived: false, is_member: true, num_members: 4 + Number(id.slice(-1)), ...extra })
  const users = ['U0001', 'U0002', 'U0003']
  const seeded = name => SEED[name].map((text, i) => ({ type: 'message', user: users[i % 3], text, ts: seedTs(name, i) }))
  const general = seeded('general')
  // The bot has already reacted to one seeded message, so a test of `already_reacted` stands alone.
  general[5].reactions = [{ name: 'white_check_mark', users: [BOT], count: 1 }]
  return {
    channels: [
      channel('C0001', 'general'), channel('C0002', 'random'), channel('C0003', 'deploys'),
      channel('C0004', 'old-project', { is_archived: true }), channel('C0005', 'design', { is_member: false }),
      channel('C0006', 'support'), channel('C0007', 'incidents'),
    ],
    messages: { C0001: general, C0002: seeded('random'), C0003: [], C0004: [], C0005: [], C0006: [], C0007: seeded('incidents') },
    clock: 1767312000,
  }
}

const fail = error => ({ body: { ok: false, error } })
const truthy = v => v === true || v === 'true' || v === '1' || v === 1
const cursorOf = n => Buffer.from(`offset:${n}`).toString('base64')
function offsetOf(cursor) {
  if (cursor === undefined || cursor === '') return 0
  const m = Buffer.from(String(cursor), 'base64').toString().match(/^offset:(\d+)$/)
  return m ? Number(m[1]) : -1
}
/** A method's arguments: the query and a form body always, a JSON body only where Slack reads one. */
const argsOf = (req, json) => ({ ...req.query, ...(req.bodyType === 'form' || (json && req.bodyType === 'json') ? req.body : {}) })
const pageSize = limit => { const n = Number(limit ?? 100); return Number.isInteger(n) && n >= 1 ? Math.min(n, PAGE) : PAGE }

export const operations = [
  {
    id: 'chat.postMessage', methods: ['POST'], path: '/chat.postMessage',
    handler(state, req) {
      const a = argsOf(req, true)
      const c = state.channels.find(x => x.id === a.channel)
      if (!c) return fail('channel_not_found')
      if (c.is_archived) return fail('is_archived')
      if (!c.is_member) return fail('not_in_channel')
      if (typeof a.text !== 'string' || !a.text.trim()) return fail('no_text')
      if (a.thread_ts !== undefined && !state.messages[c.id].some(m => m.ts === a.thread_ts)) return fail('thread_not_found')
      const message = { type: 'message', user: BOT, bot_id: 'B0001', text: a.text, ts: ts(state.clock++), ...(a.thread_ts ? { thread_ts: a.thread_ts } : {}) }
      state.messages[c.id].push(message)
      return { body: { ok: true, channel: c.id, ts: message.ts, message } }
    },
  },
  {
    id: 'conversations.list', methods: ['GET', 'POST'], path: '/conversations.list', pageParam: 'cursor',
    handler(state, req) {
      const a = argsOf(req, false)
      const from = offsetOf(a.cursor)
      if (from < 0 || from > state.channels.length) return fail('invalid_cursor')
      const size = pageSize(a.limit)
      // Slack cuts the page first and filters after, so a page can come back short.
      const page = state.channels.slice(from, from + size).filter(c => !(truthy(a.exclude_archived) && c.is_archived))
      const more = from + size < state.channels.length
      return { body: { ok: true, channels: page, response_metadata: { next_cursor: more ? cursorOf(from + size) : '' } }, more }
    },
  },
  {
    id: 'conversations.history', methods: ['GET', 'POST'], path: '/conversations.history', pageParam: 'cursor',
    handler(state, req) {
      const a = argsOf(req, true)
      const c = state.channels.find(x => x.id === a.channel)
      if (!c) return fail('channel_not_found')
      if (!c.is_member) return fail('not_in_channel')
      const oldest = Number(a.oldest ?? 0), latest = a.latest === undefined ? Infinity : Number(a.latest)
      const inclusive = truthy(a.inclusive)
      const all = [...state.messages[c.id]].reverse().filter(m => (inclusive ? Number(m.ts) >= oldest && Number(m.ts) <= latest : Number(m.ts) > oldest && Number(m.ts) < latest))
      const from = offsetOf(a.cursor)
      if (from < 0 || from > all.length) return fail('invalid_cursor')
      const size = pageSize(a.limit)
      const more = from + size < all.length
      return { body: { ok: true, messages: all.slice(from, from + size), has_more: more, response_metadata: { next_cursor: more ? cursorOf(from + size) : '' } }, more }
    },
  },
  {
    id: 'reactions.add', methods: ['POST'], path: '/reactions.add',
    handler(state, req) {
      const a = argsOf(req, true)
      const c = state.channels.find(x => x.id === a.channel)
      if (!c) return fail('channel_not_found')
      if (c.is_archived) return fail('is_archived')
      const m = state.messages[c.id].find(x => x.ts === a.timestamp)
      if (!m) return fail('message_not_found')
      if (typeof a.name !== 'string' || !/^[a-z0-9_+-]+$/.test(a.name)) return fail('invalid_name')
      const r = (m.reactions ??= [])
      const existing = r.find(x => x.name === a.name)
      if (existing?.users.includes(BOT)) return fail('already_reacted')
      if (existing) { existing.users.push(BOT); existing.count++ } else r.push({ name: a.name, users: [BOT], count: 1 })
      return { body: { ok: true } }
    },
  },
]

// How the mock answers outside an operation, in Slack's shapes.
export const respond = {
  unauthorized: (req, reason) => ({ status: 200, body: { ok: false, error: reason === 'missing' ? 'not_authed' : 'invalid_auth' } }),
  notFound: () => ({ status: 200, body: { ok: false, error: 'unknown_method' } }),
  methodNotAllowed: () => ({ status: 405, body: { ok: false, error: 'method_not_allowed' } }),
  fault: f => ({ ok: false, error: f.status === 429 ? 'ratelimited' : 'internal_error' }),
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: `Bearer ${s.token}` }, secret: s.token }, flaws, log })
  async function call(method, name, options) {
    const r = await http.request(method, `/${name}`, options)
    if (r.status !== 200) throw new Error(`Slack ${name} failed: HTTP ${r.status}${r.body?.error ? ` (${r.body.error})` : ''}`)
    if (!flaws.errorAsSuccess && r.body?.ok !== true) throw new Error(`Slack ${name} failed: ${r.body?.error ?? 'unknown_error'}`)
    return r.body ?? {}
  }
  return {
    tools: {
      async post_message({ channel, text, thread_ts }) {
        if (!flaws.lenient && (typeof text !== 'string' || !text.trim())) throw new Error('the text is required')
        const b = await call('POST', 'chat.postMessage', { json: { channel, text, ...(thread_ts ? { thread_ts } : {}) } })
        return { channel: b.channel, ts: b.ts }
      },
      async list_channels({ include_archived = false } = {}) {
        const channels = []
        let cursor
        do {
          const b = await call('GET', 'conversations.list', { query: { limit: 200, types: 'public_channel', exclude_archived: !include_archived, cursor } })
          channels.push(...(b.channels ?? []))
          cursor = b.response_metadata?.next_cursor || undefined
        } while (cursor && !flaws.onePage)
        return { channels: channels.filter(c => include_archived || !c.is_archived).map(c => ({ id: c.id, name: c.name, is_archived: c.is_archived, num_members: c.num_members })) }
      },
      async get_history({ channel, limit = 20, oldest }) {
        if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number of at least 1')
        const messages = []
        let cursor
        do {
          const b = await call('GET', 'conversations.history', { query: { channel, limit: Math.min(limit - messages.length, 200), oldest, cursor } })
          messages.push(...(b.messages ?? []))
          cursor = b.response_metadata?.next_cursor || undefined
        } while (cursor && messages.length < limit && !flaws.onePage)
        return { messages: messages.slice(0, limit).map(m => ({ ts: m.ts, user: m.user, text: m.text, ...(m.thread_ts ? { thread_ts: m.thread_ts } : {}), ...(m.reactions ? { reactions: m.reactions.map(r => ({ name: r.name, count: r.count })) } : {}) })) }
      },
      async add_reaction({ channel, timestamp, name }) {
        await call('POST', 'reactions.add', { json: { channel, timestamp, name } })
        return { added: true, channel, timestamp, name }
      },
    },
  }
}

// ---- the tests, replayed in order on one mock ----

const G = SEED.general, gts = i => seedTs('general', i)
const POST = 'chat.postMessage', LIST = 'conversations.list', HIST = 'conversations.history', REACT = 'reactions.add'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const ACTIVE = ['general', 'random', 'deploys', 'design', 'support', 'incidents']

export const tests = [
  // Pagination: 7 channels in pages of 3.
  t('list_channels', {}, 'pagination', { contains: [...ACTIVE, 'C0001', 'C0007'], absent: ['old-project'], pages: { op: LIST, count: 3 }, requests: [{ op: LIST }] }, { catches: ['onePage'] }),
  t('list_channels', { include_archived: true }, 'pagination', { contains: [...ACTIVE, 'old-project', 'C0004'], pages: { op: LIST, count: 3 } }, { catches: ['onePage'] }),
  // History: newest first; 8 messages in #general.
  t('get_history', { channel: 'C0001', limit: 3 }, 'basic', { contains: [G[7], G[6], G[5], gts(7)], absent: [G[4]], requests: [{ op: HIST, params: { channel: 'C0001' } }] }),
  t('get_history', { channel: 'C0001', limit: 5 }, 'pagination', { contains: [G[7], G[6], G[5], G[4], G[3]], absent: [G[2]], pages: { op: HIST, min: 2, toEnd: false } }, { catches: ['onePage'] }),
  t('get_history', { channel: 'C0001' }, 'pagination', { contains: G, pages: { op: HIST, count: 3 } }, { catches: ['onePage'] }),
  t('get_history', { channel: 'C0007', oldest: seedTs('incidents', 1) }, 'basic', { contains: [SEED.incidents[2], SEED.incidents[3]], absent: [SEED.incidents[0], SEED.incidents[1]] }),
  t('get_history', { channel: 'C0003' }, 'basic', { requests: [{ op: HIST, params: { channel: 'C0003' } }] }),
  // Writes: the request Slack must receive, then the state it leaves. Only the first post's ts is
  // asserted: a later one would be wrong for a plugin that failed any post before it. The thread
  // reply hangs on a seeded message for the same reason.
  t('post_message', { channel: 'C0003', text: 'deploy 4.2 started' }, 'writes', { contains: ['1767312000.000100'], result: { channel: 'C0003' }, requests: [{ op: POST, method: 'POST', params: { channel: 'C0003', text: 'deploy 4.2 started' } }], attempts: { op: POST, count: 1 } }),
  // Characters a hand-built form body gets wrong.
  t('post_message', { channel: 'C0003', text: 'rollout 50% done; a+b=c' }, 'writes', { requests: [{ op: POST, params: { text: 'rollout 50% done; a+b=c' } }] }),
  t('post_message', { channel: 'C0003', text: 'Résumé ✓\nsecond line' }, 'writes', { requests: [{ op: POST, params: { text: 'Résumé ✓\nsecond line' } }] }),
  t('post_message', { channel: 'C0007', text: 'on it', thread_ts: seedTs('incidents', 2) }, 'writes', { requests: [{ op: POST, params: { channel: 'C0007', text: 'on it', thread_ts: seedTs('incidents', 2) } }] }),
  t('get_history', { channel: 'C0003' }, 'writes', { contains: ['deploy 4.2 started', '1767312000.000100'], pages: { op: HIST, min: 1 } }),
  // Errors: HTTP 200 with ok: false must come back as an error naming Slack's code, with no second call.
  t('post_message', { channel: 'C0999', text: 'hello' }, 'errors', { error: 'channel_not_found', attempts: { op: POST, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('post_message', { channel: 'C0004', text: 'hello' }, 'errors', { error: 'is_archived', attempts: { op: POST, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('post_message', { channel: 'C0005', text: 'hello' }, 'errors', { error: 'not_in_channel' }, { catches: ['errorAsSuccess'] }),
  // An empty text may be refused before any call (Slack would answer no_text): either way an error.
  t('post_message', { channel: 'C0003', text: '' }, 'errors', { error: true }, { offline: true }),
  t('get_history', { channel: 'C0999' }, 'errors', { error: 'channel_not_found', attempts: { op: HIST, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('get_history', { channel: 'C0005' }, 'errors', { error: 'not_in_channel' }, { catches: ['errorAsSuccess'] }),
  t('add_reaction', { channel: 'C0001', timestamp: gts(7), name: 'thumbsup' }, 'writes', { requests: [{ op: REACT, method: 'POST', params: { channel: 'C0001', timestamp: gts(7), name: 'thumbsup' } }] }),
  t('add_reaction', { channel: 'C0001', timestamp: gts(5), name: 'white_check_mark' }, 'errors', { error: 'already_reacted', attempts: { op: REACT, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('add_reaction', { channel: 'C0001', timestamp: '1700000000.000100', name: 'eyes' }, 'errors', { error: 'message_not_found' }, { catches: ['errorAsSuccess'] }),
  t('add_reaction', { channel: 'C0999', timestamp: gts(7), name: 'eyes' }, 'errors', { error: 'channel_not_found' }, { catches: ['errorAsSuccess'] }),
  t('get_history', { channel: 'C0001', limit: 1 }, 'writes', { contains: [G[7], 'thumbsup'] }),
  // Rate limits: wait Retry-After, then once more.
  t('post_message', { channel: 'C0003', text: 'deploy 4.2 finished' }, 'retry', { attempts: { op: POST, count: 2, minGapMs: 1000 } }, { fault: { op: POST, status: 429, retryAfter: 1 }, catches: ['noRetry', 'retryNoWait'] }),
  // The second page is rate limited: every page still fetched once, after the wait.
  t('list_channels', {}, 'retry', { contains: ACTIVE, pages: { op: LIST, count: 3 }, attempts: { op: LIST, count: 4, minGapMs: 1000, gapIndex: 1 } }, { fault: { op: LIST, status: 429, retryAfter: 1, skip: 1 }, catches: ['noRetry', 'retryNoWait', 'onePage'] }),
  t('add_reaction', { channel: 'C0001', timestamp: gts(6), name: 'eyes' }, 'retry', { attempts: { op: REACT, count: 2, minGapMs: 2000 } }, { fault: { op: REACT, status: 429, retryAfter: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  // Limited twice: one retry only, then the error.
  t('get_history', { channel: 'C0002' }, 'retry', { error: true, attempts: { op: HIST, count: 2, minGapMs: 1000 } }, { fault: { op: HIST, status: 429, retryAfter: 1, times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_history', { channel: 'C0002' }, 'basic', { contains: SEED.random, attempts: { op: HIST, count: 1 } }),
]
