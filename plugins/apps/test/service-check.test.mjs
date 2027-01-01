/**
 * What `apps_trial` finds out by itself about a connector tried against a stand-in: whether the
 * service's own description takes what it sent (spec.ts), whether it waits out one refusal, and
 * whether the trial can fail (rerun.ts). A script stands for dsh: it runs the bundle's own
 * `service.js` and answers as a model that called the tool would.
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SPEC = 'https://specs.example.com/openapi.json'
const DOCS = 'https://docs.example.com/items'
const FAKE_DSH = `#!${process.execPath}
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const args = process.argv.slice(2), home = process.env.DSH_HOME, profile = join(home, 'profiles', 'trial')
if (args.includes('--version')) { console.log('0.2.2'); process.exit(0) }
if (args.includes('--help')) { mkdirSync(profile, { recursive: true }); process.exit(0) }
if (args[0] === 'plugin') { const link = args.find(a => a.startsWith('link:')); if (link) writeFileSync(join(home, 'linked'), link.slice(5)); process.exit(0) }
const { list } = await import(pathToFileURL(join(readFileSync(join(home, 'linked'), 'utf8'), 'service.js')))
const baseUrl = /http:\\/\\/127\\.0\\.0\\.1:\\d+/.exec(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8'))[0]
let result, error
try { result = await list(baseUrl) } catch (e) { error = e.message }
const text = error ? 'It failed.' : 'Items: ' + result.items.map(i => i.title).join(', ')
mkdirSync(join(home, 'sessions', 's'), { recursive: true })
writeFileSync(join(home, 'sessions', 's', 'session.v1.jsonl'), [
  { type: 'request/header', data: { header: { tools: [{ name: 'list_items', description: 'Lists the items of the store.', parameters: { type: 'object', additionalProperties: false, properties: {} } }] } } },
  { type: 'tool/call', data: { callId: 'c1', name: 'list_items' } },
  { type: 'tool/result', data: { message: { toolCallId: 'c1', isError: Boolean(error), content: error ?? JSON.stringify(result) } } },
  { type: 'assistant/message', data: { message: { content: text } } },
].map(e => JSON.stringify(e)).join('\\n'))
console.log(JSON.stringify({ type: 'tool_call', tool: 'list_items', callId: 'c1' }))
console.log(JSON.stringify({ type: 'tool_result', callId: 'c1', status: error ? 'error' : 'completed', result: error ?? result }))
console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text }))
`
const INDEX = `import { list } from './service.js'
export const name = 'store-items'
export const inject = ['tools']
export function apply(ctx, config) {
  ctx.tools.register({
    name: 'list_items',
    description: 'Lists the items of the store.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    execute: () => list(config.baseUrl),
  })
}
`
/** The connector's calls. `waits`: a 429 is waited out. `sort`: a value the description may refuse. */
const service = ({ waits, sort = 'title' }) => `
async function call(url) {
  for (let tries = 0; ; tries++) {
    const response = await fetch(url, { headers: { authorization: 'Bearer test-key' } })
    ${waits ? "if (response.status === 429 && tries < 3) { await new Promise(r => setTimeout(r, Number(response.headers.get('retry-after')) * 1000)); continue }" : ''}
    if (!response.ok) throw new Error('The service answered HTTP ' + response.status)
    return response.json()
  }
}
export async function list(baseUrl) {
  const items = []
  let page = 1
  while (page) {
    const answer = await call(baseUrl + '/v1/items?sort=${sort}&page=' + page)
    for (const item of answer.items) items.push({ id: item.id, title: item.title })
    page = answer.next
  }
  return { items }
}
`

let home, server, baseUrl, tools
const was = {}
before(async () => {
  home = await mkdtemp(join(tmpdir(), 'service-check-'))
  for (const k of ['DSH_HOME', 'DSH_BIN']) was[k] = process.env[k]
  Object.assign(process.env, { DSH_HOME: home, DSH_BIN: join(home, 'dsh.mjs') })
  await writeFile(process.env.DSH_BIN, FAKE_DSH, { mode: 0o755 })
  server = createServer((req, res) => {
    const page = Number(new URL(req.url, 'http://x').searchParams.get('page'))
    if (req.headers.authorization !== 'Bearer test-key') { res.statusCode = 401; return res.end('{}') }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(page === 1 ? { items: [{ id: 1, title: 'Apple' }], next: 2 } : { items: [{ id: 2, title: 'Pear' }] }))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  const { registerTools } = await import('../lib/tools.js')
  tools = new Map()
  const description = { openapi: '3.0.0', info: { title: 'Items', version: '1' }, paths: { '/v1/items': { get: { parameters: [{ name: 'sort', in: 'query', schema: { type: 'string', enum: ['title', 'id'] } }, { name: 'page', in: 'query', schema: { type: 'integer' } }], responses: {} } } } }
  const fetch = async url => (String(url) === SPEC ? Response.json(description) : new Response('<html></html>'))
  registerTools({ get: () => undefined, on: () => () => {}, effect: () => {}, tools: { register: t => { tools.set(t.name, t); return () => {} } } }, { unsandboxedTrials: true, fetch })
})
after(async () => {
  for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  await new Promise(r => { server.closeAllConnections(); server.close(r) })
  await rm(home, { recursive: true, force: true })
})

/** A session whose plan names the description, with the connector written; what one trial of it says. */
async function session(id, how, spec = SPEC) {
  const { scaffold } = await import('../lib/scaffold.js')
  const { updateRecord } = await import('../lib/runs.js')
  const dir = join(home, id, 'store-items')
  await mkdir(join(home, id))
  await scaffold({ kind: 'tool', name: 'store-items', dir, title: 'Store items', description: 'Lists the items of the store.', dshVersion: '0.2.2-rc.1' })
  await writeFile(join(dir, 'service.js'), service(how))
  await writeFile(join(dir, 'index.js'), INDEX)
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  for (const k of ['scripts', 'dependencies', 'devDependencies']) delete pkg[k]
  if (pkg.files) pkg.files.push('service.js')
  await writeFile(join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
  await updateRecord(id, 'apps', r => { r.tools.push({ at: new Date().toISOString(), tool: 'web_fetch', args: { url: DOCS } }) })
  const exec = { agent: { id } }
  const plan = () => tools.get('apps_plan').execute({ summary: 'A connector.', bundles: [{ name: 'store-items', role: 'connector', brief: { service: 'GET /v1/items lists items', auth: 'A Bearer key', spec, sources: [{ at: DOCS, covers: ['service', 'auth'] }] } }], examples: [{ input: 'list the items by title', expect: 'Apple and Pear', sent: ['sort=title'] }, { input: 'a key the service refuses', expect: 'its HTTP 403' }] }, exec)
  const trial = (more = {}) => tools.get('apps_trial').execute({ dir, task: 'List the items.', expect_tool: 'list_items', ...(more.expect_error ? {} : { expect_text: 'Pear' }), settings: { baseUrl }, ...more }, exec)
  return { id, plan, trial }
}
const noted = async id => (await import('../lib/runs.js')).readRecord(id).then(r => r.trials.at(-1))

test('a connector that waits passes, and the host shows that the trial can fail', async () => {
  const s = await session('waits', { waits: true })
  await s.plan()
  const r = await s.trial()
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 3000))
  const t = await noted('waits')
  assert.equal(t.limit, 'waited')
  assert.ok(t.copies?.caught, JSON.stringify(t))
  const copies = t.attempts.filter(a => a.phase === 'broken-copy')
  assert.equal(copies.length, t.copies.tried)
  assert.equal(copies.at(-1).copy.outcome, 'caught')
  assert.ok(copies.every(a => a.copy.operator && a.copy.file))
  assert.match(r.hints.join('\n'), /the host broke this connector itself .*broken_copy: host/)
  // The same folder again: nothing is left to find out.
  const repeated = await s.trial()
  assert.equal(repeated.ok, true)
  const again = await noted('waits')
  assert.equal(again.limit, undefined)
  assert.equal(again.copies, undefined)
  assert.equal(again.attempts.some(a => a.phase === 'rate-limit' || a.phase === 'broken-copy'), false)
  const { verifyEvidence, trialNumber } = await import('../lib/evidence.js')
  assert.equal(again.reusedReplay, trialNumber(t))
  const different = await s.trial({ expect_text: 'Apple' })
  assert.equal(different.ok, true)
  assert.equal((await noted('waits')).limit, 'waited')
  assert.equal(await verifyEvidence({ session: 'waits', trial: trialNumber(t), fingerprint: t.fingerprint, hostCopy: true }), undefined)
})

test('a connector that gives up at a refusal fails, though its stand-in never refuses', async () => {
  const s = await session('gives-up', { waits: false })
  await s.plan()
  const r = await s.trial()
  assert.equal(r.ok, false)
  assert.match(r.issues.map(i => i.message).join('\n'), /GET \/v1\/items` was refused once with status 429/)
  assert.equal((await noted('gives-up')).limit, 'fault')
})

test('a value the service\'s description does not have fails the trial the stand-in passed', async () => {
  const s = await session('wrong-value', { waits: true, sort: 'TITLE' })
  await s.plan()
  const r = await s.trial()
  assert.equal(r.ok, false)
  assert.match(r.issues.map(i => i.message).join('\n'), /the service would refuse what this bundle sent[\s\S]*sort[\s\S]*TITLE/)
})

test('a trial of a refusal passes on the tool\'s error, and shows no tool returning', async () => {
  const s = await session('refusal', { waits: true })
  await s.plan()
  const gone = createServer((_req, res) => { res.statusCode = 403; res.end('{}') })
  await new Promise(r => gone.listen(0, '127.0.0.1', r))
  const settings = { baseUrl: `http://127.0.0.1:${gone.address().port}` }
  try {
    const r = await s.trial({ expect_error: 'HTTP 403', settings, examples: ['E2'] })
    assert.equal(r.ok, true, JSON.stringify(r).slice(0, 2000))
    assert.deepEqual((await noted('refusal')).toolsReturned, [])
    assert.equal((await s.trial({ expect_error: 'HTTP 404', settings })).ok, false)
    await assert.rejects(s.trial({ expect_error: 'HTTP 403', expect_text: 'Pear' }), /without `expect_text`/)
  } finally { await new Promise(r => { gone.closeAllConnections(); gone.close(r) }) }
})

test('a plan whose description is no description is refused, saying what is wrong', async () => {
  const s = await session('no-spec', { waits: true }, 'https://specs.example.com/page.html')
  await assert.rejects(s.plan(), /is no description a trial can use/)
})
