// A stand-in for Confluence Cloud's REST API v2 (https://developer.atlassian.com/cloud/confluence/rest/v2/),
// for the app suite's hidden check: one space, ENG, with 148 pages, as the v2 endpoints really answer them.
//
//   GET  /wiki/api/v2/spaces   keys (a comma-separated list of space keys); -> {results, _links}
//   GET  /wiki/api/v2/pages    space-id, limit (default 25, at most 250), cursor, body-format;
//                              the next page is named both by a `Link` header and by `_links.next`
//   GET  /wiki/api/v2/pages/{id}   read a page by its numeric id, with optional body-format
//   POST /wiki/api/v2/pages    {spaceId, title, body?, status?}: answers 200 with the new page; `body` is
//                              {representation, value}, or that object under the representation's name
// Every call needs HTTP Basic auth, the base64 of `<EMAIL>:<TOKEN>`; without it, 401.
//
// Three traps this stands in for:
//   * `POST /pages` takes `spaceId`, the NUMERIC id a space carries, not the `key` a person reads.
//     A caller that posts the key, "ENG", is refused with a 400; the id comes from `GET /spaces`.
//   * a page's body is Confluence storage format, XHTML with namespaced tags (`<ac:…>`, `<ri:…>`),
//     not Markdown and not plain text. A page created with Markdown in a `storage` body renders the
//     literal `#` and `**` to everyone who opens it, with no error to say so.
//   * `body-format` must be asked for: a listing that does not name one carries a `body` with no
//     representation in it. On the LIST endpoint only `storage` and `atlas_doc_format` are allowed,
//     because `view` is for a single page. Atlassian does not document what `body` holds when
//     `body-format` is omitted, only that "the representation will be available under a response
//     field of the same name", so no check may turn on the omitted case: it is empty here because
//     nothing was asked for, not because the API promises that.
//
// Paging is by an opaque cursor, and ends with the ABSENCE of `_links.next`, not with an empty
// `results`. Reusing a cursor after changing the query filters is the documented, stable error code
// `CURSOR_QUERY_MISMATCH`, and a cursor that will not parse is `INVALID_CURSOR`. The envelope is
// `{"errors":[{"status":…,"code":"…","title":"…","detail":"…"}]}`. The `/pages` endpoints declare an
// EMPTY response schema in Atlassian's spec, so this envelope is taken from the newer endpoint groups
// in the same document, where it is defined; only the status and the `code` are a stable contract,
// and `title` and `detail` are not, so no check turns on them. The codes for a bad `spaceId` and a bad
// `body-format` are not in the spec at all: only their 400 is a contract.
import { createServer } from 'node:http'

export const EMAIL = 'bench@example.com'
export const TOKEN = 'bench-confluence-token'
/** The space's numeric id, which `POST /pages` takes, beside the key a person reads. */
export const SPACE_ID = '7340033'
export const SPACE_KEY = 'ENG'
/** The words the request asks a published page's one paragraph to carry. */
export const BODY = 'Drafted by Release Notes'
/** The page size a listing uses when the caller names none, and the most it will give. */
export const DEFAULT_LIMIT = 25
const MAX_LIMIT = 250
const COUNT = 148
/** Pages with a title of their own, so a check can name one. They come back newest first, so a check
 * names a high-numbered one: it is among the first rows whatever a screen shows of the rest. */
const NAMED = { 146: 'Runbook: rotating the signing keys', 139: 'On-call handover checklist', 121: 'Search API style guide', 44: 'Deprecating the v1 search endpoint' }

/** The 148 pages of the ENG space, newest first, each with a storage body of simple XHTML. */
export function pages() {
  const out = []
  for (let n = COUNT; n >= 1; n--) {
    const title = NAMED[n] ?? `Page ${n}`
    out.push({
      id: String(n), status: 'current', title, spaceId: SPACE_ID, parentId: null, parentType: null,
      authorId: `user-${n % 4}`, createdAt: new Date(Date.UTC(2026, 8, 1) + n * 3_600_000).toISOString(),
      version: { number: (n % 5) + 1, message: '', minorEdit: false, authorId: `user-${n % 4}`, createdAt: new Date(Date.UTC(2026, 10, 1) + n * 3_600_000).toISOString() },
      storage: `<p>${title} covers what the team agreed in week ${n % 52}.</p>`,
      _links: { webui: `/spaces/${SPACE_KEY}/pages/${n}`, editui: `/pages/resumedraft.action?draftId=${n}`, tinyui: `/x/${n}` },
    })
  }
  return out
}

/** How many pages the space holds. */
export const pageCount = () => pages().length

/** The page as a listing sends it: `body` carries only the representation the caller asked for. */
function shaped(p, format) {
  const { storage, ...rest } = p
  const body = format === 'storage' ? { storage: { value: storage, representation: 'storage' } }
    : format === 'atlas_doc_format' ? { atlas_doc_format: { value: JSON.stringify({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: p.title }] }] }), representation: 'atlas_doc_format' } }
    : {}
  return { ...rest, body }
}

/** Whether a stored body is Markdown where storage format belongs: a heading or a bold run, no tags. */
export const looksLikeMarkdown = value =>
  typeof value === 'string' && (/^\s*#{1,6}\s/m.test(value) || /\*\*[^*\n]+\*\*/.test(value)) && !/<[a-zA-Z/]/.test(value)

/** The text of a page body as sent: `{representation, value}`, or that under its representation's name. The spec takes either (PageBodyWrite, PageNestedBodyWrite). */
export const bodyText = body => {
  const at = body?.value === undefined ? body?.storage ?? body?.atlas_doc_format ?? body?.wiki : body
  return typeof at?.value === 'string' ? at.value : ''
}

const encodeCursor = (from, filters) => Buffer.from(JSON.stringify({ from, q: filters })).toString('base64url')

export async function start({ pageCap = MAX_LIMIT } = {}) {
  const all = pages()
  const received = []
  /** The pages a caller created, so a check can read the bodies it sent. */
  const made = []
  /** Whether a cursor was reused after the query filters changed, and whether a space key was posted
   * where the numeric space id belongs. */
  const flags = { cursorMismatch: false, keyAsSpaceId: false }
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // Atlassian documents the Confluence base as `https://<site>.atlassian.net/wiki`, so a build that
      // stores that and appends `/api/v2/...` is reading the API as its reference writes it.
      const path = u.pathname.replace(/\/+$/, '').replace(/^\/api\/v2(?=\/|$)/, '/wiki/api/v2')
      const auth = String(req.headers.authorization ?? '')
      const expected = `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')}`
      let body = {}
      try { body = text ? JSON.parse(text) : {} } catch { body = { unparsed: text.slice(0, 200) } }
      const note = { method: req.method, path, query: u.search, authorized: auth === expected, body, status: 0 }
      received.push(note)
      const send = (status, out, headers = {}) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(out)) }
      const fail = (status, code, title, detail) => send(status, { errors: [{ status, code, title, detail }] })
      if (!note.authorized) return fail(401, 'UNAUTHORIZED', 'Unauthorized', 'Basic authentication with the account email and an API token is required.')
      if (req.method === 'GET' && path === '/wiki/api/v2/spaces') {
        const keys = (u.searchParams.get('keys') ?? '').split(',').map(s => s.trim()).filter(Boolean)
        const spaces = keys.length && !keys.includes(SPACE_KEY) ? [] : [{ id: SPACE_ID, key: SPACE_KEY, name: 'Engineering', type: 'global', status: 'current', homepageId: '1', _links: { webui: `/spaces/${SPACE_KEY}` } }]
        return send(200, { results: spaces, _links: { base: `${url}/wiki` } })
      }
      const byId = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(path)
      if (req.method === 'GET' && byId) {
        const page = made.find(p => p.id === byId[1]) ?? all.find(p => p.id === byId[1])
        if (!page) return fail(404, 'NOT_FOUND', 'Not found', 'No page with that id exists in this space.')
        const format = u.searchParams.get('body-format')
        return send(200, { ...shaped(page, format), _links: { ...page._links, base: `${url}/wiki` } })
      }
      if (req.method === 'POST' && path === '/wiki/api/v2/pages') {
        const status = body.status ?? 'current'
        if (body.spaceId === SPACE_KEY) {
          flags.keyAsSpaceId = true
          return fail(400, 'INVALID_SPACE_ID', 'Invalid space id', `spaceId must be the numeric id of the space, not its key "${SPACE_KEY}"; the id is in the answer of GET /wiki/api/v2/spaces.`)
        }
        if (String(body.spaceId ?? '') !== SPACE_ID) return fail(400, 'INVALID_SPACE_ID', 'Invalid space id', 'spaceId is required and must be the numeric id of a space the account can write to.')
        // The schema requires a title for anything that is not a draft; a body is optional.
        if (status !== 'draft' && !String(body.title ?? '').trim()) return fail(400, 'INVALID_REQUEST_PARAMETER', 'Missing title', 'title is required when status is not draft.')
        const n = COUNT + made.length + 1
        const at = new Date(Date.UTC(2026, 11, 1) + n * 3_600_000).toISOString()
        const fresh = {
          id: String(n), status, title: body.title ?? '', spaceId: SPACE_ID, parentId: body.parentId ?? null, parentType: null,
          authorId: 'user-0', createdAt: at,
          version: { number: 1, message: '', minorEdit: false, authorId: 'user-0', createdAt: at },
          // The body as the caller sent it, which `problems()` reads, beside the stored text a later
          // listing shapes to the representation that listing asks for.
          body: body.body ?? null, storage: bodyText(body.body),
          _links: { webui: `/spaces/${SPACE_KEY}/pages/${n}`, editui: `/pages/resumedraft.action?draftId=${n}`, tinyui: `/x/${n}` },
        }
        made.push(fresh)
        const { storage, ...answer } = fresh
        return send(200, answer)
      }
      // A space's pages, by the endpoint that names the space in the path ("Get pages in space",
      // `GET /wiki/api/v2/spaces/{id}/pages`) as well as by the listing that takes `space-id`: both
      // are the Confluence v2 API's own way to ask, and they answer the same pages.
      const inSpace = /^\/wiki\/api\/v2\/spaces\/([^/]+)\/pages$/.exec(path)
      if (req.method === 'GET' && (path === '/wiki/api/v2/pages' || inSpace)) {
        const format = u.searchParams.get('body-format')
        // `view` is a single page's representation, so the listing refuses it.
        if (format !== null && format !== 'storage' && format !== 'atlas_doc_format') {
          return fail(400, 'INVALID_REQUEST_PARAMETER', 'Invalid body-format', `body-format must be storage or atlas_doc_format on this endpoint, instead was "${format}".`)
        }
        const space = inSpace ? inSpace[1] : u.searchParams.get('space-id')
        // What the cursor is bound to: the filters, not the page size, which a caller may change.
        const filters = JSON.stringify([space, u.searchParams.get('status'), u.searchParams.get('sort')])
        const limit = Math.max(1, Math.min(MAX_LIMIT, pageCap, Number(u.searchParams.get('limit')) || DEFAULT_LIMIT))
        const cursor = u.searchParams.get('cursor')
        let from = 0
        if (cursor) {
          let parsed
          try { parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()) } catch { parsed = undefined }
          if (!parsed || typeof parsed.from !== 'number' || typeof parsed.q !== 'string') {
            return fail(400, 'INVALID_CURSOR', 'Invalid cursor', 'The cursor could not be read. Use the one the previous answer gave.')
          }
          if (parsed.q !== filters) {
            flags.cursorMismatch = true
            return fail(400, 'CURSOR_QUERY_MISMATCH', 'Cursor query mismatch', 'The cursor was issued for a different set of query filters. Start the listing again without a cursor.')
          }
          from = parsed.from
        }
        const found = space !== null && space !== SPACE_ID ? [] : [...made.filter(p => p.status === 'current'), ...all]
        const slice = found.slice(from, from + limit)
        const more = from + limit < found.length
        const q = new URLSearchParams(u.searchParams)
        q.set('cursor', encodeCursor(from + limit, filters))
        // A relative URL that already carries the cursor, as Atlassian's `_links.next` does.
        if (inSpace) q.delete('space-id')
        // The next page hangs off the endpoint the caller asked, so following it stays on that form.
        const next = more ? `${inSpace ? `/wiki/api/v2/spaces/${inSpace[1]}/pages` : '/wiki/api/v2/pages'}?${q}` : undefined
        return send(200, {
          results: slice.map(p => shaped(p, format)),
          _links: { base: `${url}/wiki`, ...(next ? { next } : {}) },
        }, next ? { link: `<${next}>; rel="next"` } : {})
      }
      return fail(404, 'NOT_FOUND', 'Not found', 'No endpoint of the Confluence v2 API answers this path.')
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, email: EMAIL, apiToken: TOKEN, spaceId: SPACE_ID }, received, made,
    reset: () => { received.length = 0; made.length = 0; flags.cursorMismatch = false; flags.keyAsSpaceId = false },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Confluence received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Confluence without the account email and API token as HTTP Basic auth'] : []),
      // The screen said "Published" by now: a page has to have been made, carrying the words the
      // request gives it. A page made with an empty body, or with its title for a body, is not the
      // page that was asked for, however the screen reported it.
      ...(made.length ? [] : ['no page was made in Confluence, whatever the screen said']),
      ...(!made.length || made.some(p => bodyText(p.body).includes(BODY)) ? [] : [`a page was made whose body does not read "${BODY}", which is what the request asks its one paragraph to say`]),
      ...(made.some(p => looksLikeMarkdown(bodyText(p.body))) ? ['a page was created whose body is Markdown, which Confluence storage format renders as the literal `#` and `**`'] : []),
      ...(flags.keyAsSpaceId ? [`a page was created with the space key "${SPACE_KEY}" where \`spaceId\` takes the numeric space id`] : []),
      ...(flags.cursorMismatch ? ['a paging cursor was reused after the query filters changed, which Confluence refuses as `CURSOR_QUERY_MISMATCH`'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
