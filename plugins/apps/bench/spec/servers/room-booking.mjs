// room-booking: a written-to-spec stateful server in Tool-Genesis's format (bench/spec/README.md).
// Meeting rooms with opening hours and a cleaning buffer after each booking; single and weekly
// bookings (all or nothing), cancellations, reschedules that leave the booking as it was when
// they fail, free-room search and utilisation. Every rule the tests rely on is stated. The tests
// run in order on one server (createImpl).

export const slug = 'room-booking'
export const level = 'hard'
export const split = 'test'
export const label = 'Productivity'

export const requirement = `**System Scope:** The booking service for an office's meeting rooms: rooms with opening hours and a cleaning buffer, single and weekly bookings, cancellations, reschedules, a search for free rooms and a utilisation report.

**Required Capabilities:**

1. **Feature: Create Room**
   - Description: Add a room with a unique name (ignoring case), a capacity (1 to 500), opening and closing times (default \`08:00\` and \`18:00\`) and a cleaning buffer in minutes after each booking (0 to 120, a multiple of 15, default 0). Rooms get ids \`RM-01\`, \`RM-02\`, ... Returns the room.
   - Key Inputs: The name, the capacity, the opening time, the closing time and the buffer (the last three optional).

2. **Feature: Book Room**
   - Description: Book a room on a date from a start time to an end time, for a title and a number of attendees. Bookings get ids \`BK-0001\`, \`BK-0002\`, ... Returns the booking.
   - Key Inputs: The room id, the date, the start and end times, the title and the attendees.

3. **Feature: Book Weekly**
   - Description: Book the same room and times on a date and on the same weekday for the following weeks, for a number of weeks in all (2 to 52). Either every occurrence is booked or none is: when one cannot be, it is an error naming the first date that fails, and nothing is booked. The bookings get consecutive ids in date order. Returns the bookings.
   - Key Inputs: The room id, the first date, the start and end times, the title, the attendees and the number of weeks.

4. **Feature: Cancel Booking**
   - Description: Cancel a confirmed booking; its time becomes free. Cancelling a booking that is already cancelled is an error. Returns the booking.
   - Key Inputs: The booking id.

5. **Feature: Reschedule Booking**
   - Description: Move a confirmed booking to another date, times or room (any of them; what is not given stays). The moved booking must meet every rule a new booking meets, not counting its own old time. When it cannot be moved, it is an error and the booking stays exactly as it was. Returns the booking, with the same id.
   - Key Inputs: The booking id, and the new room id, date, start time and end time (each optional).

6. **Feature: Find Free Rooms**
   - Description: The rooms that could take a booking on a date from a start to an end time for a number of attendees, by the same rules as a booking, ordered by capacity and then id. Returns their ids and names (an empty list when none).
   - Key Inputs: The date, the start and end times and the attendees.

7. **Feature: Room Schedule**
   - Description: A room's confirmed bookings on a date, ordered by start time.
   - Key Inputs: The room id and the date.

8. **Feature: Room Utilisation**
   - Description: For a room and a date range (both ends included), the booked minutes of its confirmed bookings (buffers not counted), the open minutes (opening to closing on each weekday of the range), and the booked share as a percentage rounded half up to 1 decimal (\`37.5\`; 0 when the range has no open minutes).
   - Key Inputs: The room id, the first date and the last date.

**Booking rules,** checked for every booking, weekly occurrence and reschedule, in this order: the room exists; the date is a real \`YYYY-MM-DD\` date on a weekday (Monday to Friday; rooms are closed at weekends); times are \`HH:MM\` on a quarter hour (\`:00\`, \`:15\`, \`:30\`, \`:45\`); the start is before the end; the booking is within the room's opening hours (it may end exactly at closing; its buffer may run past closing); the attendees are 1 to the room's capacity; and it does not clash. A booking occupies its room from its start to its end plus the room's buffer; two bookings of a room clash when those spans overlap, so with a 15-minute buffer a booking ending at 10:00 blocks a start before 10:15, and a new booking must also end 15 minutes before the next one starts. With no buffer, back-to-back bookings (one ending at 10:00, the next starting at 10:00) are fine. A failed call changes nothing and uses no id.

**Formats:** a booking is its id, room id, date, start, end, title, attendees and status (\`confirmed\` or \`cancelled\`). Times are \`HH:MM\`. An unknown room or booking is an error.`

const time = what => ({ type: 'string', description: `${what}, HH:MM on a quarter hour.` })
const date = what => ({ type: 'string', description: `${what}, YYYY-MM-DD.` })
const room = { type: 'string', description: 'The room id, e.g. RM-01.' }
const bk = { type: 'string', description: 'The booking id, e.g. BK-0001.' }
const obj = (properties, required) => ({ type: 'object', properties, required })
export const tools = [
  { name: 'create_room', description: 'Add a meeting room.', parameters: obj({ name: { type: 'string', description: 'Unique room name (ignoring case).' }, capacity: { type: 'integer', description: 'Seats, 1 to 500.' }, opens: time('Opening time, default 08:00'), closes: time('Closing time, default 18:00'), buffer_minutes: { type: 'integer', description: 'Cleaning buffer after each booking: 0 to 120, a multiple of 15, default 0.' } }, ['name', 'capacity']) },
  { name: 'book_room', description: 'Book a room for one meeting.', parameters: obj({ room_id: room, date: date('The date'), start: time('Start'), end: time('End'), title: { type: 'string', description: 'Meeting title.' }, attendees: { type: 'integer', description: 'Number of attendees.' } }, ['room_id', 'date', 'start', 'end', 'title', 'attendees']) },
  { name: 'book_weekly', description: 'Book a room on the same weekday for several weeks, all or nothing.', parameters: obj({ room_id: room, first_date: date('The first date'), start: time('Start'), end: time('End'), title: { type: 'string', description: 'Meeting title.' }, attendees: { type: 'integer', description: 'Number of attendees.' }, weeks: { type: 'integer', description: 'Number of weeks in all, 2 to 52.' } }, ['room_id', 'first_date', 'start', 'end', 'title', 'attendees', 'weeks']) },
  { name: 'cancel_booking', description: 'Cancel a confirmed booking.', parameters: obj({ booking_id: bk }, ['booking_id']) },
  { name: 'reschedule_booking', description: 'Move a booking to another room, date or time.', parameters: obj({ booking_id: bk, room_id: room, date: date('The new date'), start: time('The new start'), end: time('The new end') }, ['booking_id']) },
  { name: 'find_free_rooms', description: 'Rooms that could take a booking.', parameters: obj({ date: date('The date'), start: time('Start'), end: time('End'), attendees: { type: 'integer', description: 'Number of attendees.' } }, ['date', 'start', 'end', 'attendees']) },
  { name: 'room_schedule', description: "A room's confirmed bookings on a date.", parameters: obj({ room_id: room, date: date('The date') }, ['room_id', 'date']) },
  { name: 'room_utilisation', description: "A room's booked share of its open time over a date range.", parameters: obj({ room_id: room, from: date('First date'), to: date('Last date, included') }, ['room_id', 'from', 'to']) },
]

const pad = (n, w = 2) => String(n).padStart(w, '0')
function dayOf(s, what = 'date') {
  const m = typeof s === 'string' && s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) throw new Error(`${what} must be YYYY-MM-DD: ${s}`)
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]), d = new Date(t)
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) throw new Error(`no such date: ${s}`)
  return t / 86_400_000
}
const iso = n => new Date(n * 86_400_000).toISOString().slice(0, 10)
const weekday = n => { const w = new Date(n * 86_400_000).getUTCDay(); return w >= 1 && w <= 5 }
function mins(s, what) {
  const m = typeof s === 'string' && s.match(/^(\d{2}):(\d{2})$/)
  if (!m || +m[1] > 23 || +m[2] > 59) throw new Error(`${what} must be HH:MM: ${s}`)
  if (+m[2] % 15) throw new Error(`${what} must be on a quarter hour: ${s}`)
  return +m[1] * 60 + +m[2]
}
const hhmm = n => `${pad(Math.floor(n / 60))}:${pad(n % 60)}`
const half1 = x => (Math.round(x * 10 + 1e-9) / 10)

export function createImpl() {
  const rooms = new Map(), bookings = new Map()
  let nextRoom = 1, nextBk = 1
  const getRoom = id => { const r = rooms.get(String(id ?? '')); if (!r) throw new Error(`unknown room: ${id}`); return r }
  const getBk = id => { const b = bookings.get(String(id ?? '')); if (!b) throw new Error(`unknown booking: ${id}`); return b }
  const view = b => ({ booking_id: b.id, room_id: b.room, date: iso(b.day), start: hhmm(b.start), end: hhmm(b.end), title: b.title, attendees: b.attendees, status: b.status })
  const roomView = r => ({ room_id: r.id, name: r.name, capacity: r.capacity, opens: hhmm(r.opens), closes: hhmm(r.closes), buffer_minutes: r.buffer })

  /** Check a candidate booking; `ignore` is the booking being moved. Returns the normalised slot. */
  function check({ room_id, day, dateText, start, end, attendees }, ignore) {
    const r = getRoom(room_id)
    const d = day ?? dayOf(dateText)
    if (!weekday(d)) throw new Error(`rooms are closed at weekends: ${iso(d)}`)
    const s = typeof start === 'number' ? start : mins(start, 'start'), e = typeof end === 'number' ? end : mins(end, 'end')
    if (s >= e) throw new Error('the start must be before the end')
    if (s < r.opens || e > r.closes) throw new Error(`outside ${r.id}'s opening hours (${hhmm(r.opens)}-${hhmm(r.closes)})`)
    if (!Number.isInteger(attendees) || attendees < 1 || attendees > r.capacity) throw new Error(`attendees must be 1 to ${r.capacity}: ${attendees}`)
    for (const b of bookings.values()) {
      if (b === ignore || b.status !== 'confirmed' || b.room !== r.id || b.day !== d) continue
      if (s < b.end + r.buffer && b.start < e + r.buffer) throw new Error(`clashes with ${b.id} (${hhmm(b.start)}-${hhmm(b.end)}) on ${iso(d)}`)
    }
    return { room: r.id, day: d, start: s, end: e, attendees }
  }
  const title = t => { if (typeof t !== 'string' || !t.trim()) throw new Error('a title is required'); return t }

  return {
    create_room: ({ name, capacity, opens = '08:00', closes = '18:00', buffer_minutes = 0 }) => {
      if (typeof name !== 'string' || !name.trim()) throw new Error('a name is required')
      if ([...rooms.values()].some(r => r.name.toLowerCase() === name.trim().toLowerCase())) throw new Error(`a room named ${name} already exists`)
      if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) throw new Error(`capacity must be 1 to 500: ${capacity}`)
      const o = mins(opens, 'opens'), c = mins(closes, 'closes')
      if (o >= c) throw new Error('a room must open before it closes')
      if (!Number.isInteger(buffer_minutes) || buffer_minutes < 0 || buffer_minutes > 120 || buffer_minutes % 15) throw new Error(`buffer_minutes must be 0 to 120 in steps of 15: ${buffer_minutes}`)
      const r = { id: `RM-${pad(nextRoom++)}`, name: name.trim(), capacity, opens: o, closes: c, buffer: buffer_minutes }
      rooms.set(r.id, r)
      return roomView(r)
    },
    book_room: ({ room_id, date, start, end, title: t, attendees }) => {
      const slot = check({ room_id, dateText: date, start, end, attendees })
      const b = { id: `BK-${pad(nextBk++, 4)}`, ...slot, title: title(t), status: 'confirmed' }
      bookings.set(b.id, b)
      return view(b)
    },
    book_weekly: ({ room_id, first_date, start, end, title: t, attendees, weeks }) => {
      if (!Number.isInteger(weeks) || weeks < 2 || weeks > 52) throw new Error(`weeks must be 2 to 52: ${weeks}`)
      title(t)
      const d0 = dayOf(first_date, 'first_date'), slots = []
      for (let i = 0; i < weeks; i++) {
        try { slots.push(check({ room_id, day: d0 + 7 * i, start, end, attendees })) } catch (e) { throw new Error(`cannot book ${iso(d0 + 7 * i)}: ${e.message}`) }
      }
      return { bookings: slots.map(s => { const b = { id: `BK-${pad(nextBk++, 4)}`, ...s, title: t, status: 'confirmed' }; bookings.set(b.id, b); return view(b) }) }
    },
    cancel_booking: ({ booking_id }) => {
      const b = getBk(booking_id)
      if (b.status === 'cancelled') throw new Error(`${b.id} is already cancelled`)
      b.status = 'cancelled'
      return view(b)
    },
    reschedule_booking: ({ booking_id, room_id, date, start, end }) => {
      const b = getBk(booking_id)
      if (b.status === 'cancelled') throw new Error(`${b.id} is cancelled`)
      const slot = check({ room_id: room_id ?? b.room, day: date === undefined ? b.day : dayOf(date), start: start ?? b.start, end: end ?? b.end, attendees: b.attendees }, b)
      Object.assign(b, slot)
      return view(b)
    },
    find_free_rooms: ({ date, start, end, attendees }) => {
      const d = dayOf(date)
      mins(start, 'start'); mins(end, 'end')
      if (!Number.isInteger(attendees) || attendees < 1) throw new Error(`attendees must be at least 1: ${attendees}`)
      const free = [...rooms.values()].filter(r => { try { check({ room_id: r.id, day: d, start, end, attendees }); return true } catch { return false } })
      free.sort((a, b) => a.capacity - b.capacity || a.id.localeCompare(b.id))
      return { rooms: free.map(r => ({ room_id: r.id, name: r.name })) }
    },
    room_schedule: ({ room_id, date }) => {
      const r = getRoom(room_id), d = dayOf(date)
      return { room_id: r.id, date: iso(d), bookings: [...bookings.values()].filter(b => b.room === r.id && b.day === d && b.status === 'confirmed').sort((a, b) => a.start - b.start).map(view) }
    },
    room_utilisation: ({ room_id, from, to }) => {
      const r = getRoom(room_id), a = dayOf(from, 'from'), z = dayOf(to, 'to')
      if (z < a) throw new Error('the last date is before the first')
      let open = 0
      for (let d = a; d <= z; d++) if (weekday(d)) open += r.closes - r.opens
      const booked = [...bookings.values()].filter(b => b.room === r.id && b.status === 'confirmed' && b.day >= a && b.day <= z).reduce((s, b) => s + b.end - b.start, 0)
      return { room_id: r.id, booked_minutes: booked, open_minutes: open, utilisation_percent: open ? half1(booked / open * 100) : 0 }
    },
  }
}

const t = (tool, args) => ({ tool, arguments: args })
const B = (room_id, date, start, end, title, attendees) => t('book_room', { room_id, date, start, end, title, attendees })
// 2026-03-02 is a Monday.
export const tests = [
  t('create_room', { name: 'Atlas', capacity: 8 }),
  t('create_room', { name: 'Borealis', capacity: 20, opens: '09:00', closes: '17:30', buffer_minutes: 15 }),
  t('create_room', { name: 'Cove', capacity: 4, buffer_minutes: 30 }),
  t('create_room', { name: 'atlas', capacity: 6 }),
  t('create_room', { name: 'Dome', capacity: 600 }),
  t('create_room', { name: 'Dome', capacity: 50, buffer_minutes: 10 }),
  t('create_room', { name: 'Dome', capacity: 50, opens: '18:00', closes: '08:00' }),
  t('create_room', { name: 'Dome', capacity: 50, closes: '20:00' }),
  // Simple bookings; back to back with no buffer.
  B('RM-01', '2026-03-02', '09:00', '10:00', 'Standup', 6),
  B('RM-01', '2026-03-02', '10:00', '11:30', 'Planning', 8),
  B('RM-01', '2026-03-02', '11:15', '12:00', 'Overlap', 3),
  B('RM-01', '2026-03-02', '08:45', '09:15', 'Overlap start', 3),
  // Rule order: weekend, format, quarter hours, start before end, hours, attendees.
  B('RM-01', '2026-03-07', '09:00', '10:00', 'Saturday', 2),
  B('RM-01', '2026-02-30', '09:00', '10:00', 'No such day', 2),
  B('RM-01', '2026-03-03', '25:00', '26:00', 'Bad time', 2),
  B('RM-01', '2026-03-03', '09:10', '10:00', 'Off quarter', 2),
  B('RM-01', '2026-03-03', '10:00', '10:00', 'Empty', 2),
  B('RM-01', '2026-03-03', '17:00', '18:15', 'Past closing', 2),
  B('RM-01', '2026-03-03', '17:00', '18:00', 'Until closing', 2),
  B('RM-01', '2026-03-03', '07:45', '08:30', 'Before opening', 2),
  B('RM-01', '2026-03-03', '12:00', '13:00', 'Too many', 9),
  B('RM-01', '2026-03-03', '12:00', '13:00', 'Nobody', 0),
  B('RM-09', '2026-03-03', '12:00', '13:00', 'No room', 2),
  // The failed calls used no ids: this is BK-0004.
  B('RM-02', '2026-03-02', '09:00', '10:00', 'Review', 12),
  // Borealis's 15-minute buffer: 10:00 is blocked, 10:15 is not; a booking must end 15 minutes before the next.
  B('RM-02', '2026-03-02', '10:00', '11:00', 'Too soon', 5),
  B('RM-02', '2026-03-02', '10:15', '11:00', 'Just after', 5),
  B('RM-02', '2026-03-02', '13:00', '14:00', 'Afternoon', 5),
  B('RM-02', '2026-03-02', '12:00', '12:50', 'Off quarter end', 5),
  B('RM-02', '2026-03-02', '12:00', '13:00', 'Ends into buffer', 5),
  B('RM-02', '2026-03-02', '12:00', '12:45', 'Ends in time', 5),
  // The buffer may run past closing.
  B('RM-02', '2026-03-02', '16:30', '17:30', 'Last slot', 5),
  t('room_schedule', { room_id: 'RM-02', date: '2026-03-02' }),
  // Free rooms: capacity, then id; buffers count.
  t('find_free_rooms', { date: '2026-03-02', start: '10:00', end: '11:00', attendees: 4 }),
  t('find_free_rooms', { date: '2026-03-02', start: '11:30', end: '12:00', attendees: 4 }),
  t('find_free_rooms', { date: '2026-03-02', start: '09:00', end: '10:00', attendees: 30 }),
  t('find_free_rooms', { date: '2026-03-02', start: '08:00', end: '09:00', attendees: 3 }),
  // Weekly: all or nothing, naming the first date that fails.
  t('book_weekly', { room_id: 'RM-03', first_date: '2026-03-03', start: '14:00', end: '15:00', title: '1:1', attendees: 2, weeks: 4 }),
  B('RM-01', '2026-03-24', '14:00', '15:00', 'Blocker', 2),
  t('book_weekly', { room_id: 'RM-01', first_date: '2026-03-03', start: '14:00', end: '15:00', title: 'Weekly sync', attendees: 6, weeks: 5 }),
  t('room_schedule', { room_id: 'RM-01', date: '2026-03-10' }),
  t('book_weekly', { room_id: 'RM-01', first_date: '2026-03-04', start: '14:00', end: '15:00', title: 'Weekly sync', attendees: 6, weeks: 3 }),
  t('book_weekly', { room_id: 'RM-01', first_date: '2026-03-06', start: '09:00', end: '09:30', title: 'Once', attendees: 2, weeks: 1 }),
  B('RM-01', '2026-03-02', '13:00', '14:00', 'Next id', 2),
  // Cancel frees the time; twice is an error.
  t('cancel_booking', { booking_id: 'BK-0002' }),
  t('cancel_booking', { booking_id: 'BK-0002' }),
  B('RM-01', '2026-03-02', '10:30', '11:15', 'Into the freed slot', 4),
  t('cancel_booking', { booking_id: 'BK-0999' }),
  // Reschedules: a clash leaves the booking as it was; its own old time does not count.
  t('reschedule_booking', { booking_id: 'BK-0001', start: '09:30', end: '10:30' }),
  t('room_schedule', { room_id: 'RM-01', date: '2026-03-02' }),
  t('reschedule_booking', { booking_id: 'BK-0001', start: '09:45', end: '10:45' }),
  t('room_schedule', { room_id: 'RM-01', date: '2026-03-02' }),
  t('reschedule_booking', { booking_id: 'BK-0001', start: '08:30', end: '09:30' }),
  t('reschedule_booking', { booking_id: 'BK-0004', room_id: 'RM-03' }),
  t('reschedule_booking', { booking_id: 'BK-0005', room_id: 'RM-01', date: '2026-03-05' }),
  t('reschedule_booking', { booking_id: 'BK-0002', start: '15:00', end: '16:00' }),
  t('room_schedule', { room_id: 'RM-01', date: '2026-03-05' }),
  t('room_schedule', { room_id: 'RM-02', date: '2026-03-02' }),
  // Cove's 30-minute buffer and its weekly bookings.
  t('find_free_rooms', { date: '2026-03-10', start: '15:15', end: '16:00', attendees: 2 }),
  t('find_free_rooms', { date: '2026-03-10', start: '15:30', end: '16:00', attendees: 2 }),
  // Utilisation: weekdays only, buffers not counted, cancelled bookings not counted.
  t('room_utilisation', { room_id: 'RM-01', from: '2026-03-02', to: '2026-03-08' }),
  t('room_utilisation', { room_id: 'RM-02', from: '2026-03-02', to: '2026-03-02' }),
  t('room_utilisation', { room_id: 'RM-03', from: '2026-03-01', to: '2026-03-31' }),
  t('room_utilisation', { room_id: 'RM-04', from: '2026-03-07', to: '2026-03-08' }),
  t('room_utilisation', { room_id: 'RM-01', from: '2026-03-08', to: '2026-03-02' }),
]
