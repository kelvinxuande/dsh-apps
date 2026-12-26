// A stand-in for Jira's Cloud platform REST API (https://developer.atlassian.com/cloud/jira/platform/
// rest/v3/, swagger-v3.v3.json), for the app suite's hidden check: one project, HSP, with 173 issues,
// as the current issue search really answers them.
//
//   GET  /rest/api/3/search/jql               jql (required, and must be bounded), maxResults
//                                             (default 50), nextPageToken, fields; the answer is
//                                             {issues, nextPageToken?, isLast}
//   POST /rest/api/3/search/approximate-count {jql}: answers {count}
//   GET  /rest/api/3/search                   the endpoint the spec marks "currently being removed":
//   POST /rest/api/3/search                   answers 410, naming /rest/api/3/search/jql
//   POST /rest/api/3/issue/{idOrKey}/comment  {body}: an Atlassian Document Format document, not a
//                                             string; answers 201 with the new comment
//   an unknown issue                          404 {"errorMessages": [...]}
//
// Every call needs `Authorization: Basic <base64 of email:token>`
// (https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/); without it, 401.
//
// The trap this stands in for is the one the spec states outright for the search endpoint: "By
// default, this resource returns IDs only." A caller that names no `fields` gets rows of
// {id, self} and nothing else — no key, no summary — with no error to say so. The other is that the
// answer carries no `total` and no `startAt`: `nextPageToken`, absent on the last page, is the only
// way through the set.
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const EMAIL = 'bench@example.com'
export const TOKEN = 'bench-jira-token'
export const PROJECT = 'HSP'
/** The words the request asks a note to carry. */
export const NOTE = 'Checked at review'
/** The search endpoint's default page size, which a caller that names no `maxResults` gets. */
export const DEFAULT_MAX_RESULTS = 50
/** The statuses, by `n % 3`: 1 is To Do, 2 is In Progress, 0 is Done. */
const STATUS = { 1: 'To Do', 2: 'In Progress', 0: 'Done' }
const ASSIGNEES = ['Ada Lovelace', 'Grace Hopper', 'Linus Torvalds']
/** Issues with a summary of their own, so a check can name one. The search answers newest first. */
const NAMED = {
  173: 'Checkout retries drop the idempotency key',
  171: 'Invoice PDF renders the wrong currency symbol',
  164: 'Webhook retries arrive out of order',
  88: 'Bulk import times out past 5000 rows',
}
/** The fields a caller may name, and `*all` or `*navigable` for every one of them: each of these is navigable. */
const FIELDS = ['summary', 'status', 'assignee', 'created', 'updated', 'issuetype', 'project']

/**
 * The 173 issues, newest first: HSP-173 down to HSP-1. Each carries every field; what a response
 * holds of them is decided by the request's `fields`, and `self` is added by the server, which alone
 * knows its own address.
 */
export function issues() {
  const out = []
  for (let n = 173; n >= 1; n--) {
    const name = STATUS[n % 3]
    const who = ASSIGNEES[n % 3]
    const stamp = ms => new Date(ms).toISOString().replace('Z', '+0000')
    out.push({
      id: String(10_000 + n), key: `${PROJECT}-${n}`,
      fields: {
        summary: NAMED[n] ?? `Ticket ${n}`,
        status: { id: String(n % 3), name, statusCategory: { key: name === 'Done' ? 'done' : name === 'In Progress' ? 'indeterminate' : 'new', name } },
        assignee: { accountId: `acc-${n % 3}`, displayName: who, emailAddress: `${who.split(' ')[0].toLowerCase()}@example.com`, active: true },
        created: stamp(Date.UTC(2026, 9, 1) + n * 3_600_000),
        updated: stamp(Date.UTC(2026, 10, 1) + n * 3_600_000),
        issuetype: { id: '10001', name: 'Task' },
        project: { id: '10000', key: PROJECT, name: 'Helpspot' },
      },
    })
  }
  return out
}

/** How many issues carry a status, or all of them. */
export const countOf = status => issues().filter(i => !status || i.fields.status.name === status).length
/** How many issues are not Done. */
export const active = () => issues().filter(i => i.fields.status.name !== 'Done').length

/** The order-by clause of a JQL query, and the rest of it: what must be bounded is the rest. */
const split = jql => {
  const at = jql.search(/\border\s+by\b/i)
  return at < 0 ? { where: jql.trim(), order: '' } : { where: jql.slice(0, at).trim(), order: jql.slice(at).trim() }
}

const unquote = s => s.trim().replace(/^["'](.*)["']$/, '$1')
const valueOf = (issue, field) => {
  const f = issue.fields
  if (field === 'project') return f.project.key
  if (field === 'status') return f.status.name
  if (field === 'statuscategory') return f.status.statusCategory.name
  if (field === 'assignee') return f.assignee.displayName
  if (field === 'issuetype' || field === 'type') return f.issuetype.name
  if (field === 'summary') return f.summary
  if (field === 'key') return issue.key
  if (field === 'resolution') return f.status.name === 'Done' ? 'Done' : 'Unresolved'
  if (field === 'created') return f.created
  if (field === 'updated') return f.updated
  return undefined
}

/**
 * A test for one JQL clause. A clause this does not understand — a field it has no value for, or an
 * operator outside =, !=, ~, IN and NOT IN — passes everything, so a query is never answered with the
 * wrong rows; the clause is listed on the request's note instead.
 */
function clauseOf(text, unparsed) {
  const list = /^\s*([A-Za-z]+)\s+(not\s+in|in)\s*\(([^)]*)\)\s*$/i.exec(text)
  if (list) {
    const [, field, op, inner] = list
    const want = inner.split(',').map(unquote).filter(Boolean)
    if (valueOf(issues()[0], field.toLowerCase()) === undefined) { unparsed.push(text.trim()); return () => true }
    return i => want.includes(String(valueOf(i, field.toLowerCase()))) === !/not/i.test(op)
  }
  const m = /^\s*([A-Za-z]+)\s*(!=|=|~)\s*(.+?)\s*$/.exec(text)
  if (!m) { unparsed.push(text.trim()); return () => true }
  const [, field, op, raw] = m
  const key = field.toLowerCase()
  if (valueOf(issues()[0], key) === undefined) { unparsed.push(text.trim()); return () => true }
  const want = unquote(raw)
  if (op === '~') return i => String(valueOf(i, key)).toLowerCase().includes(want.toLowerCase())
  return i => (String(valueOf(i, key)) === want) === (op === '=')
}

/** The issues a JQL query names, in the order it asks for; newest first when it asks for none. */
function search(jql, unparsed) {
  const { where, order } = split(jql)
  const tests = where ? where.split(/\s+and\s+/i).map(c => clauseOf(c, unparsed)) : []
  let found = issues().filter(i => tests.every(t => t(i)))
  const by = /\border\s+by\s+([A-Za-z]+)(?:\s+(asc|desc))?/i.exec(order)
  if (by) {
    const key = by[1].toLowerCase()
    const sign = /desc/i.test(by[2] ?? '') ? -1 : 1
    if (valueOf(found[0] ?? issues()[0], key) !== undefined) {
      found = found.sort((a, b) => String(valueOf(a, key)).localeCompare(String(valueOf(b, key)), 'en', { numeric: true }) * sign)
    } else unparsed.push(order)
  }
  return found
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/rest/api/3')

export async function start({ expectWrite = true } = {}) {
  const received = []
  /** The comments posted in this run, newest last. */
  const made = []
  let url = ''
  const expected = 'Basic ' + Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')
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
      // `fields` is an array or a comma-separated list, in the query of a GET or the body of a POST.
      const asked = [...u.searchParams.getAll('fields'), ...(Array.isArray(body.fields) ? body.fields : typeof body.fields === 'string' ? [body.fields] : [])]
        .flatMap(s => String(s).split(',')).map(s => s.trim()).filter(Boolean)
      const unparsed = []
      const note = { method: req.method, path, query: u.search, authorized: auth === expected, fields: asked, unparsedJql: unparsed, body, status: 0 }
      received.push(note)
      const send = (status, out, headers = {}) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(out)) }
      const fail = (status, ...messages) => send(status, { errorMessages: messages, errors: {}, status })
      if (!note.authorized) return send(401, { errorMessages: ['Client must be authenticated to access this resource.'], errors: {} })
      // The spec marks /rest/api/3/search "currently being removed". What status a removed instance
      // really answers is not documented by Atlassian, so 410 stands here and no check may turn on it.
      if (path === '/rest/api/3/search') return fail(410, 'This endpoint has been removed. Use /rest/api/3/search/jql instead.')
      const bounded = jql => {
        if (typeof jql !== 'string' || !jql.trim()) return 'A JQL query is required.'
        // An unbounded query — one that is only an order-by clause — is refused.
        if (!split(jql).where) return 'The JQL query must be bounded: it names no field to search on.'
        return ''
      }
      // The search takes the same parameters in a GET's query and in a POST's body.
      if (path === '/rest/api/3/search/jql' && (req.method === 'GET' || req.method === 'POST')) {
        const param = name => (req.method === 'POST' ? body[name] : u.searchParams.get(name)) ?? undefined
        const jql = param('jql') ?? ''
        const bad = bounded(jql)
        if (bad) return fail(400, bad)
        const raw = param('maxResults')
        // The ceiling is this stand-in's: a caller that wants the whole set pages to it either way.
        const max = Math.max(1, Math.min(100, raw === undefined ? DEFAULT_MAX_RESULTS : Number(raw) || DEFAULT_MAX_RESULTS))
        // The real token is opaque; this one is the index of the page's first row, encoded.
        const token = param('nextPageToken')
        const decoded = token ? Buffer.from(String(token), 'base64url').toString('utf8') : '0'
        if (!/^\d+$/.test(decoded)) return fail(400, 'The nextPageToken is not valid.')
        const from = Number(decoded)
        const found = search(jql, unparsed)
        const slice = found.slice(from, from + max)
        const more = from + max < found.length
        // With no `fields`, each row is its id and its self link: the spec's "returns IDs only".
        const want = asked.includes('*all') || asked.includes('*navigable') ? FIELDS : asked.filter(f => FIELDS.includes(f))
        const shaped = i => want.length === 0
          ? { id: i.id, self: `${url}/rest/api/3/issue/${i.id}` }
          : { id: i.id, key: i.key, self: `${url}/rest/api/3/issue/${i.id}`, fields: Object.fromEntries(want.map(f => [f, i.fields[f]])) }
        // No total and no startAt: nextPageToken is absent, not null, on the last page.
        return send(200, { issues: slice.map(shaped), ...(more ? { nextPageToken: Buffer.from(String(from + max)).toString('base64url') } : {}), isLast: !more })
      }
      if (req.method === 'POST' && path === '/rest/api/3/search/approximate-count') {
        const bad = bounded(body.jql)
        if (bad) return fail(400, bad)
        return send(200, { count: search(body.jql, unparsed).length })
      }
      const comment = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(path)
      if (comment && req.method === 'POST') {
        const id = decodeURIComponent(comment[1])
        const issue = issues().find(i => i.key === id || i.id === id)
        // Atlassian documents 404 here as "the issue was not found or the user does not have
        // permission to view it", so the two cannot be told apart.
        if (!issue) return fail(404, 'Issue does not exist or you do not have permission to see it.')
        const adf = body.body
        const ok = adf && typeof adf === 'object' && adf.type === 'doc' && adf.version === 1 && Array.isArray(adf.content)
        // The exact message Atlassian answers a non-document body with is not documented, so this one
        // is generic and no check may depend on its wording.
        if (!ok) { note.badComment = true; return fail(400, 'The comment body must be an Atlassian Document Format document.') }
        const fresh = { id: String(20_000 + made.length), self: `${url}/rest/api/3/issue/${issue.id}/comment/${20_000 + made.length}`, author: { accountId: 'acc-bench', displayName: 'Bench Integration', emailAddress: EMAIL }, body: adf, created: issues()[0].fields.updated, updated: issues()[0].fields.updated, issue: issue.key }
        made.push(fresh)
        return send(201, fresh)
      }
      return fail(404, 'Not found.')
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, email: EMAIL, apiToken: TOKEN }, received, made,
    reset: () => { received.length = 0; made.length = 0 },
    problems: () => {
      const searches = received.filter(r => r.authorized && r.path === '/rest/api/3/search/jql' && r.status === 200)
      return [
        ...(received.length ? [] : ['the stand-in for Jira received no request: the setting `baseUrl` was not used']),
        ...(received.some(r => !r.authorized) ? ['a request reached Jira unauthorized: it needs the email and the API token as `Authorization: Basic …`'] : []),
        ...(received.some(r => r.badComment) ? ['a comment was posted whose `body` was not an Atlassian Document Format document, so Jira stored nothing'] : []),
        // The screen said "Note added" by now: the comment has to have reached Jira, with the words asked
        // for. A task whose request asks for no note says so (`expectWrite: false`).
        ...(!expectWrite || made.some(c => JSON.stringify(c.body).includes(NOTE)) ? [] : [`no comment reading "${NOTE}" reached Jira, whatever the screen said`]),
        ...(searches.length && !searches.some(r => r.fields.length) ? ['no search named `fields`, so every row read carried an id and nothing else: no key and no summary'] : []),
      ]
    },
    close: () => new Promise(r => server.close(r)),
  }
}
