import { randomUUID } from 'node:crypto'
import type { ScreenStep } from './screen.js'

/** Simulate a user only inside a disposable web trial, during its explicit confirmation step. */
export async function trialApproval(launch: string) {
  const url = new URL(launch)
  const token = url.searchParams.get('token')
  const response = await fetch(url.origin + '/connect?token=' + encodeURIComponent(token!) + '&interactions=answer', { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  const cookie = response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('No interactive trial session')
  const streamId = randomUUID()
  const socket = new WebSocket(url.origin.replace(/^http/, 'ws') + '/api/remote.mux', { headers: { cookie } } as unknown as string[])
  let clientId: string | undefined
  let armed = false
  let resolveReady!: () => void
  let rejectReady!: (error: Error) => void
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  const timer = setTimeout(() => rejectReady(new Error('Trial question service did not start')), 10_000)
  socket.onopen = () => socket.send(JSON.stringify({ type: 'open', streamId, endpoint: '$events', payload: { args: {} } }))
  socket.onerror = () => rejectReady(new Error('Trial question service unavailable'))
  socket.onmessage = async event => {
    const frame = JSON.parse(String(event.data))
    if (frame.streamId !== streamId || frame.type !== 'item') return
    const item = frame.value
    if (item?.type === 'ready') {
      clientId = item.clientId
      resolveReady()
      return
    }
    if (item?.type !== 'waterfall' || !clientId) return
    const q = item.request?.questions?.[0]
    const confirm = armed && item.event === 'user-questions/request' && item.request.questions.length === 1 &&
      q?.id?.startsWith('refund-') && q.header === 'Stripe' && q.options?.length === 2 && q.options[1]?.label === 'Confirm refund'
    if (confirm) armed = false
    const outcome = confirm ? { kind: 'result', value: { answers: [{ id: q.id, selected: ['Confirm refund'] }] } } : { kind: 'next' }
    const args = { clientId, eventId: item.eventId, outcome }
    await fetch(url.origin + '/api/$events/result', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: '$events/result', payload: { args } }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => socket.close())
  }
  try { await ready } catch (error) { socket.close(); throw error } finally { clearTimeout(timer) }
  return {
    beforeStep: (step: ScreenStep) => { armed = step.action === 'click' && step.text === 'Confirm refund' },
    close: () => socket.close(),
  }
}
