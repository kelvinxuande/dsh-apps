/**
 * The playbook's own format, checked in one place: by test/playbook.test.mjs over every file the
 * playbook ships, and by the hand-over item of apps_plan's checklist (plan.ts) over each template
 * or pattern a build wrote, so Apps Agent finds a broken entry before it hands over, not a maintainer's
 * test after it.
 *
 * entry-format.md describes the format: an entry has frontmatter (title, use_when, status, dsh, checked,
 * and evidence with a broken twin when it is `proven`), its headings in order, and a row in
 * SKILL.md's index that carries its use_when word for word and its status. A guide names its
 * sources in place of a trial.
 */
import { readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

/** The playbook skill's folder: SKILL.md, entry-format.md, plan-form.md, patterns/, guides/, and templates/ once a build writes one. */
export const playbookDir = () => fileURLToPath(new URL('../playbook/apps-playbook', import.meta.url))

const guideRanges = {
  research: ['### The pages to look for', "## Don't"],
  design: ['### Plan the screen', '### Where it goes'],
  screen: ['### One operation', '### Layout'],
  layout: ['### Layout', "## Don't"],
  review: ['## Prove it', ''],
} as const

/** Read the canonical guide in sections, so edits to a guide need no second copy. */
export async function guideSection(section: keyof typeof guideRanges | 'recipes') {
  const file = section === 'research' ? 'research' : section === 'recipes' ? 'recipes' : 'screens'
  const path = join(playbookDir(), 'guides', file + '.md')
  const text = await readFile(path, 'utf8')
  if (section === 'recipes') return text.split('\n').filter(line => line.startsWith('### ')).join('\n') + '\nFull guide: ' + path
  const [start, end] = guideRanges[section]
  const from = text.indexOf(start)
  const to = end ? text.indexOf(end, from) : text.length
  if (from < 0 || to <= from) throw new Error('The guide changed. Read ' + path)
  return text.slice(from, to).trim() + '\n\nFull guide: ' + path
}

export const HEADINGS = ['Plan', 'Choose', 'Do', "Don't", 'Fallback', 'Prove it']
/** Entries that carry the plan of a build, in apps_plan's form. */
const PLANNED = /^(templates|apps)\//
const PLAN_PARTS = ['Summary:', 'Bundles:', 'Examples:']
const TARGET = /^(baseline-widely|baseline-20\d\d|desktop)$/
const filled = (v: unknown) => typeof v === 'string' ? v.trim() !== '' && !/^<.*>$/.test(v.trim()) : v !== undefined && v !== null

type Front = Record<string, unknown>

function split(text: string): { front: Front; body: string } | string {
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!m) return 'no frontmatter'
  try { return { front: (parse(m[1]!) ?? {}) as Front, body: m[2]! } } catch (e) { return `frontmatter is not YAML: ${(e as Error).message}` }
}

const indexRow = (index: string, path: string) => index.split('\n').find(l => l.includes(`](${path})`))

/** What is wrong with one entry; `index` is SKILL.md's text, `path` the entry's path in the playbook (patterns/x.md). */
export function entryProblems(path: string, text: string, index: string): string[] {
  const parts = split(text)
  if (typeof parts === 'string') return [parts]
  const { front, body } = parts
  const out: string[] = []
  for (const k of ['title', 'use_when', 'status', 'dsh', 'checked']) if (!filled(front[k])) out.push(`no ${k}`)
  if (!['proposed', 'proven', 'stale', 'retired'].includes(String(front.status))) out.push(`status ${front.status}`)
  if (front.target !== undefined && !TARGET.test(String(front.target))) out.push(`target ${front.target}`)
  if (path.startsWith('templates/') && front.target === undefined) out.push('a template names its target')
  if (front.proven_against !== undefined && !['stand-in', 'real'].includes(String(front.proven_against))) out.push(`proven_against ${front.proven_against}`)
  // A connector's proof says what answered it: a stand-in written from the documentation, or the service itself.
  if (front.status === 'proven' && path.startsWith('connectors/') && front.proven_against === undefined) out.push('a proven connector says what it was proven against (proven_against: stand-in | real)')
  if (front.status === 'proven') {
    const evidence = Array.isArray(front.evidence) ? front.evidence as Record<string, unknown>[] : []
    if (!evidence.length) out.push('proven without evidence')
    for (const e of evidence) {
      for (const k of ['session', 'trial', 'fingerprint']) if (!filled(e?.[k])) out.push(`evidence without ${k}`)
      const twin = e?.twin as Record<string, unknown> | undefined
      if (!twin && e?.broken_copy === 'host') continue // the host's own copy, which the run record holds
      if (!twin) out.push('proven without a broken twin')
      else {
        for (const k of ['trial', 'fingerprint', 'broke', 'failed_on']) if (!filled(twin[k])) out.push(`twin without ${k}`)
        if (twin.trial === e.trial) out.push('the twin is the same trial')
        // The twin is the passing trial run again on a broken copy, so it comes after it.
        if (Number(twin.trial) < Number(e.trial)) out.push('the twin was trialled before the passing trial')
        if (String(twin.fingerprint) === String(e.fingerprint)) out.push('the twin is the same bundle')
      }
    }
  }
  const found = [...body.matchAll(/^## (.+)$/gm)].map(h => h[1]!.trim())
  const required = HEADINGS.filter(h => h !== 'Choose' && (h !== 'Plan' || PLANNED.test(path)))
  if (front.status !== 'retired') for (const h of required) if (!found.includes(h)) out.push(`no "## ${h}"`)
  if (!PLANNED.test(path) && found.includes('Plan')) out.push('only a template or an app has a "## Plan"')
  // The plan is in apps_plan's form, so that one entry's plan can start another build's.
  const plan = body.match(/^## Plan\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1]
  if (plan !== undefined && PLANNED.test(path)) {
    for (const part of PLAN_PARTS) if (!plan.includes(part)) out.push(`the plan has no "${part}"`)
    if (!/→/.test(plan.split('Examples:')[1] ?? '')) out.push('the plan\'s examples are not written as input → expect')
  }
  const known = found.filter(h => HEADINGS.includes(h))
  if (known.join() !== HEADINGS.filter(h => known.includes(h)).join()) out.push('headings out of order')
  const row = indexRow(index, path)
  if (!row) out.push('no index row')
  else {
    if (!row.includes(String(front.use_when))) out.push('index row lacks use_when')
    if (!row.includes(String(front.status))) out.push('index row lacks the status')
  }
  return out
}

/** What is wrong with a guide: general guidance by maintainers, with sources in place of a trial. */
export function guideProblems(path: string, text: string, index: string): string[] {
  const parts = split(text)
  if (typeof parts === 'string') return [parts]
  const { front, body } = parts
  const out: string[] = []
  for (const k of ['title', 'use_when', 'dsh', 'checked']) if (!filled(front[k])) out.push(`no ${k}`)
  if (!Array.isArray(front.sources) || !front.sources.length || !front.sources.every(filled)) out.push('a guide names its sources')
  if (front.status !== undefined || front.evidence !== undefined) out.push('a guide has no status or evidence: it is not an entry')
  for (const h of ['Do', "Don't", 'Fallback', 'Prove it']) if (!new RegExp(`^## ${h}$`, 'm').test(body)) out.push(`no "## ${h}"`)
  const row = indexRow(index, path)
  if (!row) out.push('no index row')
  else if (!row.includes(String(front.use_when))) out.push('index row lacks use_when')
  return out
}

/** The problems put as what to do about them, for the agent that wrote the entry. */
const ADVICE: Record<string, string> = {
  'no index row': 'it has no row in SKILL.md\'s index: add one with its title, its use_when word for word and its status',
  'index row lacks use_when': 'its row in SKILL.md\'s index does not carry its use_when word for word: copy the frontmatter\'s use_when into the row\'s "Use when" cell whole, or shorten both alike',
  'index row lacks the status': 'its row in SKILL.md\'s index does not give the status its frontmatter has',
}

/**
 * What is wrong with a template or pattern the agent wrote, in words it can act on; undefined when
 * `file` is not one (any other file, a guide, the index itself) or it is in order.
 */
export async function playbookEntryProblems(file: string, dir: string = playbookDir()): Promise<string | undefined> {
  const path = relative(dir, file).split(sep).join('/')
  if (!/^(templates|patterns)\/[^/]+\.md$/.test(path)) return undefined
  const [text, index] = await Promise.all([readFile(file, 'utf8'), readFile(`${dir}/SKILL.md`, 'utf8')])
  const found = entryProblems(path, text, index)
  return found.length ? `${path}: ${found.map(p => ADVICE[p] ?? p).join('; ')}` : undefined
}
