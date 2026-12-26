// A stand-in for the Google Drive API v3 (https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list),
// for the app suite's hidden check: one folder of 180 items, the same every time.
//
//   GET /drive/v3/files        q (clauses joined by `and`/`or`, negated by `not`, grouped by
//                              parentheses), pageSize (100 on a shared drive, max 1000), pageToken,
//                              orderBy, fields
//   GET /drive/v3/files/{id}   one file
//
// Every call needs `Authorization: Bearer <TOKEN>`; without it, 401 `authError`.
//
// Two documented defaults mislead a caller that leaves them alone, and this stands in for both:
//   * files.list "returns all files by default, including trashed files", so only `trashed = false`
//     in `q` leaves the folder's 25 trashed items out.
//   * `fields` selects the whole answer, not just each file, and the file resource's own default set
//     is `kind`, `id`, `name`, `mimeType` alone. So the natural `fields=files(id,name,size)` drops
//     `nextPageToken` from the answer, and a caller that pages on it stops silently at the first 100
//     of the folder's 142 files. Asking for `nextPageToken,files(...)`, or leaving `fields` unset,
//     carries it. (https://developers.google.com/workspace/drive/api/guides/fields-parameter)
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const TOKEN = 'bench-drive-token'
export const FOLDER = 'folder-abc123'
export const FOLDER_MIME = 'application/vnd.google-apps.folder'
export const DOC_MIME = 'application/vnd.google-apps.document'
/** The fields files.list sends when `fields` is unset (the method's default set). */
const DEFAULT_FIELDS = ['kind', 'id', 'name', 'mimeType']
const NAMED = { 23: 'Budget Q1', 46: 'Budget Q2', 69: 'Budget Q3', 92: 'Budget 2027 draft', 115: 'Budget review notes', 138: 'Budget forecast', 161: 'Budget (old, deleted)' }

/** The folder's 180 items: every 12th a folder, every 7th trashed, every 5th a Google Doc. */
export function files() {
  const out = []
  for (let n = 180; n >= 1; n--) {
    const isFolder = n % 12 === 0
    const isDoc = !isFolder && n % 5 === 0
    const mimeType = isFolder ? FOLDER_MIME : isDoc ? DOC_MIME : 'application/pdf'
    out.push({
      kind: 'drive#file', id: `file-${n}`, name: NAMED[n] ?? (isFolder ? `Folder ${n}` : `Report ${n}`), mimeType,
      // "size" is not populated for folders, shortcuts or Google Docs editors files.
      ...(isFolder || isDoc ? {} : { size: String(1024 * n) }),
      modifiedTime: new Date(Date.UTC(2026, 8, 1) + n * 3_600_000).toISOString(),
      createdTime: new Date(Date.UTC(2026, 7, 1) + n * 3_600_000).toISOString(),
      webViewLink: `https://drive.google.com/file/d/file-${n}/view`, parents: [FOLDER], trashed: n % 7 === 0,
    })
  }
  return out
}

/** The items a person would see that carry a size: not trashed, not folders, not Google Docs files. */
export const sized = () => files().filter(f => !f.trashed && f.mimeType !== FOLDER_MIME && f.size)

/** How many of the folder's items are files a person would see: not trashed, not folders. */
export const visible = (match = '') => files().filter(f => !f.trashed && f.mimeType !== FOLDER_MIME && f.name.toLowerCase().includes(match.toLowerCase())).length

/** One `q` clause, as the search guide writes them, or undefined when it is of no documented form. */
function clause(text) {
  const t = text.trim()
  const unquote = v => v.replace(/\\(.)/g, '$1')
  let m
  if ((m = /^name\s+contains\s+'((?:\\.|[^'\\])*)'$/.exec(t))) return f => f.name.toLowerCase().includes(unquote(m[1]).toLowerCase())
  if ((m = /^name\s*(!?=)\s*'((?:\\.|[^'\\])*)'$/.exec(t))) return f => (f.name === unquote(m[2])) === (m[1] === '=')
  if ((m = /^fullText\s+contains\s+'((?:\\.|[^'\\])*)'$/.exec(t))) return f => f.name.toLowerCase().includes(unquote(m[1]).toLowerCase())
  if ((m = /^mimeType\s*(!?=)\s*'((?:\\.|[^'\\])*)'$/.exec(t))) return f => (f.mimeType === unquote(m[2])) === (m[1] === '=')
  if ((m = /^mimeType\s+contains\s+'((?:\\.|[^'\\])*)'$/.exec(t))) return f => f.mimeType.includes(unquote(m[1]))
  if ((m = /^trashed\s*(!?=)\s*(true|false)$/.exec(t))) return f => (f.trashed === (m[2] === 'true')) === (m[1] === '=')
  if ((m = /^starred\s*(!?=)\s*(true|false)$/.exec(t))) return f => (false === (m[2] === 'true')) === (m[1] === '=')
  if ((m = /^'((?:\\.|[^'\\])*)'\s+in\s+parents$/.exec(t))) return f => f.parents.includes(unquote(m[1]))
  if ((m = /^(modifiedTime|createdTime)\s*(>=|<=|>|<|=)\s*'((?:\\.|[^'\\])*)'$/.exec(t))) return f => {
    const [a, b] = [new Date(f[m[1]]).getTime(), new Date(unquote(m[3])).getTime()]
    return m[2] === '>' ? a > b : m[2] === '<' ? a < b : m[2] === '>=' ? a >= b : m[2] === '<=' ? a <= b : a === b
  }
  return undefined
}

/**
 * A whole `q`, which the guide builds from clauses joined by `and` and `or`, negated with `not` and
 * grouped in parentheses. Quoted values are masked first, so an `and` inside a term is not mistaken
 * for the keyword. Returns a test, or throws with the part that is of no documented form.
 */
export function query(q) {
  const quoted = []
  const masked = q.replace(/'(?:\\.|[^'\\])*'/g, found => `\u0000${quoted.push(found) - 1}\u0000`)
  const back = text => text.replace(/\u0000(\d+)\u0000/g, (_, i) => quoted[Number(i)])
  let at = 0
  const space = () => { while (at < masked.length && /\s/.test(masked[at])) at++ }
  const keyword = word => {
    space()
    if (masked.slice(at, at + word.length).toLowerCase() !== word) return false
    if (!/^[\s(]/.test(masked.slice(at + word.length) || ' ')) return false
    at += word.length
    return true
  }
  const any = () => {
    let test = all()
    while (keyword('or')) { const right = all(); const left = test; test = f => left(f) || right(f) }
    return test
  }
  const all = () => {
    let test = one()
    while (keyword('and')) { const right = one(); const left = test; test = f => left(f) && right(f) }
    return test
  }
  const one = () => {
    space()
    if (keyword('not')) { const inner = one(); return f => !inner(f) }
    if (masked[at] === '(') {
      at++
      const inner = any()
      space()
      if (masked[at] !== ')') throw new Error(back(masked.slice(at)) || 'a group that is never closed')
      at++
      return inner
    }
    const from = at
    while (at < masked.length && masked[at] !== ')' && !/^\s+(and|or)\s/i.test(masked.slice(at))) at++
    const text = back(masked.slice(from, at)).trim()
    const test = text && clause(text)
    if (!test) throw new Error(text || 'an empty term')
    return test
  }
  const test = any()
  space()
  if (at < masked.length) throw new Error(back(masked.slice(at)))
  return test
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/drive/v3')

export async function start() {
  const all = files()
  const received = []
  const unparsed = []
  const server = createServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath(u.pathname)
      const auth = String(req.headers.authorization ?? '')
      const q = u.searchParams.get('q') ?? ''
      const fields = u.searchParams.get('fields') ?? ''
      const note = { method: req.method, path, q, fields, pageToken: u.searchParams.get('pageToken'), pageSize: u.searchParams.get('pageSize'), authorized: auth === `Bearer ${TOKEN}`, status: 0 }
      received.push(note)
      const send = (status, out) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)) }
      const fail = (status, reason, message, domain = 'global') => send(status, { error: { errors: [{ domain, reason, message }], code: status, message } })
      if (!received.at(-1).authorized) return fail(401, 'authError', 'Invalid Credentials')
      if (req.method !== 'GET') return fail(404, 'notFound', 'File not found.')
      const one = /^\/drive\/v3\/files\/(.+)$/.exec(path)
      if (one) {
        const found = all.find(f => f.id === one[1])
        return found ? send(200, pick(found, fields)) : fail(404, 'notFound', 'File not found.')
      }
      if (path !== '/drive/v3/files') return fail(404, 'notFound', 'File not found.')
      let found = all
      if (q.trim()) {
        let test
        try { test = query(q) } catch (e) { unparsed.push(e.message); return fail(400, 'invalidQuery', `Invalid Value: ${e.message}`) }
        found = found.filter(test)
      }
      const order = u.searchParams.get('orderBy')
      if (order) for (const key of order.split(',').map(s => s.trim()).reverse()) {
        const [name, dir] = key.split(/\s+/)
        found = [...found].sort((a, b) => String(a[name] ?? '').localeCompare(String(b[name] ?? '')) * (dir === 'desc' ? -1 : 1))
      }
      const asked = Number(u.searchParams.get('pageSize'))
      // "The maximum value is 1000; values above 1000 will be coerced to 1000." The unset default is
      // the one the reference gives for a shared drive — at most 100 — which is what this folder is on.
      const size = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 1000) : 100
      const from = u.searchParams.get('pageToken') ? Number(u.searchParams.get('pageToken')) : 0
      if (!Number.isInteger(from) || from < 0 || from > found.length) return fail(400, 'invalid', 'Invalid Value')
      const slice = found.slice(from, from + size)
      const more = from + size < found.length
      // The default field set holds no `nextPageToken`, so paging needs the caller to ask for it.
      const wantsToken = !fields || /(^|,)\s*\*\s*(,|$)/.test(fields) || /nextPageToken/.test(fields)
      send(200, { kind: 'drive#fileList', incompleteSearch: false, ...(more && wantsToken ? { nextPageToken: String(from + size) } : {}), files: slice.map(f => pick(f, fields)) })
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, token: TOKEN, folderId: FOLDER }, received, unparsed,
    reset: () => { received.length = 0; unparsed.length = 0 },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Google Drive received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Drive without the token as `Authorization: Bearer …`'] : []),
      ...(unparsed.length ? [`Drive refused a search the app sent, because \`q\` is not of the documented syntax: ${unparsed[0]}`] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}

/** The file as `fields` asks for it, or the method's default set when it asks for nothing. */
function pick(file, fields) {
  const inner = /files\s*\(([^)]*)\)/.exec(fields)
  const names = inner ? inner[1].split(',').map(s => s.trim().split('/')[0]).filter(Boolean)
    : fields ? fields.split(',').map(s => s.trim()).filter(n => n !== 'nextPageToken' && !n.startsWith('files')) : []
  const keep = names.length ? names : DEFAULT_FIELDS
  if (keep.includes('*')) return file
  return Object.fromEntries(Object.entries(file).filter(([k]) => keep.includes(k)))
}
