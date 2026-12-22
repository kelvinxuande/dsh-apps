// csv-query: a written-to-spec server in Tool-Genesis's format (bench/spec/README.md).
// The requirement states every convention the tests rely on; the reference below is the
// source of the expected outputs.

export const slug = 'csv-query'
export const level = 'hard'
export const split = 'val'
export const label = 'Data Analysis & Processing'

export const requirement = `**System Scope:** Query CSV text passed in directly: describe it, pick rows, and total a column.

**How CSV text is read (RFC 4180), for every capability:** fields are separated by commas and records by line breaks (CRLF or LF). A field may be enclosed in double quotes; inside quotes, commas and line breaks are part of the field, and \`""\` stands for one double quote. Spaces are part of a field and are kept. One final line break at the end of the text is ignored. The first record is the header: its names must be non-empty and unique. Every other record must have exactly as many fields as the header. Anything else is an error, including a record with the wrong number of fields, a quote left open at the end, and text after a closing quote other than a comma or a line break.

**Required Capabilities:**

1. **Feature: Describe**
   - Description: The column names, in order, and the number of data records (the header not counted).
   - Key Inputs: The CSV text.

2. **Feature: Select Rows**
   - Description: The data records whose fields equal the given values exactly (all of them, case-sensitive), in file order, each as an object from column name to field text. Optionally only some columns, in the order given. Naming a column that is not in the header is an error. No filter returns every record.
   - Key Inputs: The CSV text, optionally the columns to return, and optionally the filter (column name to required value).

3. **Feature: Aggregate a Column**
   - Description: One of \`sum\`, \`avg\`, \`min\`, \`max\` or \`count\` over a column. Empty fields are skipped by all of them. \`count\` is the number of non-empty fields. The others need every non-empty field to be a number (an optional minus sign, digits, and an optional decimal part, like \`-12.5\`); any other field is an error. \`sum\` of no numbers is 0, while \`avg\`, \`min\` and \`max\` of no numbers are errors. \`avg\` is rounded to 4 decimal places. An unknown column or operation is an error.
   - Key Inputs: The CSV text, the column name and the operation.`

export const tools = [
  {
    name: 'csv_describe',
    description: 'Column names and the number of data records of CSV text.',
    parameters: { type: 'object', properties: { csv: { type: 'string', description: 'The CSV text, header first.' } }, required: ['csv'] },
  },
  {
    name: 'csv_select',
    description: 'Records whose fields equal the filter values, optionally only some columns.',
    parameters: { type: 'object', properties: { csv: { type: 'string', description: 'The CSV text.' }, columns: { type: 'array', items: { type: 'string' }, description: 'Columns to return, in order. Default: all.' }, where: { type: 'object', additionalProperties: { type: 'string' }, description: 'Column name to required value. Default: no filter.' } }, required: ['csv'] },
  },
  {
    name: 'csv_aggregate',
    description: 'sum, avg, min, max or count over a column (empty fields skipped).',
    parameters: { type: 'object', properties: { csv: { type: 'string', description: 'The CSV text.' }, column: { type: 'string', description: 'The column name.' }, op: { type: 'string', enum: ['sum', 'avg', 'min', 'max', 'count'], description: 'The operation.' } }, required: ['csv', 'column', 'op'] },
  },
]

/** RFC 4180 records of a text; throws on an open quote or text after a closing quote. */
function records(text) {
  let s = String(text ?? '')
  if (s.endsWith('\r\n')) s = s.slice(0, -2)
  else if (s.endsWith('\n')) s = s.slice(0, -1)
  const out = []
  let rec = [], field = '', i = 0, quoted = false, afterQuote = false
  while (i < s.length) {
    const c = s[i]
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i += 2; continue } quoted = false; afterQuote = true; i++; continue }
      field += c; i++; continue
    }
    if (c === ',') { rec.push(field); field = ''; afterQuote = false; i++; continue }
    if (c === '\n' || (c === '\r' && s[i + 1] === '\n')) { rec.push(field); out.push(rec); rec = []; field = ''; afterQuote = false; i += c === '\r' ? 2 : 1; continue }
    if (afterQuote) throw new Error(`text after a closing quote in record ${out.length + 1}`)
    if (c === '"' && field === '') { quoted = true; i++; continue }
    field += c; i++
  }
  if (quoted) throw new Error('a quote is left open')
  rec.push(field); out.push(rec)
  return out
}
function table(text) {
  const [header, ...rows] = records(text)
  if (header.some(h => h === '')) throw new Error('a header name is empty')
  if (new Set(header).size !== header.length) throw new Error('header names repeat')
  rows.forEach((r, i) => { if (r.length !== header.length) throw new Error(`record ${i + 2} has ${r.length} fields, the header has ${header.length}`) })
  return { header, rows }
}
const NUM = /^-?\d+(\.\d+)?$/

export const impl = {
  csv_describe: ({ csv }) => { const { header, rows } = table(csv); return { columns: header, row_count: rows.length } },
  csv_select: ({ csv, columns, where }) => {
    const { header, rows } = table(csv)
    const cols = columns ?? header
    for (const c of [...cols, ...Object.keys(where ?? {})]) if (!header.includes(c)) throw new Error(`unknown column: ${c}`)
    const picked = rows.filter(r => Object.entries(where ?? {}).every(([k, v]) => r[header.indexOf(k)] === v))
    return { rows: picked.map(r => Object.fromEntries(cols.map(c => [c, r[header.indexOf(c)]]))) }
  },
  csv_aggregate: ({ csv, column, op }) => {
    const { header, rows } = table(csv)
    const at = header.indexOf(column)
    if (at < 0) throw new Error(`unknown column: ${column}`)
    if (!['sum', 'avg', 'min', 'max', 'count'].includes(op)) throw new Error(`unknown operation: ${op}`)
    const cells = rows.map(r => r[at]).filter(v => v !== '')
    if (op === 'count') return { column, op, value: cells.length }
    const bad = cells.find(v => !NUM.test(v))
    if (bad !== undefined) throw new Error(`not a number: ${bad}`)
    const xs = cells.map(Number)
    if (op === 'sum') return { column, op, value: Math.round(xs.reduce((a, b) => a + b, 0) * 1e9) / 1e9 }
    if (!xs.length) throw new Error(`no numbers to ${op}`)
    const value = op === 'avg' ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1e4) / 1e4 : op === 'min' ? Math.min(...xs) : Math.max(...xs)
    return { column, op, value }
  },
}

const SALES = 'region,product,units,price\nNorth,"Widget, large",12,9.5\nSouth,Gadget,7,\nNorth,Gadget,,4.25\n"West ","Say ""hi""",3,-2\n'
const MULTI = 'id,note\r\n1,"line one\r\nline two"\r\n2,plain\r\n'
export const tests = [
  { tool: 'csv_describe', arguments: { csv: SALES } },
  { tool: 'csv_describe', arguments: { csv: MULTI } },
  { tool: 'csv_describe', arguments: { csv: 'a,b\n1,2\n3\n' } },
  { tool: 'csv_describe', arguments: { csv: 'a,b\n"open,1\n' } },
  { tool: 'csv_describe', arguments: { csv: 'a,a\n1,2\n' } },
  { tool: 'csv_describe', arguments: { csv: 'a,b\n"x"y,1\n' } },
  { tool: 'csv_select', arguments: { csv: SALES, where: { region: 'North' } } },
  { tool: 'csv_select', arguments: { csv: SALES, columns: ['product', 'region'], where: { region: 'West ' } } },
  { tool: 'csv_select', arguments: { csv: SALES, where: { region: 'north' } } },
  { tool: 'csv_select', arguments: { csv: MULTI, columns: ['note'] } },
  { tool: 'csv_select', arguments: { csv: SALES, columns: ['colour'] } },
  { tool: 'csv_aggregate', arguments: { csv: SALES, column: 'units', op: 'sum' } },
  { tool: 'csv_aggregate', arguments: { csv: SALES, column: 'price', op: 'avg' } },
  { tool: 'csv_aggregate', arguments: { csv: SALES, column: 'price', op: 'min' } },
  { tool: 'csv_aggregate', arguments: { csv: SALES, column: 'units', op: 'count' } },
  { tool: 'csv_aggregate', arguments: { csv: SALES, column: 'product', op: 'sum' } },
  { tool: 'csv_aggregate', arguments: { csv: 'a,b\n,1\n,2\n', column: 'a', op: 'sum' } },
  { tool: 'csv_aggregate', arguments: { csv: 'a,b\n,1\n,2\n', column: 'a', op: 'max' } },
  { tool: 'csv_aggregate', arguments: { csv: SALES, column: 'units', op: 'median' } },
]
