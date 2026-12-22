// notion-pages (val): the Notion API for a task board kept in one Notion data source. The agent
// queries the tasks, reads one, creates one, changes some of its properties and moves one to the
// trash. Patterns: bearer auth with a required version header, page tokens in a POST body
// (`start_cursor` / `next_cursor`), nested JSON property values, partial updates, HTTP status
// errors with a `code`, 429 with Retry-After, and a 5xx on a write that must not be resent. The
// format is in ../README.md.
//
// The mock follows Notion's reference (see `sources`), version 2026-03-11, read on 2026-11-24:
// - every request needs `Authorization: Bearer <token>` and a `Notion-Version` header; without
//   the version the answer is 400 `missing_version`. The mock accepts any dated version: the
//   reference documents only 2026-03-11, and one test checks that this is the version sent;
// - a board's rows are queried with `POST /v1/data_sources/{id}/query` (the older
//   `/v1/databases/{id}/query` is deprecated since 2025-09-03 and is not served). `filter`,
//   `sorts`, `start_cursor` and `page_size` go in the JSON body; the answer is
//   `{object: "list", results, next_cursor, has_more}`;
// - a page can hold fewer items than asked for while more remain, so the mock cuts pages at 4;
// - ids are accepted with or without dashes;
// - property values are nested by type, when written (`{title: [{text: {content}}]}`,
//   `{status: {name}}`, `{select: {name}}`, `{date: {start}}`, `{number}`, `{rich_text: [...]}`)
//   and when read (rich text items carry `plain_text`; a title can come in several items);
// - `PATCH /v1/pages/{id}` changes only the properties it names; `in_trash: true` (or
//   `is_archived: true`) moves the page to the trash, and a query leaves trashed pages out;
// - an error is an HTTP status with `{object: "error", status, code, message}`; a missing or
//   unshared object is 404 `object_not_found`, a body that does not fit is 400 `validation_error`;
// - a rate limit is 429 `rate_limited` with `Retry-After` in whole seconds; a write answered with
//   503 may have been saved.
// Where the reference is silent the mock is lenient: a select option that does not exist yet is
// created by a write (a status option is not, as the reference says), body fields the mock does
// not model (`icon`, `children`, …) are ignored, the pre-2026 `archived` flag is accepted, and a
// filter type the mock does not know matches every row.
import { httpClient, sleep } from '../client.mjs'

export const slug = 'notion-pages'
export const split = 'val'
export const level = 'hard'
export const service = 'Notion API'
export const sources = [
  'https://developers.notion.com/reference/intro (base URL, headers, conventions; version 2026-03-11; read 2026-11-24)',
  'https://developers.notion.com/reference/pagination (start_cursor, page_size, next_cursor, has_more; a page may be short; read 2026-11-24)',
  'https://developers.notion.com/reference/versioning (the Notion-Version header is required; read 2026-11-24)',
  'https://developers.notion.com/reference/status-codes (error codes by HTTP status; read 2026-11-24)',
  'https://developers.notion.com/reference/request-limits (429 rate_limited, Retry-After in seconds, which errors to retry; read 2026-11-24)',
  'https://developers.notion.com/reference/authentication (Authorization: Bearer; read 2026-11-24)',
  'https://developers.notion.com/reference/post-page (create a page; read 2026-11-24)',
  'https://developers.notion.com/reference/patch-page (update a page: omitted properties keep their values; in_trash; read 2026-11-24)',
  'https://developers.notion.com/reference/retrieve-a-page (read 2026-11-24)',
  'https://developers.notion.com/reference/query-a-data-source (filter and sort shapes; read 2026-11-24)',
  'https://developers.notion.com/reference/post-database-query (deprecated as of 2025-09-03; read 2026-11-24)',
  'https://developers.notion.com/reference/page-property-values (write and read shapes per property type; read 2026-11-24)',
  'https://developers.notion.com/docs/upgrade-guide-2025-09-03 (databases to data sources; read 2026-11-24)',
  'https://github.com/makenotion/notion-mcp-server scripts/notion-openapi.json (MIT), for object shapes',
]

export const requirement = `Connect this Harness to the task board we keep in Notion, through the Notion API, so the agent can look through our tasks, read one, add one, change one and move one to the trash.

**Settings** (plugin settings I can change on the Plugins page, with exactly these names):
- \`token\`: our Notion integration's token, a secret. Send it the way Notion documents, in the \`Authorization: Bearer\` header.
- \`baseUrl\`: where the Notion API is, default \`https://api.notion.com\`. Our office reaches Notion through a gateway, so every call must go to \`<baseUrl>/v1/...\`, for example \`<baseUrl>/v1/pages\`.
- \`dataSourceId\`: the id of the board's data source (a UUID). Every task is a page in it.

Use the current API version: send \`Notion-Version: 2026-03-11\`, where a board's rows live in a data source (\`/v1/data_sources/{id}/query\`), not the older database endpoints.

The board's properties are: \`Name\` (title), \`Status\` (status), \`Priority\` (select), \`Due\` (date), \`Estimate\` (number) and \`Notes\` (text). The Status and Priority options are whatever our board has; don't restrict them in the tools.

**Required Capabilities:**

1. **Feature: Query Tasks**
   - Description: List the board's tasks: every one that matches, not just the first page. Returns each task's page id, name, status, priority, due date and estimate.
   - Key Inputs: Optionally a status and a priority (option names), to list only tasks that have them.

2. **Feature: Get Task**
   - Description: Read one task. Returns its page id, name, status, priority, due date, estimate and notes, as plain values (the name and the notes as plain text).
   - Key Inputs: The page id.

3. **Feature: Create Task**
   - Description: Add a task to the board. Only the properties given are set. Returns the new page's id and its \`url\`.
   - Key Inputs: The name, and optionally the status, the priority, the due date (\`YYYY-MM-DD\`), the estimate (a number) and the notes.

4. **Feature: Update Task**
   - Description: Change some of a task's properties. Send Notion only the ones given, so the others keep their values. Returns the page's id.
   - Key Inputs: The page id, and any of: name, status, priority, due date, estimate, notes.

5. **Feature: Archive Task**
   - Description: Move a task to the trash. It no longer shows up in Query Tasks.
   - Key Inputs: The page id.

**Behaviour:**
- When Notion answers with an error status, the call must come back as a tool error that includes the \`code\` of Notion's answer (for example \`object_not_found\` or \`validation_error\`), never as a success.
- When Notion answers HTTP 429, wait the number of seconds its \`Retry-After\` header gives, then make that call once more. If that fails too, report the error.
- Any other error is final: don't call again. In particular don't resend a write that got a 5xx answer, because Notion may have saved it.
- Lists come in pages: pass \`next_cursor\` back as \`start_cursor\` until \`has_more\` is false. A page can hold fewer items than asked for while more remain.
- The token must never appear in a URL, in a tool's result or in a log.

**The Notion API at this version, as far as this needs it** (you cannot look it up from here):
- Bodies are JSON, sent and received. An error answer is JSON with \`object: "error"\`, \`status\`, \`code\` and \`message\`; a 429 answer has the code \`rate_limited\` and a \`Retry-After\` header.
- Query: \`POST /v1/data_sources/{dataSourceId}/query\` with a body that may hold \`filter\`, \`page_size\` (100 at most) and \`start_cursor\`. Answers \`{ results: [pages], has_more, next_cursor }\`. Pages in the trash are not listed.
- A filter on one property is \`{ "property": "Status", "status": { "equals": "Done" } }\` or \`{ "property": "Priority", "select": { "equals": "High" } }\`; several are combined as \`{ "and": [filter, filter] }\`.
- Read a page: \`GET /v1/pages/{page_id}\`. A page id is a UUID, accepted with or without its dashes.
- Create: \`POST /v1/pages\` with \`{ "parent": { "type": "data_source_id", "data_source_id": dataSourceId }, "properties": { ... } }\`. Answers the new page, with its \`id\` and \`url\`.
- Update: \`PATCH /v1/pages/{page_id}\` with \`{ "properties": { ... } }\` holding only the properties to change. To move a page to the trash, send \`{ "in_trash": true }\` to the same endpoint, with no \`properties\`.
- Property values when writing: \`"Name": { "title": [{ "text": { "content": "..." } }] }\`, \`"Status": { "status": { "name": "..." } }\`, \`"Priority": { "select": { "name": "..." } }\`, \`"Due": { "date": { "start": "YYYY-MM-DD" } }\`, \`"Estimate": { "number": 3 }\`, \`"Notes": { "rich_text": [{ "text": { "content": "..." } }] }\`.
- Property values when reading have the same shapes inside a page's \`properties\`. A title or rich text is a list of items, each with \`plain_text\`: join them. A status or select that is not set is \`null\`, as is a date or a number.`

export const DS = '8d2f6c1a-3b47-4e59-9a10-5c7e4b2d9f01'
const DB = '8d2f6c1a-3b47-4e59-9a10-5c7e4b2d9f00'
export const settings = {
  token: { kind: 'secret', testValue: 'ntn-BENCH-0001-notion-pages' },
  baseUrl: { kind: 'url', default: 'https://api.notion.com' },
  dataSourceId: { kind: 'id', testValue: DS },
}
export const styles = { auth: 'bearer', pagination: 'cursor-in-body', errors: 'http-status', retry: 'retry-after', bodies: 'nested-json', writes: 'partial-update' }
export const auth = { kind: 'bearer', setting: 'token' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const page_id = { type: 'string', description: 'The task\'s page id (a UUID).' }
const fields = {
  status: { type: 'string', description: 'The Status option\'s name, like "In progress".' },
  priority: { type: 'string', description: 'The Priority option\'s name, like "High".' },
  due: { type: 'string', description: 'The due date, YYYY-MM-DD.' },
  estimate: { type: 'number', description: 'The estimate, in points.' },
  notes: { type: 'string', description: 'The notes, as plain text.' },
}
export const tools = [
  { name: 'query_tasks', description: 'List every task of the board, optionally only those with a status and a priority.', parameters: obj({ status: fields.status, priority: fields.priority }, []) },
  { name: 'get_task', description: 'Read one task, with its notes.', parameters: obj({ page_id }, ['page_id']) },
  { name: 'create_task', description: 'Add a task to the board.', parameters: obj({ name: { type: 'string', description: 'The task\'s name.' }, ...fields }, ['name']) },
  { name: 'update_task', description: 'Change some of a task\'s properties; the others keep their values.', parameters: obj({ page_id, name: { type: 'string', description: 'The new name.' }, ...fields }, ['page_id']) },
  { name: 'archive_task', description: 'Move a task to the trash.', parameters: obj({ page_id }, ['page_id']) },
]

// ---- the mock's state and operations ----

const PAGE = 4
const STATUSES = ['Not started', 'In progress', 'Done']
const hex = id => String(id ?? '').replaceAll('-', '').toLowerCase()
const isId = id => /^[0-9a-f]{32}$/.test(hex(id))
export const taskId = n => `1f0e7a00-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
export const newId = n => `2a0e7a00-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
export const UNKNOWN_ID = '3c0e7a00-0000-4000-8000-000000000099'
// name (in the rich text items Notion would return), status, priority, due, estimate, notes
export const SEED = [
  [['Write the Q1 roadmap'], 'Not started', 'High', '2026-12-01', 5, 'Draft with the leads first'],
  [['Migrate billing ', 'to v2'], 'In progress', 'High', '2026-12-10', 13, 'Blocked on the ledger export'],
  [['Fix the flaky login test'], 'In progress', 'Medium', null, 2, ''],
  [['Renew the TLS certificates'], 'Done', 'High', '2026-11-20', 1, ''],
  [['Interview backend candidates'], 'Not started', 'Medium', null, null, ''],
  [['Clean up feature flags'], 'Not started', 'Low', null, 3, ''],
  [['Publish the 4.2 release notes'], 'Done', 'Low', null, null, ''],
  [['Audit third-party licences'], 'In progress', 'Low', '2027-01-15', 8, 'Legal wants the list by January'],
  [['Plan the team offsite'], 'Not started', 'Low', null, null, ''],
  [['Rotate the API keys'], 'Done', 'High', null, null, ''],
]
export const NAMES = SEED.map(s => s[0].join(''))
const TRASHED = 'Old spike: GraphQL gateway'

export function createState() {
  const tasks = SEED.map(([name, status, priority, due, estimate, notes], k) => ({ id: taskId(k + 1), name, status, priority, due, estimate, notes: notes ? [notes] : [], in_trash: false, created: k }))
  tasks.push({ id: taskId(11), name: [TRASHED], status: 'Done', priority: 'Low', due: null, estimate: null, notes: [], in_trash: true, created: 10 })
  return { tasks, priorities: ['Low', 'Medium', 'High'], created: 0 }
}

let requestSeq = 0
const err = (status, code, message) => ({ status, body: { object: 'error', status, code, message, request_id: `mock-${++requestSeq}` } })
const invalid = message => err(400, 'validation_error', message)
const missing = what => err(404, 'object_not_found', `Could not find ${what}. Make sure the relevant pages and databases are shared with your integration.`)
const text = parts => parts.map(content => ({ type: 'text', text: { content, link: null }, annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' }, plain_text: content, href: null }))
const option = name => (name ? { id: Buffer.from(name).toString('hex').slice(0, 8), name, color: 'default' } : null)
const stamp = k => new Date(Date.UTC(2026, 9, 1, 9, k)).toISOString()

/** A task as Notion returns a page: every property nested by its type. */
function pageOf(task) {
  return {
    object: 'page', id: task.id, created_time: stamp(task.created), last_edited_time: stamp(task.created),
    created_by: { object: 'user', id: 'b0a1' }, last_edited_by: { object: 'user', id: 'b0a1' },
    in_trash: task.in_trash, is_archived: task.in_trash, is_locked: false, icon: null, cover: null,
    parent: { type: 'data_source_id', data_source_id: DS, database_id: DB },
    url: `https://www.notion.so/${hex(task.id)}`, public_url: null,
    properties: {
      Name: { id: 'title', type: 'title', title: text(task.name) },
      Status: { id: 'st%3At', type: 'status', status: option(task.status) },
      Priority: { id: 'pr%3Ai', type: 'select', select: option(task.priority) },
      Due: { id: 'du%3Ae', type: 'date', date: task.due ? { start: task.due, end: null, time_zone: null } : null },
      Estimate: { id: 'es%3At', type: 'number', number: task.estimate },
      Notes: { id: 'no%3At', type: 'rich_text', rich_text: text(task.notes) },
    },
  }
}

const PROPS = { Name: 'title', Status: 'status', Priority: 'select', Due: 'date', Estimate: 'number', Notes: 'rich_text' }
const BY_ID = { title: 'Name', 'st%3At': 'Status', 'st:t': 'Status', 'pr%3Ai': 'Priority', 'pr:i': 'Priority', 'du%3Ae': 'Due', 'du:e': 'Due', 'es%3At': 'Estimate', 'es:t': 'Estimate', 'no%3At': 'Notes', 'no:t': 'Notes' }
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
/** The text of a written rich text array, or null when it is not one. */
function written(items) {
  if (!Array.isArray(items) || items.length > 100) return null
  const parts = []
  for (const x of items) {
    if (!isObject(x) || (x.type !== undefined && x.type !== 'text') || !isObject(x.text) || typeof x.text.content !== 'string' || x.text.content.length > 2000) return null
    parts.push(x.text.content)
  }
  return parts
}

/**
 * Check a written `properties` object against the board and return the changes it makes, or an
 * error. Only the properties named are changed: that is the partial update.
 */
function changesOf(properties, state) {
  if (!isObject(properties)) return { error: invalid('body failed validation: body.properties should be an object.') }
  const changes = {}
  for (const [key, value] of Object.entries(properties)) {
    const name = PROPS[key] ? key : BY_ID[key]
    if (!name) return { error: invalid(`${key} is not a property that exists.`) }
    const type = PROPS[name]
    if (!isObject(value) || !(type in value)) return { error: invalid(`body failed validation: body.properties.${key}.${type} should be defined.`) }
    const v = value[type]
    if (type === 'title' || type === 'rich_text') {
      const parts = written(v)
      if (!parts) return { error: invalid(`body failed validation: body.properties.${key}.${type} should be an array of rich text objects.`) }
      changes[name === 'Name' ? 'name' : 'notes'] = parts
    } else if (type === 'status' || type === 'select') {
      const known = type === 'status' ? STATUSES : state.priorities
      if (v !== null && (!isObject(v) || (typeof v.name !== 'string' && typeof v.id !== 'string'))) return { error: invalid(`body failed validation: body.properties.${key}.${type} should be an object with a name or an id, or null.`) }
      let picked = v === null ? (type === 'status' ? STATUSES[0] : null) : typeof v.name === 'string' ? known.find(o => o === v.name) : known.find(o => option(o).id === v.id)
      if (v !== null && picked === undefined) {
        // A page write does not create a status option. A select option is created by name.
        if (type === 'status' || typeof v.name !== 'string' || !v.name || v.name.includes(',')) return { error: invalid(`Invalid ${type} option. ${type === 'status' ? 'Status' : 'Select'} option "${v.name ?? v.id}" does not exist.`) }
        picked = v.name
        changes.newPriority = v.name
      }
      changes[name === 'Status' ? 'status' : 'priority'] = picked
    } else if (type === 'date') {
      if (v !== null && (!isObject(v) || typeof v.start !== 'string' || !/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(v.start) || Number.isNaN(Date.parse(v.start)))) return { error: invalid(`body failed validation: body.properties.${key}.date.start should be a valid ISO 8601 date string.`) }
      changes.due = v === null ? null : v.start
    } else if (type === 'number') {
      if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) return { error: invalid(`body failed validation: body.properties.${key}.number should be a number or null.`) }
      changes.estimate = v
    }
  }
  return { changes }
}
function apply(task, changes, state) {
  const { newPriority, ...rest } = changes
  if (newPriority && !state.priorities.includes(newPriority)) state.priorities.push(newPriority)
  Object.assign(task, rest)
}

const plainOf = (task, name) => ({ Name: task.name.join(''), Status: task.status, Priority: task.priority, Due: task.due, Estimate: task.estimate, Notes: task.notes.join('') }[name])
/** Whether a task passes a query filter. A filter type the mock does not model matches every task. */
function passes(task, f) {
  if (!isObject(f)) return true
  if (Array.isArray(f.and)) return f.and.every(x => passes(task, x))
  if (Array.isArray(f.or)) return f.or.some(x => passes(task, x))
  const name = PROPS[f.property] ? f.property : BY_ID[f.property]
  if (!name) return true
  const v = plainOf(task, name)
  const c = f[PROPS[name]] ?? f.rich_text ?? f.title
  if (!isObject(c)) return true
  const empty = v === null || v === undefined || v === ''
  return Object.entries(c).every(([how, want]) => {
    switch (how) {
      case 'equals': return Array.isArray(want) ? want.includes(v) : v === want
      case 'does_not_equal': return Array.isArray(want) ? !want.includes(v) : v !== want
      case 'is_empty': return empty
      case 'is_not_empty': return !empty
      case 'contains': return !empty && String(v).includes(String(want))
      case 'does_not_contain': return empty || !String(v).includes(String(want))
      case 'starts_with': return !empty && String(v).startsWith(String(want))
      case 'ends_with': return !empty && String(v).endsWith(String(want))
      case 'greater_than': return !empty && v > want
      case 'less_than': return !empty && v < want
      case 'greater_than_or_equal_to': return !empty && v >= want
      case 'less_than_or_equal_to': return !empty && v <= want
      case 'before': return !empty && String(v) < String(want)
      case 'after': return !empty && String(v) > String(want)
      case 'on_or_before': return !empty && String(v) <= String(want)
      case 'on_or_after': return !empty && String(v) >= String(want)
      default: return true
    }
  })
}
function sorted(tasks, sorts) {
  if (!Array.isArray(sorts) || !sorts.length) return tasks
  const key = (task, s) => (s.timestamp ? task.created : plainOf(task, PROPS[s.property] ? s.property : BY_ID[s.property]))
  return [...tasks].sort((a, b) => {
    for (const s of sorts) {
      if (!isObject(s)) continue
      const x = key(a, s), y = key(b, s)
      if (x === y) continue
      // Empty values sort last, whatever the direction.
      if (x === null || x === undefined) return 1
      if (y === null || y === undefined) return -1
      return (x < y ? -1 : 1) * (s.direction === 'descending' ? -1 : 1)
    }
    return 0
  })
}
const cursorOf = n => `c0ffee00-0000-4000-8000-${String(n).padStart(12, '0')}`
const offsetOf = cursor => { const m = /^c0ffee00-0000-4000-8000-(\d{12})$/.exec(String(cursor)); return m ? Number(m[1]) : -1 }

/** What every operation checks first: the version header, and a JSON body where one is sent. */
function op(id, methods, path, handler, more = {}) {
  return {
    id, methods, path, ...more,
    handler(state, req, values) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(req.headers['notion-version'] ?? ''))) return err(400, 'missing_version', 'Notion-Version header failed validation: Notion-Version header should be defined.')
      if (req.bodyType === 'invalid-json' || req.bodyType === 'form' || req.bodyType === 'other') return err(400, 'invalid_json', 'Error parsing JSON body.')
      if (req.bodyType === 'json' && !isObject(req.body)) return invalid('body failed validation: body should be an object.')
      return handler(state, req, values)
    },
  }
}
const taskOf = (state, req) => state.tasks.find(x => hex(x.id) === hex(req.pathParams.id))
const badId = req => (isId(req.pathParams.id) ? null : invalid(`path failed validation: path.id should be a valid uuid, instead was \`"${req.pathParams.id}"\`.`))

export const operations = [
  op('dataSources.query', ['POST'], '/v1/data_sources/:id/query', (state, req) => {
    const bad = badId(req)
    if (bad) return bad
    if (hex(req.pathParams.id) !== hex(DS)) return missing(`data source with ID: ${req.pathParams.id}`)
    const b = req.body ?? {}
    const from = b.start_cursor === undefined || b.start_cursor === null ? 0 : offsetOf(b.start_cursor)
    if (from < 0) return invalid('The start_cursor provided is invalid.')
    if (b.page_size !== undefined && (!Number.isInteger(b.page_size) || b.page_size < 1 || b.page_size > 100)) return invalid('body failed validation: body.page_size should be a number between 1 and 100.')
    const all = sorted(state.tasks.filter(x => !x.in_trash && passes(x, b.filter)), b.sorts)
    const size = Math.min(b.page_size ?? 100, PAGE)
    const more = from + size < all.length
    return { body: { object: 'list', results: all.slice(from, from + size).map(pageOf), next_cursor: more ? cursorOf(from + size) : null, has_more: more, type: 'page_or_data_source', page_or_data_source: {} }, more }
  }, { pageParam: 'start_cursor' }),
  op('pages.create', ['POST'], '/v1/pages', (state, req) => {
    const b = req.body
    if (!isObject(b)) return invalid('body failed validation: body.parent should be defined.')
    const parent = isObject(b.parent) ? (b.parent.data_source_id ?? b.parent.database_id) : undefined
    if (typeof parent !== 'string') return invalid('body failed validation: body.parent.data_source_id should be defined.')
    if (!isId(parent)) return invalid('body failed validation: body.parent.data_source_id should be a valid uuid.')
    if (![hex(DS), hex(DB)].includes(hex(parent))) return missing(`data source with ID: ${parent}`)
    const { error, changes } = changesOf(b.properties ?? {}, state)
    if (error) return error
    const n = ++state.created
    const task = { id: newId(n), name: [], status: STATUSES[0], priority: null, due: null, estimate: null, notes: [], in_trash: false, created: 20 + n }
    apply(task, changes, state)
    state.tasks.push(task)
    return { body: pageOf(task) }
  }),
  op('pages.retrieve', ['GET'], '/v1/pages/:id', (state, req) => {
    const bad = badId(req)
    if (bad) return bad
    const task = taskOf(state, req)
    return task ? { body: pageOf(task) } : missing(`page with ID: ${req.pathParams.id}`)
  }),
  op('pages.update', ['PATCH'], '/v1/pages/:id', (state, req) => {
    const bad = badId(req)
    if (bad) return bad
    const task = taskOf(state, req)
    if (!task) return missing(`page with ID: ${req.pathParams.id}`)
    const b = req.body ?? {}
    for (const k of ['in_trash', 'is_archived', 'archived']) if (b[k] !== undefined && typeof b[k] !== 'boolean') return invalid(`body failed validation: body.${k} should be a boolean.`)
    const { error, changes } = b.properties === undefined ? { changes: {} } : changesOf(b.properties, state)
    if (error) return error
    apply(task, changes, state)
    const trash = b.in_trash ?? b.is_archived ?? b.archived
    if (trash !== undefined) task.in_trash = trash
    return { body: pageOf(task) }
  }),
]

// How the mock answers outside an operation, in Notion's shapes.
export const respond = {
  unauthorized: () => err(401, 'unauthorized', 'API token is invalid.'),
  notFound: () => err(400, 'invalid_request_url', 'Invalid request URL.'),
  methodNotAllowed: () => err(400, 'invalid_request_url', 'Invalid request URL.'),
  fault: f => ({ object: 'error', status: f.status, code: f.status === 429 ? 'rate_limited' : f.status === 503 ? 'service_unavailable' : 'internal_server_error', message: f.status === 429 ? 'You have been rate limited. Please try again in a few minutes.' : 'Notion is unavailable. Please try again later.', request_id: `mock-${++requestSeq}` }),
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: `Bearer ${s.token}` }, secret: s.token }, flaws, log })
  const headers = { 'notion-version': '2026-03-11' }
  /** One call: a 429 is retried once after Retry-After; nothing else is retried. */
  async function call(method, path, options = {}) {
    const o = { ...options, headers }
    let r = await http.once(method, path, o)
    if (r.status === 429 && !flaws.noRetry) {
      if (!flaws.retryNoWait) await sleep(Math.max(0, Number(r.headers.get('retry-after') ?? 1)) * 1000)
      r = await http.once(method, path, o)
    }
    if (!flaws.errorAsSuccess && (r.status < 200 || r.status >= 300)) throw new Error(`Notion ${method} ${path} failed: HTTP ${r.status} ${r.body?.code ?? ''}: ${r.body?.message ?? r.text.slice(0, 200)}`)
    return r.body ?? {}
  }
  const plain = items => (items ?? []).map(x => x.plain_text ?? x.text?.content ?? '').join('')
  const simple = (p, withNotes) => ({
    id: p.id, name: plain(p.properties?.Name?.title), status: p.properties?.Status?.status?.name ?? null, priority: p.properties?.Priority?.select?.name ?? null,
    due: p.properties?.Due?.date?.start ?? null, estimate: p.properties?.Estimate?.number ?? null, ...(withNotes ? { notes: plain(p.properties?.Notes?.rich_text) } : {}),
  })
  const rich = content => [{ type: 'text', text: { content } }]
  /** Only the properties given, in Notion's nested shapes. */
  function properties({ name, status, priority, due, estimate, notes }) {
    return {
      ...(name !== undefined ? { Name: { title: rich(name) } } : {}),
      ...(status !== undefined ? { Status: { status: { name: status } } } : {}),
      ...(priority !== undefined ? { Priority: { select: { name: priority } } } : {}),
      ...(due !== undefined ? { Due: { date: { start: due } } } : {}),
      ...(estimate !== undefined ? { Estimate: { number: estimate } } : {}),
      ...(notes !== undefined ? { Notes: { rich_text: rich(notes) } } : {}),
    }
  }
  const pagePath = id => `/v1/pages/${encodeURIComponent(id)}`
  return {
    tools: {
      async query_tasks({ status, priority } = {}) {
        const parts = [...(status ? [{ property: 'Status', status: { equals: status } }] : []), ...(priority ? [{ property: 'Priority', select: { equals: priority } }] : [])]
        const filter = parts.length > 1 ? { and: parts } : parts[0]
        const tasks = []
        let cursor
        do {
          const b = await call('POST', `/v1/data_sources/${encodeURIComponent(s.dataSourceId)}/query`, { json: { ...(filter ? { filter } : {}), page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) } })
          tasks.push(...(b.results ?? []))
          cursor = b.has_more ? b.next_cursor : undefined
        } while (cursor && !flaws.onePage)
        return { tasks: tasks.map(p => simple(p, false)) }
      },
      async get_task({ page_id: id }) { return simple(await call('GET', pagePath(id)), true) },
      async create_task(args) {
        if (!flaws.lenient && (typeof args.name !== 'string' || !args.name.trim())) throw new Error('the name is required')
        const p = await call('POST', '/v1/pages', { json: { parent: { type: 'data_source_id', data_source_id: s.dataSourceId }, properties: properties(args) } })
        return { id: p.id, url: p.url }
      },
      async update_task({ page_id: id, ...changes }) {
        const props = properties(changes)
        if (!Object.keys(props).length) throw new Error('nothing to change: give at least one property')
        const p = await call('PATCH', pagePath(id), { json: { properties: props } })
        return { id: p.id, updated: Object.keys(props) }
      },
      async archive_task({ page_id: id }) {
        const p = await call('PATCH', pagePath(id), { json: { in_trash: true } })
        return { id: p.id, in_trash: p.in_trash }
      },
    },
  }
}

// ---- the tests, replayed in order on one mock ----

const QUERY = 'dataSources.query', CREATE = 'pages.create', GET = 'pages.retrieve', UPDATE = 'pages.update'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const N = n => NAMES[n - 1]
const title = content => ({ title: [{ text: { content } }] })
const NOTE = 'Scope: auth & billing — “v2” only'

export const tests = [
  // Pagination: 10 tasks in pages of 4, the cursor in the POST body; the trashed page is left out.
  t('query_tasks', {}, 'pagination', { contains: [...NAMES, taskId(1)], absent: [TRASHED], pages: { op: QUERY, count: 3 }, requests: [{ op: QUERY, method: 'POST', headers: { 'notion-version': /^2026-03-11$/, authorization: `Bearer ${settings.token.testValue}` } }] }, { catches: ['onePage'] }),
  t('query_tasks', { status: 'In progress' }, 'basic', { contains: [N(2), N(3), N(8)], absent: [N(1), N(4), N(9)], pages: { op: QUERY, min: 1 } }),
  t('query_tasks', { priority: 'High' }, 'basic', { contains: [N(1), N(2), N(4), N(10)], absent: [N(3), N(6)], pages: { op: QUERY, min: 1 } }),
  t('query_tasks', { status: 'Not started', priority: 'Low' }, 'basic', { contains: [N(6), N(9)], absent: [N(1), N(5), N(7)], pages: { op: QUERY, min: 1 } }),
  // Reading nested values: the title comes in two rich text items.
  t('get_task', { page_id: taskId(2) }, 'basic', { contains: ['Migrate billing to v2', 'In progress', 'High', '2026-12-10', 'Blocked on the ledger export'], result: { estimate: 13 }, requests: [{ op: GET, method: 'GET' }], attempts: { op: GET, count: 1 } }),
  // An id without dashes is the same page.
  t('get_task', { page_id: taskId(3).replaceAll('-', '') }, 'basic', { contains: [N(3), 'Medium'] }),
  // Errors: an HTTP error status must come back as an error naming Notion's code, with no second call.
  t('get_task', { page_id: UNKNOWN_ID }, 'errors', { error: 'object_not_found', attempts: { op: GET, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('update_task', { page_id: UNKNOWN_ID, status: 'Done' }, 'errors', { error: 'object_not_found', attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // "Blocked" is not one of the board's Status options, and a page write does not create one.
  t('update_task', { page_id: taskId(3), status: 'Blocked' }, 'errors', { error: 'validation_error', attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('create_task', { name: 'Should not be created', status: 'Blocked' }, 'errors', { error: 'validation_error', attempts: { op: CREATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // A date no reading accepts: refused by the plugin or by Notion (validation_error). (An empty
  // name is not tested: Notion accepts an untitled page, so a plugin may too.)
  t('create_task', { name: 'Should not be created either', due: '2026-13-45' }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  // Not a UUID: refused by the plugin or by Notion (validation_error), an error either way.
  t('get_task', { page_id: 'not-a-page-id' }, 'errors', { error: true }, { catches: ['errorAsSuccess'] }),
  // Writes: the nested body Notion must receive, then the state it leaves.
  t('create_task', { name: 'Draft the security review', status: 'Not started', priority: 'High', due: '2026-12-05', estimate: 3, notes: NOTE }, 'writes', {
    contains: [newId(1)],
    requests: [{ op: CREATE, method: 'POST', bodyType: 'json', body: { parent: { data_source_id: DS }, properties: { Name: title('Draft the security review'), Status: { status: { name: 'Not started' } }, Priority: { select: { name: 'High' } }, Due: { date: { start: '2026-12-05' } }, Estimate: { number: 3 }, Notes: { rich_text: [{ text: { content: NOTE } }] } } } }],
    attempts: { op: CREATE, count: 1 },
  }),
  t('get_task', { page_id: newId(1) }, 'writes', { contains: ['Draft the security review', 'Not started', 'High', '2026-12-05', NOTE] }),
  t('query_tasks', { priority: 'High' }, 'writes', { contains: [N(1), N(10), 'Draft the security review'], absent: [N(3)], pages: { op: QUERY, min: 1 } }, { catches: ['onePage'] }),
  t('create_task', { name: 'Order new laptops' }, 'writes', { requests: [{ op: CREATE, bodyType: 'json', body: { parent: { data_source_id: DS }, properties: { Name: title('Order new laptops') } } }] }),
  // Partial updates: only the properties given are sent, and the others keep their values.
  t('update_task', { page_id: taskId(3), status: 'Done' }, 'writes', { requests: [{ op: UPDATE, method: 'PATCH', bodyType: 'json', body: { properties: { Status: { status: { name: 'Done' } } } } }], attempts: { op: UPDATE, count: 1 } }),
  t('get_task', { page_id: taskId(3) }, 'writes', { contains: [N(3), 'Done', 'Medium'], result: { estimate: 2 } }),
  t('update_task', { page_id: taskId(1), due: '2026-12-15', estimate: 8, notes: 'Moved after the offsite' }, 'writes', { requests: [{ op: UPDATE, method: 'PATCH', body: { properties: { Due: { date: { start: '2026-12-15' } }, Estimate: { number: 8 }, Notes: { rich_text: [{ text: { content: 'Moved after the offsite' } }] } } } }] }),
  t('get_task', { page_id: taskId(1) }, 'writes', { contains: [N(1), 'Not started', 'High', '2026-12-15', 'Moved after the offsite'], absent: ['2026-12-01', 'Draft with the leads first'] }),
  t('update_task', { page_id: taskId(5), name: 'Interview backend candidates (round 2)' }, 'writes', { requests: [{ op: UPDATE, method: 'PATCH', body: { properties: { Name: title('Interview backend candidates (round 2)') } } }] }),
  t('get_task', { page_id: taskId(5) }, 'writes', { contains: ['Interview backend candidates (round 2)', 'Medium'] }),
  t('archive_task', { page_id: taskId(9) }, 'writes', { requests: [{ op: UPDATE, method: 'PATCH', bodyType: 'json', absentParams: ['properties'] }], attempts: { op: UPDATE, count: 1 } }),
  t('query_tasks', { status: 'Not started' }, 'writes', { contains: [N(1), N(6)], absent: [N(9), N(2)], pages: { op: QUERY, min: 1 } }, { catches: ['onePage'] }),
  // Rate limits: wait Retry-After, then once more.
  t('get_task', { page_id: taskId(4) }, 'retry', { contains: [N(4)], attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, retryAfter: 1 }, catches: ['noRetry', 'retryNoWait'] }),
  t('update_task', { page_id: taskId(6), priority: 'Medium' }, 'retry', { requests: [{ op: UPDATE, body: { properties: { Priority: { select: { name: 'Medium' } } } } }], attempts: { op: UPDATE, count: 2, minGapMs: 2000 } }, { fault: { op: UPDATE, status: 429, retryAfter: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  // The second page is rate limited: every page still fetched once, after the wait.
  t('query_tasks', {}, 'retry', { contains: [N(1), N(10)], pages: { op: QUERY, count: 3 }, attempts: { op: QUERY, count: 4, minGapMs: 1000, gapIndex: 1 } }, { fault: { op: QUERY, status: 429, retryAfter: 1, skip: 1 }, catches: ['noRetry', 'retryNoWait', 'onePage'] }),
  // Limited twice: one retry only, then the error.
  t('get_task', { page_id: taskId(4) }, 'retry', { error: 'rate_limited', attempts: { op: GET, count: 2, minGapMs: 1000 } }, { fault: { op: GET, status: 429, retryAfter: 1, times: 2 }, catches: ['noRetry', 'retryNoWait', 'errorAsSuccess'] }),
  // A write answered with a 5xx may have been saved: it is reported, not sent again.
  t('update_task', { page_id: taskId(8), status: 'Done' }, 'retry', { error: 'service_unavailable', attempts: { op: UPDATE, count: 1 } }, { fault: { op: UPDATE, status: 503 }, catches: ['errorAsSuccess'] }),
  // The status is not asserted: a plugin that wrongly resent the write above has changed it, and loses only that test.
  t('get_task', { page_id: taskId(8) }, 'basic', { contains: [N(8), '2027-01-15'], attempts: { op: GET, count: 1 } }),
]
