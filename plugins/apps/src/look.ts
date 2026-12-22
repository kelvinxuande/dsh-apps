/**
 * The look: what a picture of an app's screen shows that no step can. A screen trial drives the
 * screen and reads its text (screen.ts), so it catches a control that does nothing and a result
 * that never comes. It cannot see a label cut in half, a button under another, a value in grey on
 * grey, or a screen that only works wide. The builder's own model is asked to look at the trial's
 * pictures, and on a Harness whose model reads no pictures that is the end of it: the report then
 * says the look was not checked.
 *
 * Here a model that does read pictures is asked instead: the one the mode row names
 * (`look: "<provider>/<model>"`), else the Harness's own when it takes images. It is shown the pictures and the
 * screen the user agreed to (the plan's contract, runs.ts), and answers with faults, each naming
 * one picture and one control or wording of the contract.
 *
 * It never gates anything. A model's opinion of a screen is not a check: it cannot be run again
 * with the same answer, and an app that works is not to be held back by one. The faults are advice
 * for the builder, who looks at the named picture and decides; the checklist's item for looking at
 * the screen is optional, and this ticks it as a read_image of the pictures does.
 */
import type { ScreenContract } from './runs.js'

/** One fault a picture shows, as the look reports it. */
export interface Finding {
  /** The picture it is in, by the name the trial gave it (`wide-light`, `wide-dark`, `narrow-light`). */
  picture: string
  /** What is wrong, in one sentence. */
  what: string
  /** The control or the wording it is about, as the contract names it; empty when it is the screen as a whole. */
  where?: string
}

export const LOOK_SYSTEM = `You look at pictures of one screen inside an application and report what is wrong with it. The screen belongs to an app the user asked for; another agent built it and cannot see pictures.

You are shown the controls and the wording the screen was agreed to have, and one or more pictures of it: the window a user has (wide, in light and in dark) and a narrow one.

Report only what a picture shows. For each fault, name the picture it is in and the control or the wording it is about.

Report:
- a control or a line of the agreed wording that is not there to be seen, or is covered by something else;
- text cut off, overlapping, or running outside its box or the panel;
- text or a control too faint to read against what is behind it;
- a control or a result that the narrow picture cuts off or stacks so that it cannot be used;
- a picture in dark where the text, a field or a surface stayed light, or the other way about;
- anything a user could not operate as it stands.

Do not report:
- what you cannot see in a picture: whether a button works, what a service answered, how fast it is;
- taste: the choice of colour, spacing or wording where it is readable and whole;
- what the agreed screen does not name: a control you would have added, a feature you would have wanted.

Answer with one JSON object and nothing else:
{"findings": [{"picture": "<the picture's name>", "what": "<one sentence>", "where": "<the control or wording, as given above>"}]}
An empty list means the pictures show nothing wrong.`

/** What the look is shown about the screen: the contract, and which pictures follow. */
export function lookPrompt(opts: { app: string; screen?: ScreenContract; pictures: readonly { name: string; width: number; scheme: string }[] }): string {
  const s = opts.screen
  return [
    `The app: ${opts.app}`,
    ...(s?.controls.length ? ['', 'The controls the screen was agreed to have:', ...s.controls.map(c => `- ${c.label}: ${c.kind}${c.options?.length ? ` (${c.options.join(', ')})` : ''}`)] : []),
    ...(s?.shows.length ? ['', `The wording the screen puts on the page: ${s.shows.join('; ')}`] : []),
    '', `The pictures, in this order: ${opts.pictures.map(p => `${p.name} (${p.width} px wide, ${p.scheme})`).join(', ')}.`,
  ].join('\n')
}

const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')

/**
 * The findings of an answer, kept to what was asked for: each names one of the pictures sent, and
 * says what is wrong. A finding about a picture that was not sent is dropped, as is one with no
 * words; `problem` says why an answer could not be read at all.
 */
export function parseFindings(text: string, pictures: readonly string[]): { findings: Finding[] } | { problem: string } {
  let v: Record<string, unknown>
  try { v = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown> } catch { return { problem: 'its answer was not one JSON object' } }
  if (!Array.isArray(v.findings)) return { problem: 'its answer has no "findings" list' }
  const named = (p: string) => pictures.find(x => x.toLowerCase() === p.toLowerCase()) ?? (pictures.length === 1 ? pictures[0] : undefined)
  const findings = (v.findings as Record<string, unknown>[]).map(f => {
    const picture = named(str(f?.picture))
    const what = str(f?.what)
    const where = str(f?.where)
    return picture && what ? { picture, what, ...(where ? { where } : {}) } : undefined
  }).filter((f): f is Finding => Boolean(f)).slice(0, 12)
  return { findings }
}

/** What the builder is told: the faults, picture by picture, and that they are advice and no gate. */
export function lookText(findings: readonly Finding[], pictures: readonly { name: string; path: string }[], model: string): string {
  if (!findings.length) return `looked at ${pictures.length === 1 ? 'the picture' : `${pictures.length} pictures`} of the screen with ${model}: nothing wrong was reported. The look is one model's reading of a picture, not a check: say in your report that the screen was looked at this way.`
  const lines = [`looked at ${pictures.length === 1 ? 'the picture' : `${pictures.length} pictures`} of the screen with ${model}. What it reports:`]
  for (const f of findings) lines.push(`- ${f.picture}${f.where ? ` — ${f.where}` : ''}: ${f.what}`)
  lines.push('what to do: these are one model\'s reading of a picture, not a check: nothing is held to them. Open the picture named, or trial the screen again after a change, and go through *Look at it* in the screens guide (playbook guides/screens.md). A fault that is about a control or wording the plan does not name is not yours to fix: tell the user instead.')
  for (const p of pictures) lines.push(`picture ${p.name}: ${p.path}`)
  return lines.join('\n')
}

/** Asks a model that reads pictures: its answer, and which model gave it. */
export type Look = (system: string, user: string, pictures: readonly { name: string; path: string }[]) => Promise<{ text: string; model: string }>
