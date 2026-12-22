// easter-dates: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names the Gregorian and Julian Easter computus and the Western movable
// feasts without restating them. Its tool and parameter names are camelCase.

export const slug = 'easter-dates'
export const level = 'hard'
export const split = 'test'
export const label = 'Productivity'
export const standard = true

export const requirement = `**System Scope:** Church calendar dates for a parish scheduling app, computed by the ecclesiastical rules (the computus), not by astronomy.

**Required Capabilities:**

1. **Feature: Western Easter**
   - Description: The date of Easter Sunday in a year by the Gregorian computus used by the Western churches, as a Gregorian date (YYYY-MM-DD).
   - Key Inputs: The year.

2. **Feature: Orthodox Easter**
   - Description: The date of Easter Sunday in a year by the Julian computus used by the Eastern Orthodox churches, both as a Julian calendar date and as the same day in the Gregorian calendar (YYYY-MM-DD).
   - Key Inputs: The year.

3. **Feature: Movable Feasts**
   - Description: The Western churches' movable feasts that depend on Easter in a year, as Gregorian dates: Ash Wednesday, Palm Sunday, Good Friday, Easter Sunday, Ascension Day and Pentecost.
   - Key Inputs: The year.

Years from 1583 to 4099 only; any other year, or one that is not a whole number, is an error.`

const year = { type: 'integer', description: 'The year, 1583 to 4099.' }
export const tools = [
  { name: 'westernEaster', description: 'Western (Gregorian computus) Easter Sunday of a year.', parameters: { type: 'object', properties: { year }, required: ['year'] } },
  { name: 'orthodoxEaster', description: 'Orthodox (Julian computus) Easter Sunday of a year, as Julian and Gregorian dates.', parameters: { type: 'object', properties: { year }, required: ['year'] } },
  { name: 'movableFeasts', description: "A year's Western movable feasts: Ash Wednesday, Palm Sunday, Good Friday, Easter, Ascension, Pentecost.", parameters: { type: 'object', properties: { year }, required: ['year'] } },
]

const DAY = 86_400_000
const pad = (n, w = 2) => String(n).padStart(w, '0')
const ymd = (y, m, d) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`
function check(y) { if (!Number.isInteger(y) || y < 1583 || y > 4099) throw new Error('years 1583 to 4099 only'); return y }
/** Anonymous Gregorian algorithm (Meeus/Jones/Butcher). */
function gregorian(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1
  return [month, day]
}
/** Meeus's Julian algorithm. */
function julian(y) {
  const a = y % 4, b = y % 7, c = y % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7
  const month = Math.floor((d + e + 114) / 31), day = ((d + e + 114) % 31) + 1
  return [month, day]
}
const utc = (y, m, d) => { const t = new Date(0); t.setUTCFullYear(y, m - 1, d); return t.getTime() }
const iso = t => { const d = new Date(t); return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) }
const easterT = y => utc(y, ...gregorian(y))

export const impl = {
  westernEaster: ({ year: y }) => ({ year: check(y), date: iso(easterT(y)) }),
  orthodoxEaster: ({ year: y }) => {
    check(y)
    const [m, d] = julian(y), shift = Math.floor(y / 100) - Math.floor(y / 400) - 2 // Julian to Gregorian, March to May
    return { year: y, julianDate: ymd(y, m, d), gregorianDate: iso(utc(y, m, d) + shift * DAY) }
  },
  movableFeasts: ({ year: y }) => {
    const e = easterT(check(y)), at = n => iso(e + n * DAY)
    return { year: y, ashWednesday: at(-46), palmSunday: at(-7), goodFriday: at(-2), easterSunday: at(0), ascensionDay: at(39), pentecost: at(49) }
  },
}

export const tests = [
  { tool: 'westernEaster', arguments: { year: 2026 } },
  { tool: 'westernEaster', arguments: { year: 1818 } },
  { tool: 'westernEaster', arguments: { year: 2038 } },
  { tool: 'westernEaster', arguments: { year: 1954 } },
  { tool: 'westernEaster', arguments: { year: 1981 } },
  { tool: 'westernEaster', arguments: { year: 3000 } },
  { tool: 'westernEaster', arguments: { year: 1582 } },
  { tool: 'orthodoxEaster', arguments: { year: 2026 } },
  { tool: 'orthodoxEaster', arguments: { year: 2024 } },
  { tool: 'orthodoxEaster', arguments: { year: 2100 } },
  { tool: 'orthodoxEaster', arguments: { year: 1700 } },
  { tool: 'orthodoxEaster', arguments: { year: 4100 } },
  { tool: 'movableFeasts', arguments: { year: 2026 } },
  { tool: 'movableFeasts', arguments: { year: 2038 } },
  { tool: 'movableFeasts', arguments: { year: 2024 } },
  { tool: 'movableFeasts', arguments: { year: 2026.5 } },
]
