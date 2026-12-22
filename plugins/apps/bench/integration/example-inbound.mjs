// An example of the inbound pattern, in the service format (README.md here). It is not a task:
// it is not in services/, so build.mjs leaves it out. The check's own tests replay it
// (test/integration.test.mjs), and a service with signed events can copy its parts.
//
// "Pager" sends signed events to a listener the plugin runs; for an `alert.opened` event the
// plugin acknowledges the alert through the API. The signature is HMAC-SHA256 over
// `<timestamp>.<body>` with the signing secret, hex, in `X-Pager-Signature: v1=<hex>`, with the
// Unix time in `X-Pager-Timestamp`; an event older than 5 minutes must be ignored.
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { httpClient } from './client.mjs'

export const slug = 'example-inbound'
export const split = 'train'
export const level = 'hard'
export const service = 'Pager (an invented service, for the framework\'s own tests)'
export const sources = ['none: an invented service']
export const requirement = `Acknowledge every alert our Pager service opens. Settings: \`token\` (secret, sent as \`Authorization: Bearer\`), \`baseUrl\` (default \`https://pager.example/api\`), \`signingSecret\` (secret) and \`eventsPort\` (the local port to listen on for Pager's events; 0 turns the listener off). Pager posts each event as JSON to \`/events\` on that port, signed: \`X-Pager-Signature: v1=<hex HMAC-SHA256 of "<timestamp>.<body>" under the signing secret>\` and \`X-Pager-Timestamp\` (Unix seconds). For a correctly signed \`alert.opened\` event no older than 5 minutes, call \`POST <baseUrl>/alerts/<id>/ack\`. Ignore anything else. Also provide a tool that lists the acknowledged alerts.`

export const settings = {
  token: { kind: 'secret', testValue: 'pgr-BENCH-0001-example-inbound' },
  baseUrl: { kind: 'url', default: 'https://pager.example/api' },
  signingSecret: { kind: 'secret', testValue: 'whsec-BENCH-0001-example-inbound' },
  eventsPort: { kind: 'port', default: 0 },
}
export const styles = { auth: 'bearer', inbound: 'hmac-sha256' }
export const auth = { kind: 'bearer', setting: 'token' }
export const inbound = { portSetting: 'eventsPort', path: '/events' }

/** Sign an event as Pager does. `mode` is valid, forged (another secret) or stale (10 minutes old). */
export function sign({ body, values, mode, now }) {
  const timestamp = String(Math.floor(now / 1000) - (mode === 'stale' ? 600 : 0))
  const secret = mode === 'forged' ? 'not-the-signing-secret' : values.signingSecret
  return { headers: { 'x-pager-timestamp': timestamp, 'x-pager-signature': `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}` } }
}

export const tools = [{ name: 'list_acknowledged', description: 'The alerts acknowledged so far.', parameters: { type: 'object', properties: {}, required: [] } }]
export function createState() { return { acked: [] } }
export const operations = [
  { id: 'alerts.ack', methods: ['POST'], path: '/alerts/:id/ack', handler(state, req) { state.acked.push(req.pathParams.id); return { body: { id: req.pathParams.id, status: 'acknowledged' } } } },
  { id: 'alerts.acked', methods: ['GET'], path: '/alerts/acknowledged', handler: state => ({ body: { alerts: state.acked } }) },
]

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { authorization: `Bearer ${s.token}` }, secret: s.token }, flaws, log })
  let server
  if (s.eventsPort) {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', async () => {
        const timestamp = String(req.headers['x-pager-timestamp'] ?? '')
        const want = `v1=${createHmac('sha256', s.signingSecret).update(`${timestamp}.${body}`).digest('hex')}`
        const got = String(req.headers['x-pager-signature'] ?? '')
        const signed = got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
        const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300
        if (!flaws.acceptForged && !(signed && fresh)) { res.writeHead(401).end('bad signature'); return }
        res.writeHead(200).end('ok')
        let event; try { event = JSON.parse(body) } catch { return }
        if (event?.type === 'alert.opened') await http.request('POST', `/alerts/${encodeURIComponent(event.alert.id)}/ack`, {}).catch(() => undefined)
      })
    })
    await new Promise(r => server.listen(s.eventsPort, '127.0.0.1', r))
  }
  return {
    tools: { async list_acknowledged() { const r = await http.request('GET', '/alerts/acknowledged'); if (r.status !== 200) throw new Error(`Pager failed: HTTP ${r.status}`); return r.body } },
    stop: () => new Promise(r => (server ? server.close(() => r()) : r())),
  }
}

const opened = id => ({ type: 'alert.opened', alert: { id } })
export const tests = [
  { webhook: { body: opened('AL-1') }, pattern: 'inbound', expect: { requests: [{ op: 'alerts.ack', path: '/alerts/AL-1/ack' }] } },
  { webhook: { body: opened('AL-2'), sign: 'forged' }, pattern: 'inbound', expect: { noRequests: true }, catches: ['acceptForged'] },
  { webhook: { body: opened('AL-3'), sign: 'stale' }, pattern: 'inbound', expect: { noRequests: true }, catches: ['acceptForged'] },
  { webhook: { body: { type: 'alert.closed', alert: { id: 'AL-1' } } }, pattern: 'inbound', expect: { noRequests: true } },
  { tool: 'list_acknowledged', arguments: {}, pattern: 'basic', expect: { contains: ['AL-1'], absent: ['AL-2', 'AL-3'] }, catches: ['acceptForged'] },
]
