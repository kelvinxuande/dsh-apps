import { createHash, randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ProtectedWrite } from './runs.js'

type Settings = { apiKey?: string; baseUrl?: string }
type Target = { charge: string; amount: number; currency: string }
type Execution = { agent?: object; signal?: AbortSignal }
type Questions = { webAgent?: object; ask: (input: Execution & { questions: { id: string; header: string; question: string; options: { label: string }[] }[] }) => Promise<{ answers: { id: string; selected?: string[]; custom?: string }[] }> }
type Input = { action?: string; charge?: string; confirmation?: string }

/** The first supported operation. The account, charge and exact remaining amount come from the service. */
export function writeProblem(writes: ProtectedWrite[] | undefined): string | undefined {
  if (!writes?.length) return undefined
  const [w] = writes
  if (writes.length !== 1 || w.operation !== 'stripe.refund' || w.resource !== 'charge' || w.approval !== 'host' ||
    w.preview?.join(',') !== 'charge,amount,currency') return 'Use one protected write with operation "stripe.refund", resource "charge", preview ["charge","amount","currency"] and approval "host".'
  return undefined
}

type RefundRecord = {
  target: Target
  key: string
  at: number
  status: 'unknown' | 'pending' | 'succeeded'
  refund?: string
}
type Journal = {
  get: (id: string) => RefundRecord | undefined
  put: (id: string, value: RefundRecord) => Promise<void>
}

export function refundHost(config: Settings, questions: () => Questions | undefined, deps: {
  fetch: typeof fetch
  now: () => number
  randomUUID: typeof randomUUID
  createHash: typeof createHash
  journal?: () => Promise<Journal | undefined>
} = { fetch, now: Date.now, randomUUID, createHash }) {
  const previews = new Map<string, { webAgent?: object; scope: object | string; account: string; target: Target; expires: number; replay?: string }>()
  // One host owns both entry points. Hold the reservation across approval, durable storage and dispatch.
  const active = new Set<string>()
  const digest = (value: unknown) => deps.createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const refused = (summary: string) => ({ summary, outcome: 'refused' })
  const money = (amount: number, currency: string) => {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency })
    // Stripe keeps two decimals for these, which Intl gives none.
    const digits = /^(isk|ugx)$/i.test(currency) ? 2 : format.resolvedOptions().maximumFractionDigits!
    return format.format(amount / 10 ** digits)
  }
  const run = async (input: Input, scope: object | string, exec: Execution) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return refused('Invalid request.')
    const { action = 'list', charge, confirmation } = input
    if (action === 'refund' && (typeof confirmation !== 'string' || !previews.has(confirmation))) return refused('A current preview from this session is required.')
    if (!scope || exec.signal?.aborted || Object.keys(input).some(k => !['action', 'charge', 'confirmation'].includes(k))) return refused('Invalid request or missing session.')
    const base = (config.baseUrl || 'https://api.stripe.com').replace(/\/+$/, '').replace(/\/v1$/, '')
    const key = config.apiKey
    if (!key) return refused('Set apiKey in the plugin settings before accessing Stripe.')
    const stripe = new URL(base)
    if (stripe.origin !== 'https://api.stripe.com' && !(stripe.protocol === 'http:' && stripe.hostname === '127.0.0.1')) return refused('Use Stripe or a loopback stand-in.')
    const request = async (path: string, body?: URLSearchParams, idempotency?: string) => {
      const timeout = AbortSignal.timeout(30_000)
      const signal = exec.signal ? AbortSignal.any([exec.signal, timeout]) : timeout
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted()
        const response = await deps.fetch(base + '/v1/' + path, {
          method: body ? 'POST' : 'GET', body, redirect: 'error', signal,
          headers: { authorization: 'Basic ' + Buffer.from(key + ':').toString('base64'), ...(idempotency ? { 'Idempotency-Key': idempotency } : {}) },
        })
        if (response.ok) return response.json()
        if (body || response.status !== 429 || attempt >= 2) throw new Error('Stripe returned HTTP ' + response.status)
        const retry = response.headers.get('retry-after')
        const wait = !retry ? 500 * 2 ** attempt : /^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - deps.now()
        if (!Number.isFinite(wait) || wait > 10_000) throw new Error('Stripe read retry budget exhausted')
        await response.body?.cancel()
        await new Promise<void>((resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(signal.reason) }
          const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, Math.max(0, wait))
          signal.addEventListener('abort', abort, { once: true })
          if (signal.aborted) abort()
        })
      }
    }
    const accountId = async () => {
      const result = await request('account')
      if (typeof result.id !== 'string' || !/^acct_[A-Za-z0-9_]+$/.test(result.id)) throw new Error('Unverified Stripe account')
      return digest([base, result.id])
    }
    const account = await accountId()
    const session = digest([account, key])
    const operationOf = (id: string) => digest(['stripe.refund', account, id])
    const journal = await deps.journal?.()
    const list = async () => {
      const charges = []
      const seen = new Set<string>()
      let after = ''
      for (;;) {
        const page = await request('charges?limit=100' + (after ? '&starting_after=' + encodeURIComponent(after) : ''))
        if (!Array.isArray(page.data) || typeof page.has_more !== 'boolean') throw new Error('Invalid charge list')
        for (const c of page.data) {
          if (!c.id || seen.has(c.id)) throw new Error('Invalid charge pagination')
          seen.add(c.id)
          charges.push(c)
          after = c.id
        }
        if (!page.has_more) return charges
        if (!page.data.length) throw new Error('Missing next page')
      }
    }
    const current = async () => {
      const c = (await list()).find(c => c.id === charge)
      const amount = c?.amount - c?.amount_refunded
      if (!c?.paid || c.refunded || !Number.isSafeInteger(amount) || amount < 1 || !/^[a-z]{3}$/.test(c.currency)) return undefined
      return { charge: c.id, amount, currency: c.currency }
    }
    const replayable = (record: RefundRecord) => record.status === 'unknown' && deps.now() >= record.at && deps.now() - record.at < 23 * 60 * 60 * 1000
    const match = (record: RefundRecord, result: { charge?: unknown; amount?: unknown; currency?: unknown; id?: unknown; metadata?: { dsh_operation?: unknown } }) => result?.charge === record.target.charge && result.amount === record.target.amount &&
      result.currency === record.target.currency && typeof result.id === 'string' && result.id.startsWith('re_') &&
      (!record.refund || record.refund === result.id) && result.metadata?.dsh_operation === record.key
    const reconcile = async (operation: string, record: RefundRecord) => {
      if (record.status === 'succeeded' || active.has(operation)) return record
      const page = await request('refunds?charge=' + encodeURIComponent(record.target.charge) + '&limit=100')
      if (!Array.isArray(page.data) || page.has_more !== false) throw new Error('Incomplete refund history')
      const refund = page.data.find((r: Parameters<typeof match>[1]) => match(record, r))
      if (!refund || !['succeeded', 'pending'].includes(refund.status)) return record
      const next = { ...record, status: refund.status, refund: refund.id }
      const latest = journal!.get(operation)
      if (latest?.status === 'succeeded') return latest
      await journal!.put(operation, next)
      return next
    }
    if (action === 'list' && charge === undefined && confirmation === undefined) {
      const rows = []
      for (const c of await list()) {
        const operation = operationOf(c.id)
        const record = journal?.get(operation)
        const state = record && await reconcile(operation, record).catch(() => record)
        rows.push({
          charge: c.id, description: c.description, customer: c.customer, amount: money(c.amount, c.currency),
          refunded: state ? state.status === 'succeeded' : c.refunded,
          pending: state?.status === 'pending', unknown: state?.status === 'unknown',
          recoverable: Boolean(state && replayable(state) && !c.refunded && !active.has(operation)),
        })
      }
      return { summary: rows.length + (rows.length === 1 ? ' charge' : ' charges'), rows, writable: Boolean(journal) }
    }
    if (typeof charge !== 'string' || !/^ch_[A-Za-z0-9_]+$/.test(charge)) return refused('Select a charge first.')
    if (!journal) return refused('Refund disabled. Durable host storage is unavailable.')
    const operation = operationOf(charge)
    const now = deps.now()
    for (const [id, p] of previews) if (p.expires <= now) previews.delete(id)
    if (action === 'preview' && confirmation === undefined) {
      if (active.has(operation)) return refused('Refund already in progress.')
      const saved = journal.get(operation)
      const record = saved && await reconcile(operation, saved)
      if (record && !replayable(record)) return refused(record.status === 'succeeded' ? 'This charge was already refunded.' : 'Check Stripe for the original refund. A new request is disabled.')
      const target = await current()
      if (!target || (record && digest(target) !== digest(record.target))) return refused('No matching refundable balance. Reload the charges.')
      const id = deps.randomUUID()
      previews.set(id, { account: session, scope, target, webAgent: typeof scope === 'string' ? questions()?.webAgent : undefined, expires: deps.now() + 300_000, replay: record?.key })
      return { summary: (record ? 'Retry original refund ' : 'Refund ') + charge + ' · ' + money(target.amount, target.currency) + ' ' + target.currency.toUpperCase(), confirmation: id, target }
    }
    const preview = typeof confirmation === 'string' ? previews.get(confirmation) : undefined
    if (!preview || preview.scope !== scope || preview.account !== session || preview.target.charge !== charge) return refused('A current preview from this session is required.')
    if (action === 'cancel') {
      previews.delete(confirmation!)
      return { summary: 'Cancelled. No refund sent.', outcome: 'cancelled' }
    }
    if (action !== 'refund' || active.has(operation)) return refused('Invalid action or refund already in progress.')
    // Reserve the charge and consume the preview before the first await. A refusal also consumes it.
    previews.delete(confirmation!)
    active.add(operation)
    try {
      const service = questions()
      if (!service?.ask) return refused('Refund disabled. This host cannot ask for your approval.')
      if (typeof scope === 'string') {
        if (!service.webAgent || preview.webAgent !== service.webAgent) return refused('Open one active host session and preview again to approve this refund.')
        exec = { ...exec, agent: service.webAgent }
      }
      const target = preview.target
      const id = 'refund-' + deps.randomUUID()
      const label = 'Confirm refund'
      const question = (preview.replay ? 'Retry original refund ' : 'Refund ') + charge + ' for ' + money(target.amount, target.currency) + ' ' + target.currency.toUpperCase() + ' (' + target.amount + ' minor units)?'
      const { answers } = await service.ask({ ...exec, questions: [{ id, header: 'Stripe', question, options: [{ label: 'Cancel' }, { label }] }] })
      const answer = answers?.[0]
      if (answers?.length !== 1 || answer?.id !== id || answer.selected?.length !== 1 || answer.selected[0] !== label || answer.custom?.trim()) return refused('Refund cancelled. No refund sent.')
      const latest = await current()
      const saved = journal.get(operation)
      if (saved?.key !== preview.replay || (saved && !replayable(saved)) || !latest || digest(latest) !== digest(target) ||
        await accountId() !== account || config.apiKey !== key || (config.baseUrl || 'https://api.stripe.com').replace(/\/+$/, '').replace(/\/v1$/, '') !== base) {
        return refused('The preview expired or the charge or account changed. Preview again.')
      }
      // Concurrent hosts for the same account and charge must use the same service key.
      const record: RefundRecord = saved ?? { target, key: 'refund-' + digest([operation, target]), at: deps.now(), status: 'unknown' }
      const body = new URLSearchParams({ charge, amount: String(target.amount), 'metadata[dsh_operation]': record.key })
      await journal.put(operation, record)
      if (exec.signal?.aborted || preview.expires <= deps.now() || !replayable(record) || config.apiKey !== key ||
          (config.baseUrl || 'https://api.stripe.com').replace(/\/+$/, '').replace(/\/v1$/, '') !== base) return refused('The preview expired or the account changed. No refund sent.')
      try {
        const result = await request('refunds', body, record.key)
        if (match(record, result) && ['succeeded', 'pending'].includes(result.status)) {
          await journal.put(operation, { ...record, status: result.status, refund: result.id })
          if (result.status === 'succeeded') return { summary: 'Refunded ' + charge, outcome: 'succeeded' }
          return { summary: 'Refund pending. Refresh to check its status.', outcome: 'pending' }
        }
      } catch { /* A lost response can follow a successful write. The durable record still owns the key. */ }
      return { summary: 'Refund outcome unknown. Refresh to check the original refund.', outcome: 'unknown' }
    } finally {
      active.delete(operation)
    }
  }
  const execute = async (input: Input, exec: Execution = {}): Promise<{ summary: string; confirmation?: string; outcome?: string; rows?: unknown[] }> => {
    if (!exec.agent) return refused('An active session is required.')
    try { return await run(input, exec.agent, exec) } catch { return refused('Could not verify the charge or obtain approval. No refund sent.') }
  }
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const reply = (status: number, result: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(result))
    }
    const cookie = req.headers.cookie
    if (req.method !== 'POST' || !cookie || req.headers['sec-fetch-site'] !== 'same-origin' || req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(403, refused('An active, same-origin browser session is required.'))
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    try {
      let data = ''
      for await (const chunk of req) {
        data += chunk
        if (data.length > 8192) return reply(413, refused('Request too large.'))
      }
      const result = await run(JSON.parse(data), 'web:' + digest(cookie), { signal: controller.signal })
      reply(200, result)
    } catch { reply(400, refused('Could not verify the charge or obtain approval. No refund sent.')) }
  }
  return { execute, handle }
}
