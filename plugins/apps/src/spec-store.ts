/**
 * The descriptions the briefs of a plan name (spec.ts), fetched by the host when the plan is
 * recorded and kept under Apps Agent's home, so that a trial, which has no network, reads them there.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appsHome } from './runtime.js'
import type { Brief, Plan } from './runs.js'
import { parseDescription, SPEC_LIMIT, type Description } from './spec.js'

const fileOf = (url: string, env: NodeJS.ProcessEnv) => join(appsHome(env), 'specs', createHash('sha256').update(url).digest('hex'))

/** A file's page on GitHub as the address of the file itself. */
const rawAddress = (url: string) => url.replace(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:blob|raw)\//, 'https://raw.githubusercontent.com/$1/')

/** The address of a brief's description; undefined when the brief says none was found. */
export const specAddress = (brief: Pick<Brief, 'spec'> | undefined): string | undefined => (/^https:\/\/\S+$/.test(brief?.spec?.trim() ?? '') ? brief!.spec!.trim() : undefined)

const parsed = new Map<string, Description>()

/** A description already kept, or undefined. */
export async function keptDescription(url: string, env: NodeJS.ProcessEnv = process.env): Promise<Description | undefined> {
  const file = fileOf(url, env)
  const known = parsed.get(file)
  if (known) return known
  const text = await readFile(file, 'utf8').catch(() => undefined)
  if (text === undefined) return undefined
  const d = parseDescription(text)
  if ('problem' in d) return undefined
  parsed.set(file, d)
  return d
}

/** Fetch a description and keep it, unless it is kept already. What is wrong with the address, or undefined. */
export async function keepDescription(url: string, o: { fetch?: typeof fetch; signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {}): Promise<string | undefined> {
  const env = o.env ?? process.env
  if (await keptDescription(url, env)) return undefined
  let text: string
  try {
    const late = AbortSignal.timeout(60_000)
    const response = await (o.fetch ?? fetch)(rawAddress(url), { signal: o.signal ? AbortSignal.any([o.signal, late]) : late, redirect: 'follow', headers: { accept: 'application/json, application/yaml, text/plain, */*' } })
    if (!response.ok) return `it answered HTTP ${response.status}`
    const parts: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body ?? []) {
      size += chunk.length
      if (size > SPEC_LIMIT) return `it is larger than ${SPEC_LIMIT / 1_000_000} MB`
      parts.push(chunk as Uint8Array)
    }
    text = Buffer.concat(parts).toString('utf8')
  } catch (e) { return `it could not be fetched (${String((e as Error).message).slice(0, 160)})` }
  const d = parseDescription(text)
  if ('problem' in d) return d.problem
  const file = fileOf(url, env)
  await mkdir(join(appsHome(env), 'specs'), { recursive: true })
  await writeFile(file, text)
  parsed.set(file, d)
  return undefined
}

export function specAddresses(brief: Brief | undefined): string[] {
  return [...new Set([brief, ...(brief?.surfaces ?? [])].map(specAddress).filter((url): url is string => Boolean(url)))]
}

/** The descriptions of a plan's bundles that are kept here. */
export async function planDescriptions(plan: Pick<Plan, 'bundles'> | undefined): Promise<Description[]> {
  const urls = [...new Set((plan?.bundles ?? []).flatMap(b => specAddresses(b.brief)))]
  return (await Promise.all(urls.map(u => keptDescription(u)))).filter((d): d is Description => Boolean(d))
}
