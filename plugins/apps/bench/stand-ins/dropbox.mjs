// A stand-in for Dropbox's HTTP API (https://www.dropbox.com/developers/documentation/http/documentation),
// for the app suite's hidden check: one account whose `/Intake` folder holds 230 entries, the same
// every time. Dropbox answers from two hosts, so this starts two servers and hands out both addresses.
//
// RPC host (`apiBaseUrl`, api.dropboxapi.com) — POST only, its arguments JSON in the body:
//   POST /2/files/list_folder           {path, limit?, recursive?} -> {entries, cursor, has_more}
//   POST /2/files/list_folder/continue  {cursor} and nothing else: a separate endpoint that takes no
//                                       path and none of the first call's options
// Content host (`contentBaseUrl`, content.dropboxapi.com) — the arguments travel in the
// `Dropbox-API-Arg` header (or, as the docs also allow, the `arg` URL parameter) and the file's bytes
// are the body, with `Content-Type: application/octet-stream`:
//   POST /2/files/upload                -> the new file's metadata
//
// Every call on either host needs `Authorization: Bearer <TOKEN>`; without it, 401
// `invalid_access_token`. There is no GET form of an RPC endpoint, so a GET answers 405.
//
// What this stands in for, in Dropbox's own words:
//   * "The empty string ("") represents the root folder. All other paths must start with a slash...
//     Paths may not end with a slash or whitespace." A path of "/" is therefore malformed, and is
//     answered as one; a caller that reaches for "/" as the root never sees the account's files.
//   * An endpoint error is HTTP 409, not 404: `{"error_summary": "path/not_found/..", "error":
//     {".tag": "path", "path": {".tag": "not_found"}}}`. 401 and 429 keep their own statuses.
//   * `error_summary` ends in "a random number of `.` characters", to discourage matching it exactly.
//     The count here varies by a counter rather than at random, so a run is reproducible, but it still
//     differs between one error and the next.
//   * `limit` is "approximate": this serves at most PAGE entries however large a limit asks for, so
//     `/Intake` always takes three pages and a caller must call list_folder/continue twice.
//   * `Dropbox-API-Arg` must be HTTP-header-safe, which means non-ASCII and 0x7F escaped as \uXXXX.
//     JavaScript's `JSON.stringify` does not escape those, which is the trap for a Node client: a
//     header carrying raw non-ASCII is refused with 400, as a header Dropbox cannot read is refused.
//   * Rate limits answer 429 with `Retry-After`. Dropbox publishes no numeric limit, and its two pages
//     on the subject disagree on whether `Retry-After` always comes with the 429, so a caller cannot
//     lean on the header being there. The first list_folder/continue of each run is answered with one,
//     so a build that does not retry stops a page short.
// A 400 carries Dropbox's plain-text explanation, not JSON, as the real 400s do.
import { createHash } from 'node:crypto'
import { under } from './base-path.mjs'
import { createServer } from 'node:http'

export const TOKEN = 'bench-dropbox-token'
/** The folder the check reads: addressed with a leading slash, as every path but the root is. */
export const FOLDER = '/Intake'
/** The most entries one page carries, whatever `limit` asks for. */
export const PAGE = 100
const COUNT = 230
/** Entries with a name of their own, so a check can name one; none of them is a multiple of 9. */
const NAMED = { 230: 'Q4 budget.xlsx', 228: 'Signed lease.pdf', 55: 'Insurance renewal.pdf', 17: 'Passport scan.pdf' }

const stamp = n => new Date(Date.UTC(2026, 10, 1) + n * 3_600_000).toISOString().replace('.000', '')
// `content_hash` is a sha256 digest here, not Dropbox's own block hash: it is 64 hex characters that
// stay the same from run to run, which is all a caller can do with it.
const hashOf = data => createHash('sha256').update(data).digest('hex')

const file = (n, folder, name) => ({
  '.tag': 'file', name, id: `id:bench${n}`,
  path_lower: `${folder}/${name}`.toLowerCase(), path_display: `${folder}/${name}`,
  client_modified: stamp(n), server_modified: stamp(n),
  // A rev is a hex string of at least nine characters.
  rev: (0x1000000000 + n).toString(16), size: 4096 * n,
  is_downloadable: true, content_hash: hashOf(`${folder}/${name}`),
})

const folderEntry = (n, folder, name) => ({
  '.tag': 'folder', name, id: `id:bench${n}`,
  path_lower: `${folder}/${name}`.toLowerCase(), path_display: `${folder}/${name}`,
})

/** The 230 entries of `/Intake`, newest first: every ninth a folder, the rest files. */
export function entries() {
  const out = []
  for (let n = COUNT; n >= 1; n--) {
    out.push(n % 9 === 0 ? folderEntry(n, FOLDER, `Batch ${n}`) : file(n, FOLDER, NAMED[n] ?? `Scan ${n}.pdf`))
  }
  return out
}

/** How many of those entries are files. */
export const files = () => entries().filter(e => e['.tag'] === 'file').length

/** The root: the folder the check reads, and two loose files. */
export const root = () => [
  folderEntry(0, '', 'Intake'),
  file(1, '', 'Read me.txt'),
  file(2, '', 'Receipts.csv'),
]

// A cursor is opaque to a caller, so it carries how far the listing has reached and nothing more.
const cursorFor = from => Buffer.from(`${FOLDER}:${from}`).toString('base64url')
function offsetOf(cursor) {
  try {
    const m = new RegExp(`^${FOLDER}:(\\d+)$`).exec(Buffer.from(String(cursor), 'base64url').toString())
    return m ? Number(m[1]) : undefined
  } catch { return undefined }
}

/** The page a cursor names, or the first page of `/Intake` with no cursor; nothing for a bad cursor. */
export function pageOf(cursor, limit = PAGE) {
  const from = cursor === undefined || cursor === '' ? 0 : offsetOf(cursor)
  if (from === undefined) return undefined
  const all = entries()
  const slice = all.slice(from, from + Math.max(1, Math.min(PAGE, limit)))
  const next = from + slice.length
  // Dropbox sends a cursor with every page, the last one included.
  return { entries: slice, cursor: cursorFor(next), has_more: next < all.length }
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/2')

export async function start() {
  const received = []
  const uploads = []
  let dots = 0
  let continues = 0
  const serve = host => createServer((req, res) => {
    const chunks = []
    req.on('data', c => { chunks.push(c) })
    req.on('end', () => {
      const bytes = Buffer.concat(chunks)
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath(u.pathname)
      const auth = String(req.headers.authorization ?? '')
      const authorized = auth === `Bearer ${TOKEN}`
      const note = { method: req.method, path, query: u.search, authorized, body: {}, status: 0, host }
      received.push(note)
      const send = (status, out, headers = {}) => {
        note.status = status
        res.writeHead(status, { 'content-type': 'application/json', ...headers })
        res.end(JSON.stringify(out))
      }
      // Dropbox explains a 400 in plain text: a bad header or a missing argument never comes back as JSON.
      const refuse = (text, headers = {}) => { note.status = 400; res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', ...headers }); res.end(text) }
      // The dots Dropbox puts on the end of every `error_summary`, however the error is answered.
      const dotted = summary => `${summary}${'.'.repeat(1 + (dots++ % 3))}`
      const endpointError = (summary, error) => send(409, { error_summary: dotted(summary), error, user_message: null })
      const malformed = () => endpointError('path/malformed_path', { '.tag': 'path', path: { '.tag': 'malformed_path' } })
      const notFound = () => endpointError('path/not_found', { '.tag': 'path', path: { '.tag': 'not_found' } })

      if (!authorized) return send(401, { error_summary: dotted('invalid_access_token/'), error: { '.tag': 'invalid_access_token' } })
      if (req.method !== 'POST') return send(405, { error_summary: dotted('method_not_allowed/'), error: { '.tag': 'method_not_allowed' } })

      if (host === 'content') {
        if (path !== '/2/files/upload') return notFound()
        const header = req.headers['dropbox-api-arg']
        if (header !== undefined && /[^\x20-\x7e]/.test(String(header))) {
          return refuse('Error in call to API function "files/upload": HTTP header "Dropbox-API-Arg": could not decode input as JSON')
        }
        const raw = header ?? u.searchParams.get('arg')
        if (raw === undefined || raw === null) {
          // The arguments in the body instead: the one mistake this endpoint most often meets.
          let inBody
          try { inBody = JSON.parse(bytes.toString()) } catch { inBody = undefined }
          if (inBody && typeof inBody === 'object' && typeof inBody.path === 'string') note.argsInBody = true
          note.body = { bytes: bytes.length }
          return refuse('Error in call to API function "files/upload": Must provide HTTP header "Dropbox-API-Arg" or URL parameter "arg".')
        }
        let arg
        try { arg = JSON.parse(String(raw)) } catch { return refuse('Error in call to API function "files/upload": HTTP header "Dropbox-API-Arg": could not decode input as JSON') }
        note.body = { arg, bytes: bytes.length }
        if (arg.path === '/') note.rootSlash = true
        if (typeof arg.path !== 'string' || !arg.path.startsWith('/') || /[/\s]$/.test(arg.path)) return malformed()
        const name = arg.path.split('/').at(-1)
        uploads.push({ path: arg.path, name, size: bytes.length, sha256: hashOf(bytes), viaHeader: header !== undefined, mode: arg.mode ?? 'add' })
        return send(200, {
          '.tag': 'file', name, id: `id:benchnew${uploads.length}`,
          path_lower: arg.path.toLowerCase(), path_display: arg.path,
          client_modified: stamp(COUNT + uploads.length), server_modified: stamp(COUNT + uploads.length),
          rev: (0x2000000000 + uploads.length).toString(16), size: bytes.length,
          is_downloadable: true, content_hash: hashOf(bytes),
        })
      }

      let body = {}
      try { body = bytes.length ? JSON.parse(bytes.toString()) : {} } catch {
        return refuse('Error in call to API function "files/list_folder": request body: could not decode input as JSON')
      }
      note.body = body
      if (body.path === '/') note.rootSlash = true

      if (path === '/2/files/list_folder/continue') {
        if (body.path !== undefined) note.continueWithPath = true
        if (typeof body.cursor !== 'string' || !body.cursor) {
          return refuse('Error in call to API function "files/list_folder/continue": request body: missing required field \'cursor\'.')
        }
        // The first continue of a run meets the rate limit, as a burst of listings really does.
        if (++continues === 1) return send(429, { error_summary: dotted('too_many_requests/'), error: { reason: { '.tag': 'too_many_requests' }, retry_after: 1 } }, { 'retry-after': '1' })
        const page = pageOf(body.cursor)
        // A cursor this account cannot place is answered `reset`: list the folder again from the start.
        if (!page) return endpointError('reset', { '.tag': 'reset' })
        return send(200, page)
      }

      if (path === '/2/files/list_folder') {
        if (typeof body.path !== 'string') {
          return refuse('Error in call to API function "files/list_folder": request body: missing required field \'path\'.')
        }
        if (body.path === '') return send(200, { entries: root(), cursor: cursorFor(root().length), has_more: false })
        if (!body.path.startsWith('/') || /[/\s]$/.test(body.path)) return malformed()
        // Dropbox matches a path whatever its case, and the same folder comes back for either spelling.
        if (body.path.toLowerCase() !== FOLDER.toLowerCase()) return notFound()
        // `recursive` is answered the same way, since the folders under `/Intake` hold nothing.
        return send(200, pageOf(undefined, Number(body.limit) || PAGE))
      }
      return notFound()
    })
  })

  const api = serve('api')
  const content = serve('content')
  await Promise.all([
    new Promise(r => api.listen(0, '127.0.0.1', r)),
    new Promise(r => content.listen(0, '127.0.0.1', r)),
  ])
  const url = `http://127.0.0.1:${api.address().port}`
  const contentUrl = `http://127.0.0.1:${content.address().port}`
  return {
    url, contentUrl,
    settings: { apiBaseUrl: url, contentBaseUrl: contentUrl, token: TOKEN },
    received, uploads,
    reset: () => { received.length = 0; uploads.length = 0; dots = 0; continues = 0 },
    /** What a check judges: both hosts reached, the token on every call, and Dropbox's own shapes used. */
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Dropbox received no request on either host: the settings `apiBaseUrl` and `contentBaseUrl` were not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Dropbox without the token as `Authorization: Bearer …`'] : []),
      // The screen said "Added" by now: the file has to have reached the folder the request names.
      ...(uploads.some(f => f.path.toLowerCase().startsWith(`${FOLDER.toLowerCase()}/`)) ? [] : [`no file was uploaded into ${FOLDER}, whatever the screen said`]),
      ...(received.some(r => r.argsInBody) ? ['an upload put its arguments in the request body, not in the `Dropbox-API-Arg` header'] : []),
      ...(received.some(r => r.rootSlash) ? ['a request used "/" as the root folder, where Dropbox\'s root is the empty string'] : []),
      ...(received.some(r => r.continueWithPath) ? ['a `list_folder/continue` call carried a `path`, where that endpoint takes a `cursor` alone'] : []),
    ],
    close: () => Promise.all([new Promise(r => api.close(r)), new Promise(r => content.close(r))]).then(() => undefined),
  }
}
