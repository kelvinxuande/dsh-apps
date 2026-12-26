// The folder beside this repository where the bench puts what it makes and a user may keep: dated bundle
// libraries, and the checkout of an earlier commit while it is compared. It is outside the repository
// because a run may not read the checkout, and in one place so that they do not collect beside it.
// $DSH_APPS_LAB names another folder.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const labDir = (repo, env = process.env) => (env.DSH_APPS_LAB?.trim() ? resolve(env.DSH_APPS_LAB.trim()) : resolve(repo, '..', 'dsh-lab'))

/** A folder in `parent` that is not there yet: `<name>`, else `<name>-2`, and so on. */
function unused(parent, name) {
  for (let n = 1; ; n++) {
    const dir = join(parent, n === 1 ? name : `${name}-${n}`)
    if (!existsSync(dir)) return dir
  }
}

/** Where `--library new` makes its library: `libraries/<date>`. The folder itself is made later (library-tier.mjs, makeLibrary). */
export function newLibraryDir(lab, date = new Date()) {
  const parent = join(lab, 'libraries')
  mkdirSync(parent, { recursive: true })
  return unused(realpathSync(parent), date.toISOString().slice(0, 10))
}

/**
 * A checkout of an earlier commit, for `--against`: a git worktree in `worktrees/`, with the plugin's packages
 * installed and its lib/ built by `prepare`. `remove` takes the folder and git's note of it away and is safe to
 * call twice; a checkout that cannot be prepared is removed before the error is passed on.
 */
export function checkoutOf(commit, { repo, lab, prepare = installAndBuild }) {
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  let sha
  try { sha = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${commit}^{commit}`) } catch { throw new Error(`--against ${commit}: this repository has no such commit`) }
  const parent = join(lab, 'worktrees')
  mkdirSync(parent, { recursive: true })
  const root = unused(realpathSync(parent), sha.slice(0, 12))
  let there = true
  const remove = () => {
    if (!there) return
    there = false
    try { git('worktree', 'remove', '--force', root) } catch {
      rmSync(root, { recursive: true, force: true })
      try { git('worktree', 'prune') } catch { /* git forgets a missing worktree by itself later */ }
    }
  }
  try {
    git('worktree', 'add', '--detach', root, sha)
    const plugin = join(root, 'plugins', 'apps')
    if (!existsSync(join(plugin, 'package.json'))) throw new Error(`--against ${commit}: that commit has no plugins/apps`)
    prepare(plugin)
    return { commit: sha, root, plugin, remove }
  } catch (error) { remove(); throw error }
}

function installAndBuild(plugin) {
  for (const args of [['ci', '--no-audit', '--no-fund'], ['run', 'build']]) {
    try { execFileSync('npm', args, { cwd: plugin, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) {
      throw new Error(`npm ${args.join(' ')} failed in ${plugin}: ${`${e.stdout ?? ''}${e.stderr ?? ''}`.trim().slice(-1500)}`)
    }
  }
}
