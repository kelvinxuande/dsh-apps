import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { againstRoutes, againstDescription, parseDescription, routeConflicts } from '../lib/spec.js'
import { keepDescription, keptDescription, specAddress } from '../lib/spec-store.js'

const parsed = v => { const d = parseDescription(typeof v === 'string' ? v : JSON.stringify(v)); assert.ok(!('problem' in d), d.problem); return d }
const faults = (d, r) => againstDescription(d, [{ headers: { 'content-type': 'application/json' }, ...r }]).faults.flatMap(f => f.faults).join('\n')
const json = schema => ({ required: true, content: { 'application/json': { schema } } })

test('a Xero refresh uses Basic auth and the published tenant lookup path', async () => {
  const { xeroOAuth, xeroRequestFaults } = await import('../lib/requests.js')
  const { briefGaps } = await import('../lib/plan.js')
  const brief = { service: 'GET https://api.xero.com/Connections', auth: 'client secret and refresh token',
    spec: 'https://raw.githubusercontent.com/XeroAPI/Xero-OpenAPI/master/xero-identity.yaml',
    sources: [{ at: 'https://developer.xero.com/documentation/guides/oauth2/auth-flow/', covers: ['service', 'auth'] }] }
  assert.equal(xeroOAuth(brief), true)
  assert.match(briefGaps(brief).join(' '), /Basic.*GET \/connections/)
  const token = { method: 'POST', url: '/connect/token', body: 'grant_type=refresh_token&refresh_token=opaque',
    headers: { 'content-type': 'application/x-www-form-urlencoded' } }
  const wrong = xeroRequestFaults([{ ...token, body: token.body + '&client_secret=private' }, { method: 'GET', url: '/Connections' }])
  assert.match(wrong.join(' '), /Basic/)
  assert.match(wrong.join(' '), /GET \/connections/)
  assert.doesNotMatch(wrong.join(' '), /private|opaque/)
  assert.deepEqual(xeroRequestFaults([{ ...token, headers: { ...token.headers, authorization: 'Basic dGVzdDp0ZXN0' } }]), [])
  const d = parsed({ openapi: '3.0.0', paths: { '/Connections': { 'x-basepath': 'https://api.xero.com', get: {} } } })
  assert.equal(faults(d, { method: 'GET', url: '/connections' }), '')
  assert.match(faults(d, { method: 'GET', url: '/Connections' }), /expected GET \/connections/)
  const identity = parsed({ openapi: '3.0.0', servers: [{ url: 'https://api.xero.com' }], paths: {
    '/Connections': { get: { operationId: 'getConnections', 'x-basepath': 'https://api.xero.com' } },
    '/Connections/{id}': { delete: { 'x-basepath': 'https://api.xero.com' } },
  } })
  assert.equal(faults(identity, { method: 'GET', url: '/connections' }), '')
  assert.match(faults(identity, { method: 'GET', url: '/Connections' }), /expected GET \/connections/)
  assert.equal(faults(identity, { method: 'DELETE', url: '/Connections/123' }), '')
  const other = parsed({ openapi: '3.0.0', paths: { '/Connections': { get: { 'x-basepath': 'https://other.test' } } } })
  assert.match(faults(other, { method: 'GET', url: '/connections' }), /expected GET \/Connections/)
})

test('a declared route conflict is reported once before the build', () => {
  const d = parsed({ openapi: '3.0.0', paths: { '/connections': { get: {} } } })
  assert.deepEqual(routeConflicts(d, ['GET /connections', 'GET /unlisted', 'POST /Connections']), [])
  assert.deepEqual(routeConflicts(d, ['GET /Connections', 'GET /Connections']), ['GET /Connections conflicts with GET /connections'])
  const repeated = [{ method: 'GET', url: '/Connections' }, { method: 'GET', url: '/Connections' }]
  assert.equal(againstRoutes(['GET /connections'], repeated).length, 1)
})

test('literal paths retain case while parameters and declared aliases still match', () => {
  const d = parsed({ openapi: '3.0.0', paths: {
    '/connections': { get: {} }, '/v2/Invoices/{id}': { get: {} }, '/alias': { get: {} },
  } })
  const get = url => ({ method: 'GET', url })
  assert.match(faults(d, get('/Connections')), /expected GET \/connections/)
  assert.match(faults(d, get('/v2/invoices/AbCd')), /expected GET \/v2\/Invoices/)
  for (const path of ['/connections', '/v2/Invoices/AbCd', '/Invoices/AbCd', '/alias']) assert.equal(faults(d, get(path)), '')
  assert.equal(againstRoutes(['GET /connections'], [get('/Connections')]).length, 1)
  assert.equal(againstRoutes(['GET /connections', 'GET /Connections'], [get('/Connections')]).length, 0)
})

test('a Google discovery document holds an enum to its own spelling, and a path to its operations', () => {
  const d = parsed({
    kind: 'discovery#restDescription', rootUrl: 'https://gmail.googleapis.com/', servicePath: '', parameters: { alt: { type: 'string', location: 'query' } }, schemas: {},
    resources: { users: { resources: { messages: { methods: { get: {
      httpMethod: 'GET', path: 'gmail/v1/users/{userId}/messages/{id}', flatPath: 'gmail/v1/users/{userId}/messages/{id}', parameterOrder: ['userId', 'id'],
      parameters: { userId: { type: 'string', location: 'path', required: true }, id: { type: 'string', location: 'path', required: true }, format: { type: 'string', location: 'query', enum: ['minimal', 'full', 'raw', 'metadata'] } },
    } } } } } },
  })
  const url = '/gmail/v1/users/me/messages/m1?format='
  assert.match(faults(d, { method: 'GET', url: `${url}METADATA` }), /format.*METADATA/s)
  assert.equal(faults(d, { method: 'GET', url: `${url}metadata` }), '')
  assert.deepEqual(againstDescription(d, [{ method: 'GET', url: '/gmail/v1/nothing' }]).unknown, ['GET /gmail/v1/nothing'])
})

const items = parsed({
  openapi: '3.0.0', info: { title: 't', version: '1' }, servers: [{ url: 'https://api.example.com' }],
  paths: {
    '/v1/items/query': { post: {
      parameters: [{ name: 'fields', in: 'query', schema: { type: 'array', items: { type: 'string' } } }],
      requestBody: json({ type: 'object', additionalProperties: false, required: ['filter'], properties: { filter: { type: 'object' } } }), responses: {},
    } },
    '/v1/pages': { post: { requestBody: json({ type: 'object', required: ['body'], properties: { body: { oneOf: [
      { type: 'object', properties: { representation: { type: 'string', enum: ['storage', 'wiki'] }, value: { type: 'string' } } },
      { type: 'object', properties: { storage: { type: 'object', properties: { value: { type: 'string' } } } } },
    ] } } }), responses: {} } },
    '/v1/refunds': { post: { requestBody: { content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', additionalProperties: false, properties: { charge: { type: 'string' }, amount: { type: 'integer' } } } } } }, responses: {} } },
  },
})

test('a value of a discovery document\'s type `any` may be of every type', () => {
  const d = parsed({ kind: 'discovery#restDescription', rootUrl: 'https://sheets.googleapis.com/', servicePath: '', schemas: { ValueRange: { id: 'ValueRange', type: 'object', properties: { values: { type: 'array', items: { type: 'array', items: { type: 'any' } } } } } },
    resources: { values: { methods: { update: { httpMethod: 'PUT', path: 'v4/values/{range}', parameters: { range: { type: 'string', location: 'path', required: true } }, request: { $ref: 'ValueRange' } } } } } })
  assert.equal(faults(d, { method: 'PUT', url: '/v4/values/A1', body: JSON.stringify({ values: [[100, 'x', true, null]] }) }), '')
})

test('an OpenAPI document says which value is in the wrong place, and which is missing', () => {
  const post = (url, body) => ({ method: 'POST', url, body: JSON.stringify(body) })
  assert.match(faults(items, post('/v1/items/query', { filter: {}, fields: ['name'] })), /fields/)
  assert.match(faults(items, post('/v1/items/query', {})), /filter/)
  assert.equal(faults(items, post('/v1/items/query?fields=name&fields=owner', { filter: {} })), '')
})

test('a body that may take one of two shapes is held to them, and either is taken', () => {
  const page = body => ({ method: 'POST', url: '/v1/pages', body: JSON.stringify({ body }) })
  assert.equal(faults(items, page({ representation: 'storage', value: 'x' })), '')
  assert.equal(faults(items, page({ storage: { value: 'x' } })), '')
  assert.notEqual(faults(items, page({ representation: 'Storage', value: 'x' })), '')
})

test('a form is read as a form', () => {
  const form = body => ({ method: 'POST', url: '/v1/refunds', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body })
  assert.equal(faults(items, form('charge=ch_1&amount=500')), '')
  assert.match(faults(items, form('charge=ch_1&ammount=500')), /ammount/)
})

test('a GraphQL schema refuses a field and a variable the service does not have', () => {
  const d = parsed('type Query { issues(first: Int): IssueConnection! }\ntype IssueConnection { nodes: [Issue!]! }\ntype Issue { id: ID! title: String! }')
  const ask = query => ({ method: 'POST', url: '/graphql', body: JSON.stringify({ query }) })
  assert.equal(faults(d, ask('{ issues(first: 5) { nodes { id title } } }')), '')
  assert.match(faults(d, ask('{ issues(first: 5) { nodes { id name } } }')), /name/)
})

test('a page that is no description is refused in words', () => {
  for (const t of ['<html><body>Docs</body></html>', '{"a":1}', '']) assert.ok(parseDescription(t).problem, JSON.stringify(t))
})

test('a description is fetched once, from the file behind a GitHub page, and read from this machine after that', async () => {
  const home = await mkdtemp(join(tmpdir(), 'spec-store-'))
  const env = { ...process.env, DSH_HOME: home, DSH_APPS_HOME: home, HOME: home }
  try {
    const url = `https://github.com/acme/specs/blob/main/${Math.random()}.json`
    const asked = []
    const fetch = async u => { asked.push(String(u)); return new Response(JSON.stringify({ openapi: '3.0.0', info: { title: 't', version: '1' }, paths: { '/a': { get: { responses: {} } } } })) }
    assert.equal(await keptDescription(url, env), undefined)
    assert.equal(await keepDescription(url, { fetch, env }), undefined)
    assert.equal(await keepDescription(url, { fetch, env }), undefined)
    assert.equal(asked.length, 1)
    assert.match(asked[0], /^https:\/\/raw\.githubusercontent\.com\/acme\/specs\/main\//)
    assert.ok(await keptDescription(url, env))
    assert.ok((await readdir(home, { recursive: true })).some(f => /specs/.test(f)), 'kept under the test\'s own home')
    assert.match(await keepDescription('https://x.example/none', { env, fetch: async () => new Response('no', { status: 404 }) }), /HTTP 404/)
    assert.match(await keepDescription('https://x.example/down', { env, fetch: async () => { throw new Error('offline') } }), /could not be fetched \(offline\)/)
  } finally { await rm(home, { recursive: true, force: true }) }
  assert.equal(specAddress({ spec: 'None found: the docs home, llms.txt and GitHub' }), undefined)
  assert.equal(specAddress({ spec: ' https://x.example/openapi.json ' }), 'https://x.example/openapi.json')
})
