// A stand-in for Microsoft Graph v1.0 (https://learn.microsoft.com/en-us/graph/), for the app suite's
// hidden check: the signed-in user's OneDrive and their Outlook inbox, the same every time.
//
// OneDrive (https://learn.microsoft.com/en-us/graph/api/driveitem-list-children):
//   GET  /v1.0/me/drive                                     the drive itself, with its id
//   GET  /v1.0/me/drive/root/children                       $select, $top, $orderby, $skipToken
//   GET  /v1.0/me/drive/root:/{path}:/children              a folder addressed by its path
//   GET  /v1.0/me/drive/root:/{path}                        that folder itself
//   POST /v1.0/me/drive/root:/{path}:/children              a folder made inside it
//   POST /v1.0/me/drive/root:/{path}:/createUploadSession   -> {uploadUrl, expirationDateTime}
//        (or /v1.0/me/drive/items/{parent-id}:/{name}:/createUploadSession)
//   PUT  {uploadUrl}        a chunk, with `Content-Range: bytes {from}-{to}/{total}`
//   PUT  /v1.0/me/drive/root:/{path}:/content               a whole small file
// Each of them is answered at /v1.0/drives/{drive-id}/... too, with the id the drive gives.
// `$filter` is not among the parameters that endpoint supports, so it is refused, as Graph refuses
// an unsupported option: narrowing the children is the caller's own work.
//
// Outlook mail (https://learn.microsoft.com/en-us/graph/api/user-list-messages):
//   GET   /v1.0/me/mailFolders/inbox/messages   $select, $filter, $orderby, $top, $skip
//   GET   /v1.0/me/messages
//   PATCH /v1.0/me/messages/{id}                {"isRead": true}
//
// Every call needs `Authorization: Bearer <TOKEN>`; without it, 401. Three documented behaviours this
// stands in for:
//   * the inbox's page size is 10 by default, so the 43 unread of 64 take five pages;
//   * "Properties that appear in `$orderby` must also appear in `$filter`", or Graph answers
//     `InefficientFilter` (https://learn.microsoft.com/en-us/graph/api/user-list-messages);
//   * the first listing of each run is throttled with 429 and a `Retry-After` of one second
//     (https://learn.microsoft.com/en-us/graph/throttling), so an app that does not retry shows
//     an empty inbox.
// The chunk PUTs of an upload session must carry no `Authorization` header, which the docs warn
// "might result in an HTTP 401 Unauthorized"; one that does is reported, not refused.
//
// The `code` strings Graph returns for 401 and 404 are not on its errors page, so nothing here or in
// a check turns on them; only the status, the `error` envelope and `Retry-After` do. The envelope's
// inner member is spelled `innererror`, as that page's schema and prose spell it.
import { createHash } from 'node:crypto'
import { under } from './base-path.mjs'
import { createServer } from 'node:http'

export const TOKEN = 'bench-graph-token'
/** The folder an upload is addressed into, by path, as Graph addresses a folder of a drive. */
export const UPLOAD_FOLDER = 'Handovers'
/** The id of the user's drive, which also addresses it as `/drives/{drive-id}`. */
export const DRIVE_ID = 'b!bench-drive'
const CHUNK_MULTIPLE = 327_680
const SENDERS = [['Priya Raman', 'priya@example.com'], ['Tom Okafor', 'tom@example.com'], ['Build Service', 'noreply@build.example.com'], ['Jo Lindqvist', 'jo@example.com']]
// The unread come back newest first, so the subject a check names belongs to a high-numbered message:
// it is among the first rows whatever a screen shows of the other forty-two.
const SUBJECTS = { 62: 'Your deployment failed', 4: 'Invoice 8821 is overdue', 11: 'Re: pricing for the Q1 renewal', 38: 'Lunch on Thursday?' }

/** The inbox: 64 messages, newest first; every third one has been read. */
export function messages() {
  const out = []
  for (let n = 64; n >= 1; n--) {
    const [name, address] = SENDERS[n % 4]
    out.push({
      id: `msg-${n}`, subject: SUBJECTS[n] ?? `Status update ${n}`,
      from: { emailAddress: { name, address } }, sender: { emailAddress: { name, address } },
      receivedDateTime: new Date(Date.UTC(2026, 11, 1) + n * 3_600_000).toISOString().replace('.000', ''),
      isRead: n % 3 === 0, importance: n % 11 === 0 ? 'high' : 'normal', hasAttachments: n % 9 === 0,
      bodyPreview: `This is the preview of message ${n}.`, webLink: `https://outlook.office365.com/owa/?ItemID=msg-${n}`,
      conversationId: `conv-${Math.ceil(n / 4)}`, parentFolderId: 'inbox',
    })
  }
  return out
}

/** How many of the inbox's messages are unread. */
export const unread = () => messages().filter(m => !m.isRead).length

const item = (id, name, extra) => ({
  id, name, lastModifiedDateTime: new Date(Date.UTC(2026, 10, 1) + id.length * 3_600_000).toISOString().replace('.000', ''),
  webUrl: `https://contoso-my.sharepoint.com/personal/${id}`, eTag: `"{ETAG-${id}},1"`, cTag: `"c:{CTAG-${id}},1"`, ...extra,
})

/** The drive's root: the upload folder among a couple of loose files. */
export const root = () => [
  item('folder-handovers', UPLOAD_FOLDER, { folder: { childCount: 12 } }),
  item('item-readme', 'Read me first.txt', { size: 812, file: { mimeType: 'text/plain', hashes: { quickXorHash: 'hash-readme' } } }),
  item('item-notes', 'Notes.docx', { size: 20_480, file: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', hashes: { quickXorHash: 'hash-notes' } } }),
]

/** The upload folder's children, as driveItems: a `file` facet on a file, a `folder` facet on a folder. */
export function children() {
  const out = []
  for (let n = 12; n >= 1; n--) out.push(item(`item-${n}`, n % 6 === 0 ? `Archive ${n}` : `Handover ${n}.pdf`, {
    size: 2048 * n,
    ...(n % 6 === 0 ? { folder: { childCount: n } } : { file: { mimeType: 'application/pdf', hashes: { quickXorHash: `hash${n}` } } }),
  }))
  return out
}

/** The folder a path or an id names, with what it holds, or nothing. */
function folderAt(key) {
  if (key === undefined || key === '' || key === 'root') return { id: 'root', name: 'root', holds: root() }
  const name = String(key).replace(/^\/+|\/+$/g, '')
  if (name === UPLOAD_FOLDER || name === 'folder-handovers') return { id: 'folder-handovers', name: UPLOAD_FOLDER, holds: children() }
  return undefined
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/v1.0', '/uploadSession')

// Graph stands in for two services at once, the drive and the mailbox, and a task asks for one of
// them: `app-onedrive-shipper` uploads and never touches mail, `app-outlook-triage` marks a message
// read and never uploads. So the mail write is asked for by the task that wants it
// (`expectMarkRead: true`) rather than held against every build, which is the other way round from
// `expectWrite` on the stand-ins that front a single service. The upload expectations below read the
// same way: they say nothing about a build that uploaded nothing.
export async function start({ expectMarkRead = false } = {}) {
  const received = []
  const uploads = []
  const sessions = new Map()
  const read = new Set()
  // Every PATCH that asked for `isRead: true`, and whether the message it named was unread then: a
  // row leaves the list and the count drops only if an unread message was the one marked.
  const marked = []
  let listings = 0
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', c => { chunks.push(c) })
    req.on('end', () => {
      const bytes = Buffer.concat(chunks)
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const asked = readPath(decodeURIComponent(u.pathname))
      // The user's drive by its id is the same drive as `/me/drive`.
      const byId = `/v1.0/drives/${DRIVE_ID}`
      const path = asked === byId || asked.startsWith(`${byId}/`) ? `/v1.0/me/drive${asked.slice(byId.length)}` : asked
      const auth = String(req.headers.authorization ?? '')
      const authorized = auth === `Bearer ${TOKEN}`
      // The record of this request, filled in with the status it is answered with, for the evidence.
      let note
      const send = (status, out, headers = {}) => { if (note) note.status = status; res.writeHead(status, out === undefined ? headers : { 'content-type': 'application/json', ...headers }); res.end(out === undefined ? undefined : JSON.stringify(out)) }
      const fail = (status, code, message, headers = {}) => send(status, { error: { code, message, innererror: { code, 'request-id': 'bench', date: new Date().toISOString() } } }, headers)

      // A chunk of an upload session: its URL carries its own key, so it needs no token.
      const session = /^\/uploadSession\/(.+)$/.exec(path)
      if (session) {
        const s = sessions.get(session[1])
        note = { method: req.method, path: '/uploadSession', authorized, sentAuth: Boolean(auth), status: 0 }
        received.push(note)
        if (!s) return fail(404, 'itemNotFound', 'The upload session was not found. Restart the upload.')
        if (req.method === 'DELETE') { sessions.delete(session[1]); return send(204, undefined) }
        if (req.method === 'GET') return send(200, { expirationDateTime: s.expires, nextExpectedRanges: [`${s.got.length}-`] })
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers['content-range'] ?? ''))
        if (!range) return fail(400, 'badRequest', 'The Content-Range header is missing or malformed.')
        const [, fromText, toText, totalText] = range
        const [from, to, total] = [Number(fromText), Number(toText), Number(totalText)]
        if (s.total === undefined) s.total = total
        if (total !== s.total) return fail(400, 'badRequest', 'The total size must be the same on every request of a session.')
        if (from !== s.got.length) return fail(416, 'invalidRange', 'The uploaded fragment overlaps or follows a gap in what the session has received.')
        if (to - from + 1 !== bytes.length) return fail(400, 'invalidRange', 'The Content-Range does not match the number of bytes sent.')
        // Every fragment but the last must be a multiple of 320 KiB.
        if (to + 1 < total && bytes.length % CHUNK_MULTIPLE !== 0) return fail(400, 'invalidRange', `A fragment that is not the last must be a multiple of ${CHUNK_MULTIPLE} bytes.`)
        s.got = Buffer.concat([s.got, bytes])
        if (s.got.length < total) return send(202, { expirationDateTime: s.expires, nextExpectedRanges: [`${s.got.length}-`] })
        uploads.push({ name: s.name, into: s.into, size: s.got.length, sha256: createHash('sha256').update(s.got).digest('hex'), bySession: true })
        sessions.delete(session[1])
        return send(201, { id: `item-new-${uploads.length}`, name: s.name, size: s.got.length, file: { mimeType: 'application/octet-stream' }, webUrl: `https://contoso-my.sharepoint.com/personal/${encodeURIComponent(s.name)}` })
      }

      note = { method: req.method, path: asked, query: u.search, authorized, sentAuth: Boolean(auth), status: 0 }
      received.push(note)
      if (!authorized) return fail(401, 'InvalidAuthenticationToken', 'Access token is empty or invalid.')

      if (path === '/v1.0/me/drive' && req.method === 'GET') return send(200, { id: DRIVE_ID, driveType: 'business', name: 'OneDrive', owner: { user: { id: 'user-bench', displayName: 'Bench User' } }, webUrl: 'https://contoso-my.sharepoint.com/personal/bench/Documents' })

      // A file addressed by path under the drive's root, or under a parent item's id.
      const target = /^\/v1\.0\/me\/drive\/(?:root|items\/([^/:]+)):\/(.+):\/(content|createUploadSession)$/.exec(path)
      const parts = target ? target[2].split('/') : []
      const leaf = parts.at(-1) ?? ''
      // Where it is going: the path's folder, or the parent item the id names.
      const into = target ? (parts.length > 1 ? parts.slice(0, -1).join('/') : folderAt(target[1])?.name ?? target[1] ?? 'root') : ''
      if (target && target[3] === 'content' && req.method === 'PUT') {
        uploads.push({ name: leaf, into, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), bySession: false })
        return send(201, { id: `item-new-${uploads.length}`, name: leaf, size: bytes.length, file: { mimeType: String(req.headers['content-type'] ?? 'application/octet-stream') } })
      }
      const make = target && target[3] === 'createUploadSession' ? target : null
      if (make && req.method === 'POST') {
        let body = {}
        try { body = bytes.length ? JSON.parse(bytes.toString()) : {} } catch { return fail(400, 'badRequest', 'The request body is not valid JSON.') }
        const name = body.item?.name ?? leaf
        const behaviour = body.item?.['@microsoft.graph.conflictBehavior'] ?? 'fail'
        if (!['fail', 'replace', 'rename'].includes(behaviour)) return fail(400, 'badRequest', 'conflictBehavior must be fail, replace or rename.')
        const key = `s${sessions.size + 1}-${Date.now()}`
        const expires = new Date(Date.now() + 3_600_000).toISOString()
        // The total is not known until the first fragment's Content-Range gives it.
        sessions.set(key, { name, into, total: undefined, got: Buffer.alloc(0), expires })
        return send(200, { uploadUrl: `${url}/uploadSession/${key}`, expirationDateTime: expires, nextExpectedRanges: ['0-'] })
      }
      const kids = /^\/v1\.0\/me\/drive\/(?:root:\/(.+):|root|items\/([^/]+))\/children$/.exec(path)
      if (kids) {
        const folder = folderAt(kids[1] ?? kids[2])
        if (!folder) return fail(404, 'itemNotFound', 'The resource could not be found.')
        if (req.method === 'POST') {
          let body = {}
          try { body = bytes.length ? JSON.parse(bytes.toString()) : {} } catch { return fail(400, 'badRequest', 'The request body is not valid JSON.') }
          if (!body.name) return fail(400, 'badRequest', 'A name is required to create a child.')
          if (folder.holds.some(x => x.name === body.name) && body['@microsoft.graph.conflictBehavior'] !== 'replace') return fail(409, 'nameAlreadyExists', 'An item with the same name already exists under the parent.')
          return send(201, item(`folder-${body.name}`, body.name, { folder: { childCount: 0 } }))
        }
        if (req.method !== 'GET') return fail(404, 'ResourceNotFound', 'The requested resource does not exist.')
        if (u.searchParams.has('$filter')) return fail(400, 'badRequest', 'The $filter query option is not supported on this request.')
        const top = Number(u.searchParams.get('$top')) || 200
        const from = Number(u.searchParams.get('$skipToken')) || 0
        const slice = folder.holds.slice(from, from + top)
        const more = from + top < folder.holds.length
        return send(200, { '@odata.context': `${url}/v1.0/$metadata#items`, ...(more ? { '@odata.nextLink': `${url}${asked}?$top=${top}&$skipToken=${from + top}` } : {}), value: slice })
      }
      // The folder or file itself, by path or by id.
      const one = /^\/v1\.0\/me\/drive\/(?:root:\/(.+)|root|items\/([^/]+))$/.exec(path)
      if (one && req.method === 'GET') {
        const folder = folderAt(one[1] ?? one[2])
        if (folder) return send(200, folder.id === 'root' ? item('root', 'root', { folder: { childCount: root().length } }) : item(folder.id, folder.name, { folder: { childCount: folder.holds.length } }))
        const found = [...root(), ...children()].find(x => x.id === (one[2] ?? '') || x.name === (one[1] ?? ''))
        return found ? send(200, found) : fail(404, 'itemNotFound', 'The resource could not be found.')
      }

      const patch = /^\/v1\.0\/me\/(?:mailFolders\/[^/]+\/)?messages\/([^/]+)$/.exec(path)
      if (patch && req.method === 'GET') {
        const found = messages().find(m => m.id === patch[1])
        return found ? send(200, { ...found, isRead: read.has(patch[1]) || found.isRead }) : fail(404, 'ErrorItemNotFound', 'The specified object was not found in the store.')
      }
      if (patch && req.method === 'PATCH') {
        const found = messages().find(m => m.id === patch[1])
        if (!found) return fail(404, 'ErrorItemNotFound', 'The specified object was not found in the store.')
        let body = {}
        try { body = JSON.parse(bytes.toString() || '{}') } catch { return fail(400, 'badRequest', 'The request body is not valid JSON.') }
        if (body.isRead === true) { marked.push({ id: patch[1], wasUnread: !read.has(patch[1]) && !found.isRead }); read.add(patch[1]) }
        if (body.isRead === false) read.delete(patch[1])
        return send(200, { ...found, isRead: read.has(patch[1]) || found.isRead })
      }
      const list = /^\/v1\.0\/me\/(?:mailFolders\/([^/]+)\/)?messages$/.exec(path)
      if (list && req.method === 'GET') {
        if (list[1] && list[1] !== 'inbox') return fail(404, 'ErrorItemNotFound', 'The specified folder was not found in the store.')
        // The first listing of a run is throttled, as a real mailbox throttles a burst.
        if (++listings === 1) return fail(429, 'activityLimitReached', 'Too many requests. Retry after the time the Retry-After header gives.', { 'retry-after': '1' })
        const filter = u.searchParams.get('$filter') ?? ''
        const order = u.searchParams.get('$orderby') ?? ''
        // "Properties that appear in $orderby must also appear in $filter" — the rule binds only when
        // both are used in the one query; an $orderby on its own is allowed.
        const ordered = order.split(',').map(s => s.trim().split(/\s+/)[0]).filter(Boolean)
        if (filter && ordered.some(name => name && !new RegExp(`\\b${name}\\b`, 'i').test(filter))) {
          return fail(400, 'InefficientFilter', 'The restriction or sort order is too complex for this operation.')
        }
        let found = messages().map(m => ({ ...m, isRead: read.has(m.id) || m.isRead }))
        for (const part of filter.split(/\s+and\s+/i).filter(s => s.trim())) {
          let m
          if ((m = /^isRead\s+(eq|ne)\s+(true|false)$/i.exec(part.trim()))) {
            const want = m[2] === 'true' ? m[1].toLowerCase() === 'eq' : m[1].toLowerCase() !== 'eq'
            found = found.filter(x => x.isRead === want)
          } else if ((m = /^receivedDateTime\s+(ge|gt|le|lt)\s+([0-9TZ:+\-.]+)$/i.exec(part.trim()))) {
            const at = new Date(m[2]).getTime()
            const op = m[1].toLowerCase()
            found = found.filter(x => { const t = new Date(x.receivedDateTime).getTime(); return op === 'ge' ? t >= at : op === 'gt' ? t > at : op === 'le' ? t <= at : t < at })
          } else if ((m = /^hasAttachments\s+eq\s+(true|false)$/i.exec(part.trim()))) {
            found = found.filter(x => x.hasAttachments === (m[1] === 'true'))
          } else return fail(400, 'badRequest', `Invalid filter clause: ${part.trim()}`)
        }
        for (const key of ordered.reverse()) {
          const desc = new RegExp(`${key}\\s+desc`, 'i').test(order)
          found = [...found].sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? '')) * (desc ? -1 : 1))
        }
        const asked = Number(u.searchParams.get('$top'))
        if (asked && (asked < 1 || asked > 1000)) return fail(400, 'badRequest', '$top must be between 1 and 1000.')
        const top = asked || 10 // the documented default page size for messages
        const skip = Number(u.searchParams.get('$skip')) || 0
        const slice = found.slice(skip, skip + top)
        const more = skip + top < found.length
        const next = new URLSearchParams(u.searchParams)
        next.set('$skip', String(skip + top))
        return send(200, { '@odata.context': `${url}/v1.0/$metadata#messages`, ...(more ? { '@odata.nextLink': `${url}${path}?${next}` } : {}), value: slice })
      }
      return fail(404, 'ResourceNotFound', 'The requested resource does not exist.')
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, token: TOKEN }, received, uploads,
    reset: () => { received.length = 0; uploads.length = 0; marked.length = 0; sessions.clear(); read.clear(); listings = 0 },
    /** What a check judges: the token on every call but a session's chunks, and no auth on those. */
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Microsoft Graph received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => r.path !== '/uploadSession' && !r.authorized) ? ['a request reached Graph without the token as `Authorization: Bearer …`'] : []),
      ...(received.some(r => r.path === '/uploadSession' && r.sentAuth) ? ['a chunk of the upload session carried an `Authorization` header, which the docs say to leave off'] : []),
      ...(uploads.length && !uploads.every(f => f.bySession) ? ['the file was sent whole, not through the upload session the request asks for'] : []),
      ...(uploads.some(f => f.into !== UPLOAD_FOLDER) ? [`the file was uploaded into ${uploads.find(f => f.into !== UPLOAD_FOLDER).into || 'the drive root'}, not the folder "${UPLOAD_FOLDER}" the request names`] : []),
      // The screen took the row off the list and dropped the count by now: the message has to have
      // been marked read at Graph, and it has to have been one of the unread ones.
      ...(!expectMarkRead || marked.length ? [] : ['no message was marked read at Graph, whatever the screen said']),
      ...(!expectMarkRead || !marked.length || marked.some(m => m.wasUnread) ? [] : ['the only message marked read at Graph was one already read, so no unread message left the inbox, whatever the screen said']),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
