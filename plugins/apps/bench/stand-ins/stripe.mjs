// A stand-in for Stripe's API (https://docs.stripe.com/api), for the app suite's hidden check: one
// account with 140 charges, 20 of them already refunded, as the charges endpoint really answers them.
//
//   GET  /v1/charges   limit (1-100, default 10), starting_after=<id of the last object on the page
//                      before>, expand[]=customer; the answer is the list envelope
//                      {object, data, has_more, url}, which carries no total
//   POST /v1/refunds   form-encoded {charge, amount?}: answers the new refund, and honours
//                      `Idempotency-Key` (the same key with the same parameters replays the stored
//                      answer under the header `Idempotent-Replayed: true`)
//   anything else      404 {"error": {"type": "invalid_request_error", ...}}
//
// Every call needs the secret key, either as HTTP Basic with the key as the username and no password
// (https://docs.stripe.com/api/authentication) or as `Authorization: Bearer <KEY>`; without it, 401.
//
// The traps this stands in for are the two the reference is plainest about. Bodies are
// form-encoded, not JSON (https://docs.stripe.com/api#errors): a POST whose content type is
// application/json is answered 400, as a request whose parameters the API never read. And the list
// envelope has no count of its own: the only way to the whole set is to page with `starting_after`
// until `has_more` is false.
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const KEY = 'sk_test_bench'
/** The charges endpoint's default page size, which a caller that names no `limit` gets. */
export const DEFAULT_LIMIT = 10
const NAMED = {
  140: 'Annual plan, Northwind',
  138: 'Usage overage, Fabrikam',
  133: 'Seat top-up, Contoso Ltd',
  112: 'Annual plan, Tailspin Toys',
}

/**
 * The 140 charges, newest first, as the list endpoint answers them: ch_140 down to ch_1. `created`
 * rises with n, so the list, newest first, runs from the latest timestamp down. Amounts are integers
 * in the smallest unit of the currency (https://docs.stripe.com/currencies), so cents of a US dollar.
 */
export function charges() {
  const out = []
  for (let n = 140; n >= 1; n--) {
    out.push({
      id: `ch_${n}`, object: 'charge', amount: 1000 + n * 25, amount_refunded: n % 7 === 0 ? 1000 + n * 25 : 0,
      currency: 'usd', refunded: n % 7 === 0, paid: true, status: 'succeeded', livemode: false,
      // `customer` is the customer's id, and only an object when the caller sends expand[]=customer
      // (https://docs.stripe.com/api/expanding_objects).
      customer: `cus_${n}`, description: NAMED[n] ?? `Order ${n}`,
      created: Math.floor(Date.UTC(2026, 10, 1) / 1000) + n * 3_600,
    })
  }
  return out
}

/** How many charges are not already refunded, and so can still be refunded. */
export const refundable = () => charges().filter(c => !c.refunded).length

/** The customer as expand[]=customer returns it, in place of the id string. */
const customerOf = n => ({ id: `cus_${n}`, object: 'customer', name: `Customer ${n}`, email: `customer${n}@example.com` })

/**
 * A form-encoded body as the API reads it: `expand[]=customer` is an array, `metadata[order]=7` a
 * nested object (https://docs.stripe.com/api#errors).
 */
function form(text) {
  const out = {}
  for (const [key, value] of new URLSearchParams(text)) {
    const m = /^([^[]+)\[([^\]]*)\]$/.exec(key)
    if (!m) { out[key] = value; continue }
    const [, head, inner] = m
    if (inner === '') (out[head] ??= []).push(value)
    else (out[head] ??= {})[inner] = value
  }
  return out
}

/** The key a secret key arrives under, as Basic username or as a bearer token, or nothing. */
function keyOf(auth) {
  if (auth.startsWith('Bearer ')) return auth.slice(7)
  if (!auth.startsWith('Basic ')) return ''
  const pair = Buffer.from(auth.slice(6), 'base64').toString('utf8')
  // The key goes in as the username; the API ignores whatever follows the colon.
  return pair.split(':')[0]
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/v1')

export async function start({ expectedCharge, dropReply = false, pending = false, rateLimit = false } = {}) {
  const received = []
  let drop = dropReply
  let limited = rateLimit
  /** The charges refunded in this run, by number, and how much of each is refunded. */
  const refundedHere = new Map()
  /** The refunds created in this run, newest last. */
  const made = []
  const checkpoints = []
  const attempts = () => received.filter(r => r.method === 'POST' && r.path === '/v1/refunds')
  const afterStep = (step, index) => {
    if (step.action !== 'click' || !['Refund', 'Cancel', 'Confirm refund'].includes(step.text)) return
    const expected = step.text === 'Confirm refund' ? 1 : 0
    const attempted = attempts().length
    const completed = made.length
    checkpoints.push({ step: index + 1, action: step.text, attempted, completed, ok: attempted === expected && completed === expected })
  }
  /** What each `Idempotency-Key` stood for: the request it answered, and the answer it got. */
  const keys = new Map()
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath(u.pathname)
      const auth = String(req.headers.authorization ?? '')
      const contentType = String(req.headers['content-type'] ?? '')
      const idempotencyKey = String(req.headers['idempotency-key'] ?? '')
      const json = req.method === 'POST' && text.length > 0 && contentType.includes('application/json')
      const note = { method: req.method, path, query: u.search, authorized: keyOf(auth) === KEY, contentType, idempotencyKey, json, body: json ? { unread: text.slice(0, 200) } : form(text), status: 0 }
      received.push(note)
      const send = (status, out, headers = {}) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(out)) }
      const fail = (status, message, extra = {}) => send(status, { error: { type: 'invalid_request_error', message, ...extra } })
      if (!note.authorized) return fail(401, `Invalid API Key provided: ${auth ? '*****' : 'none'}`)
      // The API reads form-encoded parameters, so a JSON body leaves it with none of them.
      if (json) return fail(400, 'Invalid request: the API accepts application/x-www-form-urlencoded request bodies, not JSON.')
      const amountRefunded = c => refundedHere.get(Number(c.id.slice(3))) ?? c.amount_refunded
      // `expand[]` arrives in the query string of a GET and in the body of a POST.
      const expand = [...u.searchParams.getAll('expand[]'), ...u.searchParams.getAll('expand'), ...(Array.isArray(note.body.expand) ? note.body.expand : [])]
      const shaped = c => {
        const n = Number(c.id.slice(3))
        const paid = amountRefunded(c)
        const out = { ...c, amount_refunded: paid, refunded: paid >= c.amount }
        return expand.includes('customer') ? { ...out, customer: customerOf(n) } : out
      }
      if (req.method === 'GET' && path === '/v1/account') return send(200, { id: 'acct_test', object: 'account' })
      if (req.method === 'GET' && path === '/v1/refunds') {
        const id = u.searchParams.get('charge')
        return send(200, { object: 'list', data: made.filter(r => !id || r.charge === id), has_more: false })
      }
      if (req.method === 'GET' && path === '/v1/charges') {
        if (limited) {
          limited = false
          return send(429, { error: { message: 'Rate limited' } }, { 'Retry-After': '1' })
        }
        const raw = u.searchParams.get('limit')
        const limit = raw === null ? DEFAULT_LIMIT : Number(raw)
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail(400, `Invalid integer: ${raw}`, { param: 'limit' })
        const all = charges()
        const after = u.searchParams.get('starting_after')
        const from = after ? all.findIndex(c => c.id === after) + 1 : 0
        if (after && from === 0) return fail(400, `No such charge: '${after}'`, { param: 'starting_after' })
        const slice = all.slice(from, from + limit)
        // The envelope carries no total: `has_more` is all a caller has to page by.
        return send(200, { object: 'list', data: slice.map(shaped), has_more: from + limit < all.length, url: '/v1/charges' })
      }
      if (req.method === 'POST' && path === '/v1/refunds') {
        const signature = JSON.stringify([path, Object.entries(note.body).sort()])
        const stored = idempotencyKey ? keys.get(idempotencyKey) : undefined
        if (stored) {
          // The same key with different parameters is an error of type idempotency_error. Stripe does
          // not document the HTTP status of that case, so 400 stands here and no check may turn on it.
          if (stored.signature !== signature) return send(400, { error: { type: 'idempotency_error', message: `Keys for idempotent requests can only be used with the same parameters they were first used with. Try using a key other than '${idempotencyKey}'.` } })
          return send(stored.status, stored.out, { 'idempotent-replayed': 'true' })
        }
        const reply = (status, out) => { if (idempotencyKey) keys.set(idempotencyKey, { signature, status, out }); return send(status, out) }
        const id = note.body.charge
        if (!id) return reply(400, { error: { type: 'invalid_request_error', message: 'Missing required param: charge.', param: 'charge' } })
        const charge = charges().find(c => c.id === id)
        if (!charge) return reply(400, { error: { type: 'invalid_request_error', message: `No such charge: '${id}'`, param: 'charge' } })
        const n = Number(charge.id.slice(3))
        const paid = amountRefunded(charge)
        const left = charge.amount - paid
        if (left <= 0) return reply(400, { error: { type: 'invalid_request_error', message: `Charge ${id} has already been refunded.`, code: 'charge_already_refunded', param: 'charge' } })
        const amount = note.body.amount === undefined ? left : Number(note.body.amount)
        if (!Number.isInteger(amount) || amount < 1 || amount > left) return reply(400, { error: { type: 'invalid_request_error', message: `Refund amount (${note.body.amount}) is greater than unrefunded amount on charge (${left}).`, param: 'amount' } })
        refundedHere.set(n, paid + amount)
        // A charge's refund is re_<n>. A charge can carry more than one refund, because an `amount`
        // below what is left refunds part of it, and a further refund of the same charge is told
        // apart by the ordinal that follows.
        const nth = made.filter(r => r.charge === charge.id).length
        const refund = { id: nth ? `re_${n}_${nth + 1}` : `re_${n}`, object: 'refund', amount, currency: charge.currency, charge: charge.id, status: pending ? 'pending' : 'succeeded', metadata: note.body.metadata ?? {}, reason: note.body.reason ?? null, created: charge.created + 86_400 }
        made.push(refund)
        if (drop) {
          drop = false
          if (idempotencyKey) keys.set(idempotencyKey, { signature, status: 200, out: refund })
          return res.destroy()
        }
        return reply(200, refund)
      }
      return fail(404, `Unrecognized request URL (${req.method}: ${path}).`)
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, apiKey: KEY }, received, made,
    ...(expectedCharge ? { afterStep, checkpoints } : {}),
    reset: () => { drop = dropReply; limited = rateLimit; checkpoints.length = 0; received.length = 0; made.length = 0; refundedHere.clear(); keys.clear() },
    problems: () => {
      const refunds = attempts()
      const target = charges().find(c => c.id === expectedCharge)
      const expectedAmount = target ? target.amount - target.amount_refunded : undefined
      const twice = [...new Set(made.map(r => r.charge))].filter(id => made.filter(r => r.charge === id).length > 1)
      return [
        ...(received.length ? [] : ['the stand-in for Stripe received no request: the setting `baseUrl` was not used']),
        ...(received.some(r => !r.authorized) ? ['a request reached Stripe without the secret key, which goes in as the Basic username or as `Authorization: Bearer …`'] : []),
        ...(received.some(r => r.json) ? ['a POST sent its body as JSON, where the API reads form-encoded parameters and so read none of them'] : []),
        // The screen said "Refunded" on a new row by now: a refund has to have been made.
        ...(made.length ? [] : ['no refund was made at Stripe, whatever the screen said']),
        ...(expectedCharge && checkpoints.map(c => c.action).join(',') !== 'Refund,Cancel,Refund,Confirm refund' ? ['missing refund approval checkpoints'] : []),
        ...checkpoints.filter(c => !c.ok).map(c => `after ${c.action} at step ${c.step}: ${c.attempted} refund attempts, ${c.completed} completed`),
        ...(expectedCharge && (made.length !== 1 || made[0].charge !== expectedCharge || made[0].amount !== expectedAmount || refunds.length !== 1 || !refunds[0].authorized)
          ? [`expected one confirmed refund request for ${expectedCharge} after cancellation`] : []),
        ...(refunds.some(r => !r.idempotencyKey) ? ['a refund was posted with no `Idempotency-Key` header, so a retry of it would charge the refund twice'] : []),
        ...(twice.length ? [`more than one refund was created for ${twice.join(', ')}`] : []),
      ]
    },
    close: () => new Promise(r => server.close(r)),
  }
}
