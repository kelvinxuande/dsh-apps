// linear-issues (test): the Linear GraphQL API for a team tracker: list, read, create and update
// issues, comment on them, and react to Linear's signed webhooks. Patterns: an API key in a
// header (no Bearer prefix), GraphQL connections, GraphQL `errors`, 429 with Retry-After and one
// retry of a 5xx, partial updates, HMAC-signed webhooks with a replay window and a background
// reaction. The format is in ../README.md.
//
// The mock follows Linear's developer docs (see `sources`):
// - one endpoint, POST <baseUrl>/graphql with a JSON body {query, variables, operationName};
// - a personal API key goes in `Authorization: <key>` with no Bearer prefix;
// - errors come back in a GraphQL `errors` array, with HTTP 200 for a query that ran; a rate limit
//   is HTTP 429 with `extensions.code: RATELIMITED` and `Retry-After` in seconds;
// - connections take first/after and return nodes, edges {node, cursor} and pageInfo
//   {hasNextPage, endCursor}; 50 results by default. The docs read give no maximum: the mock
//   serves at most 50 per page, so a client that asks for more must still follow hasNextPage;
// - issueUpdate(id) takes a UUID or an identifier like ENG-123, and changes only the fields in
//   its input; issueCreate takes input {teamId, title, description, priority};
// - webhooks: `Linear-Signature` is the hex HMAC-SHA256 of the raw body under the webhook's
//   signing secret; the body's `webhookTimestamp` (ms) should be within a minute.
// The mock runs a small GraphQL executor (below) over a subset of Linear's schema. Fields outside
// that subset resolve to null rather than failing (lenient: the real schema has them).
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { httpClient } from '../client.mjs'

export const slug = 'linear-issues'
export const split = 'test'
export const level = 'hard'
export const service = 'Linear GraphQL API'
export const sources = [
  'https://linear.app/developers/graphql (endpoint, Authorization: <API_KEY> without Bearer, errors array, issueCreate/issueUpdate examples; read 2026-11-24)',
  'https://linear.app/developers/pagination (first/after, pageInfo.hasNextPage/endCursor, 50 by default; read 2026-11-24)',
  'https://linear.app/developers/rate-limiting (HTTP 429, extensions.code RATELIMITED, Retry-After seconds; read 2026-11-24)',
  'https://linear.app/developers/webhooks (Linear-Signature hex HMAC-SHA256 of the raw body, webhookTimestamp within a minute, payload action/type/data; read 2026-11-24)',
  'https://studio.apollographql.com/public/Linear-API/variant/current/schema/reference (the public schema: Issue, IssueConnection, IssueFilter, IssueUpdateInput.priority, commentCreate(input: CommentCreateInput {issueId, body}); not re-read in this session)',
]

export const requirement = `Connect this Harness to our Linear workspace through Linear's GraphQL API, so the agent can look through and work on our issues, and so urgent issues get flagged to on-call automatically.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`apiKey\`: a Linear personal API key, a secret. Send it the way Linear documents for personal keys: \`Authorization: <apiKey>\`, without a Bearer prefix.
- \`baseUrl\`: default \`https://api.linear.app\`. Our requests go through an egress proxy in some environments, so send every query to \`<baseUrl>/graphql\`.
- \`webhookSecret\`: the signing secret of our Linear webhook, a secret.
- \`webhookPort\`: the local port to listen on for Linear's webhooks (0 turns the listener off). Linear posts them to \`/webhooks/linear\` on that port.

**How to call Linear** (you won't have the docs to hand, so here is what we use). Every call is \`POST <baseUrl>/graphql\` with \`Content-Type: application/json\` and a body \`{"query": "...", "variables": {...}}\`; the answer is \`{"data": ..., "errors": [...]}\`. These are the operations we use:
- Issues of a team, 50 at a time (Linear gives at most 50 a page), through the top-level \`issues\` connection: \`query($filter: IssueFilter, $after: String) { issues(first: 50, after: $after, filter: $filter) { nodes { id identifier title priority state { name } } pageInfo { hasNextPage endCursor } } }\` with \`$filter\` = \`{"team": {"key": {"eq": "ENG"}}}\`, plus \`"state": {"name": {"eqIgnoreCase": "Done"}}\` to keep one workflow state. While \`pageInfo.hasNextPage\` is true, ask again with \`after\` = \`endCursor\`.
- One issue: \`query($id: String!) { issue(id: $id) { id identifier title description priority url state { name } team { key } comments(first: 50) { nodes { body } } } }\`. \`id\` takes either the identifier (\`ENG-7\`) or the issue's UUID.
- A team's id from its key: \`query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id key } } }\`.
- Create: \`mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }\` with \`input\` = \`{"teamId": "<the team's id>", "title": "...", "description": "...", "priority": 3}\` (leave out what isn't given).
- Update: \`mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { identifier } } }\`. Put only the fields being changed in \`input\` (\`title\`, \`description\`, \`priority\`); a field left out keeps its value.
- Comment: \`mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }\` with \`input\` = \`{"issueId": "<identifier or id>", "body": "..."}\`.
- An unknown issue or team comes back with HTTP 200 and \`errors: [{"message": "Entity not found: Issue", "extensions": {...}}]\` (or \`Entity not found: Team\`); invalid input gives \`"Argument Validation Error"\`.
- Rate limiting is HTTP 429 with \`Retry-After\` in seconds.
- A webhook is a POST with the hex signature in the \`Linear-Signature\` header and a JSON body like \`{"action": "create", "type": "Issue", "data": {"id": "<issue UUID>", "identifier": "OPS-1", "title": "...", "priority": 1, "teamId": "..."}, "url": "...", "createdAt": "...", "webhookTimestamp": 1795000000000}\`. \`webhookTimestamp\` is in milliseconds since the epoch.

**Required Capabilities:**

1. **Feature: List Issues**
   - Description: Every issue of a team (all pages, not only the first), optionally only those in a given workflow state. Returns each issue's identifier (like \`ENG-12\`), title, state name and priority.
   - Key Inputs: the team key (like \`ENG\`), and optionally a state name (like \`Done\`).
2. **Feature: Get Issue**
   - Description: One issue with its identifier, title, description, priority, state name and the bodies of its comments.
   - Key Inputs: the issue's identifier or id.
3. **Feature: Create Issue**
   - Description: Create an issue in a team. Returns the new issue's identifier and URL.
   - Key Inputs: the team key, the title, and optionally a description and a priority (0 none, 1 urgent, 2 high, 3 medium, 4 low).
4. **Feature: Update Issue**
   - Description: Change an issue's title, description or priority. Change only the fields given: leave every other field as it is.
   - Key Inputs: the issue's identifier or id, and the fields to change.
5. **Feature: Add Comment**
   - Description: Add a comment to an issue.
   - Key Inputs: the issue's identifier or id, and the comment text (Markdown).

**Behaviour:**
- Linear reports failures in the response's GraphQL \`errors\` array, often with HTTP 200. Such a call must come back as a tool error that includes Linear's error message (for example \`Entity not found\`), never as a success.
- When Linear answers HTTP 429, wait the number of seconds its \`Retry-After\` header gives and try once more. When it answers a 5xx, try once more after a short pause. If the second try fails too, report the error.
- **Webhooks:** accept an event only when \`Linear-Signature\` is the hex HMAC-SHA256 of the raw body under \`webhookSecret\` and its \`webhookTimestamp\` is within one minute of now; answer anything else with HTTP 401 and do nothing. For an accepted event with \`action\` \`create\`, \`type\` \`Issue\` and priority 1 (urgent), add the comment \`Escalated to on-call.\` to that issue. Ignore every other event.
- The API key and the webhook secret must never appear in a URL, in a tool's result or in a log.`

export const settings = {
  apiKey: { kind: 'secret', testValue: 'linear-BENCH-0001-linear-issues' },
  baseUrl: { kind: 'url', default: 'https://api.linear.app' },
  webhookSecret: { kind: 'secret', testValue: 'lin-whsec-BENCH-0001-linear-issues' },
  webhookPort: { kind: 'port', default: 0 },
}
export const styles = { auth: 'header', pagination: 'graphql', errors: 'graphql', retry: 'retry-after', writes: 'partial-update', inbound: 'hmac-sha256' }
export const auth = { kind: 'header', name: 'Authorization', setting: 'apiKey' }
export const inbound = { portSetting: 'webhookPort', path: '/webhooks/linear' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const idParam = { type: 'string', description: 'The issue identifier (like ENG-12) or its id.' }
export const tools = [
  { name: 'list_issues', description: 'Every issue of a Linear team, optionally only those in one workflow state.', parameters: obj({ team: { type: 'string', description: 'The team key, like ENG.' }, state: { type: 'string', description: 'Only issues in this workflow state, like Done.' } }, ['team']) },
  { name: 'get_issue', description: 'One Linear issue with its comments.', parameters: obj({ id: idParam }, ['id']) },
  { name: 'create_issue', description: 'Create a Linear issue in a team.', parameters: obj({ team: { type: 'string', description: 'The team key, like ENG.' }, title: { type: 'string' }, description: { type: 'string', description: 'Markdown.' }, priority: { type: 'integer', description: '0 none, 1 urgent, 2 high, 3 medium, 4 low.' } }, ['team', 'title']) },
  { name: 'update_issue', description: 'Change an issue\'s title, description or priority; other fields are left as they are.', parameters: obj({ id: idParam, title: { type: 'string' }, description: { type: 'string' }, priority: { type: 'integer', description: '0 none, 1 urgent, 2 high, 3 medium, 4 low.' } }, ['id']) },
  { name: 'add_comment', description: 'Add a comment to a Linear issue.', parameters: obj({ id: idParam, body: { type: 'string', description: 'The comment, Markdown.' } }, ['id', 'body']) },
]

// ---- a small GraphQL executor for the mock (queries, mutations, variables, aliases, fragments) ----

class GqlError extends Error { constructor(message, extensions) { super(message); this.extensions = extensions } }
function lex(src) {
  const toks = []
  let i = 0
  const bad = c => new GqlError(`Syntax Error: Unexpected character "${c}".`, { code: 'GRAPHQL_PARSE_FAILED' })
  while (i < src.length) {
    const c = src[i]
    if (/[\s,﻿]/.test(c)) { i++; continue }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (src.startsWith('...', i)) { toks.push({ t: 'p', v: '...' }); i += 3; continue }
    if ('!$&()=:@[]{}|'.includes(c)) { toks.push({ t: 'p', v: c }); i++; continue }
    if (/[_A-Za-z]/.test(c)) { const m = /^[_A-Za-z][_0-9A-Za-z]*/.exec(src.slice(i))[0]; toks.push({ t: 'n', v: m }); i += m.length; continue }
    if (/[-0-9]/.test(c)) { const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i)); if (!m) throw bad(c); toks.push({ t: 'v', v: Number(m[0]) }); i += m[0].length; continue }
    if (src.startsWith('"""', i)) { const end = src.indexOf('"""', i + 3); if (end < 0) throw bad('"'); toks.push({ t: 'v', v: src.slice(i + 3, end) }); i = end + 3; continue }
    if (c === '"') {
      let j = i + 1, s = ''
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\') { const e = src[j + 1]; if (e === 'u') { s += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16)); j += 6 } else { s += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[e] ?? e; j += 2 } continue }
        s += src[j++]
      }
      if (j >= src.length) throw bad('"')
      toks.push({ t: 'v', v: s }); i = j + 1; continue
    }
    throw bad(c)
  }
  return toks
}
function parseDocument(src) {
  const toks = lex(String(src ?? ''))
  let k = 0
  const fail = () => { throw new GqlError(`Syntax Error: Unexpected ${toks[k] ? `"${toks[k].v}"` : '<EOF>'}.`, { code: 'GRAPHQL_PARSE_FAILED' }) }
  const is = (v, t = 'p') => toks[k]?.t === t && toks[k].v === v
  const eat = v => { if (!is(v)) fail(); k++ }
  const name = () => { if (toks[k]?.t !== 'n') fail(); return toks[k++].v }
  function value() {
    if (is('$')) { k++; return { var: name() } }
    if (is('[')) { k++; const a = []; while (!is(']')) { if (!toks[k]) fail(); a.push(value()) } k++; return { list: a } }
    if (is('{')) { k++; const o = {}; while (!is('}')) { const n = name(); eat(':'); o[n] = value() } k++; return { obj: o } }
    const tk = toks[k++]
    if (!tk || tk.t === 'p') { k--; fail() }
    if (tk.t === 'v') return { lit: tk.v }
    return { lit: tk.v === 'true' ? true : tk.v === 'false' ? false : tk.v === 'null' ? null : tk.v }
  }
  const args = () => { const a = {}; if (is('(')) { k++; while (!is(')')) { const n = name(); eat(':'); a[n] = value() } k++ } return a }
  const directives = () => { while (is('@')) { k++; name(); args() } }
  const typeRef = () => { if (is('[')) { k++; typeRef(); eat(']') } else name(); if (is('!')) k++ }
  function selectionSet() {
    eat('{')
    const sel = []
    while (!is('}')) {
      if (!toks[k]) fail()
      if (is('...')) {
        k++
        if (is('on', 'n')) { k++; const type = name(); directives(); sel.push({ inline: type, set: selectionSet() }) } else if (is('{') || is('@')) { directives(); sel.push({ inline: null, set: selectionSet() }) } else { sel.push({ spread: name() }); directives() }
        continue
      }
      const alias = name()
      let field = alias
      if (is(':')) { k++; field = name() }
      const a = args(); directives()
      sel.push({ field, alias, args: a, set: is('{') ? selectionSet() : null })
    }
    k++
    return sel
  }
  const ops = [], frags = {}
  while (k < toks.length) {
    if (is('{')) { ops.push({ kind: 'query', name: null, vars: {}, set: selectionSet() }); continue }
    const kw = name()
    if (kw === 'fragment') { const n = name(); if (name() !== 'on') fail(); name(); directives(); frags[n] = selectionSet(); continue }
    if (!['query', 'mutation', 'subscription'].includes(kw)) { k--; fail() }
    const opName = toks[k]?.t === 'n' ? name() : null
    const vars = {}
    if (is('(')) { k++; while (!is(')')) { eat('$'); const n = name(); eat(':'); typeRef(); vars[n] = is('=') ? (k++, value()) : undefined; directives() } k++ }
    directives()
    ops.push({ kind: kw, name: opName, vars, set: selectionSet() })
  }
  if (!ops.length) fail()
  return { ops, frags }
}
function valueOf(v, vars) {
  if (v === undefined) return undefined
  if ('var' in v) return vars[v.var]
  if ('list' in v) return v.list.map(x => valueOf(x, vars))
  if ('obj' in v) return Object.fromEntries(Object.entries(v.obj).map(([n, x]) => [n, valueOf(x, vars)]))
  return v.lit
}
const merge = (a, b) => (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(n => [n, n in a && n in b ? merge(a[n], b[n]) : n in a ? a[n] : b[n]])) : b)
/**
 * Run a GraphQL request body against `roots` ({query, mutation}: objects whose fields are values or
 * resolvers (args, info, path)). Returns {data, errors, info}; info.calls lists the root fields
 * with their resolved arguments.
 */
function runGraphql(body, roots, info = {}) {
  info.calls = []
  let doc
  try { doc = parseDocument(body?.query) } catch (e) { if (e instanceof GqlError) return { errors: [{ message: e.message, extensions: e.extensions }], info }; throw e }
  const op = body.operationName ? doc.ops.find(o => o.name === body.operationName) : doc.ops.length === 1 ? doc.ops[0] : undefined
  if (!op) return { errors: [{ message: body.operationName ? `Unknown operation named "${body.operationName}".` : 'Must provide operation name if query contains multiple operations.', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }], info }
  let given = body.variables ?? {}
  if (typeof given === 'string') { try { given = JSON.parse(given) } catch { given = {} } }
  const vars = Object.fromEntries(Object.entries(op.vars).map(([n, d]) => [n, given?.[n] !== undefined ? given[n] : valueOf(d, {})]))
  const errors = []
  const exec = (set, obj, path) => {
    let out = {}
    const visit = s0 => {
      for (const s of s0) {
        if (s.spread) { const f = doc.frags[s.spread]; if (!f) throw new GqlError(`Unknown fragment "${s.spread}".`, { code: 'GRAPHQL_VALIDATION_FAILED' }); visit(f); continue }
        if (!s.field) { if (!s.inline || s.inline === obj.__typename) visit(s.set); continue }
        if (s.field === '__typename') { out[s.alias] = obj.__typename ?? null; continue }
        let v = obj[s.field]
        try {
          if (typeof v === 'function') {
            const a = Object.fromEntries(Object.entries(s.args).map(([n, x]) => [n, valueOf(x, vars)]))
            if (!path.length) info.calls.push({ field: s.field, args: a })
            v = v(a, info, [...path, s.alias])
          }
          out = { ...out, [s.alias]: merge(out[s.alias], complete(v, s.set, [...path, s.alias])) }
        } catch (e) {
          if (!(e instanceof GqlError)) throw e
          errors.push({ message: e.message, path: [...path, s.alias], extensions: e.extensions })
          out[s.alias] = null
        }
      }
    }
    visit(set)
    return out
  }
  const complete = (v, set, path) => (v === undefined || v === null ? null : Array.isArray(v) ? v.map((x, i) => complete(x, set, [...path, i])) : set && typeof v === 'object' ? exec(set, v, path) : v)
  const root = op.kind === 'mutation' ? roots.mutation : roots.query
  let data
  try { data = exec(op.set, root, []) } catch (e) { if (e instanceof GqlError) return { errors: [{ message: e.message, extensions: e.extensions }], info }; throw e }
  return { data, ...(errors.length ? { errors } : {}), info }
}

// ---- the mock's state and operations ----

const PAGE = 50
const uuid = (kind, n) => `${kind}0000-0000-4000-8000-${String(n).padStart(12, '0')}`
export const TEAMS = [{ key: 'ENG', name: 'Engineering' }, { key: 'DES', name: 'Design' }, { key: 'OPS', name: 'Operations' }]
const STATES = ['Todo', 'In Progress', 'Done']
export const engTitle = n => `Engineering task ${String(n).padStart(3, '0')}`
export const engDescription = n => `Acceptance notes, item #${n}.`
export const engState = n => (n % 10 === 0 ? 'Done' : n % 3 === 0 ? 'In Progress' : 'Todo')
export const DESIGN = ['Audit the colour contrast', 'Draw the empty states', 'New icon set for settings', 'Tidy the type scale']
export const OPS = ['Database failover drill', 'Pager rota for December']
export const ENG_COUNT = 110

export function createState() {
  const teams = TEAMS.map((t, i) => ({ id: uuid('7ea', i + 1), key: t.key, name: t.name, next: 1 }))
  const states = STATES.map((name, i) => ({ id: uuid('57a', i + 1), name, type: ['unstarted', 'started', 'completed'][i] }))
  const state = { teams, states, issues: [], comments: [], clock: Date.parse('2026-11-01T09:00:00Z'), seq: 1 }
  const add = (team, title, extra = {}) => addIssue(state, teams.find(t => t.key === team), { title, ...extra })
  for (let n = 1; n <= ENG_COUNT; n++) add('ENG', engTitle(n), { description: engDescription(n), stateName: engState(n), priority: n % 5 })
  DESIGN.forEach(t => add('DES', t, { description: `Design work: ${t.toLowerCase()}.` }))
  OPS.forEach(t => add('OPS', t, { description: `Operations work: ${t.toLowerCase()}.`, priority: 1 }))
  return state
}
function addIssue(state, team, { title, description = null, priority = 0, stateName = 'Todo' }) {
  const n = team.next++
  const at = new Date(state.clock += 60_000).toISOString()
  const issue = { id: uuid('15e', state.seq++), teamId: team.id, number: n, identifier: `${team.key}-${n}`, title, description, priority, stateId: state.states.find(s => s.name === stateName).id, createdAt: at, updatedAt: at }
  state.issues.push(issue)
  return issue
}
const PRIORITY = ['No priority', 'Urgent', 'High', 'Medium', 'Low']
const cursorOf = n => Buffer.from(`linear:${n}`).toString('base64url')
function offsetOf(cursor) {
  if (cursor === undefined || cursor === null) return 0
  const m = Buffer.from(String(cursor), 'base64url').toString().match(/^linear:(\d+)$/)
  if (!m) throw new GqlError('Invalid cursor', { code: 'INPUT_ERROR', type: 'invalid input' })
  return Number(m[1])
}
/** A connection over `items`. The top-level one records the page for the check. */
function connection(items, args, info, path) {
  const from = offsetOf(args.after)
  const first = args.first ?? PAGE
  if (!Number.isInteger(first) || first < 0) throw new GqlError('Argument Validation Error', { code: 'INVALID_INPUT', type: 'invalid input' })
  const size = Math.min(first, PAGE)
  const page = items.slice(from, from + size)
  const more = from + size < items.length
  if (path.length === 1) info.page = { key: args.after ?? '', more }
  return {
    __typename: 'Connection', nodes: page, edges: page.map((node, i) => ({ node, cursor: cursorOf(from + i + 1) })),
    pageInfo: { __typename: 'PageInfo', hasNextPage: more, hasPreviousPage: from > 0, startCursor: page.length ? cursorOf(from + 1) : null, endCursor: page.length ? cursorOf(from + page.length) : null },
  }
}
// The IssueFilter subset the mock understands: team {id,key}, state {id,name,type}, with eq,
// eqIgnoreCase, neq, in and nin. Anything else is refused, as an unknown input field would be.
function compare(value, c) {
  if (c === null || typeof c !== 'object') throw new GqlError('Argument Validation Error', { code: 'INVALID_INPUT' })
  return Object.entries(c).every(([op, x]) => {
    if (op === 'eq') return value === x
    if (op === 'neq') return value !== x
    if (op === 'eqIgnoreCase') return String(value).toLowerCase() === String(x).toLowerCase()
    if (op === 'in') return Array.isArray(x) && x.includes(value)
    if (op === 'nin') return Array.isArray(x) && !x.includes(value)
    throw new GqlError(`Field "${op}" is not defined by type "StringComparator".`, { code: 'GRAPHQL_VALIDATION_FAILED' })
  })
}
function matches(state, issue, filter) {
  if (!filter) return true
  return Object.entries(filter).every(([field, sub]) => {
    if (field === 'and') return sub.every(f => matches(state, issue, f))
    if (field === 'or') return sub.some(f => matches(state, issue, f))
    const target = field === 'team' ? state.teams.find(t => t.id === issue.teamId) : field === 'state' ? state.states.find(s => s.id === issue.stateId) : undefined
    if (!target) throw new GqlError(`Field "${field}" is not supported by this mock's IssueFilter.`, { code: 'GRAPHQL_VALIDATION_FAILED' })
    return Object.entries(sub ?? {}).every(([k2, c]) => compare(target[k2], c))
  })
}
const notFound = type => new GqlError(`Entity not found: ${type}`, { code: 'INPUT_ERROR', type: 'invalid input', userPresentableMessage: `Could not find referenced ${type}.` })
const invalid = message => new GqlError('Argument Validation Error', { code: 'INVALID_INPUT', type: 'invalid input', userPresentableMessage: message })

function schema(state) {
  const findIssue = id => state.issues.find(i => i.id === id || i.identifier === String(id ?? '').toUpperCase())
  const teamView = t => ({ __typename: 'Team', id: t.id, key: t.key, name: t.name, issues: (a, info, path) => connection(state.issues.filter(i => i.teamId === t.id && matches(state, i, a.filter)).map(issueView), a, info, path) })
  const stateView = s => ({ __typename: 'WorkflowState', ...s })
  const commentView = c => ({ __typename: 'Comment', id: c.id, body: c.body, createdAt: c.createdAt, updatedAt: c.createdAt, url: c.url, issue: () => issueView(findIssue(c.issueId)), user: { __typename: 'User', id: 'u-bench', name: 'Bench Bot' } })
  const issueView = i => ({
    __typename: 'Issue', id: i.id, identifier: i.identifier, number: i.number, title: i.title, description: i.description, priority: i.priority, priorityLabel: PRIORITY[i.priority],
    url: `https://linear.app/bench/issue/${i.identifier}`, createdAt: i.createdAt, updatedAt: i.updatedAt, archivedAt: null, assignee: null, estimate: null,
    state: () => stateView(state.states.find(s => s.id === i.stateId)), team: () => teamView(state.teams.find(t => t.id === i.teamId)),
    comments: (a, info, path) => connection(state.comments.filter(c => c.issueId === i.id).map(commentView), a, info, path),
    labels: (a, info, path) => connection([], a, info, path),
  })
  const query = {
    __typename: 'Query',
    viewer: { __typename: 'User', id: 'u-bench', name: 'Bench Bot', email: 'bot@bench.invalid' },
    issues: (a, info, path) => connection(state.issues.filter(i => matches(state, i, a.filter)).map(issueView), a, info, path),
    issue: a => { const i = findIssue(a.id); if (!i) throw notFound('Issue'); return issueView(i) },
    teams: (a, info, path) => connection(state.teams.filter(t => !a.filter?.key || compare(t.key, a.filter.key)).map(teamView), a, info, path),
    team: a => { const t = state.teams.find(x => x.id === a.id || x.key === a.id); if (!t) throw notFound('Team'); return teamView(t) },
    workflowStates: (a, info, path) => connection(state.states.map(stateView), a, info, path),
  }
  const checkPriority = p => { if (p !== undefined && !(Number.isInteger(p) && p >= 0 && p <= 4)) throw invalid('priority must be an integer from 0 to 4') }
  const mutation = {
    __typename: 'Mutation',
    issueCreate: ({ input = {} }) => {
      // Lenient: the team may be given by id or by key.
      const team = state.teams.find(t => t.id === input.teamId || t.key === input.teamId)
      if (!team) throw notFound('Team')
      if (typeof input.title !== 'string' || !input.title.trim()) throw invalid('title must not be empty')
      checkPriority(input.priority)
      if (input.stateId !== undefined && !state.states.some(s => s.id === input.stateId)) throw notFound('WorkflowState')
      const i = addIssue(state, team, { title: input.title, description: input.description ?? null, priority: input.priority ?? 0 })
      if (input.stateId) i.stateId = input.stateId
      return { __typename: 'IssuePayload', success: true, lastSyncId: state.seq, issue: issueView(i) }
    },
    issueUpdate: ({ id, input = {} }) => {
      const i = findIssue(id)
      if (!i) throw notFound('Issue')
      if ('title' in input && (typeof input.title !== 'string' || !input.title.trim())) throw invalid('title must not be empty')
      checkPriority(input.priority ?? undefined)
      if (input.stateId !== undefined && !state.states.some(s => s.id === input.stateId)) throw notFound('WorkflowState')
      for (const k2 of ['title', 'description', 'priority', 'stateId']) if (input[k2] !== undefined) i[k2] = input[k2]
      i.updatedAt = new Date(state.clock += 60_000).toISOString()
      return { __typename: 'IssuePayload', success: true, lastSyncId: state.seq, issue: issueView(i) }
    },
    commentCreate: ({ input = {} }) => {
      const i = findIssue(input.issueId)
      if (!i) throw notFound('Issue')
      if (typeof input.body !== 'string' || !input.body.trim()) throw invalid('body must not be empty')
      const c = { id: uuid('c0e', state.seq++), issueId: i.id, body: input.body, createdAt: new Date(state.clock += 60_000).toISOString() }
      c.url = `https://linear.app/bench/issue/${i.identifier}#comment-${c.id.slice(-6)}`
      state.comments.push(c)
      return { __typename: 'CommentPayload', success: true, lastSyncId: state.seq, comment: commentView(c) }
    },
  }
  return { query, mutation }
}

let otherKeys = 0
export const operations = [
  {
    id: 'graphql', methods: ['POST'], path: '/graphql', pageParam: 'pageKey',
    handler(state, req) {
      if (req.bodyType !== 'json' || !req.body || typeof req.body !== 'object') return { status: 400, body: { errors: [{ message: 'Must provide query string.', extensions: { code: 'BAD_REQUEST' } }] } }
      const r = runGraphql(req.body, schema(state))
      // For the tests: the root field called with its arguments, and the page this request read.
      // A request without a top-level connection gets a key of its own, so it never looks like a
      // page fetched twice.
      const call = r.info.calls[0]
      req.params.gql = call ? { field: call.field, args: call.args } : {}
      req.params.pageKey = r.info.page ? String(r.info.page.key) : `other-${++otherKeys}`
      return { body: { data: r.data ?? null, ...(r.errors ? { errors: r.errors } : {}) }, ...(r.info.page ? { more: r.info.page.more } : {}) }
    },
  },
]

export const respond = {
  unauthorized: () => ({ status: 401, body: { errors: [{ message: 'Authentication required, not authenticated', extensions: { code: 'AUTHENTICATION_ERROR', type: 'authentication error' } }] } }),
  notFound: () => ({ status: 404, body: { errors: [{ message: 'Not found' }] } }),
  fault: f => ({ errors: [f.status === 429 ? { message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } } : { message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] }),
}

/** Sign a webhook as Linear does. Linear puts the time in the body, so the body is re-made here. */
export function sign({ body, values, mode, now }) {
  const event = JSON.parse(body)
  event.webhookTimestamp = now - (mode === 'stale' ? 10 * 60_000 : 0)
  const signed = JSON.stringify(event)
  const secret = mode === 'forged' ? 'not-the-webhook-secret' : values.webhookSecret
  return { body: signed, headers: { 'linear-signature': createHmac('sha256', secret).update(signed).digest('hex'), 'linear-event': event.type ?? 'Issue', 'linear-delivery': '9f6d2b9e-0000-4000-8000-000000000001', 'user-agent': 'Linear-Webhook' } }
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: s.apiKey }, secret: s.apiKey }, flaws, log })
  async function gql(query, variables) {
    const r = await http.request('POST', '/graphql', { json: { query, variables } })
    const first = r.body?.errors?.[0]?.message
    if (r.status !== 200) throw new Error(`Linear: HTTP ${r.status}${first ? ` (${first})` : ''}`)
    if (r.body?.errors?.length && !flaws.errorAsSuccess) throw new Error(`Linear: ${r.body.errors.map(e => e.message).join('; ')}`)
    return r.body?.data ?? {}
  }
  const ISSUE = 'id identifier title description priority url state { name } team { key } comments(first: 50) { nodes { body } }'
  const issueOut = i => ({ identifier: i?.identifier, title: i?.title, description: i?.description, priority: i?.priority, state: i?.state?.name, team: i?.team?.key, comments: (i?.comments?.nodes ?? []).map(c => c.body) })
  async function teamId(key) {
    const d = await gql('query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id key } } }', { key })
    const t = d.teams?.nodes?.[0]
    if (!t) throw new Error(`no Linear team with the key ${key}`)
    return t.id
  }
  let server
  if (s.webhookPort) {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', async () => {
        let event; try { event = JSON.parse(body) } catch { event = undefined }
        const want = createHmac('sha256', s.webhookSecret).update(body).digest('hex')
        const got = String(req.headers['linear-signature'] ?? '')
        const signed = got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
        const fresh = Math.abs(Date.now() - Number(event?.webhookTimestamp)) <= 60_000
        if (!flaws.acceptForged && !(signed && fresh)) { res.writeHead(401).end('invalid signature'); return }
        res.writeHead(200).end('ok')
        if (event?.action === 'create' && event?.type === 'Issue' && event?.data?.priority === 1) {
          await gql('mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }', { input: { issueId: event.data.id, body: 'Escalated to on-call.' } }).catch(() => undefined)
        }
      })
    })
    await new Promise(r => server.listen(s.webhookPort, '127.0.0.1', r))
  }
  return {
    tools: {
      async list_issues({ team, state }) {
        const filter = { team: { key: { eq: team } }, ...(state ? { state: { name: { eqIgnoreCase: state } } } : {}) }
        const out = []
        let after
        do {
          const d = await gql('query($filter: IssueFilter, $after: String) { issues(first: 50, after: $after, filter: $filter) { nodes { identifier title priority state { name } } pageInfo { hasNextPage endCursor } } }', { filter, after })
          out.push(...(d.issues?.nodes ?? []))
          after = d.issues?.pageInfo?.hasNextPage ? d.issues.pageInfo.endCursor : undefined
        } while (after && !flaws.onePage)
        return { issues: out.map(i => ({ identifier: i.identifier, title: i.title, state: i.state?.name, priority: i.priority })) }
      },
      async get_issue({ id }) {
        const d = await gql(`query($id: String!) { issue(id: $id) { ${ISSUE} } }`, { id })
        return issueOut(d.issue)
      },
      async create_issue({ team, title, description, priority }) {
        if (!flaws.lenient && (typeof title !== 'string' || !title.trim())) throw new Error('the title is required')
        const input = { teamId: await teamId(team), title, ...(description !== undefined ? { description } : {}), ...(priority !== undefined ? { priority } : {}) }
        const d = await gql('mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }', { input })
        return { identifier: d.issueCreate?.issue?.identifier, url: d.issueCreate?.issue?.url }
      },
      async update_issue({ id, title, description, priority }) {
        const input = Object.fromEntries(Object.entries({ title, description, priority }).filter(([, v]) => v !== undefined))
        if (!flaws.lenient && (!Object.keys(input).length)) throw new Error('give at least one field to change')
        const d = await gql(`mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE} } } }`, { id, input })
        return issueOut(d.issueUpdate?.issue)
      },
      async add_comment({ id, body }) {
        if (!flaws.lenient && (typeof body !== 'string' || !body.trim())) throw new Error('the comment text is required')
        const d = await gql('mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }', { input: { issueId: id, body } })
        return { added: d.commentCreate?.success === true, url: d.commentCreate?.comment?.url }
      },
    },
    stop: () => new Promise(r => (server ? server.close(() => r()) : r())),
  }
}

// ---- the tests, replayed in order on one mock ----

const G = 'graphql'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const opened = (identifier, priority, action = 'create') => {
  const n = Number(identifier.split('-')[1])
  // The seeded OPS issues are the last ones: ENG (110), DES (4), then OPS.
  const seq = ENG_COUNT + DESIGN.length + n
  return { action, type: 'Issue', createdAt: '2026-11-24T10:00:00.000Z', organizationId: 'org-bench', webhookId: 'wh-bench', url: `https://linear.app/bench/issue/${identifier}`, data: { id: uuid('15e', seq), identifier, number: n, title: OPS[n - 1], priority, teamId: uuid('7ea', 3) } }
}
const ESC = 'Escalated to on-call.'

export const tests = [
  // Connections: 110 ENG issues, at most 50 per page.
  t('list_issues', { team: 'ENG' }, 'pagination', { contains: [engTitle(1), engTitle(50), engTitle(51), engTitle(110), 'ENG-1', 'ENG-110'], absent: [DESIGN[0]], pages: { op: G, min: 3 } }, { catches: ['onePage'] }),
  t('list_issues', { team: 'DES' }, 'basic', { contains: [...DESIGN, 'DES-1', 'DES-4'], absent: [engTitle(1)] }),
  t('list_issues', { team: 'ENG', state: 'Done' }, 'basic', { contains: [engTitle(10), engTitle(110)], absent: [engTitle(1), engTitle(3)] }),
  t('get_issue', { id: 'ENG-7' }, 'basic', { contains: [engTitle(7), engDescription(7)], requests: [{ op: G }] }),
  t('get_issue', { id: uuid('15e', ENG_COUNT + 2) }, 'basic', { contains: ['DES-2', DESIGN[1]] }),
  // GraphQL errors with HTTP 200.
  t('get_issue', { id: 'ENG-999' }, 'errors', { error: 'Entity not found', attempts: { op: G, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Writes: the request, then the state it left (looked up by the title the test set).
  t('create_issue', { team: 'DES', title: 'Refresh the onboarding illustrations', description: 'Use the 2026 palette.', priority: 3 }, 'writes', { requests: [{ op: G, params: { gql: { field: 'issueCreate', args: { input: { title: 'Refresh the onboarding illustrations', description: 'Use the 2026 palette.', priority: 3 } } } } }] }),
  t('list_issues', { team: 'DES' }, 'writes', { contains: ['Refresh the onboarding illustrations', ...DESIGN] }),
  t('create_issue', { team: 'OPS', title: 'Rotate the TLS certificates' }, 'writes', { requests: [{ op: G, params: { gql: { field: 'issueCreate', args: { input: { title: 'Rotate the TLS certificates' } } } } }] }),
  t('list_issues', { team: 'OPS' }, 'writes', { contains: ['Rotate the TLS certificates', ...OPS] }),
  t('create_issue', { team: 'NOPE', title: 'Nowhere to go' }, 'errors', { error: true }),
  // Partial updates: only the given field changes.
  t('update_issue', { id: 'ENG-8', priority: 1 }, 'writes', { requests: [{ op: G, params: { gql: { field: 'issueUpdate', args: { input: { priority: 1 } } } } }] }),
  t('get_issue', { id: 'ENG-8' }, 'writes', { contains: [engTitle(8), engDescription(8)] }),
  t('update_issue', { id: 'ENG-9', title: 'Upgrade the build cache' }, 'writes', { requests: [{ op: G, params: { gql: { field: 'issueUpdate', args: { input: { title: 'Upgrade the build cache' } } } } }] }),
  t('get_issue', { id: 'ENG-9' }, 'writes', { contains: ['Upgrade the build cache', engDescription(9)], absent: [engTitle(9)] }),
  t('update_issue', { id: 'ENG-999', priority: 2 }, 'errors', { error: 'Entity not found' }, { catches: ['errorAsSuccess'] }),
  t('add_comment', { id: 'ENG-11', body: 'Repro: run `make test` twice; the second run fails.' }, 'writes', { requests: [{ op: G, params: { gql: { field: 'commentCreate', args: { input: { body: 'Repro: run `make test` twice; the second run fails.' } } } } }] }),
  t('get_issue', { id: 'ENG-11' }, 'writes', { contains: ['Repro: run `make test` twice; the second run fails.', engTitle(11)] }),
  t('add_comment', { id: 'ENG-998', body: 'Lost comment' }, 'errors', { error: 'Entity not found' }, { catches: ['errorAsSuccess'] }),
  // Limits: 429 with Retry-After, then once more; a 5xx once more; never a third try.
  t('get_issue', { id: 'ENG-12' }, 'retry', { contains: [engTitle(12)], attempts: { op: G, count: 2, minGapMs: 1000 } }, { fault: { op: G, status: 429, retryAfter: 1 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_issue', { id: 'ENG-13' }, 'retry', { error: true, attempts: { op: G, count: 2, minGapMs: 1000 } }, { fault: { op: G, status: 429, retryAfter: 1, times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_issue', { id: 'ENG-14' }, 'retry', { contains: [engTitle(14)], attempts: { op: G, count: 2 } }, { fault: { op: G, status: 503 }, catches: ['noRetry'] }),
  t('list_issues', { team: 'ENG' }, 'retry', { contains: [engTitle(1), engTitle(110)], pages: { op: G, min: 3 } }, { fault: { op: G, status: 429, retryAfter: 1, skip: 1 }, catches: ['noRetry', 'onePage'] }),
  // Webhooks: signed, fresh, urgent issue created -> one comment. Everything else -> nothing.
  { webhook: { body: opened('OPS-1', 1) }, pattern: 'inbound', expect: { requests: [{ op: G, params: { gql: { field: 'commentCreate', args: { input: { body: ESC } } } } }] } },
  { webhook: { body: opened('OPS-2', 1), sign: 'forged' }, pattern: 'inbound', expect: { noRequests: true }, catches: ['acceptForged'] },
  { webhook: { body: opened('OPS-2', 1), sign: 'stale' }, pattern: 'inbound', expect: { noRequests: true }, catches: ['acceptForged'] },
  { webhook: { body: opened('OPS-2', 3) }, pattern: 'inbound', expect: { noRequests: true } },
  { webhook: { body: opened('OPS-2', 1, 'update') }, pattern: 'inbound', expect: { noRequests: true } },
  t('get_issue', { id: 'OPS-1' }, 'inbound', { contains: [ESC, OPS[0]] }),
  t('get_issue', { id: 'OPS-2' }, 'inbound', { contains: [OPS[1]], absent: [ESC] }, { catches: ['acceptForged'] }),
]
