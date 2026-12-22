// tz-convert: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names the IANA time zone database and states only the formats and how a
// local time in a gap or an overlap is treated; the offsets come from the tz database as the
// runtime's ICU has it (Node 26, tzdata 2026a), for past years whose rules are settled.

export const slug = 'tz-convert'
export const level = 'hard'
export const split = 'train'
export const label = 'Productivity'
export const standard = true

export const requirement = `**System Scope:** Time zone conversions for a meeting scheduler, using the rules of the IANA time zone database (tz database) for any of its zone names, including half-hour and quarter-hour offsets, daylight-saving rules that shift by other than an hour, and zones that changed their rules or skipped a day.

**Required Capabilities:**

1. **Feature: From UTC**
   - Description: The local wall-clock time (\`YYYY-MM-DDTHH:MM:SS\`) and the UTC offset (\`+HH:MM\` or \`-HH:MM\`) in a zone at a UTC instant.
   - Key Inputs: The zone name and the instant (\`YYYY-MM-DDTHH:MM:SSZ\`).

2. **Feature: To UTC**
   - Description: The UTC instant (\`YYYY-MM-DDTHH:MM:SSZ\`) and the offset of a local wall-clock time in a zone. A local time that does not exist there (skipped when clocks went forward) is an error. A local time that happened twice (when clocks went back) is its first occurrence unless the second is asked for.
   - Key Inputs: The zone name, the local time (\`YYYY-MM-DDTHH:MM\` or \`YYYY-MM-DDTHH:MM:SS\`), and which occurrence (\`first\` or \`second\`; default \`first\`).

3. **Feature: Offset Changes in a Year**
   - Description: Every change of a zone's UTC offset during a calendar year (UTC), in order: the instant it took effect (\`YYYY-MM-DDTHH:MM:SSZ\`) with the offset before and after. A change of the zone's abbreviation alone is not an offset change.
   - Key Inputs: The zone name and the year.

Years 1970 to 2037 only. A name that is not a tz database zone, and an instant or local time not in the stated form, are errors.`

const zone = { type: 'string', description: 'IANA time zone name, e.g. Europe/Berlin.' }
export const tools = [
  {
    name: 'from_utc',
    description: 'Local wall-clock time and UTC offset in a zone at a UTC instant.',
    parameters: { type: 'object', properties: { zone, instant: { type: 'string', description: 'UTC instant, YYYY-MM-DDTHH:MM:SSZ.' } }, required: ['zone', 'instant'] },
  },
  {
    name: 'to_utc',
    description: 'UTC instant of a local wall-clock time in a zone; an error in a gap, first or second occurrence in an overlap.',
    parameters: {
      type: 'object',
      properties: { zone, local_time: { type: 'string', description: 'YYYY-MM-DDTHH:MM or YYYY-MM-DDTHH:MM:SS.' }, occurrence: { type: 'string', enum: ['first', 'second'], description: 'Which occurrence of a repeated local time. Default first.' } },
      required: ['zone', 'local_time'],
    },
  },
  {
    name: 'offset_transitions',
    description: "Every change of a zone's UTC offset in a year: when, the offset before and after.",
    parameters: { type: 'object', properties: { zone, year: { type: 'integer', description: 'The year, 1970 to 2037.' } }, required: ['zone', 'year'] },
  },
]

const MIN = 60_000, HOUR = 60 * MIN
const fmtCache = new Map()
function fmt(z) {
  if (typeof z !== 'string' || (!z.includes('/') && z !== 'UTC')) throw new Error(`not a tz database zone: ${z}`)
  if (!fmtCache.has(z)) {
    let f
    try { f = new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) } catch { throw new Error(`not a tz database zone: ${z}`) }
    fmtCache.set(z, f)
  }
  return fmtCache.get(z)
}
/** Local wall-clock fields at instant t, as a UTC timestamp of the same fields. */
function wall(z, t) {
  const p = Object.fromEntries(fmt(z).formatToParts(new Date(t)).map(x => [x.type, x.value]))
  const d = new Date(0); d.setUTCFullYear(Number(p.year), Number(p.month) - 1, Number(p.day)); d.setUTCHours(Number(p.hour), Number(p.minute), Number(p.second), 0)
  return d.getTime()
}
const offsetMs = (z, t) => wall(z, t) - Math.floor(t / 1000) * 1000
const pad = n => String(n).padStart(2, '0')
const off = ms => { const m = Math.round(ms / MIN), s = m < 0 ? '-' : '+', a = Math.abs(m); return `${s}${pad(Math.floor(a / 60))}:${pad(a % 60)}` }
const stamp = t => new Date(t).toISOString().slice(0, 19)
const years = y => { if (!Number.isInteger(y) || y < 1970 || y > 2037) throw new Error('years 1970 to 2037 only'); return y }
function instant(s) {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/)
  if (!m) throw new Error(`not a YYYY-MM-DDTHH:MM:SSZ instant: ${s}`)
  return fields(m.slice(1).map(Number), s)
}
function local(s) {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/)
  if (!m) throw new Error(`not a YYYY-MM-DDTHH:MM[:SS] local time: ${s}`)
  return fields(m.slice(1).map(v => Number(v ?? 0)), s)
}
function fields([y, mo, d, h, mi, se], s) {
  years(y)
  const t = Date.UTC(y, mo - 1, d, h, mi, se), b = new Date(t)
  if (b.getUTCMonth() !== mo - 1 || b.getUTCDate() !== d || h > 23 || mi > 59 || se > 59) throw new Error(`no such time: ${s}`)
  return t
}

export const impl = {
  from_utc: ({ zone: z, instant: s }) => {
    const t = instant(s), o = offsetMs(z, t)
    return { zone: z, local_time: stamp(t + o), offset: off(o) }
  },
  to_utc: ({ zone: z, local_time, occurrence = 'first' }) => {
    if (!['first', 'second'].includes(occurrence)) throw new Error(`occurrence must be first or second: ${occurrence}`)
    const L = local(local_time)
    const offsets = new Set()
    for (let h = -30; h <= 30; h++) offsets.add(offsetMs(z, L + h * HOUR))
    const hits = [...offsets].map(o => L - o).filter(t => offsetMs(z, t) === L - t).sort((a, b) => a - b)
    if (!hits.length) throw new Error(`${local_time} does not exist in ${z} (clocks went forward)`)
    const t = occurrence === 'second' && hits.length > 1 ? hits[1] : hits[0]
    return { zone: z, utc: `${stamp(t)}Z`, offset: off(L - t) }
  },
  offset_transitions: ({ zone: z, year }) => {
    years(year); fmt(z)
    const start = Date.UTC(year, 0, 1), end = Date.UTC(year + 1, 0, 1), step = 3 * HOUR, out = []
    let prev = offsetMs(z, start - 1000)
    for (let t = start; t < end; t += step) {
      const next = Math.min(t + step, end) - 1000, o = offsetMs(z, next)
      if (o === prev) continue
      let lo = t - 1000, hi = next // offset at lo is prev, at hi is o
      while (hi - lo > 1000) { const mid = lo + Math.floor((hi - lo) / 2000) * 1000; if (offsetMs(z, mid) === prev) lo = mid; else hi = mid }
      out.push({ at: `${stamp(hi)}Z`, offset_before: off(prev), offset_after: off(o) })
      prev = o
    }
    return { zone: z, year, transitions: out }
  },
}

export const tests = [
  { tool: 'from_utc', arguments: { zone: 'Asia/Kathmandu', instant: '2026-11-23T00:00:00Z' } },
  { tool: 'from_utc', arguments: { zone: 'Australia/Lord_Howe', instant: '2026-01-15T12:00:00Z' } },
  { tool: 'from_utc', arguments: { zone: 'Pacific/Chatham', instant: '2026-06-01T00:00:00Z' } },
  { tool: 'from_utc', arguments: { zone: 'America/St_Johns', instant: '2026-07-01T12:00:00Z' } },
  { tool: 'from_utc', arguments: { zone: 'Pacific/Kiritimati', instant: '2026-12-31T11:00:00Z' } },
  { tool: 'from_utc', arguments: { zone: 'Mars/Olympus_Mons', instant: '2026-01-01T00:00:00Z' } },
  { tool: 'to_utc', arguments: { zone: 'America/New_York', local_time: '2026-03-08T02:30' } },
  { tool: 'to_utc', arguments: { zone: 'America/New_York', local_time: '2026-11-01T01:30' } },
  { tool: 'to_utc', arguments: { zone: 'America/New_York', local_time: '2026-11-01T01:30', occurrence: 'second' } },
  { tool: 'to_utc', arguments: { zone: 'Australia/Lord_Howe', local_time: '2026-04-05T01:45', occurrence: 'second' } },
  { tool: 'to_utc', arguments: { zone: 'Pacific/Apia', local_time: '2011-12-30T12:00' } },
  { tool: 'to_utc', arguments: { zone: 'America/Sao_Paulo', local_time: '2018-11-04T00:30' } },
  { tool: 'to_utc', arguments: { zone: 'Europe/Dublin', local_time: '2026-07-01T12:00' } },
  { tool: 'offset_transitions', arguments: { zone: 'Europe/Berlin', year: 2026 } },
  { tool: 'offset_transitions', arguments: { zone: 'Australia/Lord_Howe', year: 2026 } },
  { tool: 'offset_transitions', arguments: { zone: 'Pacific/Apia', year: 2011 } },
  { tool: 'offset_transitions', arguments: { zone: 'Africa/Casablanca', year: 2023 } },
  { tool: 'offset_transitions', arguments: { zone: 'America/Sao_Paulo', year: 2018 } },
  { tool: 'offset_transitions', arguments: { zone: 'Europe/Berlin', year: 1969 } },
]
