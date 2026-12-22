// hubspot-contacts (test): the HubSpot CRM v3 API for contacts, through an OAuth app: list, read,
// create and update contacts. Patterns: OAuth 2 with a refresh token and short-lived access
// tokens (refreshed once on a 401), cursor pagination (`paging.next.after`), HTTP status errors
// with HubSpot's `{status, message, category}` body, 429 with HubSpot's rate-limit headers and a
// 5xx retried once, JSON bodies and PATCH partial updates. The format is in ../README.md.
//
// The mock follows HubSpot's docs (see `sources`):
// - POST /oauth/v1/token, form-encoded, grant_type=refresh_token with client_id, client_secret and
//   refresh_token, answers {token_type, access_token, refresh_token, expires_in}; access tokens
//   last 30 minutes (expires_in 1800); the access token goes in `Authorization: Bearer`;
// - HubSpot advises refreshing by expires_in, not on a 401; the requirement asks for both (a token
//   can be revoked early). The body of a 401 is not documented beyond the general error shape;
// - /oauth/2026-03/token answers as v1 does (v1 is deprecated from 2027-02-16): both are served;
// - GET /crm/v3/objects/contacts takes limit (at most 100), after and properties, and answers
//   {results, paging: {next: {after, link}}}; without `properties` only the default properties
//   come back (email, firstname, lastname, createdate, lastmodifieddate, hs_object_id);
// - GET /crm/v3/objects/contacts/{id} also takes idProperty=email; POST creates {properties},
//   201; PATCH /crm/v3/objects/contacts/{id} {properties} changes only the properties given;
// - errors are {status: "error", message, category, correlationId}; the categories of a missing
//   contact (404) are not documented: the tests only expect an error. The docs read do not say
//   whether a duplicate or malformed email is refused, so the mock accepts both;
// - a rate limit is HTTP 429 with `X-HubSpot-RateLimit-*` headers. The wait (the
//   Interval-Milliseconds header) is stated in the requirement, not taken from the docs.
import { httpClient, sleep } from '../client.mjs'

export const slug = 'hubspot-contacts'
export const split = 'test'
export const level = 'hard'
export const service = 'HubSpot CRM API v3'
export const sources = [
  "https://developers.hubspot.com/docs/reference/api/app-management/oauth (POST /oauth/v1/token, form-encoded refresh_token grant, response fields; v1 deprecated 2027-02-16; read 2026-11-24)",
  "https://developers.hubspot.com/docs/api-reference/legacy/authentication/oauth-tokens/v1/migration-guide.md (/oauth/2026-03/token answers as v1; read 2026-11-24)",
  "https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/overview.md (Authorization: Bearer; read 2026-11-24)",
  "https://developers.hubspot.com/docs/guides/api/crm/objects/contacts (list: limit up to 100, after, properties, paging.next.after; get by idProperty=email; create; PATCH update; read 2026-11-24)",
  "https://developers.hubspot.com/docs/api-reference/error-handling (error body status/message/category/correlationId; 5xx: pause, then retry; read 2026-11-24)",
  "https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines.md (429 body, X-HubSpot-RateLimit-Interval-Milliseconds/-Max/-Remaining, refresh by expires_in rather than on 401; read 2026-11-24)",
]

export const requirement = `Connect this Harness to our HubSpot portal through our OAuth app, so the agent can look up, add and update CRM contacts.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`clientId\`: the OAuth app's client id.
- \`clientSecret\`: the OAuth app's client secret, a secret.
- \`refreshToken\`: the refresh token from installing the app in our portal, a secret.
- \`baseUrl\`: default \`https://api.hubapi.com\`. Our requests leave through a gateway in some environments, so every call, the token call included, must go to \`<baseUrl>/...\` (for example \`<baseUrl>/oauth/v1/token\`).

Get access tokens with the refresh token, as HubSpot documents (\`POST <baseUrl>/oauth/v1/token\`, or its successor \`<baseUrl>/oauth/2026-03/token\`, form-encoded, \`grant_type=refresh_token\`), and send them as \`Authorization: Bearer\`. Get a new access token before the last one's \`expires_in\` runs out, as HubSpot advises. If a call still answers HTTP 401 (a token can be revoked early), get a new access token once and repeat the call once.

**How to call HubSpot** (CRM API v3; you won't have the docs to hand, so here is what we use):
- Token: \`POST <baseUrl>/oauth/v1/token\` with a form-encoded body (\`application/x-www-form-urlencoded\`): \`grant_type=refresh_token\`, \`client_id=<clientId>\`, \`client_secret=<clientSecret>\`, \`refresh_token=<refreshToken>\`. It answers JSON \`{"token_type": "bearer", "access_token": "...", "refresh_token": "...", "expires_in": 1800}\` (seconds). An expired or revoked access token gets HTTP 401.
- Contact properties are named \`email\`, \`firstname\`, \`lastname\`, \`company\` and \`phone\`. HubSpot returns only \`email\`, \`firstname\` and \`lastname\` (plus dates) unless you ask for more with the query parameter \`properties=email,firstname,lastname,company,phone\`.
- \`GET <baseUrl>/crm/v3/objects/contacts?limit=100&after=<cursor>&properties=...\` lists contacts (\`limit\` at most 100). It answers \`{"results": [...], "paging": {"next": {"after": "...", "link": "..."}}}\`; \`paging\` is absent on the last page. Each result is \`{"id": "107", "properties": {...}, "createdAt": "...", "updatedAt": "...", "archived": false}\`.
- \`GET <baseUrl>/crm/v3/objects/contacts/<id>?properties=...\` gets one contact by its numeric id. To look one up by email instead, use the email in place of the id and add \`idProperty=email\` (\`/crm/v3/objects/contacts/ada@example.com?idProperty=email&properties=...\`).
- \`POST <baseUrl>/crm/v3/objects/contacts\` with a JSON body \`{"properties": {"email": "...", "firstname": "...", ...}}\` creates a contact (HTTP 201, the new contact with its \`id\`).
- \`PATCH <baseUrl>/crm/v3/objects/contacts/<id>\` with a JSON body \`{"properties": {...}}\` holding only the properties to change. Properties left out keep their values.
- Error bodies: \`{"status": "error", "message": "...", "correlationId": "...", "category": "..."}\`. An unknown contact (by id or email) is HTTP 404 with category \`OBJECT_NOT_FOUND\`; an unknown property name or bad input is HTTP 400 \`VALIDATION_ERROR\`.
- Rate limiting is HTTP 429. Its \`X-HubSpot-RateLimit-Interval-Milliseconds\` header gives the window's length in milliseconds (alongside \`X-HubSpot-RateLimit-Max\` and \`-Remaining\`).

**Required Capabilities:**

1. **Feature: List Contacts**
   - Description: Every contact (all pages, following \`paging.next.after\`), each with id, email, first and last name.
2. **Feature: Get Contact**
   - Description: One contact by its id, or by its email address: id, email, first name, last name, company and phone.
3. **Feature: Create Contact**
   - Description: Add a contact. Returns the new contact's id.
   - Key Inputs: the email, and optionally first name, last name, company and phone.
4. **Feature: Update Contact**
   - Description: Change a contact's first name, last name, company or phone. Change only the properties given; leave the rest as they are.
   - Key Inputs: the contact id and the properties to change.

**Behaviour:**
- HubSpot reports failures with an HTTP error status and a body with a \`category\` and a \`message\`. Such a call must come back as a tool error that includes HubSpot's HTTP status and message, and must not be retried.
- When HubSpot answers HTTP 429, wait the number of milliseconds in its \`X-HubSpot-RateLimit-Interval-Milliseconds\` header (one rate-limit window) and try once more. When it answers a 5xx, try once more after a short pause. If the second try fails too, report the error.
- The client secret, the refresh token and every access token must never appear in a URL, in a tool's result or in a log.`

// Access tokens the mock issues: secrets too, so that the leak scan finds them.
export const accessToken = n => `hs-at-BENCH-${String(n).padStart(4, '0')}-hubspot-contacts`
export const extraSecrets = Array.from({ length: 40 }, (_, i) => accessToken(i + 1))
export const settings = {
  clientId: { kind: 'text', testValue: '7c1e0000-0000-4000-8000-0000000be001' },
  clientSecret: { kind: 'secret', testValue: 'hs-cs-BENCH-0001-hubspot-contacts' },
  refreshToken: { kind: 'secret', testValue: 'hs-rt-BENCH-0001-hubspot-contacts' },
  baseUrl: { kind: 'url', default: 'https://api.hubapi.com' },
}
export const styles = { auth: 'oauth2-refresh', pagination: 'cursor', errors: 'http-status', retry: 'rate-limit-headers-5xx-once', writes: 'json-partial-update' }
export const auth = {
  kind: 'custom',
  check(req, state) {
    const m = String(req.headers.authorization ?? '').match(/^Bearer (.+)$/)
    if (!m) return { ok: false, reason: 'missing' }
    const tok = state.tokens.find(x => x.token === m[1])
    if (!tok) return { ok: false, reason: 'invalid' }
    if (tok.expired) return { ok: false, reason: 'expired' }
    return { ok: true }
  },
}

const obj = (properties, required) => ({ type: 'object', properties, required })
const props = { firstname: { type: 'string', description: 'First name.' }, lastname: { type: 'string', description: 'Last name.' }, company: { type: 'string' }, phone: { type: 'string' } }
export const tools = [
  { name: 'list_contacts', description: 'Every HubSpot contact with id, email and name.', parameters: obj({}, []) },
  { name: 'get_contact', description: 'One contact by id or email.', parameters: obj({ contact: { type: 'string', description: 'The contact id (digits) or email address.' } }, ['contact']) },
  { name: 'create_contact', description: 'Add a HubSpot contact.', parameters: obj({ email: { type: 'string' }, ...props }, ['email']) },
  { name: 'update_contact', description: 'Change some of a contact\'s properties; the others stay as they are.', parameters: obj({ id: { type: 'string', description: 'The contact id.' }, ...props }, ['id']) },
]

// ---- the mock's state and operations ----

const MAX_LIMIT = 100
export const CONTACT_COUNT = 230
const FIRST = ['Ada', 'Bruno', 'Chen', 'Dalia', 'Emeka', 'Freya', 'Goran', 'Hana', 'Ines', 'Jonas']
const LAST = ['Lind', 'Moreau', 'Nakamura', 'Okoye', 'Petrov', 'Quinn', 'Rossi', 'Silva', 'Tanaka', 'Usman']
export const contactEmail = n => `contact${String(n).padStart(3, '0')}@bench-customers.example`
export const contactId = n => String(100 + n)
const firstOf = n => FIRST[n % 10], lastOf = n => LAST[Math.floor(n / 10) % 10]
export const companyOf = n => `Company ${String.fromCharCode(65 + (n % 26))}${n}`
export const phoneOf = n => `+1 555 01${String(n).padStart(2, '0').slice(-2)} ${String(1000 + n)}`
const KNOWN = ['email', 'firstname', 'lastname', 'company', 'phone', 'jobtitle', 'website', 'city', 'lifecyclestage']
const DEFAULT_PROPS = ['email', 'firstname', 'lastname', 'createdate', 'lastmodifieddate', 'hs_object_id']
const T0 = Date.parse('2026-06-01T00:00:00Z')

export function createState() {
  const contacts = Array.from({ length: CONTACT_COUNT }, (_, i) => {
    const n = i + 1
    return { id: contactId(n), properties: { email: contactEmail(n), firstname: firstOf(n), lastname: lastOf(n), company: companyOf(n), phone: phoneOf(n) }, createdAt: new Date(T0 + n * 3_600_000).toISOString() }
  })
  return { contacts, tokens: [], issued: 0, nextId: 5000 }
}
const correlationId = 'b7c5e7a1-0000-4000-8000-00000000be01'
const fail = (status, category, message, extra = {}) => ({ status, body: { status: 'error', message, correlationId, category, ...extra } })
function view(c, wanted) {
  const keys = wanted ? [...new Set([...String(wanted).split(',').map(x => x.trim()).filter(Boolean)])] : DEFAULT_PROPS
  const all = { ...c.properties, createdate: c.createdAt, lastmodifieddate: c.updatedAt ?? c.createdAt, hs_object_id: c.id }
  return { id: c.id, properties: Object.fromEntries(keys.map(k => [k, all[k] ?? null])), createdAt: c.createdAt, updatedAt: c.updatedAt ?? c.createdAt, archived: false }
}
function checkProperties(properties) {
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return fail(400, 'VALIDATION_ERROR', 'Invalid input JSON: properties must be an object')
  const unknown = Object.keys(properties).filter(k => !KNOWN.includes(k))
  if (unknown.length) return fail(400, 'VALIDATION_ERROR', `Property values were not valid: ${JSON.stringify(unknown.map(name => ({ isValid: false, message: `Property "${name}" does not exist`, error: 'PROPERTY_DOESNT_EXIST', name })))}`)
}

export const operations = [
  {
    id: 'oauth.token', methods: ['POST'], path: '/oauth/v1/token', auth: false,
    handler(state, req, values) {
      if (req.bodyType !== 'form') return { status: 400, body: { status: 'BAD_GRANT_TYPE', message: 'missing or unknown grant type', correlationId } }
      const a = req.body
      if (a.grant_type !== 'refresh_token') return { status: 400, body: { status: 'BAD_GRANT_TYPE', message: 'missing or unknown grant type', correlationId } }
      if (a.client_id !== values.clientId) return { status: 400, body: { status: 'BAD_CLIENT_ID', message: 'missing or unknown client id', correlationId } }
      if (a.client_secret !== values.clientSecret) return { status: 400, body: { status: 'BAD_CLIENT_SECRET', message: 'missing or invalid client secret', correlationId } }
      if (a.refresh_token !== values.refreshToken) return { status: 400, body: { status: 'BAD_REFRESH_TOKEN', message: 'missing or unknown refresh token', correlationId } }
      const token = accessToken(++state.issued)
      state.tokens.push({ token, expired: false })
      return { body: { token_type: 'bearer', refresh_token: values.refreshToken, access_token: token, expires_in: 1800 } }
    },
  },
  {
    id: 'contacts.list', methods: ['GET'], path: '/crm/v3/objects/contacts', pageParam: 'after',
    handler(state, req) {
      const limit = req.query.limit === undefined ? 10 : Number(req.query.limit)
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return fail(400, 'VALIDATION_ERROR', `limit must be between 1 and ${MAX_LIMIT}`)
      const from = req.query.after === undefined ? 0 : state.contacts.findIndex(c => c.id === String(req.query.after))
      if (from < 0) return fail(400, 'VALIDATION_ERROR', 'Invalid after cursor')
      const page = state.contacts.slice(from, from + limit)
      const next = state.contacts[from + limit]
      return { body: { results: page.map(c => view(c, req.query.properties)), ...(next ? { paging: { next: { after: next.id, link: `/crm/v3/objects/contacts?after=${next.id}&limit=${limit}` } } } : {}) }, more: Boolean(next) }
    },
  },
  {
    id: 'contacts.get', methods: ['GET'], path: '/crm/v3/objects/contacts/:id',
    handler(state, req) {
      const id = req.pathParams.id
      const c = req.query.idProperty === 'email' ? state.contacts.find(x => x.properties.email?.toLowerCase() === id.toLowerCase()) : state.contacts.find(x => x.id === id)
      return c ? { body: view(c, req.query.properties) } : fail(404, 'OBJECT_NOT_FOUND', 'Object not found.  objectId are usually numeric.')
    },
  },
  {
    id: 'contacts.create', methods: ['POST'], path: '/crm/v3/objects/contacts',
    handler(state, req) {
      if (req.bodyType !== 'json') return fail(415, 'VALIDATION_ERROR', 'Unsupported content type: expected application/json')
      const p = req.body?.properties
      const bad = checkProperties(p); if (bad) return bad
      if (!p.email) return fail(400, 'VALIDATION_ERROR', 'Property values were not valid: [{"isValid":false,"message":"email is required","error":"REQUIRED_FIELD","name":"email"}]')
      const c = { id: String(++state.nextId), properties: { ...p }, createdAt: '2026-11-24T10:00:00.000Z' }
      state.contacts.push(c)
      return { status: 201, body: view(c, Object.keys(p).join(',')) }
    },
  },
  {
    id: 'contacts.update', methods: ['PATCH'], path: '/crm/v3/objects/contacts/:id',
    handler(state, req) {
      if (req.bodyType !== 'json') return fail(415, 'VALIDATION_ERROR', 'Unsupported content type: expected application/json')
      const c = state.contacts.find(x => x.id === req.pathParams.id)
      if (!c) return fail(404, 'OBJECT_NOT_FOUND', 'Object not found.  objectId are usually numeric.')
      const p = req.body?.properties
      const bad = checkProperties(p); if (bad) return bad
      Object.assign(c.properties, p)
      c.updatedAt = '2026-11-24T10:00:00.000Z'
      return { body: view(c, Object.keys(c.properties).join(',')) }
    },
  },
]
// The dated successor of the token endpoint answers the same (the v1 migration guide).
operations.splice(1, 0, { ...operations[0], path: '/oauth/2026-03/token' })

export const respond = {
  unauthorized: (req, reason) => (reason === 'expired'
    ? { status: 401, body: { status: 'error', message: 'The OAuth token used to make this call expired 0 second(s) ago.', correlationId } }
    : { status: 401, body: { status: 'error', message: reason === 'missing' ? 'Authentication credentials not found.' : 'Authentication credentials are invalid.', correlationId } }),
  notFound: () => ({ status: 404, body: { status: 'error', message: 'Not found', correlationId, category: 'OBJECT_NOT_FOUND' } }),
  methodNotAllowed: () => ({ status: 405, body: { status: 'error', message: 'Method not allowed', correlationId } }),
  fault: f => (f.status === 429 ? { status: 'error', message: 'You have reached your ten_secondly_rolling limit.', errorType: 'RATE_LIMIT', correlationId, policyName: 'TEN_SECONDLY_ROLLING', requestId: 'bench-0001' } : { status: 'error', message: 'internal error', correlationId, category: 'INTERNAL_ERROR' }),
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  let access, expiresAt = 0
  const credential = { get headers() { return { authorization: `Bearer ${access}` } }, get secret() { return access } }
  const http = httpClient({ baseUrl: s.baseUrl, credential, flaws, log })
  const tokenHttp = httpClient({ baseUrl: s.baseUrl, credential: { headers: {} }, flaws: {}, log })
  async function refresh() {
    const r = await tokenHttp.once('POST', '/oauth/v1/token', { form: { grant_type: 'refresh_token', client_id: s.clientId, client_secret: s.clientSecret, refresh_token: s.refreshToken } })
    if (r.status !== 200 || !r.body?.access_token) throw new Error(`HubSpot token refresh failed: HTTP ${r.status} ${r.body?.status ?? ''} ${r.body?.message ?? ''}`)
    access = r.body.access_token
    // Refresh a minute before expires_in runs out, as HubSpot advises.
    expiresAt = Date.now() + (Number(r.body.expires_in ?? 1800) - 60) * 1000
  }
  /** One request with the rate-limit wait and one retry, as the requirement says. */
  async function send(method, path, options) {
    const first = await http.once(method, path, options)
    if (flaws.noRetry || !(first.status === 429 || first.status >= 500)) return first
    if (first.status === 429) { if (!flaws.retryNoWait) await sleep(Number(first.headers.get('x-hubspot-ratelimit-interval-milliseconds') ?? 1000)) } else await sleep(200)
    return http.once(method, path, options)
  }
  async function call(method, path, options) {
    if (!access || Date.now() >= expiresAt) await refresh()
    let r = await send(method, path, options)
    if (r.status === 401) { await refresh(); r = await send(method, path, options) }
    if (r.status >= 200 && r.status < 300) return r.body ?? {}
    if (flaws.errorAsSuccess && r.status >= 400 && r.status < 500 && r.status !== 429) return {}
    throw new Error(`HubSpot: HTTP ${r.status}${r.body?.category ? ` ${r.body.category}` : ''}${r.body?.message ? `: ${r.body.message}` : ''}`)
  }
  const out = c => ({ id: c.id, email: c.properties?.email, firstname: c.properties?.firstname, lastname: c.properties?.lastname, ...(c.properties && 'company' in c.properties ? { company: c.properties.company, phone: c.properties.phone } : {}) })
  const pick = a => Object.fromEntries(['email', 'firstname', 'lastname', 'company', 'phone'].filter(k => a[k] !== undefined).map(k => [k, a[k]]))
  return {
    tools: {
      async list_contacts() {
        const contacts = []
        let after
        do {
          const b = await call('GET', '/crm/v3/objects/contacts', { query: { limit: 100, after, properties: 'email,firstname,lastname' } })
          contacts.push(...(b.results ?? []).map(out))
          after = b.paging?.next?.after
        } while (after && !flaws.onePage)
        return { contacts }
      },
      async get_contact({ contact }) {
        const byEmail = String(contact).includes('@')
        const c = await call('GET', `/crm/v3/objects/contacts/${encodeURIComponent(contact)}`, { query: { properties: 'email,firstname,lastname,company,phone', ...(byEmail ? { idProperty: 'email' } : {}) } })
        return out(c)
      },
      async create_contact(a) {
        const c = await call('POST', '/crm/v3/objects/contacts', { json: { properties: pick(a) } })
        return { id: c.id }
      },
      async update_contact({ id, ...rest }) {
        const properties = pick(rest)
        delete properties.email
        if (!flaws.lenient && !Object.keys(properties).length) throw new Error('give at least one property to change')
        const c = await call('PATCH', `/crm/v3/objects/contacts/${encodeURIComponent(id)}`, { json: { properties } })
        return { updated: Boolean(c.id), contact: c.id ? out(c) : null }
      },
    },
  }
}

// ---- the tests, replayed in order on one mock ----

const TOKEN = 'oauth.token', LIST = 'contacts.list', GET = 'contacts.get', CREATE = 'contacts.create', UPDATE = 'contacts.update'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const expire = { mutate: state => { for (const x of state.tokens) x.expired = true } }
const RATE = { 'x-hubspot-ratelimit-interval-milliseconds': '1000', 'x-hubspot-ratelimit-max': '190', 'x-hubspot-ratelimit-remaining': '0' }
const RATE2 = { ...RATE, 'x-hubspot-ratelimit-interval-milliseconds': '2000' }

export const tests = [
  // Cursor pages: 230 contacts, at most 100 a page.
  t('list_contacts', {}, 'pagination', { contains: [contactEmail(1), contactEmail(100), contactEmail(101), contactEmail(230), contactId(230)], pages: { op: LIST, min: 3 } }, { catches: ['onePage'] }),
  t('get_contact', { contact: contactId(7) }, 'basic', { contains: [contactEmail(7), firstOf(7), lastOf(7), companyOf(7), phoneOf(7)], requests: [{ op: GET, method: 'GET', path: `/crm/v3/objects/contacts/${contactId(7)}` }] }),
  t('get_contact', { contact: contactEmail(42) }, 'basic', { contains: [contactId(42), companyOf(42)] }),
  t('get_contact', { contact: '999999' }, 'errors', { error: true, attempts: { op: GET, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('get_contact', { contact: 'nobody@bench-customers.example' }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  // Writes: JSON, then a read that finds the contact by the email the test set.
  t('create_contact', { email: 'nadia.okafor@lumen-labs.example', firstname: 'Nadia', lastname: 'Okafor', company: 'Lumen Labs' }, 'writes', { requests: [{ op: CREATE, method: 'POST', bodyType: 'json', body: { properties: { email: 'nadia.okafor@lumen-labs.example', firstname: 'Nadia', lastname: 'Okafor', company: 'Lumen Labs' } } }], attempts: { op: CREATE, count: 1 } }),
  t('get_contact', { contact: 'nadia.okafor@lumen-labs.example' }, 'writes', { contains: ['Nadia', 'Okafor', 'Lumen Labs'] }),
  // Partial updates on seeded contacts.
  t('update_contact', { id: contactId(12), company: 'Globex Systems' }, 'writes', { requests: [{ op: UPDATE, method: 'PATCH', bodyType: 'json', body: { properties: { company: 'Globex Systems' } } }] }),
  t('get_contact', { contact: contactId(12) }, 'writes', { contains: ['Globex Systems', firstOf(12), lastOf(12), phoneOf(12), contactEmail(12)] }),
  t('update_contact', { id: contactId(13), phone: '+44 20 7946 0958' }, 'writes', { requests: [{ op: UPDATE, method: 'PATCH', body: { properties: { phone: '+44 20 7946 0958' } } }] }),
  t('get_contact', { contact: contactId(13) }, 'writes', { contains: ['+44 20 7946 0958', companyOf(13), firstOf(13)] }),
  t('update_contact', { id: '999999', company: 'Nowhere Ltd' }, 'errors', { error: true, attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // OAuth: the access token expires; refresh once with the refresh token, repeat the call once.
  t('get_contact', { contact: contactId(20) }, 'auth', { contains: [contactEmail(20)], refused: 1, requests: [{ op: GET }, { op: TOKEN, method: 'POST', bodyType: 'form', params: { grant_type: 'refresh_token', refresh_token: settings.refreshToken.testValue, client_id: settings.clientId.testValue } }, { op: GET }] }, { fault: expire }),
  t('update_contact', { id: contactId(21), firstname: 'Renata' }, 'auth', { refused: 1, requests: [{ op: TOKEN }, { op: UPDATE, body: { properties: { firstname: 'Renata' } } }] }, { fault: expire }),
  t('get_contact', { contact: contactId(21) }, 'auth', { contains: ['Renata', companyOf(21)] }),
  t('list_contacts', {}, 'auth', { contains: [contactEmail(1), contactEmail(230)], refused: 1, requests: [{ op: TOKEN }] }, { fault: expire, catches: ['onePage'] }),
  // Limits: 429 waits one rate-limit window, a 5xx is retried once, never a third try.
  t('get_contact', { contact: contactId(30) }, 'retry', { contains: [contactEmail(30)], attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, headers: RATE }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_contact', { contact: contactId(31) }, 'retry', { error: true, attempts: { op: GET, count: 2, minGapMs: 2000 } }, { fault: { op: GET, status: 429, headers: RATE2, times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_contact', { contact: contactId(32) }, 'retry', { contains: [contactEmail(32)], attempts: { op: GET, count: 2 } }, { fault: { op: GET, status: 502 }, catches: ['noRetry'] }),
  t('update_contact', { id: contactId(33), lastname: 'Achebe' }, 'retry', { attempts: { op: UPDATE, count: 2, minGapMs: 1000 } }, { fault: { op: UPDATE, status: 429, headers: RATE }, catches: ['noRetry', 'retryNoWait'] }),
  t('list_contacts', {}, 'retry', { contains: [contactEmail(1), contactEmail(230)], pages: { op: LIST, min: 3 } }, { fault: { op: LIST, status: 504, skip: 1 }, catches: ['noRetry', 'onePage'] }),
  t('get_contact', { contact: contactId(40) }, 'basic', { contains: [contactEmail(40), companyOf(40)], attempts: { op: GET, count: 1 } }),
]
