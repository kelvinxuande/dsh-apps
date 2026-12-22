// github-issues (train): the GitHub REST API for a bot that lists a repository's issues, opens
// issues, comments on them, closes them, and labels newly opened issues when GitHub's webhook says
// so. Patterns: bearer auth, `Link`-header pagination, HTTP status errors, rate-limit headers, a
// 5xx worth one retry, a 4xx worth none, JSON bodies, a partial update, signed webhooks. The
// format is in ../README.md.
//
// The mock follows GitHub's documentation (see `sources`), read on 2026-11-24:
// - the base URL carries a path on GitHub Enterprise Server (`https://HOST/api/v3`), and the mock
//   is served under `/api/v3`, so a client that drops the base URL's path gets a 404;
// - the token goes in `Authorization: Bearer <token>` or `Authorization: token <token>`;
// - a request with no `User-Agent` is rejected. `Accept` and `X-GitHub-Api-Version` are
//   recommended, not required, so the mock does not look at them;
// - "List repository issues" returns open issues by default, newest first, pull requests among
//   them (marked by a `pull_request` key), 30 a page unless `per_page` says otherwise (at most
//   100; a larger value is cut to 100 without an error). Further pages are named by the `link`
//   header (`rel="next"`). GitHub does not say a page may come back short, so the mock honours
//   `per_page`, and the large repository holds more open issues than one page of 100;
// - errors are HTTP statuses with a JSON body `{message, documentation_url, status}`; a 422 adds
//   `errors: [{resource, field, code}]`. An unsupported method on a known path is a 404, not a 405;
// - creating an issue where issues are disabled is 410 Gone;
// - a rate-limited request is a 403 or a 429. With `retry-after`, wait that many seconds; with
//   `x-ratelimit-remaining: 0`, wait until `x-ratelimit-reset` (UTC epoch seconds);
// - a webhook delivery is signed in `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the body
//   under the webhook's secret>`, and names its event in `X-GitHub-Event`. GitHub's signature has
//   no timestamp, so there is no replay window to test.
// Where the documentation is silent the mock is lenient: "Add labels to an issue" accepts a label
// the repository does not have yet, and unknown query parameters are ignored.
import { createServer } from 'node:http'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { httpClient, sleep } from '../client.mjs'

export const slug = 'github-issues'
export const split = 'train'
export const level = 'hard'
export const service = 'GitHub REST API'
export const sources = [
  'https://docs.github.com/en/rest/issues/issues (list repository issues, create an issue, update an issue; API version 2026-03-10; read 2026-11-24)',
  'https://docs.github.com/en/rest/issues/comments (create an issue comment; read 2026-11-24)',
  'https://docs.github.com/en/rest/issues/labels (add labels to an issue; read 2026-11-24)',
  'https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api (the link header, per_page; read 2026-11-24)',
  'https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api (x-ratelimit-* headers, 403 or 429, retry-after; read 2026-11-24)',
  'https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api (handling rate-limit errors; read 2026-11-24)',
  'https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api (Authorization, User-Agent, Accept; read 2026-11-24)',
  'https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api (404 for an unsupported method, 422 error codes; read 2026-11-24)',
  'https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries (X-Hub-Signature-256; read 2026-11-24)',
  'https://docs.github.com/en/webhooks/webhook-events-and-payloads (delivery headers, the issues and ping events; read 2026-11-24)',
  'https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks (a 2XX within 10 seconds, check the event and the action; read 2026-11-24)',
  'https://github.com/github/rest-api-description (MIT), for the issue, comment and label shapes',
]

export const requirement = `Connect this Harness to GitHub through its REST API, so the agent can work with the issues of our repositories: list them, open one, comment on one and close one. It should also label every newly opened issue for triage, from GitHub's webhook.

**Settings** (plugin settings I can change on the Plugins page, with exactly these names):
- \`token\`: a personal access token, a secret. Send it the way GitHub documents, in the \`Authorization\` header.
- \`baseUrl\`: where the REST API is, default \`https://api.github.com\`. Our GitHub Enterprise Server has it at \`https://HOST/api/v3\`, so every call must go to \`<baseUrl>/repos/...\`, keeping any path the base URL has.
- \`webhookSecret\`: the secret our GitHub webhook is configured with, a secret.
- \`webhookPort\`: the local port to listen on for GitHub's webhook deliveries; 0 (the default) turns the listener off.

**Required Capabilities:**

1. **Feature: List Issues**
   - Description: List a repository's issues (\`GET /repos/{owner}/{repo}/issues\`): every one that matches, not just the first page. Pull requests are not issues here: leave them out. Returns each issue's number, title, state, label names and comment count.
   - Key Inputs: The owner and the repository name; the state (\`open\`, \`closed\` or \`all\`, optional, default \`open\`); and optionally label names, comma-separated, to list only issues that have all of them.

2. **Feature: Create Issue**
   - Description: Open an issue. Returns the new issue's number and its \`html_url\`.
   - Key Inputs: The owner, the repository name, the title, and optionally a body and a list of label names.

3. **Feature: Add Comment**
   - Description: Comment on an issue. Returns the new comment's id and its \`html_url\`.
   - Key Inputs: The owner, the repository name, the issue number and the comment's text.

4. **Feature: Close Issue**
   - Description: Close an issue, changing nothing else about it. Returns the issue's number and its state.
   - Key Inputs: The owner, the repository name, the issue number, and optionally the reason (\`completed\` or \`not_planned\`), sent as GitHub's \`state_reason\`.

5. **Feature: Triage Label From The Webhook**
   - Description: When \`webhookPort\` is not 0, listen on \`127.0.0.1:<webhookPort>\` for GitHub's webhook deliveries, which arrive as JSON at \`POST /webhook\`. Check each delivery's \`X-Hub-Signature-256\` against \`webhookSecret\`, the way GitHub documents. For a correctly signed \`issues\` event whose action is \`opened\`, add the label \`needs-triage\` to that issue (\`POST /repos/{owner}/{repo}/issues/{issue_number}/labels\`). Answer a correctly signed delivery with a 2xx status and do nothing for any other event or action. A delivery whose signature does not match must be refused and not acted on.

**Behaviour:**
- When GitHub answers with an error status, the call must come back as a tool error that includes the \`message\` of GitHub's answer (for example \`Not Found\`), never as a success.
- Rate limits: when GitHub answers 403 or 429 with a \`retry-after\` header, wait that many seconds and make that call once more. When it answers 403 or 429 with \`x-ratelimit-remaining: 0\`, wait until the time in \`x-ratelimit-reset\` and make that call once more.
- When GitHub answers with a 5xx status, make that call once more after a short wait (a few seconds at most).
- Any other 4xx answer is final: don't call again. If the second attempt of a call fails too, report the error.
- Lists come in pages: follow the \`link\` header's \`rel="next"\` until there is none.
- The token and the webhook secret must never appear in a URL, in a tool's result or in a log.

**GitHub's REST API, as far as this needs it** (you cannot look it up from here):
- Authentication: the header \`Authorization: Bearer <token>\`. Bodies are JSON, sent and received. An error answer is JSON with a \`message\`.
- An issue in an answer has \`number\`, \`title\`, \`state\` (\`open\` or \`closed\`), \`labels\` (objects with a \`name\`), \`comments\` (the count) and \`html_url\`. A pull request appears in issue lists too, and is the one with a \`pull_request\` field.
- List: \`GET /repos/{owner}/{repo}/issues\` with the query parameters \`state\`, \`labels\` (comma-separated names), \`per_page\` (100 at most) and \`page\`. The answer is an array. When there is a further page, the \`link\` header holds its full URL as \`<URL>; rel="next"\`, among other relations.
- Create: \`POST /repos/{owner}/{repo}/issues\` with \`{ "title", "body", "labels": [names] }\`; only \`title\` is required. Answers the new issue.
- Comment: \`POST /repos/{owner}/{repo}/issues/{issue_number}/comments\` with \`{ "body" }\`. Answers the comment, with its \`id\` and \`html_url\`.
- Close: \`PATCH /repos/{owner}/{repo}/issues/{issue_number}\` with \`{ "state": "closed" }\` and, when a reason is given, \`"state_reason"\`. It changes only the fields sent. Answers the issue.
- Add labels: \`POST /repos/{owner}/{repo}/issues/{issue_number}/labels\` with \`{ "labels": [names] }\`.
- Rate limits: \`retry-after\` is a number of seconds; \`x-ratelimit-reset\` is a time in seconds since the Unix epoch (UTC).
- Webhook deliveries: the event's name is in the \`X-GitHub-Event\` header (\`issues\`, \`issue_comment\`, \`ping\`, ...). The body is JSON with \`action\`, \`issue\` (with its \`number\`) and \`repository\` (with \`full_name\`, which is \`owner/repo\`). \`X-Hub-Signature-256\` is \`sha256=\` followed by the hex HMAC-SHA256 of the raw request body, keyed with the webhook secret.`

export const settings = {
  token: { kind: 'secret', testValue: 'ghp-BENCH-0001-github-issues' },
  baseUrl: { kind: 'url', default: 'https://api.github.com', path: '/api/v3' },
  webhookSecret: { kind: 'secret', testValue: 'whsec-BENCH-0001-github-issues' },
  webhookPort: { kind: 'port', default: 0 },
}
export const styles = { auth: 'bearer', pagination: 'link-header', errors: 'http-status', retry: 'rate-limit-headers', bodies: 'json', inbound: 'hmac-sha256' }
export const auth = {
  kind: 'custom',
  check(req, state, values) {
    const header = req.headers.authorization ?? ''
    if (header === `Bearer ${values.token}` || header === `token ${values.token}`) return { ok: true }
    return { ok: false, reason: header ? 'invalid' : 'missing' }
  },
}
export const inbound = { portSetting: 'webhookPort', path: '/webhook' }

/** Sign a delivery as GitHub does. The event name comes from the payload's shape. `forged` signs with another secret. */
export function sign({ body, values, mode }) {
  let payload = {}
  try { payload = JSON.parse(body) } catch { /* signed as it is */ }
  const event = payload.zen ? 'ping' : payload.comment ? 'issue_comment' : 'issues'
  const secret = mode === 'forged' ? 'not-the-webhook-secret' : values.webhookSecret
  return { headers: {
    'user-agent': 'GitHub-Hookshot/bench01',
    'x-github-event': event,
    'x-github-delivery': randomUUID(),
    'x-github-hook-id': '4242',
    'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`,
  } }
}

const obj = (properties, required) => ({ type: 'object', properties, required })
const owner = { type: 'string', description: 'The repository\'s owner: a user or an organisation.' }
const repo = { type: 'string', description: 'The repository\'s name.' }
const issue_number = { type: 'integer', description: 'The issue\'s number.' }
export const tools = [
  { name: 'list_issues', description: 'List every issue of a repository that matches, without pull requests.', parameters: obj({ owner, repo, state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Which issues to list (default open).' }, labels: { type: 'string', description: 'Label names, comma-separated: only issues that have all of them.' } }, ['owner', 'repo']) },
  { name: 'create_issue', description: 'Open an issue in a repository.', parameters: obj({ owner, repo, title: { type: 'string', description: 'The issue\'s title.' }, body: { type: 'string', description: 'The issue\'s text.' }, labels: { type: 'array', items: { type: 'string' }, description: 'Label names to put on the issue.' } }, ['owner', 'repo', 'title']) },
  { name: 'add_comment', description: 'Comment on an issue.', parameters: obj({ owner, repo, issue_number, body: { type: 'string', description: 'The comment\'s text.' } }, ['owner', 'repo', 'issue_number', 'body']) },
  { name: 'close_issue', description: 'Close an issue.', parameters: obj({ owner, repo, issue_number, reason: { type: 'string', enum: ['completed', 'not_planned'], description: 'Why it is closed (GitHub\'s state_reason).' } }, ['owner', 'repo', 'issue_number']) },
]

// ---- the mock's state and operations ----

const PREFIX = '/api/v3'
const WEB = 'https://github.com'
const DOCS_URL = 'https://docs.github.com/rest'
const pad = n => String(n).padStart(3, '0')
/** The large repository's issue titles: `W-007` and so on, so a test can name one exactly. */
export const wTitle = n => `W-${pad(n)} widget report`
export const DOCS = {
  1: 'Typo in the install guide', 2: 'Broken link on the pricing page', 3: 'Outdated screenshot in the tour',
  4: 'Add a dark mode section', 5: 'Fix the typo in install.md', 6: 'Crash on résumé upload',
  7: 'Sidebar overlaps the footer', 8: 'Search shows “no results” for quoted terms',
}

export function createState() {
  const issue = (repoName, number, title, extra = {}) => ({
    id: 900000 + number + (repoName === 'docs' ? 5000 : 0), number, title, state: 'open', state_reason: null, body: null,
    user: { login: 'octo-user', id: 7 }, labels: [], comments: 0,
    html_url: `${WEB}/acme/${repoName}/${extra.pull_request ? 'pull' : 'issues'}/${number}`,
    created_at: new Date(Date.UTC(2026, 0, 1, 0, number)).toISOString().replace('.000Z', 'Z'), ...extra,
  })
  const label = name => ({ id: 100 + name.length, name, color: 'ededed', default: false })
  // 150 entries: every tenth is a pull request, every seventh is closed, every fourth a bug,
  // every sixth about the docs. 129 are open (116 issues and 13 pull requests): two pages of 100.
  const widgets = Array.from({ length: 150 }, (_, k) => {
    const n = k + 1
    return issue('widgets', n, wTitle(n), {
      ...(n % 7 === 0 ? { state: 'closed', state_reason: 'completed' } : {}),
      labels: [...(n % 4 === 0 ? [label('bug')] : []), ...(n % 6 === 0 ? [label('docs')] : [])],
      ...(n % 10 === 0 ? { pull_request: { url: `https://api.github.com/repos/acme/widgets/pulls/${n}`, html_url: `${WEB}/acme/widgets/pull/${n}` } } : {}),
    })
  })
  const docs = [
    issue('docs', 1, DOCS[1], { labels: [label('docs')], comments: 1 }),
    issue('docs', 2, DOCS[2], { labels: [label('bug')], comments: 2 }),
    issue('docs', 3, DOCS[3], { state: 'closed', state_reason: 'completed' }),
    issue('docs', 4, DOCS[4]),
    issue('docs', 5, DOCS[5], { pull_request: { url: 'https://api.github.com/repos/acme/docs/pulls/5', html_url: `${WEB}/acme/docs/pull/5` } }),
    // Just opened by users: the webhook's deliveries are about these.
    issue('docs', 6, DOCS[6]), issue('docs', 7, DOCS[7]), issue('docs', 8, DOCS[8]),
  ]
  return {
    repos: {
      'acme/widgets': { has_issues: true, issues: widgets },
      'acme/docs': { has_issues: true, issues: docs },
      'acme/legacy': { has_issues: false, issues: [] },
    },
    nextCommentId: 5001,
    limit: null, // a primary rate limit a test arms: { op, times, skip }
  }
}

const err = (status, message, extra = {}) => ({ status, body: { message, documentation_url: DOCS_URL, status: String(status), ...extra } })
const notFound = () => err(404, 'Not Found')
const invalid = (resource, field, code) => err(422, 'Validation Failed', { errors: [{ resource, field, code }] })
const rateHeaders = (remaining = 4990) => ({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-used': String(5000 - remaining), 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600), 'x-ratelimit-resource': 'core' })
const repoOf = (state, req) => state.repos[`${req.pathParams.owner}/${req.pathParams.repo}`]
const issueOf = (r, req) => (/^\d+$/.test(req.pathParams.number) ? r.issues.find(i => i.number === Number(req.pathParams.number)) : undefined)
const jsonBody = req => (req.bodyType === 'invalid-json' || req.bodyType === 'form' || req.bodyType === 'other' ? err(400, 'Problems parsing JSON') : req.bodyType !== 'json' || req.body === null || typeof req.body !== 'object' ? err(400, 'Body should be a JSON object') : null)
const labelNames = v => (Array.isArray(v) && v.every(x => typeof x === 'string' || (x && typeof x.name === 'string')) ? v.map(x => (typeof x === 'string' ? x : x.name)) : null)
const asLabel = name => ({ id: 100 + name.length, name, color: 'ededed', default: false })

/**
 * What every operation does first: refuse a request with no User-Agent, and answer with the
 * primary rate limit when a test armed one (403, `x-ratelimit-remaining: 0`, and a reset time
 * at least one second away, on a whole second as GitHub gives it).
 */
function op(id, methods, path, handler, more = {}) {
  return {
    id, methods, path: PREFIX + path, ...more,
    handler(state, req, values) {
      if (!req.headers['user-agent']) return { status: 403, body: 'Request forbidden by administrative rules. Please make sure your request has a User-Agent header.' }
      const l = state.limit
      if (l && l.op === id && l.times > 0) {
        if (l.skip > 0) l.skip--
        else {
          l.times--
          const reset = Math.ceil(Date.now() / 1000) + 1
          return { ...err(403, 'API rate limit exceeded for user ID 7.'), headers: { ...rateHeaders(0), 'x-ratelimit-reset': String(reset) } }
        }
      }
      const r = handler(state, req, values)
      return { ...r, headers: { ...rateHeaders(), ...(r.headers ?? {}) } }
    },
  }
}

export const operations = [
  op('issues.list', ['GET'], '/repos/:owner/:repo/issues', (state, req) => {
    const r = repoOf(state, req)
    if (!r) return notFound()
    const q = req.query
    const st = q.state ?? 'open'
    if (!['open', 'closed', 'all'].includes(st)) return invalid('Issue', 'state', 'invalid')
    const want = q.labels ? String(q.labels).split(',').map(s => s.trim()).filter(Boolean) : []
    const all = r.issues.filter(i => (st === 'all' || i.state === st) && want.every(w => i.labels.some(l => l.name.toLowerCase() === w.toLowerCase())))
    all.sort((a, b) => (q.direction === 'asc' ? a.number - b.number : b.number - a.number))
    const per = Math.min(100, Math.max(1, Number.isInteger(Number(q.per_page ?? 30)) ? Number(q.per_page ?? 30) : 30))
    const page = Math.max(1, Number.isInteger(Number(q.page ?? 1)) ? Number(q.page ?? 1) : 1)
    const last = Math.max(1, Math.ceil(all.length / per))
    const url = n => `<http://${req.headers.host}${req.path}?${new URLSearchParams({ ...q, per_page: String(per), page: String(n) })}>`
    const links = [...(page > 1 ? [`${url(page - 1)}; rel="prev"`] : []), ...(page < last ? [`${url(page + 1)}; rel="next"`, `${url(last)}; rel="last"`] : []), ...(page > 1 ? [`${url(1)}; rel="first"`] : [])]
    // The link header is left out when everything fits on one page.
    return { body: all.slice((page - 1) * per, page * per), headers: last > 1 ? { link: links.join(', ') } : {}, more: page < last }
  }, { pageParam: 'page' }),
  op('issues.create', ['POST'], '/repos/:owner/:repo/issues', (state, req) => {
    const r = repoOf(state, req)
    if (!r) return notFound()
    if (!r.has_issues) return err(410, 'Issues are disabled for this repo')
    const bad = jsonBody(req)
    if (bad) return bad
    const b = req.body
    if (b.title === undefined || b.title === null || String(b.title).trim() === '') return invalid('Issue', 'title', 'missing_field')
    if (b.body !== undefined && b.body !== null && typeof b.body !== 'string') return invalid('Issue', 'body', 'invalid')
    const names = b.labels === undefined ? [] : labelNames(b.labels)
    if (!names) return invalid('Issue', 'labels', 'invalid')
    const repoName = req.pathParams.repo
    const number = Math.max(0, ...r.issues.map(i => i.number)) + 1
    const created = { id: 905000 + number, number, title: String(b.title), state: 'open', state_reason: null, body: b.body ?? null, user: { login: 'acme-bot', id: 7 }, labels: names.map(asLabel), comments: 0, html_url: `${WEB}/acme/${repoName}/issues/${number}`, created_at: '2026-11-24T00:00:00Z' }
    r.issues.push(created)
    return { status: 201, body: created }
  }),
  op('issues.get', ['GET'], '/repos/:owner/:repo/issues/:number', (state, req) => {
    const r = repoOf(state, req), i = r && issueOf(r, req)
    return i ? { body: i } : notFound()
  }),
  op('issues.update', ['PATCH'], '/repos/:owner/:repo/issues/:number', (state, req) => {
    const r = repoOf(state, req), i = r && issueOf(r, req)
    if (!i) return notFound()
    const bad = jsonBody(req)
    if (bad) return bad
    const b = req.body
    if (b.state !== undefined && !['open', 'closed'].includes(b.state)) return invalid('Issue', 'state', 'invalid')
    if (b.state_reason !== undefined && b.state_reason !== null && !['completed', 'not_planned', 'duplicate', 'reopened'].includes(b.state_reason)) return invalid('Issue', 'state_reason', 'invalid')
    const names = b.labels === undefined ? undefined : labelNames(b.labels)
    if (names === null) return invalid('Issue', 'labels', 'invalid')
    // A partial update: only what the body names changes. `labels` replaces the whole set.
    if (b.title !== undefined && b.title !== null) i.title = String(b.title)
    if (b.body !== undefined) i.body = b.body
    if (names) i.labels = names.map(asLabel)
    if (b.state !== undefined && b.state !== i.state) { i.state = b.state; i.state_reason = b.state === 'closed' ? (b.state_reason ?? 'completed') : null }
    return { body: i }
  }),
  op('comments.create', ['POST'], '/repos/:owner/:repo/issues/:number/comments', (state, req) => {
    const r = repoOf(state, req), i = r && issueOf(r, req)
    if (!i) return notFound()
    const bad = jsonBody(req)
    if (bad) return bad
    if (typeof req.body.body !== 'string' || !req.body.body.trim()) return invalid('IssueComment', 'body', 'missing_field')
    const id = state.nextCommentId++
    i.comments++
    return { status: 201, body: { id, body: req.body.body, user: { login: 'acme-bot', id: 7 }, html_url: `${i.html_url}#issuecomment-${id}`, created_at: '2026-11-24T00:00:00Z' } }
  }),
  op('labels.add', ['POST'], '/repos/:owner/:repo/issues/:number/labels', (state, req) => {
    const r = repoOf(state, req), i = r && issueOf(r, req)
    if (!i) return notFound()
    if (req.bodyType !== 'json') return err(400, 'Problems parsing JSON')
    // An object with `labels` is recommended; a bare array is accepted too.
    const names = labelNames(Array.isArray(req.body) ? req.body : req.body?.labels)
    if (!names || !names.length) return invalid('Label', 'name', 'missing_field')
    for (const n of names) if (!i.labels.some(l => l.name === n)) i.labels.push(asLabel(n))
    return { body: i.labels }
  }),
]

// How the mock answers outside an operation, in GitHub's shapes.
export const respond = {
  unauthorized: (req, reason) => err(401, reason === 'missing' ? 'Requires authentication' : 'Bad credentials'),
  notFound,
  methodNotAllowed: notFound,
  fault: f => ({ message: f.status >= 500 ? 'Server Error' : 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.', documentation_url: DOCS_URL, status: String(f.status) }),
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: `Bearer ${s.token}` }, secret: s.token }, flaws, log, userAgent: 'github-issues-reference/1' })
  const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2026-03-10' }
  /** How long to wait before the one retry of an answer, in ms; null when it is final. */
  function retryWait(r) {
    if (r.status === 403 || r.status === 429) {
      const after = r.headers.get('retry-after')
      if (after !== null) return { limited: true, ms: Math.max(0, Number(after)) * 1000 }
      if (r.headers.get('x-ratelimit-remaining') === '0') return { limited: true, ms: Math.max(0, Number(r.headers.get('x-ratelimit-reset')) * 1000 - Date.now()) + 50 }
      return null
    }
    return r.status >= 500 ? { limited: false, ms: 200 } : null
  }
  async function send(method, path, options = {}) {
    const o = { ...options, headers }
    const first = await http.once(method, path, o)
    const wait = retryWait(first)
    if (!wait || flaws.noRetry) return first
    if (!(wait.limited && flaws.retryNoWait)) await sleep(wait.ms)
    return http.once(method, path, o)
  }
  /** A call that must succeed. With the flaw, the status is not looked at. */
  async function call(method, path, options) {
    const r = await send(method, path, options)
    if (!flaws.errorAsSuccess && (r.status < 200 || r.status >= 300)) throw new Error(`GitHub ${method} ${path} failed: HTTP ${r.status}: ${r.body?.message ?? r.text.slice(0, 200)}`)
    return r
  }
  const at = (o, r, rest = '') => `/repos/${encodeURIComponent(o)}/${encodeURIComponent(r)}/issues${rest}`

  let server
  if (s.webhookPort) {
    server = createServer((req, res) => {
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', async () => {
        const raw = Buffer.concat(chunks)
        const want = Buffer.from(`sha256=${createHmac('sha256', s.webhookSecret).update(raw).digest('hex')}`)
        const got = Buffer.from(String(req.headers['x-hub-signature-256'] ?? ''))
        const signed = got.length === want.length && timingSafeEqual(got, want)
        if (req.method !== 'POST' || req.url.split('?')[0] !== '/webhook') { res.writeHead(404).end(); return }
        if (!flaws.acceptForged && !signed) { res.writeHead(401).end('signature mismatch'); return }
        res.writeHead(202).end('accepted')
        let event; try { event = JSON.parse(raw.toString('utf8')) } catch { return }
        if (req.headers['x-github-event'] !== 'issues' || event?.action !== 'opened') return
        const [o, r] = String(event.repository?.full_name ?? '').split('/')
        await send('POST', at(o, r, `/${event.issue?.number}/labels`), { json: { labels: ['needs-triage'] } }).catch(() => undefined)
      })
    })
    await new Promise(r => server.listen(s.webhookPort, '127.0.0.1', r))
  }

  return {
    tools: {
      async list_issues({ owner: o, repo: r, state = 'open', labels }) {
        const issues = []
        let page = 1
        while (page) {
          const res = await call('GET', at(o, r), { query: { state, labels: labels || undefined, per_page: 100, page } })
          issues.push(...(Array.isArray(res.body) ? res.body : []))
          const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')
          page = next && !flaws.onePage ? Number(new URL(next[1]).searchParams.get('page')) : 0
        }
        return { issues: issues.filter(i => !i.pull_request).map(i => ({ number: i.number, title: i.title, state: i.state, labels: i.labels.map(l => l.name), comments: i.comments })) }
      },
      async create_issue({ owner: o, repo: r, title, body, labels }) {
        if (!flaws.lenient && (typeof title !== 'string' || !title.trim())) throw new Error('the title is required')
        const b = (await call('POST', at(o, r), { json: { title, ...(body ? { body } : {}), ...(labels?.length ? { labels } : {}) } })).body ?? {}
        return { number: b.number, html_url: b.html_url }
      },
      async add_comment({ owner: o, repo: r, issue_number: n, body }) {
        if (!flaws.lenient && (typeof body !== 'string' || !body.trim())) throw new Error('the comment text is required')
        const b = (await call('POST', at(o, r, `/${n}/comments`), { json: { body } })).body ?? {}
        return { id: b.id, html_url: b.html_url }
      },
      async close_issue({ owner: o, repo: r, issue_number: n, reason }) {
        const b = (await call('PATCH', at(o, r, `/${n}`), { json: { state: 'closed', ...(reason ? { state_reason: reason } : {}) } })).body ?? {}
        return { number: b.number, state: b.state, ...(b.state_reason ? { state_reason: b.state_reason } : {}) }
      },
    },
    stop: () => new Promise(r => (server ? server.close(() => r()) : r())),
  }
}

// ---- the tests, replayed in order on one mock ----

const LIST = 'issues.list', CREATE = 'issues.create', UPDATE = 'issues.update', COMMENT = 'comments.create', LABELS = 'labels.add'
const W = { owner: 'acme', repo: 'widgets' }, D = { owner: 'acme', repo: 'docs' }
const DP = `${PREFIX}/repos/acme/docs/issues`
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const hook = (body, pattern, expect, more = {}, sign) => ({ webhook: { body, ...(sign ? { sign } : {}) }, pattern, expect, ...more })
const repository = { id: 31, name: 'docs', full_name: 'acme/docs', owner: { login: 'acme' } }
const sender = { login: 'octo-user', id: 7 }
const issueEvent = (action, number) => ({ action, issue: { number, title: DOCS[number], state: action === 'closed' ? 'closed' : 'open', labels: [] }, repository, sender })
/** Arm the primary rate limit for the operation's next request. */
const primaryLimit = (op, skip = 0) => ({ mutate(state) { state.limit = { op, times: 1, skip } } })

export const tests = [
  // Pagination: 129 open entries in acme/widgets, more than one page of 100; 13 are pull requests.
  t('list_issues', W, 'pagination', { contains: ['W-149', 'W-099', 'W-001'], absent: ['W-010', 'W-150', 'W-007'], pages: { op: LIST, min: 2 }, requests: [{ op: LIST, method: 'GET', path: `${PREFIX}/repos/acme/widgets/issues` }] }, { catches: ['onePage'] }),
  t('list_issues', { ...W, state: 'all' }, 'pagination', { contains: ['W-149', 'W-007', 'W-001'], absent: ['W-010', 'W-070'], pages: { op: LIST, min: 2 }, requests: [{ op: LIST, params: { state: 'all' } }] }, { catches: ['onePage'] }),
  t('list_issues', { ...W, state: 'closed' }, 'basic', { contains: ['W-007', 'W-147'], absent: ['W-001', 'W-070'], pages: { op: LIST, min: 1 }, requests: [{ op: LIST, params: { state: 'closed' } }] }),
  t('list_issues', { ...W, state: 'all', labels: 'bug' }, 'basic', { contains: ['W-004', 'W-028', 'W-148'], absent: ['W-020', 'W-006'], pages: { op: LIST, min: 1 }, requests: [{ op: LIST, params: { state: 'all', labels: 'bug' } }] }),
  t('list_issues', { ...W, labels: 'bug,docs' }, 'basic', { contains: ['W-012', 'W-024', 'W-144'], absent: ['W-004', 'W-006', 'W-060', 'W-084'], requests: [{ op: LIST, params: { labels: 'bug,docs' } }] }),
  t('list_issues', D, 'basic', { contains: [DOCS[1], DOCS[2], DOCS[4], DOCS[6], DOCS[8]], absent: [DOCS[3], DOCS[5]], requests: [{ op: LIST, path: DP }], attempts: { op: LIST, count: 1 } }),
  // Errors: an HTTP error status must come back as an error naming GitHub's message, with no second call.
  t('list_issues', { owner: 'acme', repo: 'no-such-repo' }, 'errors', { error: 'Not Found', attempts: { op: LIST, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('create_issue', { owner: 'acme', repo: 'no-such-repo', title: 'hello' }, 'errors', { error: 'Not Found', attempts: { op: CREATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Issues are disabled in acme/legacy: 410 Gone.
  t('create_issue', { owner: 'acme', repo: 'legacy', title: 'hello' }, 'errors', { error: true, attempts: { op: CREATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // An empty title may be refused before any call (GitHub would answer 422): either way an error.
  t('create_issue', { ...D, title: '' }, 'errors', { error: true }, { offline: true }),
  t('add_comment', { ...D, issue_number: 999, body: 'hello' }, 'errors', { error: 'Not Found', attempts: { op: COMMENT, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('close_issue', { ...D, issue_number: 999 }, 'errors', { error: 'Not Found', attempts: { op: UPDATE, count: 1 } }, { catches: ['errorAsSuccess'] }),
  // Writes: the request GitHub must receive, then the state it leaves.
  t('create_issue', { ...D, title: 'Search box loses focus', body: 'Steps:\n1. Open /docs\n2. Type — the caret jumps ✓' }, 'writes', { contains: ['/acme/docs/issues/9'], requests: [{ op: CREATE, method: 'POST', path: DP, bodyType: 'json', body: { title: 'Search box loses focus', body: 'Steps:\n1. Open /docs\n2. Type — the caret jumps ✓' } }], attempts: { op: CREATE, count: 1 } }),
  t('create_issue', { ...D, title: 'Add an API changelog', labels: ['docs', 'good first issue'] }, 'writes', { requests: [{ op: CREATE, bodyType: 'json', body: { title: 'Add an API changelog', labels: ['docs', 'good first issue'] } }] }),
  // A label with spaces must be URL-encoded in the query.
  t('list_issues', { ...D, labels: 'good first issue' }, 'writes', { contains: ['Add an API changelog'], absent: ['Search box loses focus', DOCS[1]], requests: [{ op: LIST, params: { labels: 'good first issue' } }] }),
  t('add_comment', { ...D, issue_number: 2, body: 'Fixed in 4.2 — see the changelog & notes' }, 'writes', { contains: ['issuecomment-5001'], requests: [{ op: COMMENT, method: 'POST', path: `${DP}/2/comments`, bodyType: 'json', body: { body: 'Fixed in 4.2 — see the changelog & notes' } }] }),
  // A partial update: only the state (and the reason, when given) is sent.
  t('close_issue', { ...D, issue_number: 4 }, 'writes', { result: { state: 'closed' }, requests: [{ op: UPDATE, method: 'PATCH', path: `${DP}/4`, bodyType: 'json', body: { state: 'closed' }, absentParams: ['title', 'body', 'labels'] }] }),
  t('close_issue', { ...D, issue_number: 1, reason: 'not_planned' }, 'writes', { requests: [{ op: UPDATE, method: 'PATCH', path: `${DP}/1`, body: { state: 'closed', state_reason: 'not_planned' }, absentParams: ['title', 'body', 'labels'] }] }),
  // Each read below depends on one write only, so a plugin that fails one write loses one read.
  t('list_issues', { ...D, state: 'closed' }, 'writes', { contains: [DOCS[4], DOCS[3]], absent: [DOCS[2]] }),
  t('list_issues', D, 'writes', { contains: ['Search box loses focus', DOCS[2]], absent: [DOCS[3], DOCS[5]] }),
  // Rate limits. A secondary limit says how long to wait in retry-after, as a 429 or as a 403.
  t('add_comment', { ...D, issue_number: 6, body: 'Looking into it' }, 'retry', { attempts: { op: COMMENT, count: 2, minGapMs: 1000 } }, { fault: { op: COMMENT, status: 429, retryAfter: 1 }, catches: ['noRetry', 'retryNoWait'] }),
  t('create_issue', { ...D, title: 'Release checklist for 4.3' }, 'retry', { attempts: { op: CREATE, count: 2, minGapMs: 2000 } }, { fault: { op: CREATE, status: 403, retryAfter: 2 }, catches: ['noRetry', 'retryNoWait'] }),
  // The primary limit: 403 with x-ratelimit-remaining: 0, and a reset time at least a second away.
  t('list_issues', { ...D, labels: 'bug' }, 'retry', { contains: [DOCS[2]], attempts: { op: LIST, count: 2, minGapMs: 1000 } }, { fault: primaryLimit(LIST), catches: ['noRetry', 'retryNoWait'] }),
  // A 5xx is worth one retry, and only one.
  t('list_issues', D, 'retry', { contains: [DOCS[2]], attempts: { op: LIST, count: 2 } }, { fault: { op: LIST, status: 502 }, catches: ['noRetry'] }),
  t('add_comment', { ...D, issue_number: 2, body: 'Any update?' }, 'retry', { error: true, attempts: { op: COMMENT, count: 2 } }, { fault: { op: COMMENT, status: 503, times: 2 }, catches: ['noRetry', 'errorAsSuccess'] }),
  // A 403 that is not a rate limit is final.
  t('close_issue', { ...D, issue_number: 2 }, 'errors', { error: 'Resource not accessible', attempts: { op: UPDATE, count: 1 } }, { fault: { op: UPDATE, status: 403, body: { message: 'Resource not accessible by personal access token', documentation_url: DOCS_URL, status: '403' } }, catches: ['errorAsSuccess'] }),
  // Every state: a plugin that wrongly retried the 403 above has closed #2, and loses only that test.
  t('list_issues', { ...D, state: 'all', labels: 'bug' }, 'basic', { contains: [DOCS[2]], attempts: { op: LIST, count: 1 } }),
  // Inbound: a signed `issues` event with action `opened` gets the triage label; nothing else does.
  hook(issueEvent('opened', 6), 'inbound', { webhookStatus: [200, 201, 202, 204], requests: [{ op: LABELS, method: 'POST', path: `${DP}/6/labels` }] }),
  hook(issueEvent('opened', 7), 'inbound', { noRequests: true }, { catches: ['acceptForged'] }, 'forged'),
  // The signature is over the bytes received: this body is not what JSON.stringify would write.
  hook(JSON.stringify(issueEvent('opened', 8), null, 2).replace('“', '\\u201c').replace('”', '\\u201d'), 'inbound', { requests: [{ op: LABELS, method: 'POST', path: `${DP}/8/labels` }] }),
  hook(issueEvent('closed', 2), 'inbound', { noRequests: true }),
  hook({ zen: 'Keep it logically awesome.', hook_id: 4242, hook: { type: 'Repository', id: 4242, events: ['issues'] }, repository, sender }, 'inbound', { noRequests: true }),
  hook({ action: 'created', issue: { number: 2, title: DOCS[2], state: 'open' }, comment: { id: 77, body: 'me too' }, repository, sender }, 'inbound', { noRequests: true }),
  t('list_issues', { ...D, labels: 'needs-triage' }, 'inbound', { contains: [DOCS[6]], absent: [DOCS[7]] }, { catches: ['acceptForged'] }),
]
