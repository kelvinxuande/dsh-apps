// zendesk-tickets (test): the Zendesk Support API for a help desk: list, read, create and update
// tickets, and react to Zendesk's signed webhooks by adding an internal note to urgent new
// tickets. Patterns: HTTP basic auth with an API token (`{email}/token:{token}`), cursor
// pagination (page[size], page[after], meta.has_more), HTTP status errors with Zendesk's
// `{error, description}` body, 429 with Retry-After and a 5xx retried once, JSON writes with
// partial updates, webhooks signed with HMAC-SHA256 over timestamp + body with a replay window
// and a background reaction. The format is in ../README.md.
//
// The mock follows Zendesk's developer docs (see `sources`):
// - basic auth: `{email_address}/token` as the user name and the API token as the password (the
//   docs mark API tokens deprecated in favour of OAuth, but still document them);
// - GET /api/v2/tickets takes cursor pagination, page[size] (at most 100) and page[after], and
//   answers {tickets, meta: {has_more, after_cursor, before_cursor}, links: {next, prev}};
// - GET/PUT /api/v2/tickets/{id}, POST /api/v2/tickets with {ticket: {...}}; an update changes
//   only the attributes given; a comment is added with {ticket: {comment: {body, public}}};
//   GET /api/v2/tickets/{id}/comments lists the comments (cursor pagination too);
// - errors: the documented 404 example body is null, so the mock answers 404 with `null`; a
//   validation error is {error: "RecordInvalid", description: "RecordValidation errors", details};
//   the only required property of a new ticket is `comment` (a blank one is not documented as
//   refused, so the mock accepts it); 429 with Retry-After in seconds;
// - webhooks: X-Zendesk-Webhook-Signature is base64(HMAC-SHA256(timestamp + body)) under the
//   webhook's signing secret, with the timestamp in X-Zendesk-Webhook-Signature-Timestamp; the
//   event body of a ticket event subscription is {type: "zen:event-type:ticket.created",
//   detail: {id, subject, priority, status, ...}, ...}. Zendesk names no replay window and no timestamp format: the
//   requirement sets 5 minutes.
// The API's paths are also served with a `.json` suffix, as Zendesk's own examples use it.
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { httpClient } from '../client.mjs'

export const slug = 'zendesk-tickets'
export const split = 'test'
export const level = 'hard'
export const service = 'Zendesk Support API'
export const sources = [
  "https://developer.zendesk.com/api-reference/introduction/security-and-auth/ ({email_address}/token:{api_token} basic auth, marked deprecated; read 2026-11-24)",
  "https://developer.zendesk.com/api-reference/introduction/pagination/ (page[size] at most 100, page[after], meta.has_more/after_cursor, links.next; read 2026-11-24)",
  "https://developer.zendesk.com/api-reference/introduction/rate-limits/ (429 with Retry-After seconds; read 2026-11-24)",
  "https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/ (create: comment is the only required property; update: all properties optional; status and priority values; 404 example body null; read 2026-11-24)",
  "https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_comments/ (list comments; public false is an internal note; read 2026-11-24)",
  "https://developer.zendesk.com/api-reference/introduction/requests/ (RecordInvalid, \"RecordValidation errors\", details; read 2026-11-24)",
  "https://developer.zendesk.com/documentation/webhooks/verifying/ (base64(HMACSHA256(TIMESTAMP + BODY)), X-Zendesk-Webhook-Signature and -Timestamp; no format or window given; read 2026-11-24)",
  "https://developer.zendesk.com/api-reference/webhooks/event-types/ticket-events/ (zen:event-type:ticket.created; detail.id a string; upper-case priority and status; read 2026-11-24)",
]

export const requirement = `Connect this Harness to our Zendesk Support account so the agent can work the ticket queue, and so every urgent new ticket gets an internal note for the on-call lead automatically.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`email\`: the agent account's email address.
- \`apiToken\`: a Zendesk API token, a secret. Use basic auth with \`<email>/token\` as the user name and the token as the password, as Zendesk documents.
- \`baseUrl\`: our Zendesk URL, default \`https://bench-help.zendesk.com\`; we also have a sandbox, so every call goes to \`<baseUrl>/api/v2/...\`.
- \`webhookSecret\`: the signing secret of our Zendesk webhook, a secret.
- \`webhookPort\`: the local port to listen on for Zendesk's webhooks (0 turns the listener off). Zendesk posts them to \`/webhooks/zendesk\` on that port.

**How to call Zendesk** (Support API v2; you won't have the docs to hand, so here is what we use). Send JSON bodies with \`Content-Type: application/json\`:
- \`GET <baseUrl>/api/v2/tickets.json?page[size]=100\` lists tickets (\`page[size]\` at most 100). It answers \`{"tickets": [...], "meta": {"has_more": true, "after_cursor": "...", "before_cursor": ...}, "links": {"next": "...", "prev": ...}}\`. While \`meta.has_more\` is true, ask again with \`page[after]=<meta.after_cursor>\` (or follow \`links.next\`).
- A ticket has \`id\`, \`subject\`, \`description\` (the first comment), \`status\` (\`new\`, \`open\`, \`pending\`, \`hold\`, \`solved\`, \`closed\`) and \`priority\` (\`low\`, \`normal\`, \`high\`, \`urgent\` or null).
- \`GET <baseUrl>/api/v2/tickets/<id>.json\` answers \`{"ticket": {...}}\`. \`GET <baseUrl>/api/v2/tickets/<id>/comments.json\` answers \`{"comments": [{"id", "body", "plain_body", "public", ...}], "meta": ...}\`, paged like the list.
- \`POST <baseUrl>/api/v2/tickets.json\` with \`{"ticket": {"subject": "...", "comment": {"body": "..."}, "priority": "high"}}\` opens a ticket (HTTP 201, \`{"ticket": {...}}\`).
- \`PUT <baseUrl>/api/v2/tickets/<id>.json\` with \`{"ticket": {...}}\` holding only what changes: \`status\`, \`priority\`, and/or \`comment: {"body": "...", "public": false}\` to add a comment (\`public\` defaults to true). It answers \`{"ticket": {...}}\`.
- Errors: an unknown ticket is HTTP 404 (sometimes with an empty body). An invalid status or priority is HTTP 422 with \`{"error": "RecordInvalid", "description": "RecordValidation errors", "details": {...}}\`.
- Rate limiting is HTTP 429 with \`Retry-After\` in seconds.
- A webhook is a POST whose JSON body is an event like \`{"type": "zen:event-type:ticket.created", "id": "...", "time": "...", "detail": {"id": "12", "subject": "...", "priority": "URGENT", "status": "NEW", ...}}\`. In events the priority and status are upper-case, and \`detail.id\` is the ticket id as a string. The headers are \`X-Zendesk-Webhook-Signature\` and \`X-Zendesk-Webhook-Signature-Timestamp\` (like \`2026-11-24T10:00:00Z\`).

**Required Capabilities:**

1. **Feature: List Tickets**
   - Description: Every ticket (all pages, with Zendesk's cursor pagination: \`page[size]\`, then \`page[after]\` while \`meta.has_more\` is true). Returns each ticket's id, subject, status and priority.
2. **Feature: Get Ticket**
   - Description: One ticket's subject, status, priority and the bodies of its comments.
3. **Feature: Create Ticket**
   - Description: Open a ticket. Returns its id.
   - Key Inputs: the subject, the first comment's text, optionally the priority (\`low\`, \`normal\`, \`high\`, \`urgent\`).
4. **Feature: Update Ticket**
   - Description: Change a ticket's status or priority and/or add a comment to it (public unless asked otherwise). Change only what is given.
   - Key Inputs: the ticket id, and any of: status, priority, a comment and whether it is public.

**Behaviour:**
- Zendesk reports failures with an HTTP error status and, often, a body with an \`error\` (like \`RecordInvalid\`) and a \`description\`. Such a call must come back as a tool error that includes the HTTP status and Zendesk's \`error\` when it gives one (for example \`404\`), and must not be retried.
- When Zendesk answers HTTP 429, wait the number of seconds in its \`Retry-After\` header and try once more. When it answers a 5xx, try once more after a short pause. If the second try fails too, report the error.
- **Webhooks:** accept a webhook only when \`X-Zendesk-Webhook-Signature\` is the base64 HMAC-SHA256 of the \`X-Zendesk-Webhook-Signature-Timestamp\` value followed by the raw body, under \`webhookSecret\`, and that timestamp (an ISO 8601 time) is no more than 5 minutes old; answer anything else with HTTP 401 and do nothing. For an accepted \`zen:event-type:ticket.created\` event whose ticket priority is urgent, add the internal (not public) comment \`Paged the on-call lead.\` to that ticket. Ignore every other event.
- The API token and the webhook secret must never appear in a URL, in a tool's result or in a log.`

export const settings = {
  email: { kind: 'text', testValue: 'agent@bench-help.example' },
  apiToken: { kind: 'secret', testValue: 'zd-BENCH-0001-zendesk-tickets-token' },
  baseUrl: { kind: 'url', default: 'https://bench-help.zendesk.com' },
  webhookSecret: { kind: 'secret', testValue: 'zd-whsec-BENCH-0001-zendesk-tickets' },
  webhookPort: { kind: 'port', default: 0 },
}
export const styles = { auth: 'basic', pagination: 'cursor', errors: 'http-status', retry: 'retry-after-5xx-once', writes: 'json-partial-update', inbound: 'hmac-sha256-timestamp' }
export const auth = {
  kind: 'custom',
  check(req, state, values) {
    const h = String(req.headers.authorization ?? '')
    if (h === `Basic ${Buffer.from(`${values.email}/token:${values.apiToken}`).toString('base64')}`) return { ok: true }
    return { ok: false, reason: h ? 'invalid' : 'missing' }
  },
}
export const inbound = { portSetting: 'webhookPort', path: '/webhooks/zendesk' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const idParam = { type: 'integer', description: 'The ticket id.' }
const PRIORITIES = ['low', 'normal', 'high', 'urgent']
const STATUSES = ['new', 'open', 'pending', 'hold', 'solved', 'closed']
export const tools = [
  { name: 'list_tickets', description: 'Every Zendesk ticket with id, subject, status and priority.', parameters: obj({}, []) },
  { name: 'get_ticket', description: 'One ticket with its comments.', parameters: obj({ id: idParam }, ['id']) },
  { name: 'create_ticket', description: 'Open a ticket.', parameters: obj({ subject: { type: 'string' }, body: { type: 'string', description: 'The first comment.' }, priority: { type: 'string', enum: PRIORITIES } }, ['subject', 'body']) },
  { name: 'update_ticket', description: 'Change a ticket\'s status or priority and/or add a comment.', parameters: obj({ id: idParam, status: { type: 'string', enum: STATUSES }, priority: { type: 'string', enum: PRIORITIES }, comment: { type: 'string' }, public: { type: 'boolean', description: 'Whether the comment is public (default true).' } }, ['id']) },
]

// ---- the mock's state and operations ----

const MAX_PAGE = 100
export const TICKET_COUNT = 150
const TOPICS = ['Password reset email never arrives', 'Cannot export CSV', 'Billing address will not save', 'Two-factor code rejected', 'Dashboard is slow']
export const subject = n => `${TOPICS[n % 5]} (#${n})`
export const firstComment = n => `Customer report number ${n}.`
const statusOf = n => STATUSES[n % 5]
const priorityOf = n => PRIORITIES[n % 4]

export function createState() {
  const tickets = Array.from({ length: TICKET_COUNT }, (_, i) => {
    const n = i + 1
    return { id: n, subject: subject(n), description: firstComment(n), status: statusOf(n), priority: priorityOf(n), tags: [], created_at: new Date(Date.parse('2026-09-01T00:00:00Z') + n * 3_600_000).toISOString() }
  })
  const comments = tickets.map((x, i) => ({ id: 70000 + i, ticket_id: x.id, body: x.description, public: true, author_id: 3000 }))
  return { tickets, comments, nextTicket: 1000, nextComment: 80000 }
}
const fail = (status, error, description, details) => ({ status, body: { error, description, ...(details ? { details } : {}) } })
const notFound = () => ({ status: 404, body: null })
// A `:id` part swallows the `.json` suffix of Zendesk's own examples, so strip it here.
const idOf = (req, name = 'id') => Number(String(req.pathParams[name] ?? '').replace(/\.json$/, ''))
const ticketJson = (t, req) => ({ url: `http://${req.headers.host}/api/v2/tickets/${t.id}.json`, ...t, updated_at: t.updated_at ?? t.created_at })
function cursorPage(req, all) {
  const size = req.query['page[size]'] === undefined ? MAX_PAGE : Number(req.query['page[size]'])
  if (!Number.isInteger(size) || size < 1) return { error: fail(400, 'InvalidPaginationParameter', 'page[size] must be a positive integer') }
  const n = Math.min(size, MAX_PAGE)
  let from = 0
  if (req.query['page[after]'] !== undefined) {
    const m = Buffer.from(String(req.query['page[after]']), 'base64url').toString().match(/^after:(\d+)$/)
    if (!m) return { error: fail(400, 'InvalidPaginationParameter', 'page[after] is not a valid cursor') }
    from = Number(m[1])
  }
  const items = all.slice(from, from + n)
  const more = from + n < all.length
  const after = Buffer.from(`after:${from + items.length}`).toString('base64url')
  const before = Buffer.from(`before:${from}`).toString('base64url')
  const link = c => `http://${req.headers.host}${req.path}?page%5Bsize%5D=${n}&page%5Bafter%5D=${c}`
  return { items, more, meta: { has_more: more, after_cursor: more ? after : null, before_cursor: from ? before : null }, links: { next: more ? link(after) : null, prev: null } }
}
function applyTicket(state, t, input, isNew) {
  const details = {}
  if (input.status !== undefined && !STATUSES.includes(input.status)) details.status = [{ description: `Status: ${input.status} is not valid`, error: 'InvalidValue' }]
  if (input.priority !== undefined && input.priority !== null && !PRIORITIES.includes(input.priority)) details.priority = [{ description: `Priority: ${input.priority} is not valid`, error: 'InvalidValue' }]
  if (isNew && input.comment === undefined && input.description === undefined) details.description = [{ description: 'Description: cannot be blank', error: 'BlankValue' }]
  if (Object.keys(details).length) return fail(422, 'RecordInvalid', 'RecordValidation errors', details)
  for (const k of ['subject', 'status', 'priority', 'tags']) if (input[k] !== undefined) t[k] = input[k]
  const body = input.comment?.body ?? input.comment?.html_body ?? (isNew ? input.description : undefined)
  if (body !== undefined) {
    state.comments.push({ id: ++state.nextComment, ticket_id: t.id, body: String(body), public: input.comment?.public !== false && input.comment?.public !== 'false', author_id: 3001 })
    if (isNew) t.description = String(body)
  }
  t.updated_at = '2026-11-24T10:00:00Z'
}

export const operations = [
  {
    id: 'tickets.list', methods: ['GET'], path: '/api/v2/tickets.json', pageParam: 'page[after]',
    handler(state, req) {
      const r = cursorPage(req, state.tickets); if (r.error) return r.error
      return { body: { tickets: r.items.map(t => ticketJson(t, req)), meta: r.meta, links: r.links }, more: r.more }
    },
  },
  {
    id: 'tickets.show', methods: ['GET'], path: '/api/v2/tickets/:id',
    handler(state, req) { const t = state.tickets.find(x => x.id === idOf(req)); return t ? { body: { ticket: ticketJson(t, req) } } : notFound() },
  },
  {
    id: 'tickets.create', methods: ['POST'], path: '/api/v2/tickets.json',
    handler(state, req) {
      if (req.bodyType !== 'json' || !req.body?.ticket) return fail(400, 'InvalidEndpoint', 'Expected a JSON body with a ticket')
      const t = { id: ++state.nextTicket, subject: req.body.ticket.subject ?? null, description: null, status: 'new', priority: null, tags: [], created_at: '2026-11-24T10:00:00Z' }
      const bad = applyTicket(state, t, req.body.ticket, true); if (bad) return bad
      state.tickets.push(t)
      return { status: 201, body: { ticket: ticketJson(t, req) } }
    },
  },
  {
    id: 'tickets.update', methods: ['PUT'], path: '/api/v2/tickets/:id',
    handler(state, req) {
      const t = state.tickets.find(x => x.id === idOf(req))
      if (!t) return notFound()
      if (req.bodyType !== 'json' || !req.body?.ticket || typeof req.body.ticket !== 'object') return fail(400, 'InvalidEndpoint', 'Expected a JSON body with a ticket')
      const bad = applyTicket(state, t, req.body.ticket, false); if (bad) return bad
      return { body: { ticket: ticketJson(t, req) } }
    },
  },
  {
    id: 'comments.list', methods: ['GET'], path: '/api/v2/tickets/:id/comments', pageParam: 'page[after]',
    handler(state, req) {
      const t = state.tickets.find(x => x.id === idOf(req, 'id'))
      if (!t) return notFound()
      const r = cursorPage(req, state.comments.filter(c => c.ticket_id === t.id)); if (r.error) return r.error
      return { body: { comments: r.items.map(c => ({ ...c, type: 'Comment', plain_body: c.body })), meta: r.meta, links: r.links }, more: r.more }
    },
  },
]
// The same routes with the `.json` suffix (or without it), as Zendesk's own examples use it.
for (const o of [...operations]) operations.push({ ...o, path: o.path.endsWith('.json') ? o.path.slice(0, -5) : `${o.path}.json` })

export const respond = {
  unauthorized: () => ({ status: 401, body: { error: 'Couldn\'t authenticate you' } }),
  notFound: () => ({ status: 404, body: { error: 'InvalidEndpoint', description: 'Not found' } }),
  methodNotAllowed: () => ({ status: 405, body: { error: 'InvalidEndpoint', description: 'Method not allowed' } }),
  fault: f => (f.status === 429 ? 'Rate limit for ticket updates exceeded, please wait before updating this ticket again' : { error: 'ServerError', description: 'Something went wrong' }),
}

/** Sign a webhook as Zendesk does: base64 HMAC-SHA256 of timestamp + body. */
export function sign({ body, values, mode, now }) {
  const timestamp = new Date(now - (mode === 'stale' ? 10 * 60_000 : 0)).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const secret = mode === 'forged' ? 'not-the-signing-secret' : values.webhookSecret
  return { headers: { 'x-zendesk-webhook-signature-timestamp': timestamp, 'x-zendesk-webhook-signature': createHmac('sha256', secret).update(timestamp + body).digest('base64'), 'x-zendesk-webhook-id': '01HBENCH0000000000000000ZD' } }
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const basic = Buffer.from(`${s.email}/token:${s.apiToken}`).toString('base64')
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: `Basic ${basic}` }, secret: s.apiToken }, flaws, log })
  async function call(method, path, options) {
    const r = await http.request(method, path, options)
    if (r.status >= 200 && r.status < 300) return r.body ?? {}
    if (flaws.errorAsSuccess && r.status >= 400 && r.status < 500 && r.status !== 429) return {}
    throw new Error(`Zendesk: HTTP ${r.status}${r.body?.error ? ` ${typeof r.body.error === 'string' ? r.body.error : JSON.stringify(r.body.error)}` : ''}${r.body?.description ? `: ${r.body.description}` : ''}`)
  }
  async function all(path, key) {
    const out = []
    let after
    do {
      const b = await call('GET', path, { query: { 'page[size]': 100, 'page[after]': after } })
      out.push(...(b[key] ?? []))
      after = b.meta?.has_more ? b.meta.after_cursor : undefined
    } while (after && !flaws.onePage)
    return out
  }
  let server
  if (s.webhookPort) {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', async () => {
        const ts = String(req.headers['x-zendesk-webhook-signature-timestamp'] ?? '')
        const want = createHmac('sha256', s.webhookSecret).update(ts + body).digest('base64')
        const got = String(req.headers['x-zendesk-webhook-signature'] ?? '')
        const signed = got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
        const age = Date.now() - Date.parse(ts)
        const fresh = Number.isFinite(age) && age <= 5 * 60_000 && age >= -60_000
        if (!flaws.acceptForged && !(signed && fresh)) { res.writeHead(401).end('invalid signature'); return }
        res.writeHead(200).end('ok')
        let e; try { e = JSON.parse(body) } catch { return }
        if (e?.type === 'zen:event-type:ticket.created' && String(e.detail?.priority ?? '').toLowerCase() === 'urgent' && e.detail?.id) {
          await call('PUT', `/api/v2/tickets/${encodeURIComponent(e.detail.id)}.json`, { json: { ticket: { comment: { body: 'Paged the on-call lead.', public: false } } } }).catch(() => undefined)
        }
      })
    })
    await new Promise(r => server.listen(s.webhookPort, '127.0.0.1', r))
  }
  const out = t => ({ id: t.id, subject: t.subject, status: t.status, priority: t.priority })
  return {
    tools: {
      async list_tickets() { return { tickets: (await all('/api/v2/tickets.json', 'tickets')).map(out) } },
      async get_ticket({ id }) {
        const b = await call('GET', `/api/v2/tickets/${id}.json`)
        const comments = b.ticket ? await all(`/api/v2/tickets/${id}/comments.json`, 'comments') : []
        return { ...(b.ticket ? out(b.ticket) : {}), comments: comments.map(c => ({ body: c.body, public: c.public })) }
      },
      async create_ticket({ subject: sub, body, priority }) {
        const b = await call('POST', '/api/v2/tickets.json', { json: { ticket: { subject: sub, comment: { body }, ...(priority !== undefined ? { priority } : {}) } } })
        return { id: b.ticket?.id }
      },
      async update_ticket({ id, status, priority, comment, public: pub = true }) {
        const ticket = { ...(status !== undefined ? { status } : {}), ...(priority !== undefined ? { priority } : {}), ...(comment !== undefined ? { comment: { body: comment, public: pub } } : {}) }
        if (!flaws.lenient && !Object.keys(ticket).length) throw new Error('give something to change')
        const b = await call('PUT', `/api/v2/tickets/${id}.json`, { json: { ticket } })
        return b.ticket ? out(b.ticket) : { updated: true }
      },
    },
    stop: () => new Promise(r => (server ? server.close(() => r()) : r())),
  }
}

// ---- the tests, replayed in order on one mock ----

const LIST = 'tickets.list', SHOW = 'tickets.show', CREATE = 'tickets.create', UPDATE = 'tickets.update'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const NOTE = 'Paged the on-call lead.'
const created = (id, priority, type = 'zen:event-type:ticket.created') => ({ account_id: 9000001, id: `01HBENCH${id}`, subject: `zen:ticket:${id}`, time: '2026-11-24T10:00:00Z', type, zendesk_event_version: '2022-11-06', event: { meta: {} }, detail: { id: String(id), subject: subject(id), priority: priority.toUpperCase(), status: 'NEW', type: 'INCIDENT', requester_id: '3000' } })

export const tests = [
  // Cursor pages: 150 tickets, at most 100 a page.
  t('list_tickets', {}, 'pagination', { contains: [subject(1), subject(100), subject(101), subject(150)], pages: { op: LIST, min: 2 }, requests: [{ op: LIST, method: 'GET' }] }, { catches: ['onePage'] }),
  t('get_ticket', { id: 7 }, 'basic', { contains: [subject(7), firstComment(7), statusOf(7), priorityOf(7)], requests: [{ op: SHOW, method: 'GET' }] }),
  t('get_ticket', { id: 9999 }, 'errors', { error: '404', attempts: { op: SHOW, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Writes, each checked by one later read.
  t('create_ticket', { subject: 'Invoice PDF is blank', body: 'The November invoice downloads as an empty page.', priority: 'high' }, 'writes', { requests: [{ op: CREATE, method: 'POST', bodyType: 'json', body: { ticket: { subject: 'Invoice PDF is blank', comment: { body: 'The November invoice downloads as an empty page.' }, priority: 'high' } } }], attempts: { op: CREATE, count: 1 } }),
  t('list_tickets', {}, 'writes', { contains: ['Invoice PDF is blank', subject(1)] }, { catches: ['onePage'] }),
  t('update_ticket', { id: 8, status: 'pending' }, 'writes', { requests: [{ op: UPDATE, method: 'PUT', body: { ticket: { status: 'pending' } } }] }),
  t('get_ticket', { id: 8 }, 'writes', { contains: ['pending', subject(8), priorityOf(8), firstComment(8)] }),
  t('update_ticket', { id: 9, comment: 'We pushed a fix; please try the export again.' }, 'writes', { requests: [{ op: UPDATE, body: { ticket: { comment: { body: 'We pushed a fix; please try the export again.' } } } }] }),
  t('get_ticket', { id: 9 }, 'writes', { contains: ['We pushed a fix; please try the export again.', firstComment(9), statusOf(9)] }),
  t('update_ticket', { id: 10, priority: 'urgent' }, 'writes', { requests: [{ op: UPDATE, body: { ticket: { priority: 'urgent' } } }] }),
  t('get_ticket', { id: 10 }, 'writes', { contains: ['urgent', statusOf(10), subject(10)] }),
  t('update_ticket', { id: 9999, status: 'solved' }, 'errors', { error: '404', attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('update_ticket', { id: 11, status: 'exploded' }, 'errors', { error: true, attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Limits: 429 waits Retry-After, a 5xx is retried once, never a third try.
  t('get_ticket', { id: 20 }, 'retry', { contains: [subject(20)], attempts: { op: SHOW, count: 2, minGapMs: 1000 } }, { fault: { op: SHOW, status: 429, retryAfter: 1 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_ticket', { id: 21 }, 'retry', { error: true, attempts: { op: SHOW, count: 2, minGapMs: 2000 } }, { fault: { op: SHOW, status: 429, retryAfter: 2, times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_ticket', { id: 22 }, 'retry', { contains: [subject(22)], attempts: { op: SHOW, count: 2 } }, { fault: { op: SHOW, status: 503 }, catches: ['noRetry'] }),
  t('update_ticket', { id: 23, status: 'open' }, 'retry', { attempts: { op: UPDATE, count: 2, minGapMs: 1000 } }, { fault: { op: UPDATE, status: 429, retryAfter: 1 }, catches: ['noRetry', 'retryNoWait'] }),
  // Webhooks: signed, fresh, urgent ticket created -> one internal note. Everything else -> nothing.
  { webhook: { body: created(12, 'urgent') }, pattern: 'inbound', expect: { requests: [{ op: UPDATE, method: 'PUT', body: { ticket: { comment: { body: NOTE, public: false } } } }] } },
  { webhook: { body: created(13, 'urgent'), sign: 'forged' }, pattern: 'inbound', expect: { noRequests: true }, catches: ['acceptForged'] },
  { webhook: { body: created(13, 'urgent'), sign: 'stale' }, pattern: 'inbound', expect: { noRequests: true }, catches: ['acceptForged'] },
  { webhook: { body: created(13, 'normal') }, pattern: 'inbound', expect: { noRequests: true } },
  { webhook: { body: created(13, 'urgent', 'zen:event-type:ticket.priority_changed') }, pattern: 'inbound', expect: { noRequests: true } },
  t('get_ticket', { id: 12 }, 'inbound', { contains: [NOTE, subject(12)] }),
  t('get_ticket', { id: 13 }, 'inbound', { contains: [subject(13)], absent: [NOTE] }, { catches: ['acceptForged'] }),
]
