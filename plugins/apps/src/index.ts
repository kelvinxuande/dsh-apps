/**
 * dsh-apps, host half: registers the Apps Agent mode beside Creator.
 *
 * The mode is not a fixed copy. At every start this plugin reads Creator's
 * live definition from the preset registry (whatever the installed dsh ships,
 * plus any profile edits to Creator), applies preset/mode.yml, and registers
 * the result as preset `apps`. A dsh update therefore reaches Apps Agent
 * on the next start, with no regeneration step. If Creator is missing (turned
 * off, or renamed by a dsh release), the copy bundled in upstream/ is used and
 * a warning is logged.
 *
 * The registration belongs to this plugin's row (`dsh-apps`): turning the
 * plugin or its bundle off removes the mode, turning it on adds it back.
 *
 * It also runs the run recorder (recorder.ts, stored by runs.ts), and fills in the playbook
 * skill loader's folder (playbook/ in this plugin). The apps_* tools (tools.ts), the install
 * gate and the check of the bundle library's remote are registered by the mode row (mode.ts).
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { buildPreset, creatorPluginsFromPatch, parseLoaderYaml, parseMode, withSkillDirs, type Entry, type PresetDefinition } from './preset.js'
import { applyEvent, RECORDED, type SessionEvent } from './recorder.js'
import { updateRecord } from './runs.js'
import { loadPrompts } from './prompts.js'

export const name = 'dsh-apps'
export const inject = ['agentPresets']

/** The part of dsh's preset registry (`ctx.agentPresets`) this plugin uses. */
interface AgentPresets {
  list(): Promise<{ id: string }[]>
  readDocument(id: string): Promise<{ content: string }>
  register(definition: PresetDefinition): Promise<() => unknown>
  presetForSession(session: unknown): string | null
}

const CREATOR = 'cordis'
/** mode.yml's skill-loader row for the playbook, and the folder it scans: playbook/ inside this plugin, wherever it is installed. */
export const PLAYBOOK_ROW = 'apps-playbook'
export const playbookRoot = () => fileURLToPath(new URL('../playbook', import.meta.url))
/** How long to wait at start for Creator's declaration to register before using the bundled copy. */
const CREATOR_WAIT_MS = 30_000
const file = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

/** Creator's live plugin list, or null when no Creator registers in time. */
async function liveCreator(presets: AgentPresets): Promise<Entry[] | null> {
  const deadline = Date.now() + CREATOR_WAIT_MS
  while (!(await presets.list()).some(p => p.id === CREATOR)) {
    if (Date.now() > deadline) return null
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  const plugins = parseLoaderYaml((await presets.readDocument(CREATOR)).content)
  return Array.isArray(plugins) ? plugins as Entry[] : null
}

export function apply(ctx: Context): void {
  /** The mode id the recorder matches; set from mode.yml before the preset registers. */
  let modeId = 'apps'
  const log = ctx.logger('dsh-apps')
  const presets = (ctx as unknown as { agentPresets: AgentPresets }).agentPresets

  // Run recorder: every Apps Agent session gets a run record (runs.ts), from dsh's own
  // session events, whether or not the model calls an Apps Agent tool.
  const on = (ctx as unknown as { on(event: string, listener: (...args: unknown[]) => void): () => void }).on.bind(ctx)
  on('session/event', (session, event) => {
    const e = event as SessionEvent
    if (!RECORDED.has(e.type)) return
    let preset: string | null = null
    try { preset = presets.presetForSession(session) } catch { return }
    if (preset !== modeId) return
    const s = session as { id: string; header?: { cwd?: string } }
    void updateRecord(s.id, preset, r => {
      if (!r.cwd && s.header?.cwd) r.cwd = s.header.cwd
      applyEvent(r, e)
    }).catch(error => log.warn(`run record for ${s.id}: ${String(error)}`))
  })

  ctx.effect(async () => {
    const mode = parseMode(await file('preset/mode.yml'))
    modeId = mode.id
    let creator = await liveCreator(presets)
    if (!creator) {
      const version = JSON.parse(await file('upstream/version.json'))['dsh-web-app']
      log.warn(`Creator mode (preset ${CREATOR}) is not registered; building Apps Agent from the bundled copy of Creator from dsh-web-app ${version}`)
      creator = creatorPluginsFromPatch(await file('upstream/cordis.preset.yml'))
    }
    // The persona texts come from prompts.yml (or $APPS_PROMPTS), not mode.yml.
    const prompts = loadPrompts()
    const withTexts = { ...mode, replace: (mode.replace ?? []).map(row => (row.id === 'persona' ? { ...row, config: { ...(row.config as object ?? {}), prefix: prompts.persona.prefix, suffix: prompts.persona.suffix } } : row)) }
    // The playbook is a skill only Apps Agent's sessions load: its own loader row, scanning only playbook/.
    const { definition, warnings } = buildPreset(creator, withSkillDirs(withTexts, PLAYBOOK_ROW, [playbookRoot()]))
    for (const warning of warnings) log.warn(warning)
    const unregister = await presets.register(definition)
    return async () => { await unregister() }
  }, 'apps.preset')
}
