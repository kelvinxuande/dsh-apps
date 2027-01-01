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
//
// A task whose request asks for a summary of each post passes `expectSummaries: true`, which refuses
// one post's comments once, so that the check sees a failed summary and retries it, and holds the build
// to asking for each post's comments once: saved summaries are not written again when the app reopens.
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
/**
 * The top-level comments every Show HN story carries, as the real API gives them: `kids` are the direct
 * replies alone, so a story's `kids` are fewer than its `descendants`, which counts the whole thread.
 * A two-line summary of a post is written from these and the title, so asking for them is asking for a
 * summary's input, and refusing one refuses exactly one summary (`expectSummaries` below).
 */
export const SAID = ['I have wanted this for years.', 'How does it handle large files?', 'The code reads cleanly, and the README sold me.']
/** Where a story's comment ids start, clear of the story ids above them. */
const COMMENT = STORY + 1000
/** The story whose first ask for a summary's input is refused, when a task asks for the summary assertions: the last of the top 20, so a build that summarises only the first few fails too. */
export const FAIL_STORY = STORY + 19

const month = (d = new Date()) => d.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const before = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 15))

/** Every thread and story: the official API's item, and its tags in the search API. */
export function items(now = new Date()) {
  const current = Math.floor(now.getTime() / 1000)
  const at = current - 600
  // The digest reads today's local stories. Keep the fixture in that day even just after midnight.
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000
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
  STORIES.forEach(([title, score, descendants], i) => {
    const kids = SAID.slice(0, Math.min(descendants, SAID.length)).map((_, k) => COMMENT + i * 10 + k)
    const posted = Math.max(midnight, at - i * 60)
    out.push({ id: STORY + i, type: 'story', by: `maker${i + 1}`, title: `Show HN: ${title}`, score, descendants, kids, time: posted, url: `https://example.com/show/${i + 1}`, tags: ['story', 'show_hn', `author_maker${i + 1}`] })
    kids.forEach((id, k) => out.push({ id, type: 'comment', by: `reader${k + 1}`, parent: STORY + i, time: Math.min(current, posted + k + 1), text: SAID[k] }))
  })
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

/**
 * What is wrong with what the service received, given a task that asks for the summaries
 * (`expectSummaries`): how often each story's summary input — its comment tree, or a comment of its
 * own — was asked for. The refused ask and the retry that follows it are the failing story's two; a
 * story asked for twice is one summarised again, which saved summaries rule out.
 */
export function problemsOf(requests, inputAsks, { expectSummaries = false, failStory = FAIL_STORY } = {}) {
  if (!requests.length) return ['the stand-in for Hacker News received no request: the setting `baseUrl` was not used']
  if (!expectSummaries) return []
  const out = []
  const missing = STORIES.slice(0, 20).filter(([, , count], i) => count && !inputAsks.has(STORY + i))
  if (missing.length) out.push('missing discussion input for ' + missing.length + ' of the top 20 posts')
  const failing = inputAsks.get(failStory) ?? 0
  if (!failing) out.push(`the service was never asked for story ${failStory}'s comments, which a summary of it is written from, so nothing it showed under that post came from the post`)
  else if (failing < 2) out.push(`story ${failStory}'s comments were asked for once and that ask was refused, so the retry of its failed summary never reached the service`)
  else if (failing > 2) out.push(`story ${failStory}'s comments were asked for ${failing} times, where the refused ask and its retry are two: summaries are saved, so reopening the app must not summarise it again`)
  const again = [...inputAsks].filter(([id, n]) => id !== failStory && n > 1).sort((a, b) => b[1] - a[1])
  if (again.length) out.push(`${again.length} post(s) had their summary's input asked for more than once (story ${again[0][0]}: ${again[0][1]} times): summaries are saved, so reopening the app must not summarise them again`)
  return out
}

/** Start it on a free port of this machine. */
export async function start({ expectSummaries = false, failStory = FAIL_STORY } = {}) {
  const all = items()
  const requests = []
  /** How often each story's summary input was asked for, by story id. */
  const inputAsks = new Map()
  // Several distinct official API comments belong to one summary. Re-reading
  // the same comment, or switching from a tree to items, starts another pass.
  const comments = new Map()
  let refused = false
  let repeatedBeforeClick = false
  const parentOf = new Map(all.filter(x => x.type === 'comment').map(x => [x.id, x.parent]))
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    // With or without the real APIs' /v0 or /api/v1.
    const path = url.pathname.replace(/^\/(v0|api\/v1)(?=\/)/, '')
    requests.push(`${req.method} ${url.pathname}${url.search}`)
    // A summary's input is the post's comments: the search API's tree of one story carries them, and the
    // official API's comment items are them. The story's own item is not, since the official API's list
    // gives ids alone, so every build asks for it to show the post at all.
    const tree = /^\/items\/(\d+)$/.exec(path)?.[1]
    const item = /^\/item\/(\d+)\.json$/.exec(path)?.[1]
    const asked = tree !== undefined ? Number(tree) : item !== undefined ? parentOf.get(Number(item)) : undefined
    if (asked !== undefined) {
      const seen = comments.get(asked) ?? new Set()
      if (!item || !seen.size || seen.has(item) || seen.has('tree')) {
        inputAsks.set(asked, (inputAsks.get(asked) ?? 0) + 1)
        seen.clear()
      }
      seen.add(item ?? 'tree')
      comments.set(asked, seen)
    }
    // One summary is refused once, so that the check sees the failed post, its retry, and the list beside it.
    if (expectSummaries && asked === failStory && !refused) {
      refused = true
      res.writeHead(503, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ status: 503, error: 'Service Unavailable' }))
    }
    const [status, body] = req.method === 'GET' ? answer(path, url.searchParams, all) : [404, { status: 404, error: 'Not Found' }]
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  // Each bundle is tried in turn against this one stand-in (`app-check.mjs`), so a trial must start
  // with nothing asked for and nothing yet refused.
  const reset = () => { requests.length = 0; inputAsks.clear(); comments.clear(); refused = false; repeatedBeforeClick = false }
  const beforeStep = step => {
    // Parallel reads of different comments belong to the same pass. Only a repeated
    // comment or a second tree read starts another pass (tracked by inputAsks).
    if (step.action === 'click' && step.text === 'Retry summary' && (inputAsks.get(failStory) ?? 0) > 1) repeatedBeforeClick = true
  }
  return { url, settings: { baseUrl: url }, requests, reset, ...(expectSummaries ? { beforeStep } : {}),
    problems: () => [...problemsOf(requests, inputAsks, { expectSummaries, failStory }),
      ...(repeatedBeforeClick ? ['the failed comment read was retried before the user clicked Retry summary'] : [])],
    close: () => new Promise(r => server.close(r)) }
}
