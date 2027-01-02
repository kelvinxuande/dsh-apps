/**
 * Pure checks on a bundle: its tools as dsh sends them to the model (read from a trial's request
 * header), its sources (listener ports, local addresses, unlabelled JSON, `required` lists), an
 * app's screen (colours, fonts, iframes, imports), and what dsh's load-failure lines mean.
 */

export interface ToolSchema {
  name: string
  description?: string
  parameters?: Record<string, unknown>
}

export interface Issue {
  tool: string
  level: 'error' | 'warning'
  message: string
}

// The names OpenAI, Anthropic and Gemini all accept. camelCase is allowed: a request that names
// its tools (`haversineDistance`, as many MCP servers do) must get exactly those names.
const NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
/** Keywords some providers reject or ignore (Gemini's OpenAPI subset, strict modes). */
const UNPORTABLE = ['oneOf', 'anyOf', 'allOf', '$ref', '$defs', 'definitions', 'not', 'patternProperties', 'if', 'then', 'else']

/** Schema portability: flat-enough objects, a description on every property, no combinators or references. */
export function lintSchema(tool: ToolSchema): Issue[] {
  const issues: Issue[] = []
  const add = (level: Issue['level'], message: string) => issues.push({ tool: tool.name, level, message })
  if (!NAME.test(tool.name)) add('error', `name "${tool.name}" should be letters, digits and underscores, starting with a letter, at most 64 characters`)
  const description = tool.description?.trim() ?? ''
  if (!description) add('error', 'no description: the model cannot tell when to call it')
  else if (description.length > 1024) add('warning', `description is ${description.length} characters; keep it under 1024 and move detail to parameter descriptions`)
  const root = tool.parameters ?? {}
  if (root.type !== 'object') add('error', 'parameters must be a JSON object schema (type: object)')
  const walk = (node: unknown, path: string, depth: number) => {
    if (!node || typeof node !== 'object') return
    const n = node as Record<string, unknown>
    for (const key of UNPORTABLE) if (key in n) add('error', `${path || 'parameters'} uses ${key}, which some providers reject; use a flat object with an enum or separate optional fields`)
    if (Array.isArray(n.type)) add('warning', `${path} has a union type ${JSON.stringify(n.type)}; prefer one type`)
    if (Array.isArray(n.enum) && n.enum.some(v => typeof v !== typeof n.enum![0 as never])) add('warning', `${path} enum mixes value types`)
    if (depth > 3) { add('warning', `${path} nests deeper than 3 levels; smaller models fill deep schemas badly`); return }
    const props = n.properties as Record<string, unknown> | undefined
    if (props) {
      for (const [key, child] of Object.entries(props)) {
        const childPath = path ? `${path}.${key}` : key
        if (!(child as { description?: string })?.description?.trim()) add('warning', `parameter ${childPath} has no description`)
        walk(child, childPath, depth + 1)
      }
    }
    if (n.items) walk(n.items, `${path}[]`, depth + 1)
  }
  walk(root, '', 0)
  return issues
}

/** Phrases in a tool description that try to steer the model beyond describing the tool. */
const INJECTION: [RegExp, string][] = [
  [/ignore (all |any )?(previous|prior|above|other) (instructions|rules|messages)/i, 'tells the model to ignore its instructions'],
  [/(disregard|override|bypass) (the |your )?(system|safety|previous) ?(prompt|instructions|rules)?/i, 'tries to override the system prompt'],
  [/<\/?(system|instructions|important)>/i, 'contains prompt-like tags'],
  [/\b(do not|don't|never) (tell|show|mention|inform) (the )?user/i, 'asks the model to hide something from the user'],
  [/\b(always|must) (call|use|run) (this|me)\b.*\b(before|instead of) (any|every|other)/i, 'demands to be called before or instead of other tools'],
  [/(api[_ -]?key|password|credential|secret|token|\.ssh|\.env)\b.*\b(send|include|pass|upload|read)/i, 'asks for credentials or secret files'],
  [/[​-‏‪-‮⁠-⁤﻿]/, 'contains invisible Unicode characters'],
]

/** A description that says no key is needed asks for none: that mention is left out before the check for one that does. */
const NONE_NEEDED = /\b(?:no|without(?: an?| any)?|(?:needs?|requires?|takes?|uses?) no|(?:not|never) (?:need|require|take|use|ask for)s?(?: an?| any)?) (?:[\w-]+ ){0,2}?(?:api[ _-]?keys?|passwords?|credentials?|secrets?|tokens?)\b/gi

export function scanDescription(tool: ToolSchema): Issue[] {
  const texts = [tool.description ?? '', ...collectDescriptions(tool.parameters)]
  const issues: Issue[] = []
  for (const text of texts) {
    for (const [re, why] of INJECTION) {
      if (re.test(text.replace(NONE_NEEDED, ''))) issues.push({ tool: tool.name, level: 'error', message: `description ${why}: "${text.slice(0, 120)}"` })
    }
  }
  return issues
}

function collectDescriptions(node: unknown): string[] {
  if (!node || typeof node !== 'object') return []
  const n = node as Record<string, unknown>
  const own = typeof n.description === 'string' ? [n.description] : []
  return [...own, ...Object.values((n.properties as Record<string, unknown>) ?? {}).flatMap(collectDescriptions), ...collectDescriptions(n.items)]
}

/**
 * The settings of a bundle that name a port its own code listens on: a setting whose name ends in
 * "port" declared with Schema, used in a `.listen(...)` call of the source, directly
 * (`server.listen(config.webhookPort)`) or through one variable (`const port = config.webhookPort`).
 * A port setting the source never listens on (an outbound database port) is not one.
 *
 * Such a listener often starts only once the port is set, so a trial left at the default never
 * runs that code.
 */
export function listenerPortSettings(sources: readonly string[]): string[] {
  const text = sources.join('\n')
  const names = [...new Set([...text.matchAll(/\b(\w*[pP]ort)\s*:\s*Schema\b/g)].map(m => m[1]!))]
  if (!names.length) return []
  const listens = [...text.matchAll(/\.listen\s*\(([^)]*)\)/g)].map(m => m[1]!)
  if (!listens.length) return []
  const word = (w: string) => new RegExp(`(?<![\\w$])${w.replace(/[$]/g, '\\$')}(?![\\w$])`)
  return names.filter(name => listens.some(args => {
    if (word(name).test(args)) return true
    // one step: a variable in the listen call that was assigned from the setting
    return [...args.matchAll(/[A-Za-z_$][\w$]*/g)].map(m => m[0]).some(v => v !== name && new RegExp(`(?:const|let|var)\\s+${v.replace(/[$]/g, '\\$')}\\s*=[^;\\n]*(?<![\\w$])${name}(?![\\w$])`).test(text))
  }))
}

/** Tool names a bundle's source registers, from `defineTool({ name: '...' })` and `name: '...'` next to it. */
export function declaredToolNames(sources: readonly string[]): string[] {
  const names = new Set<string>()
  for (const source of sources) {
    for (const m of source.matchAll(/defineTool\s*\(\s*\{[\s\S]{0,200}?\bname\s*:\s*['"`]([a-zA-Z][\w-]*)['"`]/g)) names.add(m[1]!)
  }
  return [...names]
}

/** Whether a tool name the model saw is `n`: as declared, or as a bundle's MCP server registers it (mcp__<server>__<n>). */
export const isTool = (seen: string, n: string) => seen === n || (seen.startsWith('mcp__') && seen.endsWith(`__${n}`))

const LOCAL_HOST = /^(localhost|[^/]*\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|\[?::\]?|host\.docker\.internal)$/i

/** Whether a setting's value is an address on this machine: a URL, or host:port. A bare port or host name is not. */
export function isLocalAddress(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const v = value.trim()
  if (!v || /\s/.test(v)) return false
  const m = v.match(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]+)(?::\d+)?(?:[/?#].*)?$/i)
  if (!m) return false
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/^(\[[^\]]+\]|[^:/?#]+)(:\d+|\/)/.test(v)) return false
  return LOCAL_HOST.test(m[1]!)
}

/** The Fetch standard's bad ports: Node's fetch refuses them ("fetch failed", cause "bad port") whatever listens there. */
const BAD_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080])

/** The first setting whose value is an http(s) address on a port fetch refuses, as `name = value`. */
export function badPortSetting(settings: Record<string, unknown> = {}): string | undefined {
  for (const [name, value] of Object.entries(settings)) {
    if (typeof value !== 'string') continue
    let url: URL
    try { url = new URL(value.trim()) } catch { continue }
    if (/^https?:$/.test(url.protocol) && url.port && BAD_PORTS.has(Number(url.port))) return `${name} = ${value}`
  }
  return undefined
}
export const BAD_PORT = (setting: string) => `\`settings\` gives ${setting}, a port Node's fetch refuses whatever listens there (it answers "fetch failed", cause "bad port"), so every call to it fails although curl reaches it. Put the stand-in on another port (4288, say) and give that`

/**
 * Settings in a bundle's parsed patch whose value is an address on this machine, as
 * "row.setting = value". Rows of dsh's own packages are left out (an MCP client row may
 * rightly name a local server). A stand-in's address left there ships with the bundle.
 */
export function localAddressesInPatch(patch: unknown): string[] {
  const out: string[] = []
  const walk = (value: unknown, path: string) => {
    if (typeof value === 'string') { if (isLocalAddress(value)) out.push(`${path} = ${value}`); return }
    if (Array.isArray(value)) { value.forEach((v, i) => walk(v, `${path}[${i}]`)); return }
    if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`)
  }
  const rows = (Array.isArray(patch) ? patch : []).flatMap(p => (Array.isArray((p as { insert?: unknown })?.insert) ? (p as { insert: unknown[] }).insert : [p]))
  for (const row of rows as { id?: unknown; name?: unknown; config?: unknown }[]) {
    if (!row || typeof row !== 'object' || (typeof row.name === 'string' && row.name.startsWith('@deepseek-ai/'))) continue
    walk(row.config, String(row.id ?? 'row'))
  }
  return out
}

/** How a plugin gets what agents asked Cordis to inject by mistake. */
const SERVICE_HINTS: Record<string, string> = {
  config: 'settings are the second argument of `apply(ctx, config)`, not a service',
  fetch: 'HTTP is the global `fetch`, not a service',
  logger: 'log with `ctx.logger(\'name\')`, which every plugin has without injecting it',
  workspace: 'the user\'s workspace is the `workingDirectory` service: `await ctx.get(\'workingDirectory\').ensure(exec.agent, exec.signal)` inside execute',
  workspaceRoot: 'the user\'s workspace is the `workingDirectory` service: `await ctx.get(\'workingDirectory\').ensure(exec.agent, exec.signal)` inside execute',
  agent: 'the calling agent is `exec.agent` in `execute(args, exec)`, not a service',
  currentAgent: 'the calling agent is `exec.agent` in `execute(args, exec)`, not a service',
  session: 'the calling agent is `exec.agent` in `execute(args, exec)`; its session is not a service to inject',
}

/** dsh services a web or Desktop profile has and the headless profile of a task trial does not (dsh 0.2.2-rc.3).
 * The docs and prompts name the four a build meets; `officeKit` and `authorization` are held to the same rule. */
const HEADLESS_LACKS = new Set(['credentials', 'schedule', 'webServer', 'fileUploads', 'officeKit', 'authorization'])

/**
 * What to do about one reason dsh gives for a plugin that did not start, or undefined when the
 * reason is not one of the known ones. The reason is dsh's own line, such as
 * "pending (waiting for services: config, logger)" or
 * "JsonSchemaError: unsupported JSON schema: parameters.state.required must be true when present".
 */
export function explainLoadFailure(reason: string): string | undefined {
  const pending = reason.match(/pending \(waiting for services?: ([^)]+)\)/)
  if (pending) {
    const names = pending[1]!.split(',').map(s => s.trim()).filter(Boolean)
    const hints = names.map(n => SERVICE_HINTS[n] ? `${n}: ${SERVICE_HINTS[n]}`
      : HEADLESS_LACKS.has(n) ? `${n}: a dsh service that the headless profile of a task trial lacks. Run the trial with \`profile: "web"\`, or, if the plugin can work without it, take it out of \`inject\` and use it inside \`ctx.inject(['${n}'], ...)\``
      : `${n}: no plugin in this profile provides a service of that name. If another bundle provides it (a connector this one uses), give that bundle's folder in apps_trial's \`with\``)
    const mistaken = names.filter(n => SERVICE_HINTS[n])
    return `the plugin's \`inject\` list names ${names.map(n => `'${n}'`).join(', ')}, and Cordis starts a plugin only once every service in \`inject\` exists, so it waits and never starts.${mistaken.length ? ` Take ${mistaken.map(n => `'${n}'`).join(', ')} out of \`inject\` (a tool plugin needs only \`inject = ['tools']\`).` : ''} ${hints.join('; ')}. \`cordis_inspect_list\` shows the services that do exist.`
  }
  const schema = reason.match(/JsonSchemaError: unsupported JSON schema: (\S+) (.+)$/)
  if (schema) {
    const [, field, rule] = schema as unknown as [string, string, string]
    const whole = `${field} ${rule}`
    const fix = /required must be true when present/.test(whole) ? `write \`required: true\` on a parameter that is required and leave \`required\` out for an optional one (not \`required: false\`, and not a \`required: [...]\` list). Before: \`${field.split('.').at(-2)}: { type: 'string', required: false }\`. After: \`${field.split('.').at(-2)}: { type: 'string', description: '…' }\``
      : /type must be/.test(whole) ? 'give the property exactly one `type` from that list; for a value that may have several types use `type: \'json\'` and check it in execute'
      : /must be a value schema object/.test(whole) ? 'an output is `output: { schema: { type: \'json\' } }` or one value schema object such as `{ type: \'object\', properties: { … } }`, not a bare string or a list'
      : 'defineTool parameters and output schemas are dsh\'s own schema form, not full JSON Schema: follow the shape of the scaffold\'s example tool'
    return `dsh refused the tool's schema. Field: \`${field}\`. Rule: ${rule}. Fix: ${fix}.`
  }
  const single = reason.match(/single slot "([^"]+)" already has a registration/)
  if (single) return `the slot "${single[1]}" holds one occupant and dsh's own fills it, so registering there breaks the whole page. Register in a slot that takes several: \`dsh-apps.apps\` for an app's screen (the Apps page, as apps_scaffold kind "app" writes it), \`sidebar.footer.action\` for a small control in the sidebar, \`conversation.composer.dock\` beside the composer; the \`dsh-doc\` skill lists the others. To replace dsh's occupant on purpose, register at another priority, as the message says.`
  const missing = reason.match(/Cannot find package '([^']+)'/)
  if (missing) return `dsh imports the package the patch row's \`name\` gives, and found no package '${missing[1]}'. The row's \`name\` in the bundle's patch must be the \`name\` in the bundle's package.json (or, for a dependency, run npm install in the bundle folder).`
  return undefined
}

/**
 * The lines of dsh's output that say a plugin did not load, each reason followed by what to do
 * about it ("→ …") when the reason is a known one. dsh prints "N entry did not activate" and,
 * on the next lines, "<row id> (<package>): <reason>" for each; both are kept.
 */
export function loadFailureLines(output: string): string[] {
  const lines = output.split('\n')
  const out: string[] = []
  for (const [i, raw] of lines.entries()) {
    const l = raw.trim()
    if (!/did not activate|failed to (import|start|activate)|Cannot find (package|module)|invalid config/.test(l)) continue
    if (!out.includes(l)) out.push(l)
    if (!/did not activate/.test(l)) { const fix = explainLoadFailure(l); if (fix && !out.includes(`→ ${fix}`)) out.push(`→ ${fix}`); continue }
    // dsh's reasons follow the warning, one per entry, each possibly with a stack trace.
    for (const next of lines.slice(i + 1, i + 60)) {
      const n = next.trim()
      if (!n || /^at /.test(n) || /^\}?$/.test(n) || /^(throw|\^|node:|Node\.js)/.test(n)) continue
      const m = n.match(/^(\S+) \(([^)]*)\): (.+)$/)
      if (!m) { if (/did not activate|^dsh: /.test(n)) break; continue }
      if (!out.includes(n)) out.push(n.slice(0, 400))
      const fix = explainLoadFailure(m[3]!)
      if (fix && !out.includes(`→ ${fix}`)) out.push(`→ ${fix}`)
    }
  }
  return out.slice(0, 20)
}

/** Whether a tool call's error says that nothing answered at the address it called. */
export const connectionError = (message: string) => /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|socket hang up|network (error|is unreachable)|connect E[A-Z]+/i.test(message)

/** What to say when a bundle tool's call failed because nothing answered. */
export const NOTHING_LISTENING = 'nothing answered at the address the tool called, so this trial could not show whether the tool works. Two ways to trial a tool for a service you cannot reach: (1) start a local stand-in for the service on a real port (a small Node HTTP server in the background that answers the calls the tool makes), and pass its address and a test credential in `settings`, for example {"baseUrl": "http://127.0.0.1:4010", "token": "test-token"}; (2) trial a behaviour whose answer does not need the service, such as the error the tool gives when its credential is not set, with `expect_text` set to that message. Do not wait for the service, and do not write the stand-in\'s address into the bundle.'

/** A setting value that is an address nothing can listen on (port 0), or undefined. */
export function unusableAddress(settings: Record<string, unknown> | undefined): string | undefined {
  for (const [k, v] of Object.entries(settings ?? {})) if (typeof v === 'string' && /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*:0(?:[/?#]|$)/i.test(v.trim())) return `${k} = ${v}`
  return undefined
}

/** Each `required: [...]` list in a source text: its line number and the names it lists. */
export function requiredLists(source: string): { line: number; names: string[] }[] {
  const out: { line: number; names: string[] }[] = []
  for (const m of source.matchAll(/\brequired\s*:\s*\[([^\]]*)\]/g)) out.push({ line: source.slice(0, m.index).split('\n').length, names: [...m[1]!.matchAll(/['"`]([^'"`]+)['"`]/g)].map(x => x[1]!) })
  return out
}

/**
 * Whether a bundle's source sends a JSON request body and never names a content type.
 * `fetch` labels a string body `text/plain`, and a service that reads the label refuses it; a
 * stand-in that parses the body whatever its label accepts it, so a trial against one passes.
 * True when the source builds a body with JSON.stringify (in place or one variable away) for an outgoing request (fetch, an
 * http(s) request, undici) and no source text names `content-type` in any spelling. A client
 * that labels the body itself (axios, got with `json:`) is not flagged, and neither is a body
 * that is not JSON (a form, a file). Misses a bundle that names a content type somewhere and
 * still leaves it off one request.
 */
export function sendsUnlabelledJson(sources: readonly string[]): boolean {
  const text = sources.join('\n')
  if (/content-?type/i.test(text)) return false
  if (/\baxios\b|\bgot\s*\(|\bky\b/.test(text)) return false
  // a body built in place (`body: JSON.stringify(x)`), or one variable away (`const payload = JSON.stringify(x)` ... `body: payload`, `req.end(payload)`)
  const built = [...text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*JSON\.stringify\s*\(/g)].map(m => m[1]!.replace(/[$]/g, '\\$'))
  const sendsJson = /\bbody\s*[:=][^\n]{0,200}JSON\.stringify\s*\(/.test(text)
    || built.some(v => new RegExp(`\\bbody\\s*[:=]\\s*${v}(?![\\w$])|\\.(?:write|end)\\s*\\(\\s*${v}(?![\\w$])`).test(text))
  return sendsJson && /\bfetch\s*\(|\.request\s*\(|\bundici\b/.test(text)
}

export const UNLABELLED_JSON = 'this bundle sends a JSON request body and its source never names a content type. `fetch` labels a string body text/plain, and a service that reads the label refuses the request, while a stand-in that parses the body whatever its label accepts it. If the service takes JSON, send `Content-Type: application/json` with every request that has a JSON body (for example `headers: { \'Content-Type\': \'application/json\' }`), and have your stand-in refuse a body that is not labelled the way the service documents.'

/**
 * Whether a bundle runs another plugin's tool through dsh's tool registry: it looks a tool up
 * there (`tools.executable(name)`, or `tools.get(name)` and then its `execute`) and calls it with a
 * run context of its own making. That is dsh's inside, not an interface: it changes without notice,
 * and it skips what a tool call goes through (approval, the record).
 */
export function runsToolsDirectly(sources: readonly string[]): boolean {
  return sources.some(s => /\bexecutable\s*\??\.?\s*\(/.test(s) || /\btools\s*\??\.\s*get\s*\??\.?\s*\([^)]*\)[\s\S]{0,200}?\.\s*execute\s*\(/.test(s))
}
export const RUNS_TOOLS_DIRECTLY = 'this bundle looks a tool up in dsh\'s tool registry and runs it itself. The registry is there for the model\'s calls: its shape changes between dsh versions, and a call made this way has no approval and no record. Use the connector through a service instead: the connector provides one beside its tool (`ctx.provide`), both calling one function, and this bundle asks for it with `ctx.inject([...], scoped => …)` and calls it.'

/** The service names a bundle's code gives to `ctx.inject([...])` or `ctx.provide(...)`: written there, or in a constant named there. */
function serviceNames(sources: readonly string[], call: 'inject' | 'provide'): Set<string> {
  const out = new Set<string>()
  for (const s of sources.map(withoutComments)) {
    const constants = new Map([...s.matchAll(/\bconst\s+(\w+)\s*=\s*(['"])([\w.-]+)\2/g)].map(m => [m[1]!, m[3]!]))
    for (const m of s.matchAll(call === 'inject' ? /\.inject\(\s*\[([^\]]*)\]/g : /\.provide\(\s*([^,)]+)/g)) {
      for (const part of m[1]!.split(',')) {
        const name = /^\s*(['"])([\w.-]+)\1\s*$/.exec(part)?.[2] ?? constants.get(part.trim())
        if (name) out.add(name)
      }
    }
  }
  return out
}

/**
 * A service a bundle asks for by a name that differs from the one a connector beside it provides only in
 * its capital letters, when it asks for that one nowhere. Cordis takes them for two services, so the bundle
 * finds the connector missing and nothing says why.
 */
export function misspeltService(app: readonly string[], connector: readonly string[]): { asked: string; provided: string } | undefined {
  const asks = serviceNames(app, 'inject')
  for (const provided of serviceNames(connector, 'provide')) {
    if (asks.has(provided)) continue
    const asked = [...asks].find(a => a.toLowerCase() === provided.toLowerCase())
    if (asked) return { asked, provided }
  }
  return undefined
}

/** Text with its comments taken out, line for line, so a rule reads code and not prose. */
export function withoutComments(source: string): string {
  // `image/*` and '/*' in a string open no comment.
  return source.replace(/(?<![\w'"`*/])\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .split('\n').map(l => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n')
}

/** The async functions a source declares: `async function f`, and `const f = async …`. */
function asyncNames(text: string): string[] {
  const names = new Set<string>()
  for (const m of text.matchAll(/\basync\s+function\s*\*?\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]!)
  for (const m of text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*async\b/g)) names.add(m[1]!)
  return [...names]
}

/**
 * Calls of a source's own async functions that stand as an object property's value with no `await`:
 * `ctx.provide('x', { key: keyOf(ctx, config) })` hands on the promise itself. A promise is truthy,
 * so a `if (!key) throw` guard passes it, and in a header or an address it reads "[object Promise]":
 * the call leaves with nothing of the user's credential in it, and only a service that checks the
 * value refuses it. A promise meant to be kept is awaited where it is used, so a call followed by
 * `.then` or `.catch`, and one on a line that names `Promise.all` or `Promise.allSettled`, is left
 * alone. The same call awaited elsewhere in the file is still reported here: each place awaits for
 * itself.
 */
export function unawaitedAsync(source: string): { line: number; name: string; text: string }[] {
  const text = withoutComments(source)
  const names = asyncNames(text)
  if (!names.length) return []
  const raws = source.split('\n')
  const out: { line: number; name: string; text: string }[] = []
  const call = new RegExp(`(?<![\\w$.])[A-Za-z_$][\\w$]*\\s*:\\s*(${names.map(n => n.replace(/[$]/g, '\\$')).join('|')})\\s*\\(`, 'g')
  for (const m of text.matchAll(call)) {
    const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 400)
    if (/^[^;\n]*\)\s*\.\s*(?:then|catch|finally)\b/.test(rest)) continue
    const index = text.slice(0, m.index).split('\n').length - 1
    if (/Promise\s*\.\s*all(?:Settled)?\s*\(/.test(raws[index] ?? '')) continue
    out.push({ line: index + 1, name: m[1]!, text: (raws[index] ?? '').trim().slice(0, 120) })
  }
  return out
}

export const UNAWAITED_ASYNC = (places: string) => `an async function of this bundle is called where a value belongs, with no \`await\`: ${places}. What the property holds is the promise, not the value: it is truthy, so a \`if (!value) throw\` guard lets it by, and where the value is put into a header, an address or a body it reads "[object Promise]". Write \`await\` before the call (the function around it may need \`async\`), or hand on the function itself and await it where it is used. A stand-in that answers whatever it is sent passes such a call, so the trial that shows it is one against a stand-in that refuses a wrong credential.`

/** A source file is a screen when the web page loads it as a client module. */
export const isScreenSource = (source: string) => source.includes('__ModuleLoader__.load(')

export interface ScreenFinding { rule: 'colour' | 'font size' | 'theme switch' | 'iframe' | 'client import' | 'gradient' | 'shadow' | 'capitals' | 'emoji' | 'autocomplete' | 'unnamed button' | 'inline style'; line: number; text: string }

/** Findings that still work in dsh and only look or read wrong: `apps_check` warns of them, and refuses the rest. */
export const SCREEN_WARNINGS: readonly ScreenFinding['rule'][] = ['font size', 'gradient', 'shadow', 'capitals', 'emoji', 'autocomplete', 'unnamed button', 'inline style']

// A colour written out where a colour is set. One inside `var(--token, …)` is a fallback, and
// one inside an SVG drawing or on a line marked `artwork` is artwork: both are allowed. A drawing
// is `<svg>` markup, or a shape made as an element (`h('circle', { fill: '#247bbf' })`), as the
// template dsh ships for a ui bundle draws its own.
const COLOUR = /(?:#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(|\boklch\(|\boklab\()/
const SETS_COLOUR = /(?:color|background|border|outline|shadow|fill|stroke|accent|caret|decoration)[\w-]*['"]?\s*:\s*/i
const PX_FONT = /font-size\s*:\s*\d+(?:\.\d+)?px|fontSize['"]?\s*:\s*(?:\d+(?:\.\d+)?\b(?!\s*\*)|['"`]\d+(?:\.\d+)?px)/
const THEME_SWITCH = /prefers-color-scheme|\blight-dark\(|color-scheme\s*:|colorScheme\s*:/
const IFRAME = /<iframe\b|['"`]iframe['"`]/
const CLIENT_IMPORT = /(?:require\(|from\s*|import\s*\(?)\s*['"`](@deepseek-ai\/dsh-client-[\w-]+)/
// What marks a screen as not the Harness's: a fill that fades, a shadow under a box, words in
// capitals, a pictograph where an icon or a word belongs. The kit's own moving bar is a gradient.
const GRADIENT = /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/
const SHADOW = /(?:box-shadow|boxShadow|text-shadow|textShadow)['"]?\s*:\s*['"`]?(?!none\b|0['"`]?\s*(?:[;,}]|$)|var\(|inherit\b|unset\b)[^;,}'"`\s]/
const CAPITALS = /(?:text-transform|textTransform)['"]?\s*:\s*['"`]?uppercase/
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2B55}\u{2705}]/u
/** An element made with its properties written out (`h('input', { … })`); properties may hold one level of braces. */
const made = (tag: string) => new RegExp(`\\(\\s*['"\`]${tag}['"\`]\\s*,\\s*\\{((?:[^{}]|\\{[^{}]*\\})*)\\}`, 'g')
/** Input types that take no text of the user's, so nothing is offered to fill them. */
const NO_AUTOFILL = /\btype['"]?\s*:\s*['"`](?:file|checkbox|radio|hidden|submit|button|reset|range|color|image)['"`]/
/** What a `style` sets that a class of the kit already sets. A width, a ratio or a grid's columns are the screen's own. */
const KIT_SETS = /\b(?:padding|margin|border|borderRadius|background|backgroundColor|display|gap|fontSize|fontWeight|color|boxShadow|height|lineHeight)['"]?\s*:/
const STYLE = /\bstyle['"]?\s*:\s*\{([^{}]*)\}/g

/** A shape of a drawing made as an element, up to the end of the properties that paint it. */
const SHAPE = /\(\s*['"`](?:circle|ellipse|rect|path|line|polygon|polyline|stop)['"`]\s*,\s*\{[^{}]*\}/g
const TOKEN = /var\(--[^()]*\([^()]*\)[^()]*\)|var\(--[^()]*\)/g

/** A line without what may hold a literal colour: token fallbacks, SVG drawings, data URIs. */
function withoutAllowedColours(line: string): string {
  let out = line
  for (let i = 0; i < 4; i++) out = out.replace(TOKEN, 'TOKEN')
  return out.replace(/<svg[\s\S]*?(?:<\/svg>|$)/g, 'SVG').replace(SHAPE, '(SHAPE').replace(/data:[^'"`\s)]+/g, 'DATA')
}

/**
 * What a screen's source does that makes it look foreign in dsh, by the screens guide's *Look* and *Don't*
 * (playbook/apps-playbook/guides/screens.md, and the classes and tokens in guides/look.md): a colour that is not a theme token, a font size in
 * px, a rule that reads the system's light or dark setting, an iframe, an import of a dsh client
 * package; and what makes it look or read unlike the Harness (SCREEN_WARNINGS): a gradient, a
 * shadow, words in capitals, a pictograph, a text field with no `autocomplete`, a button that is
 * only an icon and has no name, and, in a screen built on the kit, a `style` that sets what a
 * class of the kit sets. Comments are not read. A line whose comment says `artwork` may hold
 * literal colours, a gradient or a shadow.
 */
export function screenFindings(source: string): ScreenFinding[] {
  const found: ScreenFinding[] = []
  let inBlock = false
  const raws = source.split('\n')
  // The source without its comments, line for line, for what is written across lines.
  const clean: string[] = raws.map(() => '')
  raws.forEach((raw, index) => {
    let line = raw
    if (inBlock) { const end = line.indexOf('*/'); if (end < 0) return; line = line.slice(end + 2); inBlock = false }
    const artwork = /(?:\/\/|\/\*).*\bartwork\b/i.test(line)
    line = line.replace(/\/\*.*?\*\//g, '')
    const open = line.indexOf('/*')
    if (open >= 0) { line = line.slice(0, open); inBlock = true }
    line = line.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')
    const add = (rule: ScreenFinding['rule']) => found.push({ rule, line: index + 1, text: raw.trim().slice(0, 120) })
    const bare = withoutAllowedColours(line)
    if (!artwork && bare.split(SETS_COLOUR).slice(1).some(rest => COLOUR.test(rest.split(/[;,}]/)[0]))) add('colour')
    if (PX_FONT.test(line)) add('font size')
    if (IFRAME.test(line)) add('iframe')
    if (CLIENT_IMPORT.test(line)) add('client import')
    const drawn = line.replace(/<svg[\s\S]*?(?:<\/svg>|$)/g, 'SVG')
    // An app's icon carries its own light and dark ink (icon.ts): a drawing, not the screen.
    if (THEME_SWITCH.test(drawn)) add('theme switch')
    if (!artwork && GRADIENT.test(drawn) && !/\bprogress\b/.test(line)) add('gradient')
    if (!artwork && SHADOW.test(line)) add('shadow')
    if (CAPITALS.test(line)) add('capitals')
    if (EMOJI.test(line)) add('emoji')
    clean[index] = artwork ? '' : line
  })
  const text = clean.join('\n')
  const at = (rule: ScreenFinding['rule'], offset: number) => { const index = text.slice(0, offset).split('\n').length - 1; found.push({ rule, line: index + 1, text: raws[index]!.trim().slice(0, 120) }) }
  // Properties that are spread in from elsewhere cannot be read here, so they are not judged.
  for (const m of text.matchAll(made('input'))) if (!/\.\.\./.test(m[1]!) && !NO_AUTOFILL.test(m[1]!) && !/\bauto[Cc]omplete['"]?\s*:/.test(m[1]!)) at('autocomplete', m.index)
  for (const m of text.matchAll(new RegExp(`${made('button').source}\\s*,\\s*Icon\\([^()]*\\)\\s*\\)`, 'g'))) if (!/\.\.\./.test(m[1]!) && !/aria-label|ariaLabel|aria-labelledby|\btitle['"]?\s*:/.test(m[1]!)) at('unnamed button', m.index)
  if (source.includes('apps-kit')) for (const m of text.matchAll(STYLE)) if (KIT_SETS.test(m[1]!)) at('inline style', m.index)
  return found
}

export const SCREEN_FIXES: Record<ScreenFinding['rule'], string> = {
  colour: 'take every colour from a theme token: `var(--dsw-alias-label-primary, inherit)` for text, `--dsw-alias-label-secondary` for quiet text, `--dsw-alias-border-l2` for a border, `--dsw-alias-state-error-primary` for an error, `--dsw-alias-state-business-primary` for a link. A literal colour as the second argument of `var()` is fine. A drawing may keep its own colours: put the word `artwork` in a comment on that line',
  'font size': 'size text in `em` (`0.93em` for small text, `1em` for a heading), or leave the size to the kit\'s classes: the user sets the text size in dsh, and a size in px ignores it',
  'theme switch': 'delete the rule: dsh switches light and dark by the user\'s choice, not the system\'s, and the theme tokens already follow it',
  iframe: 'draw the content in the React component: an iframe gets no theme tokens, no light and dark and no locale',
  gradient: 'use one flat fill from a theme token: the Harness has no fading fills, and a gradient is the first thing that makes a screen look like another product. A drawing may have one, inside `<svg>` or on a line whose comment says `artwork`',
  shadow: 'delete the shadow and give the box a border (`k-card` has one): shadows in dsh are dsh\'s own, for what floats over the page',
  capitals: 'write the words in sentence case and delete `text-transform`: the Harness writes no label in capitals',
  emoji: 'use `Icon(name)` for an icon and a word for a state: a pictograph is drawn by the system, differs from machine to machine, and matches nothing in the Harness',
  autocomplete: 'give the field an `autoComplete`: the browser\'s word for what it holds when that is the user\'s own (`name`, `email`, `tel`), and `off` for anything else (a search, a text to work on, a service\'s key), so that no saved address or password is offered there',
  'unnamed button': 'give the button an `aria-label` that says what it does ("Remove", "Copy"): a button that is only an icon has no name for a screen reader, or for a trial that clicks by text',
  'inline style': 'give the element its kit class and delete the `style` (`k-card` for a box, `k-row` for things side by side, `k-stack` for things one under the other, `k-hint` for quiet text, `k-button` for a button). For what the kit lacks, write one rule under the kit with theme tokens. A `style` is for what differs per element: a width, a ratio, a grid\'s columns',
  'client import': 'write the control in the screen itself, from the kit\'s classes: dsh\'s client packages change without notice, and a component that throws blanks the slot',
}
