import { parse } from 'graphql'
import type { Journey } from './evaluator.js'
import { replayOf } from './rerun.js'
import type { ScreenStep } from './screen.js'
import { localOrigins, type Exchange, type Received, type Replay } from './tap.js'

/** Local image generation returns a new sample for each input. It does not edit a shared record.
 * Only recognize a successful, authenticated generation on a tapped stand-in. Broken copies
 * still replay the exact request and can never contact the fixture.
 */
function generatedImage(request: Exchange) {
  if (!request.url.endsWith('/images/generations') || !localOrigins(request.origin).includes(request.origin)) return false
  if (request.status !== 200 || !/^Bearer \S+$/i.test(request.headers.authorization ?? '')) return false
  try {
    const body = JSON.parse(request.body)
    const image = JSON.parse(request.answer.toString('utf8')).data?.[0]
    return typeof body.model === 'string' && typeof body.prompt === 'string'
      && (typeof image?.url === 'string' || typeof image?.b64_json === 'string')
  } catch { return false }
}

/** What an OAuth token request sends, as a form or as JSON. */
function tokenRequest(request: Pick<Exchange, 'method' | 'body'>): Record<string, unknown> | undefined {
  if (request.method !== 'POST') return undefined
  let sent: unknown
  try { sent = JSON.parse(request.body) } catch { sent = Object.fromEntries(new URLSearchParams(request.body)) }
  const fields = sent as Record<string, unknown> | null
  return fields?.grant_type === 'refresh_token' || fields?.grant_type === 'client_credentials' ? fields : undefined
}

/** What a token request was granted. Undefined for any other request, and for one that was refused. */
function granted(request: Exchange): Record<string, unknown> | undefined {
  if (request.status !== 200 || !tokenRequest(request)) return undefined
  try {
    const answer = JSON.parse(request.answer.toString('utf8'))
    return typeof answer?.access_token === 'string' ? answer : undefined
  } catch { return undefined }
}

/** Only known independent operations can share an unchanged fixture. */
function independent(request: Exchange) {
  if (/^(GET|HEAD|OPTIONS)$/.test(request.method)) return true
  if (request.method !== 'POST') return false
  // A login changes no data. The refresh token it may spend is seen to by `forward`.
  if (generatedImage(request) || granted(request)) return true
  // Notion queries use POST for filters and cursors. A path alone is insufficient to identify one.
  const path = request.url.split('?')[0]!
  if (request.headers['notion-version'] && /^\/(?:v1\/)?data_sources\/[^/]+\/query$/.test(path)) return true
  // Nor do these change anything: a search in Jira, and a listing of a Dropbox folder.
  if (/^\/rest\/api\/\d+\/search(?:\/jql|\/approximate-count)?$/.test(path) || /^\/2\/files\/list_folder(?:\/continue)?$/.test(path)) return true
  try {
    const query = JSON.parse(request.body).query
    if (typeof query !== 'string') return false
    const operations = parse(query).definitions.filter(d => d.kind === 'OperationDefinition')
    return operations.length > 0 && operations.every(op => op.operation === 'query')
  } catch { return false }
}

/** A recording lives for one evaluator call. Never send a second write to a changed fixture. */
export class JourneyFixtures {
  private readonly runs = new Map<Journey, Exchange[]>()
  private changed = false
  /** For each refresh token a stand-in replaced, the one it gave instead. */
  private readonly renewed = new Map<string, string>()

  /**
   * Each journey starts the app again with the refresh token of its settings, which an earlier journey
   * may have spent. The first time a journey sends such a token, the newest one is passed on in its
   * place. Any later time it goes as it is, so an app that does not keep its new token is still refused.
   */
  forward(): (request: Received) => string | undefined {
    const spent = new Set(this.renewed.keys())
    return request => {
      const fields = tokenRequest(request)
      const key = `${request.origin} ${fields?.refresh_token}`
      if (fields?.grant_type !== 'refresh_token' || !spent.delete(key)) return undefined
      const passed = new Set<string>()
      let newest = String(fields.refresh_token)
      for (let at = key; this.renewed.has(at) && !passed.has(at); at = `${request.origin} ${newest}`) {
        passed.add(at)
        newest = this.renewed.get(at)!
      }
      const body = { ...fields, refresh_token: newest }
      return request.body.trimStart().startsWith('{') ? JSON.stringify(body) : new URLSearchParams(body as Record<string, string>).toString()
    }
  }

  replay(journey: Journey, copy: boolean): Replay | undefined {
    if (!copy && !this.changed) return undefined
    const own = this.runs.get(journey)
    // A combined journey opens once, so it starts with the first read of the journey that wrote.
    const exchanges = own ?? this.joined(journey) ?? [...this.runs.values()].find(run => run.some(e => !independent(e))) ?? []
    return { ...replayOf(exchanges), strict: true }
  }

  /**
   * The recordings of the two examples a held-out journey does, as one. Only when the first changes
   * nothing: what the second recorded would otherwise lack the first one's change. What the second read
   * before it wrote is the same unchanged data, so a read the first also made is given once: one left
   * over would answer a read after the write with the data from before it. When neither writes, every
   * answer is kept, since the joined journey may make the same read for each example.
   */
  private joined(journey: Journey): Exchange[] | undefined {
    if (!journey.held || journey.joins?.length !== 2) return undefined
    const [first, second] = journey.joins.map(id => [...this.runs].findLast(([j]) => !j.held && j.example === id)?.[1])
    if (!first || !second || !first.every(independent)) return undefined
    const wrote = second.findIndex(e => !independent(e))
    if (wrote < 0) return [...first, ...second]
    const left = [...first]
    const rest = second.filter((e, i) => {
      if (i >= wrote) return true
      const at = left.findIndex(x => x.origin === e.origin && x.method === e.method && x.url === e.url && x.sha256 === e.sha256)
      if (at >= 0) left.splice(at, 1)
      return at < 0
    })
    return [...first, ...rest]
  }

  remember(journey: Journey, exchanges: Exchange[], lost: boolean) {
    if (lost || exchanges.some(e => !independent(e))) this.changed = true
    for (const e of exchanges) {
      const before = tokenRequest(e)?.refresh_token
      const after = granted(e)?.refresh_token
      if (typeof before === 'string' && typeof after === 'string' && after !== before) this.renewed.set(`${e.origin} ${before}`, after)
    }
    if (!lost && !exchanges.some(e => /event-stream/i.test(String(e.answerHeaders['content-type'] ?? '')))) {
      this.runs.set(journey, exchanges)
    }
  }
}

/** A complete, unfiltered GraphQL collection can disprove a declared starting count. */
export function startingCount(input: string, steps: readonly ScreenStep[], requests: readonly Exchange[]) {
  const first = steps[0]
  const expected = first?.action === 'expect' && !first.row && !first.selector && !first.label && /^(\d+) ([a-z]+)$/i.exec(first.text ?? '')
  if (!expected || !input.toLowerCase().includes(expected[0].toLowerCase())) return undefined
  const collection = expected[2]!.toLowerCase()
  let checked = 0
  let problem: string | undefined
  return (step: ScreenStep) => {
    if (step.action !== 'expect' || step.text !== first.text) return undefined
    while (checked < requests.length && !problem) {
      const e = requests[checked++]!
      if (e.method !== 'POST' || e.status !== 200) continue
      try {
        const { query, variables } = JSON.parse(e.body)
        if (typeof query !== 'string' || Object.values(variables ?? {}).some(v => v != null)) continue
        const operations = parse(query).definitions.filter(d => d.kind === 'OperationDefinition')
        if (operations.length !== 1) continue
        const operation = operations[0]
        if (operation?.kind !== 'OperationDefinition' || operation.operation !== 'query') continue
        const field = operation.selectionSet.selections.find(f => f.kind === 'Field' && f.name.value === collection)
        if (field?.kind !== 'Field' || field.arguments?.some(a => !['first', 'after'].includes(a.name.value))) continue
        const after = field.arguments?.find(a => a.name.value === 'after')?.value
        if (after && after.kind !== 'NullValue' && !(after.kind === 'Variable' && variables?.[after.name.value] === null)) continue
        const response = JSON.parse(e.answer.toString('utf8'))
        const page = response.data?.[field.alias?.value ?? collection]
        if (response.errors?.length || !Array.isArray(page?.nodes) || page.pageInfo?.hasNextPage !== false || page.pageInfo?.hasPreviousPage === true) continue
        if (page.nodes.length !== Number(expected[1])) problem = `The stand-in returned ${page.nodes.length} ${collection} in a complete first page. This journey starts with ${expected[0]}. Select the fixture for that starting state and run it again.`
      } catch { /* Incomplete or unrelated data cannot establish the starting count. */ }
    }
    return problem
  }
}
