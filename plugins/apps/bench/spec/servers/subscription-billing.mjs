// subscription-billing: a written-to-spec server with state (bench/spec/README.md), written as
// a long build for the train split: 14 tools whose rules depend on
// each other through a service clock. Renewals, trial ends and period-end cancellations happen
// as the clock moves, in date order; changes are prorated by days; credit balances are applied
// when an invoice is made; an unpaid invoice at renewal makes a subscription past due, and
// settling the last open one makes it active again. The tests are replayed in order on one
// server, so a wrong early rule shows up in many later results.

export const slug = 'subscription-billing'
export const level = 'hard'
export const split = 'train'
export const label = 'Finance'

export const requirement = `**System Scope:** The billing back end of a subscription business: plans, customers with credit balances, subscriptions with trials, plan and quantity changes prorated by days, cancellations now or at the period's end, invoices and payments. The service keeps its own date (a clock that starts at 2026-01-01 and only moves when told to), and everything that is due on a date happens when the clock reaches it.

**Required Capabilities:**

1. **Feature: Create Plan**
   - Description: Add a plan with a unique code, a name, a price per period and a billing interval (\`month\` or \`year\`). Returns the plan.
   - Key Inputs: The code, the name, the price and the interval.

2. **Feature: Create Customer**
   - Description: Add a customer with a name and an email address, unique ignoring case. Customers get ids \`CUS-0001\`, \`CUS-0002\`, ... Returns the customer with a credit balance of 0.
   - Key Inputs: The name and the email.

3. **Feature: Add Credit**
   - Description: Add an amount to a customer's credit balance. Returns the customer's balance.
   - Key Inputs: The customer id and the amount.

4. **Feature: Subscribe**
   - Description: Start a subscription of a customer to a plan today, for a quantity (default 1). Without a trial it is \`active\`: its first period starts today and is invoiced at once. With a trial of some days it is \`trialing\`, nothing is invoiced, and its first period starts when the trial ends (today plus the trial days), when it is invoiced. Subscriptions get ids \`SUB-0001\`, ... Returns the subscription and the id of the invoice made, if any.
   - Key Inputs: The customer id, the plan code, the quantity (optional) and the trial days (optional, default 0).

5. **Feature: Change Plan**
   - Description: Move a subscription to another plan with the same interval, from today. Returns the subscription, the id of the invoice made (null when none) and the amount credited to the balance (\`0.00\` when nothing is credited).
   - Key Inputs: The subscription id and the new plan code.

6. **Feature: Change Quantity**
   - Description: Change a subscription's quantity from today, prorated like a plan change. Returns what Change Plan returns.
   - Key Inputs: The subscription id and the new quantity.

7. **Feature: Cancel Subscription**
   - Description: Cancel a subscription now, or at the end of its current period (or trial). Asking to cancel at the period's end when that is already set is an error. Returns the subscription and the amount credited to the balance (\`0.00\` when nothing is credited).
   - Key Inputs: The subscription id and whether to cancel at the period's end.

8. **Feature: Resume Subscription**
   - Description: Take back a cancellation set for the period's end; it is an error when none is set. Returns the subscription.
   - Key Inputs: The subscription id.

9. **Feature: Advance Clock**
   - Description: Move the service's date forward by a number of days (1 to 3660), doing everything that falls due on each date passed, up to and including the new date. Returns the new date and the events in the order they happened.
   - Key Inputs: The number of days.

10. **Feature: Pay Invoice**
    - Description: Pay some or all of an open invoice's amount due. Returns the invoice.
    - Key Inputs: The invoice id and the amount.

11. **Feature: Void Invoice**
    - Description: Void an open invoice that has no payments; any credit applied to it goes back to the customer's balance. Returns the invoice.
    - Key Inputs: The invoice id.

12. **Feature: Get Invoice**
    - Description: An invoice: its id, customer, subscription, date, lines (each a kind and an amount), total, credit applied, amount paid, amount due and status.
    - Key Inputs: The invoice id.

13. **Feature: Subscription Status**
    - Description: A subscription: its id, customer, plan code, quantity, status, current period's start and end (none before its first period starts), trial end (if it had a trial), and whether it cancels at the period's end (this is left as it was when the subscription becomes \`canceled\`, so it stays true when a cancellation at the period's end takes effect).
    - Key Inputs: The subscription id.

14. **Feature: Customer Balance**
    - Description: A customer's credit balance, number of open invoices and the total amount due on them.
    - Key Inputs: The customer id.

**Periods:** a subscription's periods follow its billing anchor, the date its first period starts. Period n (from 0) starts n intervals after the anchor, on the anchor's day of the month, or on the month's last day when the month is shorter: anchored on 31 January, monthly periods start 28 February (29 in a leap year), 31 March, 30 April, ...; anchored on 29 February 2028, yearly periods start 28 February 2029 and 29 February 2032. A period ends where the next starts (that date is not in it), and its length is the number of days from its start to its end.

**Statuses and dates:** \`trialing\` -> \`active\` when the trial ends; \`active\` or \`past_due\` -> \`canceled\`. When the clock reaches a subscription's trial end or period end: if it is set to cancel at the period's end, it becomes \`canceled\` (nothing is invoiced); otherwise its next period starts and is invoiced. If that subscription has an earlier invoice still open at that moment, it becomes \`past_due\`. A \`past_due\` subscription becomes \`active\` again as soon as none of its invoices is open (paid in full or voided). On one date, subscriptions are handled in id order. Events are \`trial_ended\`, \`renewed\` and \`canceled\`, each with the date, the subscription id and the invoice id (when one was made). A \`canceled\` subscription accepts no change, cancellation or resumption.

**Invoices:** invoices get ids \`INV-0001\`, ... and the service's date. A period's invoice has one line of kind \`subscription\` for the plan's price times the quantity. A change's invoice has a \`proration_credit\` line (negative) and a \`proration_charge\` line. When an invoice is made, the customer's credit balance is applied to it at once, up to its total (credit added later is not applied to invoices already made); its amount due is then the total minus the credit applied minus payments. An invoice is \`open\` while it has an amount due, \`paid\` when that reaches 0 (also when credit covered it all), or \`void\` (its amount due is then 0). A payment may not exceed the amount due.

**Proration:** a plan or quantity change of an \`active\` or \`past_due\` subscription credits the unused part of the current period at the old price and quantity, and charges it at the new ones: each is the period's amount (price times quantity) times the days left (from today to the period's end) divided by the period's length, rounded down to the cent. If the charge is more than the credit, an invoice is made for the difference (its two lines are the credit and the charge). Otherwise no invoice is made and the difference (which may be 0) is added to the customer's credit balance. A change of a \`trialing\` subscription takes effect without proration. Changing to the plan or quantity it already has is an error, and so is a plan with another interval. Cancelling an \`active\` or \`past_due\` subscription now credits the unused part of its current period at its current price and quantity, rounded down to the cent, to the balance (its open invoices stay open); cancelling a \`trialing\` one now credits nothing; cancelling at the period's end credits nothing.

**Money and errors:** amounts are exact to the cent; an amount given is a number or a decimal string with at most 2 decimals, greater than zero (prices too); every amount returned is a string with exactly 2 decimals, negative amounts with a leading minus (\`"-12.50"\`). Dates are \`YYYY-MM-DD\`. A quantity is a whole number from 1 to 1000; trial days a whole number from 0 to 365. Unknown ids and plan codes are errors, and so is a call the subscription's or invoice's status does not allow. A failed call changes nothing and uses up no id.`

const sub = { type: 'string', description: 'The subscription id, e.g. SUB-0001.' }
const cus = { type: 'string', description: 'The customer id, e.g. CUS-0001.' }
const inv = { type: 'string', description: 'The invoice id, e.g. INV-0001.' }
const amount = what => ({ type: ['number', 'string'], description: `${what}: a number or decimal string, at most 2 decimals.` })
const obj = (properties, required) => ({ type: 'object', properties, required })
export const tools = [
  { name: 'create_plan', description: 'Add a plan.', parameters: obj({ code: { type: 'string', description: 'Unique plan code.' }, name: { type: 'string', description: 'Plan name.' }, price: amount('Price per period'), interval: { type: 'string', enum: ['month', 'year'], description: 'Billing interval.' } }, ['code', 'name', 'price', 'interval']) },
  { name: 'create_customer', description: 'Add a customer.', parameters: obj({ name: { type: 'string', description: 'Customer name.' }, email: { type: 'string', description: 'Email, unique ignoring case.' } }, ['name', 'email']) },
  { name: 'add_credit', description: 'Add to a customer\'s credit balance.', parameters: obj({ customer_id: cus, amount: amount('Credit to add') }, ['customer_id', 'amount']) },
  { name: 'subscribe', description: 'Start a subscription today, optionally with a trial.', parameters: obj({ customer_id: cus, plan_code: { type: 'string', description: 'The plan code.' }, quantity: { type: 'integer', description: 'Quantity, 1 to 1000, default 1.' }, trial_days: { type: 'integer', description: 'Trial days, 0 to 365, default 0.' } }, ['customer_id', 'plan_code']) },
  { name: 'change_plan', description: 'Move a subscription to another plan, prorated.', parameters: obj({ subscription_id: sub, plan_code: { type: 'string', description: 'The new plan code.' } }, ['subscription_id', 'plan_code']) },
  { name: 'change_quantity', description: 'Change a subscription\'s quantity, prorated.', parameters: obj({ subscription_id: sub, quantity: { type: 'integer', description: 'The new quantity, 1 to 1000.' } }, ['subscription_id', 'quantity']) },
  { name: 'cancel_subscription', description: 'Cancel a subscription now or at the period\'s end.', parameters: obj({ subscription_id: sub, at_period_end: { type: 'boolean', description: 'Cancel at the end of the current period (or trial) instead of now.' } }, ['subscription_id', 'at_period_end']) },
  { name: 'resume_subscription', description: 'Take back a cancellation set for the period\'s end.', parameters: obj({ subscription_id: sub }, ['subscription_id']) },
  { name: 'advance_clock', description: 'Move the service date forward, doing what falls due.', parameters: obj({ days: { type: 'integer', description: 'Days to move forward, 1 to 3660.' } }, ['days']) },
  { name: 'pay_invoice', description: 'Pay some or all of an open invoice.', parameters: obj({ invoice_id: inv, amount: amount('Amount paid') }, ['invoice_id', 'amount']) },
  { name: 'void_invoice', description: 'Void an open invoice without payments.', parameters: obj({ invoice_id: inv }, ['invoice_id']) },
  { name: 'get_invoice', description: 'An invoice with its lines and amounts.', parameters: obj({ invoice_id: inv }, ['invoice_id']) },
  { name: 'subscription_status', description: 'A subscription\'s plan, status and current period.', parameters: obj({ subscription_id: sub }, ['subscription_id']) },
  { name: 'customer_balance', description: 'A customer\'s credit balance and what is due.', parameters: obj({ customer_id: cus }, ['customer_id']) },
]

const pad = (n, w = 2) => String(n).padStart(w, '0')
const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
const dim = (y, m) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
const dayNo = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 86_400_000)
const fromDayNo = n => { const t = new Date(n * 86_400_000); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() } }
const iso = n => { const { y, m, d } = fromDayNo(n); return `${pad(y, 4)}-${pad(m)}-${pad(d)}` }
/** The start of period k of a subscription anchored on `anchor`. */
function periodStart(anchor, interval, k) {
  const { y, m, d } = fromDayNo(anchor)
  const months = interval === 'year' ? 12 * k : k, t = y * 12 + (m - 1) + months, Y = Math.floor(t / 12), M = (t % 12) + 1
  return dayNo(Y, M, Math.min(d, dim(Y, M)))
}
function cents(v, what) {
  const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : ''
  const m = s.match(/^(\d+)(?:\.(\d{1,2}))?$/)
  if (!m) throw new Error(`${what} must be an amount with at most 2 decimals: ${v}`)
  const c = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0)
  if (c <= 0) throw new Error(`${what} must be greater than zero`)
  return c
}
const money = c => `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`
function intIn(n, lo, hi, what) { if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${what} must be a whole number from ${lo} to ${hi}: ${n}`); return n }

export function createImpl() {
  let today = dayNo(2026, 1, 1)
  const plans = new Map(), customers = new Map(), subs = new Map(), invoices = new Map()
  let nextCus = 1, nextSub = 1, nextInv = 1
  const id = (p, n) => `${p}-${pad(n, 4)}`
  const plan = c => { const p = plans.get(String(c ?? '')); if (!p) throw new Error(`unknown plan: ${c}`); return p }
  const customer = i => { const c = customers.get(String(i ?? '')); if (!c) throw new Error(`unknown customer: ${i}`); return c }
  const subscription = i => { const s = subs.get(String(i ?? '')); if (!s) throw new Error(`unknown subscription: ${i}`); return s }
  const invoice = i => { const v = invoices.get(String(i ?? '')); if (!v) throw new Error(`unknown invoice: ${i}`); return v }
  const due = v => v.total - v.credit - v.paid
  const period = s => ({ start: periodStart(s.anchor, plan(s.plan).interval, s.k), end: periodStart(s.anchor, plan(s.plan).interval, s.k + 1) })
  const amountOf = s => plan(s.plan).price * s.quantity

  function view(s) {
    const out = { subscription_id: s.id, customer_id: s.customer, plan_code: s.plan, quantity: s.quantity, status: s.status }
    if (!s.started) Object.assign(out, { current_period_start: null, current_period_end: null })
    else { const p = period(s); Object.assign(out, { current_period_start: iso(p.start), current_period_end: iso(p.end) }) }
    out.trial_end = s.trialEnd === undefined ? null : iso(s.trialEnd)
    out.cancel_at_period_end = s.cancelAtEnd
    return out
  }
  const invView = v => ({
    invoice_id: v.id, customer_id: v.customer, subscription_id: v.sub, date: iso(v.date),
    lines: v.lines.map(l => ({ kind: l.kind, amount: money(l.amount) })),
    total: money(v.total), credit_applied: money(v.credit), amount_paid: money(v.paid), amount_due: money(v.status === 'void' ? 0 : due(v)), status: v.status,
  })
  function makeInvoice(s, lines) {
    const c = customers.get(s.customer), total = lines.reduce((a, l) => a + l.amount, 0)
    const credit = Math.min(c.balance, total)
    c.balance -= credit
    const v = { id: id('INV', nextInv++), customer: s.customer, sub: s.id, date: today, lines, total, credit, paid: 0, status: total - credit === 0 ? 'paid' : 'open' }
    invoices.set(v.id, v)
    return v
  }
  const hasOpen = s => [...invoices.values()].some(v => v.sub === s.id && v.status === 'open')
  function settle(v) {
    if (due(v) === 0 && v.status === 'open') v.status = 'paid'
    const s = subs.get(v.sub)
    if (s && s.status === 'past_due' && !hasOpen(s)) s.status = 'active'
  }
  /** Unused part of the current period at an amount, rounded down. */
  function unused(s, amt) { const p = period(s); return Math.floor((amt * (p.end - today)) / (p.end - p.start)) }
  function live(s) { if (s.status === 'canceled') throw new Error(`subscription ${s.id} is canceled`) }

  function change(s, apply) {
    live(s)
    if (s.status === 'trialing') { apply(); return { ...view(s), invoice_id: null, credited: money(0) } }
    const credit = unused(s, amountOf(s))
    apply()
    const charge = unused(s, amountOf(s))
    if (charge > credit) {
      const v = makeInvoice(s, [{ kind: 'proration_credit', amount: -credit }, { kind: 'proration_charge', amount: charge }])
      return { ...view(s), invoice_id: v.id, credited: money(0) }
    }
    customers.get(s.customer).balance += credit - charge
    return { ...view(s), invoice_id: null, credited: money(credit - charge) }
  }

  /** Everything due on `day`, in subscription id order. */
  function runDay(day, events) {
    for (const s of subs.values()) {
      if (s.status === 'canceled') continue
      const trialEnding = s.status === 'trialing' && s.trialEnd === day
      const periodEnding = s.status !== 'trialing' && period(s).end === day
      if (!trialEnding && !periodEnding) continue
      if (s.cancelAtEnd) { s.status = 'canceled'; events.push({ date: iso(day), subscription_id: s.id, event: 'canceled', invoice_id: null }); continue }
      const openBefore = hasOpen(s)
      if (trialEnding) { s.status = 'active'; s.anchor = day; s.k = 0; s.started = true } else s.k++
      const v = makeInvoice(s, [{ kind: 'subscription', amount: amountOf(s) }])
      if (openBefore) s.status = 'past_due'
      events.push({ date: iso(day), subscription_id: s.id, event: trialEnding ? 'trial_ended' : 'renewed', invoice_id: v.id })
    }
  }

  return {
    create_plan: ({ code, name, price, interval }) => {
      const k = String(code ?? '').trim()
      if (!k) throw new Error('the plan code is required')
      if (plans.has(k)) throw new Error(`plan ${k} already exists`)
      if (!String(name ?? '').trim()) throw new Error('the name is required')
      if (!['month', 'year'].includes(interval)) throw new Error(`the interval must be month or year: ${interval}`)
      const p = { code: k, name, price: cents(price, 'the price'), interval }
      plans.set(k, p)
      return { code: k, name, price: money(p.price), interval }
    },
    create_customer: ({ name, email }) => {
      if (!String(name ?? '').trim()) throw new Error('the name is required')
      const e = String(email ?? '').trim()
      if (!/^[^@\s]+@[^@\s]+$/.test(e)) throw new Error(`not an email address: ${email}`)
      if ([...customers.values()].some(c => c.email.toLowerCase() === e.toLowerCase())) throw new Error(`a customer with email ${e} already exists`)
      const c = { id: id('CUS', nextCus++), name, email: e, balance: 0 }
      customers.set(c.id, c)
      return { customer_id: c.id, name, email: e, credit_balance: money(0) }
    },
    add_credit: ({ customer_id, amount }) => {
      const c = customer(customer_id), a = cents(amount, 'the amount')
      c.balance += a
      return { customer_id: c.id, credit_balance: money(c.balance) }
    },
    subscribe: ({ customer_id, plan_code, quantity = 1, trial_days = 0 }) => {
      const c = customer(customer_id), p = plan(plan_code)
      intIn(quantity, 1, 1000, 'the quantity'); intIn(trial_days, 0, 365, 'the trial days')
      const s = { id: id('SUB', nextSub++), customer: c.id, plan: p.code, quantity, status: trial_days ? 'trialing' : 'active', anchor: today, k: 0, cancelAtEnd: false, started: !trial_days }
      subs.set(s.id, s)
      if (trial_days) { s.trialEnd = today + trial_days; return { ...view(s), invoice_id: null } }
      const v = makeInvoice(s, [{ kind: 'subscription', amount: amountOf(s) }])
      return { ...view(s), invoice_id: v.id }
    },
    change_plan: ({ subscription_id, plan_code }) => {
      const s = subscription(subscription_id), p = plan(plan_code)
      live(s)
      if (p.code === s.plan) throw new Error(`subscription ${s.id} is already on plan ${p.code}`)
      if (p.interval !== plan(s.plan).interval) throw new Error(`plan ${p.code} bills by ${p.interval}, not ${plan(s.plan).interval}`)
      return change(s, () => { s.plan = p.code })
    },
    change_quantity: ({ subscription_id, quantity }) => {
      const s = subscription(subscription_id)
      live(s)
      intIn(quantity, 1, 1000, 'the quantity')
      if (quantity === s.quantity) throw new Error(`subscription ${s.id} already has quantity ${quantity}`)
      return change(s, () => { s.quantity = quantity })
    },
    cancel_subscription: ({ subscription_id, at_period_end }) => {
      const s = subscription(subscription_id)
      live(s)
      if (typeof at_period_end !== 'boolean') throw new Error('at_period_end must be true or false')
      if (at_period_end) {
        if (s.cancelAtEnd) throw new Error(`subscription ${s.id} already cancels at the period's end`)
        s.cancelAtEnd = true
        return { ...view(s), credited: money(0) }
      }
      const credit = s.status === 'trialing' ? 0 : unused(s, amountOf(s))
      customers.get(s.customer).balance += credit
      s.status = 'canceled'
      return { ...view(s), credited: money(credit) }
    },
    resume_subscription: ({ subscription_id }) => {
      const s = subscription(subscription_id)
      live(s)
      if (!s.cancelAtEnd) throw new Error(`subscription ${s.id} is not set to cancel`)
      s.cancelAtEnd = false
      return view(s)
    },
    advance_clock: ({ days }) => {
      intIn(days, 1, 3660, 'days')
      const events = []
      for (let i = 0; i < days; i++) { today++; runDay(today, events) }
      return { today: iso(today), events }
    },
    pay_invoice: ({ invoice_id, amount }) => {
      const v = invoice(invoice_id)
      if (v.status !== 'open') throw new Error(`invoice ${v.id} is ${v.status}`)
      const a = cents(amount, 'the amount')
      if (a > due(v)) throw new Error(`the payment ${money(a)} is more than the amount due ${money(due(v))}`)
      v.paid += a
      settle(v)
      return invView(v)
    },
    void_invoice: ({ invoice_id }) => {
      const v = invoice(invoice_id)
      if (v.status !== 'open') throw new Error(`invoice ${v.id} is ${v.status}`)
      if (v.paid > 0) throw new Error(`invoice ${v.id} has payments`)
      customers.get(v.customer).balance += v.credit
      v.credit = 0; v.status = 'void'
      settle(v)
      return invView(v)
    },
    get_invoice: ({ invoice_id }) => invView(invoice(invoice_id)),
    subscription_status: ({ subscription_id }) => view(subscription(subscription_id)),
    customer_balance: ({ customer_id }) => {
      const c = customer(customer_id), open = [...invoices.values()].filter(v => v.customer === c.id && v.status === 'open')
      return { customer_id: c.id, credit_balance: money(c.balance), open_invoices: open.length, amount_due: money(open.reduce((a, v) => a + due(v), 0)) }
    },
  }
}

const t = (tool, args) => ({ tool, arguments: args })
export const tests = [
  t('create_plan', { code: 'BASIC', name: 'Basic', price: '10.00', interval: 'month' }),
  t('create_plan', { code: 'PRO', name: 'Pro', price: 25, interval: 'month' }),
  t('create_plan', { code: 'TEAM', name: 'Team seat', price: '7.50', interval: 'month' }),
  t('create_plan', { code: 'ANNUAL', name: 'Annual', price: '100', interval: 'year' }),
  t('create_plan', { code: 'BASIC', name: 'Basic again', price: '12.00', interval: 'month' }),
  t('create_plan', { code: 'ODD', name: 'Odd price', price: '9.999', interval: 'month' }),
  t('create_plan', { code: 'WEEKLY', name: 'Weekly', price: '3.00', interval: 'week' }),
  t('create_customer', { name: 'Ada', email: 'ada@example.com' }),
  t('create_customer', { name: 'Ada Two', email: 'ADA@Example.com' }),
  t('create_customer', { name: 'Ben', email: 'ben@example.com' }),
  t('create_customer', { name: 'Cy', email: 'cy@example.com' }),
  t('subscribe', { customer_id: 'CUS-0001', plan_code: 'BASIC' }),
  t('subscribe', { customer_id: 'CUS-0002', plan_code: 'TEAM', quantity: 4, trial_days: 14 }),
  t('subscribe', { customer_id: 'CUS-0009', plan_code: 'BASIC' }),
  t('subscribe', { customer_id: 'CUS-0003', plan_code: 'GOLD' }),
  t('add_credit', { customer_id: 'CUS-0003', amount: '50' }),
  // Credit is applied when the invoice is made.
  t('subscribe', { customer_id: 'CUS-0003', plan_code: 'ANNUAL' }),
  t('get_invoice', { invoice_id: 'INV-0002' }),
  t('pay_invoice', { invoice_id: 'INV-0001', amount: 10 }),
  // The trial ends on 15 January: the first period starts then and is invoiced.
  t('advance_clock', { days: 14 }),
  t('subscription_status', { subscription_id: 'SUB-0002' }),
  t('advance_clock', { days: 5 }),
  // 20 January: 26 of the period's 31 days are left. Credit 30.00 x 26/31 = 25.16, charge 45.00 x 26/31 = 37.74.
  t('change_quantity', { subscription_id: 'SUB-0002', quantity: 6 }),
  t('get_invoice', { invoice_id: 'INV-0004' }),
  // 12 of 31 days left: credit 3.87, charge 9.67.
  t('change_plan', { subscription_id: 'SUB-0001', plan_code: 'PRO' }),
  t('change_plan', { subscription_id: 'SUB-0001', plan_code: 'ANNUAL' }),
  t('change_plan', { subscription_id: 'SUB-0001', plan_code: 'PRO' }),
  t('change_quantity', { subscription_id: 'SUB-0001', quantity: 0 }),
  t('pay_invoice', { invoice_id: 'INV-0005', amount: '5.81' }),
  t('pay_invoice', { invoice_id: 'INV-0005', amount: '2.00' }),
  t('pay_invoice', { invoice_id: 'INV-0001', amount: '1.00' }),
  // 1 February: SUB-0001 renews at the Pro price with INV-0005 still open, so it is past due.
  t('advance_clock', { days: 12 }),
  t('subscription_status', { subscription_id: 'SUB-0001' }),
  t('pay_invoice', { invoice_id: 'INV-0005', amount: '3.80' }),
  t('subscription_status', { subscription_id: 'SUB-0001' }),
  t('pay_invoice', { invoice_id: 'INV-0006', amount: '25.00' }),
  t('subscription_status', { subscription_id: 'SUB-0001' }),
  // 15 February: SUB-0002 renews for 6 seats with two invoices open.
  t('advance_clock', { days: 14 }),
  t('customer_balance', { customer_id: 'CUS-0002' }),
  t('void_invoice', { invoice_id: 'INV-0004' }),
  t('void_invoice', { invoice_id: 'INV-0004' }),
  t('void_invoice', { invoice_id: 'INV-0005' }),
  // A downgrade on the period's first day: the whole difference goes to the balance, no invoice.
  t('change_quantity', { subscription_id: 'SUB-0002', quantity: 2 }),
  t('customer_balance', { customer_id: 'CUS-0002' }),
  // Cancelling now credits the unused period at 2 seats; the open invoices stay open.
  t('advance_clock', { days: 7 }),
  t('cancel_subscription', { subscription_id: 'SUB-0002', at_period_end: false }),
  t('change_quantity', { subscription_id: 'SUB-0002', quantity: 3 }),
  t('customer_balance', { customer_id: 'CUS-0002' }),
  t('create_customer', { name: 'Dee', email: 'dee@example.com' }),
  t('add_credit', { customer_id: 'CUS-0004', amount: '3.33' }),
  t('subscribe', { customer_id: 'CUS-0004', plan_code: 'TEAM', quantity: 3 }),
  t('cancel_subscription', { subscription_id: 'SUB-0004', at_period_end: true }),
  t('cancel_subscription', { subscription_id: 'SUB-0004', at_period_end: true }),
  t('resume_subscription', { subscription_id: 'SUB-0004' }),
  t('resume_subscription', { subscription_id: 'SUB-0004' }),
  t('cancel_subscription', { subscription_id: 'SUB-0004', at_period_end: true }),
  t('create_customer', { name: 'Fay', email: 'fay@example.com' }),
  t('subscribe', { customer_id: 'CUS-0005', plan_code: 'PRO', trial_days: 10 }),
  // A trial's change takes effect without proration; a cancellation at its end ends it then.
  t('change_plan', { subscription_id: 'SUB-0005', plan_code: 'BASIC' }),
  t('cancel_subscription', { subscription_id: 'SUB-0005', at_period_end: true }),
  // To 31 March: SUB-0001 renews on 1 March, SUB-0005's trial ends on 4 March, SUB-0004 cancels on 22 March.
  t('advance_clock', { days: 37 }),
  t('subscription_status', { subscription_id: 'SUB-0004' }),
  t('subscription_status', { subscription_id: 'SUB-0005' }),
  t('customer_balance', { customer_id: 'CUS-0004' }),
  // Anchored on 31 March: periods start 30 April, 31 May, 30 June.
  t('create_customer', { name: 'Eve', email: 'eve@example.com' }),
  t('subscribe', { customer_id: 'CUS-0006', plan_code: 'BASIC' }),
  t('pay_invoice', { invoice_id: 'INV-0010', amount: 10 }),
  t('advance_clock', { days: 30 }),
  t('subscription_status', { subscription_id: 'SUB-0006' }),
  t('change_plan', { subscription_id: 'SUB-0006', plan_code: 'PRO' }),
  t('advance_clock', { days: 31 }),
  t('subscription_status', { subscription_id: 'SUB-0006' }),
  t('customer_balance', { customer_id: 'CUS-0006' }),
  t('advance_clock', { days: 0 }),
  t('advance_clock', { days: 3661 }),
  // To 1 January 2027: the annual plan renews with INV-0002 never paid.
  t('advance_clock', { days: 215 }),
  t('subscription_status', { subscription_id: 'SUB-0003' }),
  t('customer_balance', { customer_id: 'CUS-0003' }),
  t('cancel_subscription', { subscription_id: 'SUB-0003', at_period_end: false }),
  t('customer_balance', { customer_id: 'CUS-0003' }),
  t('subscription_status', { subscription_id: 'SUB-0007' }),
  t('get_invoice', { invoice_id: 'INV-0099' }),
]
