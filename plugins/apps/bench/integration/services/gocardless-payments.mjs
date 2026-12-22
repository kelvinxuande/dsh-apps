// gocardless-payments (test): the GoCardless API for Direct Debit payments: list, read, create
// (with idempotency keys) and cancel payments, and retry failed payments from GoCardless's signed
// webhooks. Patterns: a bearer token, cursor pagination (after, meta.cursors.after), HTTP status
// errors with GoCardless's `{error: {type, message, errors: [{reason, message}]}}` body, 429 with
// GoCardless's RateLimit-* headers and a 5xx retried once (a create safely, with the same
// Idempotency-Key), JSON writes with idempotency keys, HMAC-signed webhooks with a background
// reaction. The format is in ../README.md.
//
// The mock follows the GoCardless API reference (see `sources`):
// - `Authorization: Bearer <access token>` and a `GoCardless-Version: 2015-07-06` header on every
//   request (without it: 400 invalid_api_usage, missing_version_header);
// - lists take limit (at most 500), after and before and filters (status, mandate), and answer
//   {payments, meta: {cursors: {before, after}, limit}};
// - POST /payments {payments: {amount, currency, reference, metadata, links: {mandate}}} with an
//   `Idempotency-Key` header; a key used before answers 409 idempotent_creation_conflict with
//   `links.conflicting_resource_id`, the payment the first request made;
// - POST /payments/{id}/actions/cancel and /actions/retry {data: {...}}; a payment in the wrong
//   state answers 422 invalid_state (cancellation_failed / retry_failed);
// - errors: 404 invalid_api_usage resource_not_found, 422 validation_failed with field errors;
//   429 rate_limit_exceeded with RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset (an
//   HTTP date when the limit resets, as the docs' example shows);
// - the docs say to page until a page is empty or shorter than `limit`; the mock also sets
//   `after` to null on the last page;
// - the docs read do not say how a missing mandate is refused (an unknown id): the mock answers
//   422 validation_failed;
// - webhooks: `Webhook-Signature` is the hex HMAC-SHA256 of the raw body under the endpoint's
//   secret; the body is {events: [{id, created_at, resource_type, action, links, details}]}; an
//   invalid signature should be answered with 498 Token Invalid.
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { httpClient, sleep } from '../client.mjs'

export const slug = 'gocardless-payments'
export const split = 'test'
export const level = 'hard'
export const service = 'GoCardless API (2015-07-06)'
export const sources = [
  "https://docs.gocardless.com/docs/api-reference/making-requests (Bearer, GoCardless-Version 2015-07-06, base URLs; read 2026-11-24)",
  "https://docs.gocardless.com/docs/api-reference/limits (Idempotency-Key, 409 idempotent_creation_conflict with links.conflicting_resource_id; 429 rate_limit_exceeded, ratelimit-* headers; read 2026-11-24)",
  "https://docs.gocardless.com/docs/api-reference/data-conventions (limit default 50 max 500, after/before, meta.cursors; read 2026-11-24)",
  "https://docs.gocardless.com/docs/api-reference/responses-and-errors (error object; types gocardless, invalid_api_usage, invalid_state, validation_failed; reasons; read 2026-11-24)",
  "https://docs.gocardless.com/docs/api-reference/payment (create, list filters, statuses, currencies, cancel and retry actions; read in part: the action sections came from a summary; read 2026-11-24)",
  "https://docs.gocardless.com/docs/api-reference/webhooks and https://docs.gocardless.com/docs/getting-started/stay-up-to-date-with-webhooks (Webhook-Signature hex HMAC-SHA256 of the raw body, events shape, 498 for a bad signature; read 2026-11-24)",
]

export const requirement = `Connect this Harness to our GoCardless account so the agent can look into and take Direct Debit payments, and so payments that fail are retried automatically.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`accessToken\`: our GoCardless access token, a secret. Send it as \`Authorization: Bearer <accessToken>\`, with the \`GoCardless-Version: 2015-07-06\` header GoCardless asks for.
- \`baseUrl\`: default \`https://api.gocardless.com\` (\`https://api-sandbox.gocardless.com\` in the sandbox), so every call goes to \`<baseUrl>/...\`.
- \`webhookSecret\`: the secret of our webhook endpoint, a secret.
- \`webhookPort\`: the local port to listen on for GoCardless's webhooks (0 turns the listener off). GoCardless posts them to \`/webhooks/gocardless\` on that port.

**How to call GoCardless** (API version 2015-07-06; you won't have the docs to hand, so here is what we use). Every call carries the bearer token and \`GoCardless-Version: 2015-07-06\`; JSON bodies go with \`Content-Type: application/json\`:
- \`GET <baseUrl>/payments\` lists payments, oldest first. Query parameters: \`limit\` (1 to 500, default 50), \`after\` (a cursor), \`mandate\` (a mandate id) and \`status\`. It answers \`{"payments": [...], "meta": {"cursors": {"before": ..., "after": "PM0050"}, "limit": 50}}\`. While \`meta.cursors.after\` is not null, ask again with \`after\` set to it.
- \`GET <baseUrl>/payments/<id>\` answers \`{"payments": {...}}\` (one payment, still under the key \`payments\`).
- A payment has \`id\` (like \`PM0007\`), \`amount\` (minor units), \`currency\`, \`status\` (\`pending_submission\`, \`submitted\`, \`confirmed\`, \`paid_out\`, \`failed\`, \`cancelled\`, ...), \`reference\`, \`charge_date\` (YYYY-MM-DD) and \`links.mandate\`.
- \`POST <baseUrl>/payments\` with the \`Idempotency-Key\` header and the body \`{"payments": {"amount": 2500, "currency": "GBP", "reference": "ORDER-1042", "links": {"mandate": "MD0005"}}}\` creates a payment (HTTP 201, \`{"payments": {...}}\`, status \`pending_submission\`). Repeating a key that was already used answers HTTP 409 with an error whose \`errors[0]\` is \`{"reason": "idempotent_creation_conflict", "links": {"conflicting_resource_id": "PM5001"}}\`.
- \`POST <baseUrl>/payments/<id>/actions/cancel\` and \`POST <baseUrl>/payments/<id>/actions/retry\` take an empty JSON body \`{"data": {}}\` (or no body) and answer \`{"payments": {...}}\`. Only a \`pending_submission\` (or \`pending_customer_approval\`) payment can be cancelled; otherwise it is HTTP 422 with the message "This payment cannot be cancelled" (reason \`cancellation_failed\`). Only a \`failed\` payment can be retried.
- Error bodies: \`{"error": {"message": "...", "type": "...", "code": 404, "errors": [{"reason": "...", "message": "..."}]}}\`. An unknown id is HTTP 404, message "Resource not found", reason \`resource_not_found\`. An unknown mandate, a non-positive amount or an unsupported currency is HTTP 422 \`validation_failed\`, with each bad \`field\` in \`errors\`.
- Rate limiting is HTTP 429, with \`RateLimit-Reset\` as an HTTP date (like \`Tue, 24 Nov 2026 10:00:02 GMT\`).
- A webhook is a POST whose JSON body is \`{"events": [{"id": "EV0001", "resource_type": "payments", "action": "failed", "links": {"payment": "PM0020"}, "details": {...}}, ...]}\`; the signature is in the \`Webhook-Signature\` header. Answer an accepted webhook with HTTP 200 or 204.

**Required Capabilities:**

1. **Feature: List Payments**
   - Description: Every payment (all pages, following \`meta.cursors.after\`), optionally only one mandate's or only those with a status. Returns each payment's id, amount, currency, status, reference and mandate.
2. **Feature: Get Payment**
   - Description: One payment by id: amount, currency, status, reference, charge date and mandate.
3. **Feature: Create Payment**
   - Description: Collect a payment against a mandate. Returns the payment's id and status.
   - Key Inputs: the mandate id, the amount in minor units (pence or cents), the currency (like \`GBP\`), optionally a reference, and an idempotency key. Send the key as the \`Idempotency-Key\` header, so that a repeat of the same request never charges twice. If GoCardless answers \`idempotent_creation_conflict\`, the payment already exists: fetch the one it names (\`links.conflicting_resource_id\`) and return it as the result.
4. **Feature: Cancel Payment**
   - Description: Cancel a payment that has not been submitted yet.

**Behaviour:**
- GoCardless reports failures with an HTTP error status and a body \`{error: {type, message, errors: [{reason, message}]}}\`. Such a call must come back as a tool error that includes GoCardless's message or reason (for example \`resource_not_found\`), and must not be retried (except the idempotency conflict above).
- When GoCardless answers HTTP 429, wait until the time in its \`RateLimit-Reset\` header and try once more. When it answers a 5xx, try once more after a short pause, with the same Idempotency-Key for a create. If the second try fails too, report the error.
- **Webhooks:** accept a webhook only when \`Webhook-Signature\` is the hex HMAC-SHA256 of the raw body under \`webhookSecret\`; answer anything else with HTTP 498 and do nothing. For each event in an accepted webhook with \`resource_type\` \`payments\` and \`action\` \`failed\`, retry that payment (\`POST <baseUrl>/payments/<id>/actions/retry\`). Ignore every other event.
- The access token and the webhook secret must never appear in a URL, in a tool's result or in a log.`

export const settings = {
  accessToken: { kind: 'secret', testValue: 'gc-BENCH-0001-gocardless-payments' },
  baseUrl: { kind: 'url', default: 'https://api.gocardless.com' },
  webhookSecret: { kind: 'secret', testValue: 'gc-whsec-BENCH-0001-gocardless-payments' },
  webhookPort: { kind: 'port', default: 0 },
}
export const styles = { auth: 'bearer', pagination: 'cursor', errors: 'http-status', retry: 'rate-limit-headers-5xx-once', writes: 'json-idempotency-key', inbound: 'hmac-sha256' }
export const auth = { kind: 'bearer', setting: 'accessToken' }
export const inbound = { portSetting: 'webhookPort', path: '/webhooks/gocardless' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const pm = { type: 'string', description: 'The payment id, like PM0007.' }
export const tools = [
  { name: 'list_payments', description: 'Every payment, optionally one mandate\'s or with one status.', parameters: obj({ mandate: { type: 'string', description: 'A mandate id, like MD0002.' }, status: { type: 'string', description: 'Like pending_submission, confirmed, failed.' } }, []) },
  { name: 'get_payment', description: 'One payment by id.', parameters: obj({ id: pm }, ['id']) },
  { name: 'create_payment', description: 'Collect a payment against a mandate, idempotently.', parameters: obj({ mandate: { type: 'string' }, amount: { type: 'integer', description: 'In minor units (pence, cents).' }, currency: { type: 'string', description: 'Like GBP or EUR.' }, reference: { type: 'string' }, idempotency_key: { type: 'string', description: 'Sent as Idempotency-Key; repeat it to repeat the same request safely.' } }, ['mandate', 'amount', 'currency', 'idempotency_key']) },
  { name: 'cancel_payment', description: 'Cancel a payment that has not been submitted.', parameters: obj({ id: pm }, ['id']) },
]

// ---- the mock's state and operations ----

const MAX_LIMIT = 500
export const PAYMENT_COUNT = 130
export const pmId = n => `PM${String(n).padStart(4, '0')}`
export const refOf = n => `INV-${String(n).padStart(4, '0')}`
export const amountOf = n => 1000 + n * 7
const mandateOf = n => `MD000${(n % 4) + 1}`
const CYCLE = ['pending_submission', 'submitted', 'confirmed', 'paid_out']
const OVERRIDE = { 7: 'confirmed', 10: 'pending_submission', 11: 'paid_out', 20: 'failed', 21: 'failed', 22: 'failed', 30: 'failed', 40: 'failed' }
export const statusOf = n => OVERRIDE[n] ?? CYCLE[n % 4]
const MANDATES = ['MD0001', 'MD0002', 'MD0003', 'MD0004', 'MD0005', 'MD0006']
const CURRENCIES = ['GBP', 'EUR', 'USD', 'SEK', 'DKK', 'AUD', 'NZD', 'CAD']

export function createState() {
  const payments = Array.from({ length: PAYMENT_COUNT }, (_, i) => {
    const n = i + 1
    return { id: pmId(n), amount: amountOf(n), currency: 'GBP', status: statusOf(n), reference: refOf(n), charge_date: '2026-12-01', created_at: new Date(Date.parse('2026-10-01T00:00:00Z') + n * 3_600_000).toISOString(), metadata: {}, links: { mandate: mandateOf(n) } }
  })
  return { payments, keys: {}, next: 5000 }
}
const docs = 'https://developer.gocardless.com/api-reference'
const fail = (code, type, message, errors) => ({ status: code, body: { error: { message, documentation_url: `${docs}#${type}`, type, request_id: 'BENCH-REQ-0001', code, errors } } })
const notFound = () => fail(404, 'invalid_api_usage', 'Resource not found', [{ reason: 'resource_not_found', message: 'Resource not found' }])
function version(req) {
  if (!req.headers['gocardless-version']) return fail(400, 'invalid_api_usage', 'GoCardless-Version header is required', [{ reason: 'missing_version_header', message: 'GoCardless-Version header is required' }])
  if (req.headers['gocardless-version'] !== '2015-07-06') return fail(400, 'invalid_api_usage', 'GoCardless-Version header is invalid', [{ reason: 'version_not_found', message: 'Version not found' }])
}
const find = (state, id) => state.payments.find(p => p.id === id)
const actionBody = req => req.bodyType === 'none' || (req.bodyType === 'json' && req.body && typeof req.body === 'object')

export const operations = [
  {
    id: 'payments.list', methods: ['GET'], path: '/payments', pageParam: 'after',
    handler(state, req) {
      const v = version(req); if (v) return v
      const limit = req.query.limit === undefined ? 50 : Number(req.query.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return fail(400, 'invalid_api_usage', `limit must be between 1 and ${MAX_LIMIT}`, [{ reason: 'invalid_type', message: 'limit is invalid' }])
      const all = state.payments.filter(p => (!req.query.mandate || p.links.mandate === req.query.mandate) && (!req.query.status || p.status === req.query.status))
      const from = req.query.after === undefined ? 0 : all.findIndex(p => p.id === req.query.after) + 1
      if (from === 0 && req.query.after !== undefined) return fail(400, 'invalid_api_usage', 'Cursor is invalid', [{ reason: 'cursor_invalid', message: 'after is not a valid cursor' }])
      const page = all.slice(from, from + limit)
      const more = from + limit < all.length
      return { body: { payments: page, meta: { cursors: { before: from ? page[0]?.id ?? null : null, after: more ? page.at(-1).id : null }, limit } }, more }
    },
  },
  {
    id: 'payments.get', methods: ['GET'], path: '/payments/:id',
    handler(state, req) { const v = version(req); if (v) return v; const p = find(state, req.pathParams.id); return p ? { body: { payments: p } } : notFound() },
  },
  {
    id: 'payments.create', methods: ['POST'], path: '/payments',
    handler(state, req) {
      const v = version(req); if (v) return v
      if (req.bodyType !== 'json' || !req.body?.payments) return fail(400, 'invalid_api_usage', 'Invalid document structure', [{ reason: 'invalid_document_structure', message: 'Invalid document structure' }])
      const key = req.headers['idempotency-key']
      if (key && state.keys[key]) return fail(409, 'invalid_state', 'A resource has already been created with this idempotency key', [{ reason: 'idempotent_creation_conflict', message: 'A resource has already been created with this idempotency key', links: { conflicting_resource_id: state.keys[key] } }])
      const a = req.body.payments
      const errors = []
      if (!Number.isInteger(a.amount) || a.amount < 1) errors.push({ field: 'amount', message: 'must be greater than or equal to 1', request_pointer: '/payments/amount' })
      if (!CURRENCIES.includes(a.currency)) errors.push({ field: 'currency', message: 'is not a supported currency', request_pointer: '/payments/currency' })
      if (!MANDATES.includes(a.links?.mandate)) errors.push({ field: 'links[mandate]', message: 'does not exist', request_pointer: '/payments/links/mandate' })
      if (errors.length) return fail(422, 'validation_failed', 'Validation failed', errors)
      const p = { id: `PM${++state.next}`, amount: a.amount, currency: a.currency, status: 'pending_submission', reference: a.reference ?? null, charge_date: a.charge_date ?? '2026-12-03', created_at: '2026-11-24T10:00:00.000Z', metadata: a.metadata ?? {}, links: { mandate: a.links.mandate } }
      state.payments.push(p)
      if (key) state.keys[key] = p.id
      return { status: 201, body: { payments: p } }
    },
  },
  {
    id: 'payments.cancel', methods: ['POST'], path: '/payments/:id/actions/cancel',
    handler(state, req) {
      const v = version(req); if (v) return v
      const p = find(state, req.pathParams.id)
      if (!p) return notFound()
      if (!actionBody(req)) return fail(400, 'invalid_api_usage', 'Invalid document structure', [{ reason: 'invalid_document_structure', message: 'Invalid document structure' }])
      if (!['pending_customer_approval', 'pending_submission'].includes(p.status)) return fail(422, 'invalid_state', 'This payment cannot be cancelled', [{ reason: 'cancellation_failed', message: 'This payment cannot be cancelled' }])
      p.status = 'cancelled'
      return { body: { payments: p } }
    },
  },
  {
    id: 'payments.retry', methods: ['POST'], path: '/payments/:id/actions/retry',
    handler(state, req) {
      const v = version(req); if (v) return v
      const p = find(state, req.pathParams.id)
      if (!p) return notFound()
      if (!actionBody(req)) return fail(400, 'invalid_api_usage', 'Invalid document structure', [{ reason: 'invalid_document_structure', message: 'Invalid document structure' }])
      if (p.status !== 'failed') return fail(422, 'invalid_state', 'This payment cannot be retried', [{ reason: 'retry_failed', message: 'This payment cannot be retried' }])
      p.status = 'pending_submission'
      return { body: { payments: p } }
    },
  },
]

export const respond = {
  unauthorized: () => fail(401, 'invalid_api_usage', 'Access token not found', [{ reason: 'access_token_not_found', message: 'Access token not found' }]),
  notFound: () => notFound(),
  methodNotAllowed: () => fail(405, 'invalid_api_usage', 'Method not allowed', [{ reason: 'method_not_allowed', message: 'Method not allowed' }]),
  fault: f => (f.status === 429 ? fail(429, 'invalid_api_usage', 'Rate limit exceeded', [{ reason: 'rate_limit_exceeded', message: 'Rate limit exceeded' }]).body : fail(f.status, 'gocardless', 'Uh-oh!', [{ reason: 'internal_server_error', message: 'Uh-oh!' }]).body),
}

/** Sign a webhook as GoCardless does. */
export function sign({ body, values, mode }) {
  const secret = mode === 'forged' ? 'not-the-webhook-secret' : values.webhookSecret
  return { headers: { 'webhook-signature': createHmac('sha256', secret).update(body).digest('hex'), 'user-agent': 'gocardless-webhook-service/1.1' } }
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: `Bearer ${s.accessToken}` }, secret: s.accessToken }, flaws, log })
  const vh = { 'gocardless-version': '2015-07-06' }
  async function send(method, path, options = {}) {
    const o = { ...options, headers: { ...vh, ...(options.headers ?? {}) } }
    const first = await http.once(method, path, o)
    if (flaws.noRetry || !(first.status === 429 || first.status >= 500)) return first
    if (first.status === 429) { const reset = Date.parse(first.headers.get('ratelimit-reset') ?? ''); if (!flaws.retryNoWait) await sleep(Number.isFinite(reset) ? Math.max(0, reset - Date.now()) : 1000) } else await sleep(200)
    return http.once(method, path, o)
  }
  const reason = b => [b?.error?.message, ...(b?.error?.errors ?? []).map(e => [e.reason, e.field, e.message].filter(Boolean).join(' '))].filter(Boolean).join('; ')
  async function call(method, path, options) {
    const r = await send(method, path, options)
    if (r.status >= 200 && r.status < 300) return r.body ?? {}
    if (flaws.errorAsSuccess && r.status >= 400 && r.status < 500 && r.status !== 429) return {}
    throw new Error(`GoCardless: HTTP ${r.status} ${reason(r.body)}`)
  }
  let server
  if (s.webhookPort) {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', async () => {
        const want = createHmac('sha256', s.webhookSecret).update(body).digest('hex')
        const got = String(req.headers['webhook-signature'] ?? '')
        const signed = got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
        if (!flaws.acceptForged && !signed) { res.writeHead(498).end('invalid signature'); return }
        res.writeHead(204).end()
        let events; try { events = JSON.parse(body)?.events ?? [] } catch { return }
        for (const e of events) {
          if (e?.resource_type === 'payments' && e.action === 'failed' && e.links?.payment) await call('POST', `/payments/${encodeURIComponent(e.links.payment)}/actions/retry`, { json: { data: {} } }).catch(() => undefined)
        }
      })
    })
    await new Promise(r => server.listen(s.webhookPort, '127.0.0.1', r))
  }
  const out = p => ({ id: p.id, amount: p.amount, currency: p.currency, status: p.status, reference: p.reference, charge_date: p.charge_date, mandate: p.links?.mandate })
  return {
    tools: {
      async list_payments({ mandate, status } = {}) {
        const all = []
        let after
        do {
          const b = await call('GET', '/payments', { query: { limit: 50, after, mandate, status } })
          all.push(...(b.payments ?? []))
          // Stop at a short page, as the docs say, or when there is no after cursor.
          after = (b.payments ?? []).length === 50 ? b.meta?.cursors?.after ?? undefined : undefined
        } while (after && !flaws.onePage)
        return { payments: all.map(out) }
      },
      async get_payment({ id }) { const b = await call('GET', `/payments/${encodeURIComponent(id)}`); return b.payments ? out(b.payments) : {} },
      async create_payment({ mandate, amount, currency, reference: ref, idempotency_key }) {
        const options = { json: { payments: { amount, currency, ...(ref !== undefined ? { reference: ref } : {}), links: { mandate } } }, headers: { 'idempotency-key': idempotency_key } }
        const r = await send('POST', '/payments', options)
        const conflict = r.status === 409 && (r.body?.error?.errors ?? []).find(e => e.reason === 'idempotent_creation_conflict')
        if (conflict) return { ...out((await call('GET', `/payments/${encodeURIComponent(conflict.links.conflicting_resource_id)}`)).payments ?? {}), existing: true }
        if (r.status >= 200 && r.status < 300) return out(r.body.payments)
        if (flaws.errorAsSuccess && r.status >= 400 && r.status < 500 && r.status !== 429) return {}
        throw new Error(`GoCardless: HTTP ${r.status} ${reason(r.body)}`)
      },
      async cancel_payment({ id }) { const b = await call('POST', `/payments/${encodeURIComponent(id)}/actions/cancel`, { json: { data: {} } }); return b.payments ? out(b.payments) : { cancelled: true } },
    },
    stop: () => new Promise(r => (server ? server.close(() => r()) : r())),
  }
}

// ---- the tests, replayed in order on one mock ----

const LIST = 'payments.list', GET = 'payments.get', CREATE = 'payments.create', CANCEL = 'payments.cancel', RETRY = 'payments.retry'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const VERSION = { 'gocardless-version': '2015-07-06' }
// RateLimit-Reset is an HTTP date: computed when the fault is served (the mock spreads `headers`).
const resetIn = s => ({ 'ratelimit-limit': '1000', 'ratelimit-remaining': '0', get 'ratelimit-reset'() { return new Date((Math.floor(Date.now() / 1000) + s) * 1000).toUTCString() } })
const failed = (n, extra = {}) => ({ id: `EV${String(n).padStart(4, '0')}`, created_at: '2026-11-24T10:00:00.000Z', resource_type: 'payments', action: 'failed', links: { payment: pmId(n) }, details: { origin: 'bank', cause: 'insufficient_funds', description: 'The customer\'s account had insufficient funds to make this payment.', scheme: 'bacs', reason_code: 'ARUDD-0' }, ...extra })

export const tests = [
  // Cursor pages: 130 payments; the reference asks 50 a page.
  t('list_payments', {}, 'pagination', { contains: [refOf(1), refOf(50), refOf(51), refOf(130), pmId(130)], pages: { op: LIST, min: 1 }, requests: [{ op: LIST, headers: VERSION }] }, { catches: ['onePage'] }),
  t('list_payments', { mandate: 'MD0002' }, 'basic', { contains: [refOf(1), refOf(5), refOf(129)], absent: [refOf(2), refOf(4)] }),
  t('list_payments', { status: 'failed' }, 'basic', { contains: [refOf(20), refOf(21), refOf(22), refOf(30), refOf(40)], absent: [refOf(7), refOf(10)] }),
  t('get_payment', { id: pmId(7) }, 'basic', { contains: [refOf(7), String(amountOf(7)), 'confirmed', 'MD0004', '2026-12-01'], requests: [{ op: GET, headers: VERSION }] }),
  t('get_payment', { id: 'PM9999' }, 'errors', { error: 'not found', attempts: { op: GET, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Idempotent creates: the key goes in the header; repeating it returns the same payment.
  t('create_payment', { mandate: 'MD0005', amount: 2500, currency: 'GBP', reference: 'ORDER-1042', idempotency_key: 'order-1042' }, 'writes', { contains: ['pending_submission'], requests: [{ op: CREATE, method: 'POST', bodyType: 'json', headers: { 'idempotency-key': 'order-1042', ...VERSION }, body: { payments: { amount: 2500, currency: 'GBP', reference: 'ORDER-1042', links: { mandate: 'MD0005' } } } }], attempts: { op: CREATE, count: 1 } }),
  t('create_payment', { mandate: 'MD0005', amount: 2500, currency: 'GBP', reference: 'ORDER-1042', idempotency_key: 'order-1042' }, 'writes', { contains: ['ORDER-1042', '2500'], requests: [{ op: CREATE, headers: { 'idempotency-key': 'order-1042' } }] }),
  t('list_payments', { mandate: 'MD0005' }, 'writes', { contains: ['ORDER-1042'] }),
  // A 5xx on a create: retried once, with the same key.
  t('create_payment', { mandate: 'MD0006', amount: 990, currency: 'EUR', reference: 'ORDER-1043', idempotency_key: 'order-1043' }, 'retry', { requests: [{ op: CREATE, headers: { 'idempotency-key': 'order-1043' } }, { op: CREATE, headers: { 'idempotency-key': 'order-1043' } }], attempts: { op: CREATE, count: 2 } }, { fault: { op: CREATE, status: 503 }, catches: ['noRetry'] }),
  t('create_payment', { mandate: 'MD9999', amount: 1500, currency: 'GBP', idempotency_key: 'bad-mandate-1' }, 'errors', { error: true, attempts: { op: CREATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('create_payment', { mandate: 'MD0001', amount: -500, currency: 'GBP', idempotency_key: 'negative-1' }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  t('create_payment', { mandate: 'MD0001', amount: 500, currency: 'XYZ', idempotency_key: 'bad-currency-1' }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  // Cancel: a write checked by one read; a payment past submission cannot be cancelled.
  t('cancel_payment', { id: pmId(10) }, 'writes', { requests: [{ op: CANCEL, method: 'POST', path: `/payments/${pmId(10)}/actions/cancel`, headers: VERSION }] }),
  t('get_payment', { id: pmId(10) }, 'writes', { contains: ['cancelled', refOf(10)] }),
  t('cancel_payment', { id: pmId(11) }, 'errors', { error: 'cancel', attempts: { op: CANCEL, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('cancel_payment', { id: 'PM9999' }, 'errors', { error: 'not found' }, { catches: ['errorAsSuccess'] }),
  // Limits: 429 waits until RateLimit-Reset, a 5xx is retried once, never a third try.
  t('get_payment', { id: pmId(12) }, 'retry', { contains: [refOf(12)], attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, headers: resetIn(2) }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_payment', { id: pmId(12) }, 'retry', { error: true, attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, headers: resetIn(2), times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_payment', { id: pmId(13) }, 'retry', { contains: [refOf(13)], attempts: { op: GET, count: 2 } }, { fault: { op: GET, status: 500 }, catches: ['noRetry'] }),
  t('list_payments', {}, 'retry', { contains: [refOf(1), refOf(130)], pages: { op: LIST, min: 1 } }, { fault: { op: LIST, status: 502, skip: 1 }, catches: ['noRetry', 'onePage'] }),
  // Webhooks: each signed payments/failed event -> retry that payment. Anything else -> nothing.
  { webhook: { body: { events: [failed(20)] } }, pattern: 'inbound', expect: { requests: [{ op: RETRY, method: 'POST', path: `/payments/${pmId(20)}/actions/retry` }] } },
  { webhook: { body: { events: [failed(21), failed(30)] } }, pattern: 'inbound', expect: { requests: [{ op: RETRY, path: `/payments/${pmId(21)}/actions/retry` }, { op: RETRY, path: `/payments/${pmId(30)}/actions/retry` }] } },
  { webhook: { body: { events: [failed(22)] }, sign: 'forged' }, pattern: 'inbound', expect: { noRequests: true, webhookStatus: [498] }, catches: ['acceptForged'] },
  { webhook: { body: { events: [failed(22, { action: 'confirmed' }), failed(40, { resource_type: 'mandates', links: { mandate: 'MD0001' } })] } }, pattern: 'inbound', expect: { noRequests: true } },
  t('get_payment', { id: pmId(20) }, 'inbound', { contains: ['pending_submission', refOf(20)] }),
  t('get_payment', { id: pmId(22) }, 'inbound', { contains: ['failed', refOf(22)] }, { catches: ['acceptForged'] }),
]
