// money-allocate: a written-to-spec server in Tool-Genesis's format (bench/spec/README.md).
// The requirement states the allocation and rounding rules; each currency's number of
// decimals is ISO 4217's minor unit. Its tool and parameter names are camelCase.

export const slug = 'money-allocate'
export const level = 'hard'
export const split = 'test'
export const label = 'Finance'

export const requirement = `**System Scope:** Exact money arithmetic for an invoicing system: splitting amounts so the shares always add up to the total, and applying percentage rates. Arithmetic is exact decimal, never binary floating point.

**Required Capabilities:**

1. **Feature: Allocate by Ratios**
   - Description: Split an amount into shares proportional to a list of ratios, in the currency's minor units, so the shares add up exactly to the amount. Each share first gets the whole minor units of its exact proportion (rounded down); the units left over go one each to the shares with the largest remaining fractions, the earlier share first when fractions are equal. A negative amount is split as its absolute value and every share negated. Ratios are numbers, none negative and at least one above zero.
   - Key Inputs: The amount, the list of ratios, and the currency.

2. **Feature: Split Evenly**
   - Description: Split an amount into a number of equal shares as Allocate by Ratios does with equal ratios (left-over units go to the first shares).
   - Key Inputs: The amount, the number of shares (a whole number, at least 1), and the currency.

3. **Feature: Apply a Percentage**
   - Description: The amount times a percentage rate, rounded to the currency's minor unit with one of three roundings: \`halfEven\` (to the nearest, a tie to the even unit; the default), \`halfUp\` (to the nearest, a tie away from zero) or \`down\` (toward zero).
   - Key Inputs: The amount, the rate in percent (may have decimals, like 7.25), the currency, and the rounding.

Currencies are ISO 4217 codes, and each one's number of decimals is its ISO 4217 minor unit (USD and EUR have 2, JPY and ISK none, KWD and OMR 3). An amount is a number or a decimal string and may not have more decimals than its currency. Every amount in a result is a decimal string with exactly the currency's number of decimals. An unknown currency code is an error.`

const currency = { type: 'string', description: 'ISO 4217 currency code, e.g. USD.' }
const amount = { type: 'string', description: 'The amount, as a decimal string (a number is also accepted).' }
export const tools = [
  {
    name: 'allocateByRatios',
    description: 'Split an amount into shares proportional to ratios, exact to the minor unit (largest remainder).',
    parameters: { type: 'object', properties: { amount, ratios: { type: 'array', items: { type: 'number' }, description: 'The ratios, none negative.' }, currency }, required: ['amount', 'ratios', 'currency'] },
  },
  {
    name: 'splitEvenly',
    description: 'Split an amount into equal shares, exact to the minor unit; extra units go to the first shares.',
    parameters: { type: 'object', properties: { amount, parts: { type: 'integer', description: 'Number of shares, at least 1.' }, currency }, required: ['amount', 'parts', 'currency'] },
  },
  {
    name: 'applyPercentage',
    description: 'An amount times a percentage, rounded to the minor unit.',
    parameters: {
      type: 'object',
      properties: { amount, ratePercent: { type: 'number', description: 'The rate in percent, e.g. 7.25.' }, currency, rounding: { type: 'string', enum: ['halfEven', 'halfUp', 'down'], description: 'Rounding. Default halfEven.' } },
      required: ['amount', 'ratePercent', 'currency'],
    },
  },
]

// A subset of ISO 4217 (list one, 2026), enough for the tests and common use.
const MINOR = { USD: 2, EUR: 2, GBP: 2, CHF: 2, CAD: 2, AUD: 2, CNY: 2, INR: 2, SGD: 2, JPY: 0, KRW: 0, ISK: 0, CLP: 0, VND: 0, KWD: 3, OMR: 3, BHD: 3, JOD: 3, TND: 3, LYD: 3, IQD: 3 }
function digits(c) { if (!(c in MINOR)) throw new Error(`unknown currency: ${c}`); return MINOR[c] }
/** A decimal (string or number) as [BigInt numerator, decimals]. */
function dec(v, what) {
  const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : ''
  const m = s.match(/^([+-]?)(\d+)(?:\.(\d+))?$/)
  if (!m) throw new Error(`${what} is not a decimal number: ${v}`)
  const frac = m[3] ?? ''
  return [BigInt(`${m[1]}${m[2]}${frac}`), frac.length]
}
function minorUnits(v, c) {
  const k = digits(c), [n, p] = dec(v, 'amount')
  if (p > k) throw new Error(`${c} amounts have at most ${k} decimals: ${v}`)
  return n * 10n ** BigInt(k - p)
}
function show(units, c) {
  const k = digits(c), neg = units < 0n, a = (neg ? -units : units).toString().padStart(k + 1, '0')
  return `${neg ? '-' : ''}${k ? `${a.slice(0, -k)}.${a.slice(-k)}` : a}`
}
function allocate(units, ratios) {
  if (!Array.isArray(ratios) || !ratios.length) throw new Error('ratios must be a non-empty list')
  const rs = ratios.map(r => dec(r, 'a ratio'))
  if (rs.some(([n]) => n < 0n)) throw new Error('ratios may not be negative')
  const p = rs.reduce((m, [, q]) => Math.max(m, q), 0), ints = rs.map(([n, q]) => n * 10n ** BigInt(p - q))
  const total = ints.reduce((a, b) => a + b, 0n)
  if (total === 0n) throw new Error('at least one ratio must be above zero')
  const neg = units < 0n, u = neg ? -units : units
  const base = ints.map(r => (u * r) / total), rem = ints.map(r => (u * r) % total)
  let left = u - base.reduce((a, b) => a + b, 0n)
  const order = rem.map((r, i) => [r, i]).sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] > b[0] ? -1 : 1))
  for (const [, i] of order) { if (left === 0n) break; base[i] += 1n; left -= 1n }
  return base.map(b => (neg ? -b : b))
}

export const impl = {
  allocateByRatios: ({ amount: a, ratios, currency: c }) => ({ shares: allocate(minorUnits(a, c), ratios).map(s => show(s, c)) }),
  splitEvenly: ({ amount: a, parts, currency: c }) => {
    if (!Number.isInteger(parts) || parts < 1) throw new Error(`parts must be a whole number of at least 1: ${parts}`)
    return { shares: allocate(minorUnits(a, c), Array(parts).fill(1)).map(s => show(s, c)) }
  },
  applyPercentage: ({ amount: a, ratePercent, currency: c, rounding = 'halfEven' }) => {
    if (!['halfEven', 'halfUp', 'down'].includes(rounding)) throw new Error(`unknown rounding: ${rounding}`)
    const units = minorUnits(a, c), [rn, rp] = dec(ratePercent, 'the rate')
    const num = units * rn, den = 100n * 10n ** BigInt(rp)
    const neg = num < 0n, x = neg ? -num : num
    let q = x / den
    const r = x % den
    if (rounding !== 'down' && (2n * r > den || (2n * r === den && (rounding === 'halfUp' || q % 2n === 1n)))) q += 1n
    return { result: show(neg ? -q : q, c) }
  },
}

export const tests = [
  { tool: 'allocateByRatios', arguments: { amount: '100.00', ratios: [1, 1, 1], currency: 'USD' } },
  { tool: 'allocateByRatios', arguments: { amount: '0.05', ratios: [3, 7], currency: 'USD' } },
  { tool: 'allocateByRatios', arguments: { amount: 1000, ratios: [1, 2, 3], currency: 'JPY' } },
  { tool: 'allocateByRatios', arguments: { amount: '10.000', ratios: [1, 1, 1], currency: 'KWD' } },
  { tool: 'allocateByRatios', arguments: { amount: '-100.00', ratios: [1, 1, 1], currency: 'USD' } },
  { tool: 'allocateByRatios', arguments: { amount: '7.77', ratios: [0.5, 0.25, 0.25], currency: 'EUR' } },
  { tool: 'allocateByRatios', arguments: { amount: '10.001', ratios: [1, 1], currency: 'USD' } },
  { tool: 'allocateByRatios', arguments: { amount: '5.00', ratios: [0, 0], currency: 'USD' } },
  { tool: 'allocateByRatios', arguments: { amount: '5.00', ratios: [2, -1], currency: 'USD' } },
  { tool: 'splitEvenly', arguments: { amount: '1.00', parts: 3, currency: 'EUR' } },
  { tool: 'splitEvenly', arguments: { amount: 7, parts: 2, currency: 'ISK' } },
  { tool: 'splitEvenly', arguments: { amount: '0.010', parts: 4, currency: 'OMR' } },
  { tool: 'splitEvenly', arguments: { amount: '5.00', parts: 0, currency: 'USD' } },
  { tool: 'applyPercentage', arguments: { amount: '19.99', ratePercent: 7.25, currency: 'USD' } },
  { tool: 'applyPercentage', arguments: { amount: '0.25', ratePercent: 50, currency: 'USD' } },
  { tool: 'applyPercentage', arguments: { amount: '0.25', ratePercent: 50, currency: 'USD', rounding: 'halfUp' } },
  { tool: 'applyPercentage', arguments: { amount: '-0.25', ratePercent: 50, currency: 'USD', rounding: 'halfUp' } },
  { tool: 'applyPercentage', arguments: { amount: '1999', ratePercent: 2.5, currency: 'JPY' } },
  { tool: 'applyPercentage', arguments: { amount: '1.234', ratePercent: 12.5, currency: 'KWD', rounding: 'down' } },
  { tool: 'applyPercentage', arguments: { amount: '10.00', ratePercent: 5, currency: 'XYZ' } },
]
