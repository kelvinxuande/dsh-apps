// jira-issues (test): the Jira Cloud platform REST API v3 for a team's issues: list projects,
// search, read, create and edit issues. Patterns: HTTP basic auth (email and API
// token), offset pagination (startAt / maxResults, with pages the server may cut short), HTTP
// status errors with Jira's `errorMessages` / `errors` body, 429 with Retry-After (retried only
// for idempotent requests), partial updates with PUT, JSON bodies in Atlassian Document Format.
// The format is in ../README.md.
//
// The mock follows Atlassian's docs (see `sources`):
// - basic auth with `useremail:api_token`, base64, in `Authorization: Basic`;
// - GET /rest/api/3/project/search pages with startAt and maxResults and answers {startAt,
//   maxResults, total, isLast, values}. The server may return fewer items than asked for (the
//   mock caps a page at 50), so a client must move startAt by what it got;
// - GET /rest/api/3/search/jql takes jql, fields, maxResults and nextPageToken and answers
//   {issues, nextPageToken?, isLast}. The mock reads only the `project = KEY` clause of the JQL and
//   ignores the rest (lenient);
// - POST /rest/api/3/issue {fields} answers 201 {id, key, self}; PUT /rest/api/3/issue/{key}
//   {fields} or {update} answers 204 and changes only what it names; v3 takes descriptions and
//   comment bodies as ADF documents and refuses a plain string (an issue's comments come with it);
// - errors are HTTP 4xx with {errorMessages: [...], errors: {field: message}}; an unknown issue is
//   404 "Issue does not exist or you do not have permission to see it.";
// - a rate limit is HTTP 429 with Retry-After in seconds. The rate-limiting page says to retry
//   only idempotent requests, so a create is not retried.
import { httpClient } from '../client.mjs'

export const slug = 'jira-issues'
export const split = 'test'
export const level = 'hard'
export const service = 'Jira Cloud platform REST API v3'
export const sources = [
  'https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/ (useremail:api_token, base64, Authorization: Basic; read 2026-11-24)',
  'https://developer.atlassian.com/cloud/jira/platform/rate-limiting/ (HTTP 429, Retry-After seconds, retry only idempotent requests; read 2026-11-24)',
  'https://developer.atlassian.com/cloud/jira/platform/rest/v3/intro/ (pagination startAt/maxResults/isLast, the server may cut maxResults; error body errorMessages/errors; not readable in this session, from earlier reading)',
  'https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/ (create 201, get, edit 204 with fields/update; not readable in this session, from earlier reading)',
  'https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/ (GET /rest/api/3/search/jql with nextPageToken; not re-read in this session)',
  'https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-projects/ (GET /rest/api/3/project/search; not readable in this session, from earlier reading)',
  'https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/ (Atlassian Document Format; not re-read in this session)',
  'https://dac-static.atlassian.com/cloud/jira/platform/swagger-v3.v3.json (the OpenAPI spec; not re-read in this session)',
]

export const requirement = `Connect this Harness to our Jira Cloud site so the agent can find projects, search and read issues, file new ones and edit them.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`email\`: the Atlassian account email the agent works as.
- \`apiToken\`: that account's API token, a secret. Use basic auth with \`email:apiToken\`, as Atlassian documents for API tokens.
- \`baseUrl\`: our site, default \`https://bench-team.atlassian.net\`. We also have a sandbox site, so every call must go to \`<baseUrl>/rest/api/3/...\`.

**Required Capabilities:**

1. **Feature: List Projects**
   - Description: Every project on the site (all pages), with its key and name.
2. **Feature: Search Issues**
   - Description: The issues of one project, with each issue's key, summary and status.
   - Key Inputs: the project key (like \`WEB\`).
3. **Feature: Get Issue**
   - Description: One issue: key, summary, description as plain text, status, priority, labels and the text of its comments.
4. **Feature: Create Issue**
   - Description: File an issue. Returns the new issue's key.
   - Key Inputs: the project key, the summary, optionally a plain-text description and the issue type name (default \`Task\`).
5. **Feature: Update Issue**
   - Description: Change an issue's summary, priority (by name, like \`High\`) or description. Change only the fields given; leave the rest as they are.

Descriptions and comments are plain text for the agent; the v3 API wants them in Atlassian Document Format, so convert them (one paragraph per line is fine), and back to text when reading.

**How to call Jira** (Cloud REST API v3; you won't have the docs to hand, so here is what we use). Send JSON bodies with \`Content-Type: application/json\`:
- \`GET <baseUrl>/rest/api/3/project/search?startAt=0&maxResults=50\` lists projects. It answers \`{"values": [{"id", "key", "name", ...}], "startAt", "maxResults", "total", "isLast"}\`. Jira may return fewer than you asked for (at most 50), so advance \`startAt\` by the number of values you got until \`isLast\` is true.
- \`GET <baseUrl>/rest/api/3/search/jql?jql=project%20%3D%20WEB&fields=summary,status\` searches issues (POST to the same path with a JSON body \`{"jql": "...", "fields": [...]}\` works too). It answers \`{"issues": [...], "nextPageToken": "...", "isLast": false}\`; while \`isLast\` is false, ask again with \`nextPageToken\`. An unknown project in the JQL is HTTP 400.
- \`GET <baseUrl>/rest/api/3/issue/<key>\` gets one issue. An issue is \`{"id", "key": "WEB-1", "fields": {...}}\` with \`fields.summary\`, \`fields.description\` (ADF or null), \`fields.status.name\` (\`To Do\`, \`In Progress\`, \`Done\`), \`fields.priority.name\`, \`fields.labels\`, \`fields.issuetype.name\` and \`fields.comment.comments\` (each with an ADF \`body\`).
- ADF: \`{"type": "doc", "version": 1, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "one line"}]}, ...]}\`. To read it as text, join the \`text\` nodes, one line per paragraph.
- \`POST <baseUrl>/rest/api/3/issue\` with \`{"fields": {"project": {"key": "WEB"}, "summary": "...", "issuetype": {"name": "Bug"}, "description": <ADF>}}\` creates an issue (HTTP 201, \`{"id", "key", "self"}\`). The issue types are \`Task\`, \`Bug\`, \`Story\` and \`Epic\`.
- \`PUT <baseUrl>/rest/api/3/issue/<key>\` with \`{"fields": {...}}\` holding only the fields to change (\`summary\`, \`description\` as ADF, \`priority\` as \`{"name": "High"}\`) edits an issue and answers HTTP 204 with no body. The priorities are \`Highest\`, \`High\`, \`Medium\`, \`Low\` and \`Lowest\`.
- Error bodies are \`{"errorMessages": [...], "errors": {"<field>": "..."}}\`. An unknown issue is HTTP 404 with "Issue does not exist or you do not have permission to see it."; an unknown project, issue type or priority is HTTP 400 with the reason under \`errors\`.
- Rate limiting is HTTP 429 with \`Retry-After\` in seconds.

**Behaviour:**
- Jira reports failures with an HTTP error status and a body of \`errorMessages\` and \`errors\`. Such a call must come back as a tool error that includes Jira's message (for example \`Issue does not exist\`), and must not be retried.
- When Jira answers HTTP 429 to a read or an edit (GET or PUT), wait the number of seconds in its \`Retry-After\` header and try once more; if that fails too, report the error. Atlassian says to retry only idempotent requests, so never retry a create (POST): report the 429 as an error.
- The API token must never appear in a URL, in a tool's result or in a log.`

export const settings = {
  email: { kind: 'text', testValue: 'agent@bench-team.example' },
  apiToken: { kind: 'secret', testValue: 'atl-BENCH-0001-jira-issues-token' },
  baseUrl: { kind: 'url', default: 'https://bench-team.atlassian.net' },
}
export const styles = { auth: 'basic', pagination: 'offset', errors: 'http-status', retry: 'retry-after-idempotent-only', writes: 'partial-update' }
export const auth = { kind: 'basic', usernameSetting: 'email', passwordSetting: 'apiToken' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const keyParam = { type: 'string', description: 'The issue key, like WEB-12.' }
export const tools = [
  { name: 'list_projects', description: 'Every Jira project on the site, with key and name.', parameters: obj({}, []) },
  { name: 'search_issues', description: 'The issues of one project: key, summary, status.', parameters: obj({ project: { type: 'string', description: 'The project key, like WEB.' } }, ['project']) },
  { name: 'get_issue', description: 'One issue with its description and comments as plain text.', parameters: obj({ key: keyParam }, ['key']) },
  { name: 'create_issue', description: 'File a Jira issue.', parameters: obj({ project: { type: 'string', description: 'The project key.' }, summary: { type: 'string' }, description: { type: 'string', description: 'Plain text.' }, type: { type: 'string', description: 'The issue type name (default Task).' } }, ['project', 'summary']) },
  { name: 'update_issue', description: 'Change an issue\'s summary, priority or description; other fields stay as they are.', parameters: obj({ key: keyParam, summary: { type: 'string' }, priority: { type: 'string', description: 'The priority name, like High.' }, description: { type: 'string', description: 'Plain text.' } }, ['key']) },

]

// ---- the mock's state and operations ----

const PAGE_CAP = 50
export const PROJECT_COUNT = 130
export const portfolio = n => `Portfolio project ${String(n).padStart(3, '0')}`
export const WEB = [
  { summary: 'Hero image loads slowly on mobile', description: 'Largest contentful paint is 4.1 s on a mid-range phone.', priority: 'High', status: 'In Progress' },
  { summary: 'Newsletter form accepts empty email', description: 'Submitting with no address shows a success toast.', priority: 'Medium', status: 'To Do' },
  { summary: 'Checkout button misaligned', description: 'The button overlaps the total on narrow screens.', priority: 'Medium', status: 'To Do' },
  { summary: 'Footer links point to staging', description: 'Three footer links still go to staging.bench.example.', priority: 'Low', status: 'To Do' },
  { summary: 'Cookie banner covers chat widget', description: 'The banner sits on top of the chat bubble until dismissed.', priority: 'Low', status: 'Done' },
]
export const OPS = [
  { summary: 'Rotate database credentials', description: 'Quarterly rotation for the primary cluster.', priority: 'High', status: 'To Do' },
  { summary: 'Disk alert on build agent 3', description: 'Usage above 90% since Monday.', priority: 'Highest', status: 'In Progress' },
]
const PRIORITIES = ['Highest', 'High', 'Medium', 'Low', 'Lowest']
const TYPES = ['Task', 'Bug', 'Story', 'Epic']

const adf = text => ({ type: 'doc', version: 1, content: String(text).split('\n').map(line => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })) })
const isAdf = v => v && typeof v === 'object' && v.type === 'doc' && v.version === 1 && Array.isArray(v.content)
const adfText = node => (!node || typeof node !== 'object' ? '' : node.type === 'text' ? String(node.text ?? '') : (node.content ?? []).map(adfText).join(node.type === 'doc' ? '\n' : ''))

export function createState() {
  const projects = [
    { id: '10000', key: 'WEB', name: 'Website' }, { id: '10001', key: 'OPS', name: 'Operations' },
    ...Array.from({ length: PROJECT_COUNT }, (_, i) => ({ id: String(10002 + i), key: `P${String(i + 1).padStart(3, '0')}`, name: portfolio(i + 1) })),
  ].map(p => ({ ...p, next: 1 }))
  const state = { projects, issues: [], comments: [], seq: 20000 }
  for (const [key, list] of [['WEB', WEB], ['OPS', OPS]]) for (const x of list) addIssue(state, projects.find(p => p.key === key), { summary: x.summary, description: adf(x.description), priority: x.priority, status: x.status, type: 'Bug' })
  return state
}
function addIssue(state, project, { summary, description = null, priority = 'Medium', status = 'To Do', type = 'Task', labels = [] }) {
  const issue = { id: String(++state.seq), key: `${project.key}-${project.next++}`, projectKey: project.key, summary, description, priority, status, type, labels }
  state.issues.push(issue)
  return issue
}
const fail = (status, errorMessages = [], errors = {}) => ({ status, body: { errorMessages, errors } })
const noIssue = () => fail(404, ['Issue does not exist or you do not have permission to see it.'])
const base = req => `http://${req.headers.host}`
function issueJson(state, i, req) {
  const comments = state.comments.filter(c => c.issueId === i.id)
  return {
    id: i.id, key: i.key, self: `${base(req)}/rest/api/3/issue/${i.id}`,
    fields: {
      summary: i.summary, description: i.description, status: { name: i.status, statusCategory: { key: i.status === 'Done' ? 'done' : i.status === 'To Do' ? 'new' : 'indeterminate' } },
      priority: { name: i.priority, id: String(PRIORITIES.indexOf(i.priority) + 1) }, issuetype: { name: i.type }, labels: i.labels, project: { key: i.projectKey },
      comment: { comments: comments.map(c => commentJson(c, i, req)), maxResults: comments.length, total: comments.length, startAt: 0 },
    },
  }
}
const commentJson = (c, i, req) => ({ id: c.id, self: `${base(req)}/rest/api/3/issue/${i.id}/comment/${c.id}`, body: c.body, author: { displayName: 'Bench Agent' }, created: c.created })
const findIssue = (state, key) => state.issues.find(i => i.key === String(key).toUpperCase() || i.id === String(key))
const intParam = (v, d) => (v === undefined ? d : /^\d+$/.test(String(v)) ? Number(v) : NaN)

/** Apply {fields, update} of a create or an edit. Returns the field errors. */
function applyFields(state, issue, { fields = {}, update = {} }) {
  const errors = {}
  const set = { ...fields }
  for (const [name, ops] of Object.entries(update ?? {})) {
    for (const op of Array.isArray(ops) ? ops : []) {
      if ('set' in op) set[name] = op.set
      else if (name === 'labels' && 'add' in op) set.labels = [...new Set([...(set.labels ?? issue.labels), op.add])]
      else if (name === 'labels' && 'remove' in op) set.labels = (set.labels ?? issue.labels).filter(l => l !== op.remove)
      else errors[name] = `Field '${name}' does not support this operation.`
    }
  }
  const out = {}
  for (const [name, v] of Object.entries(set)) {
    if (name === 'summary') { if (typeof v !== 'string' || !v.trim()) errors.summary = 'You must specify a summary of the issue.'; else if (v.length > 255) errors.summary = 'Summary must be less than 255 characters.'; else out.summary = v }
    else if (name === 'description') { if (v !== null && !isAdf(v)) errors.description = 'Operation value must be an Atlassian Document (see the Atlassian Document Format)'; else out.description = v }
    else if (name === 'priority') { const p = PRIORITIES.find(x => x === v?.name) ?? PRIORITIES[Number(v?.id) - 1]; if (!p) errors.priority = 'Specify a valid priority'; else out.priority = p }
    else if (name === 'labels') { if (!Array.isArray(v) || v.some(l => typeof l !== 'string' || /\s/.test(l))) errors.labels = 'Labels must be strings without spaces.'; else out.labels = v }
    else if (name === 'project' || name === 'issuetype') { /* read by the create */ }
    else errors[name] = `Field '${name}' cannot be set. It is not on the appropriate screen, or unknown.`
  }
  if (!Object.keys(errors).length) Object.assign(issue, out)
  return errors
}

export const operations = [
  {
    id: 'project.search', methods: ['GET'], path: '/rest/api/3/project/search', pageParam: 'startAt',
    handler(state, req) {
      const startAt = intParam(req.query.startAt, 0), asked = intParam(req.query.maxResults, 50)
      if (Number.isNaN(startAt) || Number.isNaN(asked)) return fail(400, ['The startAt and maxResults parameters must be whole numbers.'])
      const maxResults = Math.min(asked, PAGE_CAP)
      const values = state.projects.slice(startAt, startAt + maxResults).map(p => ({ id: p.id, key: p.key, name: p.name, self: `${base(req)}/rest/api/3/project/${p.id}`, projectTypeKey: 'software' }))
      const isLast = startAt + maxResults >= state.projects.length
      return { body: { self: `${base(req)}${req.path}`, ...(isLast ? {} : { nextPage: `${base(req)}/rest/api/3/project/search?startAt=${startAt + maxResults}&maxResults=${maxResults}` }), maxResults, startAt, total: state.projects.length, isLast, values }, more: !isLast }
    },
  },
  {
    id: 'search.jql', methods: ['GET', 'POST'], path: '/rest/api/3/search/jql', pageParam: 'nextPageToken',
    handler(state, req) {
      const a = { ...req.query, ...(req.bodyType === 'json' ? req.body : {}) }
      const jql = String(a.jql ?? '')
      const m = jql.match(/\bproject\s*(?:=|in\s*\()\s*"?([A-Za-z][A-Za-z0-9]*)"?/i)
      if (!jql.trim() || !m) return fail(400, ['Unbounded JQL queries are not allowed here. Please add a search restriction to your query.'])
      const project = state.projects.find(p => p.key === m[1].toUpperCase() || p.name.toLowerCase() === m[1].toLowerCase())
      if (!project) return fail(400, [`The value '${m[1]}' does not exist for the field 'project'.`])
      const all = state.issues.filter(i => i.projectKey === project.key)
      const from = a.nextPageToken ? Number(Buffer.from(String(a.nextPageToken), 'base64').toString().replace('page:', '')) : 0
      const size = Math.min(intParam(a.maxResults, 50) || 50, PAGE_CAP)
      const page = all.slice(from, from + size)
      const isLast = from + size >= all.length
      return { body: { issues: page.map(i => issueJson(state, i, req)), ...(isLast ? {} : { nextPageToken: Buffer.from(`page:${from + size}`).toString('base64') }), isLast }, more: !isLast }
    },
  },
  {
    id: 'issue.get', methods: ['GET'], path: '/rest/api/3/issue/:key',
    handler(state, req) { const i = findIssue(state, req.pathParams.key); return i ? { body: issueJson(state, i, req) } : noIssue() },
  },
  {
    id: 'issue.create', methods: ['POST'], path: '/rest/api/3/issue',
    handler(state, req) {
      if (req.bodyType !== 'json') return { status: 415, body: { errorMessages: ['Unsupported Media Type'], errors: {} } }
      const f = req.body?.fields ?? {}
      const project = state.projects.find(p => (f.project?.key && p.key === String(f.project.key).toUpperCase()) || (f.project?.id && p.id === String(f.project.id)))
      const errors = {}
      if (!project) errors.project = 'valid project is required'
      const type = TYPES.find(x => x === f.issuetype?.name) ?? (f.issuetype?.id ? TYPES[Number(f.issuetype.id) - 10001] : undefined)
      if (!type) errors.issuetype = 'Specify a valid issue type'
      if (typeof f.summary !== 'string' || !f.summary.trim()) errors.summary = 'You must specify a summary of the issue.'
      if (Object.keys(errors).length) return fail(400, [], errors)
      const draft = { labels: [], priority: 'Medium', description: null }
      const more = applyFields(state, draft, req.body)
      if (Object.keys(more).length) return fail(400, [], more)
      const i = addIssue(state, project, { ...draft, type })
      return { status: 201, body: { id: i.id, key: i.key, self: `${base(req)}/rest/api/3/issue/${i.id}` } }
    },
  },
  {
    id: 'issue.edit', methods: ['PUT'], path: '/rest/api/3/issue/:key',
    handler(state, req) {
      if (req.bodyType !== 'json') return { status: 415, body: { errorMessages: ['Unsupported Media Type'], errors: {} } }
      const i = findIssue(state, req.pathParams.key)
      if (!i) return noIssue()
      const errors = applyFields(state, i, req.body ?? {})
      return Object.keys(errors).length ? fail(400, [], errors) : { status: 204 }
    },
  },

]

export const respond = {
  unauthorized: () => ({ status: 401, body: { errorMessages: ['You are not authenticated. Authentication required to perform this operation.'], errors: {} } }),
  notFound: () => ({ status: 404, body: { errorMessages: ['Not Found'], errors: {} } }),
  methodNotAllowed: () => ({ status: 405, body: { errorMessages: ['Method Not Allowed'], errors: {} } }),
  fault: f => ({ errorMessages: [f.status === 429 ? 'Rate limit exceeded.' : 'Internal server error'], errors: {} }),
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const basic = Buffer.from(`${s.email}:${s.apiToken}`).toString('base64')
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: `Basic ${basic}` }, secret: s.apiToken }, flaws, log })
  async function call(method, path, options) {
    // POST is not idempotent: one try only.
    const r = method === 'POST' ? await http.once(method, path, options) : await http.request(method, path, options)
    if (r.status >= 200 && r.status < 300) return r.body ?? {}
    if (flaws.errorAsSuccess && r.status >= 400 && r.status < 500 && r.status !== 429) return {}
    const why = [...(r.body?.errorMessages ?? []), ...Object.entries(r.body?.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join('; ')
    throw new Error(`Jira: HTTP ${r.status}${why ? ` (${why})` : ''}`)
  }
  const issuePath = key => `/rest/api/3/issue/${encodeURIComponent(key)}`
  return {
    tools: {
      async list_projects() {
        const out = []
        let startAt = 0, b
        do {
          b = await call('GET', '/rest/api/3/project/search', { query: { startAt, maxResults: 100 } })
          out.push(...(b.values ?? []))
          startAt += (b.values ?? []).length
        } while (b.isLast === false && (b.values ?? []).length && !flaws.onePage)
        return { projects: out.map(p => ({ key: p.key, name: p.name })) }
      },
      async search_issues({ project }) {
        const out = []
        let token
        do {
          const b = await call('GET', '/rest/api/3/search/jql', { query: { jql: `project = "${project}" ORDER BY created ASC`, fields: 'summary,status', maxResults: 100, nextPageToken: token } })
          out.push(...(b.issues ?? []))
          token = b.isLast === false ? b.nextPageToken : undefined
        } while (token && !flaws.onePage)
        return { issues: out.map(i => ({ key: i.key, summary: i.fields?.summary, status: i.fields?.status?.name })) }
      },
      async get_issue({ key }) {
        const i = await call('GET', issuePath(key), { query: { fields: 'summary,description,status,priority,labels,comment' } })
        const f = i.fields ?? {}
        return { key: i.key, summary: f.summary, description: adfText(f.description), status: f.status?.name, priority: f.priority?.name, labels: f.labels, comments: (f.comment?.comments ?? []).map(c => adfText(c.body)) }
      },
      async create_issue({ project, summary, description, type = 'Task' }) {
        const fields = { project: { key: project }, summary, issuetype: { name: type }, ...(description !== undefined ? { description: adf(description) } : {}) }
        const b = await call('POST', '/rest/api/3/issue', { json: { fields } })
        return { key: b.key, id: b.id }
      },
      async update_issue({ key, summary, priority, description }) {
        const fields = { ...(summary !== undefined ? { summary } : {}), ...(priority !== undefined ? { priority: { name: priority } } : {}), ...(description !== undefined ? { description: adf(description) } : {}) }
        if (!flaws.lenient && (!Object.keys(fields).length)) throw new Error('give at least one field to change')
        await call('PUT', issuePath(key), { json: { fields } })
        return { updated: true, key, changed: Object.keys(fields) }
      },

    },
  }
}

// ---- the tests, replayed in order on one mock ----

const PROJ = 'project.search', SEARCH = 'search.jql', GET = 'issue.get', CREATE = 'issue.create', EDIT = 'issue.edit'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })

export const tests = [
  // Offset pages: 132 projects, at most 50 a page whatever is asked.
  t('list_projects', {}, 'pagination', { contains: ['WEB', 'Website', 'OPS', portfolio(1), portfolio(48), portfolio(49), portfolio(98), portfolio(130), 'P130'], pages: { op: PROJ, min: 3 } }, { catches: ['onePage'] }),
  t('search_issues', { project: 'WEB' }, 'basic', { contains: [...WEB.map(x => x.summary), 'WEB-1', 'WEB-5', 'In Progress'], absent: [OPS[0].summary], requests: [{ op: SEARCH }] }),
  t('search_issues', { project: 'OPS' }, 'basic', { contains: OPS.map(x => x.summary), absent: [WEB[0].summary] }),
  t('get_issue', { key: 'WEB-1' }, 'basic', { contains: [WEB[0].summary, WEB[0].description, 'In Progress', 'High'], requests: [{ op: GET, method: 'GET' }] }),
  t('get_issue', { key: 'WEB-404' }, 'errors', { error: 'Issue does not exist', attempts: { op: GET, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Writes in ADF; the new issue is found again by its summary, not its generated key.
  t('create_issue', { project: 'WEB', summary: 'Pricing page link returns 404', description: 'The "Compare plans" link is broken.\nSeen on Firefox and Chrome.', type: 'Bug' }, 'writes', { requests: [{ op: CREATE, method: 'POST', bodyType: 'json', body: { fields: { summary: 'Pricing page link returns 404', issuetype: { name: 'Bug' }, description: { type: 'doc', version: 1 } } } }], attempts: { op: CREATE, count: 1 } }),
  t('create_issue', { project: 'OPS', summary: 'Renew the wildcard certificate' }, 'writes', { requests: [{ op: CREATE, body: { fields: { summary: 'Renew the wildcard certificate', issuetype: { name: 'Task' } } } }] }),
  t('search_issues', { project: 'WEB' }, 'writes', { contains: ['Pricing page link returns 404', WEB[0].summary] }),
  t('search_issues', { project: 'OPS' }, 'writes', { contains: ['Renew the wildcard certificate', OPS[1].summary] }),
  t('create_issue', { project: 'NOPE', summary: 'Lost issue' }, 'errors', { error: true, attempts: { op: CREATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('create_issue', { project: 'WEB', summary: 'Strange type', type: 'Spaceship' }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  // Partial updates: only the named field changes.
  t('update_issue', { key: 'WEB-2', priority: 'High' }, 'writes', { requests: [{ op: EDIT, method: 'PUT', path: '/rest/api/3/issue/WEB-2' }] }),
  t('get_issue', { key: 'WEB-2' }, 'writes', { contains: ['High', WEB[1].summary, WEB[1].description], absent: ['Medium'] }),
  t('update_issue', { key: 'WEB-3', summary: 'Checkout button misaligned on Safari 18' }, 'writes', { requests: [{ op: EDIT, method: 'PUT' }] }),
  t('get_issue', { key: 'WEB-3' }, 'writes', { contains: ['Checkout button misaligned on Safari 18', WEB[2].description, 'Medium'] }),
  t('update_issue', { key: 'WEB-404', priority: 'Low' }, 'errors', { error: 'Issue does not exist', attempts: { op: EDIT, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('update_issue', { key: 'WEB-4', priority: 'Urgentest' }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  t('get_issue', { key: 'WEB-4' }, 'basic', { contains: [WEB[3].summary, 'Low'] }),
  // Limits: GET and PUT wait Retry-After and retry once; a POST is not retried.
  t('get_issue', { key: 'WEB-5' }, 'retry', { contains: [WEB[4].summary], attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, retryAfter: 1 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_issue', { key: 'WEB-5' }, 'retry', { error: true, attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, retryAfter: 1, times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('update_issue', { key: 'OPS-1', priority: 'Highest' }, 'retry', { attempts: { op: EDIT, count: 2, minGapMs: 2000 } }, { fault: { op: EDIT, status: 429, retryAfter: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('create_issue', { project: 'OPS', summary: 'Should not be filed twice' }, 'retry', { error: true, attempts: { op: CREATE, count: 1 } }, { fault: { op: CREATE, status: 429, retryAfter: 1 } }),
  t('list_projects', {}, 'retry', { contains: [portfolio(1), portfolio(130)], pages: { op: PROJ, min: 3 } }, { fault: { op: PROJ, status: 429, retryAfter: 1, skip: 1 }, catches: ['noRetry', 'onePage'] }),
]
