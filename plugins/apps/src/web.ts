/**
 * A throwaway dsh web profile, driven through its own /api: what a mode or app trial needs,
 * because `dsh headless` cannot select an agent mode (preset), serves no page, and lacks the
 * services a full profile has (credentials, schedule, webServer).
 *
 * The server is started on a free loopback port; the launch URL it prints carries a
 * token that /connect exchanges for an API cookie. `stop()` always ends the server,
 * also when it never finished starting.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { decompressLog } from './trial.js'

export interface WebProfile {
  call<T = any>(method: string, args: unknown, timeoutMs?: number): Promise<T>
  /** The decoded session-log events of one session in this home. */
  events(sessionId: string): Promise<Record<string, any>[]>
  log(): string
  /** The address a browser opens to use this profile's page, signed in. */
  url: string
  stop(): Promise<void>
}

const URL_RE = /dsh web: (http:\/\/127\.0\.0\.1:\d+)\/\?token=([A-Za-z0-9_-]+)/

function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise(resolve => {
    const hard = setTimeout(() => { child.kill('SIGKILL'); resolve() }, 10_000)
    child.once('exit', () => { clearTimeout(hard); resolve() })
    child.kill('SIGTERM')
  })
}

export async function startWebProfile(options: { dsh: string; profile: string; home: string; cwd: string; env: NodeJS.ProcessEnv; startMs?: number; signal?: AbortSignal; /** Called with the server's port before the first call to it: a sandbox with a network of its own makes the port reachable from here. */ expose?: (port: number) => Promise<void> }): Promise<WebProfile> {
  const child = spawn(options.dsh, ['--profile', options.profile, '--no-open', '--port', '0', '--host', '127.0.0.1'], { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  const take = (b: Buffer) => { if (output.length < 1_000_000) output += b.toString() }
  child.stdout!.on('data', take)
  child.stderr!.on('data', take)
  const abort = () => { void stopChild(child) }
  options.signal?.addEventListener('abort', abort, { once: true })
  const stop = async () => { options.signal?.removeEventListener('abort', abort); await stopChild(child) }

  let base: string
  let cookie: string
  let launch: string
  try {
    const url = await new Promise<{ base: string; token: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the trial web profile did not start within ${(options.startMs ?? 120_000) / 1000} s`)), options.startMs ?? 120_000)
      const look = () => { const m = output.match(URL_RE); if (m) { clearTimeout(timer); resolve({ base: m[1]!, token: m[2]! }) } }
      child.stdout!.on('data', look)
      child.stderr!.on('data', look)
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`the trial web profile exited (${code}) before it started`)) })
    })
    base = url.base
    await options.expose?.(Number(new URL(base).port))
    launch = `${url.base}/?token=${url.token}`
    const response = await fetch(`${base}/connect?token=${url.token}&interactions=none`, { redirect: 'manual', signal: AbortSignal.timeout(30_000) })
    cookie = (response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie') ?? '']).filter(Boolean).map(c => c.split(';')[0]).join('; ')
    if (!cookie) throw new Error(`the trial web profile gave no API cookie (HTTP ${response.status})`)
  } catch (error) {
    await stop()
    // The server's output says why it did not start; callers report it.
    if (error instanceof Error) Object.assign(error, { output })
    throw error
  }

  async function call<T>(method: string, args: unknown, timeoutMs = 120_000): Promise<T> {
    const response = await fetch(`${base}/api/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const body = JSON.parse(await response.text()) as { result?: { ok?: boolean; value?: T; error?: { code?: string; message?: string } } }
    if (!response.ok || !body.result?.ok) throw new Error(`${method}: ${body.result?.error?.message ?? `HTTP ${response.status}`}`)
    return body.result.value as T
  }

  async function find(d: string, sessionId: string): Promise<string | undefined> {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name)
      if (e.isDirectory()) { const f = await find(p, sessionId); if (f) return f }
      else if (p.includes(sessionId) && /^session\.v\d+\.jsonl(\.zstd)?$/.test(e.name)) return p
    }
    return undefined
  }

  async function events(sessionId: string) {
    const file = await find(join(options.home, 'sessions'), sessionId)
    if (!file) return []
    const bytes = await readFile(file)
    const text = file.endsWith('.zstd') ? decompressLog(bytes) : bytes.toString()
    return text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return undefined } }).filter(Boolean)
  }

  return { call, events, log: () => output, url: launch, stop }
}
