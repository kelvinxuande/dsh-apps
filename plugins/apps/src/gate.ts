/**
 * The install gate: in Apps Agent, `plugin_manager` may install a local bundle folder only when
 * that folder, exactly as it is now, has passed apps_trial in the same session. A prompt
 * rule alone does not stop an agent installing after a failing trial.
 *
 * A bare package name is refused: `plugin_manager` asks the public package registry for it,
 * whether or not a folder of that name exists. A local file (a tarball packed from a folder) is
 * refused too: it holds a bundle no trial is tied to. So is a remote source (a URL, `npm:`, a git
 * address): a built bundle could be published and installed from there untrialled.
 *
 * Three things pass with no trial in the session: dsh's own packages (`@deepseek-ai/...`); a
 * published package or address the user named in their own messages, which is theirs to choose
 * (a bare name only when no folder has it); and a committed, unchanged `proven` bundle of the
 * library that the session has not trialled (library.ts, `proven` below). Only Apps Agent's agents
 * reach the gate (mode.ts registers it on Apps Agent's row), and a call the gate cannot tie to a
 * session is refused, since it has no trials to go by.
 *
 * Beyond the trial itself the gate holds a folder to: the trial kind it needs, every check an
 * earlier trial of it made, every tool it declares, the connectors it was trialled beside (`with`),
 * the plan's acceptance examples, and, for a bundle on dsh's `llm` service, a passing trial given
 * no `settings`; and nothing of a plan that still waits for the user's agreement goes in.
 */
import { hasApproval } from './approval-check.js'
import { droppedChecks } from './evidence.js'
import { evaluatedPlan } from './evaluator.js'
import { AWAITING_AGREEMENT, awaitsAgreement, missingConnectors, planForBundle, shownExamples } from './plan.js'
import { fingerprintProblem } from './fingerprint.js'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { declaredToolNames, isTool } from './lint.js'
import { appsHome, dshHome, expandHome, profileDir } from './runtime.js'
import { patchFiles, type RunRecord, type PlanBundle } from './runs.js'
import { bundleSources } from './trial.js'

export type GateDecision = { kind: 'allow'; fingerprint?: string } | { kind: 'deny'; reason: string }

/** The local bundle folder an install_bundle target names, or undefined when it is not one. */
export function localTarget(target: unknown, cwd: string): string | undefined {
  if (typeof target !== 'string' || !target.trim()) return undefined
  const path = target.trim().replace(/^(link|file):/, '')
  const looksLocal = path.startsWith('.') || path.startsWith('/') || path.startsWith('~') || !/^(@[\w.-]+\/)?[\w.-]+(@.+)?$/.test(path) || existsSync(resolve(cwd, path))
  if (!looksLocal) return undefined
  const dir = resolve(cwd, expandHome(path))
  return existsSync(join(dir, 'package.json')) ? dir : undefined
}

/** The local file an install_bundle target names (a packed tarball, say), or undefined. */
export function localFile(target: unknown, cwd: string): string | undefined {
  if (typeof target !== 'string' || !target.trim() || /^[a-z][a-z0-9+.-]*:\/\//i.test(target.trim()) || /^npm:/.test(target.trim())) return undefined
  const path = target.trim().replace(/^(link|file):/, '')
  const full = resolve(cwd, expandHome(path))
  try { return statSync(full).isFile() ? full : undefined } catch { return undefined }
}

/** Whether an install_bundle target is a bare package name (optionally with a version) that is not one of dsh's own. */
export function bareName(target: unknown): string | undefined {
  if (typeof target !== 'string') return undefined
  const t = target.trim()
  if (!/^(@[\w.-]+\/)?[\w.-]+(@[^/:]+)?$/.test(t) || t.startsWith('.') || t.startsWith('@deepseek-ai/')) return undefined
  return t
}

/** The web addresses a shell command fetches with curl, wget or HTTPie: research by another door than web_fetch (mode.ts holds them to the same rule). */
export function shellFetches(command: unknown, env: NodeJS.ProcessEnv = process.env): string[] {
  if (typeof command !== 'string' || !/\b(curl|wget|https?|xh)\b/.test(command)) return []
  return shellCommands(command, env).flatMap(c => {
    const words = c.words.slice(Math.max(0, c.words.findIndex(w => !PREFIX.test(w))))
    return /^(curl|wget|https?|xh)$/.test(basename(words[0] ?? '')) ? words.slice(1).filter(w => /^https?:\/\//i.test(w)) : []
  })
}

const NOT_NAMED = 'the user has not named it in their own messages in this conversation (or it has the name of a bundle built here)'
/** The package or address a remote install target names, as a user would type it: lower case, no `npm:` and no version. */
export function remoteName(target: unknown): string | undefined {
  if (typeof target !== 'string' || !target.trim()) return undefined
  const t = target.trim().toLowerCase()
  if (/^(?:git\+)?(?:https?|ssh|git):\/\//.test(t)) return t
  return t.replace(/^npm:/, '').replace(/(?!^)@[^/@]*$/, '')
}
/**
 * Whether the user named a remote install target in their own messages (the record's `named`,
 * from dsh's session events, which no agent writes). Never for a name a bundle of this session
 * has: one built here and then published is still untrialled.
 */
async function userNamed(target: unknown, record: RunRecord | undefined, cwd: string): Promise<boolean> {
  const name = remoteName(target)
  if (!name || !record?.named?.length) return false
  const said = new Set(record.named.flatMap(n => [n, remoteName(n) ?? n]))
  if (!said.has(name) && !said.has(String(target).trim().toLowerCase())) return false
  const own = new Set<string>((record.plan?.bundles ?? []).map(b => b.name.toLowerCase()))
  const folders = new Set([...record.trials.map(t => t.dir), ...record.checks.map(c => c.dir), ...record.tools.filter(t => t.tool === 'apps_scaffold').map(t => String((t.args as { dir?: unknown } | undefined)?.dir ?? '')).filter(Boolean).map(d => resolve(record.cwd ?? cwd, d))])
  for (const dir of folders) {
    own.add(basename(dir).toLowerCase())
    try { const n = (JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { name?: unknown }).name; if (typeof n === 'string') own.add(n.toLowerCase()) } catch { /* no package there */ }
  }
  const short = name.replace(/^@[^/]+\//, '')
  return ![...own].some(o => o === name || o.replace(/^@[^/]+\//, '') === short || name.includes(`/${o}`) || name.endsWith(`/${o}.git`))
}

/** Whether an install_bundle target is one of dsh's own packages (`@deepseek-ai/...`, plain or behind `npm:`). */
const isOwnPackage = (target: unknown): boolean => typeof target === 'string' && /^(npm:)?@deepseek-ai\/[\w.-]+(@[^/:]+)?$/.test(target.trim())

/** Where the Harness's own installation is: Desktop's `app.asar` and the rest of its bundle's resources. */
const INSTALLATION = /app\.asar|\.app[\\/]Contents[\\/]Resources([\\/]|$)/
/** What of it a build reads: a dsh package's README, a `src/` file it points to, and the files of a skill it ships (dsh-doc's references). */
const READABLE = /[\\/]node_modules[\\/]@deepseek-ai[\\/][^\\/]+[\\/](README\.md$|src[\\/]|skills[\\/]|references[\\/])/

/**
 * Why a look into the Harness's own installation is refused, or undefined. A tool's path may open a
 * package's README, a `src/` file it sends to, or a skill's files there (guides/host-services.md);
 * a shell command may not name the installation at all, since unpacking or searching it is how a
 * build ends up fitted to dsh's internals instead of to what the apps_* tools say.
 */
export function readsInstallation(o: { paths?: readonly string[]; command?: unknown }): string | undefined {
  const why = 'is inside the Harness\'s own installation. Only a dsh package\'s README.md, a src/ file it sends you to and a skill\'s files are read there, with `read` (the playbook\'s host-services guide says which). The apps_* tools\' results say what to fix; when one is unclear or contradicts itself, note it with apps_problem and go on'
  if (typeof o.command === 'string' && INSTALLATION.test(o.command)) return `Not run: this command ${why}`
  const path = (o.paths ?? []).find(p => INSTALLATION.test(p) && !READABLE.test(p))
  return path ? `Refused: ${path} ${why}` : undefined
}

/**
 * Why a shell command is refused for stopping processes by name, or undefined when it may run.
 * Refused: `pkill`, `killall`, and `kill` given a name or a pattern (directly, or through
 * pgrep, pidof or a `ps | grep`). Allowed: `kill` with process ids, job specs (`%1`) and
 * variables that hold a pid (`$PID`, `$!`), and killing what listens on a port (`lsof -ti:4010 | xargs kill`).
 * Also refused: `kill -1` and `kill 0`, which signal every process of a group.
 *
 * Stopping by name can kill dsh's own servers, the user's app and their other programs.
 */
export function killByName(command: unknown): string | undefined {
  if (typeof command !== 'string' || !command.includes('kill')) return undefined
  return killIn(command, 0)
}

/**
 * A shell command with its quoted text taken out, so that a word inside a string is not read as
 * a command (`echo "try kill -9 next"` is not a kill). A quoted string becomes one
 * word: its digits when it is a number, `$VAR` when it is a variable, its command substitutions
 * when it holds any (they still run), otherwise the placeholder QSTR. Text after an unquoted `#`
 * is dropped. A quoted string that a shell will run (`bash -c "..."`, `sh -c '...'`, `eval "..."`)
 * is returned in `scripts` to be looked at as a command of its own.
 */
function unquoteShell(command: string): { text: string; scripts: string[] } {
  let out = ''
  const scripts: string[] = []
  const runsIt = () => /(?:(?:^|[\s;&|(])(?:ba|z|da|k)?sh\b[^;&|\n]*\s-[a-zA-Z]*c\s+|(?:^|[\s;&|(])eval\s+)$/.test(out)
  const word = (content: string, subs: string[]) => subs.length ? subs.join(' ') : /^\d+$/.test(content) ? content : /^\$[\w{!?$]/.test(content) ? '$VAR' : 'QSTR'
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (c === '\\') { out += c + (command[i + 1] ?? ''); i++; continue }
    if (c === "'") {
      const end = command.indexOf("'", i + 1)
      const content = command.slice(i + 1, end < 0 ? command.length : end)
      if (runsIt()) scripts.push(content)
      out += word(content, [])
      i = end < 0 ? command.length : end
      continue
    }
    if (c === '"') {
      let j = i + 1, depth = 0
      for (; j < command.length; j++) {
        const d = command[j]!
        if (d === '\\') { j++; continue }
        if (d === '$' && command[j + 1] === '(') { depth++; j++; continue }
        if (d === ')' && depth > 0) { depth--; continue }
        if (d === '"' && depth === 0) break
      }
      const content = command.slice(i + 1, j)
      if (runsIt()) scripts.push(content.replace(/\\(["$`\\])/g, '$1'))
      out += word(content, content.match(/\$\([^()]*\)|`[^`]*`/g) ?? [])
      i = j
      continue
    }
    if (c === '#' && (out === '' || /\s$/.test(out))) { const nl = command.indexOf('\n', i); i = nl < 0 ? command.length : nl - 1; continue }
    out += c
  }
  return { text: out, scripts }
}

/** Where a shell reads a word as the command to run: at the start of one, after settings (`A=1 kill`), or after a word that runs what follows it. */
const RUN_AT = '(?:^|[\\n;&|(){}`])\\s*(?:(?:then|do|else|elif|if|while|until|!)\\s+)*(?:[A-Za-z_]\\w*=\\S*\\s+)*(?:(?:(?:sudo|doas|xargs|exec|eval|command|builtin|nohup|time|timeout|nice|env|trap)\\b|find\\b[^\\n;&|]*?\\s-exec(?:dir)?\\b)[^\\n;&|]*?\\s)?'

function killIn(raw: string, depth: number): string | undefined {
  const { text: command, scripts } = unquoteShell(raw)
  const route = 'Stop only a process you started, by its process id: keep the id when you start it (`node server.mjs & echo $! > server.pid`), then `kill "$(cat server.pid)"`. A background job you started with the shell tool can be stopped with its job tool instead.'
  const refuse = (what: string) => `Refused: ${what} stops processes by name or pattern, which can kill this app, its other windows and the user's own programs. ${route}`
  const cmd = new RegExp(`${RUN_AT}(pkill|killall)(?=\\s|$)`).exec(command)
  if (cmd) return refuse(`\`${cmd[1]}\``)
  // pgrep or pidof feeding kill: through a pipe, or as kill's argument. A pgrep that only lists
  // (`kill "$(cat server.pid)" && pgrep -fl server.mjs`) is not that.
  if (/\b(pgrep|pidof)\b[^\n;&]*\|[^\n;&]*\bkill\b/.test(command) || /\bkill\b[^\n;&|]*(\$\(|`)\s*(pgrep|pidof)\b/.test(command)) return refuse('`kill` fed by pgrep or pidof')
  if (/\bps\b[^\n;]*\|\s*grep\b[^\n;]*\bkill\b/.test(command)) return refuse('`kill` fed by `ps | grep`')
  // A command substitution as an argument (`kill "$(cat server.pid)"`) is one value, not words;
  // what runs inside it is looked at on its own.
  const inner: string[] = []
  const flat = command.replace(/\$\(([^()]*)\)|`([^`]*)`/g, (_all, x?: string, y?: string) => { inner.push(x ?? y ?? ''); return '$SUB' })
  for (const m of [flat, ...inner].flatMap(text => [...text.matchAll(new RegExp(`${RUN_AT}kill((?:[ \\t]+[^\\s;&|)]+)*)(?=[\\s;&|)]|$)`, 'g'))])) {
    const args = m[1]!.trim().split(/[ \t]+/).filter(Boolean)
    // One signal option, then process ids: in `kill -9 -1` the `-1` is a pid.
    let operands = false
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!
      if (a === '--') { operands = true; continue }
      if (!operands) {
        if (/^-\d+$/.test(a) || /^-(SIG)?[A-Z]+\d*$/.test(a)) { operands = true; continue }
        if (a === '-s' || a === '-n') { i++; operands = true; continue }
        if (a === '-l' || a === '-L') break
        operands = true
      }
      // -1 is every process the user may signal, 0 the shell's whole process group.
      if (/^-1$|^0$/.test(a)) return `Refused: \`kill ${a}\` stops every process of a group, which can kill this app, its other windows and the user's own programs. ${route}`
      if (/^-?\d+$/.test(a) || /^%/.test(a) || /^\$/.test(a) || /^</.test(a) || /^\d*>/.test(a) || /^2>&1$/.test(a)) continue
      return refuse(`\`kill ${a === 'QSTR' ? 'by name' : a}\``)
    }
  }
  // What a shell is told to run from a quoted string is a command too.
  if (depth < 3) for (const script of scripts) { const why = killIn(script, depth + 1); if (why) return why }
  return undefined
}

/**
 * What Apps Agent's agents may not change, whatever tool they use: the gate decides what is
 * installed, so every other way to change a profile is closed, and so is Apps Agent's own data,
 * which holds the gate's evidence.
 *   closed  every profile and the home's own patch (readable, not writable), and Apps Agent's
 *           data folder (`sealed`: not readable either)
 *   open    the bundle library, which may lie inside that data folder and is the agent's to build in
 */
export interface Kept { closed: string[]; sealed: string[]; open: string[] }
export function keptPaths(opts: { env?: NodeJS.ProcessEnv; profile?: string; library?: string } = {}): Kept {
  const env = opts.env ?? process.env
  const home = dshHome(env)
  const apps = appsHome(env)
  return {
    closed: [join(home, 'profiles'), opts.profile ?? profileDir(env), join(home, 'cordis.patch.yml')],
    sealed: [apps],
    open: [join(apps, 'library'), ...(opts.library ? [opts.library] : [])],
  }
}

/** A path with every link in it followed, as far as the path exists: a file to be created is under its folder's real path. */
export function realPath(path: string): string {
  let head = resolve(path)
  const tail: string[] = []
  for (;;) {
    try { return join(realpathSync(head), ...tail) } catch { /* not there yet: try its folder */ }
    const up = dirname(head)
    if (up === head) return resolve(path)
    tail.unshift(basename(head))
    head = up
  }
}

const within = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

/** Which kept folder a path is in, once its links are followed: 'closed', 'sealed', or undefined when the agent may write it. */
export function keptAt(path: string, cwd: string, kept: Kept): { kind: 'closed' | 'sealed'; root: string } | undefined {
  const real = realPath(resolve(cwd, expandHome(path)))
  if (kept.open.some(o => within(real, realPath(o)))) return undefined
  for (const kind of ['sealed', 'closed'] as const) {
    const root = kept[kind].find(r => within(real, realPath(r)))
    if (root) return { kind, root }
  }
  return undefined
}

const WRITERS: Record<string, (args: Record<string, unknown>) => string[]> = {
  write: a => [a.path, a.file_path, a.filePath].filter((p): p is string => typeof p === 'string'),
  edit: a => [a.path, a.file_path, a.filePath].filter((p): p is string => typeof p === 'string'),
  apply_patch: a => patchFiles(a.input ?? a.patch),
}

const PROFILE_ROUTE = 'A bundle goes into the profile only through plugin_manager (install_bundle, target = the folder that passed apps_trial); a setting the user must change is theirs to change, so say which one.'
const SEALED_ROUTE = 'It holds the record of what was trialled, which is not an agent\'s to read or change. Continue with apps_trial and apps_plan, which report what the record holds.'

/**
 * Why a file-writing call (write, edit, apply_patch) is refused, or undefined when it may run:
 * its target, with links followed, is in a profile or in Apps Agent's data.
 */
export function keptWrite(tool: string, args: unknown, cwd: string, kept: Kept): string | undefined {
  const files = WRITERS[tool]?.((args ?? {}) as Record<string, unknown>) ?? []
  for (const f of files) {
    const hit = keptAt(f, cwd, kept)
    if (hit) return `Refused: ${f} is in ${hit.root}${realPath(resolve(cwd, expandHome(f))) !== resolve(cwd, expandHome(f)) ? ' (through a link)' : ''}, which Apps Agent's agents may not write. ${hit.kind === 'sealed' ? SEALED_ROUTE : PROFILE_ROUTE}`
  }
  return undefined
}

/** One simple command of a shell line: its words with quotes taken off, and the files it redirects output to. */
interface Simple { words: string[]; out: string[] }

/**
 * A shell command as simple commands, in order. Quotes are taken off and their text kept (a path
 * in quotes is still a path); `~`, `$HOME`, `$DSH_HOME` and `$PWD` are filled in; what a command
 * substitution runs, and a string a shell is told to run (`bash -c "..."`, `eval "..."`), come
 * as commands of their own. It reads the text, it does not run it: a path built from another
 * variable, a glob or a program's own output is not seen.
 */
export function shellCommands(command: string, env: NodeJS.ProcessEnv = process.env, depth = 0): Simple[] {
  const all: Simple[] = []
  let cur: Simple = { words: [], out: [] }
  let word: string | undefined
  let redirect = false
  const vars: Record<string, string | undefined> = { HOME: env.HOME ?? homedir(), DSH_HOME: env.DSH_HOME, PWD: undefined }
  const fill = (name: string) => vars[name] ?? `$${name}`
  const endWord = () => {
    if (word === undefined) return
    const w = word.replace(/^~(?=$|\/)/, vars.HOME!)
    if (redirect) cur.out.push(w); else cur.words.push(w)
    word = undefined; redirect = false
  }
  const endCommand = () => { endWord(); if (cur.words.length || cur.out.length) all.push(cur); cur = { words: [], out: [] } }
  const nested = (text: string) => { if (depth < 3) all.push(...shellCommands(text, env, depth + 1)) }
  const variable = (i: number): [string, number] => {
    const m = /^\$(?:\{(\w+)\}|(\w+))/.exec(command.slice(i))
    return m ? [fill(m[1] ?? m[2]!), i + m[0].length - 1] : ['$', i]
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (c === '\\') { word = (word ?? '') + (command[i + 1] ?? ''); i++; continue }
    if (c === "'") { const end = command.indexOf("'", i + 1); word = (word ?? '') + command.slice(i + 1, end < 0 ? command.length : end); i = end < 0 ? command.length : end; continue }
    if (c === '"') {
      word ??= ''
      for (i++; i < command.length && command[i] !== '"'; i++) {
        const d = command[i]!
        if (d === '\\') { word += command[i + 1] ?? ''; i++ }
        else if (d === '$' && command[i + 1] === '(') { const end = closing(command, i + 1); nested(command.slice(i + 2, end)); i = end }
        else if (d === '`') { const end = command.indexOf('`', i + 1); nested(command.slice(i + 1, end < 0 ? command.length : end)); i = end < 0 ? command.length : end }
        else if (d === '$') { const [v, j] = variable(i); word += v; i = j }
        else word += d
      }
      continue
    }
    if (c === '$' && command[i + 1] === '(') { const end = closing(command, i + 1); nested(command.slice(i + 2, end)); word = (word ?? '') + '$SUB'; i = end; continue }
    if (c === '`') { const end = command.indexOf('`', i + 1); nested(command.slice(i + 1, end < 0 ? command.length : end)); word = (word ?? '') + '$SUB'; i = end < 0 ? command.length : end; continue }
    if (c === '$') { const [v, j] = variable(i); word = (word ?? '') + v; i = j; continue }
    if (c === '#' && word === undefined) { const nl = command.indexOf('\n', i); i = nl < 0 ? command.length : nl - 1; continue }
    if (c === '>') { if (word !== undefined && !/^\d+$|^&$/.test(word)) endWord(); else word = undefined; if (command[i + 1] === '>' || command[i + 1] === '|') i++; if (command[i + 1] === '&') { i++; if (/\d|-/.test(command[i + 1] ?? '')) { i++; continue } } redirect = true; continue }
    if (c === '<') { endWord(); continue }
    if (c === ' ' || c === '\t') { endWord(); continue }
    if (c === ';' || c === '\n' || c === '|' || c === '&' || c === '(' || c === ')' || c === '{' || c === '}') { if ((c === '{' || c === '}') && word !== undefined) { word += c; continue } endCommand(); continue }
    word = (word ?? '') + c
  }
  endCommand()
  // A string a shell is told to run is a command line too.
  for (const s of [...all]) {
    const verb = basename(s.words[0] ?? '')
    const at = /^(ba|z|da|k)?sh$/.test(verb) ? s.words.findIndex(w => /^-[a-zA-Z]*c$/.test(w)) : verb === 'eval' ? 0 : -1
    if (at >= 0 && s.words[at + 1]) nested(verb === 'eval' ? s.words.slice(1).join(' ') : s.words[at + 1]!)
  }
  return all
}

/** The index of the `)` that closes the `(` at `open`. */
function closing(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue }
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return i
  }
  return text.length
}

/** Words that come before the program a command runs. */
const PREFIX = /^(env|sudo|exec|command|nohup|time|nice|xargs|\w+=.*)$/
/**
 * The controls of the plan's screen that no trial of the bundle as it is now has shown. A control may
 * be on the screen only with something to act on, so any app trial of it counts, whichever example it
 * showed and whether it passed. A passing one recorded before trials kept this showed them all.
 */
export function controlsOwed(controls: readonly { label: string }[], trials: readonly RunRecord['trials'][number][], fingerprint: string): string[] {
  const here = trials.filter(t => t.kind === 'app' && t.fingerprint === fingerprint)
  if (here.some(t => t.ok && !t.controls)) return []
  return controls.map(c => c.label).filter(l => !here.some(t => t.controls?.includes(l)))
}

/** Programs that only read what they are given. `find` and `sed` do unless told otherwise (WRITING_FLAGS). */
const READERS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'stat', 'wc', 'file', 'du', 'diff', 'cmp', 'readlink', 'realpath', 'test', '[', 'jq', 'yq', 'less', 'more', 'tree', 'cd', 'pushd', 'popd', 'echo', 'printf', 'pwd', 'basename', 'dirname', 'sort', 'uniq', 'cut', 'sed', 'true', 'which'])
/** The flags that make one of them write, by program: the same letter only reads in another (`grep -i`). */
const IN_PLACE = /^(-i.*|--in-place.*)$/
const WRITING_FLAGS: Record<string, RegExp> = { find: /^(-delete|-exec|-execdir|-ok|-okdir|-fprint\w*|-fls)$/, sed: IN_PLACE, yq: IN_PLACE }

/**
 * Why a shell command is refused for reaching what Apps Agent keeps closed, or undefined when it may run.
 * Refused: `dsh plugin ...` (it installs into a profile with no trial); a command that names a
 * path in Apps Agent's data, or runs from inside it; and a command that names a path in a profile
 * or runs from inside one, unless it only reads.
 */
export function keptShell(command: unknown, cwd: string, kept: Kept, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (typeof command !== 'string' || !command.trim()) return undefined
  let at = cwd
  for (const c of shellCommands(command, env)) {
    const words = c.words.slice(c.words.findIndex(w => !PREFIX.test(w)) < 0 ? c.words.length : c.words.findIndex(w => !PREFIX.test(w)))
    const verb = basename(words[0] ?? '')
    const dsh = words.findIndex(w => basename(w) === 'dsh' || /dsh-desktop-host\/lib\/cli\.js$/.test(w))
    if (dsh >= 0 && words.slice(dsh + 1).includes('plugin')) return `Refused: \`dsh plugin\` changes a profile's plugins directly, with no trial behind the change. ${PROFILE_ROUTE}`
    const reads = READERS.has(verb) && !words.some(w => WRITING_FLAGS[verb]?.test(w))
    // Every word may be a path, alone or after a flag's `=`; a command also acts on the folder it runs in.
    const named = [...words.slice(1).flatMap(w => w.startsWith('-') ? (w.includes('=') ? [w.slice(w.indexOf('=') + 1)] : []) : [w, ...(/^\w+=/.test(w) ? [w.slice(w.indexOf('=') + 1)] : [])]), ...c.words.filter(w => /^\w+=./.test(w)).map(w => w.slice(w.indexOf('=') + 1))]
    const targets: { path: string; write: boolean }[] = [...named.filter(Boolean).map(path => ({ path, write: !reads })), ...c.out.map(path => ({ path, write: true })), ...(verb && verb !== 'cd' ? [{ path: '.', write: !reads }] : [])]
    for (const t of targets) {
      const hit = keptAt(t.path, at, kept)
      if (!hit) continue
      if (hit.kind === 'sealed') return `Refused: this command reaches ${hit.root}, Apps Agent's own data. ${SEALED_ROUTE}`
      if (t.write) return `Refused: this command ${t.path === '.' ? 'runs inside' : `names ${t.path} in`} ${hit.root} and is not one that only reads (${[...READERS].slice(0, 6).join(', ')}, …). Apps Agent's agents may read a profile, not change it. ${PROFILE_ROUTE}`
    }
    if ((verb === 'cd' || verb === 'pushd') && words[1] && !words[1].startsWith('-')) at = resolve(at, expandHome(words[1]))
  }
  return undefined
}

export type TrialKind = 'task' | 'mode' | 'boot' | 'app'

/** A bundle that ships its own MCP server (it answers tools/call) defines tools, as defineTool does. */
const servesMcpTools = (sources: readonly string[]) => sources.some(s => /['"`]tools\/call['"`]/.test(s))

/** Whether a bundle's sources handle what a user does on a screen: a click, typing, a submit. */
const actsOnInput = (sources: readonly string[]) => sources.some(s => /\bon(Click|Submit|Change|Input|KeyDown|KeyUp|Drop)\b|addEventListener\(\s*['"](click|submit|input|change|keydown|drop)/.test(s))

/**
 * Whether a bundle calls the Harness's own model (dsh's `llm` service): its result is then written
 * by a model, and a trial given a canned answer in `settings` never runs the code that sends the
 * input and reads the reply.
 */
export const usesModel = (sources: readonly string[]) => sources.some(s => /\bget\(\s*['"`]llm['"`]\s*\)|\bctx\.llm\b|\binject\b[^\n]*['"`]llm['"`]/.test(s))
/** A trial given no settings of its own: nothing canned, nothing pointed at a stand-in. */
const plainTrial = (t: { settings?: string[] }) => !t.settings?.length

/** Match trial evidence by the complete set of connector folders and revisions. */
function installationEvidence(passing: RunRecord['trials'], dropped: (t: RunRecord['trials'][number]) => string[]) {
  const composition = (t: RunRecord['trials'][number]) => JSON.stringify(
    (t.with ?? []).map(w => [resolve(w.dir), w.fingerprint]).sort((a, b) => a[0].localeCompare(b[0])))
  const selected = passing.findLast(t => !dropped(t).length)
  const key = selected && composition(selected)
  const compatible = (t: RunRecord['trials'][number]) => !selected || composition(t) === key
  return { selected, compatible, matching: passing.filter(compatible) }
}

/**
 * The trial kind that proves a bundle works: "app" when it has a screen the user acts on (a
 * client entry whose source handles clicks, typing or submits: a boot trial shows only that such
 * a screen loads, and a task trial never opens it), "mode" when its patch adds an agent mode,
 * "task" when it defines tools (with defineTool, or an MCP server of its own), otherwise
 * undefined (a UI or configuration-only bundle, which any passing trial, boot included, covers).
 * A boot trial passes for a mode bundle because the bundle defines no tools, so it must not
 * unlock that install.
 */
export async function requiredTrialKind(dir: string): Promise<TrialKind | undefined> {
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8').catch(() => '{}')) as { dsh?: { bundle?: { patch?: unknown }; client?: unknown } }
  const patchPath = typeof pkg.dsh?.bundle?.patch === 'string' ? pkg.dsh.bundle.patch : 'cordis.patch.yml'
  const patch = await readFile(resolve(dir, patchPath), 'utf8').catch(() => '')
  const sources = await bundleSources(dir)
  if (pkg.dsh?.client && actsOnInput(sources)) return 'app'
  if (/['"]?@deepseek-ai\/dsh-agent-preset['"]?/.test(patch)) return 'mode'
  if (declaredToolNames(sources).length || servesMcpTools(sources)) return 'task'
  return undefined
}

export async function installGate(input: {
  tool: string
  args: unknown
  cwd: string
  record: RunRecord | undefined
  fingerprint: (dir: string) => Promise<string>
  /** The trial kind the bundle needs (default: requiredTrialKind). */
  requiredKind?: (dir: string) => Promise<TrialKind | undefined>
  /** The tool names the bundle declares (default: declaredToolNames of its sources). */
  declaredTools?: (dir: string) => Promise<string[]>
  /** Whether a bundle folder is linked and enabled in the running profile. */
  installed?: (dir: string) => Promise<boolean>
  /** Whether a folder never trialled in this session is a library bundle that may be installed as it is (library.ts: proven, unchanged, committed). */
  proven?: (dir: string) => Promise<{ fingerprint: string; approval?: PlanBundle['protectedWrites']; with?: RunRecord['trials'][number]['with'] } | undefined>
  /** Whether the bundle calls the Harness's own model (default: usesModel of its sources). */
  usesModel?: (dir: string) => Promise<boolean>
  /** The verifier is on (the mode row's `verifier: connectors`): a connector of the plan needs a passing verifier run. */
  verifier?: boolean
  /** The evaluator is on (the mode row's `evaluator: apps`): an app of the plan needs a passing evaluator run. */
  evaluator?: boolean
}): Promise<GateDecision> {
  if (input.tool !== 'plugin_manager') return { kind: 'allow' }
  const args = (input.args ?? {}) as { action?: unknown; target?: unknown }
  if (args.action !== 'install_bundle') return { kind: 'allow' }
  if (isOwnPackage(args.target)) return { kind: 'allow' }
  const file = localFile(args.target, input.cwd)
  if (file) return { kind: 'deny', reason: `Install refused: ${file} is a file, not a bundle folder. In Apps Agent a bundle is installed from the folder that passed apps_trial, exactly as it is: pass that folder's path as the target. A packed copy is not tied to any trial.` }
  const bare = bareName(args.target)
  // A published package is the user's to choose: one they named in their own words goes in untrialled.
  const named = await userNamed(args.target, input.record, input.cwd)
  if (bare && named && !localTarget(bare, input.cwd)) return { kind: 'allow' }
  if (bare) {
    const folder = localTarget(bare, input.cwd)
    return { kind: 'deny', reason: folder
      ? `Install refused: "${bare}" is a bare name, which plugin_manager looks up in the public package registry, not in the working directory. Install the folder you built by its path: target "${folder}".`
      : `Install refused: "${bare}" is a bare name with no folder of that name in the working directory, so it would be fetched from the public package registry. In Apps Agent, install the bundle you built from its folder: pass the folder's path (for example "./${bare.replace(/^@[^/]+\//, '').replace(/@.*$/, '')}" or its absolute path). If the user asked for a published package by name, say so to them instead of installing.` }
  }
  const dir = localTarget(args.target, input.cwd)
  if (!dir) {
    const target = String(args.target ?? '').trim()
    if (/^(link:|file:|[.~/])/.test(target)) return { kind: 'deny', reason: `Install refused: ${target} is not a bundle folder (no package.json there). Pass the path of the folder that passed apps_trial.` }
    if (named) return { kind: 'allow' }
    return { kind: 'deny', reason: `Install refused: "${target}" is fetched from outside this machine (a registry, a URL or a git address), so no trial here stands behind it, and ${NOT_NAMED}. In Apps Agent, install the bundle you built from its folder. If the user wants this published package, ask them to name it exactly as it is to be installed, and install it once they have.` }
  }
  if (!input.record) return { kind: 'deny', reason: `Install refused: Apps Agent's install gate could not tell which session this install belongs to, so it has no trials to go by. Nothing was installed. Run apps_trial on ${dir} in this conversation, then install it.` }
  const record = input.record
  if (awaitsAgreement(record.plan)) return { kind: 'deny', reason: `Install refused: ${AWAITING_AGREEMENT}.` }
  const trials = record.trials.filter(t => resolve(t.dir) === dir)
  // Both fresh trials and library proofs require the tested connectors in the current profile.
  async function checkConnectors(connectors: RunRecord['trials'][number]['with']): Promise<GateDecision | undefined> {
    for (const w of connectors ?? []) {
      if ((await input.fingerprint(w.dir)) !== w.fingerprint) return { kind: 'deny', reason: `Install refused: ${dir} passed apps_trial beside ${w.dir} (\`with\`), and that bundle has changed since. The trial showed the two working together as they were then. Trial ${w.dir} again if it needs it, install it, then run apps_trial on ${dir} with it in \`with\` and install.` }
      if (!(await input.installed?.(w.dir).catch(() => false))) return { kind: 'deny', reason: `Install refused: ${dir} passed apps_trial beside ${w.dir} (\`with\`), which is not installed. An app goes in after the connectors it uses: install ${w.dir} first (plugin_manager install_bundle, target = that folder's path), then install ${dir}.` }
    }
    return undefined
  }
  const protectedApp = record.plan?.bundles?.find(b => b.name === basename(dir) && b.protectedWrites?.length)
  if (!trials.length) {
    const proof = await input.proven?.(dir).catch(() => undefined)
    const planned = record.plan?.bundles?.find(b => b.name === basename(dir))
    const needsExamples = record.plan?.examples.some(e => e.owner && (e.owner === planned?.name || planned?.role === 'app'))
    if (proof && !needsExamples) {
      if (protectedApp && JSON.stringify(protectedApp.protectedWrites) !== JSON.stringify(proof.approval)) return { kind: 'deny', reason: 'Install refused: the library proof lacks the required write authorization checks. Run apps_trial again.' }
      const dependencyFailure = await checkConnectors(proof.with)
      if (dependencyFailure) return dependencyFailure
      if (await input.fingerprint(dir) !== proof.fingerprint) return { kind: 'deny', reason: 'The bundle changed while checking its library evidence. Run apps_trial again.' }
      return { kind: 'allow', fingerprint: proof.fingerprint }
    }
  }
  const current = await input.fingerprint(dir)
  const unhashed = fingerprintProblem(current)
  if (unhashed) return { kind: 'deny', reason: `Install refused: ${dir} cannot be tied to a trial, because it has no fingerprint: ${unhashed}. Fix that, run apps_trial on it, then install it.` }
  // A folder once trialled as a mode or a task stays one: an agent that cannot get a mode
  // trial to pass must not strip the bundle until a boot trial passes.
  const tried = trials.find(t => t.kind === 'mode' || t.kind === 'task')?.kind as TrialKind | undefined
  // A folder whose screen was once tried stays an app: a screen that fails must not be installed on a trial that never opened it.
  const screened = trials.some(t => t.kind === 'app')
  const need = screened ? 'app' : (await (input.requiredKind ?? requiredTrialKind)(dir)) ?? tried
  // An app trial does all a mode trial does, and runs a task where a task trial would, so it fits either need.
  const fits = (t: { kind?: string }) => !need || t.kind === need || t.kind === 'app'
  // A passing trial must ask at least what earlier trials of the folder asked (evidence.ts, droppedChecks).
  const textAsked = trials.filter(t => t.expectText)
  const dropped = (t: RunRecord['trials'][number]) => droppedChecks(t, trials)
  const droppedFor = (t: RunRecord['trials'][number]) => droppedChecks(t, trials, true)
  const passing = trials.filter(t => t.ok && t.fingerprint === current && fits(t))
  if (protectedApp && !passing.some(t => hasApproval(protectedApp, t))) return { kind: 'deny', reason: 'Install refused: the current bundle needs passing host authorization checks on its approved operations. Run apps_trial again.' }
  // With the verifier on, a connector of the agreed plan goes in only on checks its builder did not write (verifier.ts).
  // A verifier run is a task trial whatever kind the folder needs: a connector with a form for its
  // key needs an app trial of its builder's as well, and that trial is asked for below.
  if (input.verifier && (record.plan?.bundles ?? []).some(b => b.role === 'connector' && b.build && b.name === basename(dir)) && !trials.some(t => t.ok && t.fingerprint === current && t.verifier && (!record.plan?.examples.some(e => e.owner) || t.verifier.plan === (record.plan.changedAt ?? record.plan.at)))) {
    return { kind: 'deny', reason: `Install refused: ${dir} is a connector of the plan, and in this Harness a connector is installed only once the verifier's checks pass on it as it is now${trials.some(t => t.verifier && t.fingerprint === current) ? ' (its last verifier run failed)' : trials.some(t => t.verifier) ? ' (it has changed since its last verifier run)' : ''}. Run apps_trial with \`verifier: true\` and the connector's address and credential settings set to "$VERIFIER_URL" and "$VERIFIER_KEY", fix what it reports, then install.` }
  }
  const { selected, compatible, matching } = installationEvidence(protectedApp ? passing.filter(t => hasApproval(protectedApp, t)) : passing, dropped)
  // With the evaluator on, an app of the agreed plan goes in only on screen journeys its builder did not write (evaluator.ts).
  // The journeys are written from the plan and its screen contract, so the run is held to both (evaluator.ts, planKey).
  const app = (record.plan?.bundles ?? []).find(b => b.role === 'app' && b.build && b.name === basename(dir))
  if (input.evaluator && app && !matching.some(t => t.evaluator && evaluatedPlan(t, planForBundle(record.plan!, app.name), app.screen))) {
    return { kind: 'deny', reason: `Install refused: ${dir} is an app of the plan, and in this Harness an app is installed only once the evaluator's journeys pass on its screen as it is now${passing.some(t => t.evaluator && !compatible(t)) && !matching.some(t => t.evaluator) ? ' (the connectors changed since evaluation)' : matching.some(t => t.evaluator) ? ' (the plan\'s summary, examples or screen changed after its last passing evaluator run, so that run was of another plan)' : trials.some(t => t.evaluator && t.fingerprint === current) ? ' (its last evaluator run failed)' : trials.some(t => t.evaluator) ? ' (the folder has changed since its last evaluator run)' : ''}. Run apps_trial with \`evaluator: true\` for it, and make the screen do what the plan says.` }
  }
  if (selected) {
    // Every tool the bundle declares must have returned a result in a passing trial of the
    // bundle as it is: a trial of one tool does not show the others work. A bundle with only boot
    // trials defines no tools and is not asked.
    // A bundle that needs a mode trial and also defines tools is held to it too: a mode trial with
    // no task opens a session and calls no tool, and noted none.
    // Where the folder needs an app trial, for its screen or its key's form, a task trial of it shows
    // its tools as well. A bundle that adds a mode does not load in one, so none of it passes.
    const ran = need === 'app' && !protectedApp ? trials.filter(t => t.ok && t.fingerprint === current && (fits(t) || t.kind === 'task') && compatible(t)) : matching
    const noted = ran.filter(t => t.toolsReturned)
    if (noted.length || matching.some(t => t.kind === 'task') || need === 'mode' || need === 'app' || matching.some(t => t.kind === 'app')) {
      const declared = await (input.declaredTools ?? (async d => declaredToolNames(await bundleSources(d))))(dir)
      const shown = new Set(noted.flatMap(t => t.toolsReturned ?? []))
      const unshown = declared.filter(n => ![...shown].some(s => isTool(s, n)))
      if (unshown.length) return { kind: 'deny', reason: `Install refused: ${dir} has ${declared.length} tools, and ${unshown.length === 1 ? 'one has' : `${unshown.length} have`} not returned a result in a passing trial of the bundle as it is now: ${unshown.join(', ')}. A trial of one tool does not show the others work. Run apps_trial${need === 'mode' || need === 'app' ? ` kind "${need}" (it calls no tool unless it is given a task)` : ''} with a task that makes the model call ${unshown.length === 1 ? 'it' : 'each of them'} (one task may use several tools; or one trial per tool), with input that takes the tool through its main path (for a tool that lists, enough data for a second page; for a tool that writes, a write that is then read back), fix what it reports, then install. After any edit, every tool has to be shown again.` }
      // In a bundle with several tools, one tool's answer check does not stand in for another's.
      const unread = declared.filter(n => textAsked.some(t => t.expectTool && isTool(t.expectTool, n))
        && !noted.some(t => t.expectText && (t.toolsReturned ?? []).some(s => isTool(s, n))))
      if (unread.length) return { kind: 'deny', reason: `Install refused: ${dir} passed apps_trial only after the trial stopped checking expect_text (a value the tool must return) for ${unread.join(', ')}, which earlier trials of it checked. Run apps_trial with expect_text set to a value ${unread.length === 1 ? 'that tool returns' : 'those tools return'}, fix the bundle until it passes, then install. If the user's request really does not need that, say so to the user instead of installing.` }
    }
    const dependencyFailure = await checkConnectors(selected.with)
    if (app && record.plan?.examples.some(e => e.owner)) {
      const untested = missingConnectors(record.plan, selected)
      if (untested.length) return { kind: 'deny', reason: `Install refused: run apps_trial on ${dir} with the planned connectors in \`with\`: ${untested.join(', ')}.` }
    }
    if (dependencyFailure) return dependencyFailure
    // A bundle whose result the Harness's model writes goes in only once a passing trial ran with
    // no settings: the one kind of trial in which its own call to the model runs.
    if (!matching.some(plainTrial) && await (input.usesModel ?? (async d => usesModel(await bundleSources(d))))(dir)) return { kind: 'deny', reason: `Install refused: ${dir} calls the Harness's own model (the llm service), and every passing trial of it as it is now was given \`settings\` (${[...new Set(passing.flatMap(t => t.settings ?? []))].join(', ')}). A canned answer or a stand-in skips the code that sends the input to the model and reads its reply, and that code is the app. Run apps_trial once with no \`settings\`, on a real sample (a photograph, a recording: not one drawn by code), expecting only what your code guarantees whatever the model says (a count is shown, the file is written), and fix what it reports. If no model in this Harness takes the input, do not install: tell the user which model is needed.` }
    // The acceptance examples the user approved (apps_plan). A folder keeps every example a trial of
    // it was given to show; and an app (a screen or a mode) goes in only when each example of the
    // plan was shown by a passing trial, of it or of a bundle that has not changed since.
    const plan = record.plan
    if (plan?.examples.length) {
      const text = (ids: string[]) => ids.map(id => { const e = plan.examples.find(x => x.id === id)!; return `${id}${e.owner ? ` [${e.owner}]` : ''} (${e.input.slice(0, 80)} → ${e.expect.slice(0, 80)})` }).join('; ')
      const bundle = plan.bundles?.find(b => b.name === basename(dir))
      const scoped = plan.examples.some(e => e.owner)
      const own = planForBundle(plan, basename(dir)).examples
      const known = new Set(own.map(e => e.id))
      // An example is shown by any passing trial of the folder as it is now, whatever its kind: an
      // app's tool example may be shown by a task trial, as the checklist counts it (plan.ts,
      // shownExamples).
      const shownHere = new Set(trials.filter(t => t.ok && t.fingerprint === current && compatible(t) && !droppedFor(t).length).flatMap(t => t.examples ?? []))
      const lost = [...new Set(trials.flatMap(t => t.examples ?? []))].filter(id => known.has(id) && !shownHere.has(id))
      if (lost.length) {
        // An example a trial of the folder as it is did pass, with a check left out: say which check, since "no passing trial" would be untrue.
        const short = lost.flatMap(id => { const t = trials.filter(x => x.ok && x.fingerprint === current && x.examples?.includes(id)).at(-1); return t ? [`${id}: its passing trial left out ${droppedFor(t).join(', ')}, which earlier trials of this folder asked`] : [] })
        const never = lost.filter(id => !short.some(x => x.startsWith(`${id}:`)))
        return { kind: 'deny', reason: `Install refused: ${[
          ...(never.length ? [`earlier trials of ${dir} were given acceptance examples that no passing trial of it as it is now shows: ${text(never)}. Run apps_trial with \`examples\` naming ${never.length === 1 ? 'it' : 'each'}, on a task or screen steps that do what the example says, and fix the bundle until it passes`] : []),
          ...(short.length ? [`${never.length ? 'and ' : ''}a passing trial of ${dir} does not count for ${short.length === 1 ? 'an example' : 'examples'} it was given, because it asked less than earlier trials did. ${short.join('; ')}. Run that trial again with what it left out put back`] : []),
        ].join('. ')}. Then install.` }
      }
      if (scoped || need === 'app' || need === 'mode') {
        const final = bundle?.role === 'app' || (!scoped && (need === 'app' || need === 'mode'))
        const required = !final ? own : !scoped ? plan.examples : plan.examples.filter(e => e.owner === bundle?.name || plan.bundles?.some(b => b.name === e.owner && b.role === 'connector'))
        const evidence = record.trials.filter(t => {
          if (resolve(t.dir) === dir) return compatible(t)
          if (!scoped || !final) return true
          return selected.with?.some(w => resolve(w.dir) === resolve(t.dir) && w.fingerprint === t.fingerprint)
        })
        const shown = await shownExamples(evidence, input.fingerprint, plan)
        const owed = required.filter(e => !shown.has(e.id) || (e.owner === basename(dir) && !shownHere.has(e.id))).map(e => e.id)
        if (owed.length) return { kind: 'deny', reason: `Install refused: the plan the user approved has ${required.length} acceptance examples, and ${owed.length === 1 ? 'one has' : `${owed.length} have`} not been shown by a passing trial: ${text(owed)}. For each, run apps_trial with \`examples\` naming it, on a task or screen steps that do the example's input and an expect_text or a final "expect" step that only its result gives. If an example no longer applies, ask the user, then record the plan again with apps_plan (replace: true).` }
        const unseen = controlsOwed((plan.bundles ?? []).find(b => b.build && b.name === basename(dir))?.screen?.controls ?? [], trials.filter(compatible), current)
        if (need === 'app' && unseen.length) return { kind: 'deny', reason: `Install refused: the screen the user agreed to has ${unseen.map(l => `"${l}"`).join(', ')}, and no trial of ${dir} as it is now has shown ${unseen.length === 1 ? 'it' : 'them'}. Run apps_trial kind "app" on an example in which ${unseen.length === 1 ? 'it is' : 'they are'} on the screen (a row's button needs a row, a retry needs a failure), and add ${unseen.length === 1 ? 'the control' : 'the controls'} if the screen lacks ${unseen.length === 1 ? 'it' : 'them'}.` }
      }
    }
    return { kind: 'allow', fingerprint: current }
  }
  if (passing.length) {
    const lost = dropped(passing.at(-1)!)
    return { kind: 'deny', reason: `Install refused: ${dir} passed apps_trial only after the trial stopped checking ${lost.join(', ')}, which earlier trials of it checked. Put them back in the trial, fix the bundle until it passes with them, then install. If the user's request really does not need them, say so to the user instead of installing.` }
  }
  const last = trials.at(-1)
  const why = !trials.length ? 'it has not been trialled'
    : trials.some(t => t.ok && t.fingerprint === current) ? `it ${need === 'app' ? 'has a screen the user acts on (or its screen was tried in this session)' : need === 'mode' ? 'adds an agent mode (or was trialled as one in this session)' : 'defines tools (or was trialled as a task in this session)'}, so it needs a passing trial of kind "${need}", and none has passed`
    : trials.some(t => t.ok) ? 'it changed after its last passing trial'
    : `its last trial${last?.kind ? ` (kind ${last.kind})` : ''} did not pass`
  return { kind: 'deny', reason: `Install refused: ${dir} ${why}. In Apps Agent a bundle is installed only after apps_trial${need ? ` kind "${need}"` : ''} passes on it as it is now. Fix what the trial reports, run apps_trial again, then install.` }
}
