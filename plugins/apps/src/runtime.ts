/**
 * Facts about the running DeepSeek Harness that the builder tools need: where
 * its data lives, which dsh CLI to run, which version is installed, and where
 * its shipped packages sit. Everything is derived from the running process
 * first; the fallbacks are the macOS app's default path and Homebrew's.
 */
import { createRequire } from 'node:module'
import { readFileSync, existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

/** The dsh data root: $DSH_HOME, else ~/.dsh. */
export function dshHome(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.DSH_HOME?.trim() || join(homedir(), '.dsh'))
}

/** The current profile's directory: $DSH_PROFILE_DIR, else <home>/profiles/<$DSH_PROFILE or desktop>. */
export function profileDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.DSH_PROFILE_DIR?.trim() || join(dshHome(env), 'profiles', env.DSH_PROFILE?.trim() || 'desktop')
}

/** Apps Agent's own data: <home>/dsh-apps. */
export function appsHome(env: NodeJS.ProcessEnv = process.env): string {
  return join(dshHome(env), 'dsh-apps')
}

/**
 * Whether a bundle is enabled in the profile and node_modules holds a package
 * of the folder's name that resolves to the folder (a `link:` install, which is what a local
 * folder gets).
 */
export async function installedInProfile(dir: string, profile: string): Promise<boolean> {
  try {
    const name = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name
    const selection = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).dsh?.profile?.bundles
    return typeof name === 'string' && Boolean(name) && Array.isArray(selection) && selection.includes(name)
      && realpathSync(join(profile, 'node_modules', name)) === realpathSync(dir)
  } catch {
    return false
  }
}

/** The local folders a profile's `package.json` depends on (`link:` or `file:`): what is installed there from a folder, by package name. */
export function linkedFolders(profile: string): Map<string, string> {
  const out = new Map<string, string>()
  try {
    const deps = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).dependencies as Record<string, unknown> | undefined
    for (const [name, spec] of Object.entries(deps ?? {})) {
      const m = typeof spec === 'string' ? /^(?:link|file):(.+)$/.exec(spec) : null
      if (!m) continue
      const path = resolve(profile, m[1]!.replace(/^~(?=$|[\\/])/, homedir()))
      try { out.set(name, realpathSync(path)) } catch { out.set(name, path) }
    }
  } catch { /* no profile to read: nothing is linked */ }
  return out
}

/** Whether a package of this name is installed in a profile (a connector a plan reuses). */
export const packageInProfile = (name: string, profile: string): boolean => existsSync(join(profile, 'node_modules', name, 'package.json'))

/**
 * Resolve a package shipped with the running dsh. The process entry (argv[1]) is
 * a file inside the installation (Desktop's host and the CLI both start that
 * way), so resolving from it finds the installation's node_modules.
 */
export function resolveShipped(specifier: string, entry = process.argv[1]): string | undefined {
  try {
    return createRequire(entry).resolve(specifier)
  } catch {
    return undefined
  }
}

/** The running dsh's version, read from a shipped package (dsh-tools), or undefined outside dsh. */
export function dshVersion(entry = process.argv[1]): string | undefined {
  const pkg = resolveShipped('@deepseek-ai/dsh-tools/package.json', entry)
  if (!pkg) return undefined
  try {
    return JSON.parse(readFileSync(pkg, 'utf8')).version
  } catch {
    return undefined
  }
}

/** A directory inside a shipped package, e.g. dsh-doc's templates. */
export function shippedDir(specifier: string, sub: string, entry = process.argv[1]): string | undefined {
  const pkg = resolveShipped(`${specifier}/package.json`, entry)
  return pkg ? join(dirname(pkg), sub) : undefined
}

/**
 * The dsh CLI: $DSH_BIN, then the CLI inside the app this process belongs to,
 * then the default Desktop install, then `dsh` on PATH.
 */
export function findDsh(env: NodeJS.ProcessEnv = process.env, resourcesPath = (process as { resourcesPath?: string }).resourcesPath): string | undefined {
  const candidates = [
    env.DSH_BIN,
    resourcesPath && join(resourcesPath, 'runtime', 'cli', 'bin', 'dsh'),
    '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
  ].filter((c): c is string => Boolean(c))
  const found = candidates.find(c => existsSync(c))
  if (found) return found
  return spawnSync('dsh', ['--version'], { stdio: 'ignore' }).status === 0 ? 'dsh' : undefined
}

/** A path with a leading `~` taken as the home folder, as a shell would. */
export const expandHome = (p: string) => p.replace(/^~(?=$|[\\/])/, homedir())

/** Compare dsh-style versions (1.2.3-rc.4): <0, 0, >0. */
export function compareVersions(a: string, b: string): number {
  const [ma, pa] = a.split('-', 2) as [string, string | undefined]
  const [mb, pb] = b.split('-', 2) as [string, string | undefined]
  const na = ma.split('.').map(Number), nb = mb.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((na[i] ?? 0) !== (nb[i] ?? 0)) return (na[i] ?? 0) - (nb[i] ?? 0)
  if (pa === pb) return 0
  if (pa === undefined) return 1
  if (pb === undefined) return -1
  const xa = pa.split('.'), xb = pb.split('.')
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    if (xa[i] === undefined) return -1
    if (xb[i] === undefined) return 1
    const da = /^\d+$/.test(xa[i]!), db = /^\d+$/.test(xb[i]!)
    if (da && db && Number(xa[i]) !== Number(xb[i])) return Number(xa[i]) - Number(xb[i])
    if (da !== db) return da ? -1 : 1
    if (xa[i] !== xb[i]) return xa[i]! < xb[i]! ? -1 : 1
  }
  return 0
}

/** The first version a `^` or `~` bound leaves out, as npm has it: `~` keeps the minor, `^` the first part that is not 0. */
function ceiling(op: '^' | '~', bound: string): string {
  const parts = bound.split('-')[0]!.split('.').map(Number)
  const first = parts.findIndex(n => n > 0)
  const keep = op === '~' ? Math.min(1, parts.length - 1) : first < 0 ? parts.length - 1 : first
  return [0, 1, 2].map(i => i < keep ? parts[i] : i === keep ? parts[i]! + 1 : 0).join('.')
}

/**
 * Does `version` satisfy a range such as ">=0.2.2-rc.3 <0.3.0 || >=0.3.0-0 <0.4.0"? As npm does, a
 * pre-release such as 0.3.0-rc.4 satisfies a set only when one of its comparators names a
 * pre-release of that same x.y.z, so "<0.4.0" alone does not take in 0.3.0-rc.4.
 */
export function satisfies(version: string, range: string): boolean {
  const base = (v: string) => v.split('-')[0]
  return range.split('||').some(set => {
    const clauses = set.split(/\s+/).filter(Boolean)
    if (!clauses.length) return false
    const ok = clauses.every(clause => {
      const m = clause.match(/^(>=|<=|>|<|=|\^|~)?(.+)$/)
      if (!m) return false
      const [, op = '=', bound] = m as unknown as [string, string, string]
      if (op === '^' || op === '~') return compareVersions(version, bound) >= 0 && compareVersions(version, ceiling(op, bound)) < 0
      const d = compareVersions(version, bound)
      return op === '>=' ? d >= 0 : op === '<=' ? d <= 0 : op === '>' ? d > 0 : op === '<' ? d < 0 : d === 0
    })
    if (!ok || !version.includes('-')) return ok
    return clauses.some(c => c.includes('-') && base(c.replace(/^[<>=^~]+/, '')) === base(version))
  })
}

/** The engines.dsh range a bundle built on `version` declares: that version up to the next minor (0.x) or major. */
export function dshRange(version: string): string {
  const [major = 0, minor = 0] = version.split('-')[0]!.split('.').map(Number)
  return `>=${version} <${major === 0 ? `0.${minor + 1}.0` : `${major + 1}.0.0`}`
}

/** Text with anything that looks like a credential replaced, for files written to disk. */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text
  for (const secret of secrets) if (secret && secret.length >= 8) out = out.split(secret).join('[redacted]')
  return out
    .replace(/\b(sk|pk|rk|ak)-[A-Za-z0-9_-]{16,}\b/g, '[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g, '$1 [redacted]')
    // A value assigned to a key-like name: a literal with a digit in it, not code. Source files
    // are scrubbed too (a run keeps what the agent built), and `key = normalizeKey(raw)` or
    // `token = this.tokens.get` must survive, or a re-check of that source breaks.
    .replace(/((?:\b(?:api[_-]?)?key|token|secret|password)["']?\s*[:=]\s*["']?)(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{12,}(?![\w.~+/=(-])/gi, '$1[redacted]')
}

export interface PackageManager {
  /** Executable to spawn. */
  command: string
  /** Arguments before the subcommand (e.g. the pnpm script when run through node). */
  args: string[]
  kind: 'npm' | 'pnpm'
}

/**
 * npm from PATH or the usual Homebrew/system locations, else the pnpm that ships inside
 * the Desktop app (run with the app's own node). GUI apps often start with a short PATH,
 * so PATH alone is not enough.
 */
export function findPackageManager(env: NodeJS.ProcessEnv = process.env, resourcesPath = (process as { resourcesPath?: string }).resourcesPath): PackageManager | undefined {
  const dirs = [...(env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].filter(Boolean)
  for (const d of dirs) {
    const npm = join(d, 'npm')
    if (existsSync(npm)) return { command: npm, args: [], kind: 'npm' }
  }
  const deps = resourcesPath ? join(resourcesPath, 'runtime', 'primary-runtime', 'dependencies')
    : '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/primary-runtime/dependencies'
  const node = join(deps, 'node', 'bin', 'node')
  for (const script of [join(deps, 'pnpm', 'bin', 'pnpm.cjs'), join(deps, 'pnpm', 'bin', 'pnpm.mjs')]) {
    if (existsSync(node) && existsSync(script)) return { command: node, args: [script], kind: 'pnpm' }
  }
  return undefined
}

/** Environment for package-manager children: its own directory first on PATH, so `#!/usr/bin/env node` scripts find node. */
export function toolEnv(pm: PackageManager, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const extra = [dirname(pm.command), '/opt/homebrew/bin', '/usr/local/bin']
  return { ...env, PATH: [...extra, env.PATH ?? ''].filter(Boolean).join(':') }
}
