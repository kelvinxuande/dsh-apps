// us-federal-holidays: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// Unlike the written-to-spec servers, the requirement names the standard it follows and does not
// restate its rules, as a real request would: the expected outputs come from the standard
// (5 U.S.C. 6103(a) and OPM's rule for holidays on a weekend, 5 U.S.C. 6103(b) / E.O. 11582).

export const slug = 'us-federal-holidays'
export const level = 'hard'
export const split = 'train'
export const label = 'Productivity'
export const standard = true

export const requirement = `**System Scope:** A calendar of United States federal holidays for scheduling around days federal offices are closed. It covers the legal public holidays of 5 U.S.C. 6103(a), for the years 2000 to 2100, with the dates they are observed by federal employees under OPM's rules for holidays that fall on a weekend.

**Required Capabilities:**

1. **Feature: Holidays of a Year**
   - Description: Every legal public holiday whose observed date falls in the given year, in date order. Each has its name as written in 5 U.S.C. 6103(a), its legal date, and its observed date (YYYY-MM-DD).
   - Key Inputs: The year.

2. **Feature: Holiday Check**
   - Description: Whether federal offices are closed for a holiday on a date, that is, whether the date is the observed date of a legal public holiday, and if so, which.
   - Key Inputs: The date (YYYY-MM-DD).

3. **Feature: Next Holiday**
   - Description: The first observed holiday strictly after a date, with its name, legal date and observed date.
   - Key Inputs: The date (YYYY-MM-DD).

Dates outside 2000 to 2100, and anything that is not a real YYYY-MM-DD date, are errors.`

export const tools = [
  {
    name: 'list_federal_holidays',
    description: 'The legal public holidays observed in a year, with legal and observed dates.',
    parameters: { type: 'object', properties: { year: { type: 'integer', description: 'The year, 2000 to 2100.' } }, required: ['year'] },
  },
  {
    name: 'is_federal_holiday',
    description: 'Whether a date is the observed date of a federal holiday, and which.',
    parameters: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD.' } }, required: ['date'] },
  },
  {
    name: 'next_federal_holiday',
    description: 'The first observed federal holiday strictly after a date.',
    parameters: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD.' } }, required: ['date'] },
  },
]

const DAY = 86_400_000
const iso = t => new Date(t).toISOString().slice(0, 10)
const utc = (y, m, d) => Date.UTC(y, m - 1, d)
/** The n-th (1-based) given weekday of a month; n = -1 is the last. */
function nth(y, m, weekday, n) {
  if (n > 0) { const first = utc(y, m, 1); const shift = (weekday - new Date(first).getUTCDay() + 7) % 7; return first + (shift + 7 * (n - 1)) * DAY }
  const last = utc(y, m + 1, 0); const shift = (new Date(last).getUTCDay() - weekday + 7) % 7; return last - shift * DAY
}
/** Legal dates of the 6103(a) holidays in a year. Juneteenth from 2021 (Pub. L. 117-17). */
function legal(y) {
  const list = [
    ["New Year's Day", utc(y, 1, 1)],
    ['Birthday of Martin Luther King, Jr.', nth(y, 1, 1, 3)],
    ["Washington's Birthday", nth(y, 2, 1, 3)],
    ['Memorial Day', nth(y, 5, 1, -1)],
    ...(y >= 2021 ? [['Juneteenth National Independence Day', utc(y, 6, 19)]] : []),
    ['Independence Day', utc(y, 7, 4)],
    ['Labor Day', nth(y, 9, 1, 1)],
    ['Columbus Day', nth(y, 10, 1, 2)],
    ['Veterans Day', utc(y, 11, 11)],
    ['Thanksgiving Day', nth(y, 11, 4, 4)],
    ['Christmas Day', utc(y, 12, 25)],
  ]
  return list
}
/** Saturday holidays are observed the Friday before, Sunday ones the Monday after. */
const observedOf = t => { const wd = new Date(t).getUTCDay(); return wd === 6 ? t - DAY : wd === 0 ? t + DAY : t }
/** Every holiday (legal and observed dates) with its observed date in year y. */
function observedIn(y) {
  const all = []
  for (const yy of [y - 1, y, y + 1]) for (const [name, t] of legal(yy)) all.push({ name, legal_date: iso(t), observed_date: iso(observedOf(t)), t: observedOf(t) })
  return all.filter(h => new Date(h.t).getUTCFullYear() === y).sort((a, b) => a.t - b.t)
}
function day(s) {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) throw new Error(`not a YYYY-MM-DD date: ${s}`)
  const [y, mo, d] = m.slice(1).map(Number), t = utc(y, mo, d), back = new Date(t)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) throw new Error(`no such date: ${s}`)
  if (y < 2000 || y > 2100) throw new Error('years 2000 to 2100 only')
  return t
}
const strip = ({ name, legal_date, observed_date }) => ({ name, legal_date, observed_date })

export const impl = {
  list_federal_holidays: ({ year }) => {
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('years 2000 to 2100 only')
    return { year, holidays: observedIn(year).map(strip) }
  },
  is_federal_holiday: ({ date }) => {
    const t = day(date)
    const h = observedIn(new Date(t).getUTCFullYear()).find(x => x.t === t)
    return h ? { date: iso(t), holiday: true, ...strip(h) } : { date: iso(t), holiday: false }
  },
  next_federal_holiday: ({ date }) => {
    const t = day(date), y = new Date(t).getUTCFullYear()
    const h = [...observedIn(y), ...observedIn(y + 1)].find(x => x.t > t)
    return strip(h)
  },
}

export const tests = [
  { tool: 'list_federal_holidays', arguments: { year: 2021 } },
  { tool: 'list_federal_holidays', arguments: { year: 2022 } },
  { tool: 'list_federal_holidays', arguments: { year: 2020 } },
  { tool: 'list_federal_holidays', arguments: { year: 2026 } },
  { tool: 'list_federal_holidays', arguments: { year: 1999 } },
  { tool: 'is_federal_holiday', arguments: { date: '2021-12-31' } },
  { tool: 'is_federal_holiday', arguments: { date: '2022-01-01' } },
  { tool: 'is_federal_holiday', arguments: { date: '2026-07-03' } },
  { tool: 'is_federal_holiday', arguments: { date: '2026-07-04' } },
  { tool: 'is_federal_holiday', arguments: { date: '2026-11-26' } },
  { tool: 'is_federal_holiday', arguments: { date: '2027-06-18' } },
  { tool: 'is_federal_holiday', arguments: { date: '2020-06-19' } },
  { tool: 'is_federal_holiday', arguments: { date: '2026-02-30' } },
  { tool: 'next_federal_holiday', arguments: { date: '2026-11-22' } },
  { tool: 'next_federal_holiday', arguments: { date: '2026-12-25' } },
  { tool: 'next_federal_holiday', arguments: { date: '2027-12-30' } },
  { tool: 'next_federal_holiday', arguments: { date: '2028-05-29' } },
  { tool: 'next_federal_holiday', arguments: { date: '2032-12-01' } },
]
