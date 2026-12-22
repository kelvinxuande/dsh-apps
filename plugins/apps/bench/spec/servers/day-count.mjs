// day-count: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names the ISDA 2006 Definitions, section 4.16, for the day count fractions,
// and the usual backward schedule generation and business day conventions for coupon dates,
// and does not restate them. It states only the formats, the rounding of money, and the scope
// (ACT/ACT ICMA within one regular period). The fractions, accrued amounts and schedules were
// cross-checked against QuantLib 1.44 (Thirty360 BondBasis / European / ISDA, Actual360,
// Actual365Fixed, ActualActual ISDA / ISMA, Schedule with DateGeneration.Backward): every
// fraction agrees, and every schedule except where the end-of-month rule starts. QuantLib starts
// it on a maturity that is the last business day of its month (2027-07-30, a Friday); the
// requirement says the last day of the month, and one test holds it to that.

export const slug = 'day-count'
export const level = 'hard'
export const split = 'train'
export const label = 'Finance'
export const standard = true

export const requirement = `**System Scope:** Fixed-income calculations for a bond desk: day count fractions exactly as the ISDA 2006 Definitions (section 4.16) define them, accrued interest, and coupon schedules generated the way bond and swap systems do (backward from maturity, with the business day conventions bond markets use). Implement it with no third-party packages.

**Required Capabilities:**

1. **Feature: Year Fraction**
   - Description: The day count fraction between two dates under a convention, and the number of days in its numerator (the convention's day count). The conventions are \`30/360\` (4.16(f), also called Bond Basis), \`30E/360\` (4.16(g), Eurobond Basis), \`30E/360 ISDA\` (4.16(h)), \`ACT/360\` (4.16(e)), \`ACT/365F\` (4.16(d), Fixed), \`ACT/ACT ISDA\` (4.16(b)) and \`ACT/ACT ICMA\` (4.16(c)). \`30E/360 ISDA\` needs the maturity (termination) date. \`ACT/ACT ICMA\` needs the regular coupon period that contains both dates and the number of coupons a year; dates outside that period are an error.
   - Key Inputs: The convention, the start and end dates, and when the convention needs them: the maturity date, the coupon period's start and end, and the coupon frequency.

2. **Feature: Accrued Interest**
   - Description: The interest accrued on a bond from the start of its current coupon period to a settlement date: the face value times the annual coupon rate times the year fraction from the period start to the settlement date under the bond's convention (for \`ACT/ACT ICMA\` the period is the current coupon period). Settlement must be within the period (on its start, the accrued interest is zero; on its end, it is an error).
   - Key Inputs: The convention, the face value, the annual coupon rate in percent, the coupon period's start and end, the settlement date, the coupon frequency, and the maturity date (optional, for \`30E/360 ISDA\`).

3. **Feature: Coupon Schedule**
   - Description: The coupon dates of a bond from its effective date to its maturity: generated backward from the maturity in steps of 12/frequency months, so that any short stub is the first period, then each date moved to a business day by the business day convention (\`unadjusted\`, \`following\`, \`modified_following\` or \`preceding\`). With the end-of-month rule on and a maturity on the last day of its month, every generated date is the last day of its month. Business days are Monday to Friday except the holidays given. Returns the unadjusted dates and the adjusted dates (both from the effective date to the maturity, both ends included and adjusted like the others) and the number of coupon periods.
   - Key Inputs: The effective date, the maturity date, the coupon frequency, the business day convention, the holidays (optional) and the end-of-month rule (optional, off by default).

**Formats:** Dates are \`YYYY-MM-DD\` and must exist. A coupon frequency is 1, 2, 4 or 12 coupons a year. An end date before its start date is an error; equal dates give 0. For a coupon schedule, a maturity on or before the effective date is an error. Year fractions are returned unrounded. Money is exact to the cent: the accrued interest is rounded half up to the cent and returned as a string with 2 decimals (\`"1234.57"\`). An unknown convention is an error.`

const date = what => ({ type: 'string', description: `${what}, YYYY-MM-DD.` })
const convention = { type: 'string', description: 'Day count convention: 30/360, 30E/360, 30E/360 ISDA, ACT/360, ACT/365F, ACT/ACT ISDA or ACT/ACT ICMA.' }
const frequency = { type: 'integer', description: 'Coupons a year: 1, 2, 4 or 12.' }
export const tools = [
  {
    name: 'year_fraction',
    description: 'The ISDA 2006 day count fraction between two dates, and its day count.',
    parameters: { type: 'object', properties: { convention, start: date('Start date'), end: date('End date'), maturity: date('Maturity date (30E/360 ISDA)'), period_start: date('Coupon period start (ACT/ACT ICMA)'), period_end: date('Coupon period end (ACT/ACT ICMA)'), frequency }, required: ['convention', 'start', 'end'] },
  },
  {
    name: 'accrued_interest',
    description: 'Interest accrued from the coupon period start to settlement.',
    parameters: { type: 'object', properties: { convention, face_value: { type: 'number', description: 'Face (nominal) value.' }, coupon_rate: { type: 'number', description: 'Annual coupon rate in percent, e.g. 4.25.' }, period_start: date('Coupon period start'), period_end: date('Coupon period end'), settlement: date('Settlement date'), frequency, maturity: date('Maturity date (30E/360 ISDA)') }, required: ['convention', 'face_value', 'coupon_rate', 'period_start', 'period_end', 'settlement', 'frequency'] },
  },
  {
    name: 'coupon_schedule',
    description: 'Coupon dates generated backward from maturity, adjusted to business days.',
    parameters: { type: 'object', properties: { effective: date('Effective (issue) date'), maturity: date('Maturity date'), frequency, business_day_convention: { type: 'string', description: 'unadjusted, following, modified_following or preceding.' }, holidays: { type: 'array', items: { type: 'string' }, description: 'Holiday dates, YYYY-MM-DD.' }, end_of_month: { type: 'boolean', description: 'End-of-month rule, default false.' } }, required: ['effective', 'maturity', 'frequency', 'business_day_convention'] },
  },
]

const pad = (n, w = 2) => String(n).padStart(w, '0')
const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
const dim = (y, m) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
const dayNo = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
const fromDayNo = n => { const t = new Date(n * 86_400_000); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() } }
const fmt = n => { const { y, m, d } = fromDayNo(n); return `${pad(y, 4)}-${pad(m)}-${pad(d)}` }
function parseDate(s, what) {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) throw new Error(`${what} is not a YYYY-MM-DD date: ${s}`)
  const [y, mo, d] = m.slice(1).map(Number)
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > dim(y, mo)) throw new Error(`no such date: ${s}`)
  return dayNo(y, mo, d)
}
function freqOf(f) {
  if (![1, 2, 4, 12].includes(f)) throw new Error(`frequency must be 1, 2, 4 or 12: ${f}`)
  return f
}
const isLastOfMonth = n => { const { y, m, d } = fromDayNo(n); return d === dim(y, m) }
const isLastOfFeb = n => { const { m } = fromDayNo(n); return m === 2 && isLastOfMonth(n) }
const thirty = (a, b, d1, d2) => 360 * (b.y - a.y) + 30 * (b.m - a.m) + (d2 - d1)

const CONVENTIONS = ['30/360', '30E/360', '30E/360 ISDA', 'ACT/360', 'ACT/365F', 'ACT/ACT ISDA', 'ACT/ACT ICMA']
function normConvention(c) {
  const k = String(c ?? '').trim().toUpperCase()
  const hit = CONVENTIONS.find(x => x === k)
  if (!hit) throw new Error(`unknown convention: ${c}`)
  return hit
}

/** [fraction, days] for start..end (day numbers), per ISDA 2006 4.16. */
function fraction(conv, s, e, opts) {
  if (e < s) throw new Error('the end date is before the start date')
  const a = fromDayNo(s), b = fromDayNo(e)
  switch (conv) {
    case '30/360': {
      const d1 = Math.min(a.d, 30), d2 = b.d === 31 && d1 >= 30 ? 30 : b.d
      const days = thirty(a, b, d1, d2); return [days / 360, days]
    }
    case '30E/360': {
      const days = thirty(a, b, Math.min(a.d, 30), Math.min(b.d, 30)); return [days / 360, days]
    }
    case '30E/360 ISDA': {
      if (opts.maturity === undefined) throw new Error('30E/360 ISDA needs the maturity date')
      const mat = parseDate(opts.maturity, 'the maturity date')
      const d1 = isLastOfMonth(s) ? 30 : a.d
      const d2 = isLastOfMonth(e) && !(e === mat && b.m === 2) ? 30 : b.d
      const days = thirty(a, b, d1, d2); return [days / 360, days]
    }
    case 'ACT/360': return [(e - s) / 360, e - s]
    case 'ACT/365F': return [(e - s) / 365, e - s]
    case 'ACT/ACT ISDA': {
      if (a.y === b.y) return [(e - s) / (leap(a.y) ? 366 : 365), e - s]
      let f = (dayNo(a.y + 1, 1, 1) - s) / (leap(a.y) ? 366 : 365) + (b.y - a.y - 1) + (e - dayNo(b.y, 1, 1)) / (leap(b.y) ? 366 : 365)
      return [f, e - s]
    }
    case 'ACT/ACT ICMA': {
      if (opts.period_start === undefined || opts.period_end === undefined || opts.frequency === undefined) throw new Error('ACT/ACT ICMA needs the coupon period and the frequency')
      const ps = parseDate(opts.period_start, 'the period start'), pe = parseDate(opts.period_end, 'the period end'), f = freqOf(opts.frequency)
      if (pe <= ps) throw new Error('the coupon period ends before it starts')
      if (s < ps || e > pe) throw new Error('ACT/ACT ICMA: both dates must be within the coupon period')
      return [(e - s) / (f * (pe - ps)), e - s]
    }
  }
}

// ---- Schedules ----
function addMonths(n, k, eom) {
  const { y, m, d } = fromDayNo(n)
  const t = (y * 12 + (m - 1)) + k, Y = Math.floor(t / 12), M = (t % 12) + 1
  return dayNo(Y, M, eom ? dim(Y, M) : Math.min(d, dim(Y, M)))
}
const BDC = ['unadjusted', 'following', 'modified_following', 'preceding']
function adjuster(conv, holidays) {
  const hol = new Set(holidays.map(h => parseDate(h, 'a holiday')))
  const business = n => { const w = (((n + 4) % 7) + 7) % 7; return w !== 0 && w !== 6 && !hol.has(n) }
  const fwd = n => { while (!business(n)) n++; return n }, back = n => { while (!business(n)) n--; return n }
  return n => {
    if (conv === 'unadjusted') return n
    if (conv === 'following') return fwd(n)
    if (conv === 'preceding') return back(n)
    const f = fwd(n); return fromDayNo(f).m === fromDayNo(n).m ? f : back(n)
  }
}

export const impl = {
  year_fraction: ({ convention, start, end, maturity, period_start, period_end, frequency }) => {
    const conv = normConvention(convention)
    const [year_fraction, days] = fraction(conv, parseDate(start, 'the start date'), parseDate(end, 'the end date'), { maturity, period_start, period_end, frequency })
    return { year_fraction, days }
  },
  accrued_interest: ({ convention, face_value, coupon_rate, period_start, period_end, settlement, frequency, maturity }) => {
    const conv = normConvention(convention)
    if (typeof face_value !== 'number' || !(face_value > 0)) throw new Error(`face_value must be a positive number: ${face_value}`)
    if (typeof coupon_rate !== 'number' || coupon_rate < 0) throw new Error(`coupon_rate must be a number of percent, not negative: ${coupon_rate}`)
    freqOf(frequency)
    const ps = parseDate(period_start, 'the period start'), pe = parseDate(period_end, 'the period end'), st = parseDate(settlement, 'the settlement date')
    if (pe <= ps) throw new Error('the coupon period ends before it starts')
    if (st < ps || st >= pe) throw new Error('the settlement date must be within the coupon period (from its start, before its end)')
    const [yf, days] = fraction(conv, ps, st, { maturity, period_start, period_end, frequency })
    // Half up to the cent, on the exact product (cents to 6 places first, so 0.5 cent is not lost to binary).
    const cents = Math.round(+(face_value * coupon_rate * yf).toFixed(6))
    const accrued = (cents / 100).toFixed(2)
    return { accrued_interest: accrued, year_fraction: yf, days }
  },
  coupon_schedule: ({ effective, maturity, frequency, business_day_convention, holidays = [], end_of_month = false }) => {
    const s = parseDate(effective, 'the effective date'), e = parseDate(maturity, 'the maturity date'), f = freqOf(frequency)
    if (e <= s) throw new Error('the maturity is not after the effective date')
    const conv = String(business_day_convention ?? '').toLowerCase()
    if (!BDC.includes(conv)) throw new Error(`unknown business day convention: ${business_day_convention}`)
    if (!Array.isArray(holidays)) throw new Error('holidays must be a list of dates')
    const eom = end_of_month === true && isLastOfMonth(e), step = 12 / f
    const dates = [e]
    for (let k = 1; ; k++) {
      const d = addMonths(e, -k * step, eom)
      if (d <= s) break
      dates.unshift(d)
    }
    dates.unshift(s)
    const adj = adjuster(conv, holidays)
    return { count: dates.length - 1, unadjusted: dates.map(fmt), adjusted: dates.map(n => fmt(adj(n))) }
  },
}

export const tests = [
  // 30/360 Bond Basis: D2 = 31 becomes 30 only when D1 is 30 or 31.
  { tool: 'year_fraction', arguments: { convention: '30/360', start: '2026-01-15', end: '2026-03-31' } },
  { tool: 'year_fraction', arguments: { convention: '30/360', start: '2026-01-31', end: '2026-03-31' } },
  { tool: 'year_fraction', arguments: { convention: '30/360', start: '2026-02-28', end: '2026-08-31' } },
  // 30E/360: both 31sts become 30, February's end stays.
  { tool: 'year_fraction', arguments: { convention: '30E/360', start: '2026-01-15', end: '2026-03-31' } },
  { tool: 'year_fraction', arguments: { convention: '30E/360', start: '2026-02-28', end: '2026-08-31' } },
  // 30E/360 ISDA: last day of February is 30, except as an end date that is the maturity.
  { tool: 'year_fraction', arguments: { convention: '30E/360 ISDA', start: '2026-02-28', end: '2026-08-31', maturity: '2030-02-28' } },
  { tool: 'year_fraction', arguments: { convention: '30E/360 ISDA', start: '2025-08-31', end: '2026-02-28', maturity: '2030-02-28' } },
  { tool: 'year_fraction', arguments: { convention: '30E/360 ISDA', start: '2029-08-31', end: '2030-02-28', maturity: '2030-02-28' } },
  { tool: 'year_fraction', arguments: { convention: '30E/360 ISDA', start: '2023-08-31', end: '2024-02-29', maturity: '2028-02-29' } },
  { tool: 'year_fraction', arguments: { convention: '30E/360 ISDA', start: '2026-02-28', end: '2026-08-31' } },
  // ACT conventions.
  { tool: 'year_fraction', arguments: { convention: 'ACT/360', start: '2026-01-15', end: '2026-07-15' } },
  { tool: 'year_fraction', arguments: { convention: 'ACT/365F', start: '2027-11-30', end: '2028-05-31' } },
  // ACT/ACT ISDA splits by calendar year, leap years over 366.
  { tool: 'year_fraction', arguments: { convention: 'ACT/ACT ISDA', start: '2027-11-01', end: '2028-05-01' } },
  { tool: 'year_fraction', arguments: { convention: 'ACT/ACT ISDA', start: '2023-12-15', end: '2026-01-10' } },
  { tool: 'year_fraction', arguments: { convention: 'ACT/ACT ISDA', start: '2028-03-01', end: '2028-09-01' } },
  // ACT/ACT ICMA: days over frequency times the period's days.
  { tool: 'year_fraction', arguments: { convention: 'ACT/ACT ICMA', start: '2027-11-30', end: '2028-02-15', period_start: '2027-11-30', period_end: '2028-05-31', frequency: 2 } },
  { tool: 'year_fraction', arguments: { convention: 'ACT/ACT ICMA', start: '2026-03-10', end: '2026-05-20', period_start: '2026-03-01', period_end: '2026-06-01', frequency: 4 } },
  { tool: 'year_fraction', arguments: { convention: 'ACT/ACT ICMA', start: '2026-02-01', end: '2026-05-20', period_start: '2026-03-01', period_end: '2026-06-01', frequency: 4 } },
  { tool: 'year_fraction', arguments: { convention: 'act/act isda', start: '2026-05-01', end: '2026-05-01' } },
  { tool: 'year_fraction', arguments: { convention: 'BUS/252', start: '2026-01-01', end: '2026-02-01' } },
  { tool: 'year_fraction', arguments: { convention: 'ACT/360', start: '2026-03-01', end: '2026-02-01' } },
  { tool: 'year_fraction', arguments: { convention: 'ACT/360', start: '2026-02-29', end: '2026-03-01' } },
  // Accrued interest.
  { tool: 'accrued_interest', arguments: { convention: '30/360', face_value: 1000000, coupon_rate: 4.25, period_start: '2026-01-31', period_end: '2026-07-31', settlement: '2026-03-31', frequency: 2 } },
  { tool: 'accrued_interest', arguments: { convention: 'ACT/ACT ICMA', face_value: 100000, coupon_rate: 2.875, period_start: '2027-11-15', period_end: '2028-05-15', settlement: '2028-02-29', frequency: 2 } },
  { tool: 'accrued_interest', arguments: { convention: 'ACT/360', face_value: 250000, coupon_rate: 5.1, period_start: '2026-04-15', period_end: '2026-07-15', settlement: '2026-06-02', frequency: 4 } },
  { tool: 'accrued_interest', arguments: { convention: '30E/360 ISDA', face_value: 500000, coupon_rate: 3.5, period_start: '2025-08-31', period_end: '2026-02-28', settlement: '2026-02-27', frequency: 2, maturity: '2026-02-28' } },
  // Exactly half a cent (100 x 1.825% x 1/365 = 0.005) rounds up; in binary it is 0.00499999...
  { tool: 'accrued_interest', arguments: { convention: 'ACT/365F', face_value: 100, coupon_rate: 1.825, period_start: '2026-01-01', period_end: '2026-07-01', settlement: '2026-01-02', frequency: 2 } },
  { tool: 'accrued_interest', arguments: { convention: '30/360', face_value: 100000, coupon_rate: 4, period_start: '2026-01-15', period_end: '2026-07-15', settlement: '2026-07-15', frequency: 2 } },
  { tool: 'accrued_interest', arguments: { convention: '30/360', face_value: 100000, coupon_rate: 4, period_start: '2026-01-15', period_end: '2026-07-15', settlement: '2026-01-15', frequency: 2 } },
  // Schedules: backward with a short first stub; end-of-month; business day rolls.
  { tool: 'coupon_schedule', arguments: { effective: '2026-03-10', maturity: '2028-08-15', frequency: 2, business_day_convention: 'following' } },
  { tool: 'coupon_schedule', arguments: { effective: '2026-02-27', maturity: '2027-11-30', frequency: 4, business_day_convention: 'modified_following', end_of_month: true } },
  { tool: 'coupon_schedule', arguments: { effective: '2026-02-27', maturity: '2027-11-30', frequency: 4, business_day_convention: 'unadjusted' } },
  { tool: 'coupon_schedule', arguments: { effective: '2026-01-31', maturity: '2027-01-31', frequency: 4, business_day_convention: 'modified_following', end_of_month: true, holidays: ['2026-07-31', '2026-12-31'] } },
  { tool: 'coupon_schedule', arguments: { effective: '2026-05-31', maturity: '2027-05-31', frequency: 12, business_day_convention: 'preceding', holidays: ['2026-08-31', '2026-06-01'] } },
  { tool: 'coupon_schedule', arguments: { effective: '2026-03-15', maturity: '2027-07-30', frequency: 4, business_day_convention: 'unadjusted', end_of_month: true } },
  { tool: 'coupon_schedule', arguments: { effective: '2026-06-15', maturity: '2026-06-15', frequency: 2, business_day_convention: 'following' } },
  { tool: 'coupon_schedule', arguments: { effective: '2026-01-15', maturity: '2027-01-15', frequency: 3, business_day_convention: 'following' } },
]
