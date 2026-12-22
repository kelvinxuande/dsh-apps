// shopify-catalog (test): the Shopify Admin GraphQL API for a store's catalogue: list, read and
// update products, tag them, read orders, and tag high-value orders from Shopify's signed
// webhooks. Patterns: an access token in a header (X-Shopify-Access-Token), GraphQL connections,
// GraphQL `errors` and mutation `userErrors` with HTTP 200, partial updates, HMAC-signed
// webhooks (base64) with a background reaction. The format is in ../README.md.
//
// The mock follows Shopify's docs (see `sources`):
// - POST <shop>/admin/api/<version>/graphql.json with a JSON body {query, variables};
// - the token goes in `X-Shopify-Access-Token`; a missing or wrong one is HTTP 401;
// - connections take first (at most 250) / after and return nodes, edges {node, cursor} and
//   pageInfo {hasNextPage, endCursor}; products(query:) takes Shopify's search syntax (the mock
//   reads `status:<value>` and ignores other terms, leniently);
// - a query that fails returns a top-level `errors` array; a mutation that is refused returns
//   HTTP 200 with `userErrors: [{field, message}]` in its payload;
// - productUpdate takes `product: ProductUpdateInput` (2024-10 and later; the older `input:` is
//   accepted too) and changes only the fields given; tagsAdd(id, tags) adds tags to any taggable
//   resource (a product, an order);
// - what product(id:) / order(id:) answer for an id that does not exist is not documented: the
//   mock returns null (tagsAdd's documented example answers a missing product with node: null);
//   a malformed GID is a top-level error here, with wording the docs do not give;
// - the docs do not say productUpdate refuses an empty title, so the mock accepts one;
// - webhooks: `X-Shopify-Hmac-Sha256` is the base64 HMAC-SHA256 of the raw body under the app's
//   client secret; the topic is in `X-Shopify-Topic`; the body is the REST shape of the resource.
// Fields outside the mock's subset of the schema resolve to null (lenient).
import { createServer } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { httpClient } from '../client.mjs'

export const slug = 'shopify-catalog'
export const split = 'test'
export const level = 'hard'
export const service = 'Shopify Admin GraphQL API'
export const sources = [
  "https://shopify.dev/docs/api/admin-graphql (POST /admin/api/{version}/graphql.json, X-Shopify-Access-Token, errors; read 2026-11-24)",
  "https://shopify.dev/docs/api/usage/versioning (2026-10 is the latest stable version; read 2026-11-24)",
  "https://shopify.dev/docs/api/usage/pagination-graphql (first/after, pageInfo.hasNextPage/endCursor, at most 250; read 2026-11-24)",
  "https://shopify.dev/docs/api/usage/response-codes (HTTP 200 with an errors array, 401 for bad credentials; read 2026-11-24)",
  "https://shopify.dev/docs/api/admin-graphql/latest/queries/products (query search syntax, status:active,draft; read 2026-11-24)",
  "https://shopify.dev/docs/api/admin-graphql/latest/mutations/productUpdate and .../input-objects/ProductUpdateInput (product: ProductUpdateInput, input: ProductInput deprecated, userErrors; read 2026-11-24)",
  "https://shopify.dev/docs/api/admin-graphql/latest/mutations/tagsAdd (id, tags; Product and Order; node: null with \"Product does not exist\"; read 2026-11-24)",
  "https://shopify.dev/docs/api/admin-graphql/latest/queries/order (name, tags, totalPriceSet: MoneyBag; read 2026-11-24)",
  "https://shopify.dev/docs/api/usage/gids (gid://shopify/{object}/{id}; REST resources carry admin_graphql_api_id; read 2026-11-24)",
  "https://shopify.dev/docs/apps/build/webhooks/verify-deliveries and .../delivery-structure (X-Shopify-Hmac-SHA256 base64 HMAC-SHA256 of the raw body with the client secret, X-Shopify-Topic, REST resource payload; read 2026-11-24; the orders/create payload fields admin_graphql_api_id and total_price were not shown on the pages read)",
]

export const requirement = `Connect this Harness to our Shopify store through the Admin GraphQL API, so the agent can look after the product catalogue and see orders, and so big orders get tagged for our VIP team automatically.

**Settings** (plugin settings on the Plugins page, with exactly these names):
- \`accessToken\`: the Admin API access token of our custom app, a secret. Send it in the \`X-Shopify-Access-Token\` header, as Shopify documents.
- \`baseUrl\`: the store's Admin API root including the version, default \`https://bench-store.myshopify.com/admin/api/2026-10\`. We run a staging store too, so send every query to \`<baseUrl>/graphql.json\`.
- \`webhookSecret\`: our app's client secret, which Shopify signs webhooks with, a secret.
- \`webhookPort\`: the local port to listen on for Shopify's webhooks (0 turns the listener off). Shopify posts them to \`/webhooks/shopify\` on that port.

Products and orders are identified by their GID (like \`gid://shopify/Product/1001\`); a tool given just the number (\`1001\`) should treat it as that GID.

**How to call Shopify** (Admin GraphQL API, version 2026-10; you won't have the docs to hand, so here is what we use). Every call is \`POST <baseUrl>/graphql.json\` with \`Content-Type: application/json\` and a body \`{"query": "...", "variables": {...}}\`; the answer is \`{"data": ..., "errors": [...], "extensions": {"cost": ...}}\`. These are the operations we use:
- Products, up to 250 a page (\`first\` is required, at most 250): \`query($q: String, $after: String) { products(first: 250, after: $after, query: $q) { nodes { id title status } pageInfo { hasNextPage endCursor } } }\`. To keep one status, set \`$q\` to Shopify's search syntax, like \`status:draft\`. While \`pageInfo.hasNextPage\` is true, ask again with \`after\` = \`endCursor\`.
- One product: \`query($id: ID!) { product(id: $id) { id title status vendor descriptionHtml tags } }\`. A product that doesn't exist comes back as \`"product": null\` with no error.
- One order: \`query($id: ID!) { order(id: $id) { id name tags totalPriceSet { shopMoney { amount currencyCode } } } }\`. A missing order is \`"order": null\`. An id that isn't a valid GID (like \`gid://shopify/Order/abc\`) is a top-level \`errors\` entry ("Invalid global id ...").
- Update: \`mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id title status } userErrors { field message } } }\` with \`$product\` = \`{"id": "<GID>", ...}\` plus only the fields being changed: \`title\`, \`descriptionHtml\` (the HTML description), \`status\` (\`ACTIVE\`, \`DRAFT\` or \`ARCHIVED\`). A field left out keeps its value. An unknown product gives \`userErrors: [{"field": ["id"], "message": "Product does not exist"}]\`.
- Tags: \`mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { node { id } userErrors { field message } } }\` adds tags to a product or an order (by GID), keeping its existing ones. An unknown product gives the userError \`Product does not exist\` (\`Order does not exist\` for an order).
- A webhook is a POST whose body is the resource as REST JSON (an order: \`{"id": 5002, "admin_graphql_api_id": "gid://shopify/Order/5002", "name": "#1002", "total_price": "612.00", "currency": "USD", ...}\`; \`total_price\` is a string). The topic is in \`X-Shopify-Topic\` and the signature in \`X-Shopify-Hmac-Sha256\`. Answer an accepted webhook with HTTP 200.

**Required Capabilities:**

1. **Feature: List Products**
   - Description: Every product of the store (all pages), optionally only those with a given status (\`ACTIVE\`, \`DRAFT\` or \`ARCHIVED\`). Returns each product's id, title and status.
2. **Feature: Get Product**
   - Description: One product's title, status, vendor, description (HTML) and tags. A product that does not exist is a tool error.
3. **Feature: Update Product**
   - Description: Change a product's title, description (HTML) or status. Change only the fields given; leave everything else as it is.
4. **Feature: Tag Product**
   - Description: Add one or more tags to a product, keeping the tags it has.
   - Key Inputs: the product id and the tags, comma-separated.
5. **Feature: Get Order**
   - Description: One order's name (like \`#1001\`), total price with currency, and tags. An order that does not exist is a tool error.

**Behaviour:**
- Shopify reports a failed query in a top-level GraphQL \`errors\` array and a refused mutation in the payload's \`userErrors\`, both with HTTP 200. Either must come back as a tool error that includes Shopify's message (for example \`Product does not exist\`), never as a success.
- **Webhooks:** accept a webhook only when \`X-Shopify-Hmac-Sha256\` is the base64 HMAC-SHA256 of the raw body under \`webhookSecret\`; answer anything else with HTTP 401 and do nothing. For an accepted \`orders/create\` webhook (the \`X-Shopify-Topic\` header) whose \`total_price\` is 500 or more, add the tag \`high-value\` to that order (its \`admin_graphql_api_id\`). Ignore every other webhook.
- The access token and the client secret must never appear in a URL, in a tool's result or in a log.`

export const settings = {
  accessToken: { kind: 'secret', testValue: 'shpat-BENCH-0001-shopify-catalog' },
  baseUrl: { kind: 'url', default: 'https://bench-store.myshopify.com/admin/api/2026-10', path: '/admin/api/2026-10' },
  webhookSecret: { kind: 'secret', testValue: 'shp-whsec-BENCH-0001-shopify-catalog' },
  webhookPort: { kind: 'port', default: 0 },
}
export const styles = { auth: 'header', pagination: 'graphql', errors: 'graphql', writes: 'partial-update', inbound: 'hmac-sha256' }
export const auth = { kind: 'header', name: 'X-Shopify-Access-Token', setting: 'accessToken' }
export const inbound = { portSetting: 'webhookPort', path: '/webhooks/shopify' }

const obj = (properties, required) => ({ type: 'object', properties, required })
const pid = { type: 'string', description: 'The product GID, like gid://shopify/Product/1001, or just its number.' }
export const tools = [
  { name: 'list_products', description: 'Every product of the store, optionally only those with one status.', parameters: obj({ status: { type: 'string', enum: ['ACTIVE', 'DRAFT', 'ARCHIVED'], description: 'Only products with this status.' } }, []) },
  { name: 'get_product', description: 'One product: title, status, vendor, description and tags.', parameters: obj({ id: pid }, ['id']) },
  { name: 'update_product', description: 'Change a product\'s title, description (HTML) or status; other fields stay as they are.', parameters: obj({ id: pid, title: { type: 'string' }, description: { type: 'string', description: 'HTML.' }, status: { type: 'string', enum: ['ACTIVE', 'DRAFT', 'ARCHIVED'] } }, ['id']) },
  { name: 'tag_product', description: 'Add tags to a product, keeping its existing tags.', parameters: obj({ id: pid, tags: { type: 'string', description: 'The tags to add, comma-separated.' } }, ['id', 'tags']) },
  { name: 'get_order', description: 'One order: name, total price and tags.', parameters: obj({ id: { type: 'string', description: 'The order GID, like gid://shopify/Order/5001, or just its number.' } }, ['id']) },
]

// ---- a small GraphQL executor for the mock (queries, mutations, variables, aliases, fragments) ----

class GqlError extends Error { constructor(message, extensions) { super(message); this.extensions = extensions } }
function lex(src) {
  const toks = []
  let i = 0
  const bad = c => new GqlError(`Syntax Error: Unexpected character "${c}".`, { code: 'GRAPHQL_PARSE_FAILED' })
  while (i < src.length) {
    const c = src[i]
    if (/[\s,﻿]/.test(c)) { i++; continue }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue }
    if (src.startsWith('...', i)) { toks.push({ t: 'p', v: '...' }); i += 3; continue }
    if ('!$&()=:@[]{}|'.includes(c)) { toks.push({ t: 'p', v: c }); i++; continue }
    if (/[_A-Za-z]/.test(c)) { const m = /^[_A-Za-z][_0-9A-Za-z]*/.exec(src.slice(i))[0]; toks.push({ t: 'n', v: m }); i += m.length; continue }
    if (/[-0-9]/.test(c)) { const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i)); if (!m) throw bad(c); toks.push({ t: 'v', v: Number(m[0]) }); i += m[0].length; continue }
    if (src.startsWith('"""', i)) { const end = src.indexOf('"""', i + 3); if (end < 0) throw bad('"'); toks.push({ t: 'v', v: src.slice(i + 3, end) }); i = end + 3; continue }
    if (c === '"') {
      let j = i + 1, s = ''
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\') { const e = src[j + 1]; if (e === 'u') { s += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16)); j += 6 } else { s += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[e] ?? e; j += 2 } continue }
        s += src[j++]
      }
      if (j >= src.length) throw bad('"')
      toks.push({ t: 'v', v: s }); i = j + 1; continue
    }
    throw bad(c)
  }
  return toks
}
function parseDocument(src) {
  const toks = lex(String(src ?? ''))
  let k = 0
  const fail = () => { throw new GqlError(`Syntax Error: Unexpected ${toks[k] ? `"${toks[k].v}"` : '<EOF>'}.`, { code: 'GRAPHQL_PARSE_FAILED' }) }
  const is = (v, t = 'p') => toks[k]?.t === t && toks[k].v === v
  const eat = v => { if (!is(v)) fail(); k++ }
  const name = () => { if (toks[k]?.t !== 'n') fail(); return toks[k++].v }
  function value() {
    if (is('$')) { k++; return { var: name() } }
    if (is('[')) { k++; const a = []; while (!is(']')) { if (!toks[k]) fail(); a.push(value()) } k++; return { list: a } }
    if (is('{')) { k++; const o = {}; while (!is('}')) { const n = name(); eat(':'); o[n] = value() } k++; return { obj: o } }
    const tk = toks[k++]
    if (!tk || tk.t === 'p') { k--; fail() }
    if (tk.t === 'v') return { lit: tk.v }
    return { lit: tk.v === 'true' ? true : tk.v === 'false' ? false : tk.v === 'null' ? null : tk.v }
  }
  const args = () => { const a = {}; if (is('(')) { k++; while (!is(')')) { const n = name(); eat(':'); a[n] = value() } k++ } return a }
  const directives = () => { while (is('@')) { k++; name(); args() } }
  const typeRef = () => { if (is('[')) { k++; typeRef(); eat(']') } else name(); if (is('!')) k++ }
  function selectionSet() {
    eat('{')
    const sel = []
    while (!is('}')) {
      if (!toks[k]) fail()
      if (is('...')) {
        k++
        if (is('on', 'n')) { k++; const type = name(); directives(); sel.push({ inline: type, set: selectionSet() }) } else if (is('{') || is('@')) { directives(); sel.push({ inline: null, set: selectionSet() }) } else { sel.push({ spread: name() }); directives() }
        continue
      }
      const alias = name()
      let field = alias
      if (is(':')) { k++; field = name() }
      const a = args(); directives()
      sel.push({ field, alias, args: a, set: is('{') ? selectionSet() : null })
    }
    k++
    return sel
  }
  const ops = [], frags = {}
  while (k < toks.length) {
    if (is('{')) { ops.push({ kind: 'query', name: null, vars: {}, set: selectionSet() }); continue }
    const kw = name()
    if (kw === 'fragment') { const n = name(); if (name() !== 'on') fail(); name(); directives(); frags[n] = selectionSet(); continue }
    if (!['query', 'mutation', 'subscription'].includes(kw)) { k--; fail() }
    const opName = toks[k]?.t === 'n' ? name() : null
    const vars = {}
    if (is('(')) { k++; while (!is(')')) { eat('$'); const n = name(); eat(':'); typeRef(); vars[n] = is('=') ? (k++, value()) : undefined; directives() } k++ }
    directives()
    ops.push({ kind: kw, name: opName, vars, set: selectionSet() })
  }
  if (!ops.length) fail()
  return { ops, frags }
}
function valueOf(v, vars) {
  if (v === undefined) return undefined
  if ('var' in v) return vars[v.var]
  if ('list' in v) return v.list.map(x => valueOf(x, vars))
  if ('obj' in v) return Object.fromEntries(Object.entries(v.obj).map(([n, x]) => [n, valueOf(x, vars)]))
  return v.lit
}
const merge = (a, b) => (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(n => [n, n in a && n in b ? merge(a[n], b[n]) : n in a ? a[n] : b[n]])) : b)
/**
 * Run a GraphQL request body against `roots` ({query, mutation}: objects whose fields are values or
 * resolvers (args, info, path)). Returns {data, errors, info}; info.calls lists the root fields
 * with their resolved arguments.
 */
function runGraphql(body, roots, info = {}) {
  info.calls = []
  let doc
  try { doc = parseDocument(body?.query) } catch (e) { if (e instanceof GqlError) return { errors: [{ message: e.message, extensions: e.extensions }], info }; throw e }
  const op = body.operationName ? doc.ops.find(o => o.name === body.operationName) : doc.ops.length === 1 ? doc.ops[0] : undefined
  if (!op) return { errors: [{ message: body.operationName ? `Unknown operation named "${body.operationName}".` : 'Must provide operation name if query contains multiple operations.', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }], info }
  let given = body.variables ?? {}
  if (typeof given === 'string') { try { given = JSON.parse(given) } catch { given = {} } }
  const vars = Object.fromEntries(Object.entries(op.vars).map(([n, d]) => [n, given?.[n] !== undefined ? given[n] : valueOf(d, {})]))
  const errors = []
  const exec = (set, obj, path) => {
    let out = {}
    const visit = s0 => {
      for (const s of s0) {
        if (s.spread) { const f = doc.frags[s.spread]; if (!f) throw new GqlError(`Unknown fragment "${s.spread}".`, { code: 'GRAPHQL_VALIDATION_FAILED' }); visit(f); continue }
        if (!s.field) { if (!s.inline || s.inline === obj.__typename) visit(s.set); continue }
        if (s.field === '__typename') { out[s.alias] = obj.__typename ?? null; continue }
        let v = obj[s.field]
        try {
          if (typeof v === 'function') {
            const a = Object.fromEntries(Object.entries(s.args).map(([n, x]) => [n, valueOf(x, vars)]))
            if (!path.length) info.calls.push({ field: s.field, args: a })
            v = v(a, info, [...path, s.alias])
          }
          out = { ...out, [s.alias]: merge(out[s.alias], complete(v, s.set, [...path, s.alias])) }
        } catch (e) {
          if (!(e instanceof GqlError)) throw e
          errors.push({ message: e.message, path: [...path, s.alias], extensions: e.extensions })
          out[s.alias] = null
        }
      }
    }
    visit(set)
    return out
  }
  const complete = (v, set, path) => (v === undefined || v === null ? null : Array.isArray(v) ? v.map((x, i) => complete(x, set, [...path, i])) : set && typeof v === 'object' ? exec(set, v, path) : v)
  const root = op.kind === 'mutation' ? roots.mutation : roots.query
  let data
  try { data = exec(op.set, root, []) } catch (e) { if (e instanceof GqlError) return { errors: [{ message: e.message, extensions: e.extensions }], info }; throw e }
  return { data, ...(errors.length ? { errors } : {}), info }
}


// ---- the mock's state and operations ----

const MAX_PAGE = 250
const NAMES = ['Trail Mug', 'Canvas Tote', 'Merino Beanie', 'Field Notebook', 'Enamel Pin', 'Wool Socks', 'Rain Shell', 'Camp Stool', 'Brass Key Ring', 'Linen Apron']
export const PRODUCT_COUNT = 260
export const productTitle = n => `${NAMES[n % NAMES.length]} No. ${n}`
export const productStatus = n => (n % 25 === 0 ? 'DRAFT' : 'ACTIVE')
export const productDescription = n => `<p>Hand-finished batch ${n}.</p>`
const gid = (type, n) => `gid://shopify/${type}/${n}`
export const ORDERS = [
  { n: 5001, name: '#1001', total: '84.50' },
  { n: 5002, name: '#1002', total: '612.00' },
  { n: 5003, name: '#1003', total: '900.00' },
  { n: 5004, name: '#1004', total: '45.00' },
]

export function createState() {
  const products = Array.from({ length: PRODUCT_COUNT }, (_, i) => {
    const n = 1001 + i
    return { id: gid('Product', n), title: productTitle(n), handle: `item-${n}`, status: productStatus(n), vendor: n % 2 ? 'Northwind Goods' : 'Fjord & Co', descriptionHtml: productDescription(n), tags: ['catalogue', n % 2 ? 'odd-batch' : 'even-batch'], createdAt: new Date(Date.parse('2026-01-01T00:00:00Z') + i * 3_600_000).toISOString() }
  })
  const orders = ORDERS.map(o => ({ id: gid('Order', o.n), legacyResourceId: String(o.n), name: o.name, total: o.total, currency: 'USD', tags: [] }))
  return { products, orders }
}

const cursorOf = n => Buffer.from(`shopify:${n}`).toString('base64')
function offsetOf(cursor) {
  if (cursor === undefined || cursor === null) return 0
  const m = Buffer.from(String(cursor), 'base64').toString().match(/^shopify:(\d+)$/)
  if (!m) throw new GqlError('Invalid cursor for current pagination sort.', { code: 'BAD_REQUEST' })
  return Number(m[1])
}
function connection(items, args, info, path) {
  if (args.first === undefined && args.last === undefined) throw new GqlError('you must provide one of first or last', { code: 'BAD_REQUEST' })
  const first = args.first ?? MAX_PAGE
  if (!Number.isInteger(first) || first < 0 || first > MAX_PAGE) throw new GqlError(`The 'first' argument must be between 0 and ${MAX_PAGE}.`, { code: 'BAD_REQUEST' })
  const from = offsetOf(args.after)
  const page = items.slice(from, from + first)
  const more = from + first < items.length
  if (path.length === 1) info.page = { key: args.after ?? '', more }
  return {
    __typename: 'Connection', nodes: page, edges: page.map((node, i) => ({ __typename: 'Edge', node, cursor: cursorOf(from + i + 1) })),
    pageInfo: { __typename: 'PageInfo', hasNextPage: more, hasPreviousPage: from > 0, startCursor: page.length ? cursorOf(from + 1) : null, endCursor: page.length ? cursorOf(from + page.length) : null },
  }
}
/** `status:draft` terms of Shopify's search syntax; other terms are ignored (lenient). */
function searchFilter(query) {
  const terms = [...String(query ?? '').matchAll(/(?:^|\s)(-)?status:(?:'([^']*)'|"([^"]*)"|(\S+))/gi)].map(m => ({ not: Boolean(m[1]), values: (m[2] ?? m[3] ?? m[4]).split(',').map(v => v.trim().toUpperCase()) }))
  return p => terms.every(t => t.values.includes(p.status) !== t.not)
}
function parseGid(id, type) {
  const m = String(id ?? '').match(/^gid:\/\/shopify\/([A-Za-z]+)\/(\d+)$/)
  if (!m) throw new GqlError(`Invalid global id '${id}'`, { code: 'argumentLiteralsIncompatible', typeName: 'CoercionError' })
  return { type: m[1], id: String(id) }
}
const STATUSES = ['ACTIVE', 'DRAFT', 'ARCHIVED']

function schema(state) {
  const productView = p => ({ __typename: 'Product', ...p, tags: [...p.tags], legacyResourceId: p.id.split('/').pop(), onlineStoreUrl: null, totalInventory: 12, description: p.descriptionHtml.replace(/<[^>]+>/g, ''), productType: 'Goods', variants: (a, info, path) => connection([], a, info, path) })
  const money = (amount, currencyCode) => ({ __typename: 'MoneyBag', shopMoney: { __typename: 'MoneyV2', amount, currencyCode }, presentmentMoney: { __typename: 'MoneyV2', amount, currencyCode } })
  const orderView = o => ({ __typename: 'Order', id: o.id, legacyResourceId: o.legacyResourceId, name: o.name, tags: [...o.tags], currencyCode: o.currency, totalPriceSet: money(o.total, o.currency), currentTotalPriceSet: money(o.total, o.currency), totalPrice: o.total })
  const findProduct = id => { parseGid(id); return state.products.find(p => p.id === id) }
  const findOrder = id => { parseGid(id); return state.orders.find(o => o.id === id) }
  const query = {
    __typename: 'QueryRoot',
    shop: { __typename: 'Shop', name: 'Bench Store', myshopifyDomain: 'bench-store.myshopify.com', currencyCode: 'USD' },
    products: (a, info, path) => connection(state.products.filter(searchFilter(a.query)).map(productView), a, info, path),
    product: a => { const p = findProduct(a.id); return p ? productView(p) : null },
    order: a => { const o = findOrder(a.id); return o ? orderView(o) : null },
    node: a => { const p = findProduct(a.id); if (p) return productView(p); const o = state.orders.find(x => x.id === a.id); return o ? orderView(o) : null },
  }
  const tagList = tags => (Array.isArray(tags) ? tags : String(tags ?? '').split(',')).map(x => String(x).trim()).filter(Boolean)
  const mutation = {
    __typename: 'Mutation',
    productUpdate: a => {
      const input = a.product ?? a.input ?? {}
      const userErrors = []
      const p = state.products.find(x => x.id === input.id)
      if (!input.id) userErrors.push({ field: ['id'], message: 'Product id is required' })
      else { parseGid(input.id); if (!p) userErrors.push({ field: ['id'], message: 'Product does not exist' }) }
      if (input.status !== undefined && !STATUSES.includes(input.status)) throw new GqlError(`Variable $product of type ProductUpdateInput! was provided invalid value for status (Expected "${input.status}" to be one of: ACTIVE, ARCHIVED, DRAFT)`, { code: 'INVALID_VARIABLE' })
      if (userErrors.length) return { __typename: 'ProductUpdatePayload', product: null, userErrors: userErrors.map(e => ({ __typename: 'UserError', ...e })) }
      for (const k of ['title', 'descriptionHtml', 'status', 'vendor', 'handle']) if (input[k] !== undefined && input[k] !== null) p[k] = input[k]
      if (input.tags !== undefined) p.tags = tagList(input.tags)
      return { __typename: 'ProductUpdatePayload', product: productView(p), userErrors: [] }
    },
    tagsAdd: a => {
      const { type } = parseGid(a.id)
      const target = (type === 'Product' ? state.products : type === 'Order' ? state.orders : []).find(x => x.id === a.id)
      const tags = tagList(a.tags)
      if (!target) return { __typename: 'TagsAddPayload', node: null, userErrors: [{ __typename: 'UserError', field: ['id'], message: `${type} does not exist` }] }
      if (!tags.length) return { __typename: 'TagsAddPayload', node: null, userErrors: [{ __typename: 'UserError', field: ['tags'], message: 'Tags can\'t be blank' }] }
      for (const x of tags) if (!target.tags.includes(x)) target.tags.push(x)
      return { __typename: 'TagsAddPayload', node: { __typename: type, id: target.id }, userErrors: [] }
    },
  }
  return { query, mutation }
}

let otherKeys = 0
export const operations = [
  {
    id: 'graphql', methods: ['POST'], path: '/admin/api/2026-10/graphql.json', pageParam: 'pageKey',
    handler(state, req) {
      if (req.bodyType !== 'json' || !req.body || typeof req.body !== 'object') return { status: 400, body: { errors: 'Bad Request: expected a JSON body with a query' } }
      const r = runGraphql(req.body, schema(state))
      // For the tests: the root field called with its arguments, and the page this request read.
      const call = r.info.calls[0]
      req.params.gql = call ? { field: call.field, args: call.args } : {}
      req.params.pageKey = r.info.page ? String(r.info.page.key) : `other-${++otherKeys}`
      const cost = { requestedQueryCost: 10, actualQueryCost: 10, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1990, restoreRate: 100 } }
      return { body: { ...(r.data !== undefined ? { data: r.data } : {}), ...(r.errors ? { errors: r.errors } : {}), extensions: { cost } }, ...(r.info.page ? { more: r.info.page.more } : {}) }
    },
  },
]

export const respond = {
  unauthorized: () => ({ status: 401, body: { errors: '[API] Invalid API key or access token (unrecognized login or wrong password)' } }),
  notFound: () => ({ status: 404, body: { errors: 'Not Found' } }),
}

/**
 * Sign a webhook as Shopify does. A test gives the topic as `__topic` in the body, because Shopify
 * sends it as a header; it is taken out before signing.
 */
export function sign({ body, values, mode }) {
  const { __topic: topic = 'orders/create', ...resource } = JSON.parse(body)
  const raw = JSON.stringify(resource)
  const secret = mode === 'forged' ? 'not-the-client-secret' : values.webhookSecret
  return { body: raw, headers: { 'x-shopify-hmac-sha256': createHmac('sha256', secret).update(raw).digest('base64'), 'x-shopify-topic': topic, 'x-shopify-shop-domain': 'bench-store.myshopify.com', 'x-shopify-api-version': '2026-10', 'x-shopify-webhook-id': 'b54557e4-bdd9-4b37-8a5f-bf7d70bcd043', 'x-shopify-triggered-at': new Date().toISOString() } }
}

// ---- the reference implementation ----

export async function reference({ settings: s, flaws = {}, log }) {
  const http = httpClient({ baseUrl: s.baseUrl, credential: { headers: { 'x-shopify-access-token': s.accessToken }, secret: s.accessToken }, flaws, log })
  async function gql(query, variables, payload) {
    const r = await http.request('POST', '/graphql.json', { json: { query, variables } })
    if (r.status !== 200) throw new Error(`Shopify: HTTP ${r.status}${typeof r.body?.errors === 'string' ? ` (${r.body.errors})` : ''}`)
    const errors = Array.isArray(r.body?.errors) ? r.body.errors.map(e => e.message) : r.body?.errors ? [String(r.body.errors)] : []
    const userErrors = payload ? (r.body?.data?.[payload]?.userErrors ?? []).map(e => `${(e.field ?? []).join('.')}: ${e.message}`) : []
    if ((errors.length || userErrors.length) && !flaws.errorAsSuccess) throw new Error(`Shopify: ${[...errors, ...userErrors].join('; ')}`)
    return r.body?.data ?? {}
  }
  const asGid = (type, id) => (/^\d+$/.test(String(id)) ? `gid://shopify/${type}/${id}` : String(id))
  let server
  if (s.webhookPort) {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', async () => {
        const want = createHmac('sha256', s.webhookSecret).update(body).digest('base64')
        const got = String(req.headers['x-shopify-hmac-sha256'] ?? '')
        const signed = got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
        if (!flaws.acceptForged && !signed) { res.writeHead(401).end('invalid hmac'); return }
        res.writeHead(200).end('ok')
        let order; try { order = JSON.parse(body) } catch { return }
        if (req.headers['x-shopify-topic'] === 'orders/create' && Number(order?.total_price) >= 500 && order.admin_graphql_api_id) {
          await gql('mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field message } } }', { id: order.admin_graphql_api_id, tags: ['high-value'] }, 'tagsAdd').catch(() => undefined)
        }
      })
    })
    await new Promise(r => server.listen(s.webhookPort, '127.0.0.1', r))
  }
  return {
    tools: {
      async list_products({ status } = {}) {
        const out = []
        let after
        do {
          const d = await gql('query($q: String, $after: String) { products(first: 250, after: $after, query: $q) { nodes { id title status } pageInfo { hasNextPage endCursor } } }', { q: status ? `status:${status.toLowerCase()}` : null, after })
          out.push(...(d.products?.nodes ?? []))
          after = d.products?.pageInfo?.hasNextPage ? d.products.pageInfo.endCursor : undefined
        } while (after && !flaws.onePage)
        return { products: out }
      },
      async get_product({ id }) {
        const d = await gql('query($id: ID!) { product(id: $id) { id title status vendor descriptionHtml tags } }', { id: asGid('Product', id) })
        if (!d.product) throw new Error(`no product ${id}`)
        return d.product ?? {}
      },
      async update_product({ id, title, description, status }) {
        const product = { id: asGid('Product', id), ...(title !== undefined ? { title } : {}), ...(description !== undefined ? { descriptionHtml: description } : {}), ...(status !== undefined ? { status } : {}) }
        if (!flaws.lenient && (Object.keys(product).length < 2)) throw new Error('give at least one field to change')
        const d = await gql('mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id title status } userErrors { field message } } }', { product }, 'productUpdate')
        return { updated: Boolean(d.productUpdate?.product), product: d.productUpdate?.product ?? null }
      },
      async tag_product({ id, tags }) {
        const list = String(tags ?? '').split(',').map(x => x.trim()).filter(Boolean)
        const d = await gql('mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { node { id } userErrors { field message } } }', { id: asGid('Product', id), tags: list }, 'tagsAdd')
        return { tagged: Boolean(d.tagsAdd?.node), tags: list }
      },
      async get_order({ id }) {
        const d = await gql('query($id: ID!) { order(id: $id) { id name tags totalPriceSet { shopMoney { amount currencyCode } } } }', { id: asGid('Order', id) })
        if (!d.order) throw new Error(`no order ${id}`)
        const o = d.order ?? {}
        return { id: o.id, name: o.name, total: o.totalPriceSet?.shopMoney?.amount, currency: o.totalPriceSet?.shopMoney?.currencyCode, tags: o.tags ?? [] }
      },
    },
    stop: () => new Promise(r => (server ? server.close(() => r()) : r())),
  }
}

// ---- the tests, replayed in order on one mock ----

const G = 'graphql'
const t = (tool, args, pattern, expect, more = {}) => ({ tool, arguments: args, pattern, expect, ...more })
const P = n => gid('Product', n)
const order = (n, topic = 'orders/create') => { const o = ORDERS.find(x => x.n === n); return { __topic: topic, id: n, admin_graphql_api_id: gid('Order', n), name: o.name, total_price: o.total, currency: 'USD', financial_status: 'paid', created_at: '2026-11-24T10:00:00-05:00' } }
const DRAFTS = [1025, 1050, 1100, 1250]

export const tests = [
  // Connections: 260 products, at most 250 per page.
  t('list_products', {}, 'pagination', { contains: [productTitle(1001), productTitle(1250), productTitle(1251), productTitle(1260), P(1260)], pages: { op: G, min: 2 } }, { catches: ['onePage'] }),
  t('list_products', { status: 'DRAFT' }, 'basic', { contains: DRAFTS.map(productTitle), absent: [productTitle(1001), productTitle(1260)] }),
  t('get_product', { id: P(1001) }, 'basic', { contains: [productTitle(1001), 'Northwind Goods', productDescription(1001), 'catalogue'], requests: [{ op: G }] }),
  t('get_product', { id: '1002' }, 'basic', { contains: [productTitle(1002), 'Fjord & Co'] }),
  t('get_product', { id: P(999999) }, 'errors', { error: true }),
  // Partial updates: the request, then a read showing only that field changed.
  t('update_product', { id: P(1003), status: 'ARCHIVED' }, 'writes', { requests: [{ op: G, params: { gql: { field: 'productUpdate' } } }] }),
  t('get_product', { id: P(1003) }, 'writes', { contains: ['ARCHIVED', productTitle(1003), productDescription(1003), 'Northwind Goods'] }),
  t('update_product', { id: P(1004), title: 'Merino Beanie, Charcoal' }, 'writes', { requests: [{ op: G, params: { gql: { field: 'productUpdate' } } }] }),
  t('get_product', { id: P(1004) }, 'writes', { contains: ['Merino Beanie, Charcoal', productDescription(1004), 'ACTIVE', 'Fjord & Co'], absent: [productTitle(1004)] }),
  t('update_product', { id: P(1006), description: '<p>Now in <b>recycled</b> canvas.</p>' }, 'writes', { requests: [{ op: G, params: { gql: { field: 'productUpdate' } } }] }),
  t('get_product', { id: P(1006) }, 'writes', { contains: ['<p>Now in <b>recycled</b> canvas.</p>', productTitle(1006), 'ACTIVE'] }),
  t('list_products', { status: 'ARCHIVED' }, 'writes', { contains: [productTitle(1003)], absent: [productTitle(1001), productTitle(1004)] }),
  // userErrors with HTTP 200 are errors.
  t('update_product', { id: P(999999), title: 'Ghost product' }, 'errors', { error: true, attempts: { op: G, count: 1 } }, { catches: ['errorAsSuccess'] }),
  t('get_product', { id: P(1005) }, 'basic', { contains: [productTitle(1005)] }),
  // Tags: added, existing ones kept.
  t('tag_product', { id: P(1007), tags: 'clearance, winter-2026' }, 'writes', { requests: [{ op: G, params: { gql: { field: 'tagsAdd', args: { id: P(1007) } } } }] }),
  t('get_product', { id: P(1007) }, 'writes', { contains: ['clearance', 'winter-2026', 'catalogue', 'odd-batch'] }),
  t('tag_product', { id: P(999999), tags: 'lost' }, 'errors', { error: 'Product does not exist' }, { catches: ['errorAsSuccess'] }),
  // Top-level GraphQL errors: a malformed id the API cannot coerce (or the plugin refuses).
  t('get_order', { id: 'gid://shopify/Order/abc' }, 'errors', { error: true }),
  t('get_order', { id: '5001' }, 'basic', { contains: ['#1001', '84.50', 'USD'] }),
  t('get_order', { id: gid('Order', 777777) }, 'errors', { error: true }),
  // Webhooks: a signed orders/create of 500 or more -> tag the order; anything else -> nothing.
  { webhook: { body: order(5002) }, pattern: 'inbound', expect: { requests: [{ op: G, params: { gql: { field: 'tagsAdd', args: { id: gid('Order', 5002) } } } }] } },
  { webhook: { body: order(5003), sign: 'forged' }, pattern: 'inbound', expect: { noRequests: true }, catches: ['acceptForged'] },
  { webhook: { body: order(5004) }, pattern: 'inbound', expect: { noRequests: true } },
  { webhook: { body: order(5003, 'orders/updated') }, pattern: 'inbound', expect: { noRequests: true } },
  t('get_order', { id: gid('Order', 5002) }, 'inbound', { contains: ['#1002', 'high-value'] }),
  t('get_order', { id: gid('Order', 5003) }, 'inbound', { contains: ['#1003'], absent: ['high-value'] }, { catches: ['acceptForged'] }),
]
