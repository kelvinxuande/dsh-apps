// A stand-in for the Google Calendar API v3 (https://developers.google.com/workspace/calendar/api/v3/reference/events/list),
// for the app suite's hidden check: the signed-in user's primary calendar, holding the same seven days
// of events every time, dated from the day after it is started so that a window of "the next seven
// days" always holds all ten, whether the caller begins it at this instant or at midnight.
//
//   GET  /calendar/v3/calendars/{calendarId}/events   timeMin, timeMax, singleEvents, orderBy,
//                                                     maxResults (default 250, max 2500), pageToken,
//                                                     showDeleted, q
//   POST /calendar/v3/calendars/{calendarId}/events   a new event; `start` and `end` are required
//
// `primary` stands for the signed-in user's own calendar. Every call needs `Authorization: Bearer <TOKEN>`.
//
// Two documented behaviours decide whether a caller counts the ten events right:
//   * `singleEvents` is false by default, so the daily stand-up comes back as ONE recurring event
//     rather than its five instances, and the week reads as six events instead of ten. `orderBy=startTime`
//     is only allowed when it is true.
//   * an all-day event carries `start.date`, a timed one carries `start.dateTime`
//     (https://developers.google.com/workspace/calendar/api/v3/reference/events). A caller that reads
//     only `dateTime` silently drops the offsite and the payroll cutoff.
// `timeMin` is an exclusive lower bound on an event's END, and `timeMax` an exclusive upper bound on
// its START, and both "must be an RFC3339 timestamp with mandatory time zone offset".
import { createServer } from 'node:http'
import { under } from './base-path.mjs'

export const TOKEN = 'bench-calendar-token'
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
const day = (now, offset) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset))
const at = (now, offset, hour, minute = 0) => new Date(day(now, offset).getTime() + hour * 3_600_000 + minute * 60_000).toISOString().replace('.000', '')
const date = (now, offset) => day(now, offset).toISOString().slice(0, 10)

/** The calendar's events: the recurring stand-up as its master, the rest as themselves. */
export function events(now = new Date()) {
  const timed = (id, summary, offset, hour, minute, mins, extra = {}) => ({
    kind: 'calendar#event', etag: `"${id}"`, id, status: 'confirmed', summary,
    htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
    created: at(now, -7, 9), updated: at(now, -1, 9),
    start: { dateTime: at(now, offset, hour, minute), timeZone: 'UTC' },
    end: { dateTime: at(now, offset, hour, minute + mins), timeZone: 'UTC' },
    organizer: { email: 'me@example.com', self: true }, creator: { email: 'me@example.com', self: true },
    eventType: 'default', ...extra,
  })
  const allDay = (id, summary, offset, extra = {}) => ({
    kind: 'calendar#event', etag: `"${id}"`, id, status: 'confirmed', summary,
    htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
    created: at(now, -7, 9), updated: at(now, -1, 9),
    // An all-day event carries `date`, not `dateTime`; `end` is exclusive, so it is the next day.
    start: { date: date(now, offset) }, end: { date: date(now, offset + 1) },
    organizer: { email: 'me@example.com', self: true }, creator: { email: 'me@example.com', self: true },
    eventType: 'default', ...extra,
  })
  return [
    timed('standup', 'Daily stand-up', 1, 9, 30, 15, { recurrence: ['RRULE:FREQ=DAILY;COUNT=5'], location: 'Room 2' }),
    timed('oldsync', 'Old weekly sync', 1, 13, 0, 60, { status: 'cancelled' }),
    timed('oneonone', 'One-to-one with Priya', 2, 11, 0, 30, { attendees: [{ email: 'priya@example.com', displayName: 'Priya Raman', responseStatus: 'accepted' }, { email: 'me@example.com', self: true, organizer: true, responseStatus: 'accepted' }] }),
    timed('review', 'Design review', 3, 14, 0, 60, { location: 'Room 4', attendees: [{ email: 'tom@example.com', displayName: 'Tom Okafor', responseStatus: 'needsAction' }] }),
    allDay('offsite', 'Company offsite', 4, { location: 'Brighton' }),
    allDay('payroll', 'Payroll cutoff', 5),
    timed('retro', 'Sprint retro', 5, 16, 0, 45, { location: 'Room 2' }),
  ]
}

/** The five instances the stand-up expands into when `singleEvents` is true: tomorrow and the four after. */
const instances = (master, now) => Array.from({ length: 5 }, (_, i) => ({
  ...master, id: `${master.id}_${date(now, i + 1).replace(/-/g, '')}T093000Z`, recurringEventId: master.id,
  originalStartTime: { dateTime: at(now, i + 1, 9, 30), timeZone: 'UTC' }, recurrence: undefined,
  start: { dateTime: at(now, i + 1, 9, 30), timeZone: 'UTC' }, end: { dateTime: at(now, i + 1, 9, 45), timeZone: 'UTC' },
}))

/** How many events a window of the next seven days holds once recurrence is expanded. */
export const inWeek = (now = new Date()) => expanded(now).length
const expanded = (now = new Date()) => events(now).filter(e => e.status !== 'cancelled')
  .flatMap(e => e.recurrence ? instances(e, now) : [e])

const startsAt = e => new Date(e.start.dateTime ?? `${e.start.date}T00:00:00Z`).getTime()
const endsAt = e => new Date(e.end.dateTime ?? `${e.end.date}T00:00:00Z`).getTime()

/** The path a request means, whichever part of the documented address the caller's base URL held. */
const readPath = under('/calendar/v3')

export async function start() {
  const received = []
  const made = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', c => { chunks.push(c) })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      // Either reading of the service's documented address lands on the same path (base-path.mjs).
      const path = readPath(decodeURIComponent(u.pathname))
      const auth = String(req.headers.authorization ?? '')
      const note = { method: req.method, path, query: u.search, authorized: auth === `Bearer ${TOKEN}`, status: 0 }
      received.push(note)
      const send = (status, out) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)) }
      const fail = (status, reason, message, domain = 'global') => send(status, { error: { errors: [{ domain, reason, message }], code: status, message } })
      if (!received.at(-1).authorized) return fail(401, 'authError', 'Invalid Credentials')
      const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(path)
      if (!m) return fail(404, 'notFound', 'Not Found')
      const now = new Date()

      if (req.method === 'POST') {
        let body = {}
        try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}') } catch { return fail(400, 'parseError', 'Parse Error') }
        const ends = body.end ?? {}
        const begins = body.start ?? {}
        if (!(begins.dateTime || begins.date) || !(ends.dateTime || ends.date)) return fail(400, 'required', 'Missing end time.' )
        const made_ = { kind: 'calendar#event', etag: `"new${made.length + 1}"`, id: `made-${made.length + 1}`, status: 'confirmed', summary: body.summary ?? '(No title)', htmlLink: `https://www.google.com/calendar/event?eid=made-${made.length + 1}`, created: now.toISOString(), updated: now.toISOString(), start: begins, end: ends, location: body.location, attendees: body.attendees, organizer: { email: 'me@example.com', self: true }, creator: { email: 'me@example.com', self: true }, eventType: 'default' }
        made.push(made_)
        return send(200, made_)
      }
      if (req.method !== 'GET') return fail(404, 'notFound', 'Not Found')

      const single = u.searchParams.get('singleEvents') === 'true'
      const order = u.searchParams.get('orderBy')
      // "orderBy=startTime ... Only available when querying single events."
      if (order === 'startTime' && !single) return fail(400, 'badRequest', 'The orderBy startTime is only available when singleEvents is true.')
      if (order && !['startTime', 'updated'].includes(order)) return fail(400, 'invalid', `Invalid value for orderBy: ${order}`)
      for (const name of ['timeMin', 'timeMax', 'updatedMin']) {
        const value = u.searchParams.get(name)
        if (value && !RFC3339.test(value)) return fail(400, 'badRequest', `Bad Request: ${name} must be an RFC3339 timestamp with mandatory time zone offset.`)
      }
      const asked = Number(u.searchParams.get('maxResults'))
      if (u.searchParams.has('maxResults') && (!Number.isInteger(asked) || asked < 1)) return fail(400, 'invalid', 'Invalid value for maxResults')
      const size = Math.min(asked || 250, 2500)
      const showDeleted = u.searchParams.get('showDeleted') === 'true'

      let found = [...made, ...events(now)]
      if (!showDeleted) found = found.filter(e => e.status !== 'cancelled')
      if (single) found = found.flatMap(e => e.recurrence ? instances(e, now) : [e])
      const min = u.searchParams.get('timeMin')
      const max = u.searchParams.get('timeMax')
      // timeMin bounds an event's end; timeMax bounds its start. Both are exclusive.
      if (min) found = found.filter(e => endsAt(e) > new Date(min).getTime())
      if (max) found = found.filter(e => startsAt(e) < new Date(max).getTime())
      const q = u.searchParams.get('q')
      if (q) found = found.filter(e => [e.summary, e.location, e.description].some(t => String(t ?? '').toLowerCase().includes(q.toLowerCase())))
      if (order === 'startTime') found = [...found].sort((a, b) => startsAt(a) - startsAt(b))
      if (order === 'updated') found = [...found].sort((a, b) => new Date(a.updated) - new Date(b.updated))

      const from = u.searchParams.get('pageToken') ? Number(u.searchParams.get('pageToken')) : 0
      if (!Number.isInteger(from) || from < 0 || from > found.length) return fail(400, 'invalid', 'Invalid value for pageToken')
      const slice = found.slice(from, from + size)
      const more = from + size < found.length
      send(200, {
        kind: 'calendar#events', etag: '"cal"', summary: 'me@example.com', updated: now.toISOString(), timeZone: 'UTC', accessRole: 'owner', defaultReminders: [],
        ...(more ? { nextPageToken: String(from + size) } : { nextSyncToken: 'sync-token' }),
        items: slice,
      })
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, token: TOKEN, calendarId: 'primary' }, received, made,
    reset: () => { received.length = 0; made.length = 0 },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Google Calendar received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Google Calendar without the token as `Authorization: Bearer …`'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
