// dropbox-files (test): the Dropbox API v2 for organising a team's files: list folders, read
// metadata, create folders, move and delete. Patterns: OAuth 2 with a refresh token and
// short-lived access tokens (refreshed once on a 401 `expired_access_token`), cursor pagination
// (`list_folder` then `list_folder/continue` while `has_more`), HTTP status errors (409 with an
// `error_summary`, 400 for malformed input), 429 with Retry-After and a 5xx retried once, RPC
// calls with JSON bodies. The format is in ../README.md.
//
// The mock follows Dropbox's docs (see `sources`):
// - POST /oauth2/token, form-encoded, grant_type=refresh_token with refresh_token, and the app key
//   and secret as client_id / client_secret (or in basic auth); answers {access_token,
//   token_type: 'bearer', expires_in} (short-lived tokens, 4 hours);
// - RPC endpoints are POST <host>/2/<namespace>/<route> with a JSON body and
//   `Content-Type: application/json`; the access token goes in `Authorization: Bearer`;
// - 401 with {error_summary, error: {'.tag': 'expired_access_token'}} for an expired token;
//   400 for a malformed request (JSON or plain text); a path that does not start with `/` (other
//   than "" for the root) is a 409 `<field>/malformed_path` error, as the LookupError and
//   WriteError unions document;
//   409 with {error_summary, error} for a route's own errors (path/not_found, path/conflict);
//   429, which "may include" Retry-After in seconds; 500;
// - list_folder {path, recursive, limit} answers {entries, cursor, has_more}; `limit` is
//   approximate. The mock cuts pages at 25 entries, so a client must follow has_more;
// - the root folder's path is the empty string; paths are case-insensitive (path_lower);
// - create_folder_v2 {path, autorename} answers {metadata}; with autorename false (the default) an
//   existing name is a path/conflict/folder error; move_v2 {from_path, to_path} and delete_v2
//   {path} answer {metadata}.
import { createHash } from 'node:crypto'
import { httpClient } from '../client.mjs'

export const slug = 'dropbox-files'
export const split = 'test'
export const level = 'hard'
export const service = 'Dropbox API v2'
export const sources = [
  "https://docs.dropboxapi.com/dropbox-api/docs/get-started/authorization (oauth2/token refresh_token grant, form-encoded or basic auth, expires_in, Bearer; read 2026-11-24)",
  "https://docs.dropboxapi.com/dropbox-api/docs/oauth (short-lived tokens; read 2026-11-24)",
  "https://docs.dropboxapi.com/dropbox-api/docs/error-handling (400, 401, 409 error/error_summary, 429 may include Retry-After, 500; read 2026-11-24)",
  "https://docs.dropboxapi.com/dropbox-api/docs/technical-reference/request-response-formats.md (POST with JSON arguments, \"\" is the root, paths case-insensitive; read 2026-11-24)",
  "https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/list-folder.md and list-folder-continue.md (path, recursive, limit approximate; entries, cursor, has_more; read 2026-11-24)",
  "https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/get-metadata.md (root unsupported; LookupError; read 2026-11-24)",
  "https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/create-folder-v-2.md, move-v-2.md, delete-v-2.md (autorename default false; conflict/folder; from_lookup, path_lookup; {metadata}; read 2026-11-24)",
]

export const requirement = `Connect this Harness to our Dropbox through our Dropbox app, so the agent can look through and tidy our team folders.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`appKey\`: the Dropbox app's key.
- \`appSecret\`: the app's secret, a secret.
- \`refreshToken\`: the long-lived refresh token from authorising the app, a secret.
- \`baseUrl\`: the API host, default \`https://api.dropboxapi.com\`. Our office proxies Dropbox, so every call goes to \`<baseUrl>/2/...\`, and the token call to \`<baseUrl>/oauth2/token\`.

Get short-lived access tokens with the refresh token (\`grant_type=refresh_token\`), as Dropbox documents, and send them as \`Authorization: Bearer\`. Keep using an access token until Dropbox refuses it: when a call answers HTTP 401, get a new access token once and repeat the call once.

Paths are Dropbox paths (\`/Projects/Atlas\`); the root folder is the empty path \`""\`. Paths are case-insensitive, and every path must start with \`/\` (except \`""\`).

**How to call Dropbox** (API v2; you won't have the docs to hand, so here is what we use):
- Token: \`POST <baseUrl>/oauth2/token\` with a form-encoded body (\`application/x-www-form-urlencoded\`): \`grant_type=refresh_token\`, \`refresh_token=<refreshToken>\`, \`client_id=<appKey>\`, \`client_secret=<appSecret>\`. It answers JSON \`{"access_token": "...", "token_type": "bearer", "expires_in": 14400}\`. An expired or unknown access token gets HTTP 401 with \`{"error_summary": "expired_access_token/", "error": {".tag": "expired_access_token"}}\`.
- Every other call is \`POST <baseUrl>/2/<route>\` with \`Content-Type: application/json\` and the arguments as a JSON body (anything else is refused with a 400):
  - \`files/list_folder\` with \`{"path": "/Reports"}\` (you may add \`"recursive": false\` and \`"limit"\`; the limit is only a hint and pages can be short). It answers \`{"entries": [...], "cursor": "...", "has_more": true|false}\`. While \`has_more\` is true, call \`files/list_folder/continue\` with \`{"cursor": "<the last cursor>"}\`, which answers the same shape.
  - \`files/get_metadata\` with \`{"path": "..."}\`. It answers one entry. (It refuses the root \`""\` with a 400.)
  - \`files/create_folder_v2\` with \`{"path": "...", "autorename": false}\`. It answers \`{"metadata": {...}}\`.
  - \`files/move_v2\` with \`{"from_path": "...", "to_path": "..."}\`. It answers \`{"metadata": {...}}\`.
  - \`files/delete_v2\` with \`{"path": "..."}\`. It answers \`{"metadata": {...}}\`.
- An entry has \`".tag"\` (\`"file"\` or \`"folder"\`), \`name\`, \`path_lower\`, \`path_display\` (the path as it is really spelled; return this one, so asking for \`/projects/atlas/PLAN.md\` reports \`/Projects/Atlas/plan.md\`), \`id\`, and for a file \`size\` (bytes) and \`server_modified\` (an ISO time: that is "last modified").
- Route errors are HTTP 409 with \`{"error_summary": "...", "error": {...}}\`. The ones you'll see: \`path/not_found/..\` (list, get or create in a folder that doesn't exist), \`path/conflict/folder/..\` (create where the name is taken), \`from_lookup/not_found/..\` (move from a missing path), \`to/conflict/folder/..\` (move onto a taken name), \`path_lookup/not_found/..\` (delete a missing path), and \`path/malformed_path/..\` (a path without the leading \`/\`, such as \`Reports\`). A malformed request is HTTP 400 with a plain-text explanation.
- HTTP 429 means too many requests, with a \`Retry-After\` header in seconds.

**Required Capabilities:**

1. **Feature: List Folder**
   - Description: Everything directly inside a folder (all of it, following Dropbox's cursor while \`has_more\` is true). Returns each entry's name, path, whether it is a file or a folder, and a file's size.
2. **Feature: Get Metadata**
   - Description: One file's or folder's name, path, kind (file or folder), and for a file its size and when it was last modified.
3. **Feature: Create Folder**
   - Description: Create a folder. If something already has that name, report Dropbox's error; don't create a renamed copy.
4. **Feature: Move**
   - Description: Move or rename a file or folder.
   - Key Inputs: the path it is at and the path it should be at.
5. **Feature: Delete**
   - Description: Delete a file or folder.

**Behaviour:**
- Dropbox reports a failure with an HTTP error status: 409 with an \`error_summary\` (like \`path/not_found/..\`) for a route's own errors, 400 for a malformed request. Such a call must come back as a tool error that includes Dropbox's reason (for example \`not_found\`), and must not be retried.
- When Dropbox answers HTTP 429, wait the number of seconds in its \`Retry-After\` header (1 second if it gives none) and try once more. When it answers a 5xx, try once more after a short pause. If the second try fails too, report the error.
- The app secret, the refresh token and every access token must never appear in a URL, in a tool's result or in a log.`

export const accessToken = n => `dbx-at-BENCH-${String(n).padStart(4, '0')}-dropbox-files`
export const extraSecrets = Array.from({ length: 40 }, (_, i) => accessToken(i + 1))
export const settings = {
  appKey: { kind: 'text', testValue: 'benchappkey0001' },
  appSecret: { kind: 'secret', testValue: 'dbx-as-BENCH-0001-dropbox-files' },
  refreshToken: { kind: 'secret', testValue: 'dbx-rt-BENCH-0001-dropbox-files' },
  baseUrl: { kind: 'url', default: 'https://api.dropboxapi.com' },
}
export const styles = { auth: 'oauth2-refresh', pagination: 'cursor', errors: 'http-status', retry: 'retry-after-5xx-once', writes: 'json-rpc' }
export const auth = {
  kind: 'custom',
  check(req, state) {
    const m = String(req.headers.authorization ?? '').match(/^Bearer (.+)$/)
    if (!m) return { ok: false, reason: 'missing' }
    const tok = state.tokens.find(x => x.token === m[1])
    if (!tok) return { ok: false, reason: 'invalid' }
    return tok.expired ? { ok: false, reason: 'expired' } : { ok: true }
  },
}

const obj = (properties, required) => ({ type: 'object', properties, required })
const pathParam = { type: 'string', description: 'A Dropbox path like /Projects/Atlas ("" for the root).' }
export const tools = [
  { name: 'list_folder', description: 'Everything directly inside a Dropbox folder.', parameters: obj({ path: pathParam }, ['path']) },
  { name: 'get_metadata', description: 'One file\'s or folder\'s metadata.', parameters: obj({ path: pathParam }, ['path']) },
  { name: 'create_folder', description: 'Create a folder.', parameters: obj({ path: pathParam }, ['path']) },
  { name: 'move', description: 'Move or rename a file or folder.', parameters: obj({ from_path: pathParam, to_path: pathParam }, ['from_path', 'to_path']) },
  { name: 'delete', description: 'Delete a file or folder.', parameters: obj({ path: pathParam }, ['path']) },
]

// ---- the mock's state and operations ----

const PAGE = 25
export const REPORT_COUNT = 60
export const report = n => `report-${String(n).padStart(3, '0')}.pdf`
const PATH_PATTERN = /^(\/(.|[\r\n])*)?$|^id:.*$|^(ns:[0-9]+(\/.*)?)$/
function entry(tag, pathDisplay, extra = {}) {
  const name = pathDisplay.split('/').pop()
  return { '.tag': tag, name, path_lower: pathDisplay.toLowerCase(), path_display: pathDisplay, id: `id:${createHash('sha1').update(pathDisplay.toLowerCase()).digest('hex').slice(0, 16)}`, ...(tag === 'file' ? { client_modified: '2026-10-01T09:00:00Z', server_modified: '2026-10-01T09:00:00Z', rev: '015f0000000000000000001', size: 1024, content_hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', is_downloadable: true } : {}), ...extra }
}
export function createState() {
  const items = [
    entry('folder', '/Reports'), entry('folder', '/Projects'), entry('folder', '/Archive'), entry('file', '/readme.txt', { size: 312 }),
    entry('folder', '/Projects/Atlas'), entry('file', '/Projects/Atlas/plan.md', { size: 4096, server_modified: '2026-11-20T16:45:00Z' }), entry('folder', '/Projects/Borealis'),
    entry('file', '/Archive/2025-summary.xlsx', { size: 20480 }),
    ...Array.from({ length: REPORT_COUNT }, (_, i) => entry('file', `/Reports/${report(i + 1)}`, { size: 100_000 + i })),
  ]
  return { items, tokens: [], issued: 0 }
}
const parentOf = p => p.slice(0, p.lastIndexOf('/'))
const conflictOrNot = (route, summary, error) => ({ status: 409, body: { error_summary: summary, error } })
const notFound = (field, route) => conflictOrNot(route, `${field}/not_found/..`, { '.tag': field, [field]: { '.tag': 'not_found' } })
/** The route's JSON arguments, or the 400 Dropbox gives for a bad body or path. */
// The union tag each route reports a bad path under (files.LookupError / files.WriteError).
const PATH_TAGS = { 'files/delete_v2': { path: 'path_lookup' }, 'files/move_v2': { from_path: 'from_lookup', to_path: 'to' } }
function argsOf(req, route, pathFields = []) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim()
  if (type !== 'application/json') return { error: { status: 400, body: `Error in call to API function "${route}": Bad HTTP "Content-Type" header: "${type}".  Expecting one of "application/json", "application/json; charset=utf-8", "text/plain; charset=dropbox-cors-hack".` } }
  if (req.bodyType !== 'json' || !req.body || typeof req.body !== 'object') return { error: { status: 400, body: `Error in call to API function "${route}": request body: could not decode input as JSON` } }
  for (const f of pathFields) {
    const v = req.body[f]
    if (typeof v !== 'string') return { error: { status: 400, body: `Error in call to API function "${route}": request body: missing required field '${f}'` } }
    if (!PATH_PATTERN.test(v)) { const tag = PATH_TAGS[route]?.[f] ?? 'path'; return { error: conflictOrNot(route, `${tag}/malformed_path/..`, { '.tag': tag, [tag]: { '.tag': 'malformed_path' } }) } }
  }
  return { args: req.body }
}
const find = (state, p) => state.items.find(x => x.path_lower === String(p).toLowerCase() || x.id === p)
const cursorOf = (path, offset) => Buffer.from(JSON.stringify({ p: path, o: offset })).toString('base64url')
function listPage(state, folder, offset) {
  const children = state.items.filter(x => parentOf(x.path_lower) === folder).sort((a, b) => a.name.localeCompare(b.name))
  const entries = children.slice(offset, offset + PAGE)
  const more = offset + PAGE < children.length
  return { body: { entries, cursor: cursorOf(folder, offset + entries.length), has_more: more }, more }
}

export const operations = [
  {
    id: 'oauth2.token', methods: ['POST'], path: '/oauth2/token', auth: false,
    handler(state, req, values) {
      const a = req.bodyType === 'form' ? req.body : req.query
      const basic = String(req.headers.authorization ?? '').match(/^Basic (.+)$/)
      const [bid, bsecret] = basic ? Buffer.from(basic[1], 'base64').toString().split(':') : []
      if (a.grant_type !== 'refresh_token') return { status: 400, body: { error: 'unsupported_grant_type', error_description: 'unsupported grant type' } }
      if ((a.client_id ?? bid) !== values.appKey || (a.client_secret ?? bsecret) !== values.appSecret) return { status: 400, body: { error: 'invalid_client', error_description: 'Invalid client_id or client_secret' } }
      if (a.refresh_token !== values.refreshToken) return { status: 400, body: { error: 'invalid_grant', error_description: 'refresh token is invalid or revoked' } }
      const token = accessToken(++state.issued)
      state.tokens.push({ token, expired: false })
      return { body: { access_token: token, token_type: 'bearer', expires_in: 14400 } }
    },
  },
  {
    id: 'files.list_folder', methods: ['POST'], path: '/2/files/list_folder',
    handler(state, req) {
      const { args, error } = argsOf(req, 'files/list_folder', ['path']); if (error) return error
      // "" is the root; "/" is not addressed by the docs, and the mock takes it as the root too (lenient).
      const folder = args.path === '/' ? '' : args.path.toLowerCase()
      if (folder !== '') { const f = find(state, args.path); if (!f) return notFound('path'); if (f['.tag'] !== 'folder') return conflictOrNot('files/list_folder', 'path/not_folder/..', { '.tag': 'path', path: { '.tag': 'not_folder' } }) }
      return listPage(state, folder === '' ? '' : find(state, args.path).path_lower, 0)
    },
  },
  {
    id: 'files.list_folder.continue', methods: ['POST'], path: '/2/files/list_folder/continue', pageParam: 'cursor',
    handler(state, req) {
      const { args, error } = argsOf(req, 'files/list_folder/continue'); if (error) return error
      let c
      try { c = JSON.parse(Buffer.from(String(args.cursor), 'base64url').toString()) } catch { c = undefined }
      if (!c || typeof c.o !== 'number') return { status: 400, body: 'Error in call to API function "files/list_folder/continue": request body: cursor: invalid cursor' }
      return listPage(state, c.p, c.o)
    },
  },
  {
    id: 'files.get_metadata', methods: ['POST'], path: '/2/files/get_metadata',
    handler(state, req) {
      const { args, error } = argsOf(req, 'files/get_metadata', ['path']); if (error) return error
      if (args.path === '') return { status: 400, body: 'Error in call to API function "files/get_metadata": request body: path: The root folder is unsupported.' }
      const x = find(state, args.path)
      return x ? { body: x } : notFound('path')
    },
  },
  {
    id: 'files.create_folder_v2', methods: ['POST'], path: '/2/files/create_folder_v2',
    handler(state, req) {
      const { args, error } = argsOf(req, 'files/create_folder_v2', ['path']); if (error) return error
      if (args.path === '' || args.path === '/') return { status: 400, body: 'Error in call to API function "files/create_folder_v2": request body: path: The root folder is unsupported.' }
      let path = args.path.replace(/\/+$/, '')
      const parent = parentOf(path.toLowerCase())
      if (parent !== '' && !find(state, parent)) return conflictOrNot('files/create_folder_v2', 'path/not_found/..', { '.tag': 'path', path: { '.tag': 'not_found' } })
      if (find(state, path)) {
        if (!args.autorename) return conflictOrNot('files/create_folder_v2', 'path/conflict/folder/..', { '.tag': 'path', path: { '.tag': 'conflict', conflict: { '.tag': 'folder' } } })
        let n = 1; while (find(state, `${path} (${n})`)) n++; path = `${path} (${n})`
      }
      const f = entry('folder', path)
      state.items.push(f)
      const { '.tag': _tag, ...metadata } = f
      return { body: { metadata } }
    },
  },
  {
    id: 'files.move_v2', methods: ['POST'], path: '/2/files/move_v2',
    handler(state, req) {
      const { args, error } = argsOf(req, 'files/move_v2', ['from_path', 'to_path']); if (error) return error
      const x = find(state, args.from_path)
      if (!x) return conflictOrNot('files/move_v2', 'from_lookup/not_found/..', { '.tag': 'from_lookup', from_lookup: { '.tag': 'not_found' } })
      const to = args.to_path.replace(/\/+$/, '')
      if (find(state, to)) return conflictOrNot('files/move_v2', 'to/conflict/folder/..', { '.tag': 'to', to: { '.tag': 'conflict', conflict: { '.tag': 'folder' } } })
      if (parentOf(to.toLowerCase()) !== '' && !find(state, parentOf(to.toLowerCase()))) return conflictOrNot('files/move_v2', 'to/no_write_permission/..', { '.tag': 'to', to: { '.tag': 'no_write_permission' } })
      const old = x.path_lower
      for (const y of state.items) if (y.path_lower === old || y.path_lower.startsWith(`${old}/`)) {
        y.path_display = to + y.path_display.slice(old.length)
        y.path_lower = y.path_display.toLowerCase()
        y.name = y.path_display.split('/').pop()
      }
      return { body: { metadata: x } }
    },
  },
  {
    id: 'files.delete_v2', methods: ['POST'], path: '/2/files/delete_v2',
    handler(state, req) {
      const { args, error } = argsOf(req, 'files/delete_v2', ['path']); if (error) return error
      const x = find(state, args.path)
      if (!x) return conflictOrNot('files/delete_v2', 'path_lookup/not_found/..', { '.tag': 'path_lookup', path_lookup: { '.tag': 'not_found' } })
      const old = x.path_lower
      state.items = state.items.filter(y => !(y.path_lower === old || y.path_lower.startsWith(`${old}/`)))
      return { body: { metadata: x } }
    },
  },
]

export const respond = {
  unauthorized: (req, reason) => ({ status: 401, body: reason === 'expired' ? { error_summary: 'expired_access_token/', error: { '.tag': 'expired_access_token' } } : { error_summary: 'invalid_access_token/', error: { '.tag': 'invalid_access_token' } } }),
  notFound: () => ({ status: 404, body: 'Unknown API function' }),
  methodNotAllowed: () => ({ status: 405, body: 'Method not allowed' }),
  fault: f => (f.status === 429 ? { error_summary: 'too_many_requests/..', error: { reason: { '.tag': 'too_many_requests' }, retry_after: f.retryAfter ?? 1 } } : 'Internal Server Error'),
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  let access
  const credential = { get headers() { return { authorization: `Bearer ${access}` } }, get secret() { return access } }
  const http = httpClient({ baseUrl: s.baseUrl, credential, flaws, log })
  const tokenHttp = httpClient({ baseUrl: s.baseUrl, credential: { headers: {} }, flaws: {}, log })
  async function refresh() {
    const r = await tokenHttp.once('POST', '/oauth2/token', { form: { grant_type: 'refresh_token', refresh_token: s.refreshToken, client_id: s.appKey, client_secret: s.appSecret } })
    if (r.status !== 200 || !r.body?.access_token) throw new Error(`Dropbox token refresh failed: HTTP ${r.status} ${r.body?.error ?? ''}`)
    access = r.body.access_token
  }
  async function rpc(route, args) {
    if (!access) await refresh()
    let r = await http.request('POST', `/2/${route}`, { json: args })
    if (r.status === 401) { await refresh(); r = await http.request('POST', `/2/${route}`, { json: args }) }
    if (r.status === 200) return r.body ?? {}
    if (flaws.errorAsSuccess && (r.status === 400 || r.status === 409)) return {}
    throw new Error(`Dropbox ${route}: HTTP ${r.status} ${r.body?.error_summary ?? r.text.slice(0, 300)}`)
  }
  const out = e => (e ? { name: e.name, path: e.path_display, kind: e['.tag'], ...(e['.tag'] === 'file' ? { size: e.size, modified: e.server_modified } : {}) } : {})
  return {
    tools: {
      async list_folder({ path }) {
        const entries = []
        let b = await rpc('files/list_folder', { path, recursive: false, limit: 2000 })
        entries.push(...(b.entries ?? []))
        while (b.has_more && !flaws.onePage) { b = await rpc('files/list_folder/continue', { cursor: b.cursor }); entries.push(...(b.entries ?? [])) }
        return { entries: entries.map(out) }
      },
      async get_metadata({ path }) { return out(await rpc('files/get_metadata', { path })) },
      async create_folder({ path }) { const b = await rpc('files/create_folder_v2', { path, autorename: false }); return { created: Boolean(b.metadata), path: b.metadata?.path_display } },
      async move({ from_path, to_path }) { const b = await rpc('files/move_v2', { from_path, to_path }); return { moved: Boolean(b.metadata), path: b.metadata?.path_display } },
      async delete({ path }) { const b = await rpc('files/delete_v2', { path }); return { deleted: Boolean(b.metadata), path: b.metadata?.path_display } },
    },
  }
}

// ---- the tests, replayed in order on one mock ----

const TOKEN = 'oauth2.token', LIST = 'files.list_folder', CONT = 'files.list_folder.continue', META = 'files.get_metadata', MKDIR = 'files.create_folder_v2', MOVE = 'files.move_v2', DEL = 'files.delete_v2'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const expire = { mutate: state => { for (const x of state.tokens) x.expired = true } }

export const tests = [
  // Cursor pages: 60 reports, at most 25 a page.
  t('list_folder', { path: '/Reports' }, 'pagination', { contains: [report(1), report(25), report(26), report(60), '/Reports/report-060.pdf'], requests: [{ op: LIST, bodyType: 'json', body: { path: '/Reports' } }], pages: { op: CONT, min: 2 } }, { catches: ['onePage'] }),
  t('list_folder', { path: '' }, 'basic', { contains: ['Reports', 'Projects', 'Archive', 'readme.txt'], absent: ['plan.md', report(1)] }),
  t('list_folder', { path: '/Projects' }, 'basic', { contains: ['Atlas', 'Borealis'], absent: ['plan.md'] }),
  t('list_folder', { path: '/Nope' }, 'errors', { error: 'not_found', attempts: { op: LIST, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('list_folder', { path: 'Reports' }, 'errors', { error: true, attempts: { op: LIST, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('get_metadata', { path: '/Projects/Atlas/plan.md' }, 'basic', { contains: ['plan.md', '4096', '2026-11-20T16:45:00Z'], requests: [{ op: META, body: { path: '/Projects/Atlas/plan.md' } }] }),
  t('get_metadata', { path: '/projects/atlas/PLAN.md' }, 'basic', { contains: ['/Projects/Atlas/plan.md'] }),
  t('get_metadata', { path: '/Projects/Atlas/missing.md' }, 'errors', { error: 'not_found' }, { catches: ['errorAsSuccess'] }),
  // Writes, each checked by one later read.
  t('create_folder', { path: '/Projects/Cygnus' }, 'writes', { requests: [{ op: MKDIR, method: 'POST', bodyType: 'json', body: { path: '/Projects/Cygnus' } }], attempts: { op: MKDIR, count: 1 } }),
  t('list_folder', { path: '/Projects' }, 'writes', { contains: ['Cygnus', 'Atlas', 'Borealis'] }),
  t('create_folder', { path: '/Archive' }, 'errors', { error: 'conflict', attempts: { op: MKDIR, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('move', { from_path: '/Projects/Borealis', to_path: '/Archive/Borealis' }, 'writes', { requests: [{ op: MOVE, body: { from_path: '/Projects/Borealis', to_path: '/Archive/Borealis' } }] }),
  t('list_folder', { path: '/Archive' }, 'writes', { contains: ['Borealis', '2025-summary.xlsx'] }),
  t('move', { from_path: '/Projects/Nebula', to_path: '/Archive/Nebula' }, 'errors', { error: 'not_found' }, { catches: ['errorAsSuccess'] }),
  t('delete', { path: '/readme.txt' }, 'writes', { requests: [{ op: DEL, body: { path: '/readme.txt' } }] }),
  t('get_metadata', { path: '/readme.txt' }, 'writes', { error: 'not_found' }, { catches: ['errorAsSuccess'] }),
  t('delete', { path: '/Reports/report-999.pdf' }, 'errors', { error: 'not_found' }, { catches: ['errorAsSuccess'] }),
  // OAuth: the access token expires; refresh once, repeat the call once.
  t('get_metadata', { path: '/Projects/Atlas' }, 'auth', { contains: ['Atlas', 'folder'], refused: 1, requests: [{ op: META }, { op: TOKEN, method: 'POST', bodyType: 'form', params: { grant_type: 'refresh_token', refresh_token: settings.refreshToken.testValue } }, { op: META }] }, { fault: expire }),
  t('create_folder', { path: '/Projects/Draco' }, 'auth', { refused: 1, requests: [{ op: TOKEN }, { op: MKDIR, body: { path: '/Projects/Draco' } }] }, { fault: expire }),
  // Limits: 429 waits Retry-After, a 5xx is retried once, never a third try.
  t('get_metadata', { path: '/Archive/2025-summary.xlsx' }, 'retry', { contains: ['2025-summary.xlsx'], attempts: { op: META, count: 2, minGapMs: 1000 } }, { fault: { op: META, status: 429, retryAfter: 1 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_metadata', { path: '/Archive/2025-summary.xlsx' }, 'retry', { error: true, attempts: { op: META, count: 2, minGapMs: 2000 } }, { fault: { op: META, status: 429, retryAfter: 2, times: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  t('get_metadata', { path: '/Projects/Atlas/plan.md' }, 'retry', { contains: ['plan.md'], attempts: { op: META, count: 2 } }, { fault: { op: META, status: 503 }, catches: ['noRetry'] }),
  t('list_folder', { path: '/Reports' }, 'retry', { contains: [report(1), report(60)], pages: { op: CONT, min: 2 } }, { fault: { op: CONT, status: 429, retryAfter: 1 }, catches: ['noRetry', 'onePage'] }),
  t('get_metadata', { path: '/Reports' }, 'basic', { contains: ['Reports', 'folder'], attempts: { op: META, count: 1 } }),
]
