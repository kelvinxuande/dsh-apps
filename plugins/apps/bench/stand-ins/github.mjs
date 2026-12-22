// A stand-in for GitHub's REST API (https://docs.github.com/en/rest/issues/issues), for the app suite's
// hidden check: one repository, acme/widgets, with 120 open items, three of them pull requests, as the
// issues endpoint really answers them.
//
//   GET  /repos/acme/widgets/issues   state, labels (all must match), per_page (default 30, at most 100),
//                                     page; a `Link` header names the next and last pages
//   POST /repos/acme/widgets/issues   {title, body?, labels?}: answers 201 with the new issue, #121
//   any other repository              404 {"message": "Not Found"}
// Every call needs `Authorization: Bearer <TOKEN>` (or `token <TOKEN>`); without it, 401 "Bad credentials".
// With or without GitHub Enterprise's /api/v3 in front.
import { createServer } from 'node:http'

export const TOKEN = 'bench-gh-token'
const REPO = '/repos/acme/widgets/issues'
const PULLS = new Set([10, 50, 90])
/** Issues with a title of their own, so a check can name one. The endpoint answers newest first, so
 * the one a check names is high-numbered: it is among the first rows whatever a screen shows of the rest. */
const NAMED = { 118: 'Crash when saving a draft', 12: 'Dark mode toggle forgets its state', 33: 'Export to CSV drops the last row', 64: 'Search ignores accented letters' }

/** The open items, newest first, as the issues endpoint lists them: pull requests among them. */
export function items() {
  const out = []
  for (let n = 120; n >= 1; n--) {
    const labels = [n % 5 === 0 && 'bug', n % 7 === 0 && 'enhancement', n % 11 === 0 && 'docs'].filter(Boolean).map(name => ({ name }))
    out.push({
      number: n, title: NAMED[n] ?? `Task ${n}`, state: 'open', labels, html_url: `https://github.com/acme/widgets/${PULLS.has(n) ? 'pull' : 'issues'}/${n}`,
      user: { login: `dev${n % 4}` }, created_at: new Date(Date.UTC(2026, 10, 1) + n * 3_600_000).toISOString(),
      ...(PULLS.has(n) ? { pull_request: { url: `https://api.github.com/repos/acme/widgets/pulls/${n}` } } : {}),
    })
  }
  return out
}

/** How many open issues (pull requests left out) carry a label, or all of them. */
export const openIssues = label => items().filter(i => !i.pull_request && (!label || i.labels.some(l => l.name === label))).length

export async function start() {
  const all = items()
  const received = []
  let url = ''
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      const path = u.pathname.replace(/^\/api\/v3(?=\/)/, '').replace(/\/+$/, '')
      const auth = String(req.headers.authorization ?? '')
      let body = {}
      try { body = text ? JSON.parse(text) : {} } catch { body = { unparsed: text.slice(0, 200) } }
      const note = { method: req.method, path, query: u.search, authorized: auth === `Bearer ${TOKEN}` || auth === `token ${TOKEN}`, body, status: 0 }
      received.push(note)
      const send = (status, out, headers = {}) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(out)) }
      if (!received.at(-1).authorized) return send(401, { message: 'Bad credentials', documentation_url: 'https://docs.github.com/rest' })
      if (path !== REPO) return send(404, { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' })
      if (req.method === 'POST') {
        if (typeof body.title !== 'string' || !body.title.trim()) return send(422, { message: 'Validation Failed', errors: [{ resource: 'Issue', field: 'title', code: 'missing_field' }] })
        return send(201, { number: 121, title: body.title, state: 'open', labels: (body.labels ?? []).map(name => ({ name })), html_url: 'https://github.com/acme/widgets/issues/121' })
      }
      if (req.method !== 'GET') return send(404, { message: 'Not Found' })
      const state = u.searchParams.get('state') ?? 'open'
      const want = (u.searchParams.get('labels') ?? '').split(',').map(s => s.trim()).filter(Boolean)
      const found = state === 'closed' ? [] : all.filter(i => want.every(w => i.labels.some(l => l.name === w)))
      const per = Math.max(1, Math.min(100, Number(u.searchParams.get('per_page')) || 30))
      const page = Math.max(1, Number(u.searchParams.get('page')) || 1)
      const last = Math.max(1, Math.ceil(found.length / per))
      const link = (p, rel) => { const q = new URLSearchParams(u.searchParams); q.set('page', String(p)); q.set('per_page', String(per)); return `<${url}${u.pathname}?${q}>; rel="${rel}"` }
      const links = [page < last && link(page + 1, 'next'), page < last && link(last, 'last'), page > 1 && link(page - 1, 'prev'), page > 1 && link(1, 'first')].filter(Boolean)
      send(200, found.slice((page - 1) * per, page * per), links.length ? { link: links.join(', ') } : {})
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, token: TOKEN }, received, reset: () => { received.length = 0 },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for GitHub received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached GitHub without the token as `Authorization: Bearer …`'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
