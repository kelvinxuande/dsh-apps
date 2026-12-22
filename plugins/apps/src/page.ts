/**
 * Reading a documentation page that draws itself in the browser. `web_fetch` gives such a page's
 * menus and no body: the text is not in the HTML's elements but in data a script carries (a
 * framework's page data, the article as Markdown inside JSON).
 *
 * This reads the HTML once and returns the prose found in its scripts' string values. It runs no
 * script and follows no link the page would load. Pure but for `readPage`'s one request.
 */

const tagless = (s: string) => s.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
export const squeeze = (s: string) => s.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

/** The text a reader of the raw HTML sees: its elements' text, scripts and styles left out. */
export const visibleText = (html: string): string => squeeze(tagless(html.replace(/<\/(title|p|div|h[1-6]|li|tr|section|article|nav|pre|table)>|<br\s*\/?>/gi, '\n')).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"))

/** Whether a string reads as prose and not as code, an address, an image or a list of names. */
function prose(s: string): boolean {
  if (/^\s*(data:|https?:\/\/\S+$|<svg|\{|\[)/i.test(s)) return false
  const words = s.split(/\s+/).filter(w => /[\p{L}]{2,}/u.test(w)).length
  if (words < 40) return false
  const spaces = (s.match(/\s/g) ?? []).length / s.length
  const codeMarks = (s.match(/[;{}=]|\bfunction\b|=>/g) ?? []).length / s.length
  return spaces > 0.08 && codeMarks < 0.03
}

const LONG_STRING = /"((?:[^"\\]|\\.){300,})"/g

/** Long string values in a piece of script or JSON, decoded; one that is itself JSON is looked into once. */
function strings(source: string, depth = 0): string[] {
  const out: string[] = []
  for (const m of source.matchAll(LONG_STRING)) {
    let value: string
    try { value = JSON.parse(`"${m[1]}"`) as string } catch { continue }
    if (depth === 0 && /^\s*[{[]/.test(value)) out.push(...strings(value, 1))
    else out.push(value)
  }
  return out
}

/**
 * The prose carried in an HTML page's scripts, in the order found, as plain text or Markdown:
 * tags taken out, a Markdown escape before punctuation dropped. Empty when the page carries none.
 */
export function embeddedText(html: string, limit = 60_000): string {
  const found: string[] = []
  for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const value of strings(script[1] ?? '')) {
      const clean = squeeze(tagless(value).replace(/\\([-_.!#()[\]{}*+<>|~`])/g, '$1'))
      if (prose(clean) && !found.some(f => f.includes(clean))) found.push(clean)
    }
  }
  // A longer piece found later may hold an earlier one whole.
  const kept = found.filter((f, i) => !found.some((g, j) => j !== i && g.length > f.length && g.includes(f)))
  const text = kept.join('\n\n---\n\n')
  return text.length > limit ? `${text.slice(0, limit)}\n\n[cut at ${limit} characters of ${text.length}]` : text
}

export interface PageRead { url: string; status: number; from: 'data' | 'text'; text: string }

/** Fetch a page and give its text: what its scripts carry when that is more than its elements show, else the elements' text. */
export async function readPage(url: string, options: { signal?: AbortSignal; fetch?: typeof fetch; limit?: number } = {}): Promise<PageRead> {
  const limit = options.limit ?? 60_000
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000)
  const response = await (options.fetch ?? fetch)(url, { signal, redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (compatible; documentation reader)', accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5' } })
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`)
  const body = (await response.text()).slice(0, 8_000_000)
  if (!/html/i.test(response.headers.get('content-type') ?? '') && !/^\s*<(!doctype|html)/i.test(body)) return { url, status: response.status, from: 'text', text: body.slice(0, limit) }
  const data = embeddedText(body, limit)
  const seen = visibleText(body)
  return data.length > seen.length / 2 && data.length > 500 ? { url, status: response.status, from: 'data', text: data } : { url, status: response.status, from: 'text', text: seen.slice(0, limit) }
}
