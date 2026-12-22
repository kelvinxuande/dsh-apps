// A stand-in for Airtable's Web API (https://airtable.com/developers/web/api/list-records), for the
// app suite's hidden check: one base, appBench0000000001, with a Stock table of 260 records, as the
// list endpoint really answers them.
//
//   GET /v0/appBench0000000001/Stock   pageSize (default and at most 100), offset (an opaque string,
//                                      not a page number), maxRecords, returnFieldsByFieldId,
//                                      filterByFormula; the answer carries `offset` while more remain
//   any other base or table            404 {"error": "NOT_FOUND"}
// Every call needs `Authorization: Bearer <TOKEN>`; without it, 401. Only GET is answered: anything
// else on the table's path is a 404 the same way, because the request asks an app to read, not write.
//
// The trap this stands in for is in Airtable's own words on "List records": "Returned records do not
// include any fields with "empty" values, e.g. `""`, `[]`, or `false`." So an unchecked checkbox is
// ABSENT from `fields` rather than `false`, an empty multi-select is absent, and an empty text cell is
// absent. A caller that counts `fields.Done === false` finds none of the 228 records that are not
// done; it must treat an absent field as empty. A number is not an empty value, so a Quantity of 0
// is still there.
//
// Two further documented behaviours:
//   * paging is by the opaque `offset` string the previous answer carried, which the caller passes
//     back; the last page carries none;
//   * the base takes 5 requests per second (https://airtable.com/developers/web/api/rate-limits),
//     and the sixth inside one second is a 429. Airtable's docs say the caller must then wait 30
//     seconds; this stand-in answers `Retry-After: 2` instead, so a check need not stall for half a
//     minute. The real figure is 30 seconds.
//     The table holds three pages, which no caller reads fast enough to meet that limit by itself, so
//     the FIRST request that carries an `offset` in a run is refused with the same 429 whatever its
//     pace, as the first continuation of a Dropbox listing and the first Xero listing are. The refusal
//     is therefore the build's to answer for and not the clock's: a caller that waits `Retry-After`
//     out reads the table however fast it went, and one that gives up reads a single page and shows a
//     count the check does not assert.
//
// The error envelope has two shapes, and a caller that reads `err.error.message` crashes on the bare
// one: an object, `{"error":{"type":"...","message":"..."}}`, for 401, 422 and 429, and a bare string,
// `{"error":"NOT_FOUND"}`, for a 404 on an unknown base or table.
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const TOKEN = 'pat_bench'
export const BASE = 'appBench0000000001'
export const TABLE = 'Stock'
/** The table's field ids, which `returnFieldsByFieldId=true` keys the fields by in place of the names. */
export const FIELDS = {
  Name: 'fldName0000000001',
  Quantity: 'fldQuantity000001',
  Done: 'fldDone0000000001',
  Tags: 'fldTags0000000001',
  Notes: 'fldNotes000000001',
}
/** Records with a name of their own, so a check can name one. They come back newest first, so a check
 * names a high-numbered one: it is among the first rows whatever a screen shows of the rest. */
const NAMED = { 257: 'Hydraulic seal kit', 248: 'Brake caliper, left', 233: 'Timing belt tensioner', 19: 'Cabin air filter' }
const COUNT = 260
/** The seconds a 429 tells the caller to wait. */
const RETRY_AFTER = 2

/** The 260 records, newest first, with every empty field left out as the list endpoint leaves it out. */
export function records() {
  const out = []
  for (let n = COUNT; n >= 1; n--) {
    const fields = { Name: NAMED[n] ?? `Part ${n}`, Quantity: (n * 3) % 50 }
    // Only `""`, `[]` and `false` are empty: a Quantity of 0 stays, an unchecked Done does not.
    if (n % 8 === 0) fields.Done = true
    if (n % 11 === 0) fields.Tags = ['urgent']
    if (n % 13 === 0) fields.Notes = 'Checked by hand'
    // A record id is `rec` and fourteen more characters, so the number is padded to nine digits.
    out.push({ id: `recBench${String(n).padStart(9, '0')}`, createdTime: new Date(Date.UTC(2026, 9, 1) + n * 3_600_000).toISOString(), fields })
  }
  return out
}

/** How many records have Done checked. */
export const done = () => records().filter(r => r.fields.Done === true).length
/** How many do not, which a caller can only count by treating an absent Done as unchecked. */
export const notDone = () => records().filter(r => r.fields.Done !== true).length
/** How many have a Quantity of 0, which is present because a number is not an empty value. */
export const zeroQuantity = () => records().filter(r => r.fields.Quantity === 0).length

/** The commas of an argument list, outside quotes and nested parentheses. */
function splitArgs(src) {
  const out = []
  let depth = 0, quote = '', current = ''
  for (const ch of src) {
    if (quote) { current += ch; if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue }
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(current); current = ''; continue }
    current += ch
  }
  out.push(current)
  return out
}

/**
 * A test for one record, from the formula the caller URL-encoded into `filterByFormula`. The stand-in
 * understands just the forms the request uses: `{Field}` on its own, `AND(…)`, `OR(…)`, `NOT(…)`, and
 * `{Field} op value` for `=`, `!=`, `>`, `>=`, `<`, `<=` against a number, a quoted string, or
 * `TRUE()`, `FALSE()` or `BLANK()`. Anything else throws, and the request is refused rather than
 * quietly answered with every record, so a caller is never silently given the wrong rows.
 */
function formulaTest(src) {
  const s = src.trim()
  const call = /^(AND|OR|NOT)\s*\((.*)\)$/is.exec(s)
  if (call) {
    const tests = splitArgs(call[2]).map(formulaTest)
    const kind = call[1].toUpperCase()
    if (kind === 'NOT') {
      if (tests.length !== 1) throw new Error(s)
      return r => !tests[0](r)
    }
    return kind === 'AND' ? r => tests.every(t => t(r)) : r => tests.some(t => t(r))
  }
  const field = name => {
    if (!(name in FIELDS)) throw new Error(s)
    return name
  }
  const compare = /^\{([^}]+)\}\s*(!=|>=|<=|=|>|<)\s*(.+)$/.exec(s)
  if (compare) {
    const name = field(compare[1])
    const op = compare[2]
    const raw = compare[3].trim()
    const text = /^"([^"]*)"$|^'([^']*)'$/.exec(raw)
    const word = /^(TRUE|FALSE|BLANK)\s*\(\s*\)$/i.exec(raw)
    const want = text ? (text[1] ?? text[2]) : word ? word[1].toUpperCase() : Number(raw)
    if (!text && !word && !Number.isFinite(want)) throw new Error(s)
    return r => {
      const value = r.fields[name]
      if (word) {
        const left = want === 'BLANK' ? value === undefined : Boolean(value)
        const right = want === 'BLANK'
        return op === '!=' ? left !== right : op === '=' ? left === right : false
      }
      // An absent field is empty, so it compares as "" against text and as 0 against a number.
      const left = value === undefined ? (text ? '' : 0) : value
      switch (op) {
        case '=': return left === want
        case '!=': return left !== want
        case '>': return left > want
        case '>=': return left >= want
        case '<': return left < want
        default: return left <= want
      }
    }
  }
  const bare = /^\{([^}]+)\}$/.exec(s)
  if (bare) {
    const name = field(bare[1])
    return r => {
      const value = r.fields[name]
      return Array.isArray(value) ? value.length > 0 : Boolean(value)
    }
  }
  throw new Error(s)
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/v0')

export async function start() {
  const all = records()
  const received = []
  /** When each request arrived, for the base's 5-per-second limit. */
  const hits = []
  /** When the last 429 went out. */
  let limitedAt = 0
  /** How many requests of this run have asked for a further page, so the first of them meets the limit. */
  let paged = 0
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath(u.pathname)
      const auth = String(req.headers.authorization ?? '')
      let body = {}
      try { body = text ? JSON.parse(text) : {} } catch { body = { unparsed: text.slice(0, 200) } }
      const note = { method: req.method, path, query: u.search, authorized: auth === `Bearer ${TOKEN}`, body, status: 0, at: Date.now() }
      received.push(note)
      hits.push(note.at)
      const send = (status, out, headers = {}) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(out)) }
      /** The object shape of the envelope. */
      const fail = (status, type, message, headers = {}) => send(status, { error: { type, message } }, headers)
      /** The bare-string shape, which a caller reading `err.error.message` crashes on. */
      const notFound = () => send(404, { error: 'NOT_FOUND' })
      if (!note.authorized) return fail(401, 'AUTHENTICATION_REQUIRED', 'Authentication required')
      // A request that comes sooner after a 429 than its Retry-After allows did not wait it out. The
      // margin is for a timer that fires a little early.
      if (limitedAt && note.at - limitedAt < RETRY_AFTER * 1000 - 500) note.hasty = true
      if (hits.filter(t => t > note.at - 1000).length > 5) {
        limitedAt = note.at
        return fail(429, 'RATE_LIMIT_REACHED', 'Rate limit reached for this base. Retry after the time the Retry-After header gives.', { 'retry-after': String(RETRY_AFTER) })
      }
      if (req.method !== 'GET' || path !== `/v0/${BASE}/${TABLE}`) return notFound()
      // Three pages are too few to reach five requests a second, so the first request for a further
      // page meets the limit whatever its pace: the table is read only by a caller that waits the
      // 429 out, whether it read fast or slow.
      if (u.searchParams.get('offset') && ++paged === 1) {
        limitedAt = note.at
        return fail(429, 'RATE_LIMIT_REACHED', 'Rate limit reached for this base. Retry after the time the Retry-After header gives.', { 'retry-after': String(RETRY_AFTER) })
      }
      const size = Math.max(1, Math.min(100, Number(u.searchParams.get('pageSize')) || 100))
      const max = Number(u.searchParams.get('maxRecords'))
      let found = Number.isFinite(max) && max > 0 ? all.slice(0, Math.floor(max)) : all
      const formula = u.searchParams.get('filterByFormula')
      if (formula) {
        let test
        try { test = formulaTest(formula) } catch {
          return fail(422, 'INVALID_FILTER_BY_FORMULA', `The formula for filtering records is invalid: ${formula}`)
        }
        found = found.filter(test)
      }
      const cursor = u.searchParams.get('offset')
      // The offset is opaque: it names the row it resumes at, as Airtable's does, and the caller only
      // ever passes back what the previous answer gave it.
      const from = cursor ? found.findIndex(r => cursor.endsWith(r.id)) : 0
      if (from < 0) return fail(422, 'LIST_RECORDS_ITERATOR_NOT_AVAILABLE', 'The pagination token is not valid for this request.')
      const byId = u.searchParams.get('returnFieldsByFieldId') === 'true'
      const slice = found.slice(from, from + size).map(r => byId
        ? { ...r, fields: Object.fromEntries(Object.entries(r.fields).map(([name, value]) => [FIELDS[name], value])) }
        : r)
      const next = found[from + size]
      send(200, { records: slice, ...(next ? { offset: `itrBench${from + size}/${next.id}` } : {}) })
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, token: TOKEN, baseId: BASE }, received,
    reset: () => { received.length = 0; hits.length = 0; limitedAt = 0; paged = 0 },
    // The request asks for a 429 to be waited out, not for it never to happen: a sixth request inside
    // a second is no fault, and one sent before the 429's Retry-After has passed is.
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Airtable received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Airtable without the token as `Authorization: Bearer …`'] : []),
      ...(received.some(r => r.hasty) ? ['a request reached Airtable sooner after a 429 than its `Retry-After` allows: the limit has to be waited out'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
