/**
 * The integration index: where Activepieces' pieces and n8n's nodes for a service are, so research
 * for a connector's brief can read how others call the service before it reads the service's own
 * reference. Both projects are read-only sources here: nothing of either is shipped, run, wrapped
 * or copied into a bundle. An integration's code tells what to look for; the service's reference
 * page is what a brief part rests on (plan.ts briefGaps).
 *
 * `integrations/index.json` is written by `npm run integrations:index` (scripts/integrations-index.mjs)
 * from both repositories at a pinned commit, so every address the index gives is fixed and a run
 * can be repeated. It holds names and file paths only, no code.
 */
import { readFileSync } from 'node:fs'

export const PROJECTS = ['activepieces', 'n8n'] as const
export type Project = typeof PROJECTS[number]

/** One repository the index was read from. */
export interface IndexSource {
  repo: string
  commit: string
  /** What its license lets Apps Agent do with the code: read it, never copy it. */
  license: string
}

/** One project's integration for a service: its folder and the files worth reading in it. */
export interface Integration {
  /** The folder in the repository. */
  dir: string
  /** The name the project shows for it. */
  name: string
  /** How a call is let in, in the project's own words (`OAuth2`, `SecretText`, `githubApi`). */
  auth: string[]
  /** Files relative to `dir`, source only (no tests, no pictures). */
  files: string[]
  /** Credential files, relative to the repository root (n8n keeps them apart from the node). */
  credentials?: string[]
  /** The project's own page about its integration (n8n's docs), never the service's reference. */
  docs?: string
}

export interface IntegrationIndex {
  sources: Record<Project, IndexSource>
  /** One row per service, by the key `key()` makes of its name. */
  services: { key: string; activepieces?: Integration; n8n?: Integration }[]
}

/** A service's name as two projects' names for it are compared: letters and digits only, lower case, no "trigger". */
export const key = (name: string): string => name.toLowerCase().replace(/\btrigger\b/g, '').replace(/[^a-z0-9]/g, '')

/** The repository files a piece of Activepieces (packages/pieces/community/<slug>) is read from, and what they say. */
export function parsePiece(dir: string, files: Record<string, string>): Integration | undefined {
  const index = files['src/index.ts']
  if (!index) return undefined
  const name = /createPiece\s*\(\s*\{[\s\S]*?displayName:\s*(['"`])(.+?)\1/.exec(index)?.[2] ?? /displayName:\s*(['"`])(.+?)\1/.exec(index)?.[2]
  if (!name) return undefined
  const auth = [...new Set(Object.values(files).flatMap(s => [...s.matchAll(/PieceAuth\.([A-Za-z0-9]+)\s*\(/g)].map(m => m[1]!)))].sort()
  return { dir, name, auth, files: Object.keys(files).filter(isSource).sort() }
}

/**
 * The files of an n8n node's folder (packages/nodes-base/nodes/...) and its credential files.
 * `node` is the main `<Name>.node.ts`, `credentials` maps each credential file's path to its text.
 */
export function parseNode(dir: string, node: string, files: string[], credentials: Record<string, string>, codex?: string): Integration | undefined {
  const name = /displayName:\s*(['"`])(.+?)\1/.exec(node)?.[2]
  if (!name) return undefined
  const byName = new Map(Object.entries(credentials).map(([path, text]) => [/\bname\s*=\s*['"]([A-Za-z0-9]+)['"]/.exec(text)?.[1], path] as const))
  // A credential is named as `name: '<credential>'` in the node's `credentials` list; any such name a credential file declares is one.
  const names = [...new Set([...node.matchAll(/name:\s*['"]([A-Za-z0-9]+)['"]/g)].map(m => m[1]!).filter(n => byName.has(n)))].sort()
  const credentialFiles = names.map(n => byName.get(n)).filter((p): p is string => Boolean(p)).sort()
  let docs: string | undefined
  try { docs = (JSON.parse(codex ?? '{}') as { resources?: { primaryDocumentation?: { url?: string }[] } }).resources?.primaryDocumentation?.[0]?.url } catch { /* a codex file that is not JSON gives no link */ }
  return { dir, name, auth: names, files: files.filter(isSource).sort(), ...(credentialFiles.length ? { credentials: credentialFiles } : {}), ...(docs ? { docs } : {}) }
}

/** A file worth reading for research: TypeScript source, not a test, a fixture or a translation. */
const isSource = (f: string): boolean => /\.ts$/.test(f) && !/(^|\/)(test|tests|__tests__|__schema__|i18n)\//.test(f) && !/\.(test|spec|d)\.ts$/.test(f)

/** The index, from each project's integrations, keyed by service. Where two of one project share a key, the first is kept. */
export function buildIndex(sources: Record<Project, IndexSource>, found: Record<Project, Integration[]>): IntegrationIndex {
  const rows = new Map<string, IntegrationIndex['services'][number]>()
  for (const p of PROJECTS) for (const i of found[p]) {
    const k = key(i.name)
    if (!k) continue
    const row = rows.get(k) ?? { key: k }
    if (!row[p]) row[p] = i
    rows.set(k, row)
  }
  return { sources, services: [...rows.values()].sort((a, b) => a.key.localeCompare(b.key)) }
}

let shipped: IntegrationIndex | undefined
/** The index that ships with the plugin. */
export function loadIndex(): IntegrationIndex {
  shipped ??= JSON.parse(readFileSync(new URL('../integrations/index.json', import.meta.url), 'utf8')) as IntegrationIndex
  return shipped
}

/** A file's address at the pinned commit: plain text, which web_fetch reads as it is. */
export const rawUrl = (source: IndexSource, path: string): string => `https://raw.githubusercontent.com/${source.repo}/${source.commit}/${path}`

/** The words of a request for an operation, as a file name might hold them. */
const terms = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2)

/** How a file's name ranks for the operations asked about: the main file and shared helpers first, then the ones the words name. */
function rank(file: string, words: string[]): number {
  const f = file.toLowerCase()
  if (/(^|\/)src\/index\.ts$|\.node\.ts$/.test(f) && !/trigger/.test(f)) return 100
  if (/(^|\/)(auth|common\/index|common\/common|genericfunctions|transport\/index|transport)\.ts$/.test(f)) return 90
  const hit = words.filter(w => f.includes(w)).length
  return hit ? 50 + hit : 0
}

/** How many integrations of one project a lookup names when none has the exact name asked. */
const NEAR_PER_PROJECT = 2

/** How many files of one integration a lookup names: the main file, the shared helpers and a few operations. */
const FILES_PER_INTEGRATION = 5
/** Credential files of one n8n node: its folder holds triggers and versions too, so a list can run long. */
const CREDENTIALS_PER_INTEGRATION = 3

export interface Found {
  project: Project
  name: string
  auth: string[]
  /** The files to read, as addresses at the pinned commit, most useful first. */
  read: string[]
  /** How many other files the integration has, not named. */
  more: number
  docs?: string
}

/** The integrations for a service, and the files of each worth reading for the operations named. */
export function lookup(index: IntegrationIndex, service: string, operations = ''): Found[] {
  const want = key(service)
  if (!want) return []
  const near = index.services.filter(s => s.key.startsWith(want) || (want.length >= 4 && s.key.includes(want)))
  const words = terms(operations)
  // Each project by itself: its integration of that exact name, else the nearest few (n8n's "Jira Software" for "Jira").
  return PROJECTS.flatMap(p => {
    const exact = index.services.filter(s => s.key === want && s[p])
    return (exact.length ? exact : near.filter(s => s[p]).sort((a, b) => a.key.length - b.key.length).slice(0, NEAR_PER_PROJECT)).map(row => ({ p, i: row[p]! }))
  }).flatMap(({ p, i }) => {
    const source = index.sources[p]
    const files = [...i.files].sort((a, b) => rank(b, words) - rank(a, words) || a.localeCompare(b)).filter(f => rank(f, words) > 0).slice(0, FILES_PER_INTEGRATION)
    const read = [...files.map(f => rawUrl(source, `${i.dir}/${f}`)), ...(i.credentials ?? []).slice(0, CREDENTIALS_PER_INTEGRATION).map(c => rawUrl(source, c))]
    return [{ project: p, name: i.name, auth: i.auth, read, more: i.files.length - files.length + Math.max(0, (i.credentials?.length ?? 0) - CREDENTIALS_PER_INTEGRATION), ...(i.docs ? { docs: i.docs } : {}) }]
  })
}

/**
 * Whether a source is an integration's code or its project's page about it, not the service's own
 * reference: the two repositories on GitHub (raw or not), n8n's documentation of its nodes, and
 * either project's integration listing.
 */
export function isIntegrationSource(at: string): boolean {
  try {
    const u = new URL(at)
    const host = u.host.toLowerCase()
    const path = u.pathname.toLowerCase()
    if ((host === 'raw.githubusercontent.com' || host === 'github.com' || host === 'www.github.com') && /^\/(activepieces\/activepieces|n8n-io\/n8n)(\/|$)/.test(path)) return true
    // The same code through GitHub's API or a CDN that serves a repository's files.
    if (host === 'api.github.com' && /^\/repos\/(activepieces\/activepieces|n8n-io\/n8n)(\/|$)/.test(path)) return true
    if (host === 'cdn.jsdelivr.net' && /^\/gh\/(activepieces\/activepieces|n8n-io\/n8n)[@/]/.test(path)) return true
    if ((host === 'www.npmjs.com' || host === 'npmjs.com' || host === 'unpkg.com' || host === 'cdn.jsdelivr.net') && /^\/(package\/|npm\/)?(@activepieces\/|@n8n\/|n8n(-|@|\/|$))/.test(path)) return true
    if (host === 'docs.n8n.io' && path.startsWith('/integrations')) return true
    if ((host === 'n8n.io' || host === 'www.n8n.io') && path.startsWith('/integrations')) return true
    if ((host === 'activepieces.com' || host === 'www.activepieces.com') && path.startsWith('/pieces')) return true
    return false
  } catch { return false }
}

/** Packages of either project: a bundle never depends on one, since both are read and never run. */
export const isIntegrationPackage = (spec: string): boolean => /^@activepieces\//.test(spec) || /^n8n(-|$)/.test(spec) || /^@n8n\//.test(spec)
