import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { localOrigins, openTap, swapped } from '../lib/tap.js'

const standIn = async handle => {
  const server = createServer(async (req, res) => { let body = ''; for await (const c of req) body += c; handle(req, res, body) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => { server.closeAllConnections(); server.close(r) }) }
}

test('the addresses of this machine are found in settings and swapped both ways', () => {
  const settings = { baseUrl: 'http://127.0.0.1:4011/v1', nested: { other: 'http://localhost:4012' }, far: 'https://api.example.com', n: 3 }
  assert.deepEqual(localOrigins(settings).sort(), ['http://127.0.0.1:4011', 'http://localhost:4012'])
  const to = swapped(settings, [['http://127.0.0.1:4011', 'http://127.0.0.1:5000']])
  assert.equal(to.baseUrl, 'http://127.0.0.1:5000/v1')
  assert.equal(to.far, settings.far)
})

test('a tap passes calls on, keeps each, and leads the next page\'s address through itself', async () => {
  let origin
  const service = await standIn((req, res, body) => {
    if (req.url === '/items') { res.setHeader('content-type', 'application/json'); res.setHeader('link', `<${origin}/items?page=2>; rel="next"`); return res.end(JSON.stringify({ next: `${origin}/items?page=2` })) }
    res.statusCode = 201
    res.end(`${req.method} ${req.url} ${body}`)
  })
  origin = service.origin
  const kept = []
  const tap = await openTap(origin, { keep: e => kept.push(e) })
  try {
    const first = await fetch(`${tap.url}/items`)
    const { next } = await first.json()
    assert.ok(next.startsWith(tap.url), next)
    assert.ok(first.headers.get('link').includes(tap.url))
    const second = await fetch(next, { method: 'POST', body: 'hello' })
    assert.equal(second.status, 201)
    assert.equal(await second.text(), 'POST /items?page=2 hello')
    assert.deepEqual(kept.map(e => [e.method, e.url, e.body, e.status, e.origin]), [['GET', '/items', '', 200, origin], ['POST', '/items?page=2', 'hello', 201, origin]])
    assert.match(kept[1].sha256, /^2cf24dba5fb0/)
  } finally { await tap.close(); await service.close() }
})

test('a strict snapshot refuses a different body and an extra write without contacting the stand-in', async () => {
  const kept = []
  let calls = 0
  const service = await standIn((_req, res) => { calls++; res.end('ok') })
  const live = await openTap(service.origin, { keep: e => kept.push(e) })
  const write = (tap, body) => fetch(tap.url + '/item', { method: 'PATCH', body })
  await write(live, 'one')
  await live.close()
  const replay = { exchanges: kept, strict: true, seen: { limited: false, loose: 0, unknown: 0 } }
  const tap = await openTap(service.origin, { replay })
  try {
    assert.equal((await write(tap, 'two')).status, 404)
    assert.equal((await write(tap, 'one')).status, 200)
    assert.equal((await write(tap, 'one')).status, 404)
    assert.equal(replay.seen.unknown, 2)
    assert.equal(calls, 1)
  } finally { await tap.close(); await service.close() }
})

test('an id the app made itself may differ in a replay, and one the service knows may not', async () => {
  const kept = []
  const [a, b, mine, again, page, other] = [1, 2, 3, 4, 5, 6].map(n => `${n}0000000-0000-4000-8000-000000000000`)
  const service = await standIn((_req, res) => res.end(JSON.stringify({ id: page })))
  const send = async (tap, body) => (await fetch(`${tap.url}/ask`, { method: 'POST', body: JSON.stringify(body) })).status
  const live = await openTap(service.origin, { keep: e => kept.push(e) })
  for (const body of [{ n: 1, run: mine }, { n: 2, run: mine }, { n: 3, page }, { n: 4, set: a }, { n: 5, set: b }]) await send(live, body)
  await live.close()
  const seen = { limited: false, loose: 0, unknown: 0 }
  const tap = await openTap(service.origin, { replay: { exchanges: kept, strict: true, seen } })
  try {
    assert.equal(await send(tap, { n: 2, run: again }), 200)
    assert.equal(await send(tap, { n: 1, run: again }), 200)
    assert.equal(await send(tap, { n: 1, run: again }), 404, 'given once')
    assert.equal(await send(tap, { n: 1, run: mine }), 404, 'whichever id asks')
    assert.equal(await send(tap, { n: 1 }), 404, 'left out is not another')
    assert.equal(await send(tap, { n: 3, page: other }), 404, 'the service gave that one')
    assert.equal(await send(tap, { n: 4, set: b }), 404, 'sent in the place of another')
    assert.equal(await send(tap, { n: 4, set: a }), 200)
    assert.equal(seen.unknown, 5)
  } finally { await tap.close(); await service.close() }
})

test('a replay answers from the recording alone: one refusal, a wrong credential and an unknown request', async () => {
  const kept = []
  const service = await standIn((req, res) => res.end(`page ${new URL(req.url, 'http://x').searchParams.get('p')}`))
  const headers = { authorization: 'Bearer good' }
  const live = await openTap(service.origin, { keep: e => kept.push(e) })
  for (const p of [1, 2]) await (await fetch(`${live.url}/a?p=${p}`, { headers })).text()
  await live.close()
  await service.close()
  const seen = { limited: false, loose: 0, unknown: 0 }
  const tap = await openTap(service.origin, { replay: { exchanges: kept, limit: 1, seen } })
  try {
    assert.equal(await (await fetch(`${tap.url}/a?p=1`, { headers })).text(), 'page 1')
    const refused = await fetch(`${tap.url}/a?p=2`, { headers })
    assert.deepEqual([refused.status, refused.headers.get('retry-after')], [429, '1'])
    assert.equal(await (await fetch(`${tap.url}/a?p=2`, { headers })).text(), 'page 2', 'refused once only')
    assert.equal((await fetch(`${tap.url}/a?p=1`, { headers: { authorization: 'Bearer bad' } })).status, 401)
    assert.equal(seen.unknown, 0)
    assert.equal((await fetch(`${tap.url}/b`, { headers })).status, 404)
    assert.deepEqual([seen.limited, seen.unknown], [true, 1])
  } finally { await tap.close() }
})
