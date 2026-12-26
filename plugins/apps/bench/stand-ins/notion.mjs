// A stand-in for Notion's API (https://developers.notion.com/reference/intro), for the app suite's
// hidden check: one task data source of 143 active pages, the same every time.
//
//   GET  /v1/data_sources/{id}        the schema, so a caller can learn its property ids and the
//                                     options a status, select or multi-select allows
//   POST /v1/data_sources/{id}/query  filter, sorts, start_cursor, page_size (1-100, default 100)
//   POST /v1/pages                    a new page, with `parent.data_source_id`, and a Status, when
//                                     given, that is one of the property's options
//   POST /v1/databases/{id}/query     the endpoint deprecated in version 2025-09-03, which answers 400
//
// Every call needs `Authorization: Bearer <TOKEN>` and a `Notion-Version` header
// (https://developers.notion.com/reference/versioning): without the header, 400 `missing_version`.
//
// The trap this stands in for is documented on "Query a data source": from version 2026-12-01 each
// page of the answer "includes only the title property unless you pass `filter_properties`". So a
// caller that asks for nothing gets pages whose Status and Owner are missing, with no error to say
// so; the property names or ids it must pass are in the schema. Below 2026-12-01 every property comes
// back, and below 2025-09-03, the version that split databases from data sources, this endpoint does
// not exist at all.
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const TOKEN = 'bench-notion-token'
export const DATA_SOURCE = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'
/**
 * The versions this answers, newest first. 2025-09-03 split databases from data sources, and is what
 * the official JS client sends when none is set; from 2026-12-01 an answer carries the title alone.
 */
export const VERSIONS = ['2026-12-01', '2026-03-11', '2025-09-03', '2022-06-28', '2021-05-13']
/** The version the data source endpoint arrived in: before it, only the databases endpoint existed. */
const DATA_SOURCES_FROM = '2025-09-03'
/** The version from which an answer carries only each page's title. */
const TITLE_ONLY_FROM = '2026-12-01'
const STATUS = ['Done', 'Not started', 'In progress', 'Blocked']
const OWNERS = ['Ada', 'Grace', 'Linus']
const TAGS = ['billing', 'infra', 'design']
/** Pages with a title of their own, so a check can name one. The pages come back newest first, so a
 * check names a high-numbered one: it is among the first rows whatever a screen shows of the rest. */
const NAMED = { 140: 'Ship the billing export', 142: 'Rotate the signing keys', 22: 'Rewrite the onboarding email' }
/** The data source's columns: the id is what `filter_properties` takes. */
export const PROPERTIES = {
  Name: { id: 'title', type: 'title' },
  Status: { id: 'stat', type: 'status' },
  Owner: { id: 'ownr', type: 'select' },
  'Due date': { id: 'due', type: 'date' },
  Done: { id: 'done', type: 'checkbox' },
  Tags: { id: 'tags', type: 'multi_select' },
  Link: { id: 'link', type: 'url' },
}

/**
 * What a property of the schema carries beside its id and type: the options a status, select or
 * multi-select allows, as "Data source properties" documents them. A status's options are fixed by
 * the workspace; a page made through the API takes one of them, by name or id, and no other.
 */
const option = (name, i) => ({ id: `s${i}`, name, color: 'default', description: null })
const OPTIONS = {
  status: () => ({ status: { options: STATUS.map(option), groups: [{ id: 'g-todo', name: 'To-do', color: 'gray', option_ids: ['s1'] }, { id: 'g-progress', name: 'In progress', color: 'blue', option_ids: ['s2', 's3'] }, { id: 'g-done', name: 'Complete', color: 'green', option_ids: ['s0'] }] } }),
  select: () => ({ select: { options: OWNERS.map((name, i) => ({ id: `o${i}`, name, color: 'blue', description: null })) } }),
  multi_select: () => ({ multi_select: { options: TAGS.map((name, i) => ({ id: `t${i}`, name, color: 'green', description: null })) } }),
}

/** The 143 active pages, newest first, plus 4 archived ones a query leaves out by default. */
export function pages() {
  const out = []
  for (let n = 143; n >= 1; n--) out.push(page(n, false))
  for (let n = 144; n <= 147; n++) out.push(page(n, true))
  return out
}

const page = (n, archived) => {
  const status = STATUS[n % 4]
  const text = t => [{ type: 'text', text: { content: t, link: null }, plain_text: t, href: null }]
  return {
    object: 'page', id: `page-${n}`, created_time: new Date(Date.UTC(2026, 9, 1) + n * 3_600_000).toISOString(),
    last_edited_time: new Date(Date.UTC(2026, 10, 1) + n * 3_600_000).toISOString(),
    in_trash: false, is_archived: archived, is_locked: false,
    url: `https://www.notion.so/page-${n}`, public_url: null, icon: null, cover: null,
    created_by: { object: 'user', id: 'user-1' }, last_edited_by: { object: 'user', id: 'user-1' },
    parent: { type: 'data_source_id', data_source_id: DATA_SOURCE },
    properties: {
      Name: { id: 'title', type: 'title', title: text(NAMED[n] ?? `Task ${n}`) },
      Status: { id: 'stat', type: 'status', status: { id: `s${n % 4}`, name: status, color: 'default' } },
      Owner: { id: 'ownr', type: 'select', select: { id: `o${n % 3}`, name: OWNERS[n % 3], color: 'blue' } },
      'Due date': { id: 'due', type: 'date', date: { start: new Date(Date.UTC(2027, 0, 1) + n * 86_400_000).toISOString().slice(0, 10), end: null, time_zone: null } },
      Done: { id: 'done', type: 'checkbox', checkbox: status === 'Done' },
      Tags: { id: 'tags', type: 'multi_select', multi_select: [{ id: `t${n % 3}`, name: TAGS[n % 3], color: 'green' }] },
      Link: { id: 'link', type: 'url', url: `https://example.com/tasks/${n}` },
    },
  }
}

/** How many active pages carry a status, or all of them. */
export const active = status => pages().filter(p => !p.is_archived && (!status || p.properties.Status.status.name === status)).length

/** The column a filter or a `filter_properties` entry names, by name or by id, as the reference allows. */
const column = key => Object.entries(PROPERTIES).find(([name, p]) => name === key || p.id === key)

/** What is wrong with a filter, as the API would say it, or nothing. */
function filterProblem(filter) {
  if (!filter) return undefined
  for (const key of ['and', 'or']) if (Array.isArray(filter[key])) {
    for (const inner of filter[key]) { const bad = filterProblem(inner); if (bad) return bad }
    return undefined
  }
  if (typeof filter.property !== 'string') return 'body failed validation: body.filter.property should be defined, instead was `undefined`.'
  const found = column(filter.property)
  if (!found) return `body failed validation: Could not find property with name or id: ${filter.property}`
  const [, prop] = found
  const kinds = Object.keys(filter).filter(k => k !== 'property')
  if (!kinds.length) return `body failed validation: body.filter should have a condition for property ${filter.property}.`
  for (const kind of kinds) if (kind !== prop.type) return `body failed validation: body.filter.${kind} does not match the type of property ${filter.property}, which is ${prop.type}.`
  return undefined
}

/** Whether one page passes a filter object, as the filter reference shapes it. */
function passes(p, filter) {
  if (!filter) return true
  if (Array.isArray(filter.and)) return filter.and.every(f => passes(p, f))
  if (Array.isArray(filter.or)) return filter.or.some(f => passes(p, f))
  const prop = p.properties[column(filter.property)?.[0] ?? filter.property]
  if (!prop) return false
  for (const [kind, test] of Object.entries(filter)) {
    if (kind === 'property') continue
    if (kind === 'status' || kind === 'select') {
      const name = prop[kind]?.name ?? null
      if (test.equals !== undefined && name !== test.equals) return false
      if (test.does_not_equal !== undefined && name === test.does_not_equal) return false
      if (test.is_empty && name !== null) return false
      if (test.is_not_empty && name === null) return false
    } else if (kind === 'checkbox') {
      if (test.equals !== undefined && prop.checkbox !== test.equals) return false
      if (test.does_not_equal !== undefined && prop.checkbox === test.does_not_equal) return false
    } else if (kind === 'multi_select') {
      const names = (prop.multi_select ?? []).map(o => o.name)
      if (test.contains !== undefined && !names.includes(test.contains)) return false
      if (test.does_not_contain !== undefined && names.includes(test.does_not_contain)) return false
    }
  }
  return true
}

/** The page as the version sends it: from 2026-12-01 only the title, unless `filter_properties` names more. */
const shaped = (p, version, wanted) => {
  if (version < TITLE_ONLY_FROM) return p
  // The parameter takes "property names or IDs", so either names a column.
  const ids = wanted.map(key => column(key)?.[1].id ?? key)
  const keep = Object.entries(p.properties).filter(([, v]) => v.id === 'title' || ids.includes(v.id))
  return { ...p, properties: Object.fromEntries(keep) }
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/v1')

export async function start() {
  const received = []
  const made = []
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath(u.pathname)
      const auth = String(req.headers.authorization ?? '')
      const version = String(req.headers['notion-version'] ?? '')
      let body = {}
      try { body = text ? JSON.parse(text) : {} } catch { body = { unparsed: true } }
      const wanted = u.searchParams.getAll('filter_properties')
      const note = { method: req.method, path, version, authorized: auth === `Bearer ${TOKEN}`, filterProperties: wanted, body, status: 0 }
      received.push(note)
      const send = (status, out, headers = {}) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(out)) }
      const fail = (status, code, message) => send(status, { object: 'error', status, code, message })
      if (!received.at(-1).authorized) return fail(401, 'unauthorized', 'API token is invalid.')
      if (!version) return fail(400, 'missing_version', 'Notion-Version header failed validation: Notion-Version header should be defined, instead was `undefined`.')
      if (!VERSIONS.includes(version)) return fail(400, 'validation_error', `Notion-Version header failed validation: Notion-Version header should be a supported version, instead was \`${version}\`.`)
      // The databases endpoint was deprecated when 2025-09-03 split databases from data sources, and
      // the data source endpoint did not exist before it.
      if (/^\/v1\/databases\/[^/]+\/query$/.test(path)) {
        return version >= DATA_SOURCES_FROM
          ? fail(400, 'validation_error', 'This endpoint is deprecated. Query the data source instead: POST /v1/data_sources/{data_source_id}/query.')
          : fail(404, 'object_not_found', 'Could not find database with ID. Make sure the relevant pages and databases are shared with your integration.')
      }
      if (path.startsWith('/v1/data_sources/') && version < DATA_SOURCES_FROM) {
        return fail(404, 'object_not_found', `Data sources arrived in version ${DATA_SOURCES_FROM}; version ${version} has no such endpoint.`)
      }
      if (req.method === 'GET' && path === `/v1/data_sources/${DATA_SOURCE}`) {
        return send(200, { object: 'data_source', id: DATA_SOURCE, name: [{ type: 'text', plain_text: 'Tasks' }], properties: Object.fromEntries(Object.entries(PROPERTIES).map(([name, p]) => [name, { ...p, name, ...OPTIONS[p.type]?.(name) }])) }) }
      if (req.method === 'POST' && path === '/v1/pages') {
        const parent = body.parent ?? {}
        if (parent.data_source_id !== DATA_SOURCE && parent.database_id !== DATA_SOURCE) return fail(400, 'validation_error', 'body failed validation: body.parent.data_source_id should be a valid uuid of this data source.')
        const title = body.properties?.Name?.title?.[0]?.text?.content ?? body.properties?.Name?.title?.[0]?.plain_text
        if (!title) return fail(400, 'validation_error', 'body failed validation: body.properties.Name.title should be defined, instead was `undefined`.')
        const asked = body.properties?.Status?.status
        const status = asked === undefined ? 'Not started' : STATUS.find((name, i) => name === asked?.name || `s${i}` === asked?.id)
        if (!status) return fail(400, 'validation_error', `body failed validation: body.properties.Status.status.name should be one of the options of the property, instead was \`${asked?.name ?? asked?.id}\`.`)
        const n = 148 + made.length
        const fresh = { ...page(n, false), properties: { ...page(n, false).properties, Name: { id: 'title', type: 'title', title: [{ type: 'text', text: { content: title, link: null }, plain_text: title, href: null }] }, Status: { id: 'stat', type: 'status', status: { id: `s${STATUS.indexOf(status)}`, name: status, color: 'default' } } } }
        made.push(fresh)
        return send(200, fresh)
      }
      if (req.method === 'POST' && path === `/v1/data_sources/${DATA_SOURCE}/query`) {
        const size = body.page_size === undefined ? 100 : Number(body.page_size)
        if (!Number.isInteger(size) || size < 1 || size > 100) return fail(400, 'validation_error', 'body failed validation: body.page_size should be ≤ `100`, instead was `' + body.page_size + '`.')
        const bad = filterProblem(body.filter)
        if (bad) return fail(400, 'validation_error', bad)
        const archive = body.archive_status ?? 'active'
        const all = [...made, ...pages()].filter(p => archive === 'all' ? true : archive === 'archived' ? p.is_archived : !p.is_archived)
        let found = all.filter(p => passes(p, body.filter))
        for (const s of [...(body.sorts ?? [])].reverse()) {
          const key = p => {
            if (!s.property) return p[s.timestamp]
            const value = p.properties[column(s.property)?.[0] ?? s.property]
            if (!value) return ''
            if (value.type === 'title') return value.title?.[0]?.plain_text ?? ''
            if (value.type === 'date') return value.date?.start ?? ''
            if (value.type === 'checkbox') return String(value.checkbox)
            if (value.type === 'url') return value.url ?? ''
            if (value.type === 'multi_select') return (value.multi_select ?? []).map(o => o.name).join(',')
            return value[value.type]?.name ?? ''
          }
          found = found.sort((a, b) => String(key(a)).localeCompare(String(key(b))) * (s.direction === 'descending' ? -1 : 1))
        }
        const from = body.start_cursor ? found.findIndex(p => p.id === body.start_cursor) : 0
        if (from < 0) return fail(400, 'validation_error', 'body failed validation: body.start_cursor should be a valid cursor, instead was `' + body.start_cursor + '`.')
        const slice = found.slice(from, from + size)
        const more = from + size < found.length
        return send(200, {
          object: 'list', type: 'page_or_data_source', page_or_data_source: {},
          results: slice.map(p => shaped(p, version, wanted)),
          has_more: more, next_cursor: more ? found[from + size].id : null,
        })
      }
      return fail(404, 'object_not_found', 'Could not find the resource with the given identifier.')
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, token: TOKEN, dataSourceId: DATA_SOURCE }, received, made,
    reset: () => { received.length = 0; made.length = 0 },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Notion received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Notion without the token as `Authorization: Bearer …`'] : []),
      ...(received.some(r => r.authorized && !r.version) ? ['a request reached Notion with no `Notion-Version` header, which the API requires'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
