/**
 * Where a value travels in a request, by the example requests of the pages a session read.
 *
 * The agent that builds a connector also writes its stand-in, so a value it puts in the body where
 * the service takes it in the address is taken there by both, and every trial passes. The page's own
 * example settles it: the recorder keeps what each example puts in the address, and a trial given the
 * stand-in's log compares the requests with it.
 */

import type { Brief } from './runs.js'
import type { SentRequest } from './spec.js'

/** An example request of a page that carries a body-sending method and values in its address. */
export interface AddressExample { method: string; path: string; names: string[]; /** The address as the page shows it. */ shown: string }

// Xero's OAuth guides describe the token exchange and tenant lookup separately from the accounting schema.
// https://developer.xero.com/documentation/guides/oauth2/token-types/
// https://developer.xero.com/documentation/best-practices/managing-connections/connections/
export function xeroOAuth(brief: Brief | undefined): boolean {
  if (!brief) return false
  const hosts = [brief.service, brief.auth, ...brief.sources.map(s => s.at)].join(' ')
  return /https:\/\/(?:api|identity|developer)\.xero\.com\b|https:\/\/raw\.githubusercontent\.com\/XeroAPI\/Xero-OpenAPI\//i.test(hosts)
    && /refresh[ _-]?token/i.test(hosts) && /client[ _-]?secret/i.test(hosts)
}

export function xeroRequestFaults(requests: readonly SentRequest[]): string[] {
  const faults = new Set<string>()
  for (const r of requests) {
    const path = r.url.split('?')[0]!
    if (r.method === 'GET' && path.endsWith('/Connections')) faults.add('Use GET /connections on the API host. The Xero OAuth guide uses lowercase even though the identity schema shows /Connections.')
    if (r.method !== 'POST' || !path.endsWith('/connect/token')) continue
    const form = new URLSearchParams(r.body)
    if (form.get('grant_type') !== 'refresh_token') continue
    if (!/^Basic\s+\S+$/i.test(r.headers?.authorization ?? '') || form.has('client_secret')) {
      faults.add('POST /connect/token needs HTTP Basic authentication with the client ID and secret. Send grant_type and refresh_token in the form. See https://developer.xero.com/documentation/guides/oauth2/token-types/.')
    }
    if (!form.get('refresh_token') || !r.headers?.['content-type']?.startsWith('application/x-www-form-urlencoded')) faults.add('Send the current refresh_token in a form-encoded token request.')
  }
  return [...faults]
}

const EXAMPLES_PER_PAGE = 20
const SENDS = /^(POST|PUT|PATCH|DELETE)$/

/** The example requests of a page's text (curl commands and raw HTTP) that name values in the address. A GET has no body to mistake for it. */
export function addressExamples(text: string): AddressExample[] {
  const out = new Map<string, AddressExample>()
  const add = (method: string, address: string, block: string) => {
    if (!SENDS.test(method)) return
    const [path = '', query = ''] = address.replace(/^https?:\/\/[^/?]+/i, '').split('#')[0]!.split('?')
    const names = [...new Set(query.split('&').filter(p => p.includes('=')).map(p => decoded(p.slice(0, p.indexOf('=')))))]
      // A name the example's body holds too is one the service takes in either place.
      .filter(n => /^[\w$.[\]-]+$/.test(n) && !block.includes(`"${n}"`))
    if (path && names.length && out.size < EXAMPLES_PER_PAGE) out.set(`${method} ${path} ${names}`, { method, path, names, shown: address.slice(0, 300) })
  }
  for (const m of text.matchAll(/\bcurl\s(?:[^\n`]|\\\n|\n(?=\s*(?:-|["'{}\[\]])))*/g)) {
    const block = m[0]
    // A page read as text has spaces around what it highlights, so a quoted address is read to its quote.
    const address = /(["'])(https?:\/\/[^"'`\n]+\?[^"'`\n]+)\1/.exec(block)?.[2]?.replace(/\s+/g, '') ?? /https?:\/\/[^\s"'`<>\\]+\?[^\s"'`\\]+/.exec(block)?.[0]
    const method = /(?:-X|--request)[\s=]*["']?([A-Z]+)/.exec(block)?.[1] ?? (/\s(?:-d|--data(?:-\w+)?|--json|-F|--form)[\s=]/.test(block) && !/\s(?:-G|--get)\s/.test(block) ? 'POST' : 'GET')
    if (address) add(method, address, block)
  }
  for (const m of text.matchAll(/^[ \t]*(POST|PUT|PATCH|DELETE)[ \t]+((?:https?:\/\/|\/)[^\s"'`]+\?[^\s"'`]+)([^`]{0,2000})/gm)) add(m[1]!, m[2]!, m[3]!)
  return [...out.values()]
}

const decoded = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** Whether a logged path is the example's: the same words in the same places from the end, where an id or a version of the example stands for any. */
function samePath(example: string, logged: string): boolean {
  const parts = (p: string) => p.split('/').filter(Boolean).reverse()
  const [a, b] = [parts(example), parts(logged)]
  const word = (s: string) => /^[a-z]+(?:[_-][a-z]+)*$/i.test(s)
  const n = Math.min(a.length, b.length)
  // The two may differ in how much of the base address they hold, never in words.
  if ([...a.slice(n), ...b.slice(n)].length > 2) return false
  let words = 0
  for (let i = 0; i < n; i++) if (word(a[i]!)) { if (a[i]!.toLowerCase() !== b[i]!.toLowerCase()) return false; words++ }
  return words > 0
}

/** The names a logged body holds at its top, whether logged as an object, as JSON text or as a form. */
function bodyNames(body: unknown): string[] {
  let b = body
  if (typeof b === 'string') { try { b = JSON.parse(b) } catch { return (b as string).split('&').filter(p => p.includes('=')).map(p => decoded(p.slice(0, p.indexOf('=')))) } }
  return b && typeof b === 'object' && !Array.isArray(b) ? Object.keys(b) : []
}

/**
 * The values a stand-in's log shows in the body of a request whose example, on a page this session
 * read, has them in the address. `log` is JSON, one request a line, as stand-ins write it; a line
 * that is anything else is passed over.
 */
export function misplaced(examples: readonly AddressExample[], log: string): { name: string; example: AddressExample }[] {
  const out = new Map<string, { name: string; example: AddressExample }>()
  for (const line of examples.length ? log.split('\n') : []) {
    let entry: Record<string, unknown>
    try { entry = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (!entry || typeof entry !== 'object') continue
    const { body, ...rest } = entry
    const inBody = bodyNames(body)
    if (!inBody.length) continue
    const method = String(entry.method ?? '').toUpperCase()
    const address = [entry.url, entry.address, entry.path, entry.pathname].find((v): v is string => typeof v === 'string')
    if (!address) continue
    const path = address.replace(/^https?:\/\/[^/?]+/i, '').split('?')[0]!
    const elsewhere = decoded(JSON.stringify(rest))
    for (const example of examples) if (example.method === method && samePath(example.path, path)) {
      for (const name of example.names) if (inBody.includes(name) && !elsewhere.includes(name)) out.set(`${method} ${example.path} ${name}`, { name, example })
    }
  }
  return [...out.values()]
}

/** What a trial says of them. */
export const MISPLACED = (found: ReturnType<typeof misplaced>) => `the request carries ${found.map(f => `\`${f.name}\` in its body, where the service's own example has it in the address (${f.example.method} ${f.example.shown})`).join('; ')}. The stand-in took it there and the service would not: send it in the address, and correct the stand-in, the bundle's tests and the brief's words about it to match the page`
