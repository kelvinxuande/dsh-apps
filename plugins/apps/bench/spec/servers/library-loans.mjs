// library-loans: a written-to-spec stateful server in Tool-Genesis's format (bench/spec/README.md).
// A lending library on a service clock: member types with their own limits, loans and due dates,
// renewals, a hold queue whose returned copies wait on a hold shelf for a few days, overdue fines
// with a cap, and borrowing blocked by unpaid fines. Every rule the tests rely on is stated. The
// tests run in order on one server (createImpl).

export const slug = 'library-loans'
export const level = 'hard'
export const split = 'test'
export const label = 'Education'

export const requirement = `**System Scope:** The lending desk of a library: titles with several copies, members, loans with due dates, renewals, holds with a queue and a hold shelf, overdue fines and payments. The service keeps its own date (a clock that starts at 2026-04-01 and only moves when told to), and everything that falls due on a date happens when the clock reaches it.

**Required Capabilities:**

1. **Feature: Add Title**
   - Description: Add a title with a unique ISBN (13 digits), a name and a number of copies (1 to 50). Titles get ids \`T-001\`, \`T-002\`, ... Returns the title.
   - Key Inputs: The ISBN, the name and the copies.

2. **Feature: Register Member**
   - Description: Add a member of type \`adult\` (up to 5 loans at once, 21-day loans) or \`child\` (up to 3 loans, 14-day loans). Members get ids \`M-001\`, \`M-002\`, ... Returns the member.
   - Key Inputs: The name and the member type.

3. **Feature: Check Out**
   - Description: Lend a copy of a title to a member today. Its due date is today plus the member's loan days. Loans get ids \`L-0001\`, \`L-0002\`, ... Returns the loan.
   - Key Inputs: The member id and the title id.

4. **Feature: Return Copy**
   - Description: Return a loan's copy today. A late return charges a fine. If the title has holds waiting, the copy goes to the hold shelf for the first member in the queue. Returns the loan and the fine charged (\`0.00\` when none).
   - Key Inputs: The loan id.

5. **Feature: Renew Loan**
   - Description: Extend a loan by the member's loan days from its current due date. Returns the loan.
   - Key Inputs: The loan id.

6. **Feature: Place Hold**
   - Description: Join a title's hold queue. Returns the hold and its position in the queue (1 is next).
   - Key Inputs: The member id and the title id.

7. **Feature: Advance Clock**
   - Description: Move the service date forward a number of days (1 to 365), doing what falls due on each date. Returns the new date and the holds that expired, in order.
   - Key Inputs: The number of days.

8. **Feature: Pay Fines**
   - Description: Pay some or all of a member's unpaid fines. Returns the member's fines still unpaid.
   - Key Inputs: The member id and the amount.

9. **Feature: Member Status**
   - Description: A member's open loans (ordered by id, with due dates and whether each is overdue), their waiting and ready holds (a waiting hold with its queue position, a ready one with the last day it can be collected), and their unpaid fines.
   - Key Inputs: The member id.

10. **Feature: Title Status**
    - Description: A title's copies in all, copies on the shelf to borrow, copies on loan, copies on the hold shelf, and the number of holds waiting.
    - Key Inputs: The title id.

**Rules,** for a checkout in this order: the member and title exist; the member's unpaid fines are under \`5.00\`; the member has fewer open loans than their limit; the member does not already have this title on loan; and a copy is free to them: either a copy on the shelf that no waiting hold needs, or a copy on the hold shelf held for this member, which fulfils that hold. When a title has holds waiting, its shelf copies are kept for them first: a member not in the queue may borrow only when there are more copies on the shelf than holds waiting. A hold may only be placed when the title has no copy free to that member, and a member may hold a title once and not while they have it on loan.

**Holds:** a returned copy whose title has holds waiting goes to the first hold in the queue, which becomes \`ready\` and expires at the end of the 3rd day after the return (returned 2026-04-10, it can be collected up to and including 2026-04-13). When the clock passes that day, the hold expires, and the copy goes to the next waiting hold (ready from that date, for 3 days again) or back to the shelf. Waiting holds keep their order; positions count waiting holds only.

**Renewals:** at most 2 per loan; not for an overdue loan (today after its due date); and not when the title has holds waiting.

**Fines:** \`0.25\` for each day a copy is returned after its due date (returned on the due date is not late), at most \`10.00\` per loan. Money is a string with 2 decimals. A payment must be more than 0 and at most what is unpaid, with at most 2 decimals.

**Formats:** dates are \`YYYY-MM-DD\`. A loan is its id, member id, title id, the checkout date, the due date, the times renewed and its status (\`open\` or \`returned\`, with the return date). An unknown member, title or loan is an error, and so is returning a loan already returned. A failed call changes nothing and uses no id.`

const obj = (properties, required) => ({ type: 'object', properties, required })
const mem = { type: 'string', description: 'The member id, e.g. M-001.' }
const ttl = { type: 'string', description: 'The title id, e.g. T-001.' }
const loan = { type: 'string', description: 'The loan id, e.g. L-0001.' }
export const tools = [
  { name: 'add_title', description: 'Add a title with its copies.', parameters: obj({ isbn: { type: 'string', description: '13-digit ISBN, unique.' }, name: { type: 'string', description: 'The title.' }, copies: { type: 'integer', description: 'Copies, 1 to 50.' } }, ['isbn', 'name', 'copies']) },
  { name: 'register_member', description: 'Add a library member.', parameters: obj({ name: { type: 'string', description: 'Member name.' }, member_type: { type: 'string', enum: ['adult', 'child'], description: 'adult or child.' } }, ['name', 'member_type']) },
  { name: 'check_out', description: 'Lend a copy of a title to a member today.', parameters: obj({ member_id: mem, title_id: ttl }, ['member_id', 'title_id']) },
  { name: 'return_copy', description: "Return a loan's copy today, charging any fine.", parameters: obj({ loan_id: loan }, ['loan_id']) },
  { name: 'renew_loan', description: 'Extend a loan by the member\'s loan days.', parameters: obj({ loan_id: loan }, ['loan_id']) },
  { name: 'place_hold', description: "Join a title's hold queue.", parameters: obj({ member_id: mem, title_id: ttl }, ['member_id', 'title_id']) },
  { name: 'advance_clock', description: 'Move the service date forward, expiring holds that fall due.', parameters: obj({ days: { type: 'integer', description: 'Days, 1 to 365.' } }, ['days']) },
  { name: 'pay_fines', description: "Pay some or all of a member's unpaid fines.", parameters: obj({ member_id: mem, amount: { type: ['number', 'string'], description: 'Amount, at most 2 decimals.' } }, ['member_id', 'amount']) },
  { name: 'member_status', description: "A member's loans, holds and unpaid fines.", parameters: obj({ member_id: mem }, ['member_id']) },
  { name: 'title_status', description: "A title's copies and holds.", parameters: obj({ title_id: ttl }, ['title_id']) },
]

const pad = (n, w) => String(n).padStart(w, '0')
const iso = n => new Date(n * 86_400_000).toISOString().slice(0, 10)
const money = c => `${Math.floor(c / 100)}.${pad(c % 100, 2)}`
const TYPES = { adult: { limit: 5, days: 21 }, child: { limit: 3, days: 14 } }

export function createImpl() {
  let today = Date.UTC(2026, 3, 1) / 86_400_000
  const titles = new Map(), members = new Map(), loans = new Map(), holds = []
  let nT = 1, nM = 1, nL = 1, nH = 1
  const get = (map, id, what) => { const v = map.get(String(id ?? '')); if (!v) throw new Error(`unknown ${what}: ${id}`); return v }
  const openLoans = m => [...loans.values()].filter(l => l.member === m.id && l.status === 'open')
  const onLoan = t => [...loans.values()].filter(l => l.title === t.id && l.status === 'open').length
  const waiting = t => holds.filter(h => h.title === t.id && h.status === 'waiting')
  const ready = t => holds.filter(h => h.title === t.id && h.status === 'ready')
  const shelf = t => t.copies - onLoan(t) - ready(t).length
  const loanView = l => ({ loan_id: l.id, member_id: l.member, title_id: l.title, checked_out: iso(l.out), due: iso(l.due), renewals: l.renewals, status: l.status, ...(l.status === 'returned' ? { returned: iso(l.returned) } : {}) })
  const position = h => waiting(titles.get(h.title)).indexOf(h) + 1
  const holdView = h => ({ hold_id: h.id, member_id: h.member, title_id: h.title, status: h.status, ...(h.status === 'waiting' ? { position: position(h) } : {}), ...(h.status === 'ready' ? { expires: iso(h.expires) } : {}) })
  /** Can member m take a copy of t now? Returns the ready hold it would fulfil, or null. */
  function freeCopy(m, t) {
    const mine = ready(t).find(h => h.member === m.id)
    if (mine) return { hold: mine }
    const w = waiting(t), ahead = w.findIndex(h => h.member === m.id)
    // Shelf copies go to waiting holds first; a member in the queue may take one within their place.
    const free = ahead >= 0 ? shelf(t) > ahead : shelf(t) > w.length
    return free ? { hold: ahead >= 0 ? w[ahead] : null } : null
  }
  /** A copy of t has come free today: give it to the next waiting hold, or to the shelf. */
  function release(t, day) {
    const next = waiting(t)[0]
    if (next) { next.status = 'ready'; next.expires = day + 3 }
  }
  function cents(v) {
    const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : ''
    const m = s.match(/^(\d+)(?:\.(\d{1,2}))?$/)
    if (!m) throw new Error(`amount must have at most 2 decimals: ${v}`)
    return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0)
  }

  return {
    add_title: ({ isbn, name, copies }) => {
      if (typeof isbn !== 'string' || !/^\d{13}$/.test(isbn)) throw new Error(`an ISBN must be 13 digits: ${isbn}`)
      if ([...titles.values()].some(t => t.isbn === isbn)) throw new Error(`ISBN ${isbn} already exists`)
      if (typeof name !== 'string' || !name.trim()) throw new Error('a name is required')
      if (!Number.isInteger(copies) || copies < 1 || copies > 50) throw new Error(`copies must be 1 to 50: ${copies}`)
      const t = { id: `T-${pad(nT++, 3)}`, isbn, name, copies }
      titles.set(t.id, t)
      return { title_id: t.id, isbn, name, copies }
    },
    register_member: ({ name, member_type }) => {
      if (typeof name !== 'string' || !name.trim()) throw new Error('a name is required')
      if (!TYPES[member_type]) throw new Error(`member_type must be adult or child: ${member_type}`)
      const m = { id: `M-${pad(nM++, 3)}`, name, type: member_type, fines: 0 }
      members.set(m.id, m)
      return { member_id: m.id, name, member_type, loan_limit: TYPES[member_type].limit, loan_days: TYPES[member_type].days }
    },
    check_out: ({ member_id, title_id }) => {
      const m = get(members, member_id, 'member'), t = get(titles, title_id, 'title')
      if (m.fines >= 500) throw new Error(`${m.id} has ${money(m.fines)} in unpaid fines`)
      if (openLoans(m).length >= TYPES[m.type].limit) throw new Error(`${m.id} already has ${TYPES[m.type].limit} loans`)
      if (openLoans(m).some(l => l.title === t.id)) throw new Error(`${m.id} already has ${t.id} on loan`)
      const free = freeCopy(m, t)
      if (!free) throw new Error(`no copy of ${t.id} is free`)
      if (free.hold) free.hold.status = 'fulfilled'
      const l = { id: `L-${pad(nL++, 4)}`, member: m.id, title: t.id, out: today, due: today + TYPES[m.type].days, renewals: 0, status: 'open' }
      loans.set(l.id, l)
      return loanView(l)
    },
    return_copy: ({ loan_id }) => {
      const l = get(loans, loan_id, 'loan')
      if (l.status !== 'open') throw new Error(`${l.id} is already returned`)
      const fine = Math.min(Math.max(0, today - l.due) * 25, 1000)
      members.get(l.member).fines += fine
      l.status = 'returned'; l.returned = today
      release(titles.get(l.title), today)
      return { ...loanView(l), fine: money(fine) }
    },
    renew_loan: ({ loan_id }) => {
      const l = get(loans, loan_id, 'loan')
      if (l.status !== 'open') throw new Error(`${l.id} is returned`)
      if (l.renewals >= 2) throw new Error(`${l.id} has been renewed twice`)
      if (today > l.due) throw new Error(`${l.id} is overdue`)
      if (waiting(titles.get(l.title)).length) throw new Error(`${l.title} has holds waiting`)
      l.renewals++; l.due += TYPES[members.get(l.member).type].days
      return loanView(l)
    },
    place_hold: ({ member_id, title_id }) => {
      const m = get(members, member_id, 'member'), t = get(titles, title_id, 'title')
      if (holds.some(h => h.member === m.id && h.title === t.id && (h.status === 'waiting' || h.status === 'ready'))) throw new Error(`${m.id} already holds ${t.id}`)
      if (openLoans(m).some(l => l.title === t.id)) throw new Error(`${m.id} has ${t.id} on loan`)
      if (shelf(t) > waiting(t).length) throw new Error(`a copy of ${t.id} is free to borrow`)
      const h = { id: `H-${pad(nH++, 4)}`, member: m.id, title: t.id, status: 'waiting' }
      holds.push(h)
      return holdView(h)
    },
    advance_clock: ({ days }) => {
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error(`days must be 1 to 365: ${days}`)
      const expired = []
      for (let i = 0; i < days; i++) {
        today++
        for (const h of holds.filter(h => h.status === 'ready' && h.expires < today)) {
          h.status = 'expired'
          expired.push({ hold_id: h.id, member_id: h.member, title_id: h.title, date: iso(today) })
          release(titles.get(h.title), today)
        }
      }
      return { date: iso(today), expired_holds: expired }
    },
    pay_fines: ({ member_id, amount }) => {
      const m = get(members, member_id, 'member'), c = cents(amount)
      if (c <= 0) throw new Error('a payment must be more than 0')
      if (c > m.fines) throw new Error(`${m.id} owes only ${money(m.fines)}`)
      m.fines -= c
      return { member_id: m.id, unpaid_fines: money(m.fines) }
    },
    member_status: ({ member_id }) => {
      const m = get(members, member_id, 'member')
      return {
        member_id: m.id,
        loans: openLoans(m).map(l => ({ ...loanView(l), overdue: today > l.due })),
        holds: holds.filter(h => h.member === m.id && (h.status === 'waiting' || h.status === 'ready')).map(holdView),
        unpaid_fines: money(m.fines),
      }
    },
    title_status: ({ title_id }) => {
      const t = get(titles, title_id, 'title')
      return { title_id: t.id, copies: t.copies, on_shelf: shelf(t), on_loan: onLoan(t), on_hold_shelf: ready(t).length, holds_waiting: waiting(t).length }
    },
  }
}

const t = (tool, args) => ({ tool, arguments: args })
const out = (m, ti) => t('check_out', { member_id: m, title_id: ti })
export const tests = [
  t('add_title', { isbn: '9780140449136', name: 'The Odyssey', copies: 2 }),
  t('add_title', { isbn: '9780261103573', name: 'The Fellowship of the Ring', copies: 1 }),
  t('add_title', { isbn: '9780307474278', name: 'Dune', copies: 3 }),
  t('add_title', { isbn: '9780140449136', name: 'The Odyssey again', copies: 1 }),
  t('add_title', { isbn: '978014044913', name: 'Short ISBN', copies: 1 }),
  t('add_title', { isbn: '9780553293357', name: 'Foundation', copies: 0 }),
  t('add_title', { isbn: '9780553293357', name: 'Foundation', copies: 1 }),
  t('register_member', { name: 'Ada', member_type: 'adult' }),
  t('register_member', { name: 'Ben', member_type: 'child' }),
  t('register_member', { name: 'Cy', member_type: 'adult' }),
  t('register_member', { name: 'Di', member_type: 'adult' }),
  t('register_member', { name: 'Ed', member_type: 'teen' }),
  // Due dates by member type.
  out('M-001', 'T-001'),
  out('M-002', 'T-002'),
  out('M-001', 'T-001'),
  out('M-003', 'T-009'),
  // The last Fellowship copy is out: holds queue up.
  t('place_hold', { member_id: 'M-003', title_id: 'T-002' }),
  t('place_hold', { member_id: 'M-004', title_id: 'T-002' }),
  t('place_hold', { member_id: 'M-003', title_id: 'T-002' }),
  t('place_hold', { member_id: 'M-002', title_id: 'T-002' }),
  t('place_hold', { member_id: 'M-001', title_id: 'T-003' }),
  out('M-001', 'T-002'),
  // A loan with holds waiting cannot be renewed.
  t('renew_loan', { loan_id: 'L-0002' }),
  t('renew_loan', { loan_id: 'L-0001' }),
  t('renew_loan', { loan_id: 'L-0001' }),
  t('renew_loan', { loan_id: 'L-0001' }),
  // Ben returns Fellowship 3 days late (due 04-15): a fine, and the copy goes to Cy's hold.
  t('advance_clock', { days: 17 }),
  t('return_copy', { loan_id: 'L-0002' }),
  t('return_copy', { loan_id: 'L-0002' }),
  t('title_status', { title_id: 'T-002' }),
  out('M-004', 'T-002'),
  t('member_status', { member_id: 'M-003' }),
  t('member_status', { member_id: 'M-002' }),
  // Cy does not collect it by 04-21: it expires on 04-22 and goes to Di.
  t('advance_clock', { days: 3 }),
  t('advance_clock', { days: 1 }),
  t('member_status', { member_id: 'M-004' }),
  out('M-004', 'T-002'),
  t('title_status', { title_id: 'T-002' }),
  // A hold is refused while a copy is free; Dune has three.
  t('place_hold', { member_id: 'M-002', title_id: 'T-003' }),
  out('M-002', 'T-003'),
  out('M-003', 'T-003'),
  out('M-004', 'T-003'),
  t('place_hold', { member_id: 'M-001', title_id: 'T-003' }),
  t('place_hold', { member_id: 'M-002', title_id: 'T-003' }),
  // A returned Dune goes to Ada's hold, so the shelf stays empty for others.
  t('return_copy', { loan_id: 'L-0006' }),
  t('title_status', { title_id: 'T-003' }),
  out('M-001', 'T-003'),
  // Ada's Odyssey: due 04-22, renewed to 05-13 and 06-03; overdue from 06-04; a late return is capped at 10.00.
  t('member_status', { member_id: 'M-001' }),
  t('advance_clock', { days: 90 }),
  t('renew_loan', { loan_id: 'L-0001' }),
  t('return_copy', { loan_id: 'L-0001' }),
  // Fines of 5.00 or more block borrowing; payments are exact.
  t('add_title', { isbn: '9780451524935', name: 'Nineteen Eighty-Four', copies: 2 }),
  out('M-001', 'T-005'),
  t('pay_fines', { member_id: 'M-001', amount: '5.01' }),
  t('pay_fines', { member_id: 'M-001', amount: 12 }),
  t('pay_fines', { member_id: 'M-001', amount: '0.015' }),
  out('M-001', 'T-005'),
  t('pay_fines', { member_id: 'M-001', amount: 0.01 }),
  out('M-001', 'T-005'),
  // A child's limit is 3 loans; fines are checked before the limit.
  out('M-002', 'T-005'),
  out('M-002', 'T-004'),
  out('M-002', 'T-001'),
  // Returning the overdue Dune frees a place but charges 10.00 (capped), so fines now block him.
  t('return_copy', { loan_id: 'L-0004' }),
  out('M-002', 'T-001'),
  t('member_status', { member_id: 'M-002' }),
  t('title_status', { title_id: 'T-001' }),
  t('return_copy', { loan_id: 'L-0099' }),
]
