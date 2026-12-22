// rrule-expand: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names RFC 5545's recurrence rules and does not restate them. It states only
// the subset, the input and output formats, and what the RFC leaves open (a start that doesn't
// match the rule). The expansions were cross-checked against the rrule package (a port of
// python-dateutil); time-zone offsets come from the runtime's Intl data.

export const slug = 'rrule-expand'
export const level = 'hard'
export const split = 'train'
export const label = 'Productivity'
export const standard = true

export const requirement = `**System Scope:** Recurring events for a calendar service: expand an iCalendar recurrence rule (RRULE, RFC 5545 section 3.3.10) from its start into the actual occurrences, in a time zone, exactly as RFC 5545 defines them, including how COUNT, UNTIL and EXDATE interact. Implement it with no third-party packages (the runtime's own Intl time-zone data is fine).

**Required Capabilities:**

1. **Feature: Expand Recurrence**
   - Description: The occurrences of a rule from its start, in order, leaving out excluded dates (EXDATE). A rule with neither COUNT nor UNTIL goes on forever, so return at most a limit of occurrences (default 25, at most 1000) and say whether the list was cut short.
   - Key Inputs: The start, the time zone, the rule, the excluded dates (optional) and the limit (optional).

2. **Feature: Occurrences Between**
   - Description: The occurrences of a rule that fall within a window (both ends included), leaving out excluded dates. More than 1000 in the window is an error.
   - Key Inputs: The start, the time zone, the rule, the window's first and last date-times, and the excluded dates (optional).

3. **Feature: Parse Rule**
   - Description: Check a rule and return its parts: the frequency, the interval, COUNT or UNTIL, the week start, and the BYDAY (each a weekday and an optional ordinal), BYMONTHDAY, BYMONTH and BYSETPOS lists. A rule RFC 5545 does not allow is an error.
   - Key Inputs: The rule.

**Scope and formats:** FREQ is DAILY, WEEKLY, MONTHLY or YEARLY; the rule parts are INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS and WKST. Any other frequency or rule part is an error ("not supported"). A rule is written as in an RRULE property without the \`RRULE:\` name (\`FREQ=MONTHLY;BYDAY=2TU;COUNT=6\`). The start, the excluded dates and the window's ends are local date-times \`YYYY-MM-DDTHH:MM:SS\` in the given IANA time zone (an unknown time zone is an error), as a DTSTART or EXDATE with a TZID parameter would be. Because the start has a time zone, an UNTIL must be a UTC date-time (\`20260401T000000Z\`). Every occurrence has the start's time of day and is returned as a local date-time with its UTC offset, \`2026-03-09T09:00:00-04:00\` (\`+00:00\` for UTC). Each result gives the number of occurrences returned. RFC 5545 leaves a start that does not match the rule undefined: here such a start is not itself an occurrence.`

const dt = what => ({ type: 'string', description: `${what}, local YYYY-MM-DDTHH:MM:SS in the time zone.` })
const common = {
  start: dt('The start (DTSTART)'),
  tzid: { type: 'string', description: 'IANA time zone, e.g. America/New_York.' },
  rrule: { type: 'string', description: 'The rule, e.g. FREQ=WEEKLY;BYDAY=MO;COUNT=4.' },
  exdates: { type: 'array', items: { type: 'string' }, description: 'Excluded local date-times (EXDATE).' },
}
export const tools = [
  {
    name: 'expand_recurrence',
    description: 'The occurrences of a recurrence rule from its start, without excluded dates, up to a limit.',
    parameters: { type: 'object', properties: { ...common, limit: { type: 'integer', description: 'Most occurrences to return, default 25, at most 1000.' } }, required: ['start', 'tzid', 'rrule'] },
  },
  {
    name: 'occurrences_between',
    description: 'The occurrences of a recurrence rule within a window, both ends included.',
    parameters: { type: 'object', properties: { ...common, from: dt('The window\'s first date-time'), to: dt('The window\'s last date-time') }, required: ['start', 'tzid', 'rrule', 'from', 'to'] },
  },
  {
    name: 'parse_rule',
    description: 'Check a recurrence rule and return its parts.',
    parameters: { type: 'object', properties: { rrule: common.rrule }, required: ['rrule'] },
  },
]

const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']
const pad = (n, w = 2) => String(n).padStart(w, '0')
const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
const dim = (y, m) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
const dayNo = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 86_400_000) // days since 1970-01-01
const fromDayNo = n => { const t = new Date(n * 86_400_000); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() } }
const weekday = n => (((n + 3) % 7) + 7) % 7 // 0 = Monday; 1970-01-01 was a Thursday

function int(s, what, lo, hi) {
  if (!/^[+-]?\d+$/.test(s)) throw new Error(`${what} must be a whole number: ${s}`)
  const n = Number(s)
  if (n < lo || n > hi) throw new Error(`${what} out of range: ${s}`)
  return n
}
function list(s, what, lo, hi, nonzero = true) {
  return s.split(',').map(x => { const n = int(x, what, -hi, hi); if ((nonzero && n === 0) || Math.abs(n) < lo) throw new Error(`${what} out of range: ${x}`); return n })
}

export function parseRule(text) {
  const src = String(text ?? '').trim()
  if (!src) throw new Error('the rule is empty')
  const parts = {}
  for (const p of src.split(';')) {
    const m = p.match(/^([A-Za-z]+)=(.+)$/)
    if (!m) throw new Error(`not a rule part: ${p}`)
    const k = m[1].toUpperCase()
    if (k in parts) throw new Error(`${k} appears more than once`)
    parts[k] = m[2].toUpperCase()
  }
  for (const k of Object.keys(parts)) if (!['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS', 'WKST'].includes(k)) {
    if (['BYSECOND', 'BYMINUTE', 'BYHOUR', 'BYYEARDAY', 'BYWEEKNO'].includes(k)) throw new Error(`${k} is not supported`)
    throw new Error(`unknown rule part: ${k}`)
  }
  if (!parts.FREQ) throw new Error('FREQ is required')
  if (!FREQS.includes(parts.FREQ)) {
    if (['SECONDLY', 'MINUTELY', 'HOURLY'].includes(parts.FREQ)) throw new Error(`FREQ=${parts.FREQ} is not supported`)
    throw new Error(`unknown FREQ: ${parts.FREQ}`)
  }
  if (parts.COUNT && parts.UNTIL) throw new Error('COUNT and UNTIL may not both be given')
  const r = { freq: parts.FREQ, interval: parts.INTERVAL ? int(parts.INTERVAL, 'INTERVAL', 1, Infinity) : 1, count: null, until: null, wkst: 'MO', byday: [], bymonthday: [], bymonth: [], bysetpos: [] }
  if (parts.COUNT) r.count = int(parts.COUNT, 'COUNT', 1, Infinity)
  if (parts.UNTIL) {
    const m = parts.UNTIL.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/)
    if (!m) throw new Error(`UNTIL is not a date or date-time: ${parts.UNTIL}`)
    const [y, mo, d, H, M, S] = m.slice(1, 7).map(Number)
    if (mo < 1 || mo > 12 || d < 1 || d > dim(y, mo) || (m[4] && (H > 23 || M > 59 || S > 59))) throw new Error(`no such date: ${parts.UNTIL}`)
    if (!m[4]) throw new Error('UNTIL must be a date-time, since the start is a date-time')
    if (!m[7]) throw new Error('UNTIL must be in UTC (end in Z), since the start has a time zone')
    r.until = `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(H)}:${pad(M)}:${pad(S)}Z`
  }
  if (parts.WKST) { if (!DAYS.includes(parts.WKST)) throw new Error(`WKST is not a weekday: ${parts.WKST}`); r.wkst = parts.WKST }
  if (parts.BYDAY) r.byday = parts.BYDAY.split(',').map(x => {
    const m = x.match(/^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/)
    if (!m) throw new Error(`not a BYDAY value: ${x}`)
    const ordinal = m[1] === undefined ? null : Number(m[1])
    if (ordinal !== null && (ordinal === 0 || Math.abs(ordinal) > 53)) throw new Error(`BYDAY ordinal out of range: ${x}`)
    if (ordinal !== null && !['MONTHLY', 'YEARLY'].includes(r.freq)) throw new Error('a BYDAY ordinal is only allowed when FREQ is MONTHLY or YEARLY')
    return { weekday: m[2], ordinal }
  })
  if (parts.BYMONTHDAY) {
    if (r.freq === 'WEEKLY') throw new Error('BYMONTHDAY is not allowed when FREQ is WEEKLY')
    r.bymonthday = list(parts.BYMONTHDAY, 'BYMONTHDAY', 1, 31)
  }
  if (parts.BYMONTH) r.bymonth = list(parts.BYMONTH, 'BYMONTH', 1, 12).map(n => { if (n < 1) throw new Error(`BYMONTH out of range: ${n}`); return n })
  if (parts.BYSETPOS) {
    if (!parts.BYDAY && !parts.BYMONTHDAY && !parts.BYMONTH) throw new Error('BYSETPOS must be used with another BYxxx rule part')
    r.bysetpos = list(parts.BYSETPOS, 'BYSETPOS', 1, 366)
  }
  return r
}

// ---- Time zones (Intl) ----
function zone(tzid) {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: String(tzid ?? ''), hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }) } catch { throw new Error(`unknown time zone: ${tzid}`) }
}
/** The zone's offset from UTC, in minutes, at a UTC instant. */
function offsetAt(fmt, t) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x => [x.type, x.value]))
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000) / 60_000)
}
/** A local wall time to a UTC instant (the earlier one in an overlap). */
function toUtc(fmt, wall) {
  const cands = [...new Set([offsetAt(fmt, wall - 864e5 / 2), offsetAt(fmt, wall + 864e5 / 2), offsetAt(fmt, wall)])]
    .map(o => wall - o * 60_000).filter(t => wall - offsetAt(fmt, t) * 60_000 === t).sort((a, b) => a - b)
  if (!cands.length) throw new Error('a local time in a daylight-saving gap')
  return cands[0]
}
function parseLocal(s, what) {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/)
  if (!m) throw new Error(`${what} is not a YYYY-MM-DDTHH:MM:SS date-time: ${s}`)
  const [y, mo, d, H, M, S] = m.slice(1).map(Number)
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > dim(y, mo) || H > 23 || M > 59 || S > 59) throw new Error(`no such date-time: ${s}`)
  return { day: dayNo(y, mo, d), sec: H * 3600 + M * 60 + S }
}
const wallMs = (day, sec) => day * 864e5 + sec * 1000
function show(fmt, day, sec) {
  const wall = wallMs(day, sec), off = (wall - toUtc(fmt, wall)) / 60_000, { y, m, d } = fromDayNo(day)
  const a = Math.abs(off)
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}T${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}${off < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
}

// ---- Expansion ----
const monthDays = (y, m, list) => [...new Set(list.map(n => (n > 0 ? n : dim(y, m) + 1 + n)).filter(d => d >= 1 && d <= dim(y, m)))].map(d => dayNo(y, m, d))
/** Days in [a, b] that match a BYDAY entry, the ordinal counted within [a, b]. */
function byDayIn(a, b, byday) {
  const out = new Set()
  for (const { weekday: w, ordinal } of byday) {
    const want = DAYS.indexOf(w), all = []
    for (let n = a; n <= b; n++) if (weekday(n) === want) all.push(n)
    if (ordinal === null) all.forEach(n => out.add(n))
    else { const n = ordinal > 0 ? all[ordinal - 1] : all[all.length + ordinal]; if (n !== undefined) out.add(n) }
  }
  return out
}
/** The candidate days of one period (sorted), before BYSETPOS. */
function periodDays(r, freq, start, k) {
  const s = fromDayNo(start)
  const months = r.bymonth.length ? r.bymonth : null
  let days = []
  if (freq === 'DAILY') {
    const n = start + k
    const { y, m, d } = fromDayNo(n)
    if ((!months || months.includes(m)) && (!r.bymonthday.length || monthDays(y, m, r.bymonthday).includes(n)) && (!r.byday.length || r.byday.some(b => DAYS.indexOf(b.weekday) === weekday(n)))) days = [n]
    void d
  } else if (freq === 'WEEKLY') {
    const ws = DAYS.indexOf(r.wkst), first = start - ((weekday(start) - ws + 7) % 7) + 7 * k
    const wds = r.byday.length ? r.byday.map(b => DAYS.indexOf(b.weekday)) : [weekday(start)]
    for (let n = first; n < first + 7; n++) if (wds.includes(weekday(n)) && (!months || months.includes(fromDayNo(n).m))) days.push(n)
  } else if (freq === 'MONTHLY') {
    const idx = s.y * 12 + (s.m - 1) + k, y = Math.floor(idx / 12), m = (idx % 12) + 1
    if (months && !months.includes(m)) return []
    const a = dayNo(y, m, 1), b = dayNo(y, m, dim(y, m))
    if (r.bymonthday.length) {
      days = monthDays(y, m, r.bymonthday)
      if (r.byday.length) { const ok = byDayIn(a, b, r.byday); days = days.filter(n => ok.has(n)) }
    } else if (r.byday.length) days = [...byDayIn(a, b, r.byday)]
    else if (s.d <= dim(y, m)) days = [dayNo(y, m, s.d)]
  } else {
    const y = s.y + k
    if (r.bymonthday.length || (r.byday.length && months)) {
      for (const m of months ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
        const a = dayNo(y, m, 1), b = dayNo(y, m, dim(y, m))
        let ds = r.bymonthday.length ? monthDays(y, m, r.bymonthday) : [...byDayIn(a, b, r.byday)]
        if (r.bymonthday.length && r.byday.length) { const ok = byDayIn(months ? a : dayNo(y, 1, 1), months ? b : dayNo(y, 12, 31), r.byday); ds = ds.filter(n => ok.has(n)) }
        days.push(...ds)
      }
    } else if (r.byday.length) days = [...byDayIn(dayNo(y, 1, 1), dayNo(y, 12, 31), r.byday)]
    else for (const m of months ?? [s.m]) if (s.d <= dim(y, m)) days.push(dayNo(y, m, s.d))
  }
  days = [...new Set(days)].sort((a, b) => a - b)
  if (r.bysetpos.length) days = [...new Set(r.bysetpos.map(p => (p > 0 ? days[p - 1] : days[days.length + p])).filter(n => n !== undefined))].sort((a, b) => a - b)
  return days
}
const END = dayNo(9999, 12, 31)
/** Every occurrence of the rule (before exclusions), lazily, as day numbers. */
function* occurrences(r, start, sec, fmt) {
  const until = r.until ? Date.parse(r.until) : Infinity
  let n = 0
  for (let k = 0; ; k += r.interval) {
    // Stop past year 9999 (the period's year).
    const s = fromDayNo(start)
    const year = r.freq === 'DAILY' ? fromDayNo(start + k).y : r.freq === 'WEEKLY' ? fromDayNo(start + 7 * k).y - 1 : r.freq === 'MONTHLY' ? Math.floor((s.y * 12 + s.m - 1 + k) / 12) : s.y + k
    if (year > 9999) return
    for (const d of periodDays(r, r.freq, start, k)) {
      if (d < start || d > END) continue
      if (toUtc(fmt, wallMs(d, sec)) > until) return
      yield d
      if (r.count !== null && ++n >= r.count) return
    }
  }
}
function setup({ start, tzid, rrule, exdates }) {
  const fmt = zone(tzid), r = parseRule(rrule), s = parseLocal(start, 'the start')
  if (exdates !== undefined && !Array.isArray(exdates)) throw new Error('exdates must be a list')
  const ex = new Set((exdates ?? []).map(e => { const x = parseLocal(e, 'an excluded date'); return wallMs(x.day, x.sec) }))
  return { fmt, r, s, ex }
}

export const impl = {
  expand_recurrence: ({ start, tzid, rrule, exdates, limit = 25 }) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error(`limit must be a whole number from 1 to 1000: ${limit}`)
    const { fmt, r, s, ex } = setup({ start, tzid, rrule, exdates })
    const out = []
    let truncated = false
    for (const d of occurrences(r, s.day, s.sec, fmt)) {
      if (ex.has(wallMs(d, s.sec))) continue
      if (out.length === limit) { truncated = true; break }
      out.push(show(fmt, d, s.sec))
    }
    return { count: out.length, truncated, occurrences: out }
  },
  occurrences_between: ({ start, tzid, rrule, exdates, from, to }) => {
    const { fmt, r, s, ex } = setup({ start, tzid, rrule, exdates })
    const a = parseLocal(from, 'the window\'s first date-time'), b = parseLocal(to, 'the window\'s last date-time')
    const lo = toUtc(fmt, wallMs(a.day, a.sec)), hi = toUtc(fmt, wallMs(b.day, b.sec))
    if (hi < lo) throw new Error('the window ends before it starts')
    const out = []
    for (const d of occurrences(r, s.day, s.sec, fmt)) {
      const t = toUtc(fmt, wallMs(d, s.sec))
      if (t > hi) break
      if (t < lo || ex.has(wallMs(d, s.sec))) continue
      if (out.length === 1000) throw new Error('more than 1000 occurrences in the window')
      out.push(show(fmt, d, s.sec))
    }
    return { count: out.length, occurrences: out }
  },
  parse_rule: ({ rrule }) => parseRule(rrule),
}

const NY = 'America/New_York'
export const tests = [
  // Daylight saving starts 2026-03-08 in New York: the wall time stays, the offset changes.
  { tool: 'expand_recurrence', arguments: { start: '2026-03-02T09:00:00', tzid: NY, rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T09:00:00', tzid: 'Europe/London', rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=6' } },
  { tool: 'expand_recurrence', arguments: { start: '2024-01-01T08:00:00', tzid: 'UTC', rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29;COUNT=4' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-03-03T10:00:00', tzid: NY, rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=8' } },
  // COUNT counts the rule's instances; EXDATE then removes one, leaving 7.
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T10:00:00', tzid: NY, rrule: 'FREQ=MONTHLY;BYDAY=FR;BYSETPOS=2;COUNT=8', exdates: ['2026-07-10T10:00:00'] } },
  // RFC 5545's own WKST example.
  { tool: 'expand_recurrence', arguments: { start: '1997-08-05T09:00:00', tzid: NY, rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO' } },
  { tool: 'expand_recurrence', arguments: { start: '1997-08-05T09:00:00', tzid: NY, rrule: 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU' } },
  // Invalid dates are skipped, not clamped.
  { tool: 'expand_recurrence', arguments: { start: '2026-01-31T18:30:00', tzid: 'Europe/Paris', rrule: 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=5' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-31T18:30:00', tzid: 'Europe/Paris', rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=4' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-30T07:15:00', tzid: 'Asia/Singapore', rrule: 'FREQ=MONTHLY;COUNT=4' } },
  { tool: 'expand_recurrence', arguments: { start: '1997-05-19T09:00:00', tzid: NY, rrule: 'FREQ=YEARLY;BYDAY=20MO;COUNT=3' } },
  // US Presidential Election day (RFC 5545's example).
  { tool: 'expand_recurrence', arguments: { start: '1996-11-05T09:00:00', tzid: NY, rrule: 'FREQ=YEARLY;INTERVAL=4;BYMONTH=11;BYDAY=TU;BYMONTHDAY=2,3,4,5,6,7,8;COUNT=3' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T12:00:00', tzid: 'UTC', rrule: 'FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13;COUNT=4' } },
  // UNTIL is inclusive and compared in UTC: 09:00 in New York in January is 14:00Z.
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T09:00:00', tzid: NY, rrule: 'FREQ=DAILY;BYMONTH=1;UNTIL=20260105T140000Z' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T09:00:00', tzid: NY, rrule: 'FREQ=DAILY;UNTIL=20260105' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T09:00:00', tzid: NY, rrule: 'FREQ=DAILY;COUNT=3;UNTIL=20260105T140000Z' } },
  // YEARLY with BYMONTHDAY and no BYMONTH is every month.
  { tool: 'expand_recurrence', arguments: { start: '2026-05-01T08:00:00', tzid: 'Asia/Tokyo', rrule: 'FREQ=YEARLY;BYMONTHDAY=1;COUNT=3' } },
  // Daylight saving ends 2026-10-25 in Berlin.
  { tool: 'expand_recurrence', arguments: { start: '2026-10-18T09:00:00', tzid: 'Europe/Berlin', rrule: 'FREQ=WEEKLY;COUNT=3' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T12:00:00', tzid: 'Asia/Tokyo', rrule: 'FREQ=DAILY;INTERVAL=10', limit: 3 } },
  // Southern hemisphere: Sydney leaves daylight saving on 2026-04-05.
  { tool: 'expand_recurrence', arguments: { start: '2026-03-01T09:00:00', tzid: 'Australia/Sydney', rrule: 'FREQ=MONTHLY;BYDAY=-1SU;COUNT=3' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T09:00:00', tzid: NY, rrule: 'FREQ=HOURLY;COUNT=3' } },
  { tool: 'expand_recurrence', arguments: { start: '2026-01-01T09:00:00', tzid: 'Mars/Olympus_Mons', rrule: 'FREQ=DAILY;COUNT=3' } },
  // COUNT counts from the start, not from the window.
  { tool: 'occurrences_between', arguments: { start: '2026-01-07T09:00:00', tzid: NY, rrule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=10', from: '2026-02-15T00:00:00', to: '2026-12-31T23:59:59' } },
  { tool: 'occurrences_between', arguments: { start: '2026-01-13T18:00:00', tzid: 'Europe/London', rrule: 'FREQ=MONTHLY;BYDAY=2TU', from: '2026-03-01T00:00:00', to: '2026-07-14T18:00:00', exdates: ['2026-05-12T18:00:00'] } },
  { tool: 'parse_rule', arguments: { rrule: 'FREQ=MONTHLY;BYDAY=-1FR,2MO;INTERVAL=3;COUNT=12' } },
  { tool: 'parse_rule', arguments: { rrule: 'FREQ=MONTHLY;BYSETPOS=1' } },
  { tool: 'parse_rule', arguments: { rrule: 'FREQ=WEEKLY;BYMONTHDAY=3' } },
  { tool: 'parse_rule', arguments: { rrule: 'FREQ=WEEKLY;BYDAY=1MO' } },
  { tool: 'parse_rule', arguments: { rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTH=3' } },
  { tool: 'parse_rule', arguments: { rrule: 'FREQ=DAILY;INTERVAL=0' } },
  { tool: 'parse_rule', arguments: { rrule: 'FREQ=YEARLY;BYWEEKNO=20' } },
]
