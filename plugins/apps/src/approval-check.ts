import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { refundHost, writeProblem } from './approval.js'
import { refundSource } from './scaffold-refund.js'
import type { PlanBundle, TrialEntry } from './runs.js'

const revision = 2

/** Run the exact generated host in a separate, in-memory account. No profile, real keys or network. */
export async function refundChecks(): Promise<void> {
  const config = { apiKey: 'test', baseUrl: 'http://127.0.0.1' }
  const agent = {}
  let amount = 4475
  let now = 0
  let lost = false
  let decision = 'Cancel'
  const sent: Request[] = []
  const records = new Map()
  let refunded = false
  let saved: unknown
  const createHost = () => refundHost(config, () => decision ? {
    webAgent: agent,
    ask: async ({ questions: [q] }) => ({ answers: [{ id: q!.id, selected: [decision] }] }),
  } : undefined, {
    randomUUID, createHash, now: () => now,
    journal: async () => ({ get: id => records.get(id), put: async (id, value) => { records.set(id, value) } }),
    fetch: async (url, options) => {
      const request = new Request(url, options)
      if (request.url.endsWith('/account')) return Response.json({ id: 'acct_' + config.apiKey })
      if (request.url.includes('/refunds?')) return Response.json({ data: saved ? [saved] : [], has_more: false })
      if (request.method === 'GET') return Response.json({ data: [{ id: 'ch_test', paid: true, amount, refunded, amount_refunded: refunded ? amount : 0, currency: 'usd' }], has_more: false })
      sent.push(request)
      refunded = true
      saved = { id: 're_test', charge: 'ch_test', amount, currency: 'usd', status: 'succeeded', metadata: { dsh_operation: request.headers.get('idempotency-key') } }
      if (lost) throw new Error('connection lost')
      return Response.json(saved)
    },
  })
  let host = createHost()
  const invoke = (action: string, confirmation?: string, session = agent) => host.execute({ action, charge: 'ch_test', confirmation }, { agent: session })
  const route = async (action: string, confirmation?: string, cookie = 'test') => {
    const req = Object.assign(Readable.from([JSON.stringify({ action, charge: 'ch_test', confirmation })]), {
      method: 'POST', headers: { cookie, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-refund-decision': 'confirm' },
    })
    let result
    await host.handle(req as unknown as IncomingMessage, { writeHead() {}, on() {}, end(body: string) { result = JSON.parse(body) } } as unknown as ServerResponse)
    return result as unknown as { confirmation?: string; outcome?: string }
  }
  const requireCheck = (ok: boolean, check: string) => {
    if (!ok) throw new Error('Protected write check failed: ' + check)
  }
  const preview = async () => {
    const result = await invoke('preview')
    if (!('confirmation' in result) || !result.confirmation) throw new Error('Missing preview')
    return result.confirmation
  }
  requireCheck((await invoke('refund')).outcome === 'refused' && (await route('refund')).outcome === 'refused', 'direct confirmation')
  const web = await route('preview')
  requireCheck(Boolean(web.confirmation), 'browser preview')
  requireCheck((await route('refund', web.confirmation, 'other')).outcome === 'refused', 'different browser')
  requireCheck((await route('refund', web.confirmation)).outcome === 'refused', 'cancelled approval')
  decision = 'Confirm refund'
  requireCheck((await route('refund', web.confirmation)).outcome === 'refused', 'consumed preview')
  const code = await preview()
  requireCheck((await invoke('refund', code, {})).outcome === 'refused' && (await route('refund', code)).outcome === 'refused', 'different session')
  await invoke('cancel', code)
  requireCheck((await invoke('refund', code)).outcome === 'refused', 'cancelled preview')
  decision = ''
  requireCheck((await invoke('refund', await preview())).outcome === 'refused', 'missing approval service')
  decision = 'Confirm refund'
  const expired = await preview()
  now += 300_001
  requireCheck((await invoke('refund', expired)).outcome === 'refused', 'expiry')
  const changed = await preview()
  amount--
  requireCheck((await invoke('refund', changed)).outcome === 'refused', 'changed amount')
  const account = await preview()
  config.apiKey = 'other'
  requireCheck((await invoke('refund', account)).outcome === 'refused' && sent.length === 0, 'changed account or unauthorized write')
  const first = await preview()
  const second = await preview()
  const concurrent = await Promise.all([invoke('refund', first), invoke('refund', second)])
  requireCheck(concurrent.filter(r => r.outcome === 'succeeded').length === 1 && sent.length === 1, 'concurrent confirmations')
  const request = sent[0]!
  requireCheck(request.url.endsWith('/v1/refunds') && !!request.headers.get('idempotency-key') &&
    request.headers.get('authorization') === 'Basic ' + Buffer.from('other:').toString('base64') &&
    await request.text() === 'charge=ch_test&amount=4474&metadata%5Bdsh_operation%5D=' + request.headers.get('idempotency-key'), 'authenticated full refund')
  config.apiKey = 'third'
  refunded = false
  saved = undefined
  lost = true
  const last = await route('preview')
  requireCheck((await route('refund', last.confirmation)).outcome === 'unknown', 'lost response')
  requireCheck((await route('refund', last.confirmation)).outcome === 'refused' && sent.length === 2, 'uncertain retry')
  host = createHost()
  const read = await host.execute({ action: 'list' }, { agent })
  requireCheck('rows' in read && (read.rows?.[0] as { refunded?: boolean })?.refunded === true, 'reconcile lost response after restart')
  requireCheck((await route('preview')).outcome === 'refused' && sent.length === 2, 'completed refund cannot be reissued')
}

export function approvalKey(bundle: PlanBundle, trial: Pick<TrialEntry, 'fingerprint' | 'trialKey' | 'with'>): string {
  return createHash('sha256').update(JSON.stringify([revision, bundle.protectedWrites, trial.fingerprint, trial.trialKey, trial.with ?? []])).digest('hex')
}

export function hasApproval(bundle: PlanBundle, trial: TrialEntry): boolean {
  return Boolean(trial.ok && trial.fingerprint && trial.trialKey && !writeProblem(bundle.protectedWrites) && trial.approvalProof === approvalKey(bundle, trial))
}

export async function checkApprovalSource(dir: string, bundle: PlanBundle) {
  const source = await readFile(join(dir, 'index.js'), 'utf8')
  if (source !== refundSource(bundle.name)) throw new Error('The protected refund host changed. Restore the generated index.js and run the trial again.')
}

export async function proveApproval(dir: string, bundle: PlanBundle, trial: Pick<TrialEntry, 'fingerprint' | 'trialKey' | 'with'>): Promise<string> {
  if (!trial.fingerprint || !trial.trialKey || !bundle.protectedWrites?.length) throw new Error('A protected operation and full trial identity are required.')
  const invalid = writeProblem(bundle.protectedWrites)
  if (invalid) throw new Error(invalid)
  await checkApprovalSource(dir, bundle)
  await refundChecks()
  return approvalKey(bundle, trial)
}
