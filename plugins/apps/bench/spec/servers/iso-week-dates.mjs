// iso-week-dates: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names the standard (ISO 8601 week dates) and does not restate its rules; the
// expected outputs come from the standard.

export const slug = 'iso-week-dates'
export const level = 'hard'
export const split = 'train'
export const label = 'Productivity'
export const standard = true

export const requirement = `**System Scope:** Convert between calendar dates and ISO 8601 week dates, for planning tools that work in ISO weeks.

**Required Capabilities:**

1. **Feature: Date to Week Date**
   - Description: The ISO 8601 week date of a calendar date: its ISO week-numbering year, week number and day of the week (1 to 7), and the week date in ISO 8601 extended form (like \`2026-W05-3\`).
   - Key Inputs: The calendar date in ISO 8601 extended form (YYYY-MM-DD).

2. **Feature: Week Date to Date**
   - Description: The calendar date (YYYY-MM-DD) of an ISO 8601 week date, given in the extended or the basic form. A week that its year does not have is an error.
   - Key Inputs: The week date.

3. **Feature: Weeks in a Year**
   - Description: How many ISO weeks an ISO week-numbering year has.
   - Key Inputs: The year.

Years run from 1 to 9999. An input that is not a valid date or week date is an error.`

export const tools = [
  {
    name: 'to_week_date',
    description: 'The ISO 8601 week date (week-year, week, weekday) of a calendar date.',
    parameters: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD.' } }, required: ['date'] },
  },
  {
    name: 'from_week_date',
    description: 'The calendar date of an ISO 8601 week date (extended or basic form).',
    parameters: { type: 'object', properties: { week_date: { type: 'string', description: 'e.g. 2026-W05-3 or 2026W053.' } }, required: ['week_date'] },
  },
  {
    name: 'weeks_in_year',
    description: 'The number of ISO weeks (52 or 53) of an ISO week-numbering year.',
    parameters: { type: 'object', properties: { year: { type: 'integer', description: 'The year.' } }, required: ['year'] },
  },
]

const DAY = 86_400_000
const utc = (y, m, d) => { const t = new Date(0); t.setUTCFullYear(y, m - 1, d); t.setUTCHours(0, 0, 0, 0); return t.getTime() }
const isoWeekday = t => ((new Date(t).getUTCDay() + 6) % 7) + 1
/** Monday of ISO week 1 of week-year y: the week with the year's first Thursday (holding 4 January). */
const week1 = y => { const jan4 = utc(y, 1, 4); return jan4 - (isoWeekday(jan4) - 1) * DAY }
const weeks = y => (week1(y + 1) - week1(y)) / (7 * DAY)
const pad = (n, w) => String(n).padStart(w, '0')
const year = y => { if (!Number.isInteger(y) || y < 1 || y > 9999) throw new Error('years 1 to 9999 only'); return y }

function date(s) {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) throw new Error(`not a YYYY-MM-DD date: ${s}`)
  const [y, mo, d] = m.slice(1).map(Number)
  year(y)
  const t = utc(y, mo, d), back = new Date(t)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) throw new Error(`no such date: ${s}`)
  return t
}

export const impl = {
  to_week_date: ({ date: s }) => {
    const t = date(s)
    const y = new Date(t).getUTCFullYear()
    const wy = t >= week1(y + 1) ? y + 1 : t < week1(y) ? y - 1 : y
    const week = Math.floor((t - week1(wy)) / (7 * DAY)) + 1, weekday = isoWeekday(t)
    return { week_year: wy, week, weekday, week_date: `${pad(wy, 4)}-W${pad(week, 2)}-${weekday}` }
  },
  from_week_date: ({ week_date }) => {
    const m = String(week_date ?? '').match(/^(\d{4})-W(\d{2})-([1-7])$/) ?? String(week_date ?? '').match(/^(\d{4})W(\d{2})([1-7])$/)
    if (!m) throw new Error(`not an ISO 8601 week date: ${week_date}`)
    const [wy, w, d] = m.slice(1).map(Number)
    year(wy)
    if (w < 1 || w > weeks(wy)) throw new Error(`${wy} has no week ${w}`)
    return { date: new Date(week1(wy) + ((w - 1) * 7 + (d - 1)) * DAY).toISOString().slice(0, 10) }
  },
  weeks_in_year: ({ year: y }) => ({ year: year(y), weeks: weeks(y) }),
}

export const tests = [
  { tool: 'to_week_date', arguments: { date: '2026-11-22' } },
  { tool: 'to_week_date', arguments: { date: '2026-12-31' } },
  { tool: 'to_week_date', arguments: { date: '2027-01-01' } },
  { tool: 'to_week_date', arguments: { date: '2024-12-30' } },
  { tool: 'to_week_date', arguments: { date: '2021-01-03' } },
  { tool: 'to_week_date', arguments: { date: '2008-12-29' } },
  { tool: 'to_week_date', arguments: { date: '2026-13-01' } },
  { tool: 'from_week_date', arguments: { week_date: '2026-W53-7' } },
  { tool: 'from_week_date', arguments: { week_date: '2025-W01-1' } },
  { tool: 'from_week_date', arguments: { week_date: '2020W534' } },
  { tool: 'from_week_date', arguments: { week_date: '2025-W53-1' } },
  { tool: 'from_week_date', arguments: { week_date: '2026-W00-1' } },
  { tool: 'from_week_date', arguments: { week_date: '2009-W01-1' } },
  { tool: 'weeks_in_year', arguments: { year: 2026 } },
  { tool: 'weeks_in_year', arguments: { year: 2025 } },
  { tool: 'weeks_in_year', arguments: { year: 2020 } },
  { tool: 'weeks_in_year', arguments: { year: 2032 } },
  { tool: 'weeks_in_year', arguments: { year: 2004 } },
]
