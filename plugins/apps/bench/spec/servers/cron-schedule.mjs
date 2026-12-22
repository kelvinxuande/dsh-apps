// cron-schedule: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names cronie's crontab(5) (Vixie cron's dialect) for the syntax and for how
// the day-of-month and day-of-week fields combine, and does not restate them. It states what
// crontab(5) does not pin down for a schedule calculator: the input and output formats and the
// daylight-saving rule, which follows cronie's own (cron.c: fixed-time jobs skipped by a jump
// forward run right after it, only wildcard jobs run again when the clock goes back). Parsing
// follows cronie's entry.c get_range (a step only after `*` or a range, a field starting with `*` counting as unrestricted); the runs were
// cross-checked against the cron-parser package where it and cronie agree (no daylight saving).

export const slug = 'cron-schedule'
export const level = 'hard'
export const split = 'train'
export const label = 'Productivity'
export const standard = true

export const requirement = `**System Scope:** A job scheduler's calendar: read a cron schedule written exactly as cronie's crontab(5) defines it (the Vixie cron dialect: five fields, lists, ranges, steps, month and weekday names, the @ macros) and work out when it runs in a time zone, including how the day-of-month and day-of-week fields combine. Implement it with no third-party packages (the runtime's own Intl time-zone data is fine).

**Required Capabilities:**

1. **Feature: Next Runs**
   - Description: The next runs of a schedule strictly after a given local date-time, in order, as many as asked for (default 5, at most 100). A schedule that never runs (no day it allows exists) is an error.
   - Key Inputs: The schedule, the time zone, the date-time to start after, and how many runs (optional).

2. **Feature: Runs Between**
   - Description: Every run of a schedule within a window, both ends included. More than 1000 runs in the window is an error.
   - Key Inputs: The schedule, the time zone, and the window's first and last date-times.

3. **Feature: Parse Schedule**
   - Description: Check a schedule and return what it allows: the minutes, hours, days of the month, months and days of the week (each a sorted list of numbers; days of the week 0 to 6, Sunday 0), whether the day-of-month and the day-of-week fields are restricted in crontab(5)'s sense, and whether the job is a wildcard job (below). A schedule crontab(5) does not accept is an error.
   - Key Inputs: The schedule.

**Scope and formats:** A schedule is the five time fields of a crontab line (minute, hour, day of month, month, day of week), separated by spaces, or one of the macros @yearly, @annually, @monthly, @weekly, @daily, @midnight and @hourly, which mean their five-field equivalents. Names are the three-letter English abbreviations in any case. Anything crontab(5) does not have, and cronie's extensions @reboot and \`~\` (random), are errors ("not supported"); so are Quartz-style \`L\`, \`W\`, \`#\` and \`?\`. Date-times given are local \`YYYY-MM-DDTHH:MM:SS\` in the IANA time zone (an unknown time zone is an error); one the zone skips is an error, and one it repeats means its first occurrence. Every run is returned as a local date-time with its UTC offset, \`2026-03-09T09:00:00-04:00\` (\`+00:00\` for UTC), and each result gives the number of runs returned.

**Daylight saving, as cronie runs jobs:** a job is a *wildcard* job when its minute or hour field starts with \`*\` (@hourly is one), and a *fixed-time* job otherwise. When the clock jumps forward, a fixed-time job whose local time was skipped runs once, at the first instant after the jump (\`30 2 * * *\` on the night New York's clocks go from 02:00 to 03:00 runs at \`03:00:00-04:00\`), however many of its times were skipped and also if it is due then anyway; a wildcard job simply has no runs at the skipped times. When the clock goes back, a fixed-time job runs only in the first pass of the repeated hour, and a wildcard job runs in both.`

const sched = { type: 'string', description: 'The cron schedule: five fields (e.g. "0 9 * * MON-FRI") or a macro such as @daily.' }
const tz = { type: 'string', description: 'IANA time zone, e.g. America/New_York.' }
const dt = what => ({ type: 'string', description: `${what}, local YYYY-MM-DDTHH:MM:SS in the time zone.` })
export const tools = [
  {
    name: 'next_runs',
    description: 'The next runs of a cron schedule strictly after a local date-time.',
    parameters: { type: 'object', properties: { schedule: sched, timezone: tz, after: dt('Start after this'), count: { type: 'integer', description: 'How many runs, default 5, at most 100.' } }, required: ['schedule', 'timezone', 'after'] },
  },
  {
    name: 'runs_between',
    description: 'Every run of a cron schedule within a window, both ends included.',
    parameters: { type: 'object', properties: { schedule: sched, timezone: tz, from: dt('The window\'s first date-time'), to: dt('The window\'s last date-time') }, required: ['schedule', 'timezone', 'from', 'to'] },
  },
  {
    name: 'parse_schedule',
    description: 'Check a cron schedule and return the values each field allows.',
    parameters: { type: 'object', properties: { schedule: sched }, required: ['schedule'] },
  },
]

const pad = (n, w = 2) => String(n).padStart(w, '0')
const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
const dim = (y, m) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
const dayNo = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
const fromDayNo = n => { const t = new Date(n * 86_400_000); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() } }
const weekday = n => (((n + 4) % 7) + 7) % 7 // 0 = Sunday; 1970-01-01 was a Thursday

// ---- Parsing, as cronie's entry.c ----
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DOWS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const FIELDS = [
  { what: 'minute', lo: 0, hi: 59 },
  { what: 'hour', lo: 0, hi: 23 },
  { what: 'day of month', lo: 1, hi: 31 },
  { what: 'month', lo: 1, hi: 12, names: MONTHS, base: 1 },
  { what: 'day of week', lo: 0, hi: 7, names: DOWS, base: 0 },
]
const MACROS = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' }

function number(tok, f) {
  if (/^\d+$/.test(tok)) return Number(tok)
  const i = f.names ? f.names.indexOf(tok.toLowerCase()) : -1
  if (i >= 0) return i + f.base
  throw new Error(`bad ${f.what}: ${tok}`)
}
function field(text, f) {
  if (/[~]/.test(text)) throw new Error(`not supported: ${text}`)
  if (/[LW#?]/.test(text.replace(/[a-z]{3}/gi, n => (MONTHS.includes(n.toLowerCase()) || DOWS.includes(n.toLowerCase()) ? '' : n)))) throw new Error(`not supported: ${text}`)
  const set = new Set()
  for (const item of text.split(',')) {
    const m = item.match(/^(?:(\*)|([A-Za-z0-9]+)(?:-([A-Za-z0-9]+))?)(?:\/(\d+))?$/)
    if (!m) throw new Error(`bad ${f.what}: ${item}`)
    const [, star, a, b, stepText] = m
    if (stepText !== undefined && !star && b === undefined) throw new Error(`bad ${f.what}: a step needs * or a range: ${item}`)
    const step = stepText === undefined ? 1 : Number(stepText)
    if (step === 0) throw new Error(`bad ${f.what}: a step of 0: ${item}`)
    let lo, hi
    if (star) { lo = f.lo; hi = f.hi }
    else {
      lo = number(a, f); hi = b === undefined ? lo : number(b, f)
      if (b !== undefined && lo > hi && hi === 0 && f.hi === 7) hi = 7
      if (lo > hi) throw new Error(`bad ${f.what}: a range that runs backwards: ${item}`)
      if (lo < f.lo || hi > f.hi) throw new Error(`${f.what} out of range: ${item}`)
    }
    for (let v = lo; v <= hi; v += step) set.add(f.hi === 7 && v === 7 ? 0 : v)
  }
  return [...set].sort((x, y) => x - y)
}
export function parseSchedule(text) {
  const s = String(text ?? '').trim()
  let body = s
  if (s.startsWith('@')) {
    body = MACROS[s.toLowerCase()]
    if (!body) throw new Error(`not supported: ${s}`)
  }
  const parts = body.split(/\s+/).filter(Boolean)
  if (parts.length !== 5) throw new Error(`a schedule has 5 fields, this has ${parts.length}: ${s}`)
  const [minutes, hours, days_of_month, months, days_of_week] = parts.map((p, i) => field(p, FIELDS[i]))
  return {
    minutes, hours, days_of_month, months, days_of_week,
    day_of_month_restricted: !parts[2].startsWith('*'),
    day_of_week_restricted: !parts[4].startsWith('*'),
    wildcard: parts[0].startsWith('*') || parts[1].startsWith('*'),
  }
}

// ---- Time zones (Intl) ----
function zone(tzid) {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: String(tzid ?? ''), hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }) } catch { throw new Error(`unknown time zone: ${tzid}`) }
}
function offsetAt(fmt, t) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x => [x.type, x.value]))
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000) / 60_000)
}
/** Every UTC instant whose local wall time is `wall` (none in a gap, two in an overlap). */
function instants(fmt, wall) {
  return [...new Set([offsetAt(fmt, wall - 864e5 / 2), offsetAt(fmt, wall + 864e5 / 2), offsetAt(fmt, wall)])]
    .map(o => wall - o * 60_000).filter(t => wall - offsetAt(fmt, t) * 60_000 === t).sort((a, b) => a - b)
}
/** The instant a gap containing `wall` ends: the first instant whose offset is the later one. */
function gapEnd(fmt, wall) {
  let lo = wall - offsetAt(fmt, wall + 864e5 / 2) * 60_000, hi = wall - offsetAt(fmt, wall - 864e5 / 2) * 60_000 // lo has the old offset, hi the new
  const after = offsetAt(fmt, hi)
  while (hi - lo > 60_000) { const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000; if (offsetAt(fmt, mid) === after) hi = mid; else lo = mid }
  return hi
}
function parseLocal(s, what) {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/)
  if (!m) throw new Error(`${what} is not a YYYY-MM-DDTHH:MM:SS date-time: ${s}`)
  const [y, mo, d, H, M, S] = m.slice(1).map(Number)
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > dim(y, mo) || H > 23 || M > 59 || S > 59) throw new Error(`no such date-time: ${s}`)
  return dayNo(y, mo, d) * 864e5 + (H * 3600 + M * 60 + S) * 1000
}
function instantOf(fmt, s, what) {
  const c = instants(fmt, parseLocal(s, what))
  if (!c.length) throw new Error(`${what} does not exist in the time zone (skipped by a clock change): ${s}`)
  return c[0]
}
function show(fmt, t) {
  const off = offsetAt(fmt, t), wall = t + off * 60_000, day = Math.floor(wall / 864e5), sec = Math.round((wall - day * 864e5) / 1000), { y, m, d } = fromDayNo(day)
  const a = Math.abs(off)
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}T${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}${off < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
}

// ---- Runs ----
const YEARS_SEARCHED = 400 // the Gregorian calendar repeats every 400 years
function dayMatches(p, day) {
  const { m, d } = fromDayNo(day)
  if (!p.months.includes(m)) return false
  const dom = p.days_of_month.includes(d), dow = p.days_of_week.includes(weekday(day))
  return p.day_of_month_restricted && p.day_of_week_restricted ? dom || dow : dom && dow
}
/** Run instants from the local day containing `from` on, in order. */
function* runs(p, fmt, from) {
  const startDay = Math.floor((from + offsetAt(fmt, from) * 60_000) / 864e5) - 1
  let lastMatch = startDay
  for (let day = startDay; day - lastMatch <= YEARS_SEARCHED * 366; day++) {
    if (!dayMatches(p, day)) continue
    lastMatch = day
    const ts = new Set()
    for (const h of p.hours) for (const mi of p.minutes) {
      const wall = day * 864e5 + (h * 60 + mi) * 60_000, c = instants(fmt, wall)
      if (!c.length) { if (!p.wildcard) ts.add(gapEnd(fmt, wall)) }
      else if (p.wildcard) for (const t of c) ts.add(t)
      else ts.add(c[0])
    }
    for (const t of [...ts].sort((a, b) => a - b)) yield t
  }
}

export const impl = {
  next_runs: ({ schedule, timezone, after, count = 5 }) => {
    if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error(`count must be a whole number from 1 to 100: ${count}`)
    const p = parseSchedule(schedule), fmt = zone(timezone), t0 = instantOf(fmt, after, 'the start')
    const out = []
    for (const t of runs(p, fmt, t0)) {
      if (t <= t0) continue
      out.push(show(fmt, t))
      if (out.length === count) break
    }
    if (!out.length) throw new Error(`the schedule never runs: ${schedule}`)
    return { count: out.length, runs: out }
  },
  runs_between: ({ schedule, timezone, from, to }) => {
    const p = parseSchedule(schedule), fmt = zone(timezone)
    const lo = instantOf(fmt, from, 'the window\'s first date-time'), hi = instantOf(fmt, to, 'the window\'s last date-time')
    if (hi < lo) throw new Error('the window ends before it starts')
    const out = []
    for (const t of runs(p, fmt, lo)) {
      if (t > hi) break
      if (t < lo) continue
      if (out.length === 1000) throw new Error('more than 1000 runs in the window')
      out.push(show(fmt, t))
    }
    return { count: out.length, runs: out }
  },
  parse_schedule: ({ schedule }) => parseSchedule(schedule),
}

const NY = 'America/New_York'
export const tests = [
  // Day of month OR day of week when both are restricted (Friday the 13th is not the rule).
  { tool: 'next_runs', arguments: { schedule: '0 9 13 * FRI', timezone: 'UTC', after: '2026-03-01T00:00:00', count: 6 } },
  // A field starting with * is unrestricted, so */2 with a weekday means both must hold.
  { tool: 'next_runs', arguments: { schedule: '0 9 */2 * MON', timezone: 'UTC', after: '2026-03-01T00:00:00', count: 5 } },
  { tool: 'next_runs', arguments: { schedule: '30 8 1-7 * 1', timezone: 'Europe/London', after: '2026-01-01T00:00:00', count: 8 } },
  { tool: 'next_runs', arguments: { schedule: '30 8 1-7 * *', timezone: 'Europe/London', after: '2026-01-01T00:00:00', count: 4 } },
  // Steps restart at each field's low end; a step after a range; names in a range and a step.
  { tool: 'next_runs', arguments: { schedule: '*/25 */9 * * *', timezone: 'UTC', after: '2026-05-05T23:00:00', count: 7 } },
  { tool: 'next_runs', arguments: { schedule: '10-50/20 9-17/4 * * mon-FRI/2', timezone: 'UTC', after: '2026-06-05T16:00:00', count: 8 } },
  { tool: 'next_runs', arguments: { schedule: '0 12 * jan,Jul *', timezone: 'Asia/Tokyo', after: '2026-01-30T12:00:00', count: 4 } },
  // 7 is Sunday too; FRI-SUN written as 5-7.
  { tool: 'next_runs', arguments: { schedule: '0 7 * * 5-7', timezone: 'UTC', after: '2026-04-01T00:00:00', count: 6 } },
  { tool: 'next_runs', arguments: { schedule: '0 7 * * 7', timezone: 'UTC', after: '2026-04-01T00:00:00', count: 3 } },
  // Months without a 31st; 29 February only in leap years (strictly after the start).
  { tool: 'next_runs', arguments: { schedule: '15 6 31 * *', timezone: 'UTC', after: '2026-01-31T06:15:00', count: 5 } },
  { tool: 'next_runs', arguments: { schedule: '0 0 29 2 *', timezone: 'UTC', after: '2024-02-29T00:00:00', count: 3 } },
  // OR rule: 30 February never exists, but a Monday in February does.
  { tool: 'next_runs', arguments: { schedule: '0 0 30 2 MON', timezone: 'UTC', after: '2026-01-01T00:00:00', count: 4 } },
  { tool: 'next_runs', arguments: { schedule: '0 0 30 2 *', timezone: 'UTC', after: '2026-01-01T00:00:00' } },
  // Macros.
  { tool: 'next_runs', arguments: { schedule: '@weekly', timezone: 'UTC', after: '2026-07-01T12:00:00', count: 3 } },
  { tool: 'next_runs', arguments: { schedule: '@monthly', timezone: 'Australia/Sydney', after: '2026-03-15T00:00:00', count: 3 } },
  // Daylight saving in New York, 2026-03-08 (02:00 -> 03:00) and 2026-11-01 (02:00 -> 01:00).
  { tool: 'next_runs', arguments: { schedule: '30 2 * * *', timezone: NY, after: '2026-03-07T00:00:00', count: 3 } },
  { tool: 'next_runs', arguments: { schedule: '0,30 2,3 * * *', timezone: NY, after: '2026-03-08T00:00:00', count: 4 } },
  { tool: 'runs_between', arguments: { schedule: '*/20 * * * *', timezone: NY, from: '2026-03-08T01:30:00', to: '2026-03-08T03:30:00' } },
  { tool: 'runs_between', arguments: { schedule: '15 1 * * *', timezone: NY, from: '2026-10-31T12:00:00', to: '2026-11-02T12:00:00' } },
  { tool: 'runs_between', arguments: { schedule: '15,45 * * * *', timezone: NY, from: '2026-11-01T00:30:00', to: '2026-11-01T02:30:00' } },
  { tool: 'runs_between', arguments: { schedule: '*/30 2 * * *', timezone: NY, from: '2026-03-08T00:00:00', to: '2026-03-08T05:00:00' } },
  // Europe/Berlin jumps at 02:00 too, on the last Sunday of March.
  { tool: 'next_runs', arguments: { schedule: '0 2 * * SUN', timezone: 'Europe/Berlin', after: '2026-03-20T00:00:00', count: 3 } },
  { tool: 'runs_between', arguments: { schedule: '0 0 1,15 * *', timezone: 'UTC', from: '2026-01-01T00:00:00', to: '2026-06-30T23:59:59' } },
  { tool: 'runs_between', arguments: { schedule: '* * * * *', timezone: 'UTC', from: '2026-01-01T00:00:00', to: '2026-01-02T00:00:00' } },
  // Parsing.
  { tool: 'parse_schedule', arguments: { schedule: '*/15 9-17 * * 1-5' } },
  { tool: 'parse_schedule', arguments: { schedule: '0 0 */10 */4 6-7' } },
  { tool: 'parse_schedule', arguments: { schedule: '@hourly' } },
  { tool: 'parse_schedule', arguments: { schedule: '0 0 * * MON#2' } },
  { tool: 'parse_schedule', arguments: { schedule: '0 0 L * *' } },
  { tool: 'parse_schedule', arguments: { schedule: '0 24 * * *' } },
  { tool: 'parse_schedule', arguments: { schedule: '0 0 * * monday' } },
  { tool: 'parse_schedule', arguments: { schedule: '@reboot' } },
  { tool: 'parse_schedule', arguments: { schedule: '0 9 * *' } },
  { tool: 'parse_schedule', arguments: { schedule: '20-10 * * * *' } },
  { tool: 'next_runs', arguments: { schedule: '0 9 * * *', timezone: NY, after: '2026-03-08T02:30:00' } },
  { tool: 'next_runs', arguments: { schedule: '0 9 * * *', timezone: 'Mars/Olympus', after: '2026-03-08T00:00:00' } },
]
