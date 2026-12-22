// order-fulfilment: a written-to-spec server with state, in Tool-Genesis's format (bench/spec/README.md).
// Bigger than ledger, and its rules depend on each other: which call each order status allows,
// stock reservations, idempotent payments and shipments, a discount spread over the lines by
// largest remainder, and pro-rata refunds that add up exactly. The tests run in order on one
// running server, so an early wrong transition fails what follows. The reference below is the
// source of the expected outputs (createImpl gives a fresh one per pass).

export const slug = 'order-fulfilment'
export const level = 'hard'
export const split = 'train'
export const label = 'E-commerce'

export const requirement = `**System Scope:** The order back end of a small web shop: a product catalogue with stock, orders that go from draft to placed, paid, shipped (in one or more shipments) or cancelled, and returns with refunds. All state lives in the running server, so each call sees the effect of the calls before it. Any call that is an error changes nothing at all.

**Required Capabilities:**

1. **Feature: Add Product**
   - Description: Add a product with a unique SKU (a second product with the same SKU is an error), a name and a unit price. New products have no stock.
   - Key Inputs: The SKU, the name and the unit price.

2. **Feature: Receive Stock**
   - Description: Add a whole number of units (at least 1) to a product's stock on hand. Returns its stock level.
   - Key Inputs: The SKU and the number of units.

3. **Feature: Stock Level**
   - Description: A product's units on hand, units reserved by placed orders, and units available (on hand minus reserved).
   - Key Inputs: The SKU.

4. **Feature: Create Order**
   - Description: Start an order for a customer, with an optional discount percentage (a whole number from 0 to 90; default 0). Orders get ids \`ORD-0001\`, \`ORD-0002\`, ... in the order they are created. A new order is a \`draft\` with no lines.
   - Key Inputs: The customer's name (not empty) and the discount percentage.

5. **Feature: Add Line**
   - Description: Add a whole number of units (at least 1) of a product to a draft order. Adding a product the order already has adds to that line's quantity instead of making a second line. Only a draft order takes lines. Returns the order.
   - Key Inputs: The order id, the SKU and the number of units.

6. **Feature: Place Order**
   - Description: Turn a draft order with at least one line into a \`placed\` order, reserving every line's units. If any product has fewer units available than the order needs, it is an error and nothing is reserved. Returns the order.
   - Key Inputs: The order id.

7. **Feature: Pay**
   - Description: Pay a placed order. The amount must equal the order's total exactly. The order becomes \`paid\`. Returns the order id, its status and the amount paid.
   - Key Inputs: The order id, the amount and an idempotency key.

8. **Feature: Ship**
   - Description: Ship some or all of the units not yet shipped of a paid order, in one shipment: a list of SKUs on the order, each with a number of units (at least 1, at most what is left to ship of that line; a SKU may appear once per shipment). Shipped units leave both the stock on hand and the reservation. The order becomes \`partially_shipped\` while any unit is left to ship and \`shipped\` once none is; a partially shipped order can be shipped again. Shipments get ids \`SHP-0001\`, \`SHP-0002\`, ... across all orders. Returns the shipment id, the order id, the order's status and the shipped items.
   - Key Inputs: The order id, the items and an idempotency key.

9. **Feature: Cancel Order**
   - Description: Cancel an order that is a draft, placed or paid; once anything has shipped, or when it is already cancelled, it is an error. Its reservations are released, and a paid order is refunded its whole payment. The order becomes \`cancelled\`. Returns the order id, its status and the total refunded.
   - Key Inputs: The order id.

10. **Feature: Return Items**
    - Description: Take back shipped units of an order: a list of SKUs, each with a number of units (at least 1, at most the line's shipped units not already returned) and whether the units can be resold. Resellable units go back on hand; others don't. Returns the order id, the refund for this return and the order's total refunded.
    - Key Inputs: The order id and the items.

11. **Feature: Order Status**
    - Description: An order's id, customer, status, subtotal, discount, total, amount paid and total refunded, and its lines in the order they were added, each with the SKU, quantity, unit price, line subtotal, line discount, net amount, units shipped and units returned.
    - Key Inputs: The order id.

**Money:** all amounts are in one currency, exact to the cent (no binary floating point); an amount given is a number or a decimal string, greater than zero, with at most 2 decimals; every amount returned is a string with exactly 2 decimals (\`"62.97"\`). A line's subtotal is its quantity times its unit price, and the order's subtotal is the sum of its lines' subtotals. The order's discount is its subtotal times its percentage, rounded down to the cent, and its total is the subtotal minus the discount. The discount is spread over the lines in proportion to their subtotals by the largest-remainder method: each line first gets the whole cents of its exact share (rounded down), and the cents left over go one each to the lines with the largest remaining fractions, the earlier line first when fractions are equal. A line's net amount is its subtotal minus its share of the discount. Returning units of a line refunds its net amount times the units returned now divided by the line's quantity, rounded down to the cent, except that the return that brings a line's returned units up to its full quantity refunds whatever is left of the line's net amount, so a line's refunds add up to its net amount exactly.

**Idempotency:** a key identifies one request, across pay and ship. A call with a key that an earlier successful call used, and the same request (the same tool, order and amount or items), changes nothing and returns exactly what that first call returned, whatever has happened since. A key already used for a different request is an error. A call that is an error does not use up its key.

Unknown SKUs and order ids are errors, and so is a call the order's status does not allow. Failed calls do not use up order or shipment ids.`

const id = { type: 'string', description: 'The order id, e.g. ORD-0001.' }
const sku = { type: 'string', description: 'The product SKU.' }
const units = what => ({ type: 'integer', description: `${what}, at least 1.` })
const key = { type: 'string', description: 'Idempotency key: a repeated request with the same key returns the first result.' }
export const tools = [
  { name: 'add_product', description: 'Add a product with a unique SKU, a name and a unit price.', parameters: { type: 'object', properties: { sku, name: { type: 'string', description: 'The product name.' }, unit_price: { type: ['string', 'number'], description: 'The unit price, e.g. "19.99".' } }, required: ['sku', 'name', 'unit_price'] } },
  { name: 'receive_stock', description: 'Add units to a product\'s stock on hand.', parameters: { type: 'object', properties: { sku, quantity: units('Units received') }, required: ['sku', 'quantity'] } },
  { name: 'stock_level', description: 'A product\'s units on hand, reserved and available.', parameters: { type: 'object', properties: { sku }, required: ['sku'] } },
  { name: 'create_order', description: 'Start a draft order for a customer, with an optional discount percentage.', parameters: { type: 'object', properties: { customer: { type: 'string', description: 'The customer\'s name.' }, discount_percent: { type: 'integer', description: 'Discount, 0 to 90 percent. Default 0.' } }, required: ['customer'] } },
  { name: 'add_line', description: 'Add units of a product to a draft order (merging with an existing line).', parameters: { type: 'object', properties: { order_id: id, sku, quantity: units('Units') }, required: ['order_id', 'sku', 'quantity'] } },
  { name: 'place_order', description: 'Place a draft order, reserving its stock (all or nothing).', parameters: { type: 'object', properties: { order_id: id }, required: ['order_id'] } },
  { name: 'pay', description: 'Pay a placed order its exact total (idempotent by key).', parameters: { type: 'object', properties: { order_id: id, amount: { type: ['string', 'number'], description: 'The amount, equal to the order total.' }, idempotency_key: key }, required: ['order_id', 'amount', 'idempotency_key'] } },
  {
    name: 'ship',
    description: 'Ship units of a paid order in one shipment (idempotent by key).',
    parameters: { type: 'object', properties: { order_id: id, items: { type: 'array', items: { type: 'object', properties: { sku, quantity: units('Units') }, required: ['sku', 'quantity'] }, description: 'What to ship.' }, idempotency_key: key }, required: ['order_id', 'items', 'idempotency_key'] },
  },
  { name: 'cancel_order', description: 'Cancel an order before anything ships, releasing stock and refunding any payment.', parameters: { type: 'object', properties: { order_id: id }, required: ['order_id'] } },
  {
    name: 'return_items',
    description: 'Take back shipped units, refunding them pro rata.',
    parameters: { type: 'object', properties: { order_id: id, items: { type: 'array', items: { type: 'object', properties: { sku, quantity: units('Units'), resellable: { type: 'boolean', description: 'Whether the units go back on hand.' } }, required: ['sku', 'quantity', 'resellable'] }, description: 'What comes back.' } }, required: ['order_id', 'items'] },
  },
  { name: 'order_status', description: 'An order with its amounts and lines.', parameters: { type: 'object', properties: { order_id: id }, required: ['order_id'] } },
]

function cents(v, what) {
  const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : ''
  const m = s.match(/^(\d+)(?:\.(\d{1,2}))?$/)
  if (!m) throw new Error(`${what} must be an amount with at most 2 decimals: ${v}`)
  const c = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0)
  if (c <= 0) throw new Error(`${what} must be greater than zero`)
  return c
}
const money = c => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`
const whole = (n, what) => { if (!Number.isInteger(n) || n < 1) throw new Error(`${what} must be a whole number of at least 1: ${n}`); return n }

export function createImpl() {
  const products = new Map(), orders = new Map(), keys = new Map()
  let nextOrder = 1, nextShipment = 1
  const product = s => { const p = products.get(String(s ?? '')); if (!p) throw new Error(`unknown SKU: ${s}`); return p }
  const order = i => { const o = orders.get(String(i ?? '')); if (!o) throw new Error(`unknown order: ${i}`); return o }
  const level = p => ({ sku: p.sku, on_hand: p.onHand, reserved: p.reserved, available: p.onHand - p.reserved })
  /** Line amounts in cents: subtotal, discount share (largest remainder), net. */
  function amounts(o) {
    const subs = o.lines.map(l => l.quantity * products.get(l.sku).price), subtotal = subs.reduce((a, b) => a + b, 0)
    const discount = Math.floor((subtotal * o.discount) / 100)
    const share = subs.map(s => (subtotal ? Math.floor((discount * s) / subtotal) : 0)), rem = subs.map(s => (subtotal ? (discount * s) % subtotal : 0))
    let left = discount - share.reduce((a, b) => a + b, 0)
    for (const [, k] of rem.map((r, k) => [r, k]).sort((a, b) => b[0] - a[0] || a[1] - b[1])) { if (left <= 0) break; share[k]++; left-- }
    return { subtotal, discount, total: subtotal - discount, lines: subs.map((s, k) => ({ sub: s, disc: share[k], net: s - share[k] })) }
  }
  function view(o) {
    const a = amounts(o)
    return {
      order_id: o.id, customer: o.customer, status: o.status, subtotal: money(a.subtotal), discount: money(a.discount), total: money(a.total), paid: money(o.paid), refunded: money(o.refunded),
      lines: o.lines.map((l, k) => ({ sku: l.sku, quantity: l.quantity, unit_price: money(products.get(l.sku).price), subtotal: money(a.lines[k].sub), discount: money(a.lines[k].disc), net_amount: money(a.lines[k].net), shipped: l.shipped, returned: l.returned })),
    }
  }
  /** Run a keyed request: replay the first result, refuse a key reused for another request. */
  function keyed(k, request, run) {
    const kk = String(k ?? '').trim()
    if (!kk) throw new Error('an idempotency key is required')
    const sig = JSON.stringify(request)
    if (keys.has(kk)) {
      const prev = keys.get(kk)
      if (prev.sig !== sig) throw new Error(`idempotency key ${kk} was used for a different request`)
      return structuredClone(prev.result)
    }
    const result = run()
    keys.set(kk, { sig, result: structuredClone(result) })
    return result
  }
  /** Validate an items list against an order's lines: [{line, quantity, ...}]. */
  function itemsOf(o, items, limit, what) {
    if (!Array.isArray(items) || !items.length) throw new Error('items must be a non-empty list')
    const seen = new Set()
    return items.map(it => {
      const s = String(it?.sku ?? '')
      if (seen.has(s)) throw new Error(`${s} appears more than once`)
      seen.add(s)
      const line = o.lines.find(l => l.sku === s)
      if (!line) throw new Error(`${s} is not on order ${o.id}`)
      const q = whole(it.quantity, 'quantity')
      if (q > limit(line)) throw new Error(`only ${limit(line)} unit(s) of ${s} can be ${what}`)
      return { line, quantity: q, resellable: it.resellable }
    })
  }

  return {
    add_product: ({ sku: s, name, unit_price }) => {
      const k = String(s ?? '').trim()
      if (!k) throw new Error('the SKU is required')
      if (products.has(k)) throw new Error(`SKU ${k} already exists`)
      if (!String(name ?? '').trim()) throw new Error('the name is required')
      const price = cents(unit_price, 'the unit price')
      products.set(k, { sku: k, name, price, onHand: 0, reserved: 0 })
      return { sku: k, name, unit_price: money(price) }
    },
    receive_stock: ({ sku: s, quantity }) => { const p = product(s), q = whole(quantity, 'quantity'); p.onHand += q; return level(p) },
    stock_level: ({ sku: s }) => level(product(s)),
    create_order: ({ customer, discount_percent = 0 }) => {
      if (!String(customer ?? '').trim()) throw new Error('the customer is required')
      if (!Number.isInteger(discount_percent) || discount_percent < 0 || discount_percent > 90) throw new Error(`the discount must be a whole number from 0 to 90: ${discount_percent}`)
      const o = { id: `ORD-${String(nextOrder++).padStart(4, '0')}`, customer, discount: discount_percent, status: 'draft', lines: [], paid: 0, refunded: 0 }
      orders.set(o.id, o)
      return { order_id: o.id, customer, status: o.status, discount_percent }
    },
    add_line: ({ order_id, sku: s, quantity }) => {
      const o = order(order_id), p = product(s), q = whole(quantity, 'quantity')
      if (o.status !== 'draft') throw new Error(`order ${o.id} is ${o.status}; only a draft takes lines`)
      const line = o.lines.find(l => l.sku === p.sku)
      if (line) line.quantity += q
      else o.lines.push({ sku: p.sku, quantity: q, shipped: 0, returned: 0, refunded: 0 })
      return view(o)
    },
    place_order: ({ order_id }) => {
      const o = order(order_id)
      if (o.status !== 'draft') throw new Error(`order ${o.id} is ${o.status}; only a draft can be placed`)
      if (!o.lines.length) throw new Error(`order ${o.id} has no lines`)
      for (const l of o.lines) { const p = products.get(l.sku); if (p.onHand - p.reserved < l.quantity) throw new Error(`not enough ${l.sku}: ${p.onHand - p.reserved} available, ${l.quantity} needed`) }
      for (const l of o.lines) products.get(l.sku).reserved += l.quantity
      o.status = 'placed'
      return view(o)
    },
    pay: ({ order_id, amount, idempotency_key }) => {
      const c = cents(amount, 'the amount')
      return keyed(idempotency_key, { tool: 'pay', order: String(order_id), amount: c }, () => {
        const o = order(order_id)
        if (o.status !== 'placed') throw new Error(`order ${o.id} is ${o.status}; only a placed order can be paid`)
        const total = amounts(o).total
        if (c !== total) throw new Error(`the amount must equal the order total ${money(total)}`)
        o.paid = c; o.status = 'paid'
        return { order_id: o.id, status: o.status, paid: money(c) }
      })
    },
    ship: ({ order_id, items, idempotency_key }) => {
      const req = { tool: 'ship', order: String(order_id), items: Array.isArray(items) ? items.map(i => [String(i?.sku ?? ''), i?.quantity]) : items }
      return keyed(idempotency_key, req, () => {
        const o = order(order_id)
        if (o.status !== 'paid' && o.status !== 'partially_shipped') throw new Error(`order ${o.id} is ${o.status}; only a paid order can be shipped`)
        const its = itemsOf(o, items, l => l.quantity - l.shipped, 'shipped')
        for (const { line, quantity } of its) { const p = products.get(line.sku); line.shipped += quantity; p.onHand -= quantity; p.reserved -= quantity }
        o.status = o.lines.every(l => l.shipped === l.quantity) ? 'shipped' : 'partially_shipped'
        return { shipment_id: `SHP-${String(nextShipment++).padStart(4, '0')}`, order_id: o.id, status: o.status, items: its.map(i => ({ sku: i.line.sku, quantity: i.quantity })) }
      })
    },
    cancel_order: ({ order_id }) => {
      const o = order(order_id)
      if (!['draft', 'placed', 'paid'].includes(o.status)) throw new Error(`order ${o.id} is ${o.status}; it can no longer be cancelled`)
      if (o.status !== 'draft') for (const l of o.lines) products.get(l.sku).reserved -= l.quantity
      o.refunded = o.paid
      o.status = 'cancelled'
      return { order_id: o.id, status: o.status, refunded: money(o.refunded) }
    },
    return_items: ({ order_id, items }) => {
      const o = order(order_id)
      if (o.status !== 'partially_shipped' && o.status !== 'shipped') throw new Error(`order ${o.id} is ${o.status}; nothing has shipped`)
      const its = itemsOf(o, items, l => l.shipped - l.returned, 'returned')
      for (const it of its) if (typeof it.resellable !== 'boolean') throw new Error('resellable must be true or false')
      const a = amounts(o)
      let refund = 0
      for (const { line, quantity, resellable } of its) {
        const net = a.lines[o.lines.indexOf(line)].net
        const r = line.returned + quantity === line.quantity ? net - line.refunded : Math.floor((net * quantity) / line.quantity)
        line.returned += quantity; line.refunded += r; refund += r
        if (resellable) products.get(line.sku).onHand += quantity
      }
      o.refunded += refund
      return { order_id: o.id, refund: money(refund), refunded: money(o.refunded) }
    },
    order_status: ({ order_id }) => view(order(order_id)),
  }
}

const ship = (order_id, items, idempotency_key) => ({ tool: 'ship', arguments: { order_id, items, idempotency_key } })
export const tests = [
  { tool: 'add_product', arguments: { sku: 'LAMP', name: 'Desk lamp', unit_price: '19.99' } },
  { tool: 'add_product', arguments: { sku: 'BULB', name: 'LED bulb', unit_price: '3.33' } },
  { tool: 'add_product', arguments: { sku: 'SHADE', name: 'Lamp shade', unit_price: 12.5 } },
  { tool: 'add_product', arguments: { sku: 'LAMP', name: 'Floor lamp', unit_price: '49.00' } },
  { tool: 'add_product', arguments: { sku: 'CORD', name: 'Cord', unit_price: '1.999' } },
  { tool: 'add_product', arguments: { sku: 'CORD', name: 'Cord', unit_price: '1.99' } },
  { tool: 'receive_stock', arguments: { sku: 'LAMP', quantity: 5 } },
  { tool: 'receive_stock', arguments: { sku: 'BULB', quantity: 10 } },
  { tool: 'receive_stock', arguments: { sku: 'SHADE', quantity: 1 } },
  { tool: 'receive_stock', arguments: { sku: 'CORD', quantity: 3 } },
  { tool: 'receive_stock', arguments: { sku: 'PLUG', quantity: 3 } },
  { tool: 'create_order', arguments: { customer: 'Ana', discount_percent: 10 } },
  { tool: 'add_line', arguments: { order_id: 'ORD-0001', sku: 'LAMP', quantity: 2 } },
  { tool: 'add_line', arguments: { order_id: 'ORD-0001', sku: 'BULB', quantity: 3 } },
  // Merges into the LAMP line. 10% of 69.96 is 6.99 (down), spread 5.99 + 1.00 by largest remainder.
  { tool: 'add_line', arguments: { order_id: 'ORD-0001', sku: 'LAMP', quantity: 1 } },
  { tool: 'place_order', arguments: { order_id: 'ORD-0001' } },
  { tool: 'stock_level', arguments: { sku: 'LAMP' } },
  { tool: 'create_order', arguments: { customer: 'Ben' } },
  { tool: 'add_line', arguments: { order_id: 'ORD-0002', sku: 'LAMP', quantity: 3 } },
  { tool: 'add_line', arguments: { order_id: 'ORD-0002', sku: 'SHADE', quantity: 1 } },
  // Only 2 lamps available: all or nothing, so the shade isn't reserved either.
  { tool: 'place_order', arguments: { order_id: 'ORD-0002' } },
  { tool: 'stock_level', arguments: { sku: 'SHADE' } },
  { tool: 'receive_stock', arguments: { sku: 'LAMP', quantity: 1 } },
  { tool: 'place_order', arguments: { order_id: 'ORD-0002' } },
  ship('ORD-0001', [{ sku: 'LAMP', quantity: 1 }], 'k-1'),
  { tool: 'pay', arguments: { order_id: 'ORD-0001', amount: '62.96', idempotency_key: 'p-1' } },
  // The failed call above didn't use up p-1.
  { tool: 'pay', arguments: { order_id: 'ORD-0001', amount: '62.97', idempotency_key: 'p-1' } },
  { tool: 'pay', arguments: { order_id: 'ORD-0001', amount: 62.97, idempotency_key: 'p-1' } },
  { tool: 'pay', arguments: { order_id: 'ORD-0001', amount: '62.97', idempotency_key: 'p-2' } },
  ship('ORD-0001', [{ sku: 'LAMP', quantity: 2 }, { sku: 'BULB', quantity: 3 }], 's-1'),
  ship('ORD-0001', [{ sku: 'LAMP', quantity: 2 }, { sku: 'BULB', quantity: 3 }], 's-1'),
  ship('ORD-0001', [{ sku: 'LAMP', quantity: 2 }], 's-2'),
  ship('ORD-0001', [{ sku: 'BULB', quantity: 1 }], 'p-1'),
  { tool: 'cancel_order', arguments: { order_id: 'ORD-0001' } },
  // BULB's net amount is 8.99 for 3 units: one unit refunds 2.99 (down); the last two refund the rest, 6.00.
  { tool: 'return_items', arguments: { order_id: 'ORD-0001', items: [{ sku: 'BULB', quantity: 1, resellable: true }] } },
  { tool: 'return_items', arguments: { order_id: 'ORD-0001', items: [{ sku: 'BULB', quantity: 2, resellable: false }, { sku: 'LAMP', quantity: 1, resellable: true }] } },
  { tool: 'return_items', arguments: { order_id: 'ORD-0001', items: [{ sku: 'BULB', quantity: 1, resellable: true }] } },
  { tool: 'stock_level', arguments: { sku: 'BULB' } },
  { tool: 'stock_level', arguments: { sku: 'LAMP' } },
  { tool: 'cancel_order', arguments: { order_id: 'ORD-0002' } },
  { tool: 'stock_level', arguments: { sku: 'LAMP' } },
  { tool: 'pay', arguments: { order_id: 'ORD-0002', amount: '72.47', idempotency_key: 'p-3' } },
  { tool: 'order_status', arguments: { order_id: 'ORD-0001' } },
  // The last LAMP ships; the shipment id continues from SHP-0001 (failed calls used none).
  ship('ORD-0001', [{ sku: 'LAMP', quantity: 1 }], 's-3'),
  { tool: 'create_order', arguments: { customer: 'Cy', discount_percent: 15 } },
  { tool: 'add_line', arguments: { order_id: 'ORD-0003', sku: 'SHADE', quantity: 1 } },
  { tool: 'add_line', arguments: { order_id: 'ORD-0003', sku: 'CORD', quantity: 2 } },
  { tool: 'place_order', arguments: { order_id: 'ORD-0003' } },
  { tool: 'pay', arguments: { order_id: 'ORD-0003', amount: '14.01', idempotency_key: 'p-4' } },
  { tool: 'cancel_order', arguments: { order_id: 'ORD-0003' } },
  { tool: 'stock_level', arguments: { sku: 'SHADE' } },
  // A replay after the order changed still returns the first result.
  { tool: 'pay', arguments: { order_id: 'ORD-0003', amount: '14.01', idempotency_key: 'p-4' } },
  { tool: 'create_order', arguments: { customer: 'Dee', discount_percent: 95 } },
  { tool: 'order_status', arguments: { order_id: 'ORD-0004' } },
]
