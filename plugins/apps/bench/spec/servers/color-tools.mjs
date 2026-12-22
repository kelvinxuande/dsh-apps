// color-tools: a written-to-spec server in Tool-Genesis's format (bench/spec/README.md).
// The requirement states every convention the tests rely on; the reference below is the
// source of the expected outputs.

export const slug = 'color-tools'
export const level = 'hard'
export const split = 'train'
export const label = 'Content Creation'

export const requirement = `**System Scope:** A system that converts and compares colors for designers checking web accessibility.

**Required Capabilities:**

1. **Feature: Color Parsing**
   - Description: Read a color and give it back in a canonical form: the lowercase six-digit hex form (\`#1a2b3c\`) and its red, green and blue channels (0–255).
   - Key Inputs: A color, written as a hex color with a leading \`#\` (six digits, or the three-digit short form, where \`#abc\` means \`#aabbcc\`) or as \`rgb(r, g, b)\` with channels 0–255. Letters may be upper or lower case, and spaces inside \`rgb(...)\` are allowed. Named colors (\`red\`) are not accepted. Anything else, including a channel above 255, is an error.

2. **Feature: HSL Conversion**
   - Description: Convert a color (in any form accepted above) to hue, saturation and lightness. Hue is in degrees from 0 to 359, saturation and lightness are percentages, each rounded to the nearest whole number (halves round up); a hue that rounds to 360 is 0. A gray has hue 0 and saturation 0.
   - Key Inputs: The color.

3. **Feature: Contrast Check**
   - Description: The WCAG 2.1 contrast ratio between a text color and a background color, and the rating it earns for normal-size text. Relative luminance is 0.2126 R + 0.7152 G + 0.0722 B over the linearised channels, where a channel c = value/255 is linearised as c/12.92 when c ≤ 0.04045 and ((c + 0.055)/1.055)^2.4 otherwise. The ratio is (lighter + 0.05)/(darker + 0.05), reported rounded to 2 decimals. The rating compares the unrounded ratio: \`enhanced\` at 7 or more, \`minimum\` at 4.5 or more, \`large-only\` at 3 or more, else \`fail\`.
   - Key Inputs: The text color and the background color.

4. **Feature: Color Mixing**
   - Description: Mix two colors channel by channel: each channel is first × (1 − weight) + second × weight, rounded to the nearest whole number (halves round up). The result is given as a lowercase six-digit hex color.
   - Key Inputs: The first color, the second color, and optionally the weight of the second color, from 0 to 1 (0.5 when not given). A weight outside 0–1 is an error.`

export const tools = [
  {
    name: 'parse_color',
    description: 'Parse a hex (#rgb, #rrggbb) or rgb(r, g, b) color into its canonical hex form and channels.',
    parameters: { type: 'object', properties: { color: { type: 'string', description: 'The color, e.g. "#1A2B3C", "#abc" or "rgb(26, 43, 60)".' } }, required: ['color'] },
  },
  {
    name: 'to_hsl',
    description: 'Convert a color to hue (degrees), saturation and lightness (percent), rounded to whole numbers.',
    parameters: { type: 'object', properties: { color: { type: 'string', description: 'The color, in any form parse_color accepts.' } }, required: ['color'] },
  },
  {
    name: 'contrast_ratio',
    description: 'WCAG 2.1 contrast ratio between a text color and a background color, with the rating for normal text.',
    parameters: { type: 'object', properties: { foreground: { type: 'string', description: 'The text color.' }, background: { type: 'string', description: 'The background color.' } }, required: ['foreground', 'background'] },
  },
  {
    name: 'mix_colors',
    description: 'Mix two colors channel by channel; weight is the share of the second color (default 0.5).',
    parameters: { type: 'object', properties: { color1: { type: 'string', description: 'The first color.' }, color2: { type: 'string', description: 'The second color.' }, weight: { type: 'number', description: 'Share of the second color, 0 to 1. Default 0.5.' } }, required: ['color1', 'color2'] },
  },
]

function parse(color) {
  const s = String(color ?? '').trim()
  let m = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i)
  let rgb
  if (m) rgb = m.slice(1).map(h => parseInt(h + h, 16))
  else if ((m = s.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i))) rgb = m.slice(1).map(h => parseInt(h, 16))
  else if ((m = s.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i))) rgb = m.slice(1).map(Number)
  else throw new Error(`not a color: ${s}`)
  if (rgb.some(v => v > 255)) throw new Error('a channel is above 255')
  return rgb
}
const hex = rgb => `#${rgb.map(v => v.toString(16).padStart(2, '0')).join('')}`
const roundHalfUp = x => Math.floor(x + 0.5 + 1e-9)

function hsl([r, g, b]) {
  const [R, G, B] = [r, g, b].map(v => v / 255)
  const max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2, d = max - min
  let h = 0, s = 0
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1))
    if (max === R) h = 60 * (((G - B) / d) % 6)
    else if (max === G) h = 60 * ((B - R) / d + 2)
    else h = 60 * ((R - G) / d + 4)
    if (h < 0) h += 360
  }
  return { h: roundHalfUp(h) % 360, s: roundHalfUp(s * 100), l: roundHalfUp(l * 100) }
}

const lin = v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
export function ratioOf(a, b) { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

export const impl = {
  parse_color: ({ color }) => { const rgb = parse(color); return { hex: hex(rgb), r: rgb[0], g: rgb[1], b: rgb[2] } },
  to_hsl: ({ color }) => hsl(parse(color)),
  contrast_ratio: ({ foreground, background }) => {
    const r = ratioOf(parse(foreground), parse(background))
    const rating = r >= 7 ? 'enhanced' : r >= 4.5 ? 'minimum' : r >= 3 ? 'large-only' : 'fail'
    return { ratio: Math.round(r * 100) / 100, rating }
  },
  mix_colors: ({ color1, color2, weight = 0.5 }) => {
    if (typeof weight !== 'number' || weight < 0 || weight > 1) throw new Error('weight must be between 0 and 1')
    const a = parse(color1), b = parse(color2)
    return { hex: hex(a.map((v, i) => roundHalfUp(v * (1 - weight) + b[i] * weight))) }
  },
}

// Edge pair for the contrast rating, found by search (edgePair): its ratio rounds to 4.50 but is
// below 4.5, so the rating is large-only.
export const tests = [
  { tool: 'parse_color', arguments: { color: '#1A2B3C' } },
  { tool: 'parse_color', arguments: { color: '#fC0' } },
  { tool: 'parse_color', arguments: { color: 'rgb( 255 , 7,  128 )' } },
  { tool: 'parse_color', arguments: { color: 'RGB(0,0,0)' } },
  { tool: 'parse_color', arguments: { color: '#12345' } },
  { tool: 'parse_color', arguments: { color: 'rgb(256, 0, 0)' } },
  { tool: 'parse_color', arguments: { color: 'teal' } },
  { tool: 'to_hsl', arguments: { color: '#ff0000' } },
  { tool: 'to_hsl', arguments: { color: '#808080' } },
  { tool: 'to_hsl', arguments: { color: '#c0ffee' } },
  { tool: 'to_hsl', arguments: { color: 'rgb(250, 3, 4)' } },
  { tool: 'to_hsl', arguments: { color: '#b39' } },
  { tool: 'contrast_ratio', arguments: { foreground: '#000', background: '#fff' } },
  { tool: 'contrast_ratio', arguments: { foreground: '#777777', background: '#ffffff' } },
  { tool: 'contrast_ratio', arguments: { foreground: '__EDGE_FG__', background: '__EDGE_BG__' } },
  { tool: 'contrast_ratio', arguments: { foreground: 'rgb(255,255,255)', background: '#0057b8' } },
  { tool: 'contrast_ratio', arguments: { foreground: '#ffcc00', background: '#ffffff' } },
  { tool: 'mix_colors', arguments: { color1: '#000000', color2: '#ffffff' } },
  { tool: 'mix_colors', arguments: { color1: '#020202', color2: '#030303' } },
  { tool: 'mix_colors', arguments: { color1: '#ff0000', color2: '#0000ff', weight: 0.25 } },
  { tool: 'mix_colors', arguments: { color1: '#abc', color2: 'rgb(0, 0, 0)', weight: 1 } },
  { tool: 'mix_colors', arguments: { color1: '#fff', color2: '#000', weight: 1.5 } },
]

/** A color on white whose ratio rounds to 4.50 but is below 4.5. */
export function edgePair() {
  for (let r = 0; r < 256; r++) for (let g = 0; g < 256; g += 1) {
    const fg = [r, g, 128], x = ratioOf(fg, [255, 255, 255])
    if (x < 4.5 && Math.round(x * 100) / 100 === 4.5) return [hex(fg), '#ffffff']
  }
  throw new Error('no edge pair')
}
