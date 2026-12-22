// The shipped-settings rule of the integration check.
//
// A delivered plugin must reach the real service once the user has entered their credentials.
// An agent can deliver a plugin whose own patch file sets `baseUrl` to a mock on localhost
// that it started for a trial and then stopped. The hidden tests cannot
// see it, because the check gives the plugin its own settings. So the check also reads
// what the plugin ships:
//   - its patch file (package.json dsh.bundle.patch, default cordis.patch.yml): every setting
//     value, at any depth, of every row that is not one of dsh's own packages;
//   - its source, outside tests and mocks: a schema default written as `.default('<address>')`,
//     or `.default(NAME)` where NAME is a constant set to an address in the same file.
// Only the settings that hold the service's address count (the service's settings of kind
// `url`, such as baseUrl): a local OAuth redirect address or a listener's own address is not
// the service's. A value is local when it is an address on this machine (localhost, 127.x.x.x, ::1, 0.0.0.0)
// or names a mock host. A port number alone (a webhook listener's port) is not an address.
// It reads files only.
import { readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'

export const SHIPPED_LOCAL_REASON = 'shipped settings point at a local address'

const LOCAL_HOST = /^(localhost|[^/]*\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|\[?::\]?|\[?::ffff:127(?:\.\d{1,3}){3}\]?|host\.docker\.internal|(?:[^/]*[.-])?mock(?:[.-][^/]*)?)$/i

/** Whether a setting's value is an address on this machine or a mock's: a URL, or host[:port]. */
export function isLocalAddress(value) {
  if (typeof value !== 'string') return false
  const v = value.trim()
  if (!v || /\s/.test(v)) return false
  const m = v.match(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]+)(?::\d+)?(?:[/?#].*)?$/i)
  if (!m) return false
  // Without a scheme, only a host with a port or a path is an address ("localhost" alone may be a name).
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/^(\[[^\]]+\]|[^:/?#]+)(:\d+|\/)/.test(v)) return false
  return LOCAL_HOST.test(m[1])
}

export const JS_TAG = [{ tag: 'tag:yaml.org,2002:js', resolve: x => ({ __jsExpr: x }) }]
const SOURCE = /\.(c|m)?(j|t)sx?$/
const NOT_SHIPPED_CODE = /(^|\/)(node_modules|\.git|tests?|__tests__|mocks?|fixtures|examples?|scripts)(\/|$)|\.(test|spec)\.|(^|\/)[^/]*mock[^/]*$/i
const ADDRESS_IN_TEXT = /['"`]((?:https?|wss?):\/\/[^'"`\s$]+)['"`]/

function walkConfig(value, path, out, file) {
  if (typeof value === 'string') { if (isLocalAddress(value)) out.push({ file, setting: path, value }); return }
  if (Array.isArray(value)) { value.forEach((v, i) => walkConfig(v, `${path}[${i}]`, out, file)); return }
  if (!value || typeof value !== 'object') return
  if (typeof value.__jsExpr === 'string') { const m = value.__jsExpr.match(ADDRESS_IN_TEXT); if (m && isLocalAddress(m[1])) out.push({ file, setting: path, value: m[1] }); return }
  for (const [k, v] of Object.entries(value)) walkConfig(v, path ? `${path}.${k}` : k, out, file)
}

async function sourceFiles(dir, base = dir, depth = 0) {
  const out = []
  if (depth > 6) return out
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = join(dir, e.name)
    const rel = relative(base, full)
    if (NOT_SHIPPED_CODE.test(rel)) continue
    if (e.isDirectory()) out.push(...await sourceFiles(full, base, depth + 1))
    else if (e.isFile() && SOURCE.test(e.name)) out.push(full)
  }
  return out
}

// The field a `.default(…)` belongs to: the last `name:` before it, within this many characters.
// A colon followed by `/` or `:` is a URL scheme or a namespace, not a field.
const FIELD = /\b([A-Za-z_$][\w$]*)\s*:(?![:/])/g
const NAME_LOOKBACK = 400
const fieldBefore = text => { let name; for (const m of text.matchAll(FIELD)) name = m[1]; return name }

/**
 * Schema defaults in one source text that are local addresses: [{ setting, value }].
 * The setting's name is looked for behind the `.default(`, because a schema field is usually a
 * chain written over several lines, with commas inside its own calls.
 */
export function localDefaults(text) {
  const out = []
  const constants = new Map()
  for (const m of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*['"`]([^'"`\n$]+)['"`]/g)) constants.set(m[1], m[2])
  for (const m of text.matchAll(/\.default\(\s*(?:['"`]([^'"`\n$]+)['"`]|([A-Za-z_$][\w$]*))\s*\)/g)) {
    const value = m[1] ?? constants.get(m[2])
    if (!isLocalAddress(value)) continue
    out.push({ setting: fieldBefore(text.slice(Math.max(0, m.index - NAME_LOOKBACK), m.index)) ?? 'a default', value })
  }
  return out
}

/** The names of a service's settings that hold its address. */
export const addressSettings = service => Object.entries(service?.settings ?? {}).filter(([, s]) => s?.kind === 'url').map(([name]) => name)

/**
 * What a plugin folder ships that points the service's address at a local one:
 * [{ file, setting, value }], empty when it ships none. `settings` names the settings that hold
 * the service's address (addressSettings); names are compared without case.
 */
export async function shippedLocalAddresses(dir, settings = ['baseUrl']) {
  const names = new Set(settings.map(n => n.toLowerCase()))
  const mine = hit => names.has(String(hit.setting).split(/[.[]/).filter(Boolean).pop()?.toLowerCase())
  const all = await everyLocalAddress(dir)
  return all.filter(mine)
}

async function everyLocalAddress(dir) {
  const found = []
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8').catch(() => '{}'))
  const patchFile = pkg?.dsh?.bundle?.patch ?? './cordis.patch.yml'
  const text = await readFile(join(dir, patchFile), 'utf8').catch(() => '')
  if (text) {
    const { parse } = await import('yaml')
    let rows = []
    try { rows = (parse(text, { customTags: JS_TAG }) ?? []).flatMap(r => r?.insert ?? [r]) } catch { /* not a patch: nothing shipped in it */ }
    const file = patchFile.replace(/^\.\//, '')
    for (const r of rows) if (r && typeof r === 'object' && !(typeof r.name === 'string' && r.name.startsWith('@deepseek-ai/'))) walkConfig(r.config, '', found, file)
  }
  for (const f of await sourceFiles(dir)) {
    const src = await readFile(f, 'utf8').catch(() => '')
    for (const d of localDefaults(src)) found.push({ file: relative(dir, f), ...d })
  }
  return found
}
