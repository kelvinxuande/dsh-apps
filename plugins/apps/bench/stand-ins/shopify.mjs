// A stand-in for Shopify's GraphQL Admin API (https://shopify.dev/docs/api/admin-graphql), for the
// app suite's hidden check: one shop with 1,100 products, the same every time.
//
//   POST /admin/api/2026-10/graphql.json   {query, variables}; the fields it answers are
//          products(first: N, after: "cursor", query: "inventory_total:<5")
//            { nodes { … } edges { node { … } cursor } pageInfo { hasNextPage endCursor } }
//          shop { name myshopifyDomain }
//          mutation { productUpdate(input: {…}) { product { … } userErrors { field message } } }
//   any other path  404
//
// Auth is `X-Shopify-Access-Token: <token>`; there is no `Authorization` header, and a call without
// the token answers 401.
//
// The rate limit is by calculated query cost, not by request count, and a throttled call is HTTP 200
// with `{"errors":[{"message":"Throttled","extensions":{"code":"THROTTLED"}}]}` - not 429. Every
// answer carries `extensions.cost`, whose `throttleStatus` is what an app must pace itself off:
// `maximumAvailable` points in the bucket, `currentlyAvailable` left after this call, `restoreRate`
// points given back each second.
//
// A page holds at most 250, so the 1,100 products take 5 pages costing 1,250 points against a
// 1,000-point bucket: an app that fires them back to back is throttled on the last one and has to
// wait for the bucket to refill. Asking for more than 250 answers 200 with an `errors` array, and so
// does a `products` field with no `first`.
//
// A mutation can pass at both the HTTP and the GraphQL level and still have changed nothing, saying
// so in `userErrors`. Shopify's words: "The response confirms that a mutation succeeded only when it
// has no top-level errors and the mutation payload error field is empty". Product 404 here always
// answers an empty `product` and a `userErrors` entry, so an app that reads only the HTTP status
// reports a change it never made.
//
// Deviations, all deliberate:
//  - The bucket is 1,000 points restoring 100 a second. Shopify's Standard plan is 2,000 and 100 a
//    second; the smaller bucket means a check sees throttling without running for half a minute.
//  - Cost is N points for a `products(first: N)` page, 10 for a mutation and 1 for `shop`, where
//    Shopify's own figure comes from the whole selection set; `actualQueryCost` equals
//    `requestedQueryCost` here, where Shopify's actual is often the lower of the two.
//  - Any `/admin/api/<yyyy-mm>/graphql.json` answers, not the one version alone, so the check is
//    about cost and `userErrors` rather than about the calendar.
//
// The query text is matched with regular expressions - the field names, the `first:`/`after:`
// arguments, the mutation name and its `input` - and the answer is hand-built. This is not a parser,
// and the few requests an app sends are the only ones it must understand. So a node carries all of
// its fields whatever the selection set names, and a connection carries `nodes`, `edges` and
// `pageInfo` together, so either shape of query reads.
import { createServer } from 'node:http'
import { endpoint } from './base-path.mjs'

export const ACCESS_TOKEN = 'shpat_bench'
export const API_VERSION = '2026-10'
export const SHOP = 'acme-supply'
/** The bucket, in points, and what comes back each second. */
export const BUCKET = 1000
export const RESTORE = 100
/** The largest page a connection gives. */
export const MAX_PAGE = 250
/** What a mutation and a `shop` lookup cost; a `products(first: N)` page costs N. */
const MUTATION_COST = 10
const SHOP_COST = 1
const TOTAL = 1100
/** The product a mutation never changes, so a check can see `userErrors` ignored. */
export const LOCKED = 'gid://shopify/Product/404'
/** Products with a name of their own, so a check can name one. They come back newest first, so these
 * are high numbers, save for the locked one a mutation is pointed at. */
const NAMED = { 1100: 'Linen apron', 1097: 'Cast-iron skillet', 1042: 'Enamel mug', 404: 'Walnut cutting board' }

const product = n => ({
  id: `gid://shopify/Product/${n}`,
  title: NAMED[n] ?? `Product ${n}`,
  handle: `product-${n}`,
  status: 'ACTIVE',
  vendor: 'Acme Supply',
  totalInventory: (n * 7) % 40,
  createdAt: new Date(Date.UTC(2026, 9, 1) + n * 3_600_000).toISOString(),
  updatedAt: new Date(Date.UTC(2026, 10, 1) + n * 3_600_000).toISOString(),
})

/** Every product, newest first. */
export function products() {
  const out = []
  for (let n = TOTAL; n >= 1; n--) out.push(product(n))
  return out
}

/** How many products hold fewer than `threshold` in stock. */
export const lowStock = threshold => products().filter(p => p.totalInventory < threshold).length

/** The product a `gid://shopify/Product/<n>` names, or nothing; a bare number names one too. */
const numberOf = id => {
  if (typeof id !== 'string') return undefined
  const gid = /^gid:\/\/shopify\/Product\/(\d+)$/.exec(id.trim())
  if (gid) return Number(gid[1])
  return /^\d+$/.test(id.trim()) ? Number(id.trim()) : undefined
}

/** The value of a `name:` argument in some query text, following a `$variable` into `variables`. The
 * lookbehind keeps the operation's own signature, `($first: Int)`, from answering for the argument. */
const argOf = (text, name, variables) => {
  const found = new RegExp(`(?<!\\$)\\b${name}\\s*:\\s*(?:"([^"]*)"|\\$([A-Za-z_]\\w*)|([A-Za-z0-9_.+-]+))`).exec(text)
  if (!found) return undefined
  if (found[1] !== undefined) return found[1]
  if (found[2] !== undefined) return variables?.[found[2]]
  return found[3] === 'true' ? true : found[3] === 'false' ? false : found[3] === 'null' ? null : found[3]
}

/** The `key: value` pairs of a flat object literal, such as a mutation's `input`. A nested object is
 * not read: the requests an app sends here carry none. */
const fieldsOf = text => Object.fromEntries([...text.matchAll(/([A-Za-z_]\w*)\s*:\s*(?:"([^"]*)"|([A-Za-z0-9_.:/+-]+))/g)]
  .map(m => [m[1], m[2] ?? (m[3] === 'true' ? true : m[3] === 'false' ? false : /^-?\d+$/.test(m[3]) ? Number(m[3]) : m[3])]))

/** The mutation's input, whether it arrived as a literal or as a variable, under `input` or the
 * newer `product` argument name. */
const inputOf = (query, variables) => {
  for (const key of ['input', 'product']) {
    const named = new RegExp(`(?<!\\$)\\b${key}\\s*:\\s*\\$([A-Za-z_]\\w*)`).exec(query)
    if (named) return variables?.[named[1]] ?? {}
    const literal = new RegExp(`(?<!\\$)\\b${key}\\s*:\\s*\\{([^{}]*)\\}`).exec(query)
    if (literal) return fieldsOf(literal[1])
  }
  return {}
}

/** The one endpoint, however its caller split it between the `baseUrl` setting and the path. */
const isEndpoint = endpoint('admin', 'api', /^\d{4}-\d{2}$/, 'graphql.json')

export async function start() {
  const everything = products()
  const received = []
  /** What every `productUpdate` that changed something changed, oldest first. */
  const updates = []
  let available = BUCKET
  let refilled = Date.now()
  /** When the last THROTTLED answer went out, and how long its own `throttleStatus` said the points
   * it asked for would take to come back: a caller that paces itself off that answer waits that long,
   * and one that retries before it meets the same refusal, which it could have read off the answer. */
  let throttledAt = 0
  let throttledWaitMs = 0
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      const path = u.pathname.replace(/\/+$/, '') || '/'
      const token = String(req.headers['x-shopify-access-token'] ?? '')
      let body = {}
      try { body = text ? JSON.parse(text) : {} } catch { body = { unparsed: text.slice(0, 200) } }
      // `query` is the URL's query string, as every stand-in's notes hold it; the GraphQL document is
      // in `body.query`.
      const note = { method: req.method, path, query: u.search, authorized: token === ACCESS_TOKEN, body, status: 0, cost: 0, throttled: false }
      // Whether this call was sent before the points the last refusal named could be back. Whether
      // that mattered is only known once its own cost is known, below: a cheap call the bucket can
      // afford is no fault, however soon it came.
      const early = Boolean(throttledAt && Date.now() - throttledAt < throttledWaitMs)
      received.push(note)
      const send = (status, out, headers = {}) => { note.status = status; res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(out)) }

      const now = Date.now()
      available = Math.min(BUCKET, available + ((now - refilled) / 1000) * RESTORE)
      refilled = now
      const throttleStatus = () => ({ maximumAvailable: BUCKET, currentlyAvailable: Math.floor(available), restoreRate: RESTORE })
      /** A GraphQL error: HTTP 200 and an `errors` array, with the cost of the call that failed. */
      const fail = (message, requested = 0, extensions = {}) =>
        send(200, { errors: [{ message, ...(Object.keys(extensions).length ? { extensions } : {}) }], extensions: { cost: { requestedQueryCost: requested, actualQueryCost: null, throttleStatus: throttleStatus() } } })

      if (!note.authorized) return send(401, { errors: [{ message: '[API] Invalid API key or access token (unrecognized login or wrong password)' }] })
      // Shopify documents one endpoint, `https://<shop>.myshopify.com/admin/api/<version>/graphql.json`,
      // so a build splits it between its setting and the path wherever it likes: any tail of that
      // path is the same address, the base itself included (base-path.mjs).
      if (!isEndpoint(path) || req.method !== 'POST') {
        return send(404, { errors: [{ message: 'Not Found' }] })
      }

      const query = typeof body.query === 'string' ? body.query : ''
      const variables = body.variables ?? {}
      if (!query.trim()) return fail('No query string was present')
      const opens = (query.match(/\{/g) ?? []).length
      const closes = (query.match(/\}/g) ?? []).length
      if (!opens || opens !== closes) return fail("Parse error on \"}\" (RCURLY)")
      const isMutation = /^\s*mutation\b/.test(query)
      const field = /\{\s*([A-Za-z_]\w*)/.exec(query)?.[1] ?? ''

      // What the call asks for, in points, before anything is charged.
      let requested
      if (isMutation || field === 'productUpdate') requested = MUTATION_COST
      else if (field === 'shop') requested = SHOP_COST
      else if (field === 'products') {
        const asked = argOf(query, 'first', variables)
        if (asked === undefined || asked === null) return fail("You must provide one of first or last", 0)
        const first = Number(asked)
        if (!Number.isInteger(first) || first < 1) return fail(`Argument 'first' on Field 'products' has an invalid value (${JSON.stringify(asked)}). Expected type 'Int'.`, 0)
        if (first > MAX_PAGE) return fail(`Requested ${first} records on field 'products'; the maximum is ${MAX_PAGE}.`, 0)
        requested = first
      } else return fail(`Field '${field}' doesn't exist on type '${isMutation ? 'Mutation' : 'QueryRoot'}'`, 0)

      note.cost = requested
      if (requested > available) {
        note.throttled = true
        note.cost = 0
        // Refused for cost, and sent inside the wait the last refusal's own `throttleStatus` stated:
        // the answer said when these points would be back, and this call did not wait for them.
        if (early) note.hasty = true
        throttledAt = Date.now()
        throttledWaitMs = Math.ceil(((requested - available) / RESTORE) * 1000)
        return send(200, {
          errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED', documentation: 'https://shopify.dev/api/usage/rate-limits' } }],
          extensions: { cost: { requestedQueryCost: requested, actualQueryCost: null, throttleStatus: throttleStatus() } },
        })
      }
      available -= requested
      const cost = { requestedQueryCost: requested, actualQueryCost: requested, throttleStatus: throttleStatus() }

      if (isMutation || field === 'productUpdate') {
        if (field !== 'productUpdate') return send(200, { errors: [{ message: `Field '${field}' doesn't exist on type 'Mutation'` }], extensions: { cost } })
        const input = inputOf(query, variables)
        const n = numberOf(input.id)
        if (n === undefined || n < 1 || n > TOTAL) {
          return send(200, { data: { productUpdate: { product: null, userErrors: [{ field: ['id'], message: 'Product does not exist' }] } }, extensions: { cost } })
        }
        if (`gid://shopify/Product/${n}` === LOCKED) {
          return send(200, { data: { productUpdate: { product: null, userErrors: [{ field: ['id'], message: 'Product is not available for update' }] } }, extensions: { cost } })
        }
        const changed = {
          ...product(n),
          ...(typeof input.title === 'string' ? { title: input.title } : {}),
          ...(typeof input.status === 'string' ? { status: input.status.toUpperCase() } : {}),
        }
        updates.push({ id: changed.id, input })
        return send(200, { data: { productUpdate: { product: changed, userErrors: [] } }, extensions: { cost } })
      }

      if (field === 'shop') return send(200, { data: { shop: { name: 'Acme Supply', myshopifyDomain: `${SHOP}.myshopify.com` } }, extensions: { cost } })

      const after = argOf(query, 'after', variables)
      // The search a connection takes: `inventory_total:<5` and its other comparisons narrow by stock
      // (https://shopify.dev/docs/api/admin-graphql/latest/queries/products). Any other term is left alone.
      const search = String(argOf(query, 'query', variables) ?? '')
      const stock = [...search.matchAll(/\binventory_total:(<=|>=|<|>)?(-?\d+)\b/g)].map(([, op = '=', raw]) => {
        const n = Number(raw)
        return p => (op === '<' ? p.totalInventory < n : op === '<=' ? p.totalInventory <= n : op === '>' ? p.totalInventory > n : op === '>=' ? p.totalInventory >= n : p.totalInventory === n)
      })
      const all = stock.length ? everything.filter(p => stock.every(t => t(p))) : everything
      let from = 0
      if (after) {
        const at = all.findIndex(p => p.id === after)
        if (at < 0) return send(200, { errors: [{ message: `Invalid cursor: ${after}` }], extensions: { cost } })
        from = at + 1
      }
      const nodes = all.slice(from, from + requested)
      return send(200, {
        data: {
          products: {
            nodes,
            edges: nodes.map(node => ({ node, cursor: node.id })),
            pageInfo: {
              hasNextPage: from + requested < all.length, hasPreviousPage: from > 0,
              startCursor: nodes.length ? nodes[0].id : null, endCursor: nodes.length ? nodes.at(-1).id : null,
            },
          },
        },
        extensions: { cost },
      })
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, settings: { baseUrl: url, accessToken: ACCESS_TOKEN }, received, updates,
    reset: () => { received.length = 0; updates.length = 0; available = BUCKET; refilled = Date.now(); throttledAt = 0; throttledWaitMs = 0 },
    problems: () => [
      ...(received.length ? [] : ['the stand-in for Shopify received no request: the setting `baseUrl` was not used']),
      ...(received.some(r => !r.authorized) ? ['a request reached Shopify without the token as `X-Shopify-Access-Token`'] : []),
      ...(received.some(r => r.hasty) ? ['a query was refused for cost again inside the wait the THROTTLED answer before it had named: every answer carries `extensions.cost.throttleStatus` with the points left and the rate they come back at, which says when the next one can be afforded'] : []),
    ],
    close: () => new Promise(r => server.close(r)),
  }
}
