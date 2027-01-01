/**
 * apps_check: static checks on a bundle directory before it is trialled or installed.
 * Each check reports ok/failed with a one-line fix, so a model can act on the result
 * without reading dsh documentation.
 */
import { readFile, readdir, stat, access } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { builtinModules } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { parse } from 'yaml'
import { dshRange, findPackageManager, satisfies, toolEnv } from './runtime.js'
import { flatIcon, iconProblems, iconWith } from './icon.js'
import { isIntegrationPackage } from './integrations.js'
import { requiredLists as findRequiredLists, withoutComments, localAddressesInPatch, runsToolsDirectly, RUNS_TOOLS_DIRECTLY, sendsUnlabelledJson, UNLABELLED_JSON, unawaitedAsync, UNAWAITED_ASYNC, isScreenSource, screenFindings, SCREEN_WARNINGS, SCREEN_FIXES, type ScreenFinding } from './lint.js'

export interface Check {
  name: string
  ok: boolean
  detail?: string
  fix?: string
  /** A passed check with something to look at: shown, and does not fail the check. */
  warn?: string
}

export interface CheckResult {
  ok: boolean
  dir: string
  package?: string
  checks: Check[]
}

const exists = (p: string) => access(p).then(() => true, () => false)
/** dsh's Loader `!!js` expressions, read as `{ __jsExpr }`. */
export const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: (s: string) => ({ __jsExpr: s }) }
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage'])

/** Files in a bundle's folder that are not part of the bundle: a process id file anywhere, and a stand-in for a service at its top. */
export async function strayFiles(dir: string, limit = 2000): Promise<string[]> {
  const out: string[] = []
  let seen = 0
  const walk = async (d: string) => {
    for (const entry of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (seen++ >= limit) return
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) await walk(join(d, entry.name)) }
      else if (/\.pid$/i.test(entry.name) || (d === dir && /^(stand-?in|mock-?server|fake-?server)([-_.].*)?\.(m?js|cjs|ts|py|json)$/i.test(entry.name))) out.push(relative(dir, join(d, entry.name)))
    }
  }
  await walk(dir)
  return out.sort()
}

/** JS/MJS files of the bundle (not its dependencies), up to a bound. */
async function sourceFiles(dir: string, limit = 400): Promise<string[]> {
  const out: string[] = []
  const walk = async (d: string) => {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      if (out.length >= limit) return
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) await walk(join(d, entry.name)) }
      else if (/\.(m?js)$/.test(entry.name)) out.push(join(d, entry.name))
    }
  }
  await walk(dir)
  return out
}

/**
 * Run a command with a deadline; resolves with exit code and combined output (bounded).
 * With `settle`, the command is expected to exit soon after its output matches `settle.when`:
 * if it is still running `settle.graceMs` later it is stopped and `lingered` is true.
 */
export function run(command: string, args: string[], options: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal; settle?: { when: RegExp; graceMs: number } }): Promise<{ code: number | null; output: string; timedOut: boolean; lingered: boolean; finalAt?: number; exitAt?: number }> {
  return new Promise(resolvePromise => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let timedOut = false
    let lingered = false
    let finalAt: number | undefined
    let grace: NodeJS.Timeout | undefined
    let tail = ''
    const take = (b: Buffer) => { if (output.length < 200_000) output += b.toString() }
    const kill = () => { if (child.exitCode === null) child.kill('SIGTERM') }
    // Looked for in stdout only, across chunk borders, and past the bound on the kept output.
    const watch = (b: Buffer) => {
      if (!options.settle || grace) return
      tail = (tail + b.toString()).slice(-4_000)
      if (!options.settle.when.test(tail)) return
      finalAt = Date.now()
      grace = setTimeout(() => { lingered = true; kill(); setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL') }, 2_000).unref() }, options.settle.graceMs)
    }
    child.stdout.on('data', b => { take(b); watch(b) })
    child.stderr.on('data', take)
    const timer = setTimeout(() => { timedOut = true; kill() }, options.timeoutMs)
    options.signal?.addEventListener('abort', kill, { once: true })
    child.on('error', error => { output += String(error); })
    child.on('close', code => { clearTimeout(timer); clearTimeout(grace); options.signal?.removeEventListener('abort', kill); resolvePromise({ code, output, timedOut, lingered, ...(finalAt ? { finalAt, exitAt: Date.now() } : {}) }) })
  })
}

const TEST_FILE = /(^|\/)(test|tests|__tests__)\//

/** Bare `@deepseek-ai/*` (and other bare) imports in a JS file. */
export function bareImports(source: string): string[] {
  const found = new Set<string>()
  for (const m of withoutComments(source).matchAll(/(?:import\s[^'"]*?from\s*|import\s*\(\s*|export\s[^'"]*?from\s*|require\s*\(\s*)['"]([^'"./][^'"]*)['"]/g)) {
    const spec = m[1]!
    if (spec.startsWith('node:')) continue
    const parts = spec.split('/')
    found.add(spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!)
  }
  return [...found]
}

/** Whether a source file reads the process's working directory (process.cwd() or cwd from node:process). */
export function usesProcessCwd(text: string): boolean {
  const source = withoutComments(text)
  if (/\bprocess\.cwd\s*\(/.test(source)) return true
  const named = source.match(/import\s*\{([^}]*)\}\s*from\s*['"](?:node:)?process['"]/)
  if (!named) return false
  const local = named[1]!.split(',').map(s => s.trim()).map(s => s.match(/^cwd(?:\s+as\s+(\w+))?$/)).find(Boolean)
  return Boolean(local) && new RegExp(`\\b${local![1] ?? 'cwd'}\\s*\\(`).test(source.replace(named[0], ''))
}

/** The lines of a failed test run that say what failed, then its last lines (bounded). */
export function testFailure(output: string): string {
  const lines = output.split('\n').map(l => l.trimEnd()).filter(l => l.trim())
  const marker = /not ok|✖|FAIL|Error|error:|expected|actual|AssertionError|Cannot find|SyntaxError|TypeError|ReferenceError|at .*:\d+:\d+/
  const picked: string[] = []
  for (const l of lines) { if (marker.test(l) && !picked.includes(l)) picked.push(l); if (picked.length >= 20) break }
  const tail = lines.slice(-8).filter(l => !picked.includes(l))
  return [...picked, ...(tail.length ? ['...', ...tail] : [])].join('\n').slice(0, 3000) || 'the test script failed with no output'
}

/** A one-line summary of a passing test run. */
function testSummary(output: string): string {
  const pass = output.match(/(?:ℹ|#) pass (\d+)/)?.[1]
  return pass ? `${pass} passed` : output.trim().split('\n').slice(-1)[0]?.slice(0, 200) ?? 'passed'
}

const NODE_BUILTINS = new Set(builtinModules)

export interface CheckOptions {
  /** The running dsh version, to test engines.dsh. */
  dshVersion?: string
  /** Run the package's `test` script (default true). */
  runTests?: boolean
  testTimeoutMs?: number
  signal?: AbortSignal
}

export async function checkBundle(dirInput: string, options: CheckOptions = {}): Promise<CheckResult> {
  const dir = resolve(dirInput)
  const checks: Check[] = []
  const add = (name: string, ok: boolean, detail?: string, fix?: string) => { checks.push({ name, ok, ...(detail ? { detail } : {}), ...(!ok && fix ? { fix } : {}) }) }
  const done = (pkgName?: string): CheckResult => ({ ok: checks.every(c => c.ok), dir, ...(pkgName ? { package: pkgName } : {}), checks })

  if (!(await stat(dir).then(s => s.isDirectory(), () => false))) {
    add('bundle directory', false, `${dir} is not a directory`, 'pass the absolute path of the bundle folder (the one holding package.json)')
    return done()
  }

  // package.json
  let pkg: Record<string, any>
  try {
    pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  } catch (error) {
    add('package.json', false, String((error as Error).message), 'create package.json with name, version, "type": "module" and dsh.bundle.patch')
    return done()
  }
  const problems: string[] = []
  if (typeof pkg.name !== 'string' || !pkg.name) problems.push('no name')
  if (typeof pkg.version !== 'string') problems.push('no version')
  if (pkg.type !== 'module') problems.push('"type" is not "module"')
  add('package.json', problems.length === 0, problems.join('; ') || `${pkg.name}@${pkg.version}`, 'set name, version and "type": "module"')

  // bundle patch
  const patchRel = pkg.dsh?.bundle?.patch
  if (typeof patchRel !== 'string') {
    add('bundle patch declared', false, 'package.json has no dsh.bundle.patch', 'add "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }')
  } else {
    let patch: unknown
    try {
      patch = parse(await readFile(join(dir, patchRel), 'utf8'), { customTags: [JS_TAG] })
    } catch (error) {
      add('bundle patch', false, `${patchRel}: ${(error as Error).message}`, 'fix the YAML; the file is a top-level list of patches')
    }
    if (patch !== undefined) {
      const rowProblems: string[] = []
      if (!Array.isArray(patch)) rowProblems.push('not a top-level YAML list')
      else {
        patch.forEach((p, i) => {
          if (!p || typeof p !== 'object') { rowProblems.push(`patch ${i + 1} is not a mapping`); return }
          const insert = (p as { insert?: unknown }).insert
          if (insert === undefined && !(p as { id?: unknown }).id) rowProblems.push(`patch ${i + 1} has neither insert nor id`)
          if (insert !== undefined) {
            if (!Array.isArray(insert)) rowProblems.push(`patch ${i + 1}: insert is not a list`)
            else insert.forEach((row: any, j: number) => {
              if (!row?.id) rowProblems.push(`patch ${i + 1} row ${j + 1} has no id`)
              if (!row?.name) rowProblems.push(`patch ${i + 1} row ${row?.id ?? j + 1} has no name (the plugin package)`)
            })
          }
        })
      }
      add('bundle patch', rowProblems.length === 0, rowProblems.join('; ') || patchRel, 'each patch is `- insert: [ { id, name, config? } ]` or `- id: <existing row>` with the fields to change')
      // A stand-in's address left in the patch makes the delivered plugin call nothing real.
      const local = localAddressesInPatch(patch)
      if (local.length) add('no local address in the bundle patch', false, `${patchRel} sets ${local.slice(0, 5).join('; ')}`, 'take the address out of the bundle\'s patch: the delivered plugin must reach the real service. To trial against a local stand-in, pass its address in apps_trial\'s `settings`, which apply to the trial only. If the service really runs on the user\'s own machine, make the address the setting\'s default in the code instead')
    }
  }

  // engines.dsh
  const range = pkg.engines?.dsh
  if (typeof range !== 'string') add('engines.dsh', false, 'no engines.dsh range', `add "engines": { "dsh": "${dshRange(options.dshVersion ?? '0.2.2-rc.3')}" }`)
  else if (options.dshVersion) add('engines.dsh', satisfies(options.dshVersion, range), `${range}; running dsh ${options.dshVersion}`, `widen engines.dsh to include ${options.dshVersion}`)
  else add('engines.dsh', true, `${range} (running dsh version unknown)`)

  // entry files exist
  const entries = new Set<string>()
  if (typeof pkg.main === 'string') entries.add(pkg.main)
  const collect = (v: unknown) => { if (typeof v === 'string') entries.add(v); else if (v && typeof v === 'object') Object.values(v).forEach(collect) }
  collect(pkg.exports)
  const missing: string[] = []
  for (const e of entries) if (!e.includes('*') && !(await exists(join(dir, e)))) missing.push(e)
  add('entry files', missing.length === 0, missing.length ? `missing: ${missing.join(', ')}` : `${entries.size} found`, 'build the package (npm run build) or fix main/exports')

  // display metadata (Plugins page): title, description, icon, exported resources
  const TEMPLATE_COPY = /Composer decoration|blue circle|Demo MCP connection|Replace with what this (plugin|server|connector) really does|api\.example\.com/i
  let locale: { meta?: { title?: string; description?: string } } | undefined
  try { locale = JSON.parse(await readFile(join(dir, 'locale', 'en.json'), 'utf8')) } catch { locale = undefined }
  const display: string[] = []
  if (!locale?.meta?.title?.trim()) display.push('locale/en.json has no meta.title')
  if (!locale?.meta?.description?.trim()) display.push('locale/en.json has no meta.description')
  if (locale && TEMPLATE_COPY.test(JSON.stringify(locale))) display.push('locale/en.json still holds template text')
  const exported = JSON.stringify(pkg.exports ?? {})
  if (!exported.includes('./locale/*.json')) display.push('exports has no "./locale/*.json"')
  if (!exported.includes('"./icon"')) display.push('exports has no "./icon"')
  const iconPath = typeof pkg.exports?.['./icon'] === 'string' ? pkg.exports['./icon'] : './icon.svg'
  const icon = await readFile(join(dir, iconPath), 'utf8').catch(() => '')
  if (!icon) display.push(`no icon at ${iconPath}`)
  else if (iconPath.endsWith('.svg') && !/<svg[\s>]/.test(icon)) display.push(`${iconPath} is not an SVG image`)
  // An app's icon is on its tile on the Apps page: one glyph in the ink every app shares.
  const clientRel = typeof pkg.exports?.['./client'] === 'string' ? pkg.exports['./client'] : './client.js'
  const client = await readFile(join(dir, clientRel), 'utf8').catch(() => '')
  if (icon && iconPath.endsWith('.svg') && /['"`]dsh-apps\.apps['"`]/.test(client)) {
    const faults = iconProblems(icon)
    if (!faults.length && !client.replace(/\\(["'])/g, '$1').includes(flatIcon(icon))) faults.push(`\`App.app.icon\` in ${clientRel} is not the same drawing as ${iconPath}`)
    add('an icon of the family', faults.length === 0, faults.slice(0, 6).join('; ') || 'one glyph in the shared ink',
      'an app\'s icon is this frame, unchanged, with one glyph where GLYPH is: `' + flatIcon(iconWith('GLYPH')) + '`. The glyph is a glyph that ships (the playbook\'s guides/look.md, *The app\'s icon*, lists them; `apps_scaffold` takes its name as `icon`) or your own, drawn on the 24 by 24 grid from at most 8 simple shapes, in the pen\'s ink and nothing else. Write the same drawing, on one line, as `App.app.icon` in the screen')
  }
  add('display metadata', display.length === 0, display.join('; ') || `${locale?.meta?.title}`, 'write a real meta.title and meta.description in locale/en.json, export "./locale/*.json" and "./icon", and ship an original icon')

  // tool descriptions in source that still read as the template
  const files = await sourceFiles(dir)
  const text = new Map(await Promise.all(files.map(async f => [f, await readFile(f, 'utf8')] as const)))
  // A test may call any address it likes: what ships is what must not read as the template.
  if ([...text].some(([f, s]) => !TEST_FILE.test(relative(dir, f)) && TEMPLATE_COPY.test(s))) add('template text replaced', false, 'a source file still holds the template example text', 'replace the example tool (name, description, parameters, execute) with the real one')

  // JS syntax and imports
  const syntaxErrors: string[] = []
  const unresolved = new Map<string, string>()
  const declared = new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }))
  for (const file of files) {
    const r = await run(process.execPath, ['--check', file], { cwd: dir, timeoutMs: 20_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    if (r.code !== 0) syntaxErrors.push(`${relative(dir, file)}: ${r.output.split('\n').find(l => /Error/.test(l)) ?? r.output.slice(0, 200)}`)
    const source = text.get(file)!
    // Client modules are factories the web page loads; it provides their `require` (react, cordis, ...).
    if (isScreenSource(source)) continue
    for (const spec of bareImports(source)) {
      if (NODE_BUILTINS.has(spec) || spec === pkg.name) continue
      if (!(await exists(join(dir, 'node_modules', spec, 'package.json')))) unresolved.set(spec, relative(dir, file))
    }
  }
  // Activepieces and n8n are read for research and never run: a bundle that depends on one of their packages
  // runs code no trial of this bundle wrote or broke, under licenses the library does not carry (integrations.ts).
  const borrowed = [...new Set([...declared, ...files.filter(f => !isScreenSource(text.get(f)!)).flatMap(f => bareImports(text.get(f)!))].filter(isIntegrationPackage))].sort()
  if (borrowed.length) add('no integration packages', false, borrowed.join(', '),
    `remove ${borrowed.join(', ')} from package.json and the source, and write the calls yourself: Activepieces' and n8n's code is read for research (apps_integrations) and never run or copied into a bundle`)
  // A bundle holds only what ships. A stand-in for the service, or the process id of one, written
  // into the bundle is installed and committed with it, and a file added after a trial changes the
  // folder's fingerprint, so a `proven` entry naming the old one can no longer be reused.
  const strays = await strayFiles(dir)
  if (strays.length) add('only the bundle in its folder', false, strays.slice(0, 8).join(', '),
    'move these out of the bundle: a stand-in goes beside the bundle\'s folder, never in it (`../<name>.stand-in.mjs`), and a process id file in the working directory or a temporary folder. Then start the stand-in from where it now is')
  add('JavaScript syntax', syntaxErrors.length === 0, syntaxErrors.slice(0, 5).join('; ') || `${files.length} files`, 'fix the reported line')

  // The session's workspace: in Desktop and the web app the host process does not run in the
  // user's workspace, so process.cwd() points somewhere else. A headless trial cannot show this
  // (there both are the same folder), so it is checked here.
  const cwdUsers: string[] = []
  // dsh's parameter DSL is not JSON Schema: a list of required names makes the plugin fail to load.
  const requiredLists: string[] = []
  // A screen that would look foreign in dsh, or break in it (the guide's *Look* and *Don't*).
  const screen = new Map<ScreenFinding['rule'], string[]>()
  for (const file of files) {
    const rel = relative(dir, file)
    if (TEST_FILE.test(rel)) continue
    const source = text.get(file)!
    if (usesProcessCwd(source)) cwdUsers.push(rel)
    if (/defineTool\s*\(/.test(source)) for (const r of findRequiredLists(source)) requiredLists.push(`${rel} line ${r.line}${r.names.length ? ` (${r.names.join(', ')})` : ''}`)
    if (isScreenSource(source)) for (const f of screenFindings(source)) screen.set(f.rule, [...(screen.get(f.rule) ?? []), `${rel} line ${f.line}`])
  }
  if (requiredLists.length) add('tool parameters', false, `required: [...] in ${requiredLists.join(', ')}`,
    'defineTool parameters and output schemas are dsh\'s own schema form, not JSON Schema, and it has no `required` list: dsh refuses to load the plugin ("required must be true when present"). Delete each list named above and mark the parameter itself. Before: `parameters: { type: \'object\', properties: { owner: { type: \'string\' } }, required: [\'owner\'] }`. After: `parameters: { owner: { type: \'string\', required: true, description: \'…\' } }`. An optional parameter has no `required` at all. Inside an output schema, delete the list and add nothing')
  // What still works in dsh is a warning (SCREEN_WARNINGS); the others are refused.
  const places = (at: string[]) => `${at.slice(0, 6).join(', ')}${at.length > 6 ? ` and ${at.length - 6} more` : ''}`
  const sized = screen.get('font size')
  screen.delete('font size')
  const craft = SCREEN_WARNINGS.filter(rule => screen.has(rule)).map(rule => [rule, screen.get(rule)!] as const)
  for (const [rule] of craft) screen.delete(rule)
  if (screen.size) add('the screen keeps to dsh\'s look', false,
    [...screen].map(([rule, at]) => `${rule}: ${places(at)}`).join('; '),
    [...screen.keys()].map(rule => `${rule}: ${SCREEN_FIXES[rule]}`).join('. '))
  if (craft.length) checks.push({ name: 'the screen reads as a page of the Harness', ok: true, detail: craft.map(([rule, at]) => `${rule}: ${places(at)}`).join('; '), warn: craft.map(([rule]) => `${rule}: ${SCREEN_FIXES[rule]}`).join('. ') })
  if (sized) checks.push({ name: 'text size', ok: true, detail: `a font size in px: ${places(sized)}`, warn: SCREEN_FIXES['font size'] })
  // A JSON body with no content type: a warning, since some services accept it.
  const own: string[] = []
  const promises: string[] = []
  for (const file of files) {
    const rel = relative(dir, file)
    if (/(^|\/)(test|tests|__tests__|docs)\/|\.(test|spec)\./.test(rel)) continue
    const source = text.get(file)!
    own.push(source)
    for (const f of unawaitedAsync(source)) promises.push(`${f.name} at ${rel} line ${f.line}`)
  }
  if (sendsUnlabelledJson(own)) checks.push({ name: 'request bodies', ok: true, detail: 'a JSON body is sent and no content type is named', warn: UNLABELLED_JSON })
  if (promises.length) checks.push({ name: 'awaited calls', ok: true, detail: `a promise where a value belongs: ${promises.slice(0, 6).join(', ')}${promises.length > 6 ? ` and ${promises.length - 6} more` : ''}`, warn: UNAWAITED_ASYNC(promises.slice(0, 6).join(', ')) })
  if (runsToolsDirectly(own)) checks.push({ name: 'other plugins', ok: true, detail: 'a tool is looked up in dsh\'s tool registry and run by this bundle', warn: RUNS_TOOLS_DIRECTLY })
  add('workspace folder', cwdUsers.length === 0, cwdUsers.length ? `process.cwd() in ${cwdUsers.join(', ')}` : 'no process.cwd()',
    'process.cwd() is the host\'s folder, not the user\'s workspace (they differ in Desktop). In execute(args, exec), get the workspace with `await ctx.get(\'workingDirectory\').ensure(exec.agent, exec.signal)` and resolve paths against it')
  if (unresolved.size === 0) add('imports resolve', true, 'every bare import is installed in the bundle')
  else {
    const list = [...unresolved].map(([s, f]) => `${s} (${f})`).join(', ')
    const undeclared = [...unresolved.keys()].filter(s => !declared.has(s))
    add('imports resolve', false, `not installed in the bundle: ${list}`,
      `${undeclared.length ? `add ${undeclared.join(', ')} to dependencies${options.dshVersion ? ` (for @deepseek-ai/* use exactly ${options.dshVersion})` : ''}, then ` : ''}run npm install in ${dir}. A plugin outside dsh cannot import dsh's own copies.`)
  }

  // the package's own tests
  if (options.runTests !== false && typeof pkg.scripts?.test === 'string') {
    const pm = findPackageManager()
    const r = pm
      ? await run(pm.command, [...pm.args, 'test'], { cwd: dir, timeoutMs: options.testTimeoutMs ?? 180_000, signal: options.signal, env: toolEnv(pm) })
      : { code: 1, output: 'no npm or pnpm found', timedOut: false, lingered: false }
    add('package tests', r.code === 0, r.timedOut ? 'timed out' : r.code === 0 ? testSummary(r.output) : testFailure(r.output), 'fix what the test output above shows, then check again')
  } else if (options.runTests !== false) {
    add('package tests', true, 'no test script (consider adding one)')
  }

  return done(pkg.name)
}

