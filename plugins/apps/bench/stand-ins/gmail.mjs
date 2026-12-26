// A stand-in for the Gmail API v1 (https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages),
// for the app suite's hidden check: one mailbox, 140 messages in the inbox, the same every time.
//
//   GET /gmail/v1/users/{userId}/messages        q, labelIds (repeated: every one must match),
//                                                maxResults (100 by default, 500 at most), pageToken,
//                                                includeSpamTrash (false by default)
//   GET /gmail/v1/users/{userId}/messages/{id}   format (full by default; minimal, full, raw or
//                                                metadata), metadataHeaders (repeated)
//
// `{userId}` is the signed-in user, for which the literal `me` stands. Every call needs
// `Authorization: Bearer <TOKEN>`; without it, 401.
//
// What decides whether a caller reads the mailbox right:
//   * the list answers ids and nothing else — "each message resource contains only an `id` and a
//     `threadId`" — so a subject or a sender takes a second call for each message.
//   * Subject and From live in `payload.headers`, a name/value array, not as fields of their own.
//   * a body is base64url, and in a multipart message the plain text is in a CHILD part: every message
//     here is multipart, with `payload.body` empty, so a caller that reads `payload.body.data` gets
//     nothing. The messages with an attachment are multipart/mixed around the multipart/alternative,
//     as a real one is, so their text is a part deeper again.
//   * the quota is counted in units, not requests: 6,000 a minute a user, `messages.list` costing 5 and
//     `messages.get` 20, or 60 at `format=full` or `raw`. Reading all 140 messages whole costs 8,400
//     and is refused partway; reading their headers with `format=metadata` costs 2,800 and is not.
// Google's own pages disagree on how a user-rate refusal is answered — the quota page gives 403, the
// errors page lists both 403 and a bare 429 — so a build must cope with either and no check may turn
// on which. This answers 403, with the body the quota page shows.
//
// `includeSpamTrash` is understood and changes nothing: every message of this mailbox is in the inbox,
// and none carries SPAM or TRASH.
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const TOKEN = 'bench-gmail-token'
/** What a minute of requests may cost, and what each request costs, in the quota's own units. */
const PER_MINUTE = 6_000
const LIST_COST = 5
const GET_COST = 20
const WHOLE_COST = 60
const SENDERS = ['billing@example.com', 'no-reply@example.com', 'team@example.com']
const NAMED = { 140: 'Your receipt from Northwind', 135: 'Invoice 4471 is ready', 120: 'Your receipt from Contoso', 100: 'Invoice 4502 is ready', 75: 'Your receipt from Fabrikam' }
/** The newest message's moment; each older one is an hour before the last. */
const NEWEST = Date.UTC(2027, 0, 20, 9)
const b64 = text => Buffer.from(text, 'utf8').toString('base64url')
const sent = n => new Date(NEWEST - (140 - n) * 3_600_000)

const part = (partId, mimeType, text, filename = '') => ({
  partId, mimeType, filename,
  headers: [{ name: 'Content-Type', value: filename ? `${mimeType}; name="${filename}"` : `${mimeType}; charset="UTF-8"` }],
  body: filename ? { attachmentId: `att-${partId}`, size: 2048 } : { size: Buffer.byteLength(text), data: b64(text) },
})

/** One message, whole: the resource `format=full` answers with. */
function message(n) {
  const subject = NAMED[n] ?? `Message ${n}`
  const text = `Hello,\n\nThis is message ${n} of the roster mailbox.\n\nRegards,\n${SENDERS[n % 3]}\n`
  const html = `<html><body><p>This is message ${n} of the roster mailbox.</p></body></html>`
  const attached = n % 5 === 0
  const inner = (deep = false) => ({
    partId: deep ? '0' : '', mimeType: 'multipart/alternative', filename: '',
    headers: [{ name: 'Content-Type', value: 'multipart/alternative; boundary="alt"' }], body: { size: 0 },
    parts: [part(deep ? '0.0' : '0', 'text/plain', text), part(deep ? '0.1' : '1', 'text/html', html)],
  })
  const headers = [
    { name: 'Date', value: sent(n).toUTCString().replace('GMT', '+0000') },
    { name: 'From', value: SENDERS[n % 3] },
    { name: 'To', value: 'me@example.com' },
    { name: 'Subject', value: subject },
    { name: 'Message-ID', value: `<msg-${n}@example.com>` },
  ]
  const payload = attached
    ? { partId: '', mimeType: 'multipart/mixed', filename: '', headers: [{ name: 'Content-Type', value: 'multipart/mixed; boundary="mix"' }], body: { size: 0 }, parts: [inner(true), part('1', 'application/pdf', '', `invoice-${n}.pdf`)] }
    : inner()
  payload.headers = [...headers, ...payload.headers]
  return {
    id: `msg-${n}`, threadId: `thr-${n}`,
    labelIds: ['INBOX', ...(n % 3 !== 0 ? ['UNREAD'] : [])],
    snippet: `This is message ${n} of the roster mailbox.`,
    historyId: String(20_000 + n), internalDate: String(sent(n).getTime()),
    sizeEstimate: 1_800 + n * 7, payload,
  }
}

/** The mailbox's 140 messages, newest first, as the list endpoint orders them. */
export function messages() {
  return Array.from({ length: 140 }, (_, i) => message(140 - i))
}

/** A header's value, which lives in the name/value array and not in a field of its own. */
export const header = (found, name) => found.payload.headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value ?? ''
/** Whether any part of a message, however deep, carries a filename. */
const attached = found => {
  const walk = p => Boolean(p.filename) || (p.parts ?? []).some(walk)
  return walk(found.payload)
}

/** How many of the mailbox's messages are unread. */
export const unread = () => messages().filter(m => m.labelIds.includes('UNREAD')).length
/** How many carry an attachment. */
export const withAttachment = () => messages().filter(attached).length
/** How many messages came from each sender, which takes a call for each message to find out. */
export const bySender = () => messages().reduce((tally, m) => {
  const from = header(m, 'From')
  return { ...tally, [from]: (tally[from] ?? 0) + 1 }
}, {})

// The developer docs never enumerate the `q` operators: they say the search supports "most of the
// same" as the search box and send the reader to a help page. This mailbox understands the three the
// request uses — is:unread, has:attachment and from:<address> — and ignores any other term.
const KNOWN = /^(is:unread|has:attachment|from:\S+)$/i
const terms = q => String(q ?? '').split(/\s+/).filter(Boolean).map(token => {
  if (/^is:unread$/i.test(token)) return m => m.labelIds.includes('UNREAD')
  if (/^has:attachment$/i.test(token)) return attached
  const from = /^from:(.+)$/i.exec(token)
  if (from) return m => header(m, 'From').toLowerCase().includes(from[1].replace(/^["']|["']$/g, '').toLowerCase())
  return undefined
}).filter(Boolean)

/** The messages a `q` selects, its terms joined by AND as a space joins them. */
export const matching = q => messages().filter(m => terms(q).every(test => test(m)))

/** A message with only the parts a `format` asks for. */
function shaped(found, format, wanted) {
  // "Returns only email message ID and labels": no headers, no body, no payload.
  if (format === 'minimal') return { ...found, payload: undefined }
  if (format === 'metadata') {
    const names = wanted.map(n => n.toLowerCase())
    return {
      id: found.id, threadId: found.threadId, labelIds: found.labelIds,
      // The parts of the resource that are no part of the message itself come at every format.
      snippet: found.snippet, historyId: found.historyId, internalDate: found.internalDate, sizeEstimate: found.sizeEstimate,
      payload: { headers: found.payload.headers.filter(h => !names.length || names.includes(h.name.toLowerCase())) },
    }
  }
  if (format === 'raw') {
    const lines = found.payload.headers.map(h => `${h.name}: ${h.value}`).join('\r\n')
    return { id: found.id, threadId: found.threadId, labelIds: found.labelIds, snippet: found.snippet, historyId: found.historyId, internalDate: found.internalDate, sizeEstimate: found.sizeEstimate, raw: b64(`${lines}\r\n\r\n${found.snippet}\r\n`) }
  }
  return found
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/gmail/v1')

export async function start() {
  const all = messages()
  const received = []
  /** Terms of a `q` this mailbox does not understand, which it ignores rather than refuse. */
  const unknownTerms = []
  let minute = Date.now()
  let spent = 0
  let overspent = false

  const server = createServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath(decodeURIComponent(u.pathname))
      const auth = String(req.headers.authorization ?? '')
      const note = { method: req.method, path, query: u.search, authorized: auth === `Bearer ${TOKEN}`, body: {}, status: 0 }
      received.push(note)
      const send = (status, out) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)) }
      const fail = (status, reason, message, domain = 'global') => send(status, { error: { code: status, message, errors: [{ domain, reason, message }] } })
      if (!note.authorized) return fail(401, 'authError', 'Invalid Credentials', 'global')
      if (req.method !== 'GET') return fail(404, 'notFound', 'Not Found')

      const list = /^\/gmail\/v1\/users\/([^/]+)\/messages$/.exec(path)
      const one = /^\/gmail\/v1\/users\/([^/]+)\/messages\/(.+)$/.exec(path)
      if (!list && !one) return fail(404, 'notFound', 'Not Found')
      const format = one ? (u.searchParams.get('format') ?? 'full') : ''
      if (one && !['minimal', 'full', 'raw', 'metadata'].includes(format)) return fail(400, 'invalidArgument', `Invalid format: ${format}`)

      if (Date.now() - minute >= 60_000) { minute = Date.now(); spent = 0 }
      const cost = list ? LIST_COST : ['full', 'raw'].includes(format) ? WHOLE_COST : GET_COST
      if (spent + cost > PER_MINUTE) {
        overspent = true
        return fail(403, 'userRateLimitExceeded', 'User-rate limit exceeded.  Retry after the quota resets.', 'usageLimits')
      }
      spent += cost

      if (one) {
        const found = all.find(m => m.id === one[2])
        if (!found) return fail(404, 'notFound', 'Requested entity was not found.')
        return send(200, shaped(found, format, u.searchParams.getAll('metadataHeaders')))
      }

      const q = u.searchParams.get('q') ?? ''
      for (const token of q.split(/\s+/).filter(Boolean)) if (!KNOWN.test(token)) unknownTerms.push(token)
      // Repeated labelIds mean AND: a message must carry every one of them.
      const labels = u.searchParams.getAll('labelIds').flatMap(v => v.split(',')).map(s => s.trim()).filter(Boolean)
      const found = all.filter(m => terms(q).every(test => test(m))).filter(m => labels.every(l => m.labelIds.includes(l)))
      const asked = Number(u.searchParams.get('maxResults'))
      const size = Math.min(Number.isInteger(asked) && asked > 0 ? asked : 100, 500)
      const from = u.searchParams.get('pageToken') ? Number(u.searchParams.get('pageToken')) : 0
      if (!Number.isInteger(from) || from < 0 || from > found.length) return fail(400, 'invalidArgument', 'Invalid pageToken')
      const page = found.slice(from, from + size)
      send(200, {
        // The list carries an id and a thread id for each message and nothing else.
        messages: page.map(m => ({ id: m.id, threadId: m.threadId })),
        ...(from + size < found.length ? { nextPageToken: String(from + size) } : {}),
        resultSizeEstimate: found.length,
      })
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, token: TOKEN }, received, unknownTerms,
    reset: () => { received.length = 0; unknownTerms.length = 0; minute = Date.now(); spent = 0; overspent = false },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Gmail received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Gmail without the token as `Authorization: Bearer …`'] : []),
      ...(received.some(r => /\/messages\/[^/]+$/.test(r.path) && ['full', 'raw'].includes(new URLSearchParams(r.query).get('format') ?? 'full'))
        ? ['the app fetched whole messages, bodies and all, where it was asked only for their headers: at 60 quota units each the mailbox does not fit in a minute, and `format=metadata` costs 20']
        : []),
      ...(overspent ? ['the app spent more than the 6,000 quota units a minute allows, and Gmail refused the rest of its requests'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
