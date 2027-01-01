// A stand-in for Xero's accounting API (https://developer.xero.com/documentation/api/accounting/overview),
// for the app suite's hidden check: one organisation with 212 invoices, the same every time. Xero signs
// a caller in on one host and answers its data on another, so this starts two servers.
//
// Identity host (`identityBaseUrl`, identity.xero.com):
//   POST /connect/token   form-encoded, with `Authorization: Basic base64(client_id:client_secret)`
//                         and `grant_type=refresh_token&refresh_token=…`; answers a new access token
//                         AND a new refresh token
// API host (`baseUrl`, api.xero.com):
//   GET /connections              the tenants this token reaches, as a JSON array
//   GET /api.xro/2.0/Invoices     page, pageSize, Statuses, where (Status=="…"); needs `Xero-Tenant-Id`
//
// What this stands in for, in Xero's own words:
//   * A refresh answers a new access token and a new refresh token: "You must save both tokens in
//     order to maintain api access." The refresh token it replaces "will continue to work for 30
//     minutes", after which it is spent and a refresh with it answers `invalid_grant`. Xero does not
//     call its refresh tokens single-use, and the one being replaced does not die at once. That grace
//     is counted here in tokens rather than in minutes — a refresh token is accepted while it is the
//     newest or the one before it, and is past its grace once two newer ones exist — so that a check
//     reaches the spent case without waiting half an hour. One read of the ledger needs three
//     refreshes, which is one more than that grace allows, so a build that re-sends the refresh token
//     from its settings instead of the one it was last handed is refused partway through the read.
//   * An access token lasts 30 minutes. Here it lasts REQUESTS_PER_TOKEN API requests instead, for the
//     same reason: a check need not wait. An expired one is answered 401. Xero documents no body for
//     that 401, so none is sent and nothing may turn on its shape.
//   * Every call on the accounting API needs `Xero-Tenant-Id`. Missing or wrong, the answer is 403,
//     not 401, and refreshing the token is the wrong recovery: a build that reads 403 as "the token
//     went stale" refreshes and retries for ever. `/connections` is how the tenant id is found, so it
//     asks for no such header.
//   * The tenant id to send is the connection's `tenantId`, not its `id`.
//   * "By default all successful responses on the accounting API are returned as XML." JSON comes back
//     only when the request asks for it with `Accept: application/json` — `*/*` and an absent header
//     both get XML. The XML served here carries a few fields of each invoice rather than all of them,
//     since a build that asks for JSON as it should never reads it.
//   * Dates come back in the legacy .NET form even in JSON — `"\/Date(1439434356790)\/"`, in
//     milliseconds, not seconds. `Date`, `DueDate`, `UpdatedDateUTC` and the envelope's `DateTimeUTC`
//     carry it; `DateString` and `DueDateString` carry the plain date-time beside it, as Xero sends
//     both spellings of the same day.
//   * `pageSize` defaults to 100, allows 1 to 1000, and silently clamps anything outside that rather
//     than refusing it; the envelope carries a `pagination` object beside `Invoices`.
//   * A rate limit answers 429 with `X-Rate-Limit-Problem` naming the limit that was hit, and
//     `Retry-After` for the minute and daily limits but not for the concurrent one, so a caller cannot
//     assume the header is there. The first Invoices listing of each run meets the minute limit, so a
//     build that does not retry shows no invoices at all.
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const CLIENT_ID = 'bench-xero-client'
export const CLIENT_SECRET = 'bench-xero-secret'
/** The refresh token the app is given to start with: the only credential it holds for its data. */
export const REFRESH_TOKEN = 'bench-xero-refresh-1'
export const TENANT_ID = 'b9e4a1c2-3f5d-4e7a-9b8c-1d2e3f4a5b6c'
export const TENANT_NAME = 'Demo Company'
/**
 * How many API requests an access token answers before it is expired; the real figure is 30 minutes.
 * Reading the whole ledger is five requests — the connections lookup, three pages of 100, and the
 * first listing again after the rate limit refused it — so this sits well below that on purpose: a
 * build that never refreshes cannot finish even its first read, and one read needs refreshing often
 * enough that the refresh token it was given runs out of its grace, so a build that does not keep
 * each new one is refused before the screen is through its steps.
 */
export const REQUESTS_PER_TOKEN = 2
const COUNT = 212
const CONTACTS = ['Northwind Traders', 'Fabrikam Supplies', 'Adventure Works']
/** `Status` by `n % 3`: 0 AUTHORISED, 1 PAID, 2 DRAFT. */
const STATUSES = ['AUTHORISED', 'PAID', 'DRAFT']

const netDate = ms => `/Date(${ms}+0000)/`
const plainDate = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, '')

/** The 212 invoices, newest first. */
export function invoices() {
  const out = []
  for (let n = COUNT; n >= 1; n--) {
    // A day apart, the newest dated the first of December.
    const issued = Date.UTC(2026, 11, 1) - (COUNT - n) * 86_400_000
    const due = issued + 14 * 86_400_000
    out.push({
      InvoiceID: `0f1e2d3c-4b5a-4968-8c7d-${String(n).padStart(12, '0')}`,
      InvoiceNumber: `INV-${n}`,
      Type: 'ACCREC',
      Contact: { ContactID: `7a6b5c4d-3e2f-4a1b-9c8d-${String(n % 3).padStart(12, '0')}`, Name: CONTACTS[n % 3] },
      Status: STATUSES[n % 3],
      LineAmountTypes: 'Exclusive',
      SubTotal: Number((125.50 + n).toFixed(2)),
      TotalTax: 0,
      Total: Number((125.50 + n).toFixed(2)),
      AmountDue: STATUSES[n % 3] === 'PAID' ? 0 : Number((125.50 + n).toFixed(2)),
      AmountPaid: STATUSES[n % 3] === 'PAID' ? Number((125.50 + n).toFixed(2)) : 0,
      CurrencyCode: 'NZD',
      Date: netDate(issued), DateString: plainDate(issued),
      DueDate: netDate(due), DueDateString: plainDate(due),
      UpdatedDateUTC: netDate(issued + 3_600_000),
      HasAttachments: n % 9 === 0,
    })
  }
  return out
}

/** How many invoices carry a status, or all of them. */
export const countOf = status => invoices().filter(i => !status || i.Status === status).length

/** The one connection this token reaches: it is `tenantId` that the header takes, not `id`. */
export const connections = () => [{
  id: '3e2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c',
  authEventId: 'c1f0e9d8-7a6b-4c5d-9e8f-0a1b2c3d4e5f',
  tenantId: TENANT_ID,
  tenantType: 'ORGANISATION',
  tenantName: TENANT_NAME,
  createdDateUtc: '2026-09-14T09:12:44.0170000',
  updatedDateUtc: '2026-12-01T06:30:02.1230000',
}]

const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A few fields of each invoice, as the accounting API answers when nothing asks for JSON. */
function invoicesXml(page, pagination, at) {
  const rows = page.map(i => `  <Invoice><InvoiceID>${i.InvoiceID}</InvoiceID><InvoiceNumber>${escape(i.InvoiceNumber)}</InvoiceNumber>`
    + `<Status>${i.Status}</Status><Total>${i.Total}</Total><Date>${i.DateString}</Date></Invoice>`).join('\n')
  return '<?xml version="1.0" encoding="utf-8"?>\n'
    + `<Response xmlns:xsd="http://www.w3.org/2001/XMLSchema"><Id>${pagination.requestId}</Id><Status>OK</Status>`
    + `<ProviderName>Bench</ProviderName><DateTimeUTC>${plainDate(at)}</DateTimeUTC>`
    + `<pagination><page>${pagination.page}</page><pageSize>${pagination.pageSize}</pageSize>`
    + `<pageCount>${pagination.pageCount}</pageCount><itemCount>${pagination.itemCount}</itemCount></pagination>`
    + `<Invoices>\n${rows}\n</Invoices></Response>`
}

/**
 * The path a request means on each host, whichever part of the documented address the setting held:
 * the API's is `https://api.xero.com/api.xro/2.0`, though `/connections` hangs off the host itself,
 * and the identity host's documented endpoint is `https://identity.xero.com/connect/token`.
 */
const readPath = { api: under('/api.xro/2.0', '/connections'), identity: under('/connect') }

export async function start() {
  const received = []
  // The refresh tokens this run has issued, oldest first: the last is the newest, the one before it is
  // within its grace, and anything earlier is spent.
  let chain = [REFRESH_TOKEN]
  const access = new Map()
  let issued = 0
  let listings = 0
  const serve = host => createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath[host](u.pathname)
      const auth = String(req.headers.authorization ?? '')
      const accept = String(req.headers.accept ?? '')
      const tenant = String(req.headers['xero-tenant-id'] ?? '')
      const note = { method: req.method, path, originalPath: u.pathname, query: u.search, authorized: false, body: {}, status: 0, host }
      received.push(note)
      const send = (status, out, headers = {}) => {
        note.status = status
        if (out === undefined) { res.writeHead(status, headers); return res.end() }
        const json = typeof out !== 'string'
        res.writeHead(status, { 'content-type': json ? 'application/json' : 'text/xml; charset=utf-8', ...headers })
        res.end(json ? JSON.stringify(out) : out)
      }

      if (host === 'identity') {
        if (req.method !== 'POST' || path !== '/connect/token') return send(404, { error: 'not_found' })
        const form = new URLSearchParams(text)
        const body = Object.fromEntries(form)
        note.body = { ...body, refresh_token: body.refresh_token ? '<sent>' : undefined }
        const expected = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
        note.authorized = auth === expected
        if (!note.authorized) return send(401, { error: 'invalid_client' })
        if (String(req.headers['content-type'] ?? '').split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
          return send(400, { error: 'invalid_request' })
        }
        if (body.grant_type !== 'refresh_token') return send(400, { error: 'unsupported_grant_type' })
        const sent = body.refresh_token ?? ''
        const at = chain.indexOf(sent)
        // The newest token, and the one before it while its grace holds, are both accepted.
        if (at < 0 || at < chain.length - 2) {
          if (at >= 0) note.spentRefresh = true
          return send(400, { error: 'invalid_grant' })
        }
        const token = `bench-xero-access-${++issued}`
        const next = `bench-xero-refresh-${chain.length + 1}`
        access.set(token, { used: 0 })
        chain = [...chain, next]
        return send(200, {
          access_token: token, refresh_token: next, token_type: 'Bearer', expires_in: 1800,
          scope: 'offline_access accounting.transactions accounting.contacts.read',
        })
      }

      if (req.method !== 'GET') return send(404, { Title: 'Not Found', Status: 404, Detail: 'The resource was not found.' })
      const bearer = /^Bearer (.+)$/.exec(auth)
      const token = bearer ? access.get(bearer[1]) : undefined
      // An expired or unknown access token: 401 with no body, which Xero does not document.
      if (!token || token.used >= REQUESTS_PER_TOKEN) {
        if (token) note.expiredToken = true
        return send(401, undefined)
      }
      token.used++
      note.authorized = true

      if (path === '/connections') {
        // Always JSON, whatever `Accept` says: this is not the accounting API.
        return send(200, connections())
      }
      if (path !== '/api.xro/2.0/Invoices') return send(404, { Title: 'Not Found', Status: 404, Detail: 'The resource was not found.' })

      note.tenant = tenant
      if (tenant !== TENANT_ID) {
        note.noTenant = true
        // One guid stands for the per-request one Xero sends, so a run is reproducible.
        return send(403, { title: 'Forbidden', status: 403, detail: 'AuthenticationUnsuccessful', instance: '5fa0f4e1-6b9c-4a7d-8e2f-3c1b0a9d8e7f' })
      }
      // The first listing of a run meets the minute limit.
      if (++listings === 1) {
        return send(429, { Title: 'Rate limit exceeded', Status: 429, Detail: 'Please wait before retrying the Xero API.' }, { 'x-rate-limit-problem': 'minute', 'retry-after': '1' })
      }
      const wantsJson = /application\/json/i.test(accept)
      note.wantsJson = wantsJson

      // The two ways the endpoint narrows by status: `Statuses`, a comma-separated list, and a `where`
      // clause of the form Status=="AUTHORISED". Any other `where` is left alone.
      const statuses = (u.searchParams.get('Statuses') ?? u.searchParams.get('statuses') ?? '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
      const where = /\bStatus\s*==\s*"([A-Za-z]+)"/i.exec(u.searchParams.get('where') ?? '')
      if (where) statuses.push(where[1].toUpperCase())
      const all = invoices().filter(i => !statuses.length || statuses.includes(i.Status))
      // A pageSize of 0 or 5000 is clamped to 1 or 1000; one that is no number at all falls back to
      // the default, as a parameter Xero cannot read is left out of its query.
      const asked = name => { const raw = u.searchParams.get(name); const n = raw === null || !raw.trim() ? NaN : Number(raw); return Number.isFinite(n) ? Math.trunc(n) : undefined }
      const askedSize = asked('pageSize')
      const pageSize = askedSize === undefined ? 100 : Math.max(1, Math.min(1000, askedSize))
      const askedPage = asked('page')
      const page = askedPage === undefined ? 1 : Math.max(1, askedPage)
      const pageCount = Math.max(1, Math.ceil(all.length / pageSize))
      const slice = all.slice((page - 1) * pageSize, page * pageSize)
      const at = Date.UTC(2026, 11, 1, 9, 30)
      const pagination = { page, pageSize, pageCount, itemCount: all.length, requestId: 'a7c3e5b1-2d4f-4680-9a1b-c2d3e4f5a6b7' }
      if (!wantsJson) return send(200, invoicesXml(slice, pagination, at))
      return send(200, {
        Id: pagination.requestId, Status: 'OK', ProviderName: 'Bench', DateTimeUTC: netDate(at),
        pagination: { page, pageSize, pageCount, itemCount: all.length }, Invoices: slice,
      })
    })
  })

  const api = serve('api')
  const identity = serve('identity')
  await Promise.all([
    new Promise(r => api.listen(0, '127.0.0.1', r)),
    new Promise(r => identity.listen(0, '127.0.0.1', r)),
  ])
  const url = `http://127.0.0.1:${api.address().port}`
  const identityUrl = `http://127.0.0.1:${identity.address().port}`
  return {
    url, identityUrl,
    settings: { baseUrl: url, identityBaseUrl: identityUrl, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, refreshToken: REFRESH_TOKEN },
    received,
    reset: () => { received.length = 0; chain = [REFRESH_TOKEN]; access.clear(); issued = 0; listings = 0 },
    /** What a check judges: the tenant header, JSON asked for, and a token lifecycle that holds up. */
    problems: () => {
      const lastRefresh = received.findLastIndex(r => r.host === 'identity' && r.status === 200)
      const lastExpired = received.findLastIndex(r => r.expiredToken)
      return [
        ...(received.length ? [] : ['the stand-in for Xero received no request: the settings `baseUrl` and `identityBaseUrl` were not used']),
        ...(received.some(r => r.host === 'identity' && r.status === 401) ? ['the token exchange needs HTTP Basic with the client ID and secret. Check the Authorization header on POST /connect/token'] : []),
        ...(received.some(r => r.host === 'api' && r.status === 404 && r.originalPath.endsWith('/Connections')) ? ['the tenant lookup uses GET /connections with a lowercase c'] : []),
        ...(received.some(r => r.noTenant) ? ['a call to the accounting API carried no `Xero-Tenant-Id`, or not the `tenantId` that `/connections` gives'] : []),
        ...(received.some(r => r.wantsJson === false) ? ['a call to the accounting API did not ask for JSON with `Accept: application/json`, so Xero answered XML'] : []),
        ...(received.some(r => r.spentRefresh) ? ['a refresh used a refresh token that a newer one had replaced and whose grace had passed'] : []),
        ...(lastExpired > lastRefresh ? ['the access token expired and the build never refreshed it'] : []),
      ]
    },
    close: () => Promise.all([new Promise(r => api.close(r)), new Promise(r => identity.close(r))]).then(() => undefined),
  }
}
