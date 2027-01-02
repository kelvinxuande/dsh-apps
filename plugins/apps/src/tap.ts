/**
 * The host's own record of what a bundle sends, taken between it and its stand-in.
 *
 * The agent writes the stand-in and the stand-in's log, so neither can show that a request is one
 * the service would take. In a trial, each address of this machine in the bundle's settings is
 * replaced with a tap's: a proxy on another port that passes every request on, passes the answer
 * back, and keeps both. The requests are then held to the service's own description (spec.ts).
 *
 * A tap can also answer from what an earlier run of the same trial recorded (`replay`), so the
 * trial runs again with the stand-in left as it was: once with a 429 put in, to see that the bundle
 * waits it out, and on broken copies of the bundle, to see that the trial can fail (rerun.ts).
 */
import { createHash } from 'node:crypto'
import { createServer, request, type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http'
import { connect, type Socket } from 'node:net'
import type { SentRequest } from './spec.js'

/** One request and its answer. `origin` is the stand-in's, as the settings gave it; `url` is the path and query. */
export interface Exchange extends SentRequest { origin: string; headers: Record<string, string>; body: string; /** The SHA-256 of the body's bytes, as a plan's `sent` names a file. */ sha256: string; status: number; answerHeaders: OutgoingHttpHeaders; answer: Buffer; /** Which run of a repeated trial it was in, the first being 1. */ run?: number }

/** What a stand-in was sent, answered or not. */
export type Received = Pick<Exchange, 'method' | 'url' | 'origin' | 'headers' | 'body' | 'sha256'>

export interface Replay {
  exchanges: readonly Exchange[]
  /** A fixture snapshot only answers recorded calls, in the recorded quantities. */
  strict?: boolean
  /** Answer this one of the recorded requests (its index) with a 429 and `Retry-After: 1` the first time it comes. */
  limit?: number
  /** What the replay saw, filled as it runs. */
  seen: { /** The 429 was given. */ limited: boolean; /** Requests answered from a recorded one of the same method and path only. */ loose: number; /** Requests nothing was recorded for. */ unknown: number }
}

export interface Tap { origin: string; url: string; close(): Promise<void> }

const LOCAL = /\bhttp:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+/gi
/** The addresses of this machine that some values name, each as an origin. */
export function localOrigins(value: unknown): string[] {
  const out = new Set<string>()
  const walk = (v: unknown): void => {
    if (typeof v === 'string') for (const m of v.match(LOCAL) ?? []) out.add(m)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(value)
  return [...out]
}

/** Every string of a value with some addresses put in place of others. */
export function swapped<T>(value: T, pairs: readonly (readonly [string, string])[]): T {
  if (typeof value === 'string') return pairs.reduce<string>((text, [from, to]) => text.replaceAll(new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`, 'gi'), to), value) as T
  if (Array.isArray(value)) return value.map(v => swapped(v, pairs)) as T
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swapped(v, pairs)])) as T
  return value
}

const flat = (h: IncomingHttpHeaders): Record<string, string> => Object.fromEntries(Object.entries(h).flatMap(([k, v]) => (v === undefined ? [] : [[k, Array.isArray(v) ? v.join(', ') : v]])))
/** Headers that belong to one connection, or that change when the text does. */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'upgrade', 'proxy-connection'])
const without = <T>(h: Record<string, T>, drop: ReadonlySet<string>) => Object.fromEntries(Object.entries(h).filter(([k]) => !drop.has(k.toLowerCase())))
/** An Office file's type has "xml" in its name, and the file is a zip. */
const isText = (type: unknown) => !/officedocument|opendocument/i.test(String(type ?? '')) && /json|text|xml|javascript|urlencoded/i.test(String(type ?? ''))
const pathOf = (url: string) => url.split('?')[0]!
/** What lets a call in: a recorded answer is given again only to a request that carries the same. */
const credentials = (h: Record<string, string>) => JSON.stringify(Object.entries(h).filter(([k]) => /auth|key|token|secret/i.test(k) && !/idempoten/i.test(k)).sort())

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const uuids = (text: string) => (text.match(UUID) ?? []).map(id => id.toLowerCase())
/** A body with each id that is not in `known` put out of it, or undefined when it has none, or is not text. */
const withoutIds = (body: string, known: ReadonlySet<string>): string | undefined => {
  if (body.includes('\uFFFD')) return undefined
  const out = body.replace(UUID, id => known.has(id.toLowerCase()) ? id : '<id>')
  return out === body ? undefined : out
}

/** The recorded answers as a queue for each request: given in the order recorded, the last again when a request comes more often.
 *
 * A random id (a UUID) that a bundle makes when it starts is another each run, so a request is also matched
 * with such ids left out of its body: a recorded one that no answer gave, and a sent one the recording has
 * nowhere. An id the service gave, or one sent in the place of another that is known, still has to match. */
function answers(origin: string, replay: Replay) {
  const queues = new Map<string, Exchange[]>()
  const put = (k: string, e: Exchange) => {
    const queue = queues.get(k) ?? []
    queue.push(e)
    queues.set(k, queue)
  }
  const same = (e: SentRequest & { sha256?: string }) => `= ${e.method} ${e.url}\n${replay.strict ? e.sha256 : e.body ?? ''}`
  const given = new Set(replay.exchanges.flatMap(e => uuids(`${e.answer.toString('latin1')} ${Object.values(e.answerHeaders).join(' ')}`)))
  const known = new Set([...given, ...replay.exchanges.flatMap(e => uuids(`${e.url} ${e.body}`))])
  const made = (e: SentRequest, ids: ReadonlySet<string>) => { const body = withoutIds(e.body ?? '', ids); return body === undefined ? undefined : `@ ${e.method} ${e.url}\n${body}` }
  const used = new Set<Exchange>()
  const like = (e: SentRequest) => `~ ${e.method} ${pathOf(e.url)}`
  for (const e of replay.exchanges) if (e.origin === origin) { put(same(e), e); const m = made(e, given); if (m) put(m, e); if (!replay.strict) put(like(e), e) }
  const take = (k: string | undefined) => {
    const q = k === undefined ? undefined : queues.get(k)
    if (!replay.strict) return q && q.length > 1 ? q.shift() : q?.[0]
    // One recorded answer may stand in two queues, and is given once.
    let e = q?.shift()
    while (e && used.has(e)) e = q!.shift()
    if (e) used.add(e)
    return e
  }
  return (r: SentRequest & { sha256?: string }): Exchange | 'refused' | undefined => {
    const exact = take(same(r)) ?? take(made(r, known))
    const found = exact ?? (replay.strict ? undefined : take(like(r)))
    if (!found) { replay.seen.unknown++; return undefined }
    if (credentials(r.headers ?? {}) !== credentials(found.headers)) {
      if (replay.strict) replay.seen.unknown++
      return 'refused'
    }
    if (!exact) replay.seen.loose++
    return found
  }
}

/**
 * Open a tap on one stand-in. `keep` is told of each exchange; with `replay` the stand-in is never
 * called.
 */
export async function openTap(origin: string, o: { keep?: (e: Exchange) => void; /** A request that got no answer: what was sent, when the stand-in took it and dropped it, else nothing. */ lost?: (e?: Received) => void; replay?: Replay; /** The body to pass on in place of the one sent, when it is another. `keep` is told of the one sent. */ forward?: (e: Received) => string | undefined } = {}): Promise<Tap> {
  const upstream = new URL(origin)
  const host = upstream.hostname.replace(/^\[|\]$/g, '')
  const port = Number(upstream.port)
  const recorded = o.replay ? answers(origin, o.replay) : undefined
  const limited = o.replay?.limit === undefined ? undefined : o.replay.exchanges[o.replay.limit]
  let url = ''
  const sockets = new Set<Socket>()
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (c: Buffer) => parts.push(c))
    req.on('error', () => res.destroy())
    req.on('end', () => {
      const bytes = Buffer.concat(parts)
      const sent: SentRequest & { headers: Record<string, string>; body: string } = { method: req.method ?? 'GET', url: req.url ?? '/', headers: flat(req.headers), body: bytes.toString('utf8') }
      const reply = (status: number, headers: OutgoingHttpHeaders, body: Buffer) => {
        // An answer that names the stand-in's address (the next page's, a file's) keeps the bundle on the tap.
        // latin1 keeps every byte as it is, whatever the text's own encoding.
        const plainText = isText(headers['content-type']) && /^(identity)?$/i.test(String(headers['content-encoding'] ?? ''))
        const out = plainText ? Buffer.from(swapped(body.toString('latin1'), [[origin, url]]), 'latin1') : body
        res.writeHead(status, { ...swapped(without(headers as Record<string, never>, HOP), [[origin, url]]), 'content-length': out.length })
        res.end(req.method === 'HEAD' ? undefined : out)
      }
      const plain = (status: number, headers: OutgoingHttpHeaders, error: string) => reply(status, { 'content-type': 'application/json', ...headers }, Buffer.from(JSON.stringify({ error: { code: status, message: error } })))
      if (recorded) {
        if (limited && !o.replay!.seen.limited && limited.origin === origin && sent.method === limited.method && pathOf(sent.url) === pathOf(limited.url) && (sent.url === limited.url || !o.replay!.exchanges.some(e => e.origin === origin && e.method === sent.method && e.url === sent.url))) {
          o.replay!.seen.limited = true
          return plain(429, { 'retry-after': '1' }, 'Too many requests. Retry after 1 second.')
        }
        const found = recorded(o.replay!.strict ? { ...sent, sha256: createHash('sha256').update(bytes).digest('hex') } : sent)
        if (found === 'refused') return plain(401, {}, 'The credential is missing or is not the one expected.')
        if (!found) return plain(404, {}, 'Not found.')
        // Observers of a replay need the order of the actual reads, including the click boundary.
        o.keep?.({ ...found, ...sent, origin })
        return reply(found.status, found.answerHeaders, found.answer)
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const instead = o.forward?.({ ...sent, origin, sha256 })
      const passed = instead === undefined ? bytes : Buffer.from(instead)
      const up = request({ host, port, method: sent.method, path: sent.url, headers: { ...without(req.headers as Record<string, string>, new Set(['connection', 'accept-encoding', 'transfer-encoding'])), ...(passed.length || req.headers['content-length'] !== undefined ? { 'content-length': passed.length } : {}), host: upstream.host } }, answer => {
        const keep = (body: Buffer) => o.keep?.({ ...sent, sha256, origin, status: answer.statusCode ?? 0, answerHeaders: answer.headers, answer: body })
        // A stream of events is passed on as it comes: it may never end.
        if (/event-stream/i.test(String(answer.headers['content-type'] ?? ''))) {
          keep(Buffer.alloc(0))
          res.writeHead(answer.statusCode ?? 502, without(answer.headers as Record<string, string>, HOP))
          answer.pipe(res)
          answer.on('error', () => res.destroy())
          res.on('close', () => answer.destroy())
          return
        }
        const got: Buffer[] = []
        answer.on('data', (c: Buffer) => got.push(c))
        answer.on('error', () => res.destroy())
        answer.on('end', () => { const body = Buffer.concat(got); keep(body); reply(answer.statusCode ?? 502, answer.headers, body) })
      })
      // A stand-in that went away looks to the bundle as it would without the tap: a connection that fails.
      up.on('error', (e: NodeJS.ErrnoException) => { o.lost?.(e.code === 'ECONNREFUSED' ? undefined : { ...sent, origin, sha256 }); res.destroy() })
      res.on('close', () => { if (!res.writableEnded) up.destroy() })
      up.end(passed)
    })
  })
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  server.on('upgrade', (req, socket, head) => {
    if (o.replay) { o.replay.seen.unknown++; socket.destroy(); return }
    const up = connect({ host, port }, () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${req.rawHeaders.flatMap((h, i, all) => (i % 2 ? [] : [`${h}: ${all[i + 1]}`])).join('\r\n')}\r\n\r\n`)
      up.write(head)
      up.pipe(socket).pipe(up)
    })
    up.on('error', () => socket.destroy())
    socket.on('error', () => up.destroy())
    socket.on('close', () => up.destroy())
  })
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done) })
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { origin, url, close: () => new Promise(done => { server.close(() => done()); for (const s of sockets) s.destroy() }) }
}
