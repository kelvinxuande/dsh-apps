// The recipes are source a build takes as it is, so each one is run here rather than read: the host
// halves as modules in this process, the screen halves against the browser calls they make, and the
// rows a list answers with drawn by the scaffolded screen. The guide shows exactly this source.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { RECIPES, recipe, recipeMarkdown } from '../lib/recipes.js'
import { scaffold } from '../lib/scaffold.js'

const here = dirname(fileURLToPath(import.meta.url))
const GUIDE = join(here, '..', 'playbook', 'apps-playbook', 'guides', 'recipes.md')

/** Some source as a module of its own, imported: what a bundle that pasted it would run. */
async function load(dir, name, source) {
  const file = join(dir, `${name}.mjs`)
  await writeFile(file, source)
  return import(`${pathToFileURL(file).href}?${Date.now()}${Math.random()}`)
}

/** A request as Node's web server hands it over: something to read the body from. */
const request = body => ({ async *[Symbol.asyncIterator]() { yield Buffer.from(body) } })
const response = () => {
  const r = { statusCode: 0, headers: {}, body: undefined }
  return Object.assign(r, { setHeader: (k, v) => { r.headers[k.toLowerCase()] = v }, end: b => { r.body = b } })
}

const POSTS = [
  { Company: 'Acme', Role: 'Frontend engineer, React', Remote: true, Salary: 120 },
  { Company: 'Globex', Role: 'Backend engineer, Go', Remote: false, Salary: 130 },
  { Company: 'Initech, "the" one', Role: 'React Native', Remote: true, Salary: 110 },
]

/** The list recipe's host half, answering with the rows given instead of its empty example source. */
const listHost = rows => {
  const source = recipe('list-with-filter').host
  const stub = 'return []'
  assert.equal(source.split(stub).length, 2, 'the example source is one line to replace')
  return source.replace(stub, `return ${JSON.stringify(rows)}`)
}

test('every recipe says when to use it and has source, and the guide shows each one exactly', async () => {
  assert.deepEqual(RECIPES.map(r => r.id), ['list-with-filter', 'file-out', 'connector-service', 'connector-call', 'saved-state'])
  const guide = await readFile(GUIDE, 'utf8')
  for (const r of RECIPES) {
    assert.ok(r.when && r.notes.length && (r.host || r.screen), r.id)
    assert.ok(guide.includes(recipeMarkdown(r)), `guides/recipes.md does not show ${r.id} as src/recipes.ts has it: run npm run recipes`)
  }
})

test('a list the user narrows: the host half filters, and says the count in the plan\'s words', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-recipe-'))
  try {
    const list = await load(dir, 'list', listHost(POSTS))
    assert.deepEqual((await list.run({ keywords: 'react' })).rows.map(r => r.Company), ['Acme', 'Initech, "the" one'])
    assert.equal((await list.run({ keywords: 'react', remoteOnly: true })).summary, '2 posts')
    assert.equal((await list.run({ keywords: 'GO backend' })).summary, '1 post', 'every word, in any order and case')
    assert.deepEqual(await list.run({ keywords: 'cobol' }), { summary: '0 posts', rows: [] })
    assert.equal((await list.run()).rows.length, 3, 'nothing asked is everything')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('the scaffolded screen draws the rows it is answered with as a table, numbers in a column of their own', async () => {
  const root = await mkdtemp(join(tmpdir(), 'apps-recipe-'))
  const dir = join(root, 'hiring-radar')
  try {
    await scaffold({ kind: 'app', name: 'hiring-radar', icon: 'file-text', title: 'Hiring radar', description: 'Lists this month\'s hiring posts.', dshVersion: '0.2.2-rc.3', dir, screen: { controls: [{ label: 'Keywords', kind: 'field' }, { label: 'Search', kind: 'button' }], shows: ['2 posts'] } })
    let loaded
    globalThis.window = { __ModuleLoader__: { load: m => { loaded = m } } }
    try { await import(`${pathToFileURL(join(dir, 'client.js')).href}?${Date.now()}`) } finally { delete globalThis.window }
    // The screen after the host half answered: the state that holds the answer is null before it.
    const answer = { summary: '2 posts', rows: POSTS.slice(0, 2) }
    const React = { createElement: (type, props, ...children) => ({ type, props, children }), useState: init => [init === null ? answer : init, () => {}] }
    let App
    loaded.factory(() => React).apply({ slots: { inject: (_o, add) => add(), register: (_o, c) => { App = c; return () => {} } } })
    const found = (node, type, out = []) => {
      if (Array.isArray(node)) node.forEach(n => found(n, type, out))
      else if (node && typeof node === 'object') {
        if (typeof node.type === 'function') return found(node.type(node.props ?? {}), type, out)
        if (node.type === type) out.push(node)
        found(node.children, type, out)
      }
      return out
    }
    const text = node => Array.isArray(node) ? node.map(text).join('') : node && typeof node === 'object' ? text(node.children) : String(node ?? '')
    const page = App()
    const [table] = found(page, 'table')
    assert.ok(table, 'a table of the rows')
    assert.deepEqual(found(table, 'th').map(text), ['Company', 'Role', 'Remote', 'Salary'], 'the first row\'s keys are the headings')
    assert.deepEqual(found(table, 'tr').slice(1).map(r => found(r, 'td').map(text)), [['Acme', 'Frontend engineer, React', 'true', '120'], ['Globex', 'Backend engineer, Go', 'false', '130']])
    assert.deepEqual(found(table, 'td').filter(c => c.props.className === 'k-num').map(text), ['120', '130'])
    assert.equal(text(found(page, 'output')), '2 posts')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a file the user downloads: the host half answers the same rows as a CSV, named, from a route of its own', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-recipe-'))
  try {
    const file = await load(dir, 'file', `const ROUTE = '/hiring-radar/run'\n${listHost(POSTS)}\n${recipe('file-out').host}`)
    assert.equal(file.FILE_ROUTE, '/hiring-radar/run/file')
    const made = await file.fileOf({ keywords: 'react' })
    assert.equal(made.name, 'rows.csv')
    assert.equal(made.bytes.toString('utf8'), 'Company,Role,Remote,Salary\nAcme,"Frontend engineer, React",true,120\n"Initech, ""the"" one",React Native,true,110\n', 'a comma or a quote is quoted')
    assert.equal((await file.fileOf({ keywords: 'cobol' })).bytes.toString('utf8'), 'Nothing\n', 'nothing found is still a file')
    const ok = response()
    await file.handleFile(request('{"keywords":"go"}'), ok)
    assert.equal(ok.statusCode, 200)
    assert.equal(ok.headers['content-type'], 'text/csv')
    assert.equal(ok.headers['content-disposition'], 'attachment; filename="rows.csv"')
    assert.match(ok.body.toString('utf8'), /^Company,Role,Remote,Salary\nGlobex/)
    const bad = response()
    await file.handleFile(request('{not json'), bad)
    assert.equal(bad.statusCode, 400)
    assert.ok(JSON.parse(bad.body).error, 'a reason the screen can show')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

/** The download recipe's screen half, run against stand-ins for what it calls in the page. */
function download(answer) {
  const seen = { busy: [], error: [], result: [], clicked: [], revoked: [], asked: [] }
  const link = () => { const a = { click: () => seen.clicked.push({ href: a.href, download: a.download }), remove: () => {} }; return a }
  const run = new Function('ROUTE', 'values', 'setBusy', 'setError', 'setResult', 'fetch', 'document', 'URL', `${recipe('file-out').screen}\nreturn download();`)
  return run('/hiring-radar/run', { keywords: 'react' }, b => seen.busy.push(b), e => seen.error.push(e), r => seen.result.push(r),
    async (url, init) => { seen.asked.push({ url, body: init.body }); return answer },
    { createElement: () => link(), body: { append: () => {} } },
    { createObjectURL: () => 'blob:1', revokeObjectURL: u => seen.revoked.push(u) }).then(() => seen)
}

test('a file the user downloads: the screen asks the file route, hands the browser the named file, and says so', async () => {
  const headers = new Map([['content-disposition', 'attachment; filename="rows.csv"']])
  const ok = await download({ ok: true, headers: { get: k => headers.get(k) }, blob: async () => new Blob(['x']) })
  assert.deepEqual(ok.asked, [{ url: '/hiring-radar/run/file', body: '{"keywords":"react"}' }], 'what the controls hold, to the route below the screen\'s own')
  assert.deepEqual(ok.clicked, [{ href: 'blob:1', download: 'rows.csv' }])
  assert.deepEqual(ok.revoked, ['blob:1'])
  assert.deepEqual(ok.result, [{ summary: 'rows.csv saved' }])
  assert.deepEqual(ok.busy, [true, false])
  const refused = await download({ ok: false, status: 400, json: async () => ({ error: 'no rows' }) })
  assert.deepEqual(refused.clicked, [])
  assert.deepEqual(refused.error, ['', 'no rows'])
  assert.deepEqual(refused.busy, [true, false], 'the button is given back after a failure too')
})

test('calling a connector\'s service: the app loads without it and says so, and asks it when it is there', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-recipe-'))
  try {
    await load(dir, 'list', listHost([]))
    const app = await load(dir, 'connector', `import { matching } from './list.mjs'\nconst defineTool = t => t\n${recipe('connector-call').host}`)
    assert.deepEqual(app.inject, ['tools'], 'the connector is not a service the app needs to load')
    assert.deepEqual(await app.run({ keywords: 'react' }), { summary: 'The hiring source is not installed yet.', rows: [] })
    const mount = mounted => {
      const tools = []
      app.apply({ inject: (names, use) => { if (names.every(n => n in mounted)) use({ ...mounted, effect: start => start(), tools: { register: t => { tools.push(t); return () => {} } } }) } })
      return tools
    }
    assert.deepEqual(mount({}), [], 'no connector, no tool that would fail')
    const asked = []
    const [tool] = mount({ hiringSource: { posts: async () => { asked.push('posts'); return POSTS } } })
    assert.equal(tool.name, 'hiring_radar_run')
    assert.deepEqual(await tool.execute({ keywords: 'react' }), { summary: '2 posts', rows: POSTS.filter(p => /React/.test(p.Role)) })
    assert.deepEqual(asked, ['posts'], 'the connector answered; the app holds no copy of its service')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a connector\'s service and the app that calls it, on real cordis: the app\'s tool comes with the connector and goes with it', async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const dir = await mkdtemp(join(tmpdir(), 'apps-recipe-'))
  const served = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async url => { served.push(String(url)); return new Response(JSON.stringify(POSTS), { status: 200 }) }
  try {
    await load(dir, 'list', listHost([]))
    const connector = await load(dir, 'connector-service', `const defineTool = t => t\n${recipe('connector-service').host}`)
    const app = await load(dir, 'app', `import { matching } from './list.mjs'\nconst defineTool = t => t\n${recipe('connector-call').host}`)
    const root = new Context()
    const tools = new Map()
    root.provide('tools', { register: t => { tools.set(t.name, t); return () => tools.delete(t.name) } })
    const settle = () => new Promise(r => setTimeout(r, 30))
    root.plugin(app)
    await settle()
    assert.deepEqual([...tools.keys()], [], 'no connector: the app loads, and offers no tool that would fail')
    const fiber = root.plugin(connector, { baseUrl: 'http://stand-in.test' })
    await settle()
    assert.deepEqual([...tools.keys()].sort(), ['hiring_posts', 'hiring_radar_run'])
    assert.deepEqual(await tools.get('hiring_radar_run').execute({ keywords: 'react' }), { summary: '2 posts', rows: POSTS.filter(p => /React/.test(p.Role)) })
    assert.deepEqual(await tools.get('hiring_posts').execute({}), { count: 3 }, 'the tool calls the same operation')
    assert.deepEqual(served, ['http://stand-in.test/posts.json', 'http://stand-in.test/posts.json'], 'the app reached the service only through the connector')
    await fiber.dispose()
    await settle()
    assert.deepEqual([...tools.keys()], [], 'the connector turned off takes the app\'s tool with it')
  } finally { globalThis.fetch = realFetch; await rm(dir, { recursive: true, force: true }) }
})

/** A stand-in for storageDomain as its README describes it: records kept by the backend, outliving a handle. */
function storage() {
  const backend = new Map()
  const opened = []
  return {
    backend, opened,
    service: {
      async open(spec) {
        let closed = false
        const live = () => { if (closed) throw Object.assign(new Error('closed'), { code: 'closed' }) }
        const handle = {
          spec,
          table(name) {
            assert.ok(name in spec.tables, `no table ${name} in ${spec.name}`)
            const key = id => `${spec.name}/${name}/${id}`
            return {
              async put(id, record) { live(); backend.set(key(id), structuredClone(spec.tables[name].parse(record))) },
              get(id) { live(); return structuredClone(backend.get(key(id))) },
            }
          },
          close() { closed = true },
        }
        opened.push(handle)
        return handle
      },
    },
  }
}

test('state that outlives a restart: a write survives its handle being closed and the domain opened again', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-recipe-'))
  try {
    await writeFile(join(dir, 'domain.mjs'), 'export const domainTable = schema => schema\nexport const defineDomain = spec => { if (!/^[a-z][a-z0-9-]*$/.test(spec.name) || !Number.isInteger(spec.version) || spec.version < 0) throw new Error("bad domain"); return spec }\n')
    await writeFile(join(dir, 'zod.mjs'), 'export const z = { string: () => ({ parse: v => { if (typeof v !== "string") throw new Error("invalid-record"); return v } }), object: shape => ({ parse: v => Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.parse(v?.[k])])) }) }\n')
    const source = recipe('saved-state').host.replace("'@deepseek-ai/dsh-storage-domain'", "'./domain.mjs'").replace("'zod'", "'./zod.mjs'")
    const app = await load(dir, 'saved', `const ROUTE = '/hiring-radar/run'\nconst defineTool = t => t\n${source}`)
    assert.deepEqual([app.notes.name, app.notes.version, Object.keys(app.notes.tables)], ['hiring-radar', 1, ['saved']])
    assert.equal(app.KEPT_ROUTE, '/hiring-radar/run/kept')
    const store = storage()
    const start = () => {
      const tools = [], stops = []
      const effect = (begin) => { const stop = begin(); if (typeof stop === 'function') stops.push(stop) }
      app.apply({ inject: (names, use) => use({ storageDomain: store.service, effect, tools: { register: t => { tools.push(t); return () => {} } } }) })
      return { tools, stop: () => stops.forEach(s => s()) }
    }
    const first = start()
    const keptTool = first.tools.find(t => t.name === 'hiring_radar_kept')
    assert.deepEqual(await keptTool.execute({}), { summary: 'The app keeps nothing yet.' })
    // Only the screen's route writes what the controls hold; the agent's tool reads it back and writes nothing.
    const put = response()
    await app.handleKept(Object.assign(request('{"keywords":"go","remoteOnly":true}'), { method: 'PUT' }), put)
    assert.equal(put.statusCode, 200)
    assert.deepEqual(await keptTool.execute({}), { summary: 'The app opens with {"keywords":"go","remoteOnly":true}' })
    assert.deepEqual(keptTool.parameters, {}, 'the tool takes nothing it could keep')
    const handle = store.opened[0]
    first.stop()
    assert.throws(() => app.kept(handle), /closed/, 'the handle is closed with the effect that opened it')
    // The restart: a new start opens the domain again, and what was kept is there.
    start()
    const got = response()
    await app.handleKept({ method: 'GET' }, got)
    assert.equal(got.statusCode, 200)
    assert.deepEqual(JSON.parse(got.body), { keywords: 'go', remoteOnly: true })
    assert.deepEqual(app.kept(null), {}, 'no handle, nothing kept')
    await assert.rejects(store.opened[1].table('saved').put('last', { values: 42, at: 'now' }), /invalid-record/, 'the schema holds on a write')
    const bad = response()
    await app.handleKept(Object.assign(request('{not json'), { method: 'PUT' }), bad)
    assert.equal(bad.statusCode, 400)
    assert.ok(JSON.parse(bad.body).error, 'a reason the screen can show')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

/** The saved-state recipe's screen half, run as App would run it, with stand-ins for React and the page. */
function keptScreen(values, answer) {
  const seen = { set: [], asked: [], timers: [], cleared: [], effects: [] }
  const React = { useRef: v => ({ current: v }), useEffect: fn => { seen.effects.push(fn) } }
  const fetch = (url, init) => { seen.asked.push({ url, method: init?.method ?? 'GET', body: init?.body }); return init ? Promise.resolve({ ok: true }) : answer }
  const run = new Function('ROUTE', 'values', 'set', 'React', 'fetch', 'setTimeout', 'clearTimeout', `${recipe('saved-state').screen}\nreturn change;`)
  const change = run('/hiring-radar/run', values, (k, v) => seen.set.push([k, v]), React, fetch, (fn, ms) => { seen.timers.push({ fn, ms }); return seen.timers.length }, id => seen.cleared.push(id))
  const [restore, save] = seen.effects
  return { seen, change, restore, save }
}

test('the screen puts back what was kept, and a control the user changed before the answer keeps what they did', async () => {
  let reply
  const answer = new Promise(r => { reply = r })
  const s = keptScreen({ keywords: '', remoteOnly: false }, answer)
  assert.equal(s.seen.effects.length, 2, 'one effect restores, one keeps')
  s.restore()
  assert.deepEqual(s.seen.asked, [{ url: '/hiring-radar/run/kept', method: 'GET', body: undefined }])
  // The user types before the kept values come back.
  s.change('keywords', 'go')
  reply({ ok: true, json: async () => ({ keywords: 'react', remoteOnly: true, gone: 'a control the screen no longer has' }) })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(s.seen.set, [['keywords', 'go'], ['remoteOnly', true]], 'what the user typed wins; the rest is put back; an unknown key is left out')
})

test('the screen keeps nothing until the user changes something, then what the controls hold, after a pause', async () => {
  const s = keptScreen({ keywords: 'react', remoteOnly: true }, Promise.resolve({ ok: false }))
  s.save()
  assert.deepEqual(s.seen.timers, [], 'opening the screen never overwrites what was kept')
  s.change('remoteOnly', true)
  const stop = s.save()
  assert.equal(s.seen.timers[0].ms, 500)
  s.seen.timers[0].fn()
  assert.deepEqual(s.seen.asked, [{ url: '/hiring-radar/run/kept', method: 'PUT', body: '{"keywords":"react","remoteOnly":true}' }])
  stop()
  assert.deepEqual(s.seen.cleared, [1], 'a change within the pause starts the pause again')
  // A screen closed before the kept values came back puts nothing in the controls.
  let reply
  const late = keptScreen({ keywords: '' }, new Promise(r => { reply = r }))
  const close = late.restore()
  close()
  reply({ ok: true, json: async () => ({ keywords: 'react' }) })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(late.seen.set, [])
})

const ASAR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'
function fromAsar(path) {
  const fd = openSync(ASAR, 'r')
  try {
    const head = Buffer.alloc(16)
    readSync(fd, head, 0, 16, 0)
    const size = head.readUInt32LE(12)
    const json = Buffer.alloc(size)
    readSync(fd, json, 0, size, 16)
    let node = JSON.parse(json.toString('utf8'))
    for (const part of path.split('/')) node = node?.files?.[part]
    if (!node || node.size === undefined) return undefined
    const body = Buffer.alloc(Number(node.size))
    readSync(fd, body, 0, Number(node.size), 16 + size + Number(node.offset))
    return body.toString('utf8')
  } finally { closeSync(fd) }
}

test('the saved-state recipe calls only what the storage README says the domain form offers', { skip: existsSync(ASAR) ? false : 'no DeepSeek Harness installed here' }, () => {
  const readme = fromAsar('dsh/node_modules/@deepseek-ai/dsh-storage-domain/README.md')
  assert.ok(readme, 'the README is where the services guide says it is')
  const host = recipe('saved-state').host
  for (const call of ['defineDomain({', 'domainTable(', 'ctx.storageDomain.open(', ".put(id, {", '.get(id)', 'domain.close()']) assert.ok(readme.includes(call), `README: ${call}`)
  for (const call of ['defineDomain({', 'domainTable(', 'storageDomain.open(', ".put('last', {", ".get('last')", 'domain?.close()']) assert.ok(host.includes(call), `recipe: ${call}`)
})

test('a connector scaffolded for an app of the plan provides its service, and its own test checks that it does', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-recipe-'))
  try {
    const base = { kind: 'tool', name: 'crm-deals', title: 'CRM deals', description: 'Deals.', dshVersion: '0.2.2-rc.5', schemasteryVersion: '3.19.0' }
    for (const extra of [{}, { settings: true }, { credential: true }]) {
      const to = join(dir, Object.keys(extra)[0] ?? 'plain')
      await scaffold({ ...base, ...extra, dir: to, service: 'crmDeals' })
      const index = await readFile(join(to, 'index.js'), 'utf8')
      assert.match(index, /^export const SERVICE = 'crmDeals'$/m)
      assert.match(index, /^  ctx\.provide\(SERVICE, \{\n    echo: /m)
      assert.match(await readFile(join(to, 'test', 'plugin.test.mjs'), 'utf8'), /typeof provided\[plugin\.SERVICE\]\?\.echo/)
    }
    await assert.rejects(scaffold({ ...base, dir: join(dir, 'bad'), service: 'crm-deals' }), /camelCase/)
    await assert.rejects(scaffold({ ...base, kind: 'app', dir: join(dir, 'app'), service: 'crmDeals' }), /only for kind tool/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
