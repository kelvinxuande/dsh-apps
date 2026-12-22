// date-arith: a written-to-spec server in Tool-Genesis's format (bench/spec/README.md).
// The requirement states every convention the tests rely on: month-end clamping, how a
// difference is split into years, months and days, and the 29 February birthday rule.

export const slug = 'date-arith'
export const level = 'hard'
export const split = 'test'
export const label = 'Productivity'

export const requirement = `**System Scope:** Calendar arithmetic for a contracts and HR system, on dates in the proleptic Gregorian calendar.

**Required Capabilities:**

1. **Feature: Add Months**
   - Description: The date a whole number of months (negative to go back) after a date. When the target month is shorter, the day is clamped to its last day (2024-01-31 plus 1 month is 2024-02-29).
   - Key Inputs: The date and the number of months.

2. **Feature: Date Difference**
   - Description: The time from a start date to an end date as years, months and days, and as a total number of days. The months are the largest whole number n such that the start plus n months (as Add Months computes it) is not after the end; those n months are split into years and months, and the days are what remains after them. When the end is before the start, every number is the negative of the difference from the end to the start.
   - Key Inputs: The start date and the end date.

3. **Feature: Age**
   - Description: A person's age in whole years on a date, the date of their next birthday strictly after that date, and the number of days until it. Someone born on 29 February has their birthday on 1 March in years that are not leap years. A date before the birth date is an error.
   - Key Inputs: The birth date and the date to compute the age on.

Dates are \`YYYY-MM-DD\` with years 0001 to 9999; anything else, or a date that does not exist, is an error. A number of months that is not a whole number is an error.`

const date = what => ({ type: 'string', description: `${what}, YYYY-MM-DD.` })
export const tools = [
  { name: 'add_months', description: 'A date plus a whole number of months, clamped to the end of a shorter month.', parameters: { type: 'object', properties: { date: date('The date'), months: { type: 'integer', description: 'Months to add; negative goes back.' } }, required: ['date', 'months'] } },
  { name: 'date_difference', description: 'Years, months, days and total days from a start date to an end date.', parameters: { type: 'object', properties: { start: date('The start date'), end: date('The end date') }, required: ['start', 'end'] } },
  { name: 'age_on', description: 'Age in whole years on a date, the next birthday and the days until it.', parameters: { type: 'object', properties: { birth_date: date('The birth date'), on_date: date('The date to compute the age on') }, required: ['birth_date', 'on_date'] } },
]

const DAY = 86_400_000
const pad = (n, w = 2) => String(n).padStart(w, '0')
const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
const dim = (y, m) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
const fmt = ({ y, m, d }) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`
const ms = ({ y, m, d }) => { const t = new Date(0); t.setUTCFullYear(y, m - 1, d); return t.getTime() }
const cmp = (a, b) => ms(a) - ms(b)
function parse(s) {
  const x = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!x) throw new Error(`not a YYYY-MM-DD date: ${s}`)
  const [y, m, d] = x.slice(1).map(Number)
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > dim(y, m)) throw new Error(`no such date: ${s}`)
  return { y, m, d }
}
function addMonths(a, n) {
  const k = a.y * 12 + (a.m - 1) + n, y = Math.floor(k / 12), m = (k % 12) + 1
  if (y < 1 || y > 9999) throw new Error('result outside years 0001 to 9999')
  return { y, m, d: Math.min(a.d, dim(y, m)) }
}
function diff(a, b) {
  let n = (b.y - a.y) * 12 + (b.m - a.m) + 1
  while (cmp(addMonths(a, n), b) > 0) n--
  const days = (ms(b) - ms(addMonths(a, n))) / DAY
  return { years: Math.floor(n / 12), months: n % 12, days, total_days: (ms(b) - ms(a)) / DAY }
}
const birthday = (b, y) => (b.m === 2 && b.d === 29 && !leap(y) ? { y, m: 3, d: 1 } : { y, m: b.m, d: b.d })

export const impl = {
  add_months: ({ date: s, months }) => {
    if (!Number.isInteger(months)) throw new Error(`months must be a whole number: ${months}`)
    return { date: fmt(addMonths(parse(s), months)) }
  },
  date_difference: ({ start, end }) => {
    const a = parse(start), b = parse(end)
    if (cmp(b, a) >= 0) return diff(a, b)
    const r = diff(b, a), neg = v => (v === 0 ? 0 : -v)
    return { years: neg(r.years), months: neg(r.months), days: neg(r.days), total_days: neg(r.total_days) }
  },
  age_on: ({ birth_date, on_date }) => {
    const b = parse(birth_date), on = parse(on_date)
    if (cmp(on, b) < 0) throw new Error('the date is before the birth date')
    let years = on.y - b.y
    if (cmp(birthday(b, on.y), on) > 0) years--
    let next = birthday(b, on.y)
    if (cmp(next, on) <= 0) next = birthday(b, on.y + 1)
    return { age: years, next_birthday: fmt(next), days_until: (ms(next) - ms(on)) / DAY }
  },
}

export const tests = [
  { tool: 'add_months', arguments: { date: '2024-01-31', months: 1 } },
  { tool: 'add_months', arguments: { date: '2023-01-31', months: 1 } },
  { tool: 'add_months', arguments: { date: '2024-03-31', months: -1 } },
  { tool: 'add_months', arguments: { date: '2024-02-29', months: 12 } },
  { tool: 'add_months', arguments: { date: '2025-11-30', months: 3 } },
  { tool: 'add_months', arguments: { date: '2026-01-15', months: -25 } },
  { tool: 'add_months', arguments: { date: '2026-01-15', months: 1.5 } },
  { tool: 'add_months', arguments: { date: '2026-02-29', months: 1 } },
  { tool: 'date_difference', arguments: { start: '2024-01-31', end: '2024-03-01' } },
  { tool: 'date_difference', arguments: { start: '2020-02-29', end: '2024-02-28' } },
  { tool: 'date_difference', arguments: { start: '2024-03-01', end: '2024-01-31' } },
  { tool: 'date_difference', arguments: { start: '1999-12-31', end: '2026-11-23' } },
  { tool: 'date_difference', arguments: { start: '2026-1-5', end: '2026-02-01' } },
  { tool: 'age_on', arguments: { birth_date: '2000-02-29', on_date: '2025-02-28' } },
  { tool: 'age_on', arguments: { birth_date: '2000-02-29', on_date: '2025-03-01' } },
  { tool: 'age_on', arguments: { birth_date: '2000-02-29', on_date: '2027-12-31' } },
  { tool: 'age_on', arguments: { birth_date: '1990-11-23', on_date: '2026-11-23' } },
  { tool: 'age_on', arguments: { birth_date: '2026-12-01', on_date: '2026-11-23' } },
]
