// A stand-in for Hacker News, for the app suite's hidden check: the same posts every time, so a check
// can name a count and a title. It answers both public APIs, since a request for "Hacker News's API"
// is met by either.
//
// The official API (https://github.com/HackerNews/API), with or without its /v0:
//   GET /user/whoishiring.json   the account that posts the monthly threads, with `submitted`
//   GET /showstories.json        25 story ids, best first
//   GET /askstories.json         the Ask HN story ids, this month's "Who is hiring?" thread among them
//   GET /item/<id>.json          a thread, a job post or a story
// The search API (https://hn.algolia.com/api), with or without its /api/v1:
//   GET /search, /search_by_date  stories by `query`, `tags`, `hitsPerPage`, `page`
//   GET /items/<id>               a story with its comments as `children`
//
// This month's "Who is hiring?" thread is titled with the month the stand-in is started in, as the
// real one is, and every post is dated just before it started. `start()` gives the settings a check
// passes to the built plugins.
import { createServer } from 'node:http'

export const HIRING = 41000100
/** The job posts of this month's thread, as Hacker News gives a comment: HTML, with `<p>` between paragraphs. */
export const JOBS = [
  'Acme Corp | Frontend Engineer | Remote | REMOTE<p>We build billing tools in TypeScript.',
  'Beta LLC | Backend Engineer | New York, NY | ONSITE<p>Go and Postgres.',
  'Gamma Labs | Site Reliability Engineer | London | REMOTE<p>Kubernetes on bare metal.',
  'Delta Inc | React Developer | San Francisco, CA | REMOTE<p>Our design system is in React.',
  'Seeking a mobile app developer for a short gig, reach me at dev@example.com',
  'Epsilon GmbH | Data Analyst | Berlin | ONSITE<p>Dashboards for logistics.',
]
/** The Show HN stories, best first: a title's end, points and comments. */
export const STORIES = [
  ['Widget Forge, build UI widgets from JSON', 312, 87], ['a tiny static site generator', 287, 54], ['I made a terminal file manager', 244, 61],
  ['SQLite-backed todo CLI', 231, 39], ['a self-hosted bookmark manager', 219, 33], ['WebAssembly chess engine', 205, 72],
  ['open-source invoice maker', 198, 41], ['a keyboard-driven calendar', 176, 28], ['Markdown slides in the browser', 164, 22],
  ['a font made of triangles', 151, 47], ['offline maps for hikers', 143, 36], ['a DNS server in 500 lines', 137, 58],
  ['spreadsheet formulas as a language', 128, 31], ['a pixel art editor', 117, 19], ['habit tracker with no account', 109, 26],
  ['a regex explainer', 98, 17], ['local-first notes', 91, 44], ['a tiny HTTP load tester', 83, 12],
  ['an RSS reader for the terminal', 65, 23], ['a plant watering reminder', 54, 8], ['a clock that tells sidereal time', 49, 6],
  ['bookmarklets for reading', 44, 5], ['a ray tracer in a weekend', 41, 9], ['yet another dotfiles manager', 38, 4], ['a metronome for the web', 33, 3],
]
const STORY = 42000000

const month = (d = new Date()) => d.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const before = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 15))

/** Every thread and story: the official API's item, and its tags in the search API. */
export function items(now = new Date()) {
  const at = Math.floor(now.getTime() / 1000) - 600
  const old = Math.floor(before(now).getTime() / 1000)
  const thread = (id, title, kids, time) => ({ id, type: 'story', by: 'whoishiring', title, kids, time, score: 100, descendants: kids.length, tags: ['story', 'ask_hn', 'author_whoishiring'] })
  const out = [
    thread(HIRING + 200, `Ask HN: Who wants to be hired? (${month(now)})`, [], at),
    thread(HIRING + 100, `Ask HN: Freelancer? Seeking freelancer? (${month(now)})`, [], at),
    thread(HIRING, `Ask HN: Who is hiring? (${month(now)})`, JOBS.map((_, i) => HIRING + 1 + i), at),
    thread(40000100, `Ask HN: Who is hiring? (${month(before(now))})`, [40000101], old),
    { id: 40000101, type: 'comment', by: 'old', parent: 40000100, time: old, text: 'Omega Ltd | Engineer | Paris | ONSITE' },
  ]
  JOBS.forEach((text, i) => out.push({ id: HIRING + 1 + i, type: 'comment', by: `poster${i + 1}`, parent: HIRING, time: at + i, text }))
  STORIES.forEach(([title, score, descendants], i) => out.push({ id: STORY + i, type: 'story', by: `maker${i + 1}`, title: `Show HN: ${title}`, score, descendants, time: at - i * 60, url: `https://example.com/show/${i + 1}`, tags: ['story', 'show_hn', `author_maker${i + 1}`] }))
  return out
}

const iso = time => new Date(time * 1000).toISOString()
const withoutTags = ({ tags, ...item }) => item

/** What a path of either API is answered: a status and a body. */
export function answer(path, query, all) {
  const byId = id => all.find(x => String(x.id) === String(id))
  let m
  if (path === '/user/whoishiring.json') return [200, { id: 'whoishiring', created: 1304108588, karma: 1, submitted: all.filter(x => x.by === 'whoishiring').map(x => x.id) }]
  if (path === '/showstories.json') return [200, all.filter(x => x.tags?.includes('show_hn')).map(x => x.id)]
  if (path === '/askstories.json') return [200, all.filter(x => x.tags?.includes('ask_hn')).map(x => x.id)]
  // The official API answers `null` for an item it does not have.
  if ((m = /^\/item\/(\d+)\.json$/.exec(path))) return [200, byId(m[1]) ? withoutTags(byId(m[1])) : null]
  if ((m = /^\/items\/(\d+)$/.exec(path))) {
    const tree = x => ({ id: x.id, type: x.type, author: x.by, title: x.title ?? null, url: x.url ?? null, text: x.text ?? null, points: x.score ?? null, parent_id: x.parent ?? null, story_id: x.parent ?? x.id, created_at: iso(x.time), created_at_i: x.time, children: (x.kids ?? []).map(byId).filter(Boolean).map(tree) })
    return byId(m[1]) ? [200, tree(byId(m[1]))] : [404, { status: 404, error: 'Not Found' }]
  }
  if (path === '/search' || path === '/search_by_date') {
    // `tags` is a list of terms that must all hold; a term in brackets holds when any of its parts does.
    const terms = (query.get('tags') ?? '').match(/\([^)]*\)|[^,]+/g) ?? []
    const words = (query.get('query') ?? '').toLowerCase().split(/\s+/).filter(Boolean).map(w => w.replace(/^"|"$/g, ''))
    const found = all.filter(x => x.tags && terms.every(t => t.replace(/[()]/g, '').split(',').some(part => x.tags.includes(part.trim()) || part.trim() === `story_${x.id}`)) && words.every(w => x.title.toLowerCase().includes(w)))
      .sort((a, b) => (path === '/search' ? b.score - a.score || b.time - a.time : b.time - a.time || b.id - a.id))
    const per = Math.max(1, Math.min(1000, Number(query.get('hitsPerPage')) || 20)), page = Math.max(0, Number(query.get('page')) || 0)
    const hits = found.slice(page * per, (page + 1) * per).map(x => ({ objectID: String(x.id), story_id: x.id, title: x.title, author: x.by, url: x.url ?? null, points: x.score, num_comments: x.descendants, created_at: iso(x.time), created_at_i: x.time, _tags: [...x.tags, `story_${x.id}`] }))
    return [200, { hits, nbHits: found.length, page, nbPages: Math.ceil(found.length / per), hitsPerPage: per, query: query.get('query') ?? '' }]
  }
  return [404, { status: 404, error: 'Not Found' }]
}

/** Start it on a free port of this machine. */
export async function start() {
  const all = items()
  const requests = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    // With or without the real APIs' /v0 or /api/v1.
    const path = url.pathname.replace(/^\/(v0|api\/v1)(?=\/)/, '')
    requests.push(`${req.method} ${url.pathname}${url.search}`)
    const [status, body] = req.method === 'GET' ? answer(path, url.searchParams, all) : [404, { status: 404, error: 'Not Found' }]
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return { url, settings: { baseUrl: url }, requests, reset: () => { requests.length = 0 }, problems: () => (requests.length ? [] : ['the stand-in for Hacker News received no request: the setting `baseUrl` was not used']), close: () => new Promise(r => server.close(r)) }
}
