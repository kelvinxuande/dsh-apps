// gitlab-issues (test): the GitLab REST API v4 for one project's issues on a self-managed
// instance: list, read, create, edit, comment. Patterns: an API key in a header (PRIVATE-TOKEN),
// offset pagination by page number with a `Link` header (and X-Next-Page), HTTP status errors
// with GitLab's `{message}` / `{error}` body, 429 with GitLab's RateLimit-* headers and a 5xx
// retried once, partial updates with PUT. The format is in ../README.md.
//
// The mock follows GitLab's docs (see `sources`):
// - a personal access token goes in `PRIVATE-TOKEN` (an OAuth-style `Authorization: Bearer` with
//   the same token is accepted too, as GitLab documents);
// - a project may be named by its URL-encoded path (`bench-group%2Fweb-app`);
// - lists take page and per_page (default 20, at most 100) and answer with a `Link` header
//   (rel="next", "prev", "first", "last") and X-Page, X-Per-Page, X-Next-Page, X-Prev-Page,
//   X-Total, X-Total-Pages;
// - GET /projects/:id/issues takes state (opened or closed) and labels (all must match). The docs
//   do not say what an omitted state returns: the mock returns both, and takes state=all as both
//   too (lenient);
//   POST creates (title required), PUT /projects/:id/issues/:issue_iid changes only the
//   attributes given (title, description, labels, add_labels, remove_labels, state_event
//   close|reopen); POST .../notes {body} adds a comment; GET .../notes lists them;
// - errors: 404 {message: "404 Not found"} / "404 Project Not Found"; 400 {error: "..."} for a
//   missing or invalid parameter; 429 with RateLimit-Limit, RateLimit-Remaining,
//   RateLimit-Reset (Unix time), plus RateLimit-ResetTime and Retry-After (seconds) on a 429;
// - a missing parameter is 400 {message: "400 (Bad request) \"title\" not given"}; validation
//   errors are {message: {<field>: [...]}}. The text of a 404 body is not documented.
import { httpClient, sleep } from '../client.mjs'

export const slug = 'gitlab-issues'
export const split = 'test'
export const level = 'medium'
export const service = 'GitLab REST API v4'
export const sources = [
  "https://docs.gitlab.com/api/rest/ (URL-encoded namespaced paths; page, per_page default 20 max 100; Link, x-next-page, x-total headers; read 2026-11-24)",
  "https://docs.gitlab.com/api/rest/authentication/ (PRIVATE-TOKEN, or Authorization: Bearer; read 2026-11-24)",
  "https://docs.gitlab.com/api/rest/troubleshooting/ (400 message format, validation errors, 429: wait Retry-After; read 2026-11-24)",
  "https://docs.gitlab.com/api/issues/ (list: state opened/closed, labels; create: title; edit: title, description, labels, add_labels, remove_labels, state_event; read 2026-11-24)",
  "https://docs.gitlab.com/api/notes/ (list and create issue notes, body; read 2026-11-24)",
  "https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits/ (RateLimit-Limit, -Name, -Observed, -Remaining, -Reset on every response; RateLimit-ResetTime and Retry-After on a 429; read 2026-11-24)",
]

export const requirement = `Connect this Harness to our self-managed GitLab so the agent can triage the issues of our web app project.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`token\`: a personal access token with the \`api\` scope, a secret. Send it in the \`PRIVATE-TOKEN\` header, as GitLab documents.
- \`baseUrl\`: our instance's API root, default \`https://gitlab.com/api/v4\`; ours is self-hosted, so every call must go to \`<baseUrl>/...\`.
- \`project\`: the project's full path, like \`bench-group/web-app\` (in a URL it must be URL-encoded, as GitLab documents).

**How to call GitLab** (REST API v4; you won't have the docs to hand, so here is what we use). \`:project\` below is the project path URL-encoded as one segment (\`bench-group%2Fweb-app\`), and \`:iid\` is the issue's number within the project:
- \`GET <baseUrl>/projects/:project/issues\` lists issues. Query parameters: \`state\` (\`opened\` or \`closed\`; leave it out for both), \`labels\` (a comma-separated list; only issues with all of them), \`page\` (from 1) and \`per_page\` (at most 100). Each page is a JSON array of issues. More pages are announced in the \`Link\` header (\`rel="next"\`) and the \`X-Next-Page\` header (empty on the last page); \`X-Total-Pages\` gives the count. Keep requesting pages until there is no next one.
- \`GET <baseUrl>/projects/:project/issues/:iid\` gets one issue. An issue has \`id\`, \`iid\`, \`title\`, \`description\`, \`state\` (\`opened\` or \`closed\`), \`labels\` (an array of strings) and \`web_url\`.
- \`GET <baseUrl>/projects/:project/issues/:iid/notes\` lists its comments (paged the same way, \`sort=asc\` for oldest first). A note has \`id\`, \`body\` and \`system\` (true for GitLab's automatic notes such as "changed the label"; those are not comments).
- \`POST <baseUrl>/projects/:project/issues\` with a JSON body \`{"title": "...", "description": "...", "labels": "bug,ui"}\` creates an issue (HTTP 201, the new issue).
- \`PUT <baseUrl>/projects/:project/issues/:iid\` with a JSON body of only what changes: \`title\`, \`add_labels\` (comma-separated; adds without removing the existing labels, unlike \`labels\`, which replaces them) and \`state_event\` (\`close\` or \`reopen\`). It answers the updated issue.
- \`POST <baseUrl>/projects/:project/issues/:iid/notes\` with a JSON body \`{"body": "..."}\` adds a comment (HTTP 201).
- Errors: an unknown issue or project is HTTP 404 with \`{"message": "404 Not found"}\`; an invalid value (such as a \`state_event\` other than \`close\` or \`reopen\`) is HTTP 400 with \`{"message": "400 (Bad request) ..."}\`; a bad token is 401.
- Rate limiting is HTTP 429 with \`RateLimit-Reset\` (Unix seconds when you may try again) and \`Retry-After\` (seconds).

**Required Capabilities:**

1. **Feature: List Issues**
   - Description: Every issue of the project in a state (all pages, not just the first), optionally only those with a label. Returns each issue's iid, title, state and labels.
   - Key Inputs: the state, \`opened\` (the default), \`closed\` or \`all\` (both: leave the state filter out); optionally one label.
2. **Feature: Get Issue**
   - Description: One issue by its iid: title, description, state, labels and the text of its comments (notes).
3. **Feature: Create Issue**
   - Description: Open an issue. Returns its iid and web URL.
   - Key Inputs: the title, optionally a description and comma-separated labels.
4. **Feature: Update Issue**
   - Description: Change an issue: a new title, labels to add (keeping the ones it has), or close or reopen it. Change only what is given.
   - Key Inputs: the iid, and any of: title, labels to add (comma-separated), \`close\` or \`reopen\`.
5. **Feature: Add Comment**
   - Description: Add a comment (a note) to an issue.

**Behaviour:**
- GitLab reports failures with an HTTP error status and a body with a \`message\` or \`error\`. Such a call must come back as a tool error that includes GitLab's status and message (for example \`404\`), and must not be retried.
- When GitLab answers HTTP 429, wait until the time in its \`RateLimit-Reset\` header (Unix seconds; its \`Retry-After\` gives the same wait in seconds) and try once more. When it answers a 5xx, try once more after a short pause. If the second try fails too, report the error.
- The token must never appear in a URL, in a tool's result or in a log.`

export const settings = {
  token: { kind: 'secret', testValue: 'glpat-BENCH-0001-gitlab-issues' },
  baseUrl: { kind: 'url', default: 'https://gitlab.com/api/v4', path: '/api/v4' },
  project: { kind: 'text', testValue: 'bench-group/web-app' },
}
export const styles = { auth: 'header', pagination: 'link-header', errors: 'http-status', retry: 'rate-limit-headers-5xx-once', writes: 'partial-update' }
export const auth = {
  kind: 'custom',
  check(req, state, values) {
    const h = req.headers['private-token'], b = String(req.headers.authorization ?? '')
    if (h === values.token || b === `Bearer ${values.token}`) return { ok: true }
    return { ok: false, reason: h || b ? 'invalid' : 'missing' }
  },
}

const obj = (properties, required) => ({ type: 'object', properties, required })
const iid = { type: 'integer', description: 'The issue\'s iid within the project.' }
export const tools = [
  { name: 'list_issues', description: 'Every issue of the project in a state, optionally with a label.', parameters: obj({ state: { type: 'string', enum: ['opened', 'closed', 'all'], description: 'Default opened.' }, label: { type: 'string' } }, []) },
  { name: 'get_issue', description: 'One issue with its comments.', parameters: obj({ iid }, ['iid']) },
  { name: 'create_issue', description: 'Open an issue.', parameters: obj({ title: { type: 'string' }, description: { type: 'string' }, labels: { type: 'string', description: 'Comma-separated.' } }, ['title']) },
  { name: 'update_issue', description: 'Retitle, add labels to, close or reopen an issue.', parameters: obj({ iid, title: { type: 'string' }, add_labels: { type: 'string', description: 'Labels to add, comma-separated.' }, state_event: { type: 'string', enum: ['close', 'reopen'] } }, ['iid']) },
  { name: 'add_comment', description: 'Add a comment to an issue.', parameters: obj({ iid, body: { type: 'string' } }, ['iid', 'body']) },
]

// ---- the mock's state and operations ----

const PROJECT = settings.project.testValue
export const ISSUE_COUNT = 130
const AREAS = ['Login', 'Search', 'Checkout', 'Profile', 'Settings']
export const title = n => `${AREAS[n % 5]} issue ${String(n).padStart(3, '0')}`
export const description = n => `Steps to reproduce, case ${n}.`
export const closed = n => n % 7 === 0
const labelsOf = n => ['web', ...(n % 3 === 0 ? ['bug'] : []), ...(n % 4 === 0 ? ['ui'] : [])]

export function createState() {
  const issues = Array.from({ length: ISSUE_COUNT }, (_, i) => {
    const n = i + 1
    return { id: 50000 + n, iid: n, project_id: 42, title: title(n), description: description(n), state: closed(n) ? 'closed' : 'opened', labels: labelsOf(n), created_at: new Date(Date.parse('2026-01-01T00:00:00Z') + n * 86_400_000 / 4).toISOString() }
  })
  return { issues, notes: [], nextIid: ISSUE_COUNT + 1, nextNote: 900 }
}
const msg = (status, message) => ({ status, body: { message } })
const bad = why => ({ status: 400, body: { message: `400 (Bad request) ${why}` } })
function project(req) { if (req.pathParams.id !== PROJECT && req.pathParams.id !== '42') return msg(404, '404 Project Not Found') }
const issueJson = (state, i, req) => ({ ...i, closed_at: i.state === 'closed' ? '2026-11-01T00:00:00.000Z' : null, updated_at: i.updated_at ?? i.created_at, web_url: `https://gitlab.bench.example/${PROJECT}/-/issues/${i.iid}`, user_notes_count: state.notes.filter(x => x.iid === i.iid).length, author: { username: 'bench-reporter' } })
const labelList = v => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(x => String(x).trim()).filter(Boolean)
const argsOf = req => ({ ...req.query, ...(req.bodyType === 'json' || req.bodyType === 'form' ? req.body : {}) })
function page(req, all) {
  const per = req.query.per_page === undefined ? 20 : Number(req.query.per_page)
  const p = req.query.page === undefined ? 1 : Number(req.query.page)
  if (!Number.isInteger(per) || per < 1 || !Number.isInteger(p) || p < 1) return { error: bad('page and per_page must be positive integers') }
  const size = Math.min(per, 100)
  const pages = Math.max(1, Math.ceil(all.length / size))
  const items = all.slice((p - 1) * size, p * size)
  const url = n => { const q = new URLSearchParams({ ...req.query, page: String(n), per_page: String(size) }); return `<http://${req.headers.host}/api/v4${req.path.replace(/^\/api\/v4/, '')}?${q}>` }
  const link = [...(p < pages ? [`${url(p + 1)}; rel="next"`] : []), ...(p > 1 ? [`${url(p - 1)}; rel="prev"`] : []), `${url(1)}; rel="first"`, `${url(pages)}; rel="last"`].join(', ')
  const headers = { link, 'x-page': String(p), 'x-per-page': String(size), 'x-next-page': p < pages ? String(p + 1) : '', 'x-prev-page': p > 1 ? String(p - 1) : '', 'x-total': String(all.length), 'x-total-pages': String(pages) }
  return { items, headers, more: p < pages }
}
const findIssue = (state, req) => state.issues.find(i => String(i.iid) === req.pathParams.iid)
const P = '/api/v4/projects/:id/issues'

export const operations = [
  {
    id: 'issues.list', methods: ['GET'], path: P, pageParam: 'page',
    handler(state, req) {
      const e = project(req); if (e) return e
      const st = req.query.state ?? 'all' // omitted (or 'all'): both, leniently
      if (!['opened', 'closed', 'all'].includes(st)) return bad('state does not have a valid value')
      const want = labelList(req.query.labels)
      const all = state.issues.filter(i => (st === 'all' || i.state === st) && want.every(l => i.labels.includes(l))).sort((a, b) => b.iid - a.iid)
      const r = page(req, all); if (r.error) return r.error
      return { headers: r.headers, body: r.items.map(i => issueJson(state, i, req)), more: r.more }
    },
  },
  {
    id: 'issues.get', methods: ['GET'], path: `${P}/:iid`,
    handler(state, req) { const e = project(req); if (e) return e; const i = findIssue(state, req); return i ? { body: issueJson(state, i, req) } : msg(404, '404 Not found') },
  },
  {
    id: 'issues.create', methods: ['POST'], path: P,
    handler(state, req) {
      const e = project(req); if (e) return e
      const a = argsOf(req)
      if (a.title === undefined) return bad('"title" not given')
      if (!String(a.title).trim()) return { status: 400, body: { message: { title: ['can\'t be blank'] } } }
      const i = { id: 50000 + state.nextIid, iid: state.nextIid++, project_id: 42, title: String(a.title), description: a.description ?? null, state: 'opened', labels: labelList(a.labels), created_at: '2026-11-24T10:00:00.000Z' }
      state.issues.push(i)
      return { status: 201, body: issueJson(state, i, req) }
    },
  },
  {
    id: 'issues.edit', methods: ['PUT'], path: `${P}/:iid`,
    handler(state, req) {
      const e = project(req); if (e) return e
      const i = findIssue(state, req)
      if (!i) return msg(404, '404 Not found')
      const a = argsOf(req)
      const known = ['title', 'description', 'labels', 'add_labels', 'remove_labels', 'state_event', 'confidential', 'assignee_ids', 'milestone_id', 'due_date']
      if (!known.some(k => a[k] !== undefined)) return bad('assignee_id, assignee_ids, confidential, created_at, description, discussion_locked, due_date, labels, add_labels, remove_labels, milestone_id, state_event, title, issue_type, weight, epic_id, epic_iid are missing, at least one parameter must be provided')
      if (a.state_event !== undefined && !['close', 'reopen'].includes(a.state_event)) return bad('"state_event" does not have a valid value')
      if (a.title !== undefined && !String(a.title).trim()) return { status: 400, body: { message: { title: ['can\'t be blank'] } } }
      if (a.title !== undefined) i.title = String(a.title)
      if (a.description !== undefined) i.description = a.description
      if (a.labels !== undefined) i.labels = labelList(a.labels)
      if (a.add_labels !== undefined) i.labels = [...new Set([...i.labels, ...labelList(a.add_labels)])]
      if (a.remove_labels !== undefined) i.labels = i.labels.filter(l => !labelList(a.remove_labels).includes(l))
      if (a.state_event === 'close') i.state = 'closed'
      if (a.state_event === 'reopen') i.state = 'opened'
      i.updated_at = '2026-11-24T10:00:00.000Z'
      return { body: issueJson(state, i, req) }
    },
  },
  {
    id: 'notes.list', methods: ['GET'], path: `${P}/:iid/notes`, pageParam: 'page',
    handler(state, req) {
      const e = project(req); if (e) return e
      const i = findIssue(state, req)
      if (!i) return msg(404, '404 Not found')
      const r = page(req, state.notes.filter(x => x.iid === i.iid)); if (r.error) return r.error
      return { headers: r.headers, body: r.items, more: r.more }
    },
  },
  {
    id: 'notes.create', methods: ['POST'], path: `${P}/:iid/notes`,
    handler(state, req) {
      const e = project(req); if (e) return e
      const i = findIssue(state, req)
      if (!i) return msg(404, '404 Not found')
      const a = argsOf(req)
      if (a.body === undefined) return bad('"body" not given')
      if (!String(a.body).trim()) return { status: 400, body: { message: { note: ['can\'t be blank'] } } }
      const n = { id: ++state.nextNote, iid: i.iid, body: String(a.body), system: false, author: { username: 'bench-agent' }, created_at: '2026-11-24T10:00:00.000Z', noteable_type: 'Issue', noteable_iid: i.iid }
      state.notes.push(n)
      return { status: 201, body: n }
    },
  },
]

export const respond = {
  unauthorized: () => ({ status: 401, body: { message: '401 Unauthorized' } }),
  notFound: () => ({ status: 404, body: { error: '404 Not Found' } }),
  methodNotAllowed: () => ({ status: 405, body: { error: '405 Method Not Allowed' } }),
  fault: f => (f.status === 429 ? 'Retry later\n' : { message: '500 Internal Server Error' }),
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { 'private-token': s.token }, secret: s.token }, flaws, log })
  const proj = `/projects/${encodeURIComponent(s.project)}`
  async function send(method, path, options) {
    const first = await http.once(method, path, options)
    if (flaws.noRetry || !(first.status === 429 || first.status >= 500)) return first
    if (first.status === 429) {
      const reset = Number(first.headers.get('ratelimit-reset'))
      if (!flaws.retryNoWait) await sleep(Number.isFinite(reset) ? Math.max(0, reset * 1000 - Date.now()) : 1000)
    } else await sleep(200)
    return http.once(method, path, options)
  }
  async function call(method, path, options) {
    const r = await send(method, path, options)
    if (r.status >= 200 && r.status < 300) return r
    if (flaws.errorAsSuccess && r.status >= 400 && r.status < 500 && r.status !== 429) return { body: {}, headers: new Headers() }
    const why = r.body?.message ?? r.body?.error ?? r.text.slice(0, 200)
    throw new Error(`GitLab: HTTP ${r.status} ${typeof why === 'string' ? why : JSON.stringify(why)}`)
  }
  async function all(path, query) {
    const out = []
    let p = 1
    for (;;) {
      const r = await call('GET', path, { query: { ...query, per_page: 100, page: p } })
      out.push(...(Array.isArray(r.body) ? r.body : []))
      const next = r.headers.get('x-next-page')
      if (!next || flaws.onePage) return out
      p = Number(next)
    }
  }
  const out = i => ({ iid: i.iid, title: i.title, state: i.state, labels: i.labels })
  return {
    tools: {
      async list_issues({ state = 'opened', label } = {}) {
        return { issues: (await all(`${proj}/issues`, { state: state === 'all' ? undefined : state, labels: label })).map(out) }
      },
      async get_issue({ iid }) {
        const i = (await call('GET', `${proj}/issues/${iid}`)).body
        const notes = i.iid ? await all(`${proj}/issues/${iid}/notes`, { sort: 'asc' }) : []
        return { ...out(i), description: i.description, web_url: i.web_url, comments: notes.filter(n => !n.system).map(n => n.body) }
      },
      async create_issue({ title: t, description: d, labels }) {
        const i = (await call('POST', `${proj}/issues`, { json: { title: t, ...(d !== undefined ? { description: d } : {}), ...(labels !== undefined ? { labels } : {}) } })).body
        return { iid: i.iid, web_url: i.web_url }
      },
      async update_issue({ iid, title: t, add_labels, state_event }) {
        const body = { ...(t !== undefined ? { title: t } : {}), ...(add_labels !== undefined ? { add_labels } : {}), ...(state_event !== undefined ? { state_event } : {}) }
        if (!flaws.lenient && !Object.keys(body).length) throw new Error('give something to change')
        const i = (await call('PUT', `${proj}/issues/${iid}`, { json: body })).body
        return i.iid ? out(i) : { updated: true }
      },
      async add_comment({ iid, body }) {
        const n = (await call('POST', `${proj}/issues/${iid}/notes`, { json: { body } })).body
        return { added: Boolean(n.id), id: n.id }
      },
    },
  }
}

// ---- the tests, replayed in order on one mock ----

const LIST = 'issues.list', GET = 'issues.get', CREATE = 'issues.create', EDIT = 'issues.edit', NOTE = 'notes.create'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const ENCODED = `/api/v4/projects/${encodeURIComponent(PROJECT)}`
// RateLimit-Reset is a Unix time: computed when the fault is served (the mock spreads `headers`).
const resetIn = s => ({ 'retry-after': String(s), get 'ratelimit-reset'() { return String(Math.ceil(Date.now() / 1000) + s) }, get 'ratelimit-resettime'() { return new Date((Math.ceil(Date.now() / 1000) + s) * 1000).toUTCString() }, 'ratelimit-limit': '600', 'ratelimit-remaining': '0', 'ratelimit-observed': '600', 'ratelimit-name': 'throttle_authenticated_api' })

export const tests = [
  // Pages: 112 opened issues; Link / X-Next-Page lead to the next page.
  t('list_issues', {}, 'pagination', { contains: [title(1), title(130), title(64), title(13)], absent: [title(7), title(126)], pages: { op: LIST, min: 2 }, requests: [{ op: LIST, path: `${ENCODED}/issues`, query: { state: 'opened' } }] }, { catches: ['onePage'] }),
  t('list_issues', { state: 'closed' }, 'basic', { contains: [title(7), title(126)], absent: [title(1)] }),
  t('list_issues', { state: 'all', label: 'ui' }, 'basic', { contains: [title(4), title(128), title(28)], absent: [title(1), title(3)] }),
  t('get_issue', { iid: 12 }, 'basic', { contains: [title(12), description(12), 'bug', 'ui'], requests: [{ op: GET, path: `${ENCODED}/issues/12` }] }),
  t('get_issue', { iid: 9999 }, 'errors', { error: '404', attempts: { op: GET, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Writes, each checked by one later read.
  t('create_issue', { title: 'Dark mode toggle resets on reload', description: 'Preference is not persisted to local storage.', labels: 'bug,dark-mode' }, 'writes', { requests: [{ op: CREATE, method: 'POST', params: { title: 'Dark mode toggle resets on reload', description: 'Preference is not persisted to local storage.' } }], attempts: { op: CREATE, count: 1 } }),
  t('list_issues', { label: 'dark-mode' }, 'writes', { contains: ['Dark mode toggle resets on reload'], absent: [title(1)] }),
  t('update_issue', { iid: 3, add_labels: 'needs-design' }, 'writes', { requests: [{ op: EDIT, method: 'PUT', path: `${ENCODED}/issues/3` }] }),
  t('get_issue', { iid: 3 }, 'writes', { contains: ['needs-design', 'bug', 'web', title(3), description(3)] }),
  t('update_issue', { iid: 4, state_event: 'close' }, 'writes', { requests: [{ op: EDIT, method: 'PUT', params: { state_event: 'close' } }] }),
  t('get_issue', { iid: 4 }, 'writes', { contains: ['closed', title(4), 'ui'] }),
  t('update_issue', { iid: 5, title: 'Checkout total ignores the discount code' }, 'writes', { requests: [{ op: EDIT, method: 'PUT', params: { title: 'Checkout total ignores the discount code' } }] }),
  t('get_issue', { iid: 5 }, 'writes', { contains: ['Checkout total ignores the discount code', description(5), 'opened'] }),
  t('update_issue', { iid: 9999, state_event: 'close' }, 'errors', { error: '404', attempts: { op: EDIT, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('update_issue', { iid: 6, state_event: 'explode' }, 'errors', { error: true, attempts: { op: EDIT, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('add_comment', { iid: 8, body: 'Bisected to commit 4f2a9c1; reverting fixes it.' }, 'writes', { requests: [{ op: NOTE, method: 'POST', params: { body: 'Bisected to commit 4f2a9c1; reverting fixes it.' } }] }),
  t('get_issue', { iid: 8 }, 'writes', { contains: ['Bisected to commit 4f2a9c1; reverting fixes it.', title(8)] }),
  t('add_comment', { iid: 9999, body: 'Into the void' }, 'errors', { error: '404' }, { catches: ['errorAsSuccess'] }),
  // Limits: 429 waits until RateLimit-Reset, a 5xx is retried once, never a third try.
  t('get_issue', { iid: 10 }, 'retry', { contains: [title(10)], attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, headers: resetIn(2) }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_issue', { iid: 10 }, 'retry', { error: true, attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, headers: resetIn(2), times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_issue', { iid: 11 }, 'retry', { contains: [title(11)], attempts: { op: GET, count: 2 } }, { fault: { op: GET, status: 502 }, catches: ['noRetry'] }),
  t('add_comment', { iid: 11, body: 'Seen again on staging.' }, 'retry', { attempts: { op: NOTE, count: 2, minGapMs: 1000 } }, { fault: { op: NOTE, status: 429, headers: resetIn(2) }, catches: ['noRetry', 'retryNoWait'] }),
  t('list_issues', { state: 'all' }, 'retry', { contains: [title(1), title(130)], pages: { op: LIST, min: 2 } }, { fault: { op: LIST, status: 503, skip: 1 }, catches: ['noRetry', 'onePage'] }),
  t('get_issue', { iid: 14 }, 'basic', { contains: [title(14), 'closed'], attempts: { op: GET, count: 1 } }),
]
