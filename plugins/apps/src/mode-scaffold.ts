/**
 * apps_scaffold kind "mode": a new agent mode (an `@deepseek-ai/dsh-agent-preset` row)
 * that starts as a copy of Creator's own plugin list, so every row in it is one dsh
 * loads, and drops what the request forbids. A mode written by hand easily names rows dsh
 * cannot load.
 *
 * Pure: the caller passes Creator's rows (live from the preset registry, else the bundled
 * copy) and gets the rows and the patch text back.
 */
import { stringify } from 'yaml'
import type { Entry } from './preset.js'

/** Tools registered by a `tool-fs` row, each behind its own config flag. */
const FS_FLAGS: Record<string, string> = { read: 'read', read_image: 'readImage', write: 'write', edit: 'edit', apply_patch: 'applyPatch' }

/**
 * Creator's rows (by id) and the model-facing tools each registers, read from the dsh
 * packages they name (dsh 0.2.2). A forbidden tool removes its whole row, so the other
 * tools of that row go too; the result lists them.
 */
export const ROW_TOOLS: Record<string, string[]> = {
  'tool-bash': ['bash'],
  'tool-pwsh': ['pwsh', 'bash'],
  'tool-jobs': ['job_kill', 'job_list', 'job_output'],
  'tool-fs-search': ['glob', 'grep'],
  'tool-schedule': ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'],
  'tool-goal': ['create_goal', 'get_goal', 'update_goal'],
  'command-goal': ['goal'],
  planning: ['plan'],
  delegation: ['subagent', 'subagent_fork', 'list_subagent_models', 'interrupt_agent', 'list_agents', 'send_message', 'wait_agent', 'workflow'],
  'tool-ask-user': ['ask_user_question'],
  'tool-todo': ['todo_write'],
  'tool-web': ['web_fetch', 'web_search'],
  'tool-cordis': ['cordis_inspect_list', 'cordis_inspect_query'],
  'tool-skill': ['skill'],
  present: ['present'],
  'tool-plugin-manager': ['plugin_manager'],
  'tool-plugin-market': ['plugin_market'],
}

/** Without a shell, background jobs have nothing to manage. */
const IMPLIED: Record<string, string[]> = { bash: ['job_kill', 'job_list', 'job_output'] }

export interface ModeRows {
  plugins: Entry[]
  /** Rows dropped, with every tool each one took with it. */
  removed: { row: string; tools: string[] }[]
  /** tool-fs flags set to false. */
  flagsOff: string[]
  /** Forbidden names no row here is known to offer: check the trial's tool list for them. */
  unmapped: string[]
  /** Known tools the kept rows still offer, by row: for the agent to check against the request. */
  kept: { row: string; tools: string[] }[]
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export function modeRows(creator: readonly Entry[], forbid: readonly string[], persona: string): ModeRows {
  const wanted = new Set(forbid.flatMap(t => [t, ...(IMPLIED[t] ?? [])]))
  const removed: ModeRows['removed'] = []
  const flagsOff: string[] = []
  const mapped = new Set<string>()
  const plugins: Entry[] = []
  for (const row of creator) {
    const id = row.id ?? ''
    const tools = ROW_TOOLS[id] ?? []
    const hit = tools.filter(t => wanted.has(t))
    if (hit.length) {
      hit.forEach(t => mapped.add(t))
      removed.push({ row: id, tools })
      continue
    }
    const copy = clone(row)
    if (copy.name === '@deepseek-ai/dsh-tool-fs') {
      const config = (copy.config && typeof copy.config === 'object' ? copy.config : {}) as Record<string, unknown>
      for (const [tool, flag] of Object.entries(FS_FLAGS)) {
        if (wanted.has(tool)) { config[flag] = false; flagsOff.push(flag); mapped.add(tool) }
      }
      copy.config = config
    }
    if (copy.name === '@deepseek-ai/dsh-persona') copy.config = { prefix: persona }
    plugins.push(copy)
  }
  const unmapped = forbid.filter(t => !mapped.has(t) && !Object.values(ROW_TOOLS).flat().includes(t) && !(t in FS_FLAGS))
  const kept = plugins.flatMap(p => {
    const id = p.id ?? ''
    if (p.name === '@deepseek-ai/dsh-tool-fs') {
      const config = (p.config ?? {}) as Record<string, unknown>
      const on = Object.entries(FS_FLAGS).filter(([, flag]) => config[flag] !== false && (flag !== 'applyPatch' || config[flag] === true)).map(([tool]) => tool)
      return on.length ? [{ row: id, tools: on }] : []
    }
    return ROW_TOOLS[id] && !(id === 'tool-pwsh') ? [{ row: id, tools: ROW_TOOLS[id]! }] : []
  })
  return { plugins, removed, flagsOff, unmapped, kept }
}

/** dsh's Loader `!!js` expressions, kept as written (they parse to `{ __jsExpr }`). */
const JS_TAG = {
  identify: (v: unknown) => typeof v === 'object' && v !== null && '__jsExpr' in v,
  tag: 'tag:yaml.org,2002:js',
  resolve: (source: string) => ({ __jsExpr: source }),
  // Quoted, so an expression starting with ! or another indicator stays one scalar.
  stringify: (item: { value: unknown }) => JSON.stringify(String((item.value as { __jsExpr: string }).__jsExpr)),
}

export function modePatch(o: { id: string; title: string; description: string; plugins: Entry[] }): string {
  const row = {
    id: `preset-${o.id}`,
    name: '@deepseek-ai/dsh-agent-preset',
    config: { id: o.id, name: o.title, description: o.description, order: 5, plugins: o.plugins },
  }
  const body = stringify([{ insert: [row] }], { customTags: [JS_TAG], lineWidth: 0 })
  return `# Agent mode "${o.title}": an @deepseek-ai/dsh-agent-preset row, started by apps_scaffold\n`
    + `# from Creator's plugin list. Each row is one dsh plugin; a row's tools go with it.\n`
    + `# tool-fs has a flag per tool: read, readImage, write, edit, applyPatch.\n${body}`
}

export function modeId(name: string): string {
  return name.replace(/^@[^/]+\//, '').replace(/^dsh-/, '').replace(/-(mode|preset)$/, '').replace(/[^a-z0-9-]/g, '-') || 'custom'
}
