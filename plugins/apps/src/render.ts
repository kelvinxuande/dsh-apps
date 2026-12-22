/**
 * Reading a documentation page that only a browser can draw: one whose HTML carries neither its
 * text nor the data for it, because a script fetches the article after the page loads. readPage
 * (page.ts) gets menus alone from such a page; this opens it in the installed Chrome, headless,
 * in a throwaway profile, waits until its text stops growing, and returns what a reader sees.
 *
 * It signs in to nothing and keeps nothing: the profile is a new folder, removed after. Chrome is
 * found and driven as a screen trial does (screen.ts): its debugging protocol over Node's own
 * WebSocket, no new dependency.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { squeeze } from './page.js'

/** A link the drawn page shows: where it goes, and its text. */
export interface PageLink { href: string; text: string }

export interface RenderedPage { url: string; text: string; /** The page's links on its own site, menus included, so a reader can follow the documentation's own navigation instead of guessing addresses. */ links: PageLink[] }

/** The most links given back for one page. */
const MAX_LINKS = 300

// Runs in the page. Its links on its own site (menus included), each once, with the text a reader sees.
const LINKS = `(() => { const seen = new Set(); const out = []; for (const a of document.querySelectorAll('a[href]')) { let u; try { u = new URL(a.getAttribute('href'), location.href) } catch { continue } if (u.origin !== location.origin) continue; u.hash = ''; const href = u.href; const text = (a.innerText || a.getAttribute('aria-label') || a.title || '').replace(/\\s+/g, ' ').trim().slice(0, 120); if (!text || seen.has(href)) continue; seen.add(href); out.push({ href, text }); if (out.length >= ${MAX_LINKS}) break } return out })()`

/** The longest a page may take to draw itself, in ms. */
const RENDER_MS = 45_000

/**
 * Open `url` in a headless browser and give the text it shows once it has drawn itself: the page's
 * main article when it marks one (main, article, [role=main]), else its body. Waits for the text to
 * hold still for 1.5 s, up to RENDER_MS. Throws when the browser cannot start or the page cannot load.
 */
export async function renderPage(chrome: string, url: string, options: { signal?: AbortSignal; limit?: number } = {}): Promise<RenderedPage> {
  try { return await render(chrome, url, options, []) } catch (first) {
    if (options.signal?.aborted || !/did not start|exited/.test(String((first as Error).message))) throw first
    // Inside another sandbox Chrome cannot start its own (screen.ts driveScreen).
    return await render(chrome, url, options, ['--no-sandbox', '--disable-gpu'])
  }
}

async function render(chrome: string, url: string, options: { signal?: AbortSignal; limit?: number }, flags: readonly string[]): Promise<RenderedPage> {
  const limit = options.limit ?? 60_000
  const data = await mkdtemp(join(tmpdir(), 'apps-page-'))
  const child = spawn(chrome, ['--headless=new', ...flags, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--mute-audio', `--user-data-dir=${data}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH, HOME: data } })
  const abort = () => { child.kill('SIGKILL') }
  options.signal?.addEventListener('abort', abort, { once: true })
  let socket: WebSocket | undefined
  try {
    const endpoint = await new Promise<string>((resolve, reject) => {
      let err = ''
      const timer = setTimeout(() => reject(new Error(`the browser did not start within 30 s: ${err.slice(-300)}`)), 30_000)
      child.stderr!.on('data', (b: Buffer) => { err += b.toString(); const m = err.match(/DevTools listening on (ws:\S+)/); if (m) { clearTimeout(timer); resolve(m[1]!) } })
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`the browser exited (${code}) before it started: ${err.slice(-300)}`)) })
    })
    const ws = socket = new WebSocket(endpoint)
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('could not connect to the browser')) })
    let id = 0
    const pending = new Map<number, [(v: any) => void, (e: Error) => void]>()
    ws.onmessage = event => {
      const m = JSON.parse(String(event.data)) as { id?: number; error?: { message: string }; result?: unknown }
      if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (p) m.error ? p[1](new Error(m.error.message)) : p[0](m.result) }
    }
    const send = (method: string, params: unknown = {}, sessionId?: string) => new Promise<any>((resolve, reject) => {
      const n = ++id
      const timer = setTimeout(() => { pending.delete(n); reject(new Error(`the browser did not answer ${method} within 30 s`)) }, 30_000)
      pending.set(n, [v => { clearTimeout(timer); resolve(v) }, e => { clearTimeout(timer); reject(e) }])
      ws.send(JSON.stringify({ id: n, method, params, sessionId }))
    })
    ws.onclose = () => { for (const [, p] of pending) p[1](new Error('the browser closed')); pending.clear() }
    const { targetInfos } = await send('Target.getTargets') as { targetInfos: { type: string; targetId: string }[] }
    const { sessionId } = await send('Target.attachToTarget', { targetId: targetInfos.find(t => t.type === 'page')!.targetId, flatten: true }) as { sessionId: string }
    const page = (method: string, params?: unknown) => send(method, params, sessionId)
    await page('Page.enable')
    await page('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1600, deviceScaleFactor: 1, mobile: false })
    const nav = await page('Page.navigate', { url }) as { errorText?: string }
    if (nav.errorText) throw new Error(`${url} could not be opened: ${nav.errorText}`)
    const read = async () => String((await page('Runtime.evaluate', { returnByValue: true, expression: `(() => { const m = document.querySelector('main, article, [role=main]'); return (m && m.innerText.trim().length > 200 ? m : document.body)?.innerText ?? '' })()` }) as { result: { value: unknown } }).result.value ?? '')
    // A page that draws itself keeps adding text for a while; take it once it holds still.
    const end = Date.now() + RENDER_MS
    let last = '', still = 0
    for (;;) {
      await new Promise(r => setTimeout(r, 500))
      const text = await read().catch(() => '')
      still = text.length > 0 && text.length === last.length ? still + 500 : 0
      last = text
      if (still >= 1500 || Date.now() > end) break
    }
    const text = squeeze(last)
    const links = (await page('Runtime.evaluate', { returnByValue: true, expression: LINKS }).catch(() => undefined) as { result?: { value?: PageLink[] } } | undefined)?.result?.value ?? []
    return { url, text: text.length > limit ? `${text.slice(0, limit)}\n\n[cut at ${limit} characters of ${text.length}]` : text, links }
  } finally {
    options.signal?.removeEventListener('abort', abort)
    try { socket?.close() } catch { /* already closed */ }
    child.kill('SIGKILL')
    await rm(data, { recursive: true, force: true }).catch(() => undefined)
  }
}
