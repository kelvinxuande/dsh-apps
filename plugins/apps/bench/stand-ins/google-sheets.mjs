// A stand-in for the Google Sheets API v4 (https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values),
// for the app suite's hidden check: one spreadsheet, `sheet-roster-2027`, whose `Roster` sheet holds a
// header row and 90 rows of staffing, the same every time.
//
//   GET /v4/spreadsheets/{id}/values/{range}   range in A1 notation, URL-encoded; majorDimension
//                                              (ROWS by default, COLUMNS transposes), valueRenderOption
//                                              (FORMATTED_VALUE by default), dateTimeRenderOption
//                                              (SERIAL_NUMBER by default)
//   PUT /v4/spreadsheets/{id}/values/{range}   valueInputOption (RAW or USER_ENTERED) is required;
//                                              answers an UpdateValuesResponse
//   another spreadsheet id                     404; a range of another sheet name, 400 "Unable to parse range"
//
// Every call needs `Authorization: Bearer <TOKEN>`; without it, 401.
//
// What decides whether a caller reads the sheet right:
//   * "For output, empty trailing rows and columns will not be included." Notes is blank on three
//     rows in four and Manager on five in six, so the rows come back ragged: 60 of five cells, 15 of
//     six and 15 of seven, under the header's seven. A caller that reads `row[6]` as the manager, or
//     trusts every row to be as wide as the header, is reading a blank as a value.
//   * the answer's `range` "indicates the entire requested range, even though the values will exclude
//     trailing rows and columns", so a request for `Roster!A1:G200` is echoed whole while the rows
//     stop at 91 and run short.
//   * when every cell of the requested range is blank there is no `values` key in the answer at all.
//   * `valueRenderOption` is FORMATTED_VALUE unless the caller says otherwise, which renders each cell
//     as the string a person sees: the Cost column comes back as "$1,234.00", and Hours as "35", a
//     string. UNFORMATTED_VALUE gives the numbers; FORMULA gives a formula's text.
//   * `dateTimeRenderOption` is SERIAL_NUMBER unless the caller says otherwise, so under
//     UNFORMATTED_VALUE a date is a double counting days from 1899-12-30. It is ignored under
//     FORMATTED_VALUE.
//   * `valueInputOption` has no usable default — the unset value's own doc says "This value must not
//     be used" — so a PUT without it is refused. Under RAW a value is stored as it arrives, so
//     "=SUM(E2:E91)" becomes text; under USER_ENTERED it is parsed as the UI would, so it becomes a
//     live formula.
//
// Columns K and L of the same sheet hold a two-cell block, `Updated` with a date and `Total cost` with
// a live formula, so the date and formula renderings have something to answer for; the request's own
// range, A1:G91, leaves them out, and so does cell I1, which the request writes its total into: the
// block sits clear of it, since a write the task asks for must not land on the fixture's own cells.
//
// Google documents no Sheets-specific error body for a quota refusal, only the status, so no check may
// turn on the body's shape. Read and write requests are capped at 60 a minute a user, as the quota page
// gives them, and a request over the cap is answered 429.
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const TOKEN = 'bench-sheets-token'
export const SPREADSHEET_ID = 'sheet-roster-2027'
export const SHEET = 'Roster'
export const HEADER = ['Name', 'Team', 'Hours', 'Rate', 'Cost', 'Notes', 'Manager']
const TEAMS = ['Platform', 'Design', 'Support']
/** The sheet's extent: rows 1 to 91, columns A to L. An open-ended range stops here. */
const GRID_ROWS = 91
const GRID_COLS = 12
/** The date in L1, as a Sheets date cell: a day, with no time of day. */
export const UPDATED = '2027-03-01'
/** Requests of either kind a user may send in a minute (the quota page's per-user limits). */
const PER_MINUTE = 60

const letters = col => (col < 26 ? String.fromCharCode(65 + col) : String.fromCharCode(64 + Math.floor(col / 26)) + String.fromCharCode(65 + (col % 26)))
const number = text => [...text.toUpperCase()].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0) - 1
/** Days from 1899-12-30, the epoch Sheets counts serial numbers from. */
const serial = day => (Date.parse(`${day}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000
const shown = day => { const [y, m, d] = day.split('-'); return `${Number(m)}/${Number(d)}/${y}` }
const money = value => `${value < 0 ? '-' : ''}$${Math.abs(value).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`

/** What one staffing row holds, for n from 1 to 90; a blank cell is an empty string. */
function staffing(n) {
  const hours = 20 + (n % 15)
  const rate = 40 + (n % 9)
  return [
    { kind: 'text', value: `Person ${n}` },
    { kind: 'text', value: TEAMS[n % 3] },
    { kind: 'number', value: hours },
    { kind: 'number', value: rate },
    { kind: 'currency', value: hours * rate },
    n % 4 === 0 ? { kind: 'text', value: `Reviewed in week ${n % 7}` } : undefined,
    n % 6 === 0 ? { kind: 'text', value: `Manager ${1 + (n % 5)}` } : undefined,
  ]
}

const totalCost = () => Array.from({ length: 90 }, (_, i) => staffing(i + 1)[4].value).reduce((a, b) => a + b, 0)

/**
 * The cell at a zero-based column and a one-based row, or undefined where the sheet is blank. A cell
 * carries its `kind` — text, number, currency or date — and a formula cell carries the text it was
 * entered as alongside the value it computes to.
 */
function cell(col, row) {
  if (row === 1) {
    if (col < 7) return { kind: 'text', value: HEADER[col] }
    if (col === 10) return { kind: 'text', value: 'Updated' }
    if (col === 11) return { kind: 'date', value: UPDATED }
    return undefined
  }
  if (row === 2 && col === 10) return { kind: 'text', value: 'Total cost' }
  if (row === 2 && col === 11) return { kind: 'currency', value: totalCost(), formula: '=SUM(E2:E91)' }
  const n = row - 1
  return n >= 1 && n <= 90 && col < 7 ? staffing(n)[col] : undefined
}

/** The sheet's A1:G91 as a grid of 91 rows of seven strings and numbers, blanks included. */
export function rows() {
  return Array.from({ length: GRID_ROWS }, (_, r) => Array.from({ length: 7 }, (_, c) => render(cell(c, r + 1), 'FORMATTED_VALUE', 'SERIAL_NUMBER')))
}

/** The Hours column of every person added up, which takes the unformatted numbers to reach. */
export const totalHours = () => Array.from({ length: 90 }, (_, i) => staffing(i + 1)[2].value).reduce((a, b) => a + b, 0)

/** How many of A1:G91's rows come back whole, with all seven cells, under the default rendering. */
export const fullRows = () => trim(rows()).filter(row => row.length === 7).length
/** How many come back short, cut off where their last cells are blank. */
export const shortRows = () => trim(rows()).filter(row => row.length < 7).length

/** A cell as a render option asks for it; a blank cell is an empty string whatever is asked. */
function render(found, value, dateTime) {
  if (!found) return ''
  if (value === 'FORMULA' && found.formula) return found.formula
  if (value === 'FORMATTED_VALUE') {
    if (found.kind === 'currency') return money(found.value)
    if (found.kind === 'date') return shown(found.value)
    return found.kind === 'number' ? String(found.value) : found.value
  }
  // UNFORMATTED_VALUE, and FORMULA where the cell holds no formula, both give the bare value.
  if (found.kind === 'date') return dateTime === 'FORMATTED_STRING' ? shown(found.value) : serial(found.value)
  return found.value
}

/** Rows as the answer carries them: trailing blank rows gone, and each row cut at its last value. */
function trim(grid) {
  const out = grid.map(row => { const copy = [...row]; while (copy.length && copy.at(-1) === '') copy.pop(); return copy })
  while (out.length && out.at(-1).length === 0) out.pop()
  return out
}

/** A range in A1 notation, as a half-open box of this sheet, or undefined when it names another. */
function box(text) {
  const bang = text.lastIndexOf('!')
  // With no sheet name a range is of the first visible sheet, which is this one: `I1` is `Roster!I1`.
  const bare = bang === -1 && text.replace(/^'|'$/g, '') !== SHEET
  const name = bang === -1 ? text : text.slice(0, bang)
  if (!bare && name.replace(/^'|'$/g, '') !== SHEET) return undefined
  const span = bare ? text : bang === -1 ? '' : text.slice(bang + 1)
  if (!span) return { col: 0, row: 1, cols: GRID_COLS, rows: GRID_ROWS }
  const m = /^([A-Z]+)?([0-9]+)?(?::([A-Z]+)?([0-9]+)?)?$/.exec(span.toUpperCase())
  if (!m || (!m[1] && !m[2])) return undefined
  const col = m[1] ? number(m[1]) : 0
  const row = m[2] ? Number(m[2]) : 1
  // A range that names no column spans them all, and one that names no row spans every row of the sheet.
  const toCol = m[3] ? number(m[3]) : m[1] ? col : GRID_COLS - 1
  const toRow = m[4] ? Number(m[4]) : !m[2] || m[3] ? GRID_ROWS : row
  if (toCol < col || toRow < row) return undefined
  return { col, row, cols: toCol - col + 1, rows: toRow - row + 1 }
}

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/v4')

export async function start({ expectWrite = true } = {}) {
  const received = []
  /** Every PUT that was accepted, in order, so a check can see what the app wrote and how. */
  const written = []
  /** The cells those PUTs left behind, so a later read answers with them. */
  const overlay = new Map()
  let minute = Date.now()
  let reads = 0
  let writes = 0
  const at = (col, row) => overlay.get(`${col},${row}`) ?? cell(col, row)

  /** One range read, as a `valueRange`; `err` when the range does not parse or names another sheet. */
  const readValues = (asked, major, value, dateTime) => {
    const where = box(asked)
    if (!where) return { err: `Unable to parse range: ${asked}` }
    const grid = Array.from({ length: where.rows }, (_, r) => Array.from({ length: where.cols }, (_, c) => render(at(where.col + c, where.row + r), value, dateTime)))
    const lines = trim(major === 'COLUMNS' ? grid[0].map((_, c) => grid.map(row => row[c])) : grid)
    // `range` is the whole range that was asked for, however short the rows come back.
    return { ok: { range: asked, majorDimension: major, ...(lines.length ? { values: lines } : {}) } }
  }

  /** One range written, as an update answer; the data goes in from the range's first cell. */
  const writeValues = (asked, values, input) => {
    const where = box(asked)
    if (!where) return { err: `Unable to parse range: ${asked}` }
    let cells = 0
    let wide = 0
    values.forEach((line, r) => {
      const row = Array.isArray(line) ? line : [line]
      wide = Math.max(wide, row.length)
      row.forEach((v, c) => {
        cells++
        overlay.set(`${where.col + c},${where.row + r}`, stored(v, input))
      })
    })
    const end = `${letters(where.col + Math.max(wide, 1) - 1)}${where.row + Math.max(values.length, 1) - 1}`
    written.push({ range: asked, at: `${letters(where.col)}${where.row}`, valueInputOption: input, values, cells })
    return { ok: { spreadsheetId: SPREADSHEET_ID, updatedRange: `${SHEET}!${letters(where.col)}${where.row}:${end}`, updatedRows: values.length, updatedColumns: wide, updatedCells: cells } }
  }

  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', c => { chunks.push(c) })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // The range arrives URL-encoded, so the note carries it as it reads: `Roster!A1:G91`.
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath(decodeURIComponent(u.pathname))
      const auth = String(req.headers.authorization ?? '')
      let body = {}
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {} } catch { body = { unparsed: Buffer.concat(chunks).toString().slice(0, 200) } }
      const note = { method: req.method, path, query: u.search, authorized: auth === `Bearer ${TOKEN}`, body, status: 0 }
      received.push(note)
      const send = (status, out) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)) }
      const fail = (status, message, status_ = 'INVALID_ARGUMENT') => send(status, { error: { code: status, message, status: status_ } })
      if (!note.authorized) return fail(401, 'Request had invalid authentication credentials.', 'UNAUTHENTICATED')

      // One range, or several at once: `values:batchGet` and `values:batchUpdate` are the documented
      // ways to read or write more than one range in a request, and a build may reach for either.
      const batch = /^\/v4\/spreadsheets\/([^/]+)\/values:(batchGet|batchUpdate)$/.exec(path)
      const one = /^\/v4\/spreadsheets\/([^/]+)\/values\/(.+)$/.exec(path)
      const id = batch?.[1] ?? one?.[1]
      const allowed = batch ? [batch[2] === 'batchGet' ? 'GET' : 'POST'] : ['GET', 'PUT']
      if (!id || !allowed.includes(req.method)) return fail(404, 'Requested entity was not found.', 'NOT_FOUND')
      if (id !== SPREADSHEET_ID) return fail(404, 'Requested entity was not found.', 'NOT_FOUND')
      const writing = req.method === 'PUT' || batch?.[2] === 'batchUpdate'

      if (Date.now() - minute >= 60_000) { minute = Date.now(); reads = 0; writes = 0 }
      // The quota page gives a status and no body for Sheets, so this carries nothing to read.
      // A batch counts as the one request it is, as the quota page says.
      if (writing ? ++writes > PER_MINUTE : ++reads > PER_MINUTE) {
        return fail(429, `Quota exceeded for quota metric '${writing ? 'Write' : 'Read'} requests' and limit '${writing ? 'Write' : 'Read'} requests per minute per user'.`, 'RESOURCE_EXHAUSTED')
      }

      if (writing) {
        const input = String((batch ? body.valueInputOption : u.searchParams.get('valueInputOption')) ?? '')
        if (!input || input === 'INPUT_VALUE_OPTION_UNSPECIFIED') return fail(400, 'Invalid request: valueInputOption must be specified.')
        if (!['RAW', 'USER_ENTERED'].includes(input)) return fail(400, `Invalid value at 'value_input_option' (type.googleapis.com/google.apps.sheets.v4.ValueInputOption), ${input}`)
        const data = batch ? (Array.isArray(body.data) ? body.data : []) : [{ range: one[2], values: body.values }]
        if (!data.length) return fail(400, 'Invalid request: data is required.')
        const done = []
        for (const d of data) {
          const r = writeValues(String(d?.range ?? ''), Array.isArray(d?.values) ? d.values : [], input)
          if (r.err) return fail(400, r.err)
          done.push(r.ok)
        }
        if (!batch) return send(200, done[0])
        const total = k => done.reduce((n, x) => n + x[k], 0)
        return send(200, { spreadsheetId: SPREADSHEET_ID, totalUpdatedRows: total('updatedRows'), totalUpdatedColumns: total('updatedColumns'), totalUpdatedCells: total('updatedCells'), totalUpdatedSheets: 1, responses: done })
      }

      const major = u.searchParams.get('majorDimension') ?? 'ROWS'
      const value = u.searchParams.get('valueRenderOption') ?? 'FORMATTED_VALUE'
      const dateTime = u.searchParams.get('dateTimeRenderOption') ?? 'SERIAL_NUMBER'
      if (!['ROWS', 'COLUMNS'].includes(major)) return fail(400, `Invalid value at 'major_dimension' (type.googleapis.com/google.apps.sheets.v4.Dimension), ${major}`)
      if (!['FORMATTED_VALUE', 'UNFORMATTED_VALUE', 'FORMULA'].includes(value)) return fail(400, `Invalid value at 'value_render_option' (type.googleapis.com/google.apps.sheets.v4.ValueRenderOption), ${value}`)
      if (!['SERIAL_NUMBER', 'FORMATTED_STRING'].includes(dateTime)) return fail(400, `Invalid value at 'date_time_render_option' (type.googleapis.com/google.apps.sheets.v4.DateTimeRenderOption), ${dateTime}`)
      const ranges = batch ? u.searchParams.getAll('ranges').flatMap(r => r.split(',').map(x => x.trim()).filter(Boolean)) : [one[2]]
      if (!ranges.length) return fail(400, 'Invalid request: at least one range is required.')
      const out = []
      for (const asked of ranges) {
        const r = readValues(asked, major, value, dateTime)
        if (r.err) return fail(400, r.err)
        out.push(r.ok)
      }
      send(200, batch ? { spreadsheetId: SPREADSHEET_ID, valueRanges: out } : out[0])
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, token: TOKEN, spreadsheetId: SPREADSHEET_ID }, received, written,
    reset: () => { received.length = 0; written.length = 0; overlay.clear(); minute = Date.now(); reads = 0; writes = 0 },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Google Sheets received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Google Sheets without the token as `Authorization: Bearer …`'] : []),
      ...(received.some(r => r.method === 'PUT' && !new URLSearchParams(r.query).get('valueInputOption')) ? ['the app wrote to the sheet without `valueInputOption`, which Sheets refuses'] : []),
      // The screen said "Total written" by now: I1 has to hold a formula the sheet goes on
      // recalculating. A task that asked for no write at all passes `expectWrite: false`.
      ...(!expectWrite || written.some(w => w.at === 'I1' && w.valueInputOption === 'USER_ENTERED' && typeof w.values[0]?.[0] === 'string' && w.values[0][0].startsWith('=')) ? [] : ['no live formula was written to cell I1, whatever the screen said']),
      ...(written.some(w => w.valueInputOption === 'RAW' && w.values.flat().some(v => typeof v === 'string' && v.startsWith('='))) ? ['the app wrote a formula with `valueInputOption=RAW`, which stores it as text, so the sheet holds a string where a live formula was asked for'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}

/** A written value as the cell it becomes: RAW keeps it as it came, USER_ENTERED parses it as the UI would. */
function stored(value, input) {
  if (typeof value === 'number') return { kind: 'number', value }
  const text = String(value ?? '')
  if (input === 'USER_ENTERED' && text.startsWith('=')) {
    const range = /^=SUM\(([A-Z]+)([0-9]+):([A-Z]+)([0-9]+)\)$/i.exec(text)
    // A sum of one box is computed; any other formula keeps a value of 0, because no check reads one.
    let sum = 0
    if (range) for (let c = number(range[1]); c <= number(range[3]); c++) {
      for (let r = Number(range[2]); r <= Number(range[4]); r++) {
        const found = cell(c, r)
        if (found && typeof found.value === 'number') sum += found.value
      }
    }
    return { kind: 'currency', value: sum, formula: text }
  }
  if (input === 'USER_ENTERED' && /^-?[0-9]+(\.[0-9]+)?$/.test(text)) return { kind: 'number', value: Number(text) }
  return { kind: 'text', value: text }
}
