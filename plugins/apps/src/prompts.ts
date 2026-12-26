/**
 * Apps Agent's own model-facing texts (prompts.yml): the persona, the tool
 * descriptions and the rules of each step. $APPS_PROMPTS names another file to use instead, which is how
 * a benchmark scores a candidate rewrite without touching this package.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { STEPS, type Step } from './steps.js'

export interface Prompts {
  persona: { prefix: string; suffix: string }
  tools: Record<string, { description: string }>
  /** The rules of a step of the build, given when the step begins (steps.ts). */
  steps: Record<Step, string>
}

const TOOLS = ['apps_scaffold', 'apps_check', 'apps_trial', 'apps_verdict', 'apps_plan', 'apps_library', 'apps_page', 'apps_problem', 'apps_look', 'apps_integrations']

export function promptsPath(env: NodeJS.ProcessEnv = process.env): string {
  // fileURLToPath, not URL.pathname: that one is percent-encoded, and would miss a folder with a space in its name.
  return env.APPS_PROMPTS?.trim() || fileURLToPath(new URL('../prompts.yml', import.meta.url))
}

/** Parse and validate prompts text; throws naming the missing field. */
export function parsePrompts(text: string): Prompts {
  const p = parse(text) as Partial<Prompts> | null
  const problems: string[] = []
  if (typeof p?.persona?.prefix !== 'string' || !p.persona.prefix.trim()) problems.push('persona.prefix')
  if (typeof p?.persona?.suffix !== 'string') problems.push('persona.suffix')
  for (const t of TOOLS) if (typeof p?.tools?.[t]?.description !== 'string' || !p.tools[t]!.description.trim()) problems.push(`tools.${t}.description`)
  for (const s of STEPS) if (typeof p?.steps?.[s] !== 'string' || !p.steps[s].trim()) problems.push(`steps.${s}`)
  if (problems.length) throw new Error(`prompts file is missing ${problems.join(', ')}`)
  // Persona texts are dsh templates; a brace group other than a known variable fails prompt assembly.
  for (const key of ['prefix', 'suffix'] as const) {
    const unknown = [...p!.persona![key].matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map(m => m[1]).filter(v => v !== 'model' && v !== 'provider')
    if (unknown.length) throw new Error(`persona.${key} uses {{${unknown[0]}}}, which dsh does not provide`)
  }
  return p as Prompts
}

let cached: { path: string; prompts: Prompts } | undefined
export function loadPrompts(env: NodeJS.ProcessEnv = process.env): Prompts {
  const path = promptsPath(env)
  if (cached?.path !== path) cached = { path, prompts: parsePrompts(readFileSync(path, 'utf8')) }
  return cached.prompts
}
