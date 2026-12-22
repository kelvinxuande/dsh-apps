// check-digits: a written-to-spec server in Tool-Genesis's format (bench/spec/README.md).
// The requirement states every convention the tests rely on; the reference below is the
// source of the expected outputs.

export const slug = 'check-digits'
export const level = 'hard'
export const split = 'val'
export const label = 'Data Analysis & Processing'

export const requirement = `**System Scope:** A system that checks and converts identifiers that carry a check digit: book numbers (ISBN), bank account numbers (IBAN) and Luhn numbers (card and account numbers).

**Required Capabilities:**

1. **Feature: ISBN Validation**
   - Description: Say whether an ISBN is valid, which form it is (\`ISBN-10\` or \`ISBN-13\`), and its normalized form (hyphens and spaces removed, a final \`x\` as \`X\`). An ISBN-10 is 9 digits and a check character (a digit or \`X\`, meaning 10); it is valid when the sum of each character times its weight, 10 for the first down to 1 for the last, is divisible by 11. An ISBN-13 is 13 digits starting with 978 or 979; it is valid when the sum of the digits weighted 1, 3, 1, 3, ... is divisible by 10. Input of the right length and characters but a wrong check character is invalid and still has its form; anything else is invalid with no form.
   - Key Inputs: The ISBN, as text.

2. **Feature: ISBN Conversion**
   - Description: Convert a valid ISBN-10 to its ISBN-13 (978, the first 9 digits, and a new check digit) or a valid ISBN-13 starting with 978 to its ISBN-10 (with a new check character, \`X\` for 10). The result has no hyphens. An ISBN-13 starting with 979 has no ISBN-10, and an invalid ISBN cannot be converted: both are errors.
   - Key Inputs: The ISBN, as text.

3. **Feature: IBAN Validation**
   - Description: Check an IBAN, after removing spaces and upper-casing it, in this order, stopping at the first failure and naming it: \`format\` (two letters, two digits, then letters and digits only), \`country\` (one of DE, GB, FR, NL, ES, IT, BE, CH, NO), \`length\` (DE 22, GB 22, FR 27, NL 18, ES 24, IT 27, BE 16, CH 21, NO 15 characters), \`checksum\` (move the first four characters to the end, replace each letter with a number, A = 10 to Z = 35, and the result mod 97 must be 1). A valid IBAN comes back with its country code and its print form: groups of four characters separated by single spaces.
   - Key Inputs: The IBAN, as text.

4. **Feature: Luhn Check Digit**
   - Description: The Luhn check digit for a number, and the full number with that digit appended. Spaces and hyphens in the input are ignored; any other non-digit, or no digits at all, is an error.
   - Key Inputs: The number without its check digit, as text.

5. **Feature: Luhn Validation**
   - Description: Say whether a number, including its final check digit, passes the Luhn check. Spaces and hyphens are ignored; any other non-digit is an error.
   - Key Inputs: The number, as text.`

export const tools = [
  {
    name: 'validate_isbn',
    description: 'Check an ISBN-10 or ISBN-13: valid or not, its form, and its normalized form.',
    parameters: { type: 'object', properties: { isbn: { type: 'string', description: 'The ISBN; hyphens and spaces allowed.' } }, required: ['isbn'] },
  },
  {
    name: 'convert_isbn',
    description: 'Convert an ISBN-10 to ISBN-13, or a 978 ISBN-13 to ISBN-10.',
    parameters: { type: 'object', properties: { isbn: { type: 'string', description: 'A valid ISBN.' } }, required: ['isbn'] },
  },
  {
    name: 'validate_iban',
    description: 'Check an IBAN: format, country, length, then checksum; a valid one comes back with its country and print form.',
    parameters: { type: 'object', properties: { iban: { type: 'string', description: 'The IBAN; spaces allowed.' } }, required: ['iban'] },
  },
  {
    name: 'luhn_check_digit',
    description: 'The Luhn check digit for a number, and the number with it appended.',
    parameters: { type: 'object', properties: { number: { type: 'string', description: 'The digits, without the check digit.' } }, required: ['number'] },
  },
  {
    name: 'luhn_validate',
    description: 'Whether a number, including its check digit, passes the Luhn check.',
    parameters: { type: 'object', properties: { number: { type: 'string', description: 'The digits, with the check digit last.' } }, required: ['number'] },
  },
]

const strip = s => String(s ?? '').replace(/[\s-]/g, '')
const isbn10Sum = s => [...s].reduce((a, ch, i) => a + (ch === 'X' ? 10 : Number(ch)) * (10 - i), 0)
const isbn13Sum = s => [...s].reduce((a, ch, i) => a + Number(ch) * (i % 2 ? 3 : 1), 0)
const check10 = nine => { const c = (11 - (isbn10Sum(`${nine}0`) % 11)) % 11; return c === 10 ? 'X' : String(c) }
const check13 = twelve => String((10 - (isbn13Sum(`${twelve}0`) % 10)) % 10)

function isbn(raw) {
  const n = strip(raw).toUpperCase()
  if (/^\d{9}[\dX]$/.test(n)) return { valid: isbn10Sum(n) % 11 === 0, format: 'ISBN-10', normalized: n }
  if (/^97[89]\d{10}$/.test(n)) return { valid: isbn13Sum(n) % 10 === 0, format: 'ISBN-13', normalized: n }
  return { valid: false, format: null, normalized: n }
}

const IBAN_LENGTH = { DE: 22, GB: 22, FR: 27, NL: 18, ES: 24, IT: 27, BE: 16, CH: 21, NO: 15 }
function luhnSum(digits, doubleFirst) {
  let sum = 0
  ;[...digits].reverse().forEach((ch, i) => { let d = Number(ch); if ((i % 2 === 0) === doubleFirst) { d *= 2; if (d > 9) d -= 9 } sum += d })
  return sum
}
function luhnDigits(raw) {
  const n = String(raw ?? '').replace(/[\s-]/g, '')
  if (!/^\d+$/.test(n)) throw new Error('the number must contain only digits, spaces and hyphens')
  return n
}

export const impl = {
  validate_isbn: ({ isbn: s }) => isbn(s),
  convert_isbn: ({ isbn: s }) => {
    const r = isbn(s)
    if (!r.valid) throw new Error('not a valid ISBN')
    if (r.format === 'ISBN-10') { const t = `978${r.normalized.slice(0, 9)}`; return { isbn: t + check13(t) } }
    if (r.normalized.startsWith('979')) throw new Error('an ISBN-13 starting with 979 has no ISBN-10')
    const nine = r.normalized.slice(3, 12)
    return { isbn: nine + check10(nine) }
  },
  validate_iban: ({ iban: s }) => {
    const n = String(s ?? '').replace(/\s/g, '').toUpperCase()
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(n)) return { valid: false, reason: 'format' }
    const country = n.slice(0, 2)
    if (!IBAN_LENGTH[country]) return { valid: false, reason: 'country' }
    if (n.length !== IBAN_LENGTH[country]) return { valid: false, reason: 'length' }
    const digits = [...(n.slice(4) + n.slice(0, 4))].map(ch => (/[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch)).join('')
    let rem = 0
    for (const ch of digits) rem = (rem * 10 + Number(ch)) % 97
    if (rem !== 1) return { valid: false, reason: 'checksum' }
    return { valid: true, country, formatted: n.match(/.{1,4}/g).join(' ') }
  },
  luhn_check_digit: ({ number }) => {
    const n = luhnDigits(number)
    const d = (10 - (luhnSum(n, true) % 10)) % 10
    return { check_digit: d, full: `${n}${d}` }
  },
  luhn_validate: ({ number }) => ({ valid: luhnSum(luhnDigits(number), false) % 10 === 0 }),
}

export const tests = [
  { tool: 'validate_isbn', arguments: { isbn: '0-306-40615-2' } },
  { tool: 'validate_isbn', arguments: { isbn: '0-8044-2957-x' } },
  { tool: 'validate_isbn', arguments: { isbn: '978 0 306 40615 7' } },
  { tool: 'validate_isbn', arguments: { isbn: '0306406153' } },
  { tool: 'validate_isbn', arguments: { isbn: '9771234567898' } },
  { tool: 'validate_isbn', arguments: { isbn: '12345' } },
  { tool: 'convert_isbn', arguments: { isbn: '0306406152' } },
  { tool: 'convert_isbn', arguments: { isbn: '978-0-8044-2957-3' } },
  { tool: 'convert_isbn', arguments: { isbn: '9791090636071' } },
  { tool: 'convert_isbn', arguments: { isbn: '0306406153' } },
  { tool: 'validate_iban', arguments: { iban: 'GB82 WEST 1234 5698 7654 32' } },
  { tool: 'validate_iban', arguments: { iban: 'de89370400440532013000' } },
  { tool: 'validate_iban', arguments: { iban: 'NO9386011117947' } },
  { tool: 'validate_iban', arguments: { iban: 'GB82 WEST 1234 5698 7654 33' } },
  { tool: 'validate_iban', arguments: { iban: 'NL91ABNA041716430' } },
  { tool: 'validate_iban', arguments: { iban: 'US12345678901234' } },
  { tool: 'validate_iban', arguments: { iban: 'GB8XWEST12345698765432' } },
  { tool: 'luhn_check_digit', arguments: { number: '7992739871' } },
  { tool: 'luhn_check_digit', arguments: { number: '4111 1111 1111 111' } },
  { tool: 'luhn_check_digit', arguments: { number: '12a4' } },
  { tool: 'luhn_validate', arguments: { number: '79927398713' } },
  { tool: 'luhn_validate', arguments: { number: '4111-1111-1111-1112' } },
]
