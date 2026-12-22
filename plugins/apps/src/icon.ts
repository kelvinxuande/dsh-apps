/**
 * An app's icon: one glyph in one ink, the same ink for every app, so a row of apps reads as one
 * family. It is drawn on a 36 by 36 canvas with no tile behind it, as dsh's own plugin icons are.
 *
 * The ink is the opposite of the page: ink (#0A0F18) on a light page, white on a dark one. The
 * glyph is stroked in `currentColor`, and the icon's own style sets that colour. The Apps page
 * (client/apps.js) paints the drawing in the Harness's text colour, so there it follows the
 * Harness's Light, Dark or Default setting. Where the icon is shown as an image file (dsh's
 * Plugins page) it cannot read dsh's theme tokens and follows the system's light or dark instead:
 * right under Default, and under a Light or Dark that matches the system.
 *
 * The ink and the pen are fixed here. The glyph is the only thing that differs: a line drawing
 * on a 24 by 24 grid, either one of the glyphs in icons/glyphs.json (a part of the Lucide icon
 * set; icons/LICENSE) or Apps Agent's own, drawn to the same rules.
 *
 * A model draws simple shapes well and long free paths badly, so the rules an own glyph is held
 * to (iconProblems) are the ones that keep it simple: few elements, basic shapes and short paths,
 * inside the grid, no colour, no text. A glyph that ships is not held to them.
 */
import { readFileSync } from 'node:fs'

/** The ink every icon is drawn in: ink on a light page, white on a dark one. */
export const ICON_INK = '<style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style>'
/** The pen every glyph is drawn with: the 24-unit grid placed in the middle of the canvas. */
export const ICON_PEN = '<g transform="translate(6 6)" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">'
const INK = 'currentColor'

let glyphs: Record<string, string> | undefined
function loaded(): Record<string, string> {
  glyphs ??= JSON.parse(readFileSync(new URL('../icons/glyphs.json', import.meta.url), 'utf8')) as Record<string, string>
  return glyphs
}

/** The names of the glyphs that ship with Apps Agent. */
export const glyphNames = (): string[] => Object.keys(loaded())

/** A shipped glyph's elements, on the 24 grid; undefined when there is none of that name. */
export const glyphMarkup = (name: string): string | undefined => loaded()[name]

/** The icon with this glyph (its elements, on the 24 grid) in the family's ink. */
export function iconWith(glyph: string, credit = ''): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36" fill="none">\n  ${credit}${ICON_INK}\n  ${ICON_PEN}${glyph}</g>\n</svg>\n`
}

/** The icon for a glyph that ships with Apps Agent, by its name; undefined when there is none of that name. */
export function namedIcon(name: string): string | undefined {
  const glyph = loaded()[name.trim().toLowerCase()]
  // The glyph's licence asks that its notice goes where the glyph goes.
  return glyph ? iconWith(glyph, `<!-- Glyph "${name.trim().toLowerCase()}" from Lucide (lucide.dev), ISC License -->\n  `) : undefined
}

/** The names nearest to one that is not a glyph: those sharing a word with it, then the rest in order. */
export function nearestGlyphs(name: string, count = 12): string[] {
  const words = name.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2)
  const all = glyphNames()
  const near = all.filter(n => words.some(w => n.includes(w) || w.includes(n)))
  return [...near, ...all.filter(n => !near.includes(n))].slice(0, count)
}

/** The placeholder a scaffold writes when no glyph was named: the title's first letters in the ink. */
export function placeholderIcon(title: string): string {
  const letters = (title.match(/\b[A-Za-z0-9]/g) ?? ['P']).slice(0, 2).join('').toUpperCase()
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36" fill="none">\n  ${ICON_INK}\n  <text x="18" y="24" text-anchor="middle" font-family="-apple-system, Helvetica, Arial, sans-serif" font-size="16" font-weight="700" fill="${INK}">${letters}</text>\n</svg>\n`
}

const isPlaceholderIcon = (svg: string) => /<text[\s>]/.test(svg)

/** An icon on one line, as a screen holds it in `App.app.icon`. */
export const flatIcon = (svg: string) => svg.replace(/\n\s*/g, '').trim()

const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'])
const MAX_ELEMENTS = 8
const MAX_PATH = 160
/** Coordinates an element may name, to stay a unit inside the 24 grid. */
const PLACE = ['x', 'y', 'cx', 'cy', 'x1', 'y1', 'x2', 'y2']

/**
 * What keeps an app's icon from being one of the family: each problem in words Apps Agent can act on.
 * An empty list means the icon is the ink, the pen and a glyph simple enough to read at 44 px.
 */
export function iconProblems(svg: string): string[] {
  if (isPlaceholderIcon(svg)) return ['it is still the placeholder (letters)']
  const problems: string[] = []
  const flat = flatIcon(svg)
  if (!flat.includes(ICON_INK)) problems.push('the ink (the `<style>` line) is not the one the scaffold wrote')
  const start = flat.indexOf(ICON_PEN)
  if (start < 0) return [...problems, 'the glyph is not inside the group the scaffold wrote (the `<g transform="translate(6 6)" …>` line, unchanged)']
  const end = flat.indexOf('</g>', start)
  const glyph = flat.slice(start + ICON_PEN.length, end < 0 ? undefined : end)
  // A glyph that ships was drawn by hand to a stricter standard: the rules below are for Apps Agent's own.
  if (!problems.length && Object.values(loaded()).includes(glyph)) return []
  const outside = (flat.slice(0, start) + (end < 0 ? '' : flat.slice(end + 4))).replace(ICON_INK, '')
  if (/<(?!\/?svg\b)[a-zA-Z]/.test(outside)) problems.push('something is drawn outside the glyph\'s group')
  const elements = [...glyph.matchAll(/<([a-zA-Z]+)\b([^>]*)>/g)]
  if (!elements.length) problems.push('the glyph is empty')
  if (elements.length > MAX_ELEMENTS) problems.push(`the glyph has ${elements.length} elements; ${MAX_ELEMENTS} at most, so it reads at the size of a tile on the Apps page`)
  const foreign = [...new Set(elements.map(e => e[1]).filter(tag => !SHAPES.has(tag)))]
  if (foreign.length) problems.push(`\`<${foreign.join('>`, `<')}>\` is not a shape: use path, rect, circle, ellipse, line, polyline or polygon`)
  for (const [, tag, attrs] of elements) {
    const attr = (name: string) => attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1]
    if (/\sstyle=|\sclass=|\sopacity=|\stransform=|\sfilter=/.test(attrs)) problems.push(`a \`<${tag}>\` carries a style, an opacity or a transform of its own`)
    for (const paint of ['fill', 'stroke']) {
      const value = attr(paint)
      if (value !== undefined && !['none', INK].includes(value)) problems.push(`a \`<${tag}>\` has ${paint}="${value}": a glyph is one colour, the pen's (\`fill="${INK}"\` for a solid dot)`)
    }
    if (attr('stroke-width') !== undefined) problems.push(`a \`<${tag}>\` sets its own stroke width: every line is the pen's`)
    for (const name of PLACE) {
      const value = attr(name)
      if (value !== undefined && !(Number(value) >= 1 && Number(value) <= 23)) problems.push(`a \`<${tag}>\` has ${name}="${value}", outside the grid: keep to 1 to 23`)
    }
    const d = attr('d')
    if (d !== undefined) {
      if (d.length > MAX_PATH) problems.push(`a path is ${d.length} characters long; ${MAX_PATH} at most. Draw it from simpler shapes`)
      const first = d.match(/^\s*[Mm]\s*(-?[\d.]+)[\s,]*(-?[\d.]+)/)
      if (!first) problems.push('a path does not begin with `M x y`')
      else if (![first[1], first[2]].every(v => Number(v) >= 1 && Number(v) <= 23)) problems.push(`a path begins at ${first[1]} ${first[2]}, outside the grid: keep to 1 to 23`)
    }
  }
  return [...new Set(problems)]
}
