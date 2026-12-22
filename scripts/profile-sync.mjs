#!/usr/bin/env node
// Keep this repo and your live dsh settings in step.
//
//   npm run profile:pull   copy ~/.dsh settings into profiles/
//   npm run profile:push   merge profiles/ into ~/.dsh (e.g. on a new machine)
//   npm run profile:push -- --replace   write profiles/ over ~/.dsh whole, to drop a row
//
// profiles/desktop/ and profiles/home/ are yours and git does not track them: they name your
// models, your folders and whatever Apps Agent installed for you. git tracks profiles/example/, and
// the first push on a machine copies a file from there when you have none of your own.
//
// Copied: the profile's cordis.patch.yml and package.json, and the home-level
// ~/.dsh/cordis.patch.yml (privacy rows). Never copied: credentials, sessions,
// storages. A push merges each file into the live one rather than replace it, because the app
// writes them too (a provider added in Settings, an app Apps Agent installed): rows and list
// items are matched by `id`, a value both name is set to profiles/'s, and whatever only the
// live file has is kept and named. On push, the profile's links to the plugins are pointed at this
// checkout, ~/.dsh/skills is pointed at this checkout's skills/, any file it
// replaces is kept as <file>.bak, and when the profile's package.json changed or
// its plugin links are missing or point elsewhere it runs `dsh plugin --profile <name> install` to make them
// (dsh refuses while Desktop is open; then quit it and push again).
//
// Environment: DSH_HOME (default ~/.dsh), DSH_BIN (the dsh command), DSH_APP (the
// Desktop app whose dsh is used when DSH_BIN is unset).
import { copyFile, mkdir, readFile, writeFile, access, readlink, symlink, unlink, realpath } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const mode = process.argv[2]
const replace = process.argv.includes('--replace')
const profile = 'desktop'
const log = console.log
const dshHome = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** A file of yours in profiles/ -> the tracked example it starts from. */
const exampleOf = inRepo => join(repo, 'profiles', 'example', inRepo.slice(join(repo, 'profiles').length + 1))
const pairs = [
  [join(repo, 'profiles', profile, 'cordis.patch.yml'), join(dshHome, 'profiles', profile, 'cordis.patch.yml')],
  [join(repo, 'profiles', profile, 'package.json'), join(dshHome, 'profiles', profile, 'package.json')],
  [join(repo, 'profiles', 'home', 'cordis.patch.yml'), join(dshHome, 'cordis.patch.yml')],
]
/** The plugins in this repo: package name -> folder. The profile links each one. */
const PLUGINS = { 'dsh-whitelabel': 'plugins/whitelabel', 'dsh-apps': 'plugins/apps' }
const exists = p => access(p).then(() => true, () => false)

if (mode === 'pull') {
  for (const [inRepo, live] of pairs) {
    if (!(await exists(live))) { log(`skip (missing): ${live}`); continue }
    await mkdir(dirname(inRepo), { recursive: true })
    await copyFile(live, inRepo)
    log(`pulled ${live} -> ${inRepo}`)
  }
} else if (mode === 'push') {
  let packageChanged = false
  /** The live package.json as it was, to put back when the install that must follow a change fails. */
  let packageBefore
  for (const [inRepo, live] of pairs) {
    if (!(await exists(inRepo)) && (await exists(exampleOf(inRepo)))) {
      await mkdir(dirname(inRepo), { recursive: true })
      await copyFile(exampleOf(inRepo), inRepo)
      log(`started ${inRepo} from the example`)
    }
    if (!(await exists(inRepo))) { log(`skip (not in repo): ${inRepo}`); continue }
    await mkdir(dirname(live), { recursive: true })
    let text = await readFile(inRepo, 'utf8')
    if (inRepo.endsWith('package.json')) {
      const pkg = JSON.parse(text)
      for (const [dep, dir] of Object.entries(PLUGINS)) {
        if (pkg.dependencies?.[dep]) pkg.dependencies[dep] = `link:${join(repo, dir)}`
      }
      text = `${JSON.stringify(pkg, null, 2)}\n`
    }
    text = pointHere(text, true)
    if (await exists(live)) {
      const before = await readFile(live, 'utf8')
      if (!replace) text = merge(pointHere(before, false), text, inRepo.endsWith('.json'), live)
      if (before === text) { log(`unchanged: ${live}`); continue }
      await copyFile(live, `${live}.bak`)
      if (inRepo.endsWith('package.json')) packageBefore = { live, before }
    }
    await writeFile(live, text)
    if (inRepo.endsWith('package.json')) packageChanged = true
    log(`pushed ${inRepo} -> ${live}`)
  }
  // dsh's user skill root (<dshHome>/skills) is scanned by every agent preset,
  // so link it at this checkout's skills/ instead of keeping a second copy.
  const skillsLink = join(dshHome, 'skills')
  const skillsTarget = join(repo, 'skills')
  // readlink gives the link's own text; a relative one is relative to the link's folder.
  const raw = await readlink(skillsLink).catch(() => null)
  const current = raw === null ? null : resolve(dirname(skillsLink), raw)
  const stale = current !== null && !(await exists(current))
  if (current === skillsTarget) log(`unchanged: ${skillsLink}`)
  else if (current !== null && !stale) log(`skip (symlink elsewhere): ${skillsLink} -> ${current}`)
  else if (current === null && (await exists(skillsLink))) log(`skip (already a real directory): ${skillsLink}`)
  else {
    await mkdir(dirname(skillsLink), { recursive: true })
    if (stale) await unlink(skillsLink)
    await symlink(skillsTarget, skillsLink)
    log(`${stale ? 're-linked' : 'linked'} ${skillsLink} -> ${skillsTarget}`)
  }
  // The profile loads each plugin through node_modules/<name>, made by pnpm from the
  // link: dependencies above. Install when package.json changed or a link is missing
  // or points elsewhere.
  const modules = join(dshHome, 'profiles', profile, 'node_modules')
  const linked = async ([name, dir]) => (await realpath(join(modules, name)).catch(() => '')) === (await realpath(join(repo, dir)))
  const links = await Promise.all(Object.entries(PLUGINS).map(linked))
  if (!packageChanged && links.every(Boolean)) log('unchanged: plugin links')
  else {
    const dsh = findDsh()
    const command = `dsh plugin --profile ${profile} install`
    const run = dsh && spawnSync(dsh, ['plugin', '--profile', profile, 'install'], { stdio: 'inherit', env: { ...process.env, DSH_HOME: dshHome } })
    if (run && run.status === 0) log(`ran ${command}`)
    else {
      // Left changed, the next push would find nothing to do and never install.
      if (packageBefore) await writeFile(packageBefore.live, packageBefore.before)
      console.warn(dsh
        ? `Could not link the plugins (see above). Quit Desktop (Cmd+Q) and run npm run profile:push again.`
        : `No dsh command found. Install it from Desktop's menu (Manage dsh Command…), then run npm run profile:push again.`)
      process.exitCode = 1
    }
  }
  if (!process.exitCode) console.log('Restart the dsh Desktop app (Cmd+Q, then reopen) to load the pushed settings.')
} else {
  console.log('usage: node scripts/profile-sync.mjs pull|push')
  process.exit(1)
}

/**
 * Live reload watches each plugin's lib/ in this checkout, wherever it was cloned: a list item
 * ending in <plugin folder>/lib is re-pointed here. Other lib paths are somebody else's plugin
 * and are left alone.
 */
function pointHere(text, warn) {
  return text.replace(/^(\s*-\s*)(\S*)\/lib\s*$/gm, (line, lead, dir) => {
    const folder = Object.values(PLUGINS).find(f => dir.endsWith(`/${f}`))
    if (!folder) { if (warn) console.warn(`kept as is (not one of this repo's plugins): ${line.trim()}`); return line }
    return `${lead}${join(repo, folder, 'lib')}`
  })
}

/**
 * `live` with `ours` merged in: maps by key, list rows with an `id` by id, other list items as a union;
 * where both hold a value, ours. Prints what it changed and what only the live file has.
 */
function merge(live, ours, json, where) {
  let YAML
  try { YAML = createRequire(join(repo, 'plugins', 'apps', 'package.json'))('yaml') }
  catch { throw new Error('profile:push reads YAML with plugins/apps\' dependencies: run npm run install:all first') }
  const { parseDocument, isMap, isSeq, isScalar } = YAML
  const liveDoc = parseDocument(live), ourDoc = parseDocument(ours)
  if (liveDoc.errors.length) throw new Error(`${where} does not parse (${liveDoc.errors[0].message}); fix it, or push with --replace`)
  // Nothing there to keep: ours whole, with its own layout (dsh starts a profile's patch as `[]`).
  if (!liveDoc.contents?.items?.length) return ours
  const js = n => JSON.stringify(n?.toJSON?.() ?? n)
  const keyOf = pair => String(isScalar(pair.key) ? pair.key.value : pair.key)
  const idOf = n => isMap(n) && isScalar(n.get('id', true)) ? String(n.get('id')) : null
  const copy = n => n?.clone?.() ?? n
  const kept = [], changed = []
  /** Merges o into l in place; false when l is a value to be replaced by o. */
  const walk = (l, o, path) => {
    if (isMap(l) && isMap(o)) {
      const ourKeys = o.items.map(keyOf)
      for (const pair of l.items) if (!ourKeys.includes(keyOf(pair))) kept.push(path + keyOf(pair))
      for (const pair of o.items) {
        const theirs = l.items.find(p => keyOf(p) === keyOf(pair))
        if (!theirs) l.items.push(copy(pair))
        else if (!walk(theirs.value, pair.value, `${path}${keyOf(pair)}.`)) theirs.value = copy(pair.value)
      }
      return true
    }
    if (isSeq(l) && isSeq(o)) {
      const match = (x, y) => idOf(x) || idOf(y) ? idOf(x) === idOf(y) : js(x) === js(y)
      for (const item of l.items) if (!o.items.some(x => match(x, item))) kept.push(path + (idOf(item) ?? js(item)))
      for (const item of o.items) {
        const theirs = l.items.find(x => match(x, item))
        if (!theirs) l.items.push(copy(item))
        else if (idOf(item)) walk(theirs, item, `${path}${idOf(item)}.`)
      }
      return true
    }
    if (js(l) !== js(o)) changed.push(`${path.slice(0, -1)}: ${js(l)} -> ${js(o)}`)
    return false
  }
  if (!walk(liveDoc.contents, ourDoc.contents, '')) liveDoc.contents = ourDoc.contents
  for (const k of kept) log(`kept (only in ${where}): ${k}`)
  for (const c of changed) log(`set from profiles/ in ${where}: ${c}`)
  if (json) return `${JSON.stringify(liveDoc.toJSON(), null, 2)}\n`
  const out = liveDoc.toString()
  return out === parseDocument(live).toString() ? live : out
}

/** The dsh command: $DSH_BIN, else dsh on PATH, else the one inside the Desktop app ($DSH_APP, else /Applications). */
function findDsh() {
  const app = process.env.DSH_APP || '/Applications/DeepSeek Harness.app'
  const candidates = [process.env.DSH_BIN, 'dsh', join(app, 'Contents/Resources/runtime/cli/bin/dsh')].filter(Boolean)
  return candidates.find(c => spawnSync(c, ['--version'], { stdio: 'ignore' }).status === 0)
}
