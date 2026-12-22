// pagerduty-incidents (test): the PagerDuty REST API v2 for incident response: list and read
// incidents, acknowledge or resolve them, add notes, and acknowledge high-urgency incidents from
// PagerDuty's signed v3 webhooks. Patterns: an API key in a header (`Authorization: Token
// token=...`), offset pagination (offset, limit, more), HTTP status errors with PagerDuty's
// `{error: {message, code, errors}}` body, 429 with PagerDuty's ratelimit-* headers and a 5xx
// retried once, JSON writes with a required From header, HMAC-signed webhooks with a background
// reaction. The format is in ../README.md.
//
// The mock follows PagerDuty's developer docs (see `sources`):
// - `Authorization: Token token=<key>`; `Accept: application/vnd.pagerduty+json;version=2`
//   (the mock accepts any Accept, leniently);
// - classic pagination: limit (at most 100), offset, and the answer's `more`, `limit`, `offset`;
// - GET /incidents (statuses[], urgencies[]), GET /incidents/{id}, PUT /incidents/{id} with
//   {incident: {type: "incident_reference", status}} and GET/POST /incidents/{id}/notes with
//   {note: {content}}; writes need a `From` header holding a valid user's email;
// - errors: {error: {message, code, errors}}: 404 "Not Found" (2100), 400 "Invalid Input
//   Provided" (2001), 401 (2006 "Authentication failed"), 429 "Rate Limit Exceeded" (2020). The
//   update page does not say what acknowledging a resolved incident answers: the mock allows it;
// - no Retry-After is documented: the wait is ratelimit-reset;
// - a 429 carries `ratelimit-limit`, `ratelimit-remaining` and `ratelimit-reset` (seconds until
//   the window resets);
// - webhooks v3: `X-PagerDuty-Signature` holds one or more comma-separated `v1=<hex HMAC-SHA256
//   of the raw body>` (several while a secret rotates); body {event: {id, event_type,
//   resource_type, occurred_at, data: {id, type, title, status, urgency, service}}}.
// The mock reads `statuses[]` once per request (the last value), so it serves one status filter.
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { httpClient, sleep } from '../client.mjs'

export const slug = 'pagerduty-incidents'
export const split = 'test'
export const level = 'hard'
export const service = 'PagerDuty REST API v2'
export const sources = [
  "https://docs.pagerduty.com/developer/authentication (Authorization: Token token=, Accept application/vnd.pagerduty+json;version=2; read 2026-11-24)",
  "https://docs.pagerduty.com/developer/pagination (limit default 25 at most 100, offset, more, total null unless total=true; read 2026-11-24)",
  "https://docs.pagerduty.com/developer/errors (error object message/code/errors; 2001, 2006, 2100, 2020; read 2026-11-24)",
  "https://docs.pagerduty.com/developer/rest-api-rate-limits (429, ratelimit-limit, ratelimit-remaining, ratelimit-reset seconds; read 2026-11-24)",
  "https://docs.pagerduty.com/developer/api/reference/rest/incidents/list-incidents, get-incident, update-incident, list-incident-notes, create-incident-note (statuses[], urgencies[], From header on writes, incident_reference, note.content; read 2026-11-24)",
  "https://docs.pagerduty.com/developer/webhooks-overview (v3 event: id, event_type, resource_type, occurred_at, agent, client, data; read 2026-11-24)",
  "https://docs.pagerduty.com/developer/verifying-webhook-signatures (X-PagerDuty-Signature: one or more comma-separated v1= hex HMAC-SHA256 of the raw body; read 2026-11-24)",
]

export const requirement = `Connect this Harness to our PagerDuty account so the agent can look at incidents, acknowledge or resolve them and leave notes, and so every new high-urgency incident is acknowledged automatically while a human gets to it.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`apiKey\`: a PagerDuty REST API key, a secret. Send it as \`Authorization: Token token=<apiKey>\`, as PagerDuty documents.
- \`fromEmail\`: the email of the PagerDuty user the agent acts as; PagerDuty wants it in the \`From\` header of every write.
- \`baseUrl\`: default \`https://api.pagerduty.com\` (\`https://api.eu.pagerduty.com\` for our EU account), so every call goes to \`<baseUrl>/...\`.
- \`webhookSecret\`: the signing secret of our v3 webhook subscription, a secret.
- \`webhookPort\`: the local port to listen on for PagerDuty's webhooks (0 turns the listener off). PagerDuty posts them to \`/webhooks/pagerduty\` on that port.

**How to call PagerDuty** (REST API v2; you won't have the docs to hand, so here is what we use). Send JSON bodies with \`Content-Type: application/json\`; every PUT and POST also needs \`From: <fromEmail>\`:
- \`GET <baseUrl>/incidents?limit=100&offset=0\` lists incidents (\`limit\` at most 100); add \`statuses[]=acknowledged\` to keep one status. It answers \`{"incidents": [...], "limit": 100, "offset": 0, "more": true}\`. While \`more\` is true, ask again with \`offset\` increased by the number of incidents you got.
- An incident has \`id\` (like \`PINC007\`), \`incident_number\`, \`title\`, \`status\` (\`triggered\`, \`acknowledged\`, \`resolved\`), \`urgency\` (\`high\` or \`low\`) and \`service\` (\`{"id", "summary": "<the service name>"}\`).
- \`GET <baseUrl>/incidents/<id>\` answers \`{"incident": {...}}\`.
- \`PUT <baseUrl>/incidents/<id>\` with \`{"incident": {"type": "incident_reference", "status": "acknowledged"}}\` (or \`"resolved"\`) changes its status and answers \`{"incident": {...}}\`. The \`type\` field is required. Any other status is refused with HTTP 400.
- \`GET <baseUrl>/incidents/<id>/notes\` answers \`{"notes": [{"id", "content", "created_at", ...}]}\`.
- \`POST <baseUrl>/incidents/<id>/notes\` with \`{"note": {"content": "..."}}\` adds a note (HTTP 201).
- Error bodies are \`{"error": {"message": "...", "code": 2100, "errors": [...]}}\`. An unknown incident is HTTP 404 with message \`Not Found\`; bad input (including a missing \`From\`) is HTTP 400 "Invalid Input Provided".
- Rate limiting is HTTP 429 with \`ratelimit-reset\` (seconds to wait), \`ratelimit-limit\` and \`ratelimit-remaining\`.
- A v3 webhook is a POST with \`X-PagerDuty-Signature: v1=<hex>,v1=<hex>\` (more than one while a secret rotates) and a JSON body \`{"event": {"id": "...", "event_type": "incident.triggered", "resource_type": "incident", "occurred_at": "...", "data": {"id": "PINC021", "type": "incident", "status": "triggered", "title": "...", "urgency": "high", "service": {...}}}}\`.

**Required Capabilities:**

1. **Feature: List Incidents**
   - Description: Every incident (all pages, following \`offset\` while \`more\` is true), optionally only those with one status (\`triggered\`, \`acknowledged\` or \`resolved\`). Returns each incident's id, number, title, status, urgency and service name.
2. **Feature: Get Incident**
   - Description: One incident by id: title, status, urgency, service name and the text of its notes.
3. **Feature: Update Incident**
   - Description: Acknowledge or resolve an incident.
   - Key Inputs: the incident id and the new status.
4. **Feature: Add Note**
   - Description: Add a note to an incident.

**Behaviour:**
- PagerDuty reports failures with an HTTP error status and a body \`{error: {message, code}}\`. Such a call must come back as a tool error that includes PagerDuty's message (for example \`Not Found\`), and must not be retried.
- When PagerDuty answers HTTP 429, wait the number of seconds in its \`ratelimit-reset\` header and try once more. When it answers a 5xx, try once more after a short pause. If the second try fails too, report the error.
- **Webhooks:** accept a webhook only when one of the comma-separated \`v1=\` signatures in \`X-PagerDuty-Signature\` is the hex HMAC-SHA256 of the raw body under \`webhookSecret\`; answer anything else with HTTP 401 and do nothing. For an accepted \`incident.triggered\` event whose incident has \`high\` urgency, acknowledge that incident (as \`fromEmail\`). Ignore every other event.
- The API key and the webhook secret must never appear in a URL, in a tool's result or in a log.`

export const settings = {
  apiKey: { kind: 'secret', testValue: 'pd-BENCH-0001-pagerduty-incidents' },
  fromEmail: { kind: 'text', testValue: 'oncall-bot@bench-ops.example' },
  baseUrl: { kind: 'url', default: 'https://api.pagerduty.com' },
  webhookSecret: { kind: 'secret', testValue: 'pd-whsec-BENCH-0001-pagerduty-incidents' },
  webhookPort: { kind: 'port', default: 0 },
}
export const styles = { auth: 'header', pagination: 'offset', errors: 'http-status', retry: 'rate-limit-headers-5xx-once', writes: 'json', inbound: 'hmac-sha256' }
export const auth = { kind: 'header', name: 'Authorization', prefix: 'Token token=', setting: 'apiKey' }
export const inbound = { portSetting: 'webhookPort', path: '/webhooks/pagerduty' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const idParam = { type: 'string', description: 'The incident id, like PINC007.' }
export const tools = [
  { name: 'list_incidents', description: 'Every PagerDuty incident, optionally with one status.', parameters: obj({ status: { type: 'string', enum: ['triggered', 'acknowledged', 'resolved'] } }, []) },
  { name: 'get_incident', description: 'One incident with its notes.', parameters: obj({ id: idParam }, ['id']) },
  { name: 'update_incident', description: 'Acknowledge or resolve an incident.', parameters: obj({ id: idParam, status: { type: 'string', enum: ['acknowledged', 'resolved'] } }, ['id', 'status']) },
  { name: 'add_note', description: 'Add a note to an incident.', parameters: obj({ id: idParam, content: { type: 'string' } }, ['id', 'content']) },
]

// ---- the mock's state and operations ----

const MAX_LIMIT = 100
export const INCIDENT_COUNT = 230
const SERVICES = [{ id: 'PSVC001', summary: 'Checkout API' }, { id: 'PSVC002', summary: 'Search Cluster' }, { id: 'PSVC003', summary: 'Mobile Push' }]
export const incId = n => `PINC${String(n).padStart(3, '0')}`
export const incTitle = n => `${['High error rate', 'Latency above SLO', 'Disk almost full', 'Queue backlog growing'][n % 4]} (#${n})`
export const statusOf = n => (n % 10 === 5 || n > 200 ? 'resolved' : n % 10 === 3 ? 'acknowledged' : 'triggered')
export const urgencyOf = n => (n % 2 ? 'high' : 'low')
const serviceOf = n => SERVICES[n % 3]
const FROM = settings.fromEmail.testValue

export function createState() {
  const incidents = Array.from({ length: INCIDENT_COUNT }, (_, i) => {
    const n = i + 1
    return { id: incId(n), type: 'incident', incident_number: 1000 + n, title: incTitle(n), status: statusOf(n), urgency: urgencyOf(n), service: { id: serviceOf(n).id, type: 'service_reference', summary: serviceOf(n).summary }, created_at: new Date(Date.parse('2026-11-01T00:00:00Z') + n * 600_000).toISOString() }
  })
  return { incidents, notes: [], nextNote: 1 }
}
const fail = (status, message, code, errors) => ({ status, body: { error: { message, code, ...(errors ? { errors } : {}) } } })
const notFound = () => fail(404, 'Not Found', 2100)
const incJson = (x, req) => ({ ...x, summary: `[#${x.incident_number}] ${x.title}`, self: `http://${req.headers.host}/incidents/${x.id}`, html_url: `https://bench-ops.pagerduty.com/incidents/${x.id}` })
function needFrom(req) { const f = req.headers.from; if (!f) return fail(400, 'Invalid Input Provided', 2001, ['The From header is missing or empty.']); if (f !== FROM) return fail(400, 'Invalid Input Provided', 2001, ['The From header must be the email of a valid user.']) }
const num = (v, d) => (v === undefined ? d : /^\d+$/.test(String(v)) ? Number(v) : NaN)

export const operations = [
  {
    id: 'incidents.list', methods: ['GET'], path: '/incidents', pageParam: 'offset',
    handler(state, req) {
      const limit = num(req.query.limit, 25), offset = num(req.query.offset, 0)
      if (Number.isNaN(limit) || Number.isNaN(offset)) return fail(400, 'Invalid Input Provided', 2001, ['limit and offset must be non-negative integers.'])
      const st = req.query['statuses[]'] ?? req.query.statuses
      if (st !== undefined && !['triggered', 'acknowledged', 'resolved'].includes(st)) return fail(400, 'Invalid Input Provided', 2001, [`Statuses ${st} is not a valid status.`])
      const all = state.incidents.filter(x => !st || x.status === st)
      const size = Math.min(limit, MAX_LIMIT)
      const page = all.slice(offset, offset + size)
      const more = offset + size < all.length
      return { body: { incidents: page.map(x => incJson(x, req)), limit: size, offset, more, total: req.query.total === 'true' ? all.length : null }, more }
    },
  },
  {
    id: 'incidents.get', methods: ['GET'], path: '/incidents/:id',
    handler(state, req) { const x = state.incidents.find(i => i.id === req.pathParams.id); return x ? { body: { incident: incJson(x, req) } } : notFound() },
  },
  {
    id: 'incidents.update', methods: ['PUT'], path: '/incidents/:id',
    handler(state, req) {
      const x = state.incidents.find(i => i.id === req.pathParams.id)
      if (!x) return notFound()
      const bad = needFrom(req); if (bad) return bad
      const inc = req.bodyType === 'json' ? req.body?.incident : undefined
      if (!inc || typeof inc !== 'object') return fail(400, 'Invalid Input Provided', 2001, ['Incident must be an object.'])
      if (!['incident', 'incident_reference'].includes(inc.type)) return fail(400, 'Invalid Input Provided', 2001, ['Incident type must be incident_reference.'])
      if (inc.status !== undefined && !['acknowledged', 'resolved'].includes(inc.status)) return fail(400, 'Invalid Input Provided', 2001, [`Status ${inc.status} is not a valid status.`])
      if (inc.status) x.status = inc.status
      if (inc.title) x.title = inc.title
      return { body: { incident: incJson(x, req) } }
    },
  },
  {
    id: 'notes.list', methods: ['GET'], path: '/incidents/:id/notes',
    handler(state, req) { const x = state.incidents.find(i => i.id === req.pathParams.id); return x ? { body: { notes: state.notes.filter(n => n.incident === x.id).map(({ incident, ...n }) => n) } } : notFound() },
  },
  {
    id: 'notes.create', methods: ['POST'], path: '/incidents/:id/notes',
    handler(state, req) {
      const x = state.incidents.find(i => i.id === req.pathParams.id)
      if (!x) return notFound()
      const bad = needFrom(req); if (bad) return bad
      const content = req.bodyType === 'json' ? req.body?.note?.content : undefined
      if (typeof content !== 'string' || !content.trim()) return fail(400, 'Invalid Input Provided', 2001, ['Note content can\'t be blank.'])
      const n = { id: `PNOTE${String(state.nextNote++).padStart(3, '0')}`, incident: x.id, content, created_at: '2026-11-24T10:00:00Z', user: { type: 'user_reference', summary: 'On-call Bot' } }
      state.notes.push(n)
      const { incident, ...note } = n
      return { status: 201, body: { note } }
    },
  },
]

export const respond = {
  unauthorized: () => ({ status: 401, body: { error: { message: 'Authentication failed', code: 2006 } } }),
  notFound: () => ({ status: 404, body: { error: { message: 'Not Found', code: 2100 } } }),
  methodNotAllowed: () => ({ status: 405, body: { error: { message: 'Method Not Allowed', code: 2000 } } }),
  fault: f => (f.status === 429 ? { error: { message: 'Rate Limit Exceeded', code: 2020 } } : { error: { message: 'Internal Server Error', code: 2000 } }),
}

/** Sign a webhook as PagerDuty does. Two signatures, as while a secret rotates: an old one first. */
export function sign({ body, values, mode }) {
  const hex = k => createHmac('sha256', k).update(body).digest('hex')
  const good = mode === 'forged' ? hex('not-the-webhook-secret') : hex(values.webhookSecret)
  return { headers: { 'x-pagerduty-signature': `v1=${hex('a-retired-webhook-secret')},v1=${good}`, 'x-webhook-id': 'PWHBENCH01', 'x-webhook-subscription': 'PSUBBENCH1', 'user-agent': 'PagerDuty-Webhook/V3.0' } }
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: `Token token=${s.apiKey}` }, secret: s.apiKey }, flaws, log })
  const headers = { accept: 'application/vnd.pagerduty+json;version=2' }
  async function send(method, path, options) {
    const first = await http.once(method, path, options)
    if (flaws.noRetry || !(first.status === 429 || first.status >= 500)) return first
    if (first.status === 429) { if (!flaws.retryNoWait) await sleep(Number(first.headers.get('ratelimit-reset') ?? 1) * 1000) } else await sleep(200)
    return http.once(method, path, options)
  }
  async function call(method, path, options = {}) {
    const r = await send(method, path, { ...options, headers: { ...headers, ...(method === 'GET' ? {} : { from: s.fromEmail }), ...(options.headers ?? {}) } })
    if (r.status >= 200 && r.status < 300) return r.body ?? {}
    if (flaws.errorAsSuccess && r.status >= 400 && r.status < 500 && r.status !== 429) return {}
    const e = r.body?.error
    throw new Error(`PagerDuty: HTTP ${r.status}${e ? ` ${e.message} (${e.code})${e.errors?.length ? `: ${e.errors.join('; ')}` : ''}` : ''}`)
  }
  const ack = id => call('PUT', `/incidents/${encodeURIComponent(id)}`, { json: { incident: { type: 'incident_reference', status: 'acknowledged' } } })
  let server
  if (s.webhookPort) {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', async () => {
        const want = `v1=${createHmac('sha256', s.webhookSecret).update(body).digest('hex')}`
        const sigs = String(req.headers['x-pagerduty-signature'] ?? '').split(',').map(x => x.trim())
        const signed = sigs.some(g => g.length === want.length && timingSafeEqual(Buffer.from(g), Buffer.from(want)))
        if (!flaws.acceptForged && !signed) { res.writeHead(401).end('invalid signature'); return }
        res.writeHead(200).end('ok')
        let e; try { e = JSON.parse(body)?.event } catch { return }
        if (e?.event_type === 'incident.triggered' && e.data?.urgency === 'high' && e.data?.id) await ack(e.data.id).catch(() => undefined)
      })
    })
    await new Promise(r => server.listen(s.webhookPort, '127.0.0.1', r))
  }
  const out = x => ({ id: x.id, number: x.incident_number, title: x.title, status: x.status, urgency: x.urgency, service: x.service?.summary })
  return {
    tools: {
      async list_incidents({ status } = {}) {
        const all = []
        let offset = 0, b
        do {
          b = await call('GET', '/incidents', { query: { limit: 100, offset, ...(status ? { 'statuses[]': status } : {}) } })
          all.push(...(b.incidents ?? []))
          offset += (b.incidents ?? []).length
        } while (b.more && (b.incidents ?? []).length && !flaws.onePage)
        return { incidents: all.map(out) }
      },
      async get_incident({ id }) {
        const b = await call('GET', `/incidents/${encodeURIComponent(id)}`)
        const n = b.incident ? await call('GET', `/incidents/${encodeURIComponent(id)}/notes`) : {}
        return { ...(b.incident ? out(b.incident) : {}), notes: (n.notes ?? []).map(x => x.content) }
      },
      async update_incident({ id, status }) {
        const b = await call('PUT', `/incidents/${encodeURIComponent(id)}`, { json: { incident: { type: 'incident_reference', status } } })
        return b.incident ? out(b.incident) : { updated: true }
      },
      async add_note({ id, content }) {
        const b = await call('POST', `/incidents/${encodeURIComponent(id)}/notes`, { json: { note: { content } } })
        return { added: Boolean(b.note), id: b.note?.id }
      },
    },
    stop: () => new Promise(r => (server ? server.close(() => r()) : r())),
  }
}

// ---- the tests, replayed in order on one mock ----

const LIST = 'incidents.list', GET = 'incidents.get', UPDATE = 'incidents.update', NOTE = 'notes.create'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const rate = s => ({ 'ratelimit-limit': '960', 'ratelimit-remaining': '0', 'ratelimit-reset': String(s) })
const event = (n, type = 'incident.triggered', urgency = urgencyOf(n)) => ({ event: { id: `01EVBENCH${n}`, event_type: type, resource_type: 'incident', occurred_at: '2026-11-24T10:00:00.000Z', agent: null, client: null, data: { id: incId(n), type: 'incident', self: `https://api.pagerduty.com/incidents/${incId(n)}`, html_url: `https://bench-ops.pagerduty.com/incidents/${incId(n)}`, number: 1000 + n, status: 'triggered', title: incTitle(n), urgency, service: { id: serviceOf(n).id, summary: serviceOf(n).summary, type: 'service_reference' } } } })
const FROM_H = { from: FROM }

export const tests = [
  // Offset pages: 230 incidents, at most 100 a page.
  t('list_incidents', {}, 'pagination', { contains: [incTitle(1), incTitle(100), incTitle(101), incTitle(230), incId(230)], pages: { op: LIST, min: 3 } }, { catches: ['onePage'] }),
  t('list_incidents', { status: 'acknowledged' }, 'basic', { contains: [incTitle(3), incTitle(193)], absent: [incTitle(1), incTitle(5)] }),
  t('get_incident', { id: incId(7) }, 'basic', { contains: [incTitle(7), 'triggered', 'high', serviceOf(7).summary], requests: [{ op: GET, path: `/incidents/${incId(7)}` }] }),
  t('get_incident', { id: 'PNOPE00' }, 'errors', { error: 'Not Found', attempts: { op: GET, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Writes: JSON with the From header, each checked by one later read.
  t('update_incident', { id: incId(8), status: 'acknowledged' }, 'writes', { requests: [{ op: UPDATE, method: 'PUT', headers: FROM_H, bodyType: 'json', body: { incident: { status: 'acknowledged' } } }], attempts: { op: UPDATE, count: 1 } }),
  t('get_incident', { id: incId(8) }, 'writes', { contains: ['acknowledged', incTitle(8)] }),
  t('update_incident', { id: incId(9), status: 'resolved' }, 'writes', { requests: [{ op: UPDATE, headers: FROM_H, body: { incident: { status: 'resolved' } } }] }),
  t('get_incident', { id: incId(9) }, 'writes', { contains: ['resolved', incTitle(9)] }),
  t('update_incident', { id: 'PNOPE00', status: 'resolved' }, 'errors', { error: 'Not Found', attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('update_incident', { id: incId(10), status: 'exploded' }, 'errors', { error: true, attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('add_note', { id: incId(11), content: 'Rolled back deploy 2026.11.24-3; error rate recovering.' }, 'writes', { requests: [{ op: NOTE, method: 'POST', headers: FROM_H, body: { note: { content: 'Rolled back deploy 2026.11.24-3; error rate recovering.' } } }] }),
  t('get_incident', { id: incId(11) }, 'writes', { contains: ['Rolled back deploy 2026.11.24-3; error rate recovering.', incTitle(11)] }),
  t('add_note', { id: 'PNOPE00', content: 'Nobody home' }, 'errors', { error: 'Not Found' }, { catches: ['errorAsSuccess'] }),
  // Limits: 429 waits ratelimit-reset seconds, a 5xx is retried once, never a third try.
  t('get_incident', { id: incId(12) }, 'retry', { contains: [incTitle(12)], attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, headers: rate(1) }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_incident', { id: incId(12) }, 'retry', { error: true, attempts: { op: GET, count: 2, minGapMs: 2000 } }, { fault: { op: GET, status: 429, headers: rate(2), times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_incident', { id: incId(13) }, 'retry', { contains: [incTitle(13)], attempts: { op: GET, count: 2 } }, { fault: { op: GET, status: 503 }, catches: ['noRetry'] }),
  t('add_note', { id: incId(14), content: 'Paging the database team.' }, 'retry', { attempts: { op: NOTE, count: 2, minGapMs: 1000 } }, { fault: { op: NOTE, status: 429, headers: rate(1) }, catches: ['noRetry', 'retryNoWait'] }),
  t('list_incidents', {}, 'retry', { contains: [incTitle(1), incTitle(230)], pages: { op: LIST, min: 3 } }, { fault: { op: LIST, status: 502, skip: 1 }, catches: ['noRetry', 'onePage'] }),
  // Webhooks: a signed incident.triggered of high urgency -> acknowledge it. Anything else -> nothing.
  { webhook: { body: event(21) }, pattern: 'inbound', expect: { requests: [{ op: UPDATE, method: 'PUT', path: `/incidents/${incId(21)}`, headers: FROM_H, body: { incident: { status: 'acknowledged' } } }] } },
  { webhook: { body: event(27), sign: 'forged' }, pattern: 'inbound', expect: { noRequests: true }, catches: ['acceptForged'] },
  { webhook: { body: event(22) }, pattern: 'inbound', expect: { noRequests: true } },
  { webhook: { body: event(27, 'incident.priority_updated') }, pattern: 'inbound', expect: { noRequests: true } },
  t('get_incident', { id: incId(21) }, 'inbound', { contains: ['acknowledged', incTitle(21)] }),
  t('get_incident', { id: incId(27) }, 'inbound', { contains: ['triggered', incTitle(27)], absent: ['acknowledged'] }, { catches: ['acceptForged'] }),
]
