/**
 * The verifier: checks of a connector written by someone other than its builder.
 *
 * The agent that builds a connector also writes its stand-in, its trial task and the text the
 * trial expects, so a misreading of the service is in all of them at once, and a check the
 * builder can see is a check it can fit. Here a model with a fresh context, shown only the plan
 * the user agreed to (the connector's brief, the acceptance examples, the pages the brief names),
 * writes:
 *
 *   - a stand-in for the service, from the brief;
 *   - one spec per example: the task to give, and the values the result of the connector's own
 *     tools must hold (a tool's result, not the model's answer). Which tool is the builder's to
 *     name: any tool of the bundle that returns counts, so a spec never makes it rename one;
 *   - one more spec that is held out: the request of an example with another input. When it
 *     fails the builder is told that it failed, and neither its task nor its values, so there is
 *     always a check the connector cannot be fitted to;
 *   - a few properties the stand-in's log must show (the credential was sent, every page fetched).
 *
 * They are kept under <apps home>/verifier/<session>/<bundle>/, where the builder's agent cannot
 * read or write (gate.ts keeps it out of the apps home). `apps_trial` with `verifier: true` runs
 * them against the builder's bundle, and the builder is told only what failed: the task, the
 * values expected and what the tool returned, and of the held-out spec nothing but that it
 * failed. Never the stand-in or the specs themselves.
 *
 * On when the mode row's `verifier` is `connectors`; off by default.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appsHome } from './runtime.js'
import type { Plan, PlanBundle } from './runs.js'

/** One example as a trial: the task, and the values the result of the connector's tools must hold. `expect_tool` is the writer's reading of the tool's name, kept for the record and never checked. */
export interface Spec { example: string; task: string; expect_tool: string; expect: string[]; /** Held out: its task and values are never shown to the builder. */ held?: boolean }
/** Something the stand-in's log must show once every spec has run. */
export interface Property { says: string; log: string[] }
export interface Written {
  /** The plan these were written from (its changedAt): a changed plan is written for again. */
  plan: string
  /** A credential the stand-in accepts, for the builder's trial to pass in the connector's credential setting. */
  key: string
  specs: Spec[]
  properties: Property[]
}

/** Asks a model with no context of the build: the system text and one message in, its answer out. */
export type Ask = (system: string, user: string) => Promise<string>

/** What stands in a trial's `settings` for the verifier's stand-in: its address, and a credential it accepts. */
export const VERIFIER_URL = '$VERIFIER_URL'
export const VERIFIER_KEY = '$VERIFIER_KEY'

const verifierRoot = (env: NodeJS.ProcessEnv = process.env) => join(appsHome(env), 'verifier')
export const verifierDir = (session: string, bundle: string, env: NodeJS.ProcessEnv = process.env) => join(verifierRoot(env), session.replace(/[^\w.-]/g, '_'), bundle.replace(/[^\w.-]/g, '_'))

const SYSTEM = `You write the checks for a connector that another agent will build. A connector is a plugin whose tools call an outside service. You are shown what the user agreed to: what the service does, how a call is let in, its limits, and examples of what the connector must do. You never see the connector's code, and its builder never sees what you write.

Write three things, from what you are shown and nothing else:

1. A stand-in for the service: one Node.js ES module with no dependencies. It listens on 127.0.0.1 at the port in process.env.PORT. It answers the operations the brief names as the brief says the service answers them, with fixed data of your own that is rich enough for the examples (more than one page of it where the service pages). It refuses, with the status the brief gives, a call with no credential or a wrong one, and a request whose body is not shaped as the brief says. It appends one line of JSON for every request it receives to the file at process.env.LOG: {"method", "path", "query", "headers", "body"}.

2. One spec for each example: the task to give an assistant that has the connector's tools, written as a user would ask it and without naming a tool; and two to four values the tool's result must hold if the connector did the work. Choose values only your stand-in's data gives: an id, a name, a count across all pages. Never a word of the task itself.

   Then one more spec, marked "held": true: the same kind of request as one of the examples (give that example's id) with a different input, one your stand-in's data answers with different values. Its builder is never shown this one, so it tells a connector that does the work from one that was fitted to the other specs.

3. Two or three properties: each is something the stand-in's log must show once every spec has run, given as strings to find in that log (a header's name, a query such as "page=2").

Answer with one JSON object and nothing else:
{"key": "<a credential your stand-in accepts>", "stand_in": "<the module's source>", "specs": [{"example": "<the example's id>", "task": "...", "expect": ["...", "..."]}, {"example": "<an example's id>", "held": true, "task": "...", "expect": ["...", "..."]}], "properties": [{"says": "...", "log": ["..."]}]}`

/** What the verifier's model is shown: one connector of the agreed plan, the examples, and what its sources say. */
export function verifierPrompt(bundle: PlanBundle, plan: Pick<Plan, 'summary' | 'examples'>, pages: readonly { at: string; text: string }[] = []): { system: string; user: string } {
  const b = bundle.brief
  const part = (name: string, text: string | undefined) => (text?.trim() ? [`${name}: ${text.trim()}`] : [])
  const user = [
    `The connector: ${bundle.name}`,
    ...(plan.summary ? [`What is being built: ${plan.summary}`] : []),
    '', 'The brief the user agreed to:',
    ...part('service', b?.service), ...part('auth', b?.auth), ...part('limits', b?.limits), ...part('webhook', b?.webhook), ...part('what a stand-in must answer', b?.standIn),
    '', 'The examples the user agreed to:',
    ...plan.examples.map(e => `- ${e.id}: given ${e.input}, expect ${e.expect}${e.sent?.length ? ` (the service must receive: ${e.sent.join(', ')})` : ''}${e.from ? ` (the user asked: "${e.from}")` : ''}`),
    ...pages.flatMap(p => ['', `From ${p.at}:`, p.text]),
  ].join('\n')
  return { system: SYSTEM, user }
}

/** The verifier's answer, checked; `problem` says why it cannot be used. */
export function parseWritten(text: string, plan: Pick<Plan, 'examples'> & { changedAt?: string; at: string }): { written: Written; standIn: string } | { problem: string } {
  const body = text.match(/\{[\s\S]*\}/)?.[0]
  let v: Record<string, unknown>
  try { v = JSON.parse(body ?? '') as Record<string, unknown> } catch { return { problem: 'its answer was not one JSON object' } }
  const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
  const standIn = typeof v.stand_in === 'string' ? v.stand_in : ''
  if (!/process\.env\.PORT/.test(standIn) || !/process\.env\.LOG/.test(standIn)) return { problem: 'its stand-in does not listen on process.env.PORT or does not log to process.env.LOG' }
  const ids = new Set(plan.examples.map(e => e.id))
  const all: Spec[] = (Array.isArray(v.specs) ? v.specs as Record<string, unknown>[] : []).map(s => ({
    example: str(s?.example), task: str(s?.task), expect_tool: str(s?.expect_tool),
    expect: (Array.isArray(s?.expect) ? s.expect as unknown[] : []).map(x => (typeof x === 'number' ? String(x) : str(x))).filter(Boolean),
    ...(s?.held === true ? { held: true } : {}),
  })).filter(s => ids.has(s.example) && s.task && s.expect.length)
  const shown = all.filter(s => !s.held)
  const missing = [...ids].filter(id => !shown.some(s => s.example === id))
  if (!shown.length || missing.length) return { problem: `it wrote no usable spec for ${missing.length ? `example ${missing.join(', ')}` : 'any example'} (each needs a task and at least one expected value)` }
  // One held-out spec, and one that asks something the shown specs do not.
  const held = all.find(s => s.held && !shown.some(o => o.task === s.task))
  if (!held) return { problem: 'it wrote no held-out spec (one more spec marked "held": true, the request of an example with a different input)' }
  const specs = [...shown, held]
  const properties = (Array.isArray(v.properties) ? v.properties as Record<string, unknown>[] : []).map(p => ({ says: str(p?.says), log: (Array.isArray(p?.log) ? p.log as unknown[] : []).map(str).filter(Boolean) })).filter(p => p.says && p.log.length)
  return { written: { plan: plan.changedAt ?? plan.at, key: str(v.key) || 'verifier-key', specs, properties }, standIn }
}

export async function readWritten(dir: string): Promise<Written | undefined> {
  try { return JSON.parse(await readFile(join(dir, 'specs.json'), 'utf8')) as Written } catch { return undefined }
}

/**
 * The checks for one connector of an agreed plan: read when they were written for the plan as it
 * is, else written now (two tries) and kept. `read` fetches a source page's text.
 */
export async function ensureWritten(opts: { dir: string; bundle: PlanBundle; plan: Plan; ask: Ask; read?: (url: string) => Promise<string | undefined> }): Promise<{ written: Written } | { problem: string }> {
  const had = await readWritten(opts.dir)
  if (had && had.plan === (opts.plan.changedAt ?? opts.plan.at)) return { written: had }
  const pages: { at: string; text: string }[] = []
  for (const s of (opts.bundle.brief?.sources ?? []).filter(s => /^https?:\/\//i.test(s.at)).slice(0, 4)) {
    const text = await opts.read?.(s.at).catch(() => undefined)
    if (text?.trim()) pages.push({ at: s.at, text: text.slice(0, 12_000) })
  }
  const { system, user } = verifierPrompt(opts.bundle, opts.plan, pages)
  let problem = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    let answer: string
    try { answer = await opts.ask(system, attempt ? `${user}\n\nYour last answer could not be used: ${problem}. Answer again with the one JSON object.` : user) } catch (e) { return { problem: `the model could not be asked: ${(e as Error).message}` } }
    const parsed = parseWritten(answer, opts.plan)
    if ('problem' in parsed) { problem = parsed.problem; continue }
    await mkdir(opts.dir, { recursive: true })
    await writeFile(join(opts.dir, 'stand-in.mjs'), parsed.standIn)
    await writeFile(join(opts.dir, 'specs.json'), `${JSON.stringify(parsed.written, null, 2)}\n`)
    return { written: parsed.written }
  }
  return { problem }
}

export interface StandIn { url: string; log: string; stop(): Promise<void> }

/** Start the verifier's stand-in on a port of this machine and wait until it accepts a connection. */
export async function startStandIn(opts: { dir: string; port: number; /** Where its log is written (default: `dir`); a sandboxed stand-in can write only in the sandbox's own folder. */ logDir?: string; node?: string; wrap?: (command: string, args: string[]) => [string, string[]]; env?: NodeJS.ProcessEnv; startMs?: number }): Promise<StandIn> {
  const log = join(opts.logDir ?? opts.dir, 'requests.log')
  await writeFile(log, '')
  const [command, args] = (opts.wrap ?? ((c, a) => [c, a]))(opts.node ?? process.execPath, [join(opts.dir, 'stand-in.mjs')])
  let output = ''
  const child: ChildProcess = spawn(command, args, { cwd: opts.logDir ?? opts.dir, env: { ...(opts.env ?? { PATH: process.env.PATH }), PORT: String(opts.port), LOG: log, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout!.on('data', d => { if (output.length < 4000) output += String(d) })
  child.stderr!.on('data', d => { if (output.length < 4000) output += String(d) })
  const stop = () => new Promise<void>(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return }
    const hard = setTimeout(() => { child.kill('SIGKILL'); resolve() }, 3000)
    child.once('exit', () => { clearTimeout(hard); resolve() })
    child.kill('SIGTERM')
  })
  const until = Date.now() + (opts.startMs ?? 15_000)
  for (;;) {
    // Any answer will do. A connection alone will not: a sandbox with a network of its own accepts one here before the stand-in listens inside.
    if (await fetch(`http://127.0.0.1:${opts.port}/`, { signal: AbortSignal.timeout(2_000) }).then(() => true, () => false)) break
    if (child.exitCode !== null || Date.now() > until) { await stop(); throw new Error(`the verifier's stand-in did not start${output.trim() ? `: ${output.trim().slice(-300)}` : ''}`) }
    await new Promise(r => setTimeout(r, 150))
  }
  // The log holds what the connector asked, not the question that found the stand-in up.
  await writeFile(log, '').catch(() => undefined)
  return { url: `http://127.0.0.1:${opts.port}`, log, stop }
}

/** A trial's settings with the verifier's address and credential put where the builder left the two names. */
export function withVerifier(settings: Record<string, unknown> | undefined, url: string, key: string): { settings: Record<string, unknown> } | { problem: string } {
  const text = JSON.stringify(settings ?? {})
  if (!text.includes(VERIFIER_URL)) return { problem: `a verifier trial calls a stand-in the host starts, and \`settings\` must say which setting takes its address: give the connector's address setting the value "${VERIFIER_URL}" (and its credential setting the value "${VERIFIER_KEY}"), for example settings: { "baseUrl": "${VERIFIER_URL}", "apiKey": "${VERIFIER_KEY}" }` }
  return { settings: JSON.parse(text.split(VERIFIER_URL).join(url).split(VERIFIER_KEY).join(key)) as Record<string, unknown> }
}

/** What one spec's trial showed, as the runner reports it. */
export interface SpecRun { /** The plugin did not load, so the spec could not run. */ unloadable?: boolean; ok: boolean; /** The results the expected tool returned, as text. */ results: string[]; /** Why it failed apart from the values: the plugin did not load, the tool was not called, a call failed. */ why?: string }
export interface Failure { example: string; task: string; expected: string[]; missing: string[]; actual: string; /** The held-out spec: the builder is told only that it failed. */ held?: boolean }
export interface VerifierRun { specs: number; passed: number; failures: Failure[]; properties: number; held: number; unheld: string[]; /** Some spec could not run because the plugin did not load. */ unloadable: boolean; /** What the tools returned and what the service was sent, in a form two runs can be compared by (mutants.ts). */ trace: string }

/** A stand-in's log as the calls it shows: method, address, credential and body, each once, in order of first sight. */
function callsIn(log: string): string[] {
  const calls = log.split('\n').filter(Boolean).map(line => {
    try { const r = JSON.parse(line) as { method?: unknown; path?: unknown; query?: unknown; body?: unknown; headers?: Record<string, unknown> }; return `${String(r.method ?? '')} ${String(r.path ?? '')}${typeof r.query === 'string' ? r.query : JSON.stringify(r.query ?? '')} ${String(r.headers?.authorization ?? r.headers?.Authorization ?? '')}${r.body ? ` ${JSON.stringify(r.body)}` : ''}` } catch { return line }
  })
  return [...new Set(calls)]
}

const holds = (text: string, value: string) => text.toLowerCase().includes(value.toLowerCase())

/** Run every spec through `trial` and check the stand-in's log against the properties. */
export async function runSpecs(written: Written, trial: (spec: Spec) => Promise<SpecRun>, readLog: () => Promise<string>, opts: { /** Stop at the first spec that fails: enough to know the run failed. */ stopAtFailure?: boolean } = {}): Promise<VerifierRun> {
  const failures: Failure[] = []
  const returned: string[] = []
  let unloadable = false
  for (const spec of written.specs) {
    if (opts.stopAtFailure && failures.length) break
    const r = await trial(spec)
    if (r.unloadable) unloadable = true
    const all = [...new Set(r.results)].join('\n')
    returned.push(`${spec.example}: ${all}`)
    const missing = spec.expect.filter(v => !holds(all, v))
    if (r.ok && !missing.length) continue
    failures.push({ example: spec.example, task: spec.task, expected: spec.expect, missing: r.ok ? missing : spec.expect, actual: r.ok ? all.slice(0, 1500) : `${r.why ?? 'the trial failed'}${all ? `\n${all.slice(0, 1000)}` : ''}`, ...(spec.held ? { held: true } : {}) })
  }
  const log = await readLog().catch(() => '')
  const unheld = written.properties.filter(p => !p.log.every(v => holds(log, v))).map(p => p.says)
  return { specs: written.specs.length, passed: written.specs.length - failures.length, failures, properties: written.properties.length, held: written.properties.length - unheld.length, unheld, unloadable, trace: [...returned, ...callsIn(log)].join('\n') }
}

/**
 * What one spec's trial showed. Any tool of the bundle that returned a result counts: the tool's
 * name is the builder's to choose, and a spec that named one would be a reason to rename it.
 */
export function specRun(r: { loaded: boolean; completed: boolean; loadFailures: string[]; setupError?: string; toolsCalled: string[]; toolsSucceeded?: string[]; bundleTools: string[]; toolErrors?: { tool: string; code: string; message: string }[]; toolResults?: { tool: string; result: string }[]; issues: { level: string; tool?: string; message: string }[] }): SpecRun {
  const own = (t: string) => r.bundleTools.includes(t) || t.startsWith('mcp__')
  const errors = r.issues.filter(i => i.level === 'error')
  const returned = (r.toolsSucceeded ?? []).some(own)
  const ok = r.loaded && r.completed && returned && !errors.length
  const why = r.setupError ?? (!r.loaded ? `the plugin did not load: ${r.loadFailures.join('; ')}` : !returned ? `none of the connector's tools returned a result (tools called: ${r.toolsCalled.join(', ') || 'none'})${(r.toolErrors ?? []).map(e => `; ${e.tool} failed (${e.code}): ${e.message}`).join('')}` : errors.map(i => `${i.tool}: ${i.message}`).join('; '))
  return { ok, results: (r.toolResults ?? []).filter(x => own(x.tool)).map(x => x.result), ...(ok ? {} : { why }), ...(r.loaded ? {} : { unloadable: true }) }
}

export const verifierPassed = (run: Pick<VerifierRun, 'specs' | 'passed' | 'properties' | 'held'>) => run.specs > 0 && run.passed === run.specs && run.held === run.properties

/** What the builder is told: the count, and for each failure its input, the values expected and what came back; of the held-out spec, only that it failed. Nothing of the stand-in or the specs beyond that. */
export function verifierText(run: VerifierRun): string {
  const lines = [`${verifierPassed(run) ? 'Verifier passed' : 'Verifier FAILED'}: ${run.passed}/${run.specs} examples, ${run.held}/${run.properties} properties of the calls the service received.`]
  for (const f of run.failures.filter(f => f.held)) lines.push(`✗ a held-out check failed. It asks what ${f.example} asks, with another input. Its task, the values it expects and what came back are not shown: a connector that does what the brief says passes it.`)
  for (const f of run.failures.filter(f => !f.held)) lines.push(`✗ ${f.example}\n  task given: ${f.task}\n  the tool's result must hold: ${f.expected.join(' | ')}\n  not found: ${f.missing.join(' | ')}\n  what came back: ${f.actual.replace(/\n/g, '\n  ')}`)
  for (const u of run.unheld) lines.push(`✗ property: ${u}`)
  if (!verifierPassed(run)) lines.push('what to do: these checks were written from the plan the user agreed to, by a model that never saw this bundle, against a stand-in you cannot read. Read the brief and the sources again and make the connector do what they say. Do not fit the connector to the values above: they are fixed data of a stand-in, and the next run is checked the same way.')
  return lines.join('\n')
}

/**
 * One verifier run of a connector: write the checks if the plan has none yet, start the stand-in,
 * run each spec through `trial` with the builder's settings pointed at it, and read its log.
 */
export async function verifierTrial(o: {
  session: string; bundle: PlanBundle; plan: Plan; settings: Record<string, unknown> | undefined; port: number
  ask: Ask; read?: (url: string) => Promise<string | undefined>
  trial: (spec: Spec, settings: Record<string, unknown>) => Promise<SpecRun>
  /** Runs the stand-in's process inside a sandbox, when there is one. */
  wrap?: (command: string, args: string[]) => [string, string[]]
  env?: NodeJS.ProcessEnv; node?: string; logDir?: string; home?: NodeJS.ProcessEnv
}): Promise<{ run: VerifierRun; dir: string; written: Written } | { problem: string }> {
  const dir = verifierDir(o.session, o.bundle.name, o.home)
  // Said before anything is written or started: it is the builder's to fix.
  const placed = withVerifier(o.settings, `http://127.0.0.1:${o.port}`, '')
  if ('problem' in placed) return placed
  const made = await ensureWritten({ dir, bundle: o.bundle, plan: o.plan, ask: o.ask, ...(o.read ? { read: o.read } : {}) })
  if ('problem' in made) return { problem: `the verifier's checks could not be written: ${made.problem}. This says nothing about the bundle; run the trial again` }
  const ran = await runWritten({ ...o, dir, written: made.written })
  return 'problem' in ran ? ran : { run: ran.run, dir, written: made.written }
}

/** Run checks already written: start the stand-in afresh, run each spec with the settings pointed at it, read its log. */
export async function runWritten(o: {
  dir: string; written: Written; settings: Record<string, unknown> | undefined; port: number
  trial: (spec: Spec, settings: Record<string, unknown>) => Promise<SpecRun>
  wrap?: (command: string, args: string[]) => [string, string[]]; env?: NodeJS.ProcessEnv; node?: string; logDir?: string; stopAtFailure?: boolean
}): Promise<{ run: VerifierRun } | { problem: string }> {
  let standIn: StandIn
  try { standIn = await startStandIn({ dir: o.dir, port: o.port, ...(o.logDir ? { logDir: o.logDir } : {}), ...(o.wrap ? { wrap: o.wrap } : {}), ...(o.env ? { env: o.env } : {}), ...(o.node ? { node: o.node } : {}) }) } catch (e) { return { problem: `${(e as Error).message}. This says nothing about the bundle; run the trial again` } }
  try {
    const placed = withVerifier(o.settings, standIn.url, o.written.key)
    if ('problem' in placed) return placed
    return { run: await runSpecs(o.written, spec => o.trial(spec, placed.settings), () => readFile(standIn.log, 'utf8'), { ...(o.stopAtFailure ? { stopAtFailure: true } : {}) }) }
  } finally { await standIn.stop() }
}
