// A small HTTP client for reference implementations (README.md here, `reference`).
//
// It does what every service's reference needs: the base URL, the credential, one retry after a
// 429 (waiting Retry-After) or a 5xx, and a log. It also carries the generic flaws the check's own
// tests use to break a reference in one stated way:
//   tokenInQuery  the credential goes into the query string, not where the service wants it
//   noRetry       a 429 or 5xx is not retried
//   retryNoWait   a 429 is retried at once, ignoring Retry-After
//   logToken      every request is logged with its credential
// The other flaws are the service reference's own to honour, because they live in its logic
// (acceptForged among them, for a service with a webhook):
//   onePage         stop after the first page of a list
//   errorAsSuccess  return the service's error body as if it were a result
/** Wait, for the retries a reference makes itself as well as the ones below. */
export const sleep = ms => new Promise(r => setTimeout(r, ms))

/**
 * `credential` is { headers, query?, secret }: the headers that carry it and the secret itself
 * (for the flaws). `retry5xxMs` is the wait before retrying a 5xx.
 */
export function httpClient({ baseUrl, credential = { headers: {} }, flaws = {}, log = () => {}, retry5xxMs = 200, userAgent = 'integration-reference/1' }) {
  const base = String(baseUrl).replace(/\/+$/, '')
  async function once(method, path, { query = {}, json, form, headers = {} } = {}) {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]))
    const h = { 'user-agent': userAgent, accept: 'application/json', ...headers }
    if (flaws.tokenInQuery) q.set('token', credential.secret ?? '')
    else Object.assign(h, credential.headers)
    let body
    if (json !== undefined) { h['content-type'] = 'application/json; charset=utf-8'; body = JSON.stringify(json) }
    else if (form !== undefined) { h['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(Object.entries(form).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString() }
    const url = `${base}${path}${q.size ? `?${q}` : ''}`
    log(flaws.logToken ? `${method} ${path} with ${credential.secret}` : `${method} ${path}`)
    const response = await fetch(url, { method, headers: h, body, signal: AbortSignal.timeout(20_000) })
    const text = await response.text()
    let data; try { data = text ? JSON.parse(text) : undefined } catch { data = undefined }
    return { status: response.status, headers: response.headers, text, body: data }
  }
  /** One request, retried once after a 429 (waiting Retry-After seconds) or a 5xx. */
  async function request(method, path, options) {
    const first = await once(method, path, options)
    const retryable = first.status === 429 || first.status >= 500
    if (!retryable || flaws.noRetry) return first
    if (first.status === 429) { if (!flaws.retryNoWait) await sleep(Math.max(0, Number(first.headers.get('retry-after') ?? 1)) * 1000) }
    else await sleep(retry5xxMs)
    return once(method, path, options)
  }
  return { request, once }
}
