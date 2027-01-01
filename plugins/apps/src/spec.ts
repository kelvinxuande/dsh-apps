/**
 * A service's own machine-readable description, and whether a request agrees with it.
 *
 * The agent that builds a connector also writes the stand-in it is tried against, so a misreading
 * of the service is in both and every trial passes. Many services publish what they take in a form
 * a program can read (an OpenAPI document, a Google discovery document, a GraphQL schema). A trial
 * holds the requests the bundle sent to it: the operation, where each value travels, the values an
 * enum allows, and the shape of the body.
 *
 * Only what the description states is a fault. An address it does not have is said as a note: a
 * description may leave out a sign-in endpoint, and a stand-in may sit under a base of its own.
 */
import { buildSchema, parse as parseGraphql, validate, type GraphQLSchema } from 'graphql'
import { parse as parseYaml } from 'yaml'

/** A request as the host recorded it (tap.ts). `body` is the text sent; `headers` have lower-case names. */
export interface SentRequest { method: string; url: string; headers?: Record<string, string>; body?: string }

type Json = Record<string, any>
interface Param { name: string; in: 'path' | 'query' | 'header'; required: boolean; schema: Json }
interface Operation { method: string; path: string; segments: string[]; params: Param[]; body?: { required: boolean; schema: Json; form: boolean } }
export interface Description {
  kind: 'openapi' | 'discovery' | 'graphql'
  operations: Operation[]
  /** The document its `$ref`s are looked up in. */
  root: Json
  schema?: GraphQLSchema
}

/** The largest description that is read: past it, parsing takes longer than a trial. */
export const SPEC_LIMIT = 25_000_000

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const
const segmentsOf = (path: string) => path.split('/').filter(Boolean)
const isTemplate = (s: string) => s.includes('{')

function deref(root: Json, node: any, depth = 0): Json {
  if (!node || typeof node !== 'object' || depth > 20) return {}
  if (typeof node.$ref !== 'string') return node
  // A discovery document names a schema alone; OpenAPI gives a pointer.
  const target = node.$ref.startsWith('#/')
    ? node.$ref.slice(2).split('/').reduce((at: any, key: string) => at?.[decodeURIComponent(key).replace(/~1/g, '/').replace(/~0/g, '~')], root)
    : root.schemas?.[node.$ref]
  return target ? deref(root, target, depth + 1) : {}
}

function openapi(root: Json): Operation[] {
  const base = (() => { try { return root.servers?.[0]?.url ? new URL(root.servers[0].url.replace(/\{[^}]*\}/g, 'x'), 'https://x').pathname : root.basePath ?? '' } catch { return '' } })()
  const out: Operation[] = []
  for (const [path, item] of Object.entries<Json>(root.paths ?? {})) for (const method of METHODS) {
    const op = item?.[method]
    if (!op) continue
    const given = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p: Json) => deref(root, p))
    const params: Param[] = given.filter(p => ['path', 'query', 'header'].includes(p.in)).map(p => ({ name: p.name, in: p.in, required: p.required === true, schema: p.schema ?? p.content?.['application/json']?.schema ?? p }))
    const content = deref(root, op.requestBody).content as Json | undefined
    const type = content && Object.keys(content).find(t => /json/.test(t)) || content && Object.keys(content).find(t => /x-www-form-urlencoded/.test(t))
    const inBody = given.find(p => p.in === 'body')
    const body = type ? { required: deref(root, op.requestBody).required === true, schema: content![type].schema ?? {}, form: /form/.test(type) } : inBody ? { required: inBody.required === true, schema: inBody.schema ?? {}, form: false } : undefined
    // Prefer the OAuth guide's tenant lookup spelling over the identity document's capital C.
    const service = op['x-basepath'] ?? item['x-basepath'] ?? root.servers?.[0]?.url
    const canonical = service === 'https://api.xero.com' && path === '/Connections' && method === 'get' ? '/connections' : path
    const full = `${base.replace(/\/+$/, '')}${canonical}`
    out.push({ method: method.toUpperCase(), path: full, segments: segmentsOf(full), params, ...(body ? { body } : {}) })
  }
  return out
}

function discovery(root: Json): Operation[] {
  const out: Operation[] = []
  const walk = (node: Json) => {
    for (const m of Object.values<Json>(node.methods ?? {})) {
      const path = `/${root.servicePath ?? ''}${m.flatPath ?? m.path}`
      const params = Object.entries<Json>({ ...root.parameters, ...m.parameters }).map(([name, p]) => ({ name, in: p.location, required: p.required === true, schema: p }))
      out.push({ method: m.httpMethod, path, segments: segmentsOf(path), params, ...(m.request ? { body: { required: false, schema: m.request, form: false } } : {}) })
    }
    for (const r of Object.values<Json>(node.resources ?? {})) walk(r)
  }
  walk(root)
  return out
}

/** A description from its text, or why it is none. */
export function parseDescription(text: string): Description | { problem: string } {
  if (text.length > SPEC_LIMIT) return { problem: `it is larger than ${SPEC_LIMIT / 1_000_000} MB` }
  let root: Json | undefined
  try { root = JSON.parse(text) } catch { /* YAML or GraphQL */ }
  if (!root && /^\s*(?:"?openapi"?|"?swagger"?)\s*:/m.test(text)) { try { root = parseYaml(text, { maxAliasCount: -1 }) } catch (e) { return { problem: `it does not parse as YAML (${String((e as Error).message).slice(0, 120)})` } } }
  if (!root && /^\s*(?:type|schema|input|enum|interface)\s+[\w{]/m.test(text) && !/<html/i.test(text.slice(0, 2000))) {
    try { return { kind: 'graphql', operations: [], root: {}, schema: buildSchema(text, { assumeValidSDL: true }) } } catch (e) { return { problem: `it does not parse as a GraphQL schema (${String((e as Error).message).slice(0, 120)})` } }
  }
  if (!root || typeof root !== 'object') return { problem: 'it is no OpenAPI document, Google discovery document or GraphQL schema' }
  const kind = root.discoveryVersion || root.kind === 'discovery#restDescription' ? 'discovery' as const : root.openapi || root.swagger ? 'openapi' as const : undefined
  if (!kind) return { problem: 'it is no OpenAPI document, Google discovery document or GraphQL schema' }
  const operations = kind === 'discovery' ? discovery(root) : openapi(root)
  return operations.length ? { kind, operations, root } : { problem: 'it describes no operation' }
}

/** Whether a path is an operation's, from the end: a stand-in's address may hold less of the base than the service's. */
function fits(op: Operation, path: string[], ignoreCase = false): number {
  const want = op.segments
  let words = 0
  let i = want.length - 1
  let j = path.length - 1
  for (; i >= 0 && j >= 0; i--, j--) {
    const [a, b] = [want[i]!, path[j]!]
    if (isTemplate(a)) {
      // `{id}:batchClear` and `root:/{path}:` hold a fixed part beside the template.
      const re = new RegExp(`^${a.split(/\{[^}]*\}/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`, ignoreCase ? 'i' : '')
      if (!re.test(b)) return 0
    } else if (ignoreCase ? a.toLowerCase() !== b.toLowerCase() : a !== b) return 0
    else words++
  }
  // The service's own base may be missing from a stand-in's address; a request holds nothing the operation lacks but a prefix.
  return words && want.slice(0, i + 1).every(s => !isTemplate(s)) ? words * 100 - (i + 1) - (j + 1) : 0
}

const typesOf = (s: Json): string[] => (Array.isArray(s.type) ? s.type : s.type ? [s.type] : [])

/** What a value breaks in a schema, each in words; empty when nothing the schema states is broken. */
function breaks(root: Json, raw: any, value: unknown, at: string, loose: boolean, depth = 0): string[] {
  const s = deref(root, raw)
  if (depth > 12 || value === undefined) return []
  if (value === null) return []
  const any = s.oneOf ?? s.anyOf
  if (Array.isArray(any)) {
    const keys = typeof value === 'object' && !Array.isArray(value) ? Object.keys(value as Json) : []
    // A shape none of whose fields was sent is not the one that was meant, though it states nothing the value breaks.
    const other = (x: Json) => keys.length > 0 && Object.keys(deref(root, x).properties ?? {}).length > 0 && !keys.some(k => hasProperty(root, x, k))
    const tried = any.map((x: Json) => [...breaks(root, x, value, at, loose, depth + 1), ...(other(x) ? [`${at} holds none of the fields of that shape`] : [])])
    const best = tried.sort((a, b) => a.length - b.length)[0]
    if (best?.length) return [`${at} fits none of the shapes the service takes there (nearest: ${best[0]})`]
  }
  const out = (s.allOf ?? []).flatMap((x: Json) => breaks(root, x, value, at, loose, depth + 1)) as string[]
  if (Array.isArray(s.enum) && typeof value !== 'object' && !s.enum.some((e: unknown) => String(e) === String(value))) out.push(`${at} is ${JSON.stringify(value)}, which is not one of ${s.enum.slice(0, 12).map((e: unknown) => JSON.stringify(e)).join(', ')}`)
  const types = typesOf(s)
  const is = Array.isArray(value) ? 'array' : typeof value === 'object' ? 'object' : typeof value === 'number' ? 'number' : typeof value
  const fitsType = (t: string) => t === is || (t === 'integer' && (is === 'number' ? Number.isInteger(value) : loose && /^-?\d+$/.test(String(value)))) || (loose && is === 'string' && ((t === 'number' && value !== '' && !Number.isNaN(Number(value))) || (t === 'boolean' && /^(true|false)$/i.test(String(value))))) || (loose && t === 'array') || (loose && t === 'object')
  // A Google discovery document says `any` where it takes a value of every type.
  if (types.length && !types.includes('null') && !types.includes('any') && !types.some(fitsType) && !(types.includes('string') && is !== 'object' && is !== 'array')) out.push(`${at} is ${is === 'object' || is === 'array' ? `an ${is}` : JSON.stringify(value)}, where the service takes ${types.join(' or ')}`)
  if (is === 'object') {
    const props = (s.properties ?? {}) as Json
    for (const need of Array.isArray(s.required) ? s.required : []) if (!((need as string) in (value as Json)) && !deref(root, props[need as string]).readOnly) out.push(`${at} lacks \`${need}\`, which the service requires`)
    for (const [k, v] of Object.entries(value as Json)) {
      if (props[k]) out.push(...breaks(root, props[k], v, `${at === 'the body' ? '' : `${at}.`}\`${k}\``, loose, depth + 1))
      else if (s.additionalProperties === false && !Object.keys((s.patternProperties ?? {}) as Json).length) out.push(`${at} holds \`${k}\`, which the service does not take there`)
    }
  } else if (is === 'array' && s.items) for (const v of (value as unknown[]).slice(0, 20)) out.push(...breaks(root, s.items, v, `an item of ${at}`, loose, depth + 1))
  return out
}

/** A form body's fields; `a[b]=c` is read as the object it stands for. */
function formFields(body: string): Json {
  const out: Json = {}
  for (const [k, v] of new URLSearchParams(body)) {
    const keys = k.replace(/\]/g, '').split('[')
    let at = out
    keys.forEach((key, i) => { if (i === keys.length - 1) at[key] = v; else at = (typeof at[key] === 'object' && at[key] ? at[key] : (at[key] = {})) as Json })
  }
  return out
}

export interface Finding { request: string; faults: string[] }

/**
 * What the requests of a trial break in the service's description. `unknown` are the addresses the
 * description does not have, which is a note and no fault.
 */
export function againstDescription(d: Description, requests: readonly SentRequest[]): { faults: Finding[]; unknown: string[]; held: number } {
  const faults = new Map<string, Finding>()
  const unknown = new Set<string>()
  let held = 0
  for (const r of requests) {
    const url = (() => { try { return new URL(r.url, 'http://stand-in') } catch { return undefined } })()
    if (!url) continue
    const method = r.method.toUpperCase()
    const name = `${method} ${url.pathname}`
    const found = (list: string[]) => { held++; if (list.length) faults.set(`${name} ${list}`, { request: name, faults: [...new Set(list)] }) }
    if (d.schema) {
      const sent = (() => { try { return JSON.parse(r.body ?? '') as Json } catch { return undefined } })()
      const query = sent?.query
      if (typeof query !== 'string') { unknown.add(name); continue }
      try { found(validate(d.schema, parseGraphql(query)).map(e => e.message)) } catch (e) { found([String((e as Error).message)]) }
      continue
    }
    const path = segmentsOf(url.pathname).map(s => { try { return decodeURIComponent(s) } catch { return s } })
    const scored = d.operations.map(op => ({ op, score: fits(op, path) })).filter(x => x.score > 0)
    const top = Math.max(0, ...scored.map(x => x.score))
    const at = scored.filter(x => x.score === top).map(x => x.op)
    const ops = at.filter(o => o.method === method)
    if (!ops.length) {
      if (at.length) found([`the service has no ${method} there: it takes ${[...new Set(at.map(o => o.method))].join(', ')}`])
      else {
        const near = d.operations.filter(op => op.method === method && fits(op, path, true) > 0)
        if (near.length) found([`wrong path case: sent ${name}, expected ${method} ${near.map(op => op.path).join(' or ')}`])
        else unknown.add(name)
      }
      continue
    }
    const tried = ops.map(op => requestBreaks(d.root, op, url, r))
    found(tried.sort((a, b) => a.length - b.length)[0]!)
  }
  return { faults: [...faults.values()], unknown: [...unknown], held }
}

/** A declared operation can disagree with its source before the first request is made. */
export function routeConflicts(d: Description, routes: readonly string[]) {
  const problems = new Set<string>()
  for (const route of routes) {
    const [method, path] = route.split(' ')
    if (!path) continue
    const parts = segmentsOf(path)
    const ops = d.operations.filter(op => op.method === method)
    if (ops.some(op => fits(op, parts))) continue
    const near = ops.filter(op => fits(op, parts, true))
    if (near.length) problems.add(`${route} conflicts with ${method} ${near.map(op => op.path).join(' or ')}`)
  }
  return [...problems]
}

/** Check explicitly sourced routes on a named service, even when its description omits them. */
export function againstRoutes(routes: readonly string[], requests: readonly SentRequest[]): Finding[] {
  const faults = new Map<string, Finding>()
  for (const r of requests) {
    const url = new URL(r.url, 'http://stand-in')
    const name = r.method.toUpperCase() + ' ' + url.pathname
    const candidates = routes.filter(route => route.startsWith(r.method.toUpperCase() + ' '))
    const matches = (route: string, loose: boolean) => {
      const path = route.split(' ')[1]!
      const parts = segmentsOf(path)
      const sent = segmentsOf(url.pathname)
      if (parts.length > sent.length) return false
      return parts.every((part, i) => isTemplate(part) || (loose ? part.toLowerCase() === sent[sent.length - parts.length + i]!.toLowerCase() : part === sent[sent.length - parts.length + i]))
    }
    if (candidates.some(route => matches(route, false))) continue
    const near = candidates.find(route => matches(route, true))
    if (near) faults.set(near, { request: name, faults: [`wrong path case: expected ${near}`] })
  }
  return [...faults.values()]
}

/** What a trial says of requests the description refuses. `at` is where the description is. */
export const DISAGREES = (found: readonly Finding[], at: string): string => `the service would refuse what this bundle sent. The host held the requests of this trial to the service's own description (${at}):\n${found.slice(0, 8).map(f => `  - ${f.request}: ${f.faults.slice(0, 4).join('; ')}`).join('\n')}\nThe stand-in took them, so it is wrong in the same place. Correct the connector, the stand-in, the bundle's tests and what the brief's words made of it. When the service's reference page says otherwise, show the user both and ask`

function requestBreaks(root: Json, op: Operation, url: URL, r: SentRequest): string[] {
  const out: string[] = []
  const query = op.params.filter(p => p.in === 'query')
  const text = r.body ?? ''
  const json = (() => { try { return JSON.parse(text) as unknown } catch { return undefined } })()
  const body = json !== undefined && typeof json === 'object' ? json : text.includes('=') ? formFields(text) : undefined
  const bodyProps = body && !Array.isArray(body) ? body as Json : {}
  for (const p of query) {
    const values = url.searchParams.getAll(p.name)
    // `filter[a]=x` and `ids[]=1` give the parameter too.
    const given = values.length > 0 || [...url.searchParams.keys()].some(k => k.startsWith(`${p.name}[`))
    if (!given && p.name in bodyProps && !hasProperty(root, op.body?.schema, p.name)) out.push(`\`${p.name}\` travels in the address, and was sent in the body`)
    else if (!given && p.required) out.push(`the address lacks \`${p.name}\`, which the service requires`)
    const schema = deref(root, p.schema)
    const list = typesOf(schema).includes('array') && schema.items
    const check = (v: string) => breaks(root, list ? schema.items : schema, v, `\`${p.name}\` in the address`, true)
    // A list may travel as one value with commas: it is right when each part is.
    for (const v of values) if (!(list && v.includes(',') && v.split(',').every(part => !check(part).length))) out.push(...check(v))
  }
  // A value of the body sent in the address, where the service has no such name in the address.
  for (const k of new Set(url.searchParams.keys())) if (!query.some(p => p.name === k || p.name === `${k}[]` || k.startsWith(`${p.name}[`)) && hasProperty(root, op.body?.schema, k)) out.push(`\`${k}\` travels in the body, and was sent in the address`)
  if (r.headers) for (const p of op.params) if (p.in === 'header' && p.required && !/^(authorization|accept|content-type)$/i.test(p.name) && r.headers[p.name.toLowerCase()] === undefined) out.push(`the header \`${p.name}\` is missing, which the service requires`)
  if (op.body && body !== undefined) {
    if (r.headers && op.body.form && json !== undefined) out.push('the body is JSON, where the service takes a form (application/x-www-form-urlencoded)')
    else out.push(...breaks(root, op.body.schema, body, 'the body', json === undefined))
  } else if (op.body?.required && !text) out.push('the body is empty, which the service requires')
  return out
}

/** Whether a body's schema has a property of this name at its top. */
function hasProperty(root: Json, raw: any, name: string, depth = 0): boolean {
  const s = deref(root, raw)
  return depth < 6 && (Boolean(s.properties?.[name]) || [...(s.allOf ?? []), ...(s.oneOf ?? []), ...(s.anyOf ?? [])].some((x: Json) => hasProperty(root, x, name, depth + 1)))
}
