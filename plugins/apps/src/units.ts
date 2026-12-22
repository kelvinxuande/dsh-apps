/**
 * Call an installed bundle's tools directly, with no model: the benchmark's unit-test check
 * (the Tool-Genesis suite, bench/tasks-tool-genesis.yml).
 *
 * A throwaway web profile gets the bundle plus a small helper plugin. Once the named tools
 * are registered, the helper sends each call through dsh's own tool service
 * (`ctx.tools.execute`), the path a model's calls take: arguments are validated against the
 * tool's parameters, and the value against its output schema. Each call gets its own
 * outcome: the value, the content text, or the error code.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { run } from './check.js'
import { startWebProfile } from './web.js'

export interface UnitCall { tool: string; arguments: Record<string, unknown> }

export interface UnitOutcome {
  tool: string
  /** Whether the tool was registered at all. */
  found: boolean
  isError?: boolean
  /** The canonical value on success. */
  value?: unknown
  /** The content blocks' text (what the model would read), success or failure. */
  text?: string
  errorCode?: string
  ms?: number
}

export interface UnitResult {
  loaded: boolean
  loadFailures: string[]
  /** Tool names the profile registered, of those named in `tools` or called. */
  registered: string[]
  outcomes: UnitOutcome[]
  setupError?: string
  /** With `discover`: every tool definition the profile registered, and what the mapper returned. */
  definitions?: ToolDefinition[]
  mapped?: { calls: UnitCall[]; tools?: string[]; [k: string]: unknown }
}

/** A registered tool as dsh shows it to a model (plain data; the exact fields are dsh's). */
export type ToolDefinition = { name: string; description?: string; [k: string]: unknown }

/**
 * Cascaded setting: the tool names are not known in advance. The runner hands the mapper
 * every registered definition; the mapper returns the calls to make (and the tools that must
 * be registered), with any extra fields kept as evidence.
 */
export type UnitMapper = (definitions: ToolDefinition[]) => { calls: UnitCall[]; tools?: string[]; [k: string]: unknown } | Promise<{ calls: UnitCall[]; tools?: string[]; [k: string]: unknown }>

const HELPER_INDEX = `// apps-unit-runner: call tools listed in $APPS_UNIT_CALLS through dsh's tool service.
import { readFileSync, writeFileSync } from 'node:fs'

export const name = 'apps-unit-runner'
export const inject = ['tools']

export function apply(ctx) {
  const callsPath = process.env.APPS_UNIT_CALLS
  const outPath = process.env.APPS_UNIT_OUT
  if (!callsPath || !outPath) return
  const input = JSON.parse(readFileSync(callsPath, 'utf8'))
  const textOf = r => (r?.content ?? []).filter(b => b && b.type === 'text').map(b => b.text).join('\\n')
  // A tool served by an MCP server the bundle mounts is registered as mcp__<server>__<name>.
  const resolve = n => {
    if (ctx.tools.get(n)) return n
    const names = (ctx.tools.definitions?.() ?? []).map(d => d.name)
    return names.find(x => x.startsWith('mcp__') && x.endsWith('__' + n))
  }
  // Plain-data copy of every registered tool's definition (what a model is shown).
  const definitions = () => (ctx.tools.definitions?.() ?? []).map(d => {
    try { return JSON.parse(JSON.stringify(d, (k, v) => (typeof v === 'function' ? undefined : v))) } catch { return { name: d?.name } }
  })
  const go = async () => {
    let calls = input.calls
    if (input.discover) {
      // Cascaded: the tool names are not known in advance. Wait for the registry to settle,
      // hand every definition to the caller, and wait for the calls it maps onto them.
      const settle = Date.now() + 90_000
      let last = -1, stableSince = Date.now()
      while (Date.now() < settle) {
        const n = definitions().length
        if (n !== last) { last = n; stableSince = Date.now() }
        else if (Date.now() - stableSince > 8_000) break
        await new Promise(r => setTimeout(r, 500))
      }
      writeFileSync(input.discover.defsPath, JSON.stringify({ definitions: definitions() }))
      const until = Date.now() + 120_000
      while (Date.now() < until) {
        try { calls = JSON.parse(readFileSync(input.discover.callsPath, 'utf8')).calls; break } catch { await new Promise(r => setTimeout(r, 250)) }
      }
      if (!calls) throw new Error('no mapped calls arrived')
    }
    // With $APPS_UNIT_MARK (the integration suite's mock), the runner says which call comes next
    // and waits for the answer; a call of MARK_ONLY is only that (an inbound event the mock sends).
    const MARK_ONLY = '__mark_only__'
    const markUrl = process.env.APPS_UNIT_MARK
    const mark = async path => { if (markUrl) await fetch(markUrl + path, { method: 'POST', signal: AbortSignal.timeout(120_000) }).catch(() => undefined) }
    const wanted = [...new Set([...(input.tools ?? []), ...calls.map(c => c.tool)])].filter(n => n !== MARK_ONLY)
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline && !wanted.every(n => resolve(n))) await new Promise(r => setTimeout(r, 250))
    const registered = wanted.filter(n => resolve(n))
    const outcomes = []
    for (const [i, c] of calls.entries()) {
      await mark('/begin/' + i)
      if (c.tool === MARK_ONLY) { outcomes.push({ tool: c.tool, found: true }); continue }
      const toolName = resolve(c.tool)
      if (!toolName) { outcomes.push({ tool: c.tool, found: false }); continue }
      const started = Date.now()
      // The tool executor can mount after the tools register (it then throws, or returns an
      // error, saying so): wait for it rather than score it against the tool.
      const notReady = s => /executor is unavailable/i.test(String(s))
      let outcome
      for (let attempt = 0; attempt < 120; attempt++) {
        try {
          const batch = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'unit-' + i + '-' + attempt, name: toolName, arguments: JSON.stringify(c.arguments ?? {}) }], signal: AbortSignal.timeout(30_000) })
          const r = batch.results[0]?.result
          outcome = { tool: c.tool, ...(toolName !== c.tool ? { as: toolName } : {}), found: true, isError: Boolean(r?.isError), value: r?.isError ? undefined : r?.value, text: textOf(r), errorCode: r?.error?.info?.code ?? r?.error?.code }
        } catch (error) {
          outcome = { tool: c.tool, found: true, isError: true, text: String(error?.message ?? error), errorCode: 'RUNNER_THREW' }
        }
        if (!(outcome.isError && notReady(outcome.text))) break
        await new Promise(res => setTimeout(res, 500))
      }
      outcomes.push({ ...outcome, ms: Date.now() - started })
    }
    await mark('/end')
    writeFileSync(outPath, JSON.stringify({ registered, outcomes }))
  }
  go().catch(error => writeFileSync(outPath, JSON.stringify({ registered: [], outcomes: [], setupError: String(error?.stack ?? error) })))
}
`

async function writeHelper(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), `${JSON.stringify({ name: 'apps-unit-runner', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: { '.': './index.js', './package.json': './package.json' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }, null, 2)}\n`)
  await writeFile(join(dir, 'cordis.patch.yml'), "- insert:\n    - id: apps-unit-runner\n      name: 'apps-unit-runner'\n")
  await writeFile(join(dir, 'index.js'), HELPER_INDEX)
}

export async function runUnits(options: { /** The bundle to test; left out, only the helper is installed (to list the profile's own tools). */ dir?: string; dsh: string; calls: UnitCall[]; /** Tool names that must be registered, called or not. */ tools?: string[]; discover?: UnitMapper; baseEnv?: NodeJS.ProcessEnv; signal?: AbortSignal; timeoutMs?: number; /** Rows for the profile's own patch layer (applied after every bundle's): how a check gives an installed bundle its settings. */ profileRows?: unknown[]; /** A control URL the runner posts `/begin/<i>` to before call i and `/end` after the last (the integration suite's mock). */ markUrl?: string; /** Called before the throwaway profile is deleted, with its folders and the server's log. */ onFinish?: (info: { home: string; work: string; log: string }) => void | Promise<void> }): Promise<UnitResult> {
  const base = await mkdtemp(join(tmpdir(), 'apps-units-'))
  const home = join(base, 'home')
  const work = join(base, 'work')
  const blank = (setupError: string): UnitResult => ({ loaded: false, loadFailures: [], registered: [], outcomes: [], setupError })
  try {
    await mkdir(work, { recursive: true })
    const helper = join(base, 'apps-unit-runner')
    await writeHelper(helper)
    const callsPath = join(base, 'calls.json')
    const outPath = join(base, 'out.json')
    const defsPath = join(base, 'definitions.json')
    const mappedPath = join(base, 'mapped.json')
    await writeFile(callsPath, JSON.stringify({ calls: options.calls, tools: options.tools ?? [], ...(options.discover ? { discover: { defsPath, callsPath: mappedPath } } : {}) }))
    const env: NodeJS.ProcessEnv = { ...(options.baseEnv ?? process.env), DSH_HOME: home, APPS_UNIT_CALLS: callsPath, APPS_UNIT_OUT: outPath, ...(options.markUrl ? { APPS_UNIT_MARK: options.markUrl } : {}) }
    for (const k of ['ELECTRON_RUN_AS_NODE', 'DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_WEB_URL']) delete env[k]
    const create = await run(options.dsh, ['--profile', 'units', '--from-default-profile', 'web', '--help'], { cwd: work, timeoutMs: 120_000, env, signal: options.signal })
    if (create.code !== 0) return blank(`could not create the profile: ${create.output.slice(-800)}`)
    for (const dir of [...(options.dir ? [resolve(options.dir)] : []), helper]) {
      const add = await run(options.dsh, ['plugin', '--profile', 'units', 'add', `link:${dir}`], { cwd: work, timeoutMs: 240_000, env, signal: options.signal })
      if (add.code !== 0) return blank(`could not install ${dir}: ${add.output.slice(-800)}`)
    }
    if (options.profileRows?.length) await writeFile(join(home, 'profiles', 'units', 'cordis.patch.yml'), `${JSON.stringify(options.profileRows, null, 2)}\n`)
    let web
    try {
      web = await startWebProfile({ dsh: options.dsh, profile: 'units', home, cwd: work, env, startMs: 180_000, signal: options.signal })
    } catch (error) {
      return blank(`the profile did not start: ${error instanceof Error ? error.message : String(error)}: ${String((error as { output?: string }).output ?? '').slice(-800)}`)
    }
    let result: { registered: string[]; outcomes: UnitOutcome[]; setupError?: string } | undefined
    let definitions: ToolDefinition[] | undefined
    let mapped: UnitResult['mapped']
    try {
      let deadline = Date.now() + (options.timeoutMs ?? 30_000 * options.calls.length + 90_000)
      if (options.discover) deadline += 240_000
      while (Date.now() < deadline && !options.signal?.aborted) {
        if (options.discover && !definitions) {
          const defs = await readFile(defsPath, 'utf8').catch(() => '')
          if (defs) {
            definitions = (JSON.parse(defs) as { definitions: ToolDefinition[] }).definitions
            mapped = await options.discover(definitions)
            await writeFile(mappedPath, JSON.stringify({ calls: mapped.calls, tools: mapped.tools ?? [] }))
            deadline = Math.max(deadline, Date.now() + (options.timeoutMs ?? 30_000 * mapped.calls.length + 90_000))
          }
        }
        const text = await readFile(outPath, 'utf8').catch(() => '')
        if (text) { result = JSON.parse(text); break }
        await new Promise(r => setTimeout(r, 500))
      }
    } finally {
      await web.stop()
    }
    const output = web.log()
    await options.onFinish?.({ home, work, log: output })
    const loadFailures = output.split('\n').filter(l => /did not activate|failed to (import|start|activate)|Cannot find (package|module)/.test(l)).map(l => l.trim()).slice(0, 20)
    const extra = { ...(definitions ? { definitions } : {}), ...(mapped ? { mapped } : {}) }
    if (!result) return { ...blank('the unit runner did not finish in time'), loaded: loadFailures.length === 0, loadFailures, ...extra }
    return { loaded: loadFailures.length === 0, loadFailures, registered: result.registered, outcomes: result.outcomes, ...(result.setupError ? { setupError: result.setupError } : {}), ...extra }
  } finally {
    await rm(base, { recursive: true, force: true }).catch(() => undefined)
  }
}
