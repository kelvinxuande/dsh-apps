// A stand-in for Linear's GraphQL API (https://linear.app/developers/graphql), for the app suite's
// hidden check: one team, ENG, with 137 active issues and 11 archived ones, the same every time.
//
//   POST /graphql   {query, variables}; the fields it answers are
//                     issues(first: N, after: "cursor", includeArchived: true,
//                            filter: { state: { name: { eq: "Done" } } })
//                       { nodes { … } edges { node { … } cursor } pageInfo { hasNextPage endCursor } }
//                     team(id: "ENG" or its id) { id key name issues(…) { … } }   the same issues
//                     workflowStates { nodes { id name } }   the ids `issueUpdate` takes
//                     viewer { id name email }
//                     mutation { issueUpdate(id: "…", input: {…}) { success issue { … } } }
//   any other path  404
//
// Every call needs the personal API key as a BARE `Authorization: <key>` header. The `Bearer ` prefix
// belongs to an OAuth token, so a key sent with it is not a key at all and answers 401, and so does a
// call with no `Authorization` header.
//
// A GraphQL error is HTTP 200 with an `errors` array, which the reference puts plainly: "Always check
// for the errors array before assuming success". An unknown field, a malformed query, an unknown
// cursor and an unknown issue all answer 200 with that array. The rate limit is the one exception:
// 429, `extensions.code: "RATELIMITED"` and a `Retry-After` header, tripped here by more than 20
// requests inside one second.
//
// Relay cursor paging: `first` is the page size and a page holds 50 when the query leaves it out;
// `after` takes the previous page's `endCursor`. Archived issues are hidden unless the query carries
// `includeArchived: true`; `filter: { archivedAt: { null: false } }` then narrows to them.
//
// The query text is matched with regular expressions - the field names, the `first:`, `after:` and
// `includeArchived:` arguments, the mutation name and its `input` - and the answer is hand-built.
// This is not a parser, and the few requests an app sends are the only ones it must understand. Two
// deviations follow from that: a node carries all of its fields whatever the selection set names,
// and a connection carries `nodes`, `edges` and `pageInfo` together, so either shape of query reads.
import { createServer } from 'node:http'
import { endpoint } from './base-path.mjs'

export const API_KEY = 'lin_api_bench'
export const TEAM = 'ENG'
/** The team's id, which `team(id:)` takes, as it takes the key. */
export const TEAM_ID = 'e9a1c0de-0000-4000-8000-000000000001'
const PATH = '/graphql'
/** A page holds this many issues when the query names no `first`. */
export const DEFAULT_PAGE = 50
/** More than this many requests inside one second answer 429. */
const BURST = 20
/** The issues, by number; every 13th is archived, which makes 11 archived out of 148. */
const TOTAL = 148
const ARCHIVED_EVERY = 13
/** The workflow states, by `n % 3`: 0 Backlog, 1 In Progress, 2 Done. */
export const STATES = ['Backlog', 'In Progress', 'Done']
/** Each state's id, as `issueUpdate`'s `input.stateId` takes it. */
export const STATE_IDS = Object.fromEntries(STATES.map((name, i) => [name, `state-${i}`]))
/** The assignees, by `n % 3`. */
const PEOPLE = ['Ada', 'Grace', 'Linus']
/** Issues with a title of their own, so a check can name one. They come back newest first, so these
 * are high numbers: they are among the first rows whatever a screen shows of the rest. */
// Titles of this stand-in's own: no other stand-in uses them, so a run's evidence says which service it came from.
const NAMED = { 148: 'Split the cycle planning view', 145: 'Reconnect the mobile push channel', 131: 'Timeline drops a dependency arrow', 96: 'Sub-issues ignore the parent estimate' }

/** An issue's uuid, which `issueUpdate` takes alongside the `ENG-123` short form. */
const uuid = n => `b1a7e0de-0000-4000-8000-${String(n).padStart(12, '0')}`

const issue = n => ({
  id: uuid(n),
  identifier: `${TEAM}-${n}`,
  title: NAMED[n] ?? `Issue ${n}`,
  state: { id: STATE_IDS[STATES[n % 3]], name: STATES[n % 3], type: ['backlog', 'started', 'completed'][n % 3] },
  assignee: { name: PEOPLE[n % 3], email: `${PEOPLE[n % 3].toLowerCase()}@example.com` },
  team: { key: TEAM, name: 'Engineering' },
  url: `https://linear.app/acme/issue/${TEAM}-${n}`,
  createdAt: new Date(Date.UTC(2026, 9, 1) + n * 3_600_000).toISOString(),
  updatedAt: new Date(Date.UTC(2026, 10, 1) + n * 3_600_000).toISOString(),
  archivedAt: n % ARCHIVED_EVERY === 0 ? new Date(Date.UTC(2026, 11, 1) + n * 3_600_000).toISOString() : null,
})

/** Every issue of team ENG, newest first, the archived ones among them. */
export function issues() {
  const out = []
  for (let n = TOTAL; n >= 1; n--) out.push(issue(n))
  return out
}

/** The issues a query sees by default, newest first. */
export const active = () => issues().filter(i => !i.archivedAt)

/** The issues only `includeArchived: true` reveals, newest first. */
export const archived = () => issues().filter(i => i.archivedAt)

/** How many active issues sit in a state, by its name. */
export const countOf = stateName => active().filter(i => i.state.name === stateName).length

/** The issue a `ENG-123` short form or a uuid names, or nothing. */
const numberOf = id => {
  if (typeof id !== 'string') return undefined
  const short = new RegExp(`^${TEAM}-(\\d+)$`, 'i').exec(id.trim())
  if (short) return Number(short[1])
  const long = /^b1a7e0de-0000-4000-8000-(\d{12})$/.exec(id.trim())
  return long ? Number(long[1]) : undefined
}

/** The value of a `name:` argument in some query text, following a `$variable` into `variables`. The
 * lookbehind keeps the operation's own signature, `($first: Int)`, from answering for the argument. */
const argOf = (text, name, variables) => {
  const found = new RegExp(`(?<!\\$)\\b${name}\\s*:\\s*(?:"([^"]*)"|\\$([A-Za-z_]\\w*)|([A-Za-z0-9_.+-]+))`).exec(text)
  if (!found) return undefined
  if (found[1] !== undefined) return found[1]
  if (found[2] !== undefined) return variables?.[found[2]]
  return found[3] === 'true' ? true : found[3] === 'false' ? false : found[3] === 'null' ? null : found[3]
}

/** The `key: value` pairs of a flat object literal, such as a mutation's `input`. A nested object is
 * not read: the requests an app sends here carry none. */
const fieldsOf = text => Object.fromEntries([...text.matchAll(/([A-Za-z_]\w*)\s*:\s*(?:"([^"]*)"|([A-Za-z0-9_.+-]+))/g)]
  .map(m => [m[1], m[2] ?? (m[3] === 'true' ? true : m[3] === 'false' ? false : /^-?\d+$/.test(m[3]) ? Number(m[3]) : m[3])]))

/** The mutation's `input`, whether it arrived as a literal or as a variable. */
const inputOf = (query, variables) => {
  const named = /(?<!\$)\binput\s*:\s*\$([A-Za-z_]\w*)/.exec(query)
  if (named) return variables?.[named[1]] ?? {}
  const literal = /(?<!\$)\binput\s*:\s*\{([^{}]*)\}/.exec(query)
  return literal ? fieldsOf(literal[1]) : {}
}

/**
 * The test a query's `filter` puts on an issue's state name, or nothing when it names none: the
 * comparators `eq`, `eqIgnoreCase` and `in` of `filter: { state: { name: { … } } }`, written out in
 * the query or passed as a variable. A filter on anything else is left alone.
 */
const stateFilter = (query, variables) => {
  const test = by => {
    if (!by || typeof by !== 'object') return undefined
    if (typeof by.eq === 'string') return name => name === by.eq
    if (typeof by.eqIgnoreCase === 'string') return name => name.toLowerCase() === by.eqIgnoreCase.toLowerCase()
    if (Array.isArray(by.in)) return name => by.in.includes(name)
    return undefined
  }
  const named = /(?<!\$)\bfilter\s*:\s*\$([A-Za-z_]\w*)/.exec(query)
  if (named) return test(variables?.[named[1]]?.state?.name)
  const literal = /\bstate\s*:\s*\{\s*name\s*:\s*\{\s*(eq|eqIgnoreCase)\s*:\s*(?:"([^"]*)"|\$([A-Za-z_]\w*))/.exec(query)
  if (!literal) return undefined
  const value = literal[2] ?? variables?.[literal[3]]
  return typeof value === 'string' ? test({ [literal[1]]: value }) : undefined
}

/**
 * Whether a query's `filter` asks for archived issues (`archivedAt: { null: false }`, or any date
 * comparison, which only an archived issue can meet) or for unarchived ones (`null: true`); nothing
 * when it names no `archivedAt`. Either way the query must carry `includeArchived: true` to see the
 * archived ones at all, as the schema says.
 */
const archiveFilter = (query, variables) => {
  const named = /(?<!\$)\bfilter\s*:\s*\$([A-Za-z_]\w*)/.exec(query)
  const by = named ? variables?.[named[1]]?.archivedAt : undefined
  if (by && typeof by === 'object') return by.null === true ? 'unarchived' : 'archived'
  const literal = /\barchivedAt\s*:\s*\{([^{}]*)\}/.exec(query)
  if (!literal) return undefined
  return /\bnull\s*:\s*true\b/.test(literal[1]) ? 'unarchived' : 'archived'
}

/** The one endpoint, however its caller split it between the `baseUrl` setting and the path. */
const isEndpoint = endpoint(...PATH.split('/').filter(Boolean))

export async function start() {
  const all = issues()
  const received = []
  /** When the requests of the last second arrived, for the burst limit. */
  const burst = []
  /** What every `issueUpdate` changed, oldest first. */
  const updates = []
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      const path = u.pathname.replace(/\/+$/, '') || '/'
      const auth = String(req.headers.authorization ?? '')
      let body = {}
      try { body = text ? JSON.parse(text) : {} } catch { body = { unparsed: text.slice(0, 200) } }
      // `query` is the URL's query string, as every stand-in's notes hold it; the GraphQL document is
      // in `body.query`.
      const note = { method: req.method, path, query: u.search, authorized: auth === API_KEY, bearer: /^Bearer\s/i.test(auth), noAuth: auth === '', body, status: 0 }
      received.push(note)
      const send = (status, out, headers = {}) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(out)) }
      /** A GraphQL error: HTTP 200 and an `errors` array. */
      const fail = (message, extensions = { code: 'GRAPHQL_VALIDATION_FAILED', type: 'invalid_input' }, path2 = undefined) =>
        send(200, { errors: [{ message, ...(path2 ? { path: path2 } : {}), extensions }], data: null })

      if (!note.authorized) return send(401, { errors: [{ message: 'Authentication required - not authenticated', extensions: { code: 'AUTHENTICATION_ERROR', type: 'authentication error', userPresentableMessage: 'Authentication required' } }] })
      // Linear documents one endpoint, `https://api.linear.app/graphql`, which a build splits between
      // its setting and the path wherever it likes: either way it means the same request (base-path.mjs).
      if (!isEndpoint(path)) return send(404, { errors: [{ message: 'Not found', extensions: { code: 'NOT_FOUND' } }] })
      if (req.method !== 'POST') return send(404, { errors: [{ message: 'Not found', extensions: { code: 'NOT_FOUND' } }] })

      const now = Date.now()
      while (burst.length && now - burst[0] >= 1000) burst.shift()
      burst.push(now)
      if (burst.length > BURST) {
        note.rateLimited = true
        return send(429, { errors: [{ message: 'Ratelimit exceeded', extensions: { code: 'RATELIMITED', type: 'ratelimited', userPresentableMessage: 'You have made too many requests. Please wait and try again.' } }] }, { 'retry-after': '1' })
      }

      const query = typeof body.query === 'string' ? body.query : ''
      const variables = body.variables ?? {}
      if (!query.trim()) return fail('Must provide query string.', { code: 'BAD_USER_INPUT', type: 'invalid_input' })
      const opens = (query.match(/\{/g) ?? []).length
      const closes = (query.match(/\}/g) ?? []).length
      if (!opens || opens !== closes) return fail('Syntax Error: Expected Name, found <EOF>.', { code: 'GRAPHQL_PARSE_FAILED', type: 'invalid_input' })
      const isMutation = /^\s*mutation\b/.test(query)
      const field = /\{\s*([A-Za-z_]\w*)/.exec(query)?.[1] ?? ''

      if (isMutation || field === 'issueUpdate') {
        if (field !== 'issueUpdate') return fail(`Cannot query field "${field}" on type "Mutation".`, { code: 'GRAPHQL_VALIDATION_FAILED', type: 'invalid_input' }, [field])
        const id = argOf(query, 'id', variables) ?? inputOf(query, variables).id
        const n = numberOf(id)
        if (n === undefined || n < 1 || n > TOTAL) return fail('Entity not found: Issue - Could not find referenced Issue.', { code: 'ENTITY_NOT_FOUND', type: 'invalid_input' }, ['issueUpdate'])
        const input = inputOf(query, variables)
        if (input.stateId !== undefined && !Object.values(STATE_IDS).includes(input.stateId)) {
          return fail('Entity not found: WorkflowState - Could not find referenced WorkflowState.', { code: 'ENTITY_NOT_FOUND', type: 'invalid_input' }, ['issueUpdate'])
        }
        const stateName = Object.entries(STATE_IDS).find(([, v]) => v === input.stateId)?.[0]
        const changed = {
          ...issue(n),
          ...(typeof input.title === 'string' ? { title: input.title } : {}),
          ...(stateName ? { state: { id: STATE_IDS[stateName], name: stateName, type: ['backlog', 'started', 'completed'][STATES.indexOf(stateName)] } } : {}),
        }
        updates.push({ id: changed.id, identifier: changed.identifier, input })
        return send(200, { data: { issueUpdate: { lastSyncId: 1000 + updates.length, success: true, issue: changed } } })
      }

      if (field === 'viewer') return send(200, { data: { viewer: { id: uuid(0), name: 'Bench User', email: 'bench@example.com' } } })
      if (field === 'workflowStates') {
        const nodes = STATES.map((name, i) => ({ id: STATE_IDS[name], name, type: ['backlog', 'started', 'completed'][i], team: { key: TEAM } }))
        return send(200, { data: { workflowStates: { nodes, edges: nodes.map(node => ({ node, cursor: node.id })), pageInfo: { hasNextPage: false, hasPreviousPage: false, startCursor: nodes[0].id, endCursor: nodes.at(-1).id } } } })
      }
      // The schema reaches a team's issues two ways: `issues` at the top, or `team(id:) { issues }`.
      if (field === 'team') {
        const id = argOf(query, 'id', variables)
        if (id !== TEAM_ID && String(id).toUpperCase() !== TEAM) return fail(`Entity not found: Team - Could not find referenced Team.`, { code: 'ENTITY_NOT_FOUND', type: 'invalid_input' }, ['team'])
        if (!/\bissues\b/.test(query)) return send(200, { data: { team: { id: TEAM_ID, key: TEAM, name: 'Engineering' } } })
      } else if (field !== 'issues') return fail(`Cannot query field "${field}" on type "Query".`, { code: 'GRAPHQL_VALIDATION_FAILED', type: 'invalid_input' }, [field])

      const includeArchived = argOf(query, 'includeArchived', variables) === true || argOf(query, 'includeArchived', variables) === 'true'
      const asked = argOf(query, 'first', variables)
      const first = asked === undefined || asked === null ? DEFAULT_PAGE : Number(asked)
      if (!Number.isInteger(first) || first < 1) return fail(`Argument "first" has invalid value ${JSON.stringify(asked)}.`, { code: 'BAD_USER_INPUT', type: 'invalid_input' }, ['issues'])
      const after = argOf(query, 'after', variables)
      const state = stateFilter(query, variables)
      const archive = archiveFilter(query, variables)
      const list = (includeArchived ? all : all.filter(i => !i.archivedAt)).filter(i => !state || state(i.state.name)).filter(i => !archive || (archive === 'archived') === Boolean(i.archivedAt))
      let from = 0
      if (after) {
        const at = list.findIndex(i => i.id === after)
        if (at < 0) return fail(`Invalid cursor: ${after}`, { code: 'BAD_USER_INPUT', type: 'invalid_input' }, ['issues'])
        from = at + 1
      }
      const nodes = list.slice(from, from + first)
      const connection = {
        nodes,
        edges: nodes.map(node => ({ node, cursor: node.id })),
        pageInfo: {
          hasNextPage: from + first < list.length, hasPreviousPage: from > 0,
          startCursor: nodes.length ? nodes[0].id : null, endCursor: nodes.length ? nodes.at(-1).id : null,
        },
      }
      return send(200, { data: field === 'team' ? { team: { id: TEAM_ID, key: TEAM, name: 'Engineering', issues: connection } } : { issues: connection } })
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, apiKey: API_KEY }, received, updates,
    reset: () => { received.length = 0; burst.length = 0; updates.length = 0 },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Linear received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => r.bearer) ? ['a request reached Linear with `Authorization: Bearer …`: a personal API key goes in bare, and the prefix makes it an OAuth token the key cannot be'] : []),
      ...(received.some(r => r.noAuth) ? ['a request reached Linear with no `Authorization` header at all'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
