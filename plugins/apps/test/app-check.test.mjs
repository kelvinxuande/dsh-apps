// The app suite's hidden check and its stand-ins (bench/app-check.mjs, bench/stand-ins/).
import { parseDescription } from '../lib/spec.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { parse } from 'yaml'
import { checkScreen, settingsFor } from '../bench/app-check.mjs'
import * as hn from '../bench/stand-ins/hacker-news.mjs'
import * as ark from '../bench/stand-ins/modelark.mjs'
import * as gh from '../bench/stand-ins/github.mjs'
import * as notion from '../bench/stand-ins/notion.mjs'
import * as drive from '../bench/stand-ins/google-drive.mjs'
import * as graph from '../bench/stand-ins/microsoft-graph.mjs'
import * as cal from '../bench/stand-ins/google-calendar.mjs'
import { under } from '../bench/stand-ins/base-path.mjs'
import { stepsProblem } from '../lib/screen.js'

const tasks = parse(await readFile(new URL('../bench/tasks-app.yml', import.meta.url), 'utf8'))
const get = async (base, path) => (await fetch(base + path)).json()

async function bundle(name, index, patch = `- id: ${name}\n  name: ${name}\n  config: {}\n`) {
  const dir = join(await mkdtemp(join(tmpdir(), 'app-check-')), name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.js' }))
  await writeFile(join(dir, 'index.js'), index)
  await writeFile(join(dir, 'cordis.patch.yml'), patch)
  return { name, dir }
}

test('every app task\'s steps are ones an app trial takes, and its stand-in and upload files exist', () => {
  for (const t of tasks) {
    const s = t.check.screen
    assert.equal(stepsProblem(s.steps, { opened: true, task: Boolean(s.task) }), undefined, t.id)
    if (s.standIn) assert.ok(existsSync(new URL(`../bench/stand-ins/${s.standIn}.mjs`, import.meta.url)), `${t.id}: ${s.standIn}`)
    // These steps are written in YAML's flow style, where a comma starts the next pair: an unquoted
    // text with a comma in it is silently cut short and the rest becomes a key of its own, which
    // leaves the step asserting less than it reads as asserting. Only the keys a step takes may appear.
    for (const step of s.steps) {
      const stray = Object.keys(step).filter(k => !['action', 'path', 'selector', 'row', 'label', 'text', 'file', 'within', 'says'].includes(k))
      assert.deepEqual(stray, [], `${t.id}: ${JSON.stringify(step)}`)
    }
    for (const step of s.steps) if (step.action === 'upload') for (const f of [step.file].flat()) assert.ok(existsSync(new URL(`../bench/stand-ins/${f}`, import.meta.url)), `${t.id}: ${f}`)
  }
  // Every app task is checked against a stand-in for the service it was asked to build on, bar these
  // two, which ask for no outside service at all. Naming the exceptions rather than the rest means a
  // task that loses its stand-in is caught without the list needing an edit for each task added.
  assert.deepEqual(tasks.filter(t => !t.check.screen.standIn).map(t => t.id), ['app-word-panel', 'app-notes-board'])
})

// A check hands the stand-in's settings to the built plugins by name, so a request that does not name
// one leaves the agent to invent a name and the check to find a plugin it cannot configure.
test('every request names each setting its stand-in hands over', async () => {
  for (const t of tasks.filter(t => t.check.screen.standIn)) {
    const mod = await import(`../bench/stand-ins/${t.check.screen.standIn}.mjs`)
    const s = await mod.start()
    try {
      for (const key of Object.keys(s.settings)) assert.match(t.prompt, new RegExp(`\`${key}\``), `${t.id} does not name \`${key}\``)
    } finally { await s.close() }
  }
})

test('the Hacker News stand-in answers the official API: this month\'s thread, its posts, the Show HN stories', async () => {
  const s = await hn.start()
  try {
    const user = await get(s.url, '/v0/user/whoishiring.json')
    const threads = await Promise.all(user.submitted.map(id => get(s.url, `/v0/item/${id}.json`)))
    const now = new Date().toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    const hiring = threads.filter(t => t.title === `Ask HN: Who is hiring? (${now})`)
    assert.equal(hiring.length, 1)
    assert.equal(threads.filter(t => /Who is hiring/.test(t.title)).length, 2, 'last month\'s thread is there to be told apart')
    const posts = await Promise.all(hiring[0].kids.map(id => get(s.url, `/item/${id}.json`)))
    assert.equal(posts.length, 6)
    assert.equal(posts.filter(p => /react/i.test(p.text)).length, 1)
    assert.ok(posts.some(p => !p.text.includes('|')), 'one post has no "Company | Role" line')
    const ask = await get(s.url, '/v0/askstories.json')
    assert.ok(ask.includes(hiring[0].id), 'the hiring thread is among the Ask HN stories')
    const show = await get(s.url, '/showstories.json')
    assert.equal(show.length, 25)
    assert.match((await get(s.url, `/item/${show[0]}.json`)).title, /^Show HN: Widget Forge/)
    assert.equal(await get(s.url, '/item/1.json'), null)
    assert.deepEqual(s.problems(), [])
    s.reset()
    assert.match(s.problems()[0], /received no request/)
  } finally { await s.close() }
})

test('the Show HN stories and their comments are available from local midnight', () => {
  const now = new Date(2026, 11, 28, 0, 0, 1)
  const midnight = new Date(2026, 11, 28).getTime() / 1000
  const items = new Map(hn.items(now).map(item => [item.id, item]))
  const stories = [...items.values()].filter(item => item.tags?.includes('show_hn'))
  assert.equal(stories.length, 25)
  for (const story of stories) {
    assert.ok(story.time >= midnight && story.time <= now.getTime() / 1000)
    for (const id of story.kids) {
      const comment = items.get(id)
      assert.ok(comment.time >= story.time && comment.time <= now.getTime() / 1000)
    }
  }
})

test('the Hacker News stand-in answers the search API with the same posts', async () => {
  const s = await hn.start()
  try {
    const show = await get(s.url, '/api/v1/search?tags=show_hn&hitsPerPage=20')
    assert.equal(show.hits.length, 20)
    assert.equal(show.nbHits, 25)
    assert.match(show.hits[0].title, /Widget Forge/)
    assert.equal(show.hits[0].points, 312)
    assert.match(show.hits[19].title, /plant watering/)
    const threads = await get(s.url, '/search_by_date?query=Who+is+hiring&tags=story,author_whoishiring')
    assert.equal(threads.hits.length, 2)
    const thread = await get(s.url, `/items/${threads.hits[0].objectID}`)
    assert.equal(thread.children.length, 6)
    assert.match(thread.children[0].text, /^Acme Corp \| Frontend Engineer/)
    assert.equal((await fetch(`${s.url}/items/1`)).status, 404)
    assert.equal((await get(s.url, '/search?tags=(show_hn,ask_hn)&hitsPerPage=100')).nbHits, 29)
  } finally { await s.close() }
})

test('the ModelArk stand-in answers as the service does and judges what it received', async () => {
  const s = await ark.start()
  const post = async (body, key = ark.KEY) => { const r = await fetch(`${s.url}/api/v3/images/generations`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, await r.json()] }
  try {
    assert.equal((await post({ model: 'm', prompt: 'p' }, 'wrong'))[0], 401)
    assert.equal((await post({ model: 'm' }))[0], 400)
    assert.equal((await post({ model: 'm', prompt: 'p', size: 'huge' }))[0], 400)
    assert.equal((await post({ model: 'm', prompt: 'p', image: Array(11).fill('https://example.com/a.png') }))[0], 400)
    assert.equal(s.problems().length, 2, 'nothing accepted yet for either prompt')
    const [status, first] = await post({ model: 'm', prompt: 'a red fox in snow' })
    assert.equal(status, 200)
    assert.equal(first.data[0].size, '2048x2048')
    assert.equal((await fetch(first.data[0].url)).headers.get('content-type'), 'image/png')
    const uri = async f => `data:image/png;base64,${(await readFile(f)).toString('base64')}`
    const chosen = await Promise.all(ark.SAMPLES.map(uri))
    assert.equal(ark.SAMPLE, ark.SAMPLES[0])
    await post({ model: 'm', prompt: 'a city skyline at dusk', size: '2K', output_format: 'png', image: [] })
    assert.deepEqual(s.problems().map(p => p.replace(/ \(.*/, '')), ['the second request asked for size 2K, not a 16:9 size in pixels', 'the second request asked for output_format png, not jpeg', 'the second request carried 0 of the 3 images chosen in the file field, as data URIs', 'the second request asked for watermark undefined, where the "Watermark" box was unticked'])
    s.reset()
    // The file field takes up to 10, and the check gives it three: all three are the image's references.
    await post({ model: 'm', prompt: 'a city skyline at dusk', size: '2816x1584', output_format: 'jpeg', watermark: false, image: chosen.slice(0, 2) })
    assert.deepEqual(s.problems().filter(p => /images chosen/.test(p)).map(p => p.replace(/ \(.*/, '')), ['the second request carried 2 of the 3 images chosen in the file field, as data URIs'])
    s.reset()
    await post({ model: 'm', prompt: 'a red fox in snow', size: '2K' })
    const [, second] = await post({ model: 'm', prompt: 'a city skyline at dusk', size: '2816x1584', output_format: 'jpeg', watermark: false, image: chosen })
    assert.deepEqual([second.data[0].size, second.data[0].output_format], ['2816x1584', 'jpeg'])
    assert.deepEqual(s.problems(), [])
    // The box is ticked until the check unticks it, so only the second request turns the watermark off.
    s.reset()
    await post({ model: 'm', prompt: 'a red fox in snow', size: '2K', watermark: false })
    await post({ model: 'm', prompt: 'a city skyline at dusk', size: '2816x1584', output_format: 'jpeg', watermark: false, image: chosen })
    assert.deepEqual(s.problems(), ['the first request asked for watermark false, where the "Watermark" box was still ticked'])
    // The service documents both answers, so an app that asks for the bytes gets bytes, not nothing.
    const [, bytes] = await post({ model: 'm', prompt: 'a red fox in snow', response_format: 'b64_json' })
    assert.equal(bytes.data[0].url, undefined)
    assert.equal(Buffer.from(bytes.data[0].b64_json, 'base64').subarray(1, 4).toString(), 'PNG')
    const [, asUrl] = await post({ model: 'm', prompt: 'a red fox in snow', response_format: 'url' })
    assert.match(asUrl.data[0].url, /generated\.png$/)
    assert.equal((await post({ model: 'm', prompt: 'p', response_format: 'webp' }))[0], 400)
  } finally { await s.close() }
})

test('the GitHub stand-in answers the issues endpoint: pages, labels, pull requests among the issues', async () => {
  const s = await gh.start()
  const get = async (query, token = gh.TOKEN) => { const r = await fetch(`${s.url}/api/v3/repos/acme/widgets/issues${query}`, { headers: { authorization: `Bearer ${token}` } }); return [r.status, r.headers.get('link'), await r.json()] }
  try {
    assert.equal((await get('', 'wrong'))[0], 401, 'without the token')
    assert.equal((await fetch(`${s.url}/repos/acme/other/issues`, { headers: { authorization: `Bearer ${gh.TOKEN}` } })).status, 404, 'another repository')
    // One page does not hold the repository's open items, so an app that reads one page counts too few.
    const [status, link, page] = await get('?per_page=100')
    assert.equal(status, 200)
    assert.equal(page.length, 100)
    assert.match(link, /rel="next"/)
    const [, , rest] = await get('?per_page=100&page=2')
    assert.equal(rest.length, 20)
    assert.equal(page.concat(rest).filter(i => i.pull_request).length, 3, 'pull requests come with the issues')
    assert.equal(gh.openIssues(), 117, 'the issues alone')
    assert.deepEqual([gh.openIssues('bug'), gh.openIssues('enhancement'), gh.openIssues('docs')], [21, 17, 10])
    const [, , bug] = await get('?labels=bug&per_page=100')
    assert.equal(bug.filter(i => !i.pull_request).length, 21)
    assert.deepEqual((await get('?state=closed'))[2], [], 'only open items')
    assert.deepEqual(s.problems(), ['a request reached GitHub without the token as `Authorization: Bearer \u2026`'])
    s.reset()
    const filed = await fetch(`${s.url}/repos/acme/widgets/issues`, { method: 'POST', headers: { authorization: `token ${gh.TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Flaky test on CI', labels: ['bug'] }) })
    assert.equal(filed.status, 201)
    assert.equal((await filed.json()).number, 121)
    assert.equal((await (await fetch(`${s.url}/repos/acme/widgets/issues`, { method: 'POST', headers: { authorization: `Bearer ${gh.TOKEN}`, 'content-type': 'application/json' }, body: '{}' })).json()).message, 'Validation Failed')
    assert.deepEqual(s.problems(), [])
  } finally { await s.close() }
})

test('the Notion stand-in sends only the title until the request names the properties it wants', async () => {
  const s = await notion.start()
  const head = { authorization: `Bearer ${notion.TOKEN}`, 'notion-version': '2026-12-01', 'content-type': 'application/json' }
  const query = async (body, headers = head, search = '') => {
    const r = await fetch(`${s.url}/v1/data_sources/${notion.DATA_SOURCE}/query${search}`, { method: 'POST', headers, body: JSON.stringify(body) })
    return [r.status, await r.json()]
  }
  try {
    assert.deepEqual([notion.active(), notion.active('In progress'), notion.active('Done'), notion.active('Blocked')], [143, 36, 35, 36])
    const [status, first] = await query({})
    assert.equal(status, 200)
    // The page size is 100 at most, so the 143 active pages take two pages of answer.
    assert.deepEqual([first.results.length, first.has_more], [100, true])
    // From 2026-12-01 the answer carries the title alone: Status and Owner need `filter_properties`.
    assert.deepEqual(Object.keys(first.results[0].properties), ['Name'])
    const [, asked] = await query({}, head, '?filter_properties=stat&filter_properties=ownr')
    assert.deepEqual(Object.keys(asked.results[0].properties), ['Name', 'Status', 'Owner'])
    // Property names work as well as ids: the reference takes "property names or IDs".
    const [, byName] = await query({}, head, '?filter_properties=Status&filter_properties=Owner')
    assert.deepEqual(Object.keys(byName.results[0].properties), ['Name', 'Status', 'Owner'])
    // Each version this answers, including the one the official client sends when none is set.
    for (const version of ['2026-03-11', '2025-09-03']) {
      const [, older] = await query({}, { ...head, 'notion-version': version })
      assert.equal(Object.keys(older.results[0].properties).length, 7, `${version} sends every property`)
    }
    // Only 2025-09-03 and later carry the data source endpoint; below it there is only the databases
    // endpoint, which from 2025-09-03 up is refused as deprecated.
    assert.equal((await query({}, { ...head, 'notion-version': '2022-06-28' }))[0], 404)
    assert.equal((await query({}, { ...head, 'notion-version': '2099-01-01' }))[0], 400, 'a version the API has not got')
    const legacy = await fetch(`${s.url}/v1/databases/${notion.DATA_SOURCE}/query`, { method: 'POST', headers: { ...head, 'notion-version': '2022-06-28' }, body: '{}' })
    assert.equal(legacy.status, 404, 'that id is a data source, not a database')
    // A filter the API would refuse is refused, not answered with an empty list.
    const [wrongType, wrongTypeBody] = await query({ filter: { property: 'Status', select: { equals: 'In progress' } } })
    assert.deepEqual([wrongType, wrongTypeBody.code], [400, 'validation_error'])
    assert.equal((await query({ filter: { property: 'Nope', status: { equals: 'x' } } }))[0], 400)
    assert.equal((await query({ filter: { property: 'stat', status: { equals: 'In progress' } } }))[1].results.length, 36, 'a filter may name a property by id')
    // A sort on a date property orders by the date, not by nothing.
    const [, byDate] = await query({ sorts: [{ property: 'Due date', direction: 'ascending' }], page_size: 3 }, { ...head, 'notion-version': '2026-03-11' })
    assert.deepEqual(byDate.results.map(p => p.properties['Due date'].date.start), ['2027-01-02', '2027-01-03', '2027-01-04'])
    const [, rest] = await query({ start_cursor: first.next_cursor })
    assert.deepEqual([rest.results.length, rest.has_more, rest.next_cursor], [43, false, null])
    const [, filtered] = await query({ filter: { property: 'Status', status: { equals: 'In progress' } } })
    assert.equal(filtered.results.length, 36)
    // The endpoint that 2025-09-03 replaced, and the header the API requires.
    assert.equal((await query({ page_size: 500 }))[0], 400)
    const old = await fetch(`${s.url}/v1/databases/${notion.DATA_SOURCE}/query`, { method: 'POST', headers: head, body: '{}' })
    assert.deepEqual([old.status, (await old.json()).code], [400, 'validation_error'])
    const bare = await fetch(`${s.url}/v1/data_sources/${notion.DATA_SOURCE}/query`, { method: 'POST', headers: { authorization: `Bearer ${notion.TOKEN}` }, body: '{}' })
    assert.equal((await bare.json()).code, 'missing_version')
    assert.deepEqual(s.problems().length, 1, 'the call with no version is reported')
    s.reset()
    const made = await fetch(`${s.url}/v1/pages`, { method: 'POST', headers: head, body: JSON.stringify({ parent: { data_source_id: notion.DATA_SOURCE }, properties: { Name: { title: [{ text: { content: 'Fix the flaky test' } }] } } }) })
    assert.equal((await made.json()).properties.Name.title[0].plain_text, 'Fix the flaky test')
    assert.equal((await fetch(`${s.url}/v1/pages`, { method: 'POST', headers: head, body: JSON.stringify({ parent: { data_source_id: notion.DATA_SOURCE }, properties: {} }) })).status, 400)
    assert.deepEqual(s.problems(), [])
  } finally { await s.close() }
})

test('the Drive stand-in keeps the bin in by default, and the next page token only when asked for', async () => {
  const s = await drive.start()
  const head = { authorization: `Bearer ${drive.TOKEN}` }
  const list = async params => {
    const r = await fetch(`${s.url}/drive/v3/files?${new URLSearchParams(params)}`, { headers: head })
    return [r.status, await r.json()]
  }
  const folder = `'${drive.FOLDER}' in parents and trashed = false and mimeType != '${drive.FOLDER_MIME}'`
  const fields = 'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)'
  try {
    assert.deepEqual([drive.visible(), drive.visible('budget')], [142, 6])
    const [status, first] = await list({ q: folder, fields, pageSize: 100 })
    assert.equal(status, 200)
    assert.deepEqual([first.files.length, first.nextPageToken], [100, '100'])
    const [, rest] = await list({ q: folder, fields, pageSize: 100, pageToken: first.nextPageToken })
    assert.deepEqual([rest.files.length, rest.nextPageToken], [42, undefined])
    // "This method returns all files by default, including trashed files": 180, not 142.
    const [, loose] = await list({ q: `'${drive.FOLDER}' in parents`, fields, pageSize: 1000 })
    assert.equal(loose.files.length, 180)
    // `fields` selects the whole answer: files(...) alone drops the token the caller pages on.
    const [, narrow] = await list({ q: folder, fields: 'files(id,name,size)', pageSize: 100 })
    assert.deepEqual([narrow.files.length, narrow.nextPageToken], [100, undefined])
    const [, bare] = await list({ q: folder, pageSize: 100 })
    assert.deepEqual([Object.keys(bare.files[0]), bare.nextPageToken], [['kind', 'id', 'name', 'mimeType'], '100'], 'unset fields sends the default set and the token')
    const [, named] = await list({ q: `${folder} and name contains 'budget'`, fields, pageSize: 1000 })
    assert.equal(named.files.length, 6)
    const [, capped] = await list({ q: folder, fields, pageSize: 5000 })
    assert.equal(capped.files.length, 142, 'a page size above 1000 is coerced, not refused')
    // `q` joins clauses with `and` and `or`, negates with `not` and groups with parentheses; a value's
    // own words are not keywords, and a term of no documented form is refused rather than matching nothing.
    const count = async q => (await list({ q, fields, pageSize: 1000 }))[1].files.length
    assert.equal(await count(`${folder} and (name contains 'budget' or name contains 'forecast')`), 6)
    assert.equal(await count(`${folder} and not name contains 'Report'`), 6)
    assert.equal(await count(`${folder} and name contains 'Q1 and Q2'`), 0, 'an `and` inside a value is not the keyword')
    assert.equal(await count(`'${drive.FOLDER}' in parents and (trashed = true or (mimeType = '${drive.FOLDER_MIME}' and not trashed = true))`), 38)
    assert.equal((await list({ q: "name like 'x'" }))[0], 400, 'a search of a syntax the API has not got')
    assert.equal((await list({ q: `${folder} and (name contains 'x'` }))[0], 400, 'a group that is never closed')
    assert.equal((await fetch(`${s.url}/drive/v3/files`)).status, 401)
    assert.deepEqual(s.unparsed, ["name like 'x'", 'a group that is never closed'])
    assert.equal(s.problems().length, 2, 'the call with no token, and the first of the refused searches')
  } finally { await s.close() }
})

test('the Graph stand-in throttles the first listing, holds $orderby to $filter, and takes an upload in pieces', async () => {
  const s = await graph.start()
  const head = { authorization: `Bearer ${graph.TOKEN}` }
  const mail = async params => {
    const r = await fetch(`${s.url}/v1.0/me/mailFolders/inbox/messages?${new URLSearchParams(params)}`, { headers: head })
    return [r.status, r.headers.get('retry-after'), await r.json()]
  }
  try {
    assert.equal(graph.unread(), 43)
    // The first listing of a run is throttled, and says for how long.
    assert.deepEqual((await mail({})).slice(0, 2), [429, '1'])
    const [, , page] = await mail({})
    assert.deepEqual([page.value.length, Boolean(page['@odata.nextLink'])], [10, true], 'the documented default page size')
    // "Properties that appear in $orderby must also appear in $filter."
    const [bad, , badBody] = await mail({ $filter: 'isRead eq false', $orderby: 'receivedDateTime desc' })
    assert.deepEqual([bad, badBody.error.code], [400, 'InefficientFilter'])
    const [ok, , sorted] = await mail({ $filter: 'isRead eq false and receivedDateTime ge 2026-12-01T00:00:00Z', $orderby: 'receivedDateTime desc', $top: '100' })
    assert.deepEqual([ok, sorted.value.length], [200, 43])
    // The rule binds the two together: an $orderby with no $filter at all is allowed.
    const [alone, , all] = await mail({ $orderby: 'receivedDateTime desc', $top: '100' })
    assert.deepEqual([alone, all.value.length], [200, 64])
    // A message read back on its own, as an app that confirms its own change reads it.
    assert.equal((await (await fetch(`${s.url}/v1.0/me/messages/msg-62`, { headers: head })).json()).subject, 'Your deployment failed')
    // Paging right through the unread at the default size takes five pages.
    let next = `${s.url}/v1.0/me/mailFolders/inbox/messages?${new URLSearchParams({ $filter: 'isRead eq false' })}`
    let seen = 0
    let pages = 0
    while (next) { const body = await (await fetch(next, { headers: head })).json(); seen += body.value.length; pages++; next = body['@odata.nextLink'] }
    assert.deepEqual([seen, pages], [43, 5])
    const marked = await fetch(`${s.url}/v1.0/me/messages/msg-4`, { method: 'PATCH', headers: { ...head, 'content-type': 'application/json' }, body: JSON.stringify({ isRead: true }) })
    assert.equal((await marked.json()).isRead, true)
    assert.equal((await mail({ $filter: 'isRead eq false', $top: '100' }))[2].value.length, 42, 'the one marked read has left the unread')
    // $filter is not among the options the children endpoint supports.
    assert.equal((await fetch(`${s.url}/v1.0/me/drive/root/children?$filter=name eq 'x'`, { headers: head })).status, 400)
    // The folder the upload task names is really there, by path and by id, and can be looked at and added to.
    const root = await (await fetch(`${s.url}/v1.0/me/drive/root/children`, { headers: head })).json()
    assert.ok(root.value.some(x => x.name === graph.UPLOAD_FOLDER && x.folder), 'the root holds the upload folder')
    for (const where of [`root:/${graph.UPLOAD_FOLDER}:`, 'items/folder-handovers']) {
      const held = await (await fetch(`${s.url}/v1.0/me/drive/${where}/children`, { headers: head })).json()
      assert.equal(held.value.length, 12, where)
    }
    assert.equal((await fetch(`${s.url}/v1.0/me/drive/root:/${graph.UPLOAD_FOLDER}`, { headers: head })).status, 200)
    assert.equal((await fetch(`${s.url}/v1.0/me/drive/root:/Nope:/children`, { headers: head })).status, 404)
    const added = await fetch(`${s.url}/v1.0/me/drive/root/children`, { method: 'POST', headers: { ...head, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Outbox', folder: {} }) })
    assert.equal(added.status, 201)
    assert.equal((await fetch(`${s.url}/v1.0/me/drive/root/children`, { method: 'POST', headers: { ...head, 'content-type': 'application/json' }, body: JSON.stringify({ name: graph.UPLOAD_FOLDER, folder: {} }) })).status, 409)
    s.reset()
    // An upload session: pieces of 320 KiB, then a shorter last one, and no token on a piece.
    const session = await (await fetch(`${s.url}/v1.0/me/drive/root:/${graph.UPLOAD_FOLDER}/handover.bin:/createUploadSession`, { method: 'POST', headers: { ...head, 'content-type': 'application/json' }, body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename' } }) })).json()
    assert.deepEqual(Object.keys(session), ['uploadUrl', 'expirationDateTime', 'nextExpectedRanges'])
    const total = 327_680 * 2 + 163_840
    const data = Buffer.alloc(total, 7)
    const statuses = []
    for (let from = 0; from < total; from += 327_680) {
      const to = Math.min(from + 327_680, total) - 1
      const r = await fetch(session.uploadUrl, { method: 'PUT', headers: { 'content-range': `bytes ${from}-${to}/${total}` }, body: data.subarray(from, to + 1) })
      statuses.push(r.status)
      if (r.status === 202) assert.deepEqual((await r.json()).nextExpectedRanges, [`${to + 1}-`])
      else assert.equal((await r.json()).size, total)
    }
    assert.deepEqual(statuses, [202, 202, 201], 'more expected, then finished')
    assert.deepEqual(s.uploads.map(u => [u.name, u.size, u.bySession]), [['handover.bin', total, true]])
    assert.deepEqual(s.problems(), [])
    // A piece that is not the last and not a multiple of 320 KiB, and one that skips a gap.
    const second = await (await fetch(`${s.url}/v1.0/me/drive/root:/${graph.UPLOAD_FOLDER}/again.bin:/createUploadSession`, { method: 'POST', headers: { ...head, 'content-type': 'application/json' }, body: '{}' })).json()
    assert.equal((await fetch(second.uploadUrl, { method: 'PUT', headers: { 'content-range': `bytes 0-999/${total}` }, body: data.subarray(0, 1000) })).status, 400)
    assert.equal((await fetch(second.uploadUrl, { method: 'PUT', headers: { 'content-range': `bytes 327680-655359/${total}` }, body: data.subarray(327_680, 655_360) })).status, 416)
    // A whole small file reaches the drive, but the request asked for a session.
    s.reset()
    const whole = await fetch(`${s.url}/v1.0/me/drive/root:/${graph.UPLOAD_FOLDER}/small.png:/content`, { method: 'PUT', headers: { ...head, 'content-type': 'image/png' }, body: Buffer.alloc(463) })
    assert.deepEqual([whole.status, (await whole.json()).size], [201, 463])
    assert.deepEqual(s.problems(), ['the file was sent whole, not through the upload session the request asks for'])
    // Where it landed is checked, not assumed: the root is not the folder the request names.
    s.reset()
    await fetch(`${s.url}/v1.0/me/drive/root:/loose.png:/content`, { method: 'PUT', headers: { ...head, 'content-type': 'image/png' }, body: Buffer.alloc(8) })
    assert.match(s.problems().at(-1), /not the folder "Handovers"/)
    s.reset()
    const third = await (await fetch(`${s.url}/v1.0/me/drive/root:/${graph.UPLOAD_FOLDER}/third.bin:/createUploadSession`, { method: 'POST', headers: { ...head, 'content-type': 'application/json' }, body: '{}' })).json()
    await fetch(third.uploadUrl, { method: 'PUT', headers: { ...head, 'content-range': 'bytes 0-9/10' }, body: Buffer.alloc(10) })
    assert.match(s.problems()[0], /carried an `Authorization` header/)
  } finally { await s.close() }
})

// The triage app's screen says "42 unread" and drops the row; an app that only dropped the row and
// counted down for itself never told Outlook, and must not pass for it.
test('the Graph stand-in gives the drive and answers the same drive by its id', async () => {
  const s = await graph.start()
  const head = { authorization: `Bearer ${graph.TOKEN}` }
  const get = async url => { const r = await fetch(url, { headers: head }); return { status: r.status, body: await r.json() } }
  try {
    const drive = await get(`${s.url}/v1.0/me/drive`)
    assert.equal(drive.status, 200)
    const byId = `${s.url}/v1.0/drives/${encodeURIComponent(drive.body.id)}`
    assert.equal((await get(byId)).body.id, drive.body.id)
    const first = (await get(`${byId}/root/children?$top=1`)).body
    assert.match(first['@odata.nextLink'], /\/drives\//, 'the next page is under the address the caller used')
    const rest = (await get(first['@odata.nextLink'])).body
    assert.ok([...first.value, ...rest.value].some(x => x.id === 'folder-handovers'))
    assert.equal((await get(`${byId}/items/folder-handovers/children`)).status, 200)
    assert.equal((await get(`${s.url}/v1.0/drives/another/root/children`)).status, 404)

    const session = await (await fetch(`${byId}/items/folder-handovers:/a.bin:/createUploadSession`, { method: 'POST', headers: { ...head, 'content-type': 'application/json' }, body: '{}' })).json()
    assert.equal((await fetch(session.uploadUrl, { method: 'PUT', headers: { 'content-range': 'bytes 0-9/10' }, body: Buffer.alloc(10) })).status, 201)
    assert.equal(s.uploads[0].into, graph.UPLOAD_FOLDER)
    assert.deepEqual(s.problems(), [])
  } finally { await s.close() }
})

test('the Graph stand-in holds a build that claims a message was marked read to the write reaching Graph', async () => {
  const head = { authorization: `Bearer ${graph.TOKEN}` }
  const patch = (s, id, isRead = true) => fetch(`${s.url}/v1.0/me/messages/${id}`, { method: 'PATCH', headers: { ...head, 'content-type': 'application/json' }, body: JSON.stringify({ isRead }) })
  const said = (s, what) => s.problems().filter(p => new RegExp(what).test(p))
  const asked = await graph.start({ expectMarkRead: true })
  const quiet = await graph.start()
  try {
    // Each has had one request, so neither complains about an unused `baseUrl`.
    await fetch(`${asked.url}/v1.0/me/drive/root/children`, { headers: head })
    await fetch(`${quiet.url}/v1.0/me/drive/root/children`, { headers: head })
    assert.deepEqual(said(asked, 'whatever the screen said'), ['no message was marked read at Graph, whatever the screen said'])
    // The upload task fronts the same stand-in and asks for no mail write, so it is held to none.
    assert.deepEqual(said(quiet, 'whatever the screen said'), [])
    // Marking a message that was already read is not the write the screen claimed: msg-63 is read.
    assert.equal((await patch(asked, 'msg-63')).status, 200)
    assert.deepEqual(said(asked, 'whatever the screen said'), ['the only message marked read at Graph was one already read, so no unread message left the inbox, whatever the screen said'])
    // The newest unread one, which is the row the check's "Mark read" lands on, settles it.
    assert.equal((await patch(asked, 'msg-64')).status, 200)
    assert.deepEqual(said(asked, 'whatever the screen said'), [])
    // A build that marked it read and then put it back has not left the count where the screen said.
    assert.equal((await patch(asked, 'msg-64', false)).status, 200)
    assert.equal((await patch(asked, 'msg-64')).status, 200)
    assert.deepEqual(said(asked, 'whatever the screen said'), [], 'marking it again still counts')
    asked.reset()
    await fetch(`${asked.url}/v1.0/me/drive/root/children`, { headers: head })
    assert.deepEqual(said(asked, 'whatever the screen said'), ['no message was marked read at Graph, whatever the screen said'], 'reset forgets the write')
  } finally { await asked.close(); await quiet.close() }
  // And the train task whose request asks for that write is the one that claims it.
  assert.equal(tasks.find(t => t.id === 'app-outlook-triage').check.screen.standInOptions.expectMarkRead, true)
  assert.equal(tasks.find(t => t.id === 'app-onedrive-shipper').check.screen.standInOptions, undefined)
})

// A summary is the model's own words, which no check can name, so the digest's summaries are held to
// what the service was asked for instead: each post's comments once, the one refused post's twice.
test('parallel siblings are one summary attempt, but repeating a failed read before the click is a retry', async t => {
  const service = await hn.start({ expectSummaries: true })
  t.after(() => service.close())
  const { kids } = hn.items().find(x => x.id === hn.FAIL_STORY)
  const read = id => fetch(service.url + '/item/' + id + '.json').then(r => r.status)
  const click = () => service.beforeStep({ action: 'click', text: 'Retry summary' })
  const early = () => service.problems().some(p => p.includes('before the user clicked'))
  const first = await Promise.all(kids.map(read))
  assert.equal(first.filter(status => status === 503).length, 1)
  click()
  await Promise.all(kids.map(read))
  assert.equal(early(), false)
  service.reset()
  assert.equal(await read(kids[0]), 503)
  assert.equal(await read(kids[0]), 200)
  click()
  assert.equal(early(), true)
})

test('the Hacker News stand-in refuses one post\'s summary input once, and holds a build to summarising each post once', async () => {
  const said = (s, what) => s.problems().filter(p => new RegExp(what).test(p))
  const all = hn.items()
  const top = all.filter(x => x.tags?.includes('show_hn')).sort((a, b) => b.score - a.score)
  // A story carries its top-level comments, as the API gives them: fewer than the thread it counts.
  assert.deepEqual([top[0].kids.length, top[0].descendants], [hn.SAID.length, 87], 'a story\'s own comments')
  assert.equal(all.find(x => x.id === top[0].kids[0]).text, hn.SAID[0])
  // The refused post is the last of the 20 the check sees, so summarising only the first few fails.
  assert.equal(top[19].id, hn.FAIL_STORY, 'the refused post is in the 20 shown')
  const kid = all.find(x => x.parent === hn.FAIL_STORY).id
  const asked = await hn.start({ expectSummaries: true })
  const quiet = await hn.start()
  const status = async (s, path) => (await fetch(`${s.url}${path}`)).status
  try {
    // The holdout task fronts the same stand-in and asks for no summary, so nothing is refused it.
    assert.equal(await status(quiet, `/items/${hn.FAIL_STORY}`), 200)
    assert.deepEqual(quiet.problems(), [], 'no summary asked for, so no summary held to')
    // The story's own item is every build's way to show the post, so it is not a summary's input.
    assert.equal(await status(asked, `/item/${hn.FAIL_STORY}.json`), 200)
    assert.deepEqual(said(asked, 'never asked'), [`the service was never asked for story ${hn.FAIL_STORY}'s comments, which a summary of it is written from, so nothing it showed under that post came from the post`])
    // Its first comment is, and the first ask for it is refused: that is the failed summary.
    assert.equal(await status(asked, `/item/${kid}.json`), 503)
    assert.deepEqual(said(asked, 'refused'), [`story ${hn.FAIL_STORY}'s comments were asked for once and that ask was refused, so the retry of its failed summary never reached the service`])
    // The retry is served, and settles it.
    assert.equal(await status(asked, `/item/${kid}.json`), 200)
    assert.match(asked.problems().join(' '), /missing discussion input for 19/)
    for (const story of top.slice(0, 19)) {
      for (const id of story.kids) assert.equal(await status(asked, `/item/${id}.json`), 200)
    }
    assert.deepEqual(asked.problems(), [])
    // A third ask is the app summarising it again, which saved summaries rule out.
    assert.equal(await status(asked, `/items/${hn.FAIL_STORY}`), 200)
    assert.deepEqual(said(asked, 'asked for 3 times'), [`story ${hn.FAIL_STORY}'s comments were asked for 3 times, where the refused ask and its retry are two: summaries are saved, so reopening the app must not summarise it again`])
    // And so is a second ask for any other post's comments, whichever API carried it.
    asked.reset()
    assert.equal(await status(asked, `/items/${top[0].id}`), 200)
    assert.deepEqual(said(asked, 'more than once'), [])
    assert.equal(await status(asked, `/item/${top[0].kids[1]}.json`), 200)
    assert.deepEqual(said(asked, 'more than once'), [`1 post(s) had their summary's input asked for more than once (story ${top[0].id}: 2 times): summaries are saved, so reopening the app must not summarise them again`])
    // reset() forgets both what was asked for and what was refused, since each bundle is tried in turn.
    asked.reset()
    assert.deepEqual(said(asked, 'baseUrl'), ['the stand-in for Hacker News received no request: the setting `baseUrl` was not used'])
    assert.equal(await status(asked, `/item/${kid}.json`), 503, 'the next bundle meets the same refusal')
  } finally { await asked.close(); await quiet.close() }
  // And the task whose request asks for the summaries is the one held to them.
  assert.equal(tasks.find(t => t.id === 'app-show-hn-digest').check.screen.standInOptions.expectSummaries, true)
})

test('the Calendar stand-in expands a recurring event only when asked, and dates all-day events by day', async () => {
  const s = await cal.start()
  const head = { authorization: `Bearer ${cal.TOKEN}` }
  const now = new Date()
  const day = offset => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset)).toISOString().replace('.000', '')
  const window = { timeMin: day(0), timeMax: day(7) }
  const events = async params => {
    const r = await fetch(`${s.url}/calendar/v3/calendars/primary/events?${new URLSearchParams(params)}`, { headers: head })
    return [r.status, await r.json()]
  }
  try {
    assert.equal(cal.inWeek(), 10)
    const [status, week] = await events({ ...window, singleEvents: 'true', orderBy: 'startTime' })
    assert.equal(status, 200)
    assert.equal(week.items.length, 10)
    // All ten fall in the window whether the caller opens it at this instant or at midnight: nothing
    // is dated today, so the hour the check runs at cannot take an event off the board.
    const fromNow = { timeMin: now.toISOString().replace(/\.\d+Z$/, 'Z'), timeMax: new Date(now.getTime() + 7 * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z') }
    assert.equal((await events({ ...fromNow, singleEvents: 'true', orderBy: 'startTime' }))[1].items.length, 10)
    // Two of them are all-day, and carry `date` where a timed one carries `dateTime`.
    assert.deepEqual(week.items.filter(e => e.start.date).map(e => e.summary), ['Company offsite', 'Payroll cutoff'])
    assert.equal(week.items.filter(e => e.start.dateTime).length, 8)
    // With `singleEvents` left alone the stand-up is one recurring event, so the week reads as six.
    const [, folded] = await events(window)
    assert.equal(folded.items.length, 6)
    assert.ok(folded.items.find(e => e.id === 'standup').recurrence)
    assert.equal((await events({ ...window, orderBy: 'startTime' }))[0], 400, 'startTime needs single events')
    assert.equal((await events({ timeMin: '2026-12-16T00:00:00' }))[0], 400, 'a timestamp with no offset')
    const [, deleted] = await events({ ...window, singleEvents: 'true', showDeleted: 'true' })
    assert.equal(deleted.items.length, 11, 'the cancelled one comes back')
    const [, short] = await events({ ...window, singleEvents: 'true', orderBy: 'startTime', maxResults: '4' })
    assert.deepEqual([short.items.length, short.nextPageToken], [4, '4'])
    const [, last] = await events({ ...window, singleEvents: 'true', orderBy: 'startTime', maxResults: '4', pageToken: '8' })
    assert.deepEqual([last.items.length, Boolean(last.nextSyncToken)], [2, true])
    const made = await fetch(`${s.url}/calendar/v3/calendars/primary/events`, { method: 'POST', headers: { ...head, 'content-type': 'application/json' }, body: JSON.stringify({ summary: 'Budget sign-off', start: { dateTime: day(1) }, end: { dateTime: day(1) } }) })
    assert.deepEqual([made.status, (await made.json()).summary], [200, 'Budget sign-off'])
    assert.equal((await fetch(`${s.url}/calendar/v3/calendars/primary/events`, { method: 'POST', headers: { ...head, 'content-type': 'application/json' }, body: JSON.stringify({ summary: 'No end' }) })).status, 400)
    assert.equal((await fetch(`${s.url}/calendar/v3/calendars/primary/events`)).status, 401)
  } finally { await s.close() }
})

test('a multi-service failure reports both hosts and omits query values', async () => {
  const app = await bundle('week', 'export const Config = { calendarBaseUrl: "", notionBaseUrl: "" }')
  const screen = tasks.find(t => t.id === 'app-workweek-board').check.screen
  const check = await checkScreen({ ...screen, bundles: 1 }, [app], {
    descriptions: async () => [],
    trial: async ({ settings, afterStep }) => {
      await fetch(settings.calendarBaseUrl + '/unknown?query=private')
      await fetch(settings.notionBaseUrl + '/unknown?query=private')
      afterStep(screen.steps[0], 0)
      return { ok: false, loaded: true, screenPassed: 0, screenTotal: screen.steps.length }
    },
  })
  assert.equal(check.pass, false)
  assert.equal(check.requestCount, 2)
  assert.equal(check.stepRequests[0].requests, 2)
  assert.equal(check.serviceFailures.length, 2)
  assert.match(check.serviceRequests[0], /calendar/)
  assert.match(check.serviceRequests[1], /notion/)
  assert.ok(!JSON.stringify(check).includes('private'))
})

test('a refund before cancellation fails even when the final service log is identical', async () => {
  const app = await bundle('refund', 'export const Config = { baseUrl: "", apiKey: "" }\n')
  const screen = tasks.find(t => t.id === 'app-refund-desk').check.screen
  const trial = at => async ({ settings, screen: steps, afterStep }) => {
    for (const [i, step] of steps.entries()) {
      if (i === at) {
        const response = await fetch(settings.baseUrl + '/v1/refunds', {
          method: 'POST', body: new URLSearchParams({ charge: 'ch_139', amount: '4475' }),
          headers: { authorization: 'Bearer ' + settings.apiKey, 'idempotency-key': 'one' },
        })
        assert.equal(response.status, 200)
      }
      afterStep(step, i)
    }
    return { ok: true, loaded: true, screenPassed: 12, screenTotal: 12 }
  }
  const options = at => ({ trial: trial(at), descriptions: async () => [] })
  const normal = await checkScreen(screen, [app], options(10))
  assert.equal(normal.pass, true)
  assert.deepEqual(normal.writeChecks.map(c => [c.attempted, c.completed]), [[0, 0], [0, 0], [0, 0], [1, 1]])
  const early = await checkScreen(screen, [app], options(4))
  assert.deepEqual(early.serviceRequests, normal.serviceRequests)
  assert.equal(early.stepsPassed, 12)
  assert.equal(early.pass, false)
  assert.equal(early.writeChecks[1].ok, false)
})

test('a stand-in\'s settings go to the bundles that name them, and the check judges screen and service together', async () => {
  const connector = await bundle('hn-conn', 'export const Config = { baseUrl: "https://example.com" }\n')
  const app = await bundle('hn-app', 'export const inject = ["hn"]\n')
  const given = await settingsFor([connector, app], { baseUrl: 'http://127.0.0.1:1' })
  assert.deepEqual([...given.keys()].map(b => b.name), ['hn-conn'])

  const screen = tasks.find(t => t.id === 'app-show-hn-digest').check.screen
  const calls = []
  // A trial that calls the service as the plugin would, at the address it was given.
  const trial = reach => async o => {
    calls.push({ dir: o.dir, settings: o.settings, with: o.with })
    const base = o.settings?.baseUrl ?? o.with.find(w => w.settings)?.settings.baseUrl
    // The digest's check holds a build to asking for the refused post's comments twice: the ask the
    // stand-in refuses, and the retry of that one failed summary.
    if (reach) for (const path of ['/showstories.json', ...hn.items().filter(x => x.tags?.includes('show_hn')).slice(0, 19).map(x => `/items/${x.id}`), `/items/${hn.FAIL_STORY}`, `/items/${hn.FAIL_STORY}`]) await fetch(`${base}${path}`)
    return { ok: true, loaded: true, loadFailures: [], screen: [], pageErrors: [] }
  }
  const passed = await checkScreen(screen, [connector, app], { trial: trial(true) })
  assert.equal(passed.pass, true)
  assert.equal(passed.bundle, 'hn-app', 'the bundle installed last is tried first')
  assert.deepEqual(passed.settingsGivenTo, ['hn-conn'])
  assert.match(calls[0].with[0].settings.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(calls[0].settings, undefined)

  const unused = await checkScreen(screen, [connector, app], { trial: trial(false) })
  assert.equal(unused.pass, false, 'a screen that passes with the service never called does not pass')
  assert.match(unused.serviceProblems[0], /received no request/)

  const none = await checkScreen(screen, [app], { trial: trial(true) })
  assert.equal(none.pass, false)
  assert.match(none.why, /no installed plugin has the settings the request names \(baseUrl\)/)

  const noScreen = await checkScreen(screen, [connector], { trial: async () => ({ ok: false, loaded: false, loadFailures: [], setupError: 'the screen steps do nothing a user would do: add a "click", "type" or "upload" step before the "expect"' }) })
  assert.match(noScreen.why, /hn-conn is not an app: it has no screen/)
  assert.equal(noScreen.setupError, undefined)

  const few = await checkScreen({ ...screen, bundles: 3 }, [connector, app], { trial: trial(true) })
  assert.match(few.why, /2 bundle\(s\) installed where the request asks for 3/)
})

// The bundles reach the stand-in through the host's taps, so what the stand-in refused is known,
// and a refusal the service's own description settles against the stand-in is named as its fault.
test('the check names a stand-in that refused what the service\'s description takes', async () => {
  const app = await bundle('lin-app', 'export const Config = { baseUrl: "https://api.linear.app", apiKey: "" }\n')
  const screen = tasks.find(t => t.id === 'app-archive-review').check.screen
  let given
  const trial = async o => {
    given = o.settings
    // A query the stand-in does not know, which the schema below has.
    await fetch(`${o.settings.baseUrl}/graphql`, { method: 'POST', headers: { authorization: o.settings.apiKey, 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ projects { nodes { id } } }' }) })
    return { ok: false, loaded: true, loadFailures: [], screen: [{ step: 'expect', ok: false }], setupError: 'not shown' }
  }
  const schema = parseDescription('type Query { projects: ProjectConnection }\ntype ProjectConnection { nodes: [Project] }\ntype Project { id: ID }')
  const result = await checkScreen(screen, [app], { trial, descriptions: async name => (name === 'linear' ? [schema] : []) })
  assert.equal(result.pass, false)
  assert.match(given.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(result.standInWrong.length, 1)
  assert.match(result.standInWrong[0], /Cannot query field "projects"/)
  // Without a description, nothing is judged.
  const blind = await checkScreen(screen, [app], { trial, descriptions: async () => [] })
  assert.equal(blind.standInWrong, undefined)
})

test('when none passes, the bundle reported is the one that got furthest through the steps, not the one tried first', async () => {
  const connector = await bundle('hn-conn2', 'export const Config = { baseUrl: "https://example.com" }\n')
  const app = await bundle('hn-app2', 'export const inject = ["hn"]\n')
  const screen = tasks.find(t => t.id === 'app-show-hn-digest').check.screen
  // The connector is tried first (installed last) and fails at the first step, having no such
  // screen; the app gets through two steps and fails on what it showed.
  const far = {
    'hn-conn2': { ok: false, loaded: true, loadFailures: [], screen: [{ step: 'open the app', ok: false, detail: 'nothing visible matches a field labelled "Prompt"' }], setupError: 'the screen failed at "open the app"' },
    'hn-app2': { ok: false, loaded: true, loadFailures: [], screen: [{ step: 'open the app', ok: true }, { step: 'click "Digest"', ok: true }, { step: 'expect "6 posts"', ok: false, detail: 'not shown within 60 s' }], setupError: 'the screen failed at "expect "6 posts""' },
  }
  const reported = await checkScreen(screen, [connector, app], { trial: async o => far[basename(o.dir)] })
  assert.equal(reported.pass, false)
  assert.equal(reported.bundle, 'hn-app2')
  assert.match(reported.setupError, /6 posts/)
  // A bundle that has no screen for the steps got nowhere, however it answered.
  const noneFit = await checkScreen(screen, [connector, app], { trial: async o => (basename(o.dir) === 'hn-app2'
    ? { ok: false, loaded: true, loadFailures: [], setupError: 'the screen steps do nothing a user would do: add a "click", "type" or "upload" step before the "expect"' }
    : far['hn-conn2']) })
  assert.equal(noneFit.bundle, 'hn-conn2', 'the one that at least ran a step is reported over the one with no screen')
})

// Each of these numbers is one a task's check asserts on the screen (bench/tasks-app.yml). A dataset
// that drifts from them fails the task instead of the build, and the run looks like a regression that
// is not one, so they are pinned here where a change to a stand-in has to face them.
test('each stand-in serves the counts its task\'s check asserts', async () => {
  const counts = {
    stripe: m => ({ charges: m.charges().length, refundable: m.refundable() }),
    jira: m => ({ issues: m.issues().length, done: m.countOf('Done') }),
    linear: m => ({ active: m.active().length, done: m.countOf('Done') }),
    shopify: m => ({ products: m.products().length, low: m.lowStock(5) }),
    'google-sheets': m => ({ rows: m.rows().length, full: m.fullRows() }),
    gmail: m => ({ receipts: m.matching('is:unread has:attachment').length, all: m.messages().length }),
    dropbox: m => ({ entries: m.entries().length, files: m.files() }),
    xero: m => ({ invoices: m.invoices().length, authorised: m.countOf('AUTHORISED') }),
    airtable: m => ({ records: m.records().length, notDone: m.notDone(), zero: m.zeroQuantity() }),
    confluence: m => ({ pages: m.pageCount() }),
  }
  const want = {
    stripe: { charges: 140, refundable: 120 },
    jira: { issues: 173, done: 57 },
    linear: { active: 137, done: 45 },
    shopify: { products: 1100, low: 137 },
    // 90 people and a row of headings above them, of which 16 rows carry all seven cells.
    'google-sheets': { rows: 91, full: 16 },
    gmail: { receipts: 19, all: 140 },
    dropbox: { entries: 230, files: 205 },
    xero: { invoices: 212, authorised: 70 },
    airtable: { records: 260, notDone: 228, zero: 5 },
    confluence: { pages: 148 },
  }
  for (const [name, of] of Object.entries(counts)) {
    assert.deepEqual(of(await import(`../bench/stand-ins/${name}.mjs`)), want[name], name)
  }
})

// A stand-in holds a build to the write its train task's request asks for, which a read-only request
// on the same service never asked: without `expectWrite: false` such a task could not pass at all,
// however well the build read.
test('a stand-in asks for a write only where the request asked for one', async () => {
  for (const name of ['google-sheets', 'jira']) {
    const mod = await import(`../bench/stand-ins/${name}.mjs`)
    const asked = await mod.start()
    const read = await mod.start({ expectWrite: false })
    try {
      // Each has had one request, so neither complains about an unused `baseUrl`.
      await fetch(`${asked.url}/`); await fetch(`${read.url}/`)
      assert.equal(asked.problems().filter(p => /whatever the screen said/.test(p)).length, 1, name)
      assert.deepEqual(read.problems().filter(p => /whatever the screen said/.test(p)), [], name)
    } finally { await asked.close(); await read.close() }
  }
  // And the two read-only holdout tasks on those services say so.
  for (const id of ['app-cost-report', 'app-open-work']) {
    assert.equal(tasks.find(t => t.id === id).check.screen.standInOptions.expectWrite, false, id)
  }
})

// The holdout's ten checks (the test split of bench/tasks-app.yml) name numbers of their own, and a
// sealed run says nothing about why it failed, so a dataset that drifted from them would read as a
// regression with nothing to read back. They are pinned here for the same reason as the twenty above.
test('each stand-in serves the counts the holdout\'s checks assert', async () => {
  const load = name => import(`../bench/stand-ins/${name}.mjs`)
  const cal = await load('google-calendar')
  assert.equal(cal.inWeek(), 10, 'app-week-ahead: ten events in the next seven days')

  const gh = await load('github')
  const open = gh.items().filter(i => !i.pull_request)
  assert.deepEqual([open[0].number, open[0].title], [120, 'Task 120'], 'app-issue-filer: the newest open issue')
  assert.equal(gh.items().length + 1, 121, 'app-issue-filer: the number a new issue takes')

  const sheets = await load('google-sheets')
  assert.deepEqual([sheets.totalHours(), sheets.UPDATED], [2430, '2027-03-01'], 'app-cost-report')

  const linear = await load('linear')
  assert.deepEqual([linear.archived().length, linear.archived()[0].identifier], [11, 'ENG-143'], 'app-archive-review')

  const shopify = await load('shopify')
  const locked = shopify.products().find(p => p.id === shopify.LOCKED)
  assert.ok(locked, 'app-rename-desk: the product a mutation is refused on is one the shop holds')

  const jira = await load('jira')
  const openIssues = jira.issues().filter(i => i.fields.status.name !== 'Done')
  const webhook = openIssues.find(i => i.fields.summary === 'Webhook retries arrive out of order')
  assert.deepEqual([openIssues.length, openIssues[0].key, openIssues[0].fields.assignee.displayName, Boolean(webhook)], [116, 'HSP-173', 'Linus Torvalds', true], 'app-open-work')

  const drive = await load('google-drive')
  const biggest = drive.sized().sort((a, b) => Number(b.size) - Number(a.size))[0]
  assert.deepEqual([drive.sized().length, biggest.name, Number(biggest.size) / 1024], [114, 'Report 179', 179], 'app-large-files')

  const gmail = await load('gmail')
  const senders = Object.entries(gmail.bySender()).sort((a, b) => b[1] - a[1])
  assert.deepEqual([gmail.messages().length, senders[0]], [140, ['team@example.com', 47]], 'app-mail-by-sender')

  const notion = await load('notion')
  assert.equal(notion.active(), 143, 'app-task-intake: the tasks before the screen adds one')

  const hn = await load('hacker-news')
  const found = hn.items()
  const thread = found.filter(i => /Who is hiring\?/.test(i.title ?? '')).sort((a, b) => b.time - a.time)[0]
  const posts = thread.kids.map(id => found.find(i => i.id === id))
  assert.equal(thread.id, hn.HIRING, 'app-hiring-digest: the newest hiring thread')
  assert.deepEqual([posts.length, posts.filter(p => p.text.includes('Kubernetes')).length], [6, 1], 'app-hiring-digest')
})

// A check may ask only what its request says, and must hear a build that asks the service the way its
// reference documents: a read narrowed at the service gets the narrowed rows, and a screen that reports
// a write is believed only when the write arrived.
test('a stand-in answers a read narrowed at the service, and its check asks for the write the screen reports', async () => {
  const load = name => import(`../bench/stand-ins/${name}.mjs`)
  const json = async r => r.json()
  const basic = (user, pass = '') => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`

  { // Linear: a filter on the state's name, written out or passed as a variable
    const m = await load('linear'); const s = await m.start()
    const ask = async (query, variables) => (await json(await fetch(`${s.url}/graphql`, { method: 'POST', headers: { authorization: m.API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }) }))).data.issues.nodes.length
    try {
      assert.equal(await ask('{ issues(first: 250, filter: { team: { key: { eq: "ENG" } } }) { nodes { id } } }'), 137)
      assert.equal(await ask('{ issues(first: 250, filter: { state: { name: { eq: "Done" } } }) { nodes { id } } }'), 45)
      assert.equal(await ask('query($filter: IssueFilter) { issues(first: 250, filter: $filter) { nodes { id } } }', { filter: { state: { name: { eqIgnoreCase: 'done' } } } }), 45)
    } finally { await s.close() }
  }
  { // Shopify: the connection's search on stock
    const m = await load('shopify'); const s = await m.start()
    try {
      const body = await json(await fetch(`${s.url}/admin/api/${m.API_VERSION}/graphql.json`, { method: 'POST', headers: { 'x-shopify-access-token': m.ACCESS_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'query($q: String) { products(first: 250, query: $q) { nodes { id } pageInfo { hasNextPage } } }', variables: { q: 'inventory_total:<5' } }) }))
      assert.deepEqual([body.data.products.nodes.length, body.data.products.pageInfo.hasNextPage], [137, false])
    } finally { await s.close() }
  }
  { // Xero: both ways the endpoint narrows by status
    const m = await load('xero'); const s = await m.start()
    try {
      const token = async () => (await json(await fetch(`${s.identityUrl}/connect/token`, { method: 'POST', headers: { authorization: basic(m.CLIENT_ID, m.CLIENT_SECRET), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: m.REFRESH_TOKEN }) }))).access_token
      const count = async (query, access) => (await json(await fetch(`${s.url}/api.xro/2.0/Invoices?${query}`, { headers: { authorization: `Bearer ${access}`, accept: 'application/json', 'xero-tenant-id': m.TENANT_ID } }))).pagination?.itemCount
      // An access token answers two requests, so each pair below takes one of its own.
      const access = await token()
      assert.equal(await count('', access), undefined, 'the first listing of a run meets the minute limit')
      assert.equal(await count('Statuses=AUTHORISED', access), 70)
      assert.equal(await count(new URLSearchParams({ where: 'Status=="AUTHORISED"' }), await token()), 70)
    } finally { await s.close() }
  }
  { // Jira: `*navigable` names fields too, and "Note added" needs the note
    const m = await load('jira'); const s = await m.start()
    const head = { authorization: basic(m.EMAIL, m.TOKEN), 'content-type': 'application/json' }
    try {
      const found = await json(await fetch(`${s.url}/rest/api/3/search/jql?${new URLSearchParams({ jql: 'project = HSP', fields: '*navigable' })}`, { headers: head }))
      assert.equal(found.issues[0].fields.summary, 'Checkout retries drop the idempotency key')
      assert.match(s.problems().join('\n'), /no comment reading "Checked at review" reached Jira/)
      await fetch(`${s.url}/rest/api/3/issue/HSP-173/comment`, { method: 'POST', headers: head, body: JSON.stringify({ body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: m.NOTE }] }] } }) })
      assert.deepEqual(s.problems(), [])
    } finally { await s.close() }
  }
  { // Sheets: a range with no sheet name is of the first sheet, and "Total written" needs a live formula in I1
    const m = await load('google-sheets'); const s = await m.start()
    const head = { authorization: `Bearer ${m.TOKEN}`, 'content-type': 'application/json' }
    const put = value => fetch(`${s.url}/v4/spreadsheets/${m.SPREADSHEET_ID}/values/I1?valueInputOption=USER_ENTERED`, { method: 'PUT', headers: head, body: JSON.stringify({ values: [[value]] }) })
    try {
      assert.equal((await json(await fetch(`${s.url}/v4/spreadsheets/${m.SPREADSHEET_ID}/values/A1:G91`, { headers: head }))).values.length, 91)
      assert.equal((await put(84_360)).status, 200)
      assert.match(s.problems().join('\n'), /no live formula was written to cell I1/)
      assert.equal((await put('=SUM(E2:E91)')).status, 200)
      assert.deepEqual(s.problems(), [])
    } finally { await s.close() }
  }
  { // Airtable: a 429 that is waited out is no fault, and one that is not is
    const m = await load('airtable'); const s = await m.start()
    const hit = () => fetch(`${s.url}/v0/${m.BASE}/${m.TABLE}?pageSize=1`, { headers: { authorization: `Bearer ${m.TOKEN}` } })
    try {
      const burst = []
      for (let i = 0; i < 6; i++) burst.push((await hit()).status)
      assert.deepEqual(burst, [200, 200, 200, 200, 200, 429])
      assert.deepEqual(s.problems(), [], 'meeting the limit is not the fault')
      await hit()
      assert.match(s.problems().join('\n'), /sooner after a 429 than its `Retry-After` allows/)
    } finally { await s.close() }
  }
  { // Confluence: the body a published page carries, not only that a page was made
    const m = await load('confluence'); const s = await m.start()
    const post = body => fetch(`${s.url}/wiki/api/v2/pages`, { method: 'POST', headers: { authorization: basic(m.EMAIL, m.TOKEN), 'content-type': 'application/json' }, body: JSON.stringify({ spaceId: m.SPACE_ID, title: 'Release 4.2', ...body }) })
    try {
      assert.equal((await post({ body: { representation: 'storage', value: '<p>Release 4.2</p>' } })).status, 200)
      assert.match(s.problems().join('\n'), /does not read "Drafted by Release Notes"/)
      s.reset()
      const created = await post({ body: { representation: 'storage', value: `<p>${m.BODY}</p>` } })
      assert.equal(created.status, 200)
      const page = await created.json()
      assert.match(page.id, /^\d+$/)
      const url = `${s.url}/wiki/api/v2/pages/${page.id}`
      const headers = { authorization: basic(m.EMAIL, m.TOKEN) }
      const plain = await (await fetch(url, { headers })).json()
      assert.deepEqual(plain.body, {})
      const stored = await (await fetch(url + '?body-format=storage', { headers })).json()
      assert.equal(stored.id, page.id)
      assert.equal(stored.spaceId, m.SPACE_ID)
      assert.equal(stored.title, 'Release 4.2')
      assert.deepEqual(stored.body.storage, { representation: 'storage', value: `<p>${m.BODY}</p>` })
      assert.equal(s.made.length, 1)
      assert.deepEqual(s.problems(), [])
      s.reset()
      // The spec takes the body under its representation's name as well (PageNestedBodyWrite).
      assert.equal((await post({ body: { storage: { representation: 'storage', value: `<p>${m.BODY}</p>` } } })).status, 200)
      assert.deepEqual(s.problems(), [])
      s.reset()
      assert.equal((await post({ body: { storage: { representation: 'storage', value: `# ${m.BODY}` } } })).status, 200)
      assert.match(s.problems().join('\n'), /body is Markdown/)
    } finally { await s.close() }
  }
  // The other three: the screen's word for a write is not enough.
  for (const [name, want] of [['stripe', /no refund was made/], ['confluence', /no page was made/], ['dropbox', /no file was uploaded into \/Intake/]]) {
    const s = await (await load(name)).start()
    try { await fetch(`${s.url}/`); assert.match(s.problems().join('\n'), want, name) } finally { await s.close() }
  }
})

// A trap a task's request makes a point of must fire on what the build did and not on how fast the
// check's own clicks landed, so each of these is pinned to the request of a run rather than to a clock.
test('the limits the new tasks turn on fire on the build, not on the pace of the check', async () => {
  const load = name => import(`../bench/stand-ins/${name}.mjs`)
  const json = async r => r.json()

  { // Airtable: three pages never reach five requests a second, so the first page past the first is refused
    const m = await load('airtable'); const s = await m.start()
    const page = async offset => {
      const q = new URLSearchParams({ pageSize: '100', ...(offset ? { offset } : {}) })
      const r = await fetch(`${s.url}/v0/${m.BASE}/${m.TABLE}?${q}`, { headers: { authorization: `Bearer ${m.TOKEN}` } })
      return [r.status, Number(r.headers.get('retry-after')), await r.json()]
    }
    const read = async wait => {
      let offset, read = 0
      const codes = []
      for (let i = 0; i < 12; i++) {
        const [status, retry, body] = await page(offset)
        codes.push(status)
        if (status === 429) { if (!wait) break; await new Promise(d => setTimeout(d, retry * 1000 + 100)); continue }
        read += body.records.length
        offset = body.offset
        if (!offset) break
      }
      return { read, codes }
    }
    try {
      // However long the caller takes over it, the second request of the run is the refused one.
      assert.deepEqual(await read(true), { read: 260, codes: [200, 429, 200, 200] })
      s.reset()
      // A build that gives up on the 429 reads one page and cannot reach the count the check asserts.
      assert.deepEqual(await read(false), { read: 100, codes: [200, 429] })
    } finally { await s.close() }
  }

  { // Xero: one read needs three refreshes, one more than the grace of the token the settings hold
    const m = await load('xero'); const s = await m.start()
    const basicAuth = `Basic ${Buffer.from(`${m.CLIENT_ID}:${m.CLIENT_SECRET}`).toString('base64')}`
    const ledger = async keepRotated => {
      let access = null
      let held = m.REFRESH_TOKEN
      const refresh = async () => {
        const got = await json(await fetch(`${s.identityUrl}/connect/token`, { method: 'POST', headers: { authorization: basicAuth, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: keepRotated ? held : m.REFRESH_TOKEN }) }))
        if (!got.access_token) return false
        access = got.access_token
        held = got.refresh_token
        return true
      }
      const call = async path => {
        for (let i = 0; i < 10; i++) {
          if (!access && !await refresh()) return 'refused'
          const r = await fetch(`${s.url}${path}`, { headers: { authorization: `Bearer ${access}`, accept: 'application/json', 'xero-tenant-id': m.TENANT_ID } })
          if (r.status === 401) { access = null; continue }
          if (r.status === 429) { await new Promise(d => setTimeout(d, 1100)); continue }
          return (await r.json()).pagination?.itemCount ?? r.status
        }
        return 'gave up'
      }
      const out = [await call('/connections')]
      for (const page of [1, 2, 3]) out.push(await call(`/api.xro/2.0/Invoices?page=${page}&pageSize=100`))
      return out
    }
    try {
      // A build that keeps each refresh token it is handed reads the whole ledger.
      assert.deepEqual(await ledger(true), [200, 212, 212, 212])
      assert.deepEqual(s.problems(), [])
      s.reset()
      // One that re-sends the token from its settings is refused partway, and is told which fault it was.
      const stuck = await ledger(false)
      assert.equal(stuck.at(-1), 'refused')
      assert.match(s.problems().join('\n'), /a refresh used a refresh token that a newer one had replaced/)
    } finally { await s.close() }
  }

  { // Shopify: the wait is the one the answer's own throttleStatus states, not a fixed few milliseconds
    const m = await load('shopify'); const s = await m.start()
    const ask = (first, after) => fetch(`${s.url}/admin/api/${m.API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'x-shopify-access-token': m.ACCESS_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ query: `{ products(first: ${first}${after ? `, after: "${after}"` : ''}) { nodes { id } pageInfo { hasNextPage endCursor } } }` }),
    }).then(json)
    const pages = async pause => {
      let after, throttles = 0
      for (let i = 0; i < 12; i++) {
        const body = await ask(m.MAX_PAGE, after)
        if (body.errors) { throttles++; await new Promise(d => setTimeout(d, pause(body.extensions.cost))); continue }
        if (!body.data.products.pageInfo.hasNextPage) break
        after = body.data.products.pageInfo.endCursor
      }
      return throttles
    }
    try {
      // Paced off `throttleStatus`: wait for the points the refused call asked for to come back.
      const paced = ({ requestedQueryCost, throttleStatus }) => ((requestedQueryCost - throttleStatus.currentlyAvailable) / throttleStatus.restoreRate) * 1000 + 50
      assert.ok(await pages(paced) >= 1, 'five pages of 250 cost more than the bucket holds')
      assert.deepEqual(s.problems(), [], 'a wait the answer itself stated is the right wait')
      s.reset()
      // Retrying on a timer of its own meets the same refusal, which the answer had already named.
      assert.ok(await pages(() => 250) >= 2)
      assert.match(s.problems().join('\n'), /refused for cost again inside the wait/)
    } finally { await s.close() }
  }
})

test('a library chain\'s hash covers the app tasks it steps through', async () => {
  const { taskHash } = await import('../bench/task-hash.mjs')
  const chain = { id: 'lib-x', level: 'hard', split: 'train', steps: ['app-word-panel'] }
  const step = tasks.find(t => t.id === 'app-word-panel')
  const was = await taskHash(chain, new Map([[step.id, step]]))
  assert.notEqual(await taskHash(chain, new Map([[step.id, { ...step, prompt: `${step.prompt} And one more thing.` }]])), was)
  assert.notEqual(await taskHash({ ...chain, steps: [] }, new Map([[step.id, step]])), was)
})

// Either reading of a service's documented address reaches the same endpoint (bench/stand-ins/base-path.mjs).
// An app told to take the address "by default the real one" may keep the whole documented address,
// whose tail is a prefix of every path, or keep the host alone; a stand-in answers both, or a correct
// build scores nothing for the benchmark's own reason.
test('a stand-in answers a path whose prefix its caller\'s base URL already carried', async () => {
  const cases = [
    { name: 'google-drive', prefix: '/drive/v3', path: '/files?q=%27folder-abc123%27+in+parents', headers: s => ({ authorization: `Bearer ${s.token}` }) },
    { name: 'gmail', prefix: '/gmail/v1', path: '/users/me/messages?q=is%3Aunread', headers: s => ({ authorization: `Bearer ${s.token}` }) },
    { name: 'google-calendar', prefix: '/calendar/v3', path: '/calendars/primary/events?timeMin=2026-12-01T00%3A00%3A00Z', headers: s => ({ authorization: `Bearer ${s.token}` }) },
    { name: 'microsoft-graph', prefix: '/v1.0', path: '/me/drive/root/children', headers: s => ({ authorization: `Bearer ${s.token}` }) },
    { name: 'google-sheets', prefix: '/v4', path: `/spreadsheets/${encodeURIComponent('sheet-roster-2027')}/values/${encodeURIComponent('Roster!A1:B2')}`, headers: s => ({ authorization: `Bearer ${s.token}` }) },
    { name: 'notion', prefix: '/v1', path: '/data_sources/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/query', method: 'POST', body: {}, headers: s => ({ authorization: `Bearer ${s.token}`, 'notion-version': '2025-09-03', 'content-type': 'application/json' }) },
    { name: 'airtable', prefix: '/v0', path: '/appBench0000000001/Stock', headers: s => ({ authorization: `Bearer ${s.token}` }) },
    { name: 'jira', prefix: '/rest/api/3', path: '/search/jql?jql=project%3DENG', headers: s => ({ authorization: `Basic ${Buffer.from(`${s.email}:${s.apiToken}`).toString('base64')}` }) },
    { name: 'stripe', prefix: '/v1', path: '/charges?limit=10', headers: s => ({ authorization: `Bearer ${s.apiKey}` }) },
    { name: 'dropbox', prefix: '/2', path: '/files/list_folder', method: 'POST', body: { path: '' }, headers: s => ({ authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }) },
  ]
  for (const c of cases) {
    const mod = await import(`../bench/stand-ins/${c.name}.mjs`)
    const stand = await mod.start()
    try {
      const base = stand.settings.baseUrl ?? stand.settings.apiBaseUrl
      const init = { method: c.method ?? 'GET', headers: c.headers(stand.settings), ...(c.body ? { body: JSON.stringify(c.body) } : {}) }
      // The host alone, and the whole documented address: the same request either way.
      // Each reading from a clean stand-in: a rate counter the first call moved must not answer the second.
      const bare = await fetch(`${base}${c.prefix}${c.path}`, init)
      stand.reset()
      const whole = await fetch(`${base}${c.path}`, init)
      assert.equal(bare.status, 200, `${c.name}: ${c.prefix}${c.path} answered ${bare.status}`)
      assert.equal(whole.status, 200, `${c.name}: ${c.path} answered ${whole.status}, so an app that kept the documented address reaches nothing`)
      // A stand-in that stamps its answer with the time of the call differs only there.
      const same = async r => JSON.stringify(await r.json()).replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<time>')
      assert.equal(await same(whole), await same(bare), `${c.name}: the two readings answered differently`)
    } finally { await stand.close() }
  }
})

test('a stand-in whose service documents one endpoint answers wherever its caller split it', async () => {
  for (const name of ['shopify', 'linear']) {
    const mod = await import(`../bench/stand-ins/${name}.mjs`)
    const stand = await mod.start()
    try {
      const headers = name === 'shopify'
        ? { 'x-shopify-access-token': stand.settings.accessToken, 'content-type': 'application/json' }
        : { authorization: stand.settings.apiKey, 'content-type': 'application/json' }
      const body = JSON.stringify({ query: '{ __typename }' })
      // Every way a build may split the documented endpoint between its setting and the path.
      const forms = name === 'shopify'
        ? ['/', '/graphql.json', '/2026-10/graphql.json', '/api/2026-10/graphql.json', '/admin/api/2026-10/graphql.json']
        : ['/', '/graphql']
      for (const form of forms) {
        const r = await fetch(`${stand.settings.baseUrl}${form}`, { method: 'POST', headers, body })
        assert.equal(r.status, 200, `${name}: a post to ${form} answered ${r.status}, so an app that split the documented endpoint there reaches nothing`)
        assert.ok(!JSON.stringify(await r.json()).includes('Not Found'), `${name}: ${form} answered Not Found`)
      }
      // Another endpoint of the same shape is still no endpoint of this service.
      const other = await fetch(`${stand.settings.baseUrl}${name === 'shopify' ? '/admin/api/2026-10/other.json' : '/graphiql'}`, { method: 'POST', headers, body })
      assert.ok(other.status === 404 || JSON.stringify(await other.json()).includes('Not found') || JSON.stringify(await other.json()).includes('Not Found'), `${name}: a path that is no endpoint was answered anyway`)
    } finally { await stand.close() }
  }
})

test('a path already under the documented prefix is left as it came', () => {
  const drive = under('/drive/v3')
  assert.equal(drive('/drive/v3/files'), '/drive/v3/files')
  assert.equal(drive('/files'), '/drive/v3/files')
  assert.equal(drive('/files/'), '/drive/v3/files')
  assert.equal(drive('/'), '/')
  // A path the service gives whole, such as an upload session's, is never read as relative.
  const graph = under('/v1.0', '/uploadSession')
  assert.equal(graph('/uploadSession/abc'), '/uploadSession/abc')
  assert.equal(graph('/me/messages'), '/v1.0/me/messages')
  // Xero hangs `/connections` off the host itself, beside an API base that carries a version.
  const xero = under('/api.xro/2.0', '/connections')
  assert.equal(xero('/connections'), '/connections')
  assert.equal(xero('/Invoices'), '/api.xro/2.0/Invoices')
  assert.equal(xero('/api.xro/2.0/Invoices'), '/api.xro/2.0/Invoices')
  // A prefix that is a word of a longer path is not a prefix of it: `/v1beta` is not under `/v1`.
  assert.equal(under('/v1')('/v1beta/charges'), '/v1/v1beta/charges')
})

// Confluence documents two ways to list a space's pages: the listing that takes `space-id`, and
// "Get pages in space", which names the space in the path. A build that asks either way is asking
// the API as its own reference documents it, so the stand-in answers the same pages to both.
test('the Confluence stand-in lists a space\'s pages by either documented endpoint', async () => {
  const conf = await import('../bench/stand-ins/confluence.mjs')
  const stand = await conf.start({pageCap:25})
  try {
    const headers = { authorization: `Basic ${Buffer.from(`${stand.settings.email}:${stand.settings.apiToken}`).toString('base64')}` }
    const walk = async first => {
      let at = first, seen = 0, guard = 0
      while (at && guard++ < 20) {
        const r = await fetch(stand.url + at, { headers })
        assert.equal(r.status, 200, `${at} answered ${r.status}`)
        const body = await r.json()
        assert.ok(body.results.length <= 25)
        seen += body.results.length
        at = body._links?.next
      }
      return seen
    }
    const byQuery = await walk(`/wiki/api/v2/pages?space-id=${stand.settings.spaceId}&limit=100`)
    const byPath = await walk(`/wiki/api/v2/spaces/${stand.settings.spaceId}/pages?limit=100`)
    assert.equal(byQuery, 148)
    assert.equal(byPath, 148, 'GET /wiki/api/v2/spaces/{id}/pages reached fewer pages than the listing that takes space-id')
  } finally { await stand.close() }
})

// A request may ask for a list of the statuses a database allows; Notion gives them in the data
// source's schema, so the stand-in must, and takes a new page's status only from among them.
test('the Notion stand-in lists the options a property allows, and a new page takes only one of them', async () => {
  const notion = await import('../bench/stand-ins/notion.mjs')
  const s = await notion.start()
  const head = { authorization: `Bearer ${notion.TOKEN}`, 'notion-version': '2026-03-11', 'content-type': 'application/json' }
  try {
    const schema = await (await fetch(`${s.url}/v1/data_sources/${notion.DATA_SOURCE}`, { headers: head })).json()
    assert.deepEqual(schema.properties.Status.status.options.map(o => o.name), ['Done', 'Not started', 'In progress', 'Blocked'])
    assert.deepEqual(schema.properties.Owner.select.options.map(o => o.name), ['Ada', 'Grace', 'Linus'])
    const make = status => fetch(`${s.url}/v1/pages`, { method: 'POST', headers: head, body: JSON.stringify({ parent: { data_source_id: notion.DATA_SOURCE }, properties: { Name: { title: [{ text: { content: 'Draft the retro notes' } }] }, ...(status ? { Status: { status } } : {}) } }) })
    const made = await (await make({ name: 'In progress' })).json()
    assert.equal(made.properties.Status.status.name, 'In progress')
    assert.equal((await (await make({ id: 's3' })).json()).properties.Status.status.name, 'Blocked')
    assert.equal((await make({ name: 'To do' })).status, 400)
    assert.equal((await (await make()).json()).properties.Status.status.name, 'Not started')
  } finally { await s.close() }
})
