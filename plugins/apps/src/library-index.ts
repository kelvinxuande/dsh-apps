/**
 * The bundle library as a dsh plugin index (the custom plugin indexes' format 1), so that a library
 * pushed to a git host can be added on the Plugins page's Discover tab and its bundles installed and
 * updated from there, with no clone and no link. `scripts/library-index.mjs` writes it as the
 * library's `index.json`; the user commits it, as everything else in the library.
 *
 * A bundle is listed only when its entry is `proven` on the folder as it is now, and the folder and
 * its entry are committed, unchanged and on the remote: an index lists what was proven, and installs
 * the commit it was proven at. Each version installs that commit's folder (a `git` source with a
 * `path`). The run record behind a `proven` entry stays on the machine that ran it; the index is the
 * library owner's word, as every index is its market's.
 */
import { readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { committed, git as runGit, listLibrary, type Git, type Item, type Role } from './library.js'

/** The largest icon put in the index inline, as the format allows (32 KiB decoded). */
const ICON_BYTES = 32 * 1024

const CATEGORIES: Record<Role, string> = { connector: 'Connectors', app: 'Apps', plugin: 'Plugins' }
const LABELS = { 'real-service': 'Checked against the real service', 'stand-in': 'Checked against a stand-in only' } as const

/**
 * A git remote as the canonical https address of its repository: `git@host:owner/repo.git`,
 * `ssh://git@host/owner/repo`, `https://user@host/owner/repo.git` all give `https://host/owner/repo`.
 * Undefined for a remote that is not on a host (a local path).
 */
export function repositoryUrl(remote: string): string | undefined {
  const r = remote.trim()
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(r)
  let url: URL
  try { url = new URL(scp ? `https://${scp[1]}/${scp[2]}` : r) } catch { return undefined }
  if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol) || !url.hostname) return undefined
  const path = url.pathname.replace(/\.git$/, '').replace(/\/+$/, '')
  // A web remote keeps the port it names; an ssh port is not the web's.
  const web = /^https?:$/.test(url.protocol) && url.port
  return path.split('/').filter(Boolean).length >= 2 ? `${web ? url.protocol : 'https:'}//${web ? url.host : url.hostname}${path}` : undefined
}

export interface Left { name: string; why: string }

/** The index of a library, and each bundle left out of it with why. */
export async function libraryIndex(root: string, opts: { fingerprint: (dir: string) => Promise<string>; git?: Git; title?: string }): Promise<{ index: Record<string, unknown>; left: Left[] }> {
  const run = opts.git ?? runGit
  const remote = (await run(root, ['remote', 'get-url', 'origin'])).out.trim()
  const repo = repositoryUrl(remote)
  if (!repo) throw new Error(`${root} has no remote "origin" on a git host${remote ? ` (it is ${remote})` : ''}: an index installs from the repository the library is pushed to`)
  const plugins: Record<string, unknown>[] = []
  const left: Left[] = []
  for (const item of await listLibrary(root, opts.fingerprint)) {
    const why = await unlisted(root, item, run)
    if (why) { left.push({ name: item.name, why }); continue }
    const pkg = JSON.parse(await readFile(join(item.dir, 'package.json'), 'utf8')) as { name?: string; description?: string; author?: unknown; keywords?: unknown; engines?: { dsh?: string } }
    const path = relative(root, item.dir).split(sep).join('/')
    const [commit, time] = (await run(root, ['log', '-1', '--format=%H %ct', '--', path])).out.trim().split(' ')
    const icon = await readFile(join(item.dir, 'icon.svg')).then(b => b.length <= ICON_BYTES ? `data:image/svg+xml;base64,${b.toString('base64')}` : undefined, () => undefined)
    const dsh = pkg.engines?.dsh ?? item.dsh
    const label = item.provenAgainst === 'real' ? 'real-service' : item.provenAgainst === 'stand-in' ? 'stand-in' : undefined
    plugins.push({
      name: pkg.name ?? item.name,
      ...(item.title ? { title: item.title } : {}),
      ...(pkg.description || item.useWhen ? { description: pkg.description || `Use when ${item.useWhen}` } : {}),
      ...(icon ? { icon } : {}),
      ...(typeof pkg.author === 'string' && pkg.author.trim() ? { author: pkg.author.trim() } : {}),
      repository: { url: repo, directory: path },
      metadata: { category: item.role, ...(Array.isArray(pkg.keywords) ? { keywords: pkg.keywords.filter(k => typeof k === 'string') } : {}), ...(label ? { labels: [label] } : {}) },
      versions: [{ version: item.version, publishTimestamp: Number(time), source: { type: 'git', url: repo, commit, path }, ...(dsh ? { engines: { dsh } } : {}) }],
    })
  }
  const name = repo.split('/').at(-1)!
  return {
    index: {
      format: 1,
      title: opts.title ?? name,
      description: 'Apps, connectors and plugins built by Apps Agent, each listed at the commit its trial and broken twin proved.',
      metadata: { categories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, title]) => [k, { title }])), labels: Object.fromEntries(Object.entries(LABELS).map(([k, title]) => [k, { title }])) },
      plugins,
    },
    left,
  }
}

/** Why a bundle is not listed, or undefined when it is. */
async function unlisted(root: string, item: Item, run: Git): Promise<string | undefined> {
  if (item.status !== 'proven') return `its entry is ${item.status ? `\`${item.status}\`` : 'missing'}, not \`proven\``
  if (!item.evidence.includes(item.fingerprint)) return 'its folder has changed since the trial its entry names'
  if (!item.version) return 'its package.json has no version'
  if (!await committed(root, item, run)) return 'it or its entry is not committed as it is'
  for (const [what, at] of [['it', item.dir], ['its entry', item.entry]] as const) {
    const commit = (await run(root, ['log', '-1', '--format=%H', '--', relative(root, at).split(sep).join('/')])).out.trim()
    if ((await run(root, ['branch', '-r', '--contains', commit])).out.trim() === '') return `the commit that holds ${what} is not pushed`
  }
  return undefined
}

