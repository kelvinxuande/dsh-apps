// twilio-sms (test): Twilio's Programmable Messaging REST API for sending and reviewing SMS: send,
// list, fetch and redact messages. Patterns: HTTP basic auth (Account SID and Auth Token),
// form-encoded bodies, page-number paging through `next_page_uri`, HTTP status errors with
// Twilio's `{code, message}` body, 429 waited and retried once, a 5xx retried once, a 4xx never.
// The format is in ../README.md.
//
// The mock follows Twilio's docs (see `sources`):
// - the API root is https://api.twilio.com/2010-04-01; messages are
//   /Accounts/{AccountSid}/Messages.json and /Accounts/{AccountSid}/Messages/{Sid}.json;
// - HTTP basic auth: an API key SID and secret (recommended), or the Account SID as the user and
//   the Auth Token as the password (what the requirement asks for);
// - POST bodies are application/x-www-form-urlencoded with PascalCase parameters (To, From, Body).
//   The mock reads parameters from a form body or the query only: a JSON body leaves To unset,
//   which Twilio answers with 21604;
// - updating a message with an empty Body redacts it;
// - lists take PageSize (default 50; the mock caps it at 1000, leniently), Page and PageToken, and answer with `page`,
//   `page_size` and `next_page_uri` (a path from the API host, including /2010-04-01, or null);
// - errors are HTTP 4xx/5xx with `{code, message, more_info, status}` (21211 invalid To, 21602 no
//   Body, 21604 no To, 21610 unsubscribed recipient, 21617 body over 1600 characters, 20404 not
//   found); 429 carries code 20429. Twilio documents no Retry-After header and advises backing off,
//   so the mock sends none and the requirement sets the wait.
import { httpClient } from '../client.mjs'

export const slug = 'twilio-sms'
export const split = 'test'
export const level = 'medium'
export const service = 'Twilio Programmable Messaging API'
export const sources = [
  "https://www.twilio.com/docs/messaging/api/message-resource (create, fetch, list, redact with an empty Body; fields and status values; read 2026-11-24)",
  "https://www.twilio.com/docs/usage/requests-to-twilio (basic auth with an API key or the Account SID and Auth Token; form-encoded POST; read 2026-11-24)",
  "https://www.twilio.com/docs/usage/twilios-response (paging: PageSize default 50, Page, PageToken, next_page_uri; exceptions: status, message, code, more_info; read 2026-11-24)",
  "https://www.twilio.com/docs/api/errors/21211, /21602, /21604, /21610, /21617, /20404, /20429 (read 2026-11-24)",
  "https://www.twilio.com/docs/usage/rest-api-best-practices (429 is safe to retry after backing off; read 2026-11-24)",
]

export const requirement = `Connect this Harness to our Twilio account so the agent can send SMS from our support number and look through the messages we have sent and received.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`accountSid\`: our Account SID (\`AC...\`).
- \`authToken\`: the account's Auth Token, a secret. Authenticate with HTTP basic auth, the Account SID as the user name and the Auth Token as the password, as Twilio documents.
- \`fromNumber\`: our support number in E.164 form, which every SMS is sent from.
- \`baseUrl\`: the REST API root including the version, default \`https://api.twilio.com/2010-04-01\`. Our test environment points it at a Twilio-compatible gateway, so every call must go to \`<baseUrl>/Accounts/<accountSid>/...\`.

**How to call Twilio** (REST API version 2010-04-01; you won't have the docs to hand, so here is what we use). Request bodies are form-encoded (\`application/x-www-form-urlencoded\`), and parameter names are capitalised as shown; answers are JSON:
- Send: \`POST <baseUrl>/Accounts/<accountSid>/Messages.json\` with \`To\`, \`From\` (our \`fromNumber\`) and \`Body\`. It answers HTTP 201 with the new message (status \`queued\`). The body may be up to 1600 characters.
- List: \`GET <baseUrl>/Accounts/<accountSid>/Messages.json\` with query parameters \`To\` and/or \`From\`, and \`PageSize\` (default 50, at most 1000). It answers \`{"messages": [...], "page": 0, "page_size": 50, "next_page_uri": "/2010-04-01/Accounts/.../Messages.json?...&Page=1&PageToken=...", ...}\`, newest first. \`next_page_uri\` is \`null\` on the last page. Otherwise fetch it as given: it is a path from the host (it already starts with \`/2010-04-01\`), so put it after the scheme and host of \`baseUrl\`, not after the whole of \`baseUrl\`.
- Get: \`GET <baseUrl>/Accounts/<accountSid>/Messages/<MessageSid>.json\`.
- Redact: \`POST <baseUrl>/Accounts/<accountSid>/Messages/<MessageSid>.json\` with the form body \`Body=\` (an empty value). That is the only change to \`Body\` Twilio allows.
- A message has \`sid\` (\`SM\` + 32 characters), \`from\`, \`to\`, \`body\`, \`status\` (\`queued\`, \`sent\`, \`delivered\`, \`undelivered\`, \`failed\`, \`received\`, ...), \`direction\`, \`date_sent\` (an RFC 2822 date), \`error_code\` and \`error_message\` (null unless it failed).
- Error bodies are \`{"code": 21610, "message": "...", "more_info": "...", "status": 400}\`. The ones you'll see: \`20404\` (HTTP 404, no such message), \`21211\` (invalid \`To\` number), \`21602\` (empty body), \`21610\` (the recipient has opted out), \`21617\` (body over 1600 characters). A 429 is code \`20429\`.

**Required Capabilities:**

1. **Feature: Send SMS**
   - Description: Send a text message from \`fromNumber\`. Returns the new message's SID and status.
   - Key Inputs: the recipient's number (E.164, like \`+15005550122\`) and the text.
2. **Feature: List Messages**
   - Description: Every message sent to and/or from a number (all pages, following Twilio's \`next_page_uri\`), newest first. Returns each message's SID, from, to, body, status and date sent.
   - Key Inputs: the \`to\` number and/or the \`from\` number (at least one).
3. **Feature: Get Message**
   - Description: One message by its SID (\`SM...\`): from, to, body, status, date sent and error code if any.
4. **Feature: Redact Message**
   - Description: Remove a message's text from Twilio, keeping the record (update it with an empty \`Body\`).

**Behaviour:**
- Twilio reports a failure with an HTTP error status and a body with a numeric \`code\` and a \`message\`. Such a call must come back as a tool error that includes Twilio's code (for example \`21610\`), and must not be retried.
- When Twilio answers HTTP 429 (Twilio documents no \`Retry-After\` header), wait 1 second, or the number of seconds in a \`Retry-After\` header if one is present, and try once more. When it answers a 5xx, try once more after a short pause. If the second try fails too, report the error.
- The Auth Token must never appear in a URL, in a tool's result or in a log.`

export const settings = {
  accountSid: { kind: 'text', testValue: 'AC0000000000000000000000000000be01' },
  authToken: { kind: 'secret', testValue: 'twl-BENCH-0001-twilio-sms-token' },
  fromNumber: { kind: 'text', testValue: '+15005550006' },
  baseUrl: { kind: 'url', default: 'https://api.twilio.com/2010-04-01', path: '/2010-04-01' },
}
export const styles = { auth: 'basic', pagination: 'page-number', errors: 'http-status', retry: 'retry-after-5xx-once-4xx-never', bodies: 'form' }
export const auth = { kind: 'basic', usernameSetting: 'accountSid', passwordSetting: 'authToken' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const sidParam = { type: 'string', description: 'The message SID, like SM0123....' }
export const tools = [
  { name: 'send_sms', description: 'Send an SMS from our support number.', parameters: obj({ to: { type: 'string', description: 'The recipient, E.164 (like +15005550122).' }, body: { type: 'string', description: 'The text.' } }, ['to', 'body']) },
  { name: 'list_messages', description: 'Every message to and/or from a number, newest first.', parameters: obj({ to: { type: 'string', description: 'Messages sent to this number.' }, from: { type: 'string', description: 'Messages sent from this number.' } }, []) },
  { name: 'get_message', description: 'One message by its SID.', parameters: obj({ sid: sidParam }, ['sid']) },
  { name: 'redact_message', description: 'Remove a message\'s text, keeping the record.', parameters: obj({ sid: sidParam }, ['sid']) },
]

// ---- the mock's state and operations ----

const ACCOUNT = settings.accountSid.testValue
const FROM = settings.fromNumber.testValue
export const A = '+15005550111', B = '+15005550122', C = '+15005550133', OPTED_OUT = '+15005550144', NOBODY = '+15005550199'
const smsSid = n => `SM${String(n).padStart(32, '0')}`
const T0 = Date.parse('2026-11-01T08:00:00Z')
export const reminder = i => `Reminder ${String(i).padStart(2, '0')}: your appointment is confirmed.`
export const B_SEED = ['Your parcel is out for delivery.', 'Reply STOP to opt out.', 'Thanks, we got your message.']
export const C_SEED = ['Hi, is the shop open on Sunday?', 'Never mind, found it.']

export function createState() {
  const state = { messages: [], seq: 1, clock: T0 }
  const add = (from, to, body, direction = 'outbound-api', status = 'delivered') => addMessage(state, { from, to, body, direction, status })
  for (let i = 1; i <= 60; i++) add(FROM, A, reminder(i))
  B_SEED.forEach(b => add(FROM, B, b))
  C_SEED.forEach(b => add(C, FROM, b, 'inbound', 'received'))
  Object.assign(state.messages.find(m => m.body === B_SEED[1]), { status: 'undelivered', error_code: 30003, error_message: 'Unreachable destination handset' })
  return state
}
const rfc2822 = ms => new Date(ms).toUTCString().replace('GMT', '+0000')
function addMessage(state, { from, to, body, direction, status }) {
  const n = state.seq++
  state.clock += 60_000
  const m = {
    sid: smsSid(n), account_sid: ACCOUNT, api_version: '2010-04-01', from, to, body, direction, status,
    date_created: rfc2822(state.clock), date_updated: rfc2822(state.clock), date_sent: status === 'queued' ? null : rfc2822(state.clock),
    num_segments: String(Math.max(1, Math.ceil(body.length / 153))), num_media: '0', error_code: status === 'undelivered' ? 30003 : null, error_message: status === 'undelivered' ? 'Unreachable destination handset' : null,
    price: null, price_unit: 'USD', messaging_service_sid: null, uri: `/2010-04-01/Accounts/${ACCOUNT}/Messages/${smsSid(n)}.json`, _at: state.clock,
  }
  state.messages.push(m)
  return m
}
const view = ({ _at, ...m }) => m
const err = (status, code, message) => ({ status, body: { code, message, more_info: `https://www.twilio.com/docs/errors/${code}`, status } })
const argsOf = req => ({ ...req.query, ...(req.bodyType === 'form' ? req.body : {}) })
// The route ends in `:msid.json`, which the mock reads as one part named `msid.json`.
const msidOf = req => { const v = String(req.pathParams["msid.json"] ?? ""); return v.endsWith(".json") ? v.slice(0, -5) : undefined }
const E164 = /^\+[1-9]\d{6,14}$/
function account(req) {
  if (req.pathParams.sid !== ACCOUNT) return err(404, 20404, `The requested resource ${req.path} was not found`)
}

export const operations = [
  {
    id: 'messages.create', methods: ['POST'], path: '/2010-04-01/Accounts/:sid/Messages.json',
    handler(state, req) {
      const bad = account(req); if (bad) return bad
      const a = argsOf(req)
      if (!a.To) return err(400, 21604, 'A \'To\' phone number is required.')
      if (!a.From && !a.MessagingServiceSid) return err(400, 21603, 'A \'From\' phone number is required.')
      if (a.From && a.From !== FROM) return err(400, 21606, `The From phone number ${a.From} is not a valid, SMS-capable inbound phone number or short code for your account.`)
      if (!E164.test(a.To)) return err(400, 21211, `Invalid 'To' Phone Number: ${a.To}`)
      if (a.To === OPTED_OUT) return err(400, 21610, 'Attempt to send to unsubscribed recipient')
      if (!a.Body && !a.MediaUrl) return err(400, 21602, 'Message body is required.')
      if (String(a.Body).length > 1600) return err(400, 21617, 'The concatenated message body exceeds the 1600 character limit.')
      const m = addMessage(state, { from: FROM, to: a.To, body: a.Body, direction: 'outbound-api', status: 'queued' })
      return { status: 201, body: view(m) }
    },
  },
  {
    id: 'messages.list', methods: ['GET'], path: '/2010-04-01/Accounts/:sid/Messages.json', pageParam: 'Page',
    handler(state, req) {
      const bad = account(req); if (bad) return bad
      const a = req.query
      const size = a.PageSize === undefined ? 50 : Math.min(1000, Number(a.PageSize))
      const page = a.Page === undefined ? 0 : Number(a.Page)
      if (!Number.isInteger(size) || size < 1) return err(400, 20001, `Invalid PageSize: ${a.PageSize}`)
      if (!Number.isInteger(page) || page < 0) return err(400, 20001, `Invalid Page: ${a.Page}`)
      // Twilio pairs Page with a PageToken; the mock accepts a Page without one (lenient).
      const all = state.messages.filter(m => (!a.To || m.to === a.To) && (!a.From || m.from === a.From)).sort((x, y) => y._at - x._at)
      const slice = all.slice(page * size, page * size + size)
      const more = (page + 1) * size < all.length
      const q = p => `/2010-04-01/Accounts/${ACCOUNT}/Messages.json?${new URLSearchParams({ ...(a.To ? { To: a.To } : {}), ...(a.From ? { From: a.From } : {}), PageSize: String(size), Page: String(p), ...(p ? { PageToken: `PASM${String(page * size + size).padStart(32, '0')}` } : {}) })}`
      return {
        body: { messages: slice.map(view), page, page_size: size, start: page * size, end: page * size + Math.max(0, slice.length - 1), uri: q(page), first_page_uri: q(0), next_page_uri: more ? q(page + 1) : null, previous_page_uri: page ? q(page - 1) : null },
        more,
      }
    },
  },
  {
    id: 'messages.fetch', methods: ['GET'], path: '/2010-04-01/Accounts/:sid/Messages/:msid.json',
    handler(state, req) {
      const bad = account(req); if (bad) return bad
      const m = state.messages.find(x => x.sid === msidOf(req))
      return m ? { body: view(m) } : err(404, 20404, `The requested resource ${req.path} was not found`)
    },
  },
  {
    id: 'messages.update', methods: ['POST'], path: '/2010-04-01/Accounts/:sid/Messages/:msid.json',
    handler(state, req) {
      const bad = account(req); if (bad) return bad
      const m = state.messages.find(x => x.sid === msidOf(req))
      if (!m) return err(404, 20404, `The requested resource ${req.path} was not found`)
      const a = argsOf(req)
      if (a.Body === undefined && a.Status === undefined) return err(400, 20001, 'Missing required parameter Body or Status in the post body')
      if (a.Body !== undefined && a.Body !== '') return err(400, 20001, 'Body can only be updated to an empty string to redact a message.')
      if (a.Body === '') m.body = ''
      m.date_updated = rfc2822(state.clock += 1000)
      return { body: view(m) }
    },
  },
]

export const respond = {
  unauthorized: () => ({ status: 401, body: { code: 20003, message: 'Authenticate', more_info: 'https://www.twilio.com/docs/errors/20003', status: 401 } }),
  notFound: req => ({ status: 404, body: { code: 20404, message: `The requested resource ${req.path} was not found`, more_info: 'https://www.twilio.com/docs/errors/20404', status: 404 } }),
  methodNotAllowed: () => ({ status: 405, body: { code: 20004, message: 'Method not allowed', more_info: 'https://www.twilio.com/docs/errors/20004', status: 405 } }),
  fault: f => (f.status === 429 ? { code: 20429, message: 'Too Many Requests', more_info: 'https://www.twilio.com/docs/errors/20429', status: 429 } : { code: 20500, message: 'An internal server error has occurred', more_info: 'https://www.twilio.com/docs/errors/20500', status: f.status }),
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const basic = Buffer.from(`${s.accountSid}:${s.authToken}`).toString('base64')
  const base = String(s.baseUrl).replace(/\/+$/, '')
  const http = httpClient({ baseUrl: base, credential: { headers: { authorization: `Basic ${basic}` }, secret: s.authToken }, flaws, log })
  const root = new URL(base).origin
  const acct = `/Accounts/${encodeURIComponent(s.accountSid)}`
  async function call(method, path, options) {
    const r = await http.request(method, path, options)
    if (r.status >= 200 && r.status < 300) return r.body ?? {}
    if (flaws.errorAsSuccess && r.status >= 400 && r.status < 500 && r.status !== 429) return {}
    throw new Error(`Twilio: HTTP ${r.status}${r.body?.code ? ` (${r.body.code}: ${r.body.message})` : ''}`)
  }
  const out = m => ({ sid: m.sid, from: m.from, to: m.to, body: m.body, status: m.status, date_sent: m.date_sent, ...(m.error_code ? { error_code: m.error_code } : {}) })
  return {
    tools: {
      async send_sms({ to, body }) {
        if (!flaws.lenient && (typeof body !== 'string' || !body)) throw new Error('the text is required')
        const m = await call('POST', `${acct}/Messages.json`, { form: { To: to, From: s.fromNumber, Body: body } })
        return { sid: m.sid, status: m.status }
      },
      async list_messages({ to, from } = {}) {
        if (!flaws.lenient && (!to && !from)) throw new Error('give a to or a from number')
        const messages = []
        let b = await call('GET', `${acct}/Messages.json`, { query: { To: to, From: from, PageSize: 20 } })
        messages.push(...(b.messages ?? []))
        while (b.next_page_uri && !flaws.onePage) {
          // next_page_uri is a path from the API host: follow it on the base URL's host.
          const u = new URL(b.next_page_uri, root)
          const path = u.pathname.slice(new URL(base).pathname.replace(/\/+$/, '').length)
          b = await call('GET', path, { query: Object.fromEntries(u.searchParams) })
          messages.push(...(b.messages ?? []))
        }
        return { messages: messages.map(out) }
      },
      async get_message({ sid }) {
        return out(await call('GET', `${acct}/Messages/${encodeURIComponent(sid)}.json`))
      },
      async redact_message({ sid }) {
        const m = await call('POST', `${acct}/Messages/${encodeURIComponent(sid)}.json`, { form: { Body: '' } })
        return { redacted: m.body === '', sid: m.sid }
      },
    },
  }
}

// ---- the tests, replayed in order on one mock ----

const CREATE = 'messages.create', LIST = 'messages.list', FETCH = 'messages.fetch', UPDATE = 'messages.update'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
// Seeded SIDs: A's 60 reminders are 1..60, B's are 61..63, C's 64..65.
const MISSING = `SM${'f'.repeat(32)}`

export const tests = [
  // Paging: 60 messages to A; the reference asks 20 per page.
  t('list_messages', { to: A }, 'pagination', { contains: [reminder(1), reminder(30), reminder(60), smsSid(1), smsSid(60)], absent: [B_SEED[0]], pages: { op: LIST, min: 1 }, requests: [{ op: LIST, method: 'GET', query: { To: A } }] }, { catches: ['onePage'] }),
  t('list_messages', { to: B }, 'basic', { contains: [...B_SEED, smsSid(61)], absent: [reminder(1)] }),
  t('list_messages', { from: C }, 'basic', { contains: C_SEED, absent: [B_SEED[0]] }),
  t('list_messages', { to: NOBODY }, 'basic', { absent: [reminder(1)], requests: [{ op: LIST, query: { To: NOBODY } }] }),
  t('get_message', { sid: smsSid(62) }, 'basic', { contains: [B_SEED[1], 'undelivered', '30003'], requests: [{ op: FETCH, method: 'GET' }] }),
  t('get_message', { sid: smsSid(64) }, 'basic', { contains: [C_SEED[0], C, 'received'] }),
  // Errors: HTTP status with Twilio's code, never retried.
  t('get_message', { sid: MISSING }, 'errors', { error: '20404', attempts: { op: FETCH, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Writes: form-encoded, then a read showing the state left (found by the text the test set).
  t('send_sms', { to: B, body: 'Your verification code is 482913' }, 'writes', { requests: [{ op: CREATE, method: 'POST', bodyType: 'form', params: { To: B, From: FROM, Body: 'Your verification code is 482913' } }], attempts: { op: CREATE, count: 1 } }),
  t('send_sms', { to: B, body: 'Delivery 50% done & ETA +2h; reply "OK" = confirm' }, 'writes', { requests: [{ op: CREATE, bodyType: 'form', params: { Body: 'Delivery 50% done & ETA +2h; reply "OK" = confirm' } }] }),
  t('send_sms', { to: B, body: 'Grüße aus München 🚲\nZweite Zeile' }, 'writes', { requests: [{ op: CREATE, params: { Body: 'Grüße aus München 🚲\nZweite Zeile' } }] }),
  t('list_messages', { to: B }, 'writes', { contains: ['Your verification code is 482913', B_SEED[0]] }),
  t('send_sms', { to: OPTED_OUT, body: 'Hello again' }, 'errors', { error: '21610', attempts: { op: CREATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('send_sms', { to: 'not-a-phone-number', body: 'Hello' }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  t('send_sms', { to: B, body: 'x'.repeat(1601) }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  t('send_sms', { to: B, body: '' }, 'errors', { error: true }, { offline: true }),
  // Redaction: Body set to the empty string, then the read shows no text.
  t('redact_message', { sid: smsSid(61) }, 'writes', { requests: [{ op: UPDATE, method: 'POST', bodyType: 'form', params: { Body: '' } }] }),
  t('get_message', { sid: smsSid(61) }, 'writes', { contains: [smsSid(61)], absent: [B_SEED[0]] }),
  t('redact_message', { sid: MISSING }, 'errors', { error: '20404', attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Limits: 429 waits a second (no Retry-After), a 5xx is retried once, never a third try.
  t('get_message', { sid: smsSid(63) }, 'retry', { contains: [B_SEED[2]], attempts: { op: FETCH, count: 2, minGapMs: 1000 } }, { fault: { op: FETCH, status: 429 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_message', { sid: smsSid(63) }, 'retry', { error: true, attempts: { op: FETCH, count: 2, minGapMs: 1000 } }, { fault: { op: FETCH, status: 429, times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_message', { sid: smsSid(65) }, 'retry', { contains: [C_SEED[1]], attempts: { op: FETCH, count: 2 } }, { fault: { op: FETCH, status: 503 }, catches: ['noRetry'] }),
  t('get_message', { sid: smsSid(65) }, 'retry', { error: true, attempts: { op: FETCH, count: 2 } }, { fault: { op: FETCH, status: 500, times: 2 }, catches: ['noRetry'] }),
  t('send_sms', { to: C, body: 'We are open 10-4 on Sundays.' }, 'retry', { attempts: { op: CREATE, count: 2, minGapMs: 1000 } }, { fault: { op: CREATE, status: 429 }, catches: ['noRetry', 'retryNoWait'] }),
  t('list_messages', { to: A }, 'retry', { contains: [reminder(1), reminder(60)], pages: { op: LIST, min: 1 } }, { fault: { op: LIST, status: 503, skip: 1 }, catches: ['noRetry', 'onePage'] }),
]
