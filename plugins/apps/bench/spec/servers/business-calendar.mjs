// business-calendar: a written-to-spec server in Tool-Genesis's format (bench/spec/README.md).
// The requirement states every convention the tests rely on; the reference below is the
// source of the expected outputs.

export const slug = 'business-calendar'
export const level = 'hard'
export const split = 'train'
export const label = 'Productivity'

export const requirement = `**System Scope:** A business-day calendar for scheduling: which days are working days, and date arithmetic that skips weekends and holidays.

**Conventions for every capability:** Dates are \`YYYY-MM-DD\` strings (four-digit year, two-digit month and day); anything else, or a date that does not exist (\`2026-02-29\`), is an error. Saturday and Sunday are weekend days. Every capability takes an optional list of holidays, each a date in the same format (an invalid one is an error); a holiday on a weekend changes nothing. A business day is a day that is neither a weekend day nor a holiday.

**Required Capabilities:**

1. **Feature: Business Day Check**
   - Description: Say whether a date is a business day, and if not, why: \`weekend\` or \`holiday\` (a holiday on a weekend is \`weekend\`). For a business day the reason is null.
   - Key Inputs: The date and the holidays.

2. **Feature: Add Business Days**
   - Description: The date a whole number of business days after (or, for a negative number, before) a date. Step one calendar day at a time in that direction and count only business days, until the count is reached. Adding 0 gives the date itself when it is a business day, else the next business day after it. A number that is not a whole number is an error.
   - Key Inputs: The start date, the number of business days, and the holidays.

3. **Feature: Business Days Between**
   - Description: How many business days lie after the start date, up to and including the end date. When the end is before the start, it is the negative of the count from the end to the start, counted the same way; when they are equal it is 0.
   - Key Inputs: The start date, the end date and the holidays.

4. **Feature: Next Business Day**
   - Description: The first business day strictly after a date.
   - Key Inputs: The date and the holidays.`

const holidays = { type: 'array', items: { type: 'string' }, description: 'Holiday dates (YYYY-MM-DD). Optional.' }
export const tools = [
  {
    name: 'is_business_day',
    description: 'Whether a date is a business day, and if not, why (weekend or holiday).',
    parameters: { type: 'object', properties: { date: { type: 'string', description: 'The date, YYYY-MM-DD.' }, holidays }, required: ['date'] },
  },
  {
    name: 'add_business_days',
    description: 'The date a number of business days after (or before, if negative) a date.',
    parameters: { type: 'object', properties: { date: { type: 'string', description: 'The start date, YYYY-MM-DD.' }, days: { type: 'integer', description: 'Business days to add; negative goes back.' }, holidays }, required: ['date', 'days'] },
  },
  {
    name: 'business_days_between',
    description: 'Business days after the start date up to and including the end date (negative when the end is earlier).',
    parameters: { type: 'object', properties: { start_date: { type: 'string', description: 'YYYY-MM-DD.' }, end_date: { type: 'string', description: 'YYYY-MM-DD.' }, holidays }, required: ['start_date', 'end_date'] },
  },
  {
    name: 'next_business_day',
    description: 'The first business day strictly after a date.',
    parameters: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD.' }, holidays }, required: ['date'] },
  },
]

const DAY = 86_400_000
/** Milliseconds at UTC midnight of a YYYY-MM-DD date; throws on a malformed or impossible date. */
function day(s) {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) throw new Error(`not a YYYY-MM-DD date: ${s}`)
  const [y, mo, d] = m.slice(1).map(Number)
  const t = Date.UTC(y, mo - 1, d)
  const back = new Date(t)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) throw new Error(`no such date: ${s}`)
  return t
}
const iso = t => new Date(t).toISOString().slice(0, 10)
const weekend = t => [0, 6].includes(new Date(t).getUTCDay())
const holidaySet = list => new Set((list ?? []).map(h => day(h)))
const isBusiness = (t, hs) => !weekend(t) && !hs.has(t)

export const impl = {
  is_business_day: ({ date, holidays: h }) => {
    const t = day(date), hs = holidaySet(h)
    return { date: iso(t), business_day: isBusiness(t, hs), reason: weekend(t) ? 'weekend' : hs.has(t) ? 'holiday' : null }
  },
  add_business_days: ({ date, days, holidays: h }) => {
    let t = day(date)
    const hs = holidaySet(h)
    if (typeof days !== 'number' || !Number.isInteger(days)) throw new Error('days must be a whole number')
    if (days === 0) { while (!isBusiness(t, hs)) t += DAY; return { date: iso(t) } }
    const step = Math.sign(days) * DAY
    for (let left = Math.abs(days); left > 0;) { t += step; if (isBusiness(t, hs)) left-- }
    return { date: iso(t) }
  },
  business_days_between: ({ start_date, end_date, holidays: h }) => {
    const a = day(start_date), b = day(end_date), hs = holidaySet(h)
    const count = (from, to) => { let n = 0; for (let t = from + DAY; t <= to; t += DAY) if (isBusiness(t, hs)) n++; return n }
    return { business_days: b >= a ? count(a, b) : -count(b, a) }
  },
  next_business_day: ({ date, holidays: h }) => {
    let t = day(date) + DAY
    const hs = holidaySet(h)
    while (!isBusiness(t, hs)) t += DAY
    return { date: iso(t) }
  },
}

export const tests = [
  { tool: 'is_business_day', arguments: { date: '2026-11-21' } },
  { tool: 'is_business_day', arguments: { date: '2026-12-25', holidays: ['2026-12-25'] } },
  { tool: 'is_business_day', arguments: { date: '2026-12-26', holidays: ['2026-12-26'] } },
  { tool: 'is_business_day', arguments: { date: '2026-12-24' } },
  { tool: 'is_business_day', arguments: { date: '2026-02-29' } },
  { tool: 'is_business_day', arguments: { date: '2028-02-29' } },
  { tool: 'is_business_day', arguments: { date: '2026-6-1' } },
  { tool: 'add_business_days', arguments: { date: '2026-11-20', days: 1 } },
  { tool: 'add_business_days', arguments: { date: '2026-11-20', days: 5, holidays: ['2026-11-26'] } },
  { tool: 'add_business_days', arguments: { date: '2026-11-23', days: -1 } },
  { tool: 'add_business_days', arguments: { date: '2026-11-22', days: 0 } },
  { tool: 'add_business_days', arguments: { date: '2026-11-20', days: 0 } },
  { tool: 'add_business_days', arguments: { date: '2026-12-30', days: 3, holidays: ['2027-01-01'] } },
  { tool: 'add_business_days', arguments: { date: '2026-11-20', days: 1.5 } },
  { tool: 'add_business_days', arguments: { date: '2026-11-20', days: 2, holidays: ['2026-11-31'] } },
  { tool: 'business_days_between', arguments: { start_date: '2026-11-20', end_date: '2026-11-27' } },
  { tool: 'business_days_between', arguments: { start_date: '2026-11-27', end_date: '2026-11-20' } },
  { tool: 'business_days_between', arguments: { start_date: '2026-11-21', end_date: '2026-11-22' } },
  { tool: 'business_days_between', arguments: { start_date: '2026-12-24', end_date: '2027-01-04', holidays: ['2026-12-25', '2026-12-26', '2027-01-01'] } },
  { tool: 'next_business_day', arguments: { date: '2026-11-20' } },
  { tool: 'next_business_day', arguments: { date: '2026-11-25', holidays: ['2026-11-26', '2026-11-27'] } },
  { tool: 'next_business_day', arguments: { date: '2026-11-20T10:00' } },
]
