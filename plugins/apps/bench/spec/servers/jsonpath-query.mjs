// jsonpath-query: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names RFC 9535 (JSONPath) and does not restate it. The reference below passes
// the whole JSONPath Compliance Test Suite (github.com/jsonpath-standard/jsonpath-compliance-test-suite),
// and the tests are drawn from what that suite covers. Results are scored on the normalized paths
// and the counts, since the values themselves echo the document.

export const slug = 'jsonpath-query'
export const level = 'hard'
export const split = 'train'
export const label = 'Development Tools'
export const standard = true

export const requirement = `**System Scope:** A JSONPath engine for a data-pipeline service: select parts of a JSON document with a JSONPath query, exactly as RFC 9535 defines the syntax and the semantics, including filter expressions and its five function extensions (length, count, match, search, value). Implement it with no third-party packages.

**Required Capabilities:**

1. **Feature: Query**
   - Description: Apply a JSONPath query to a JSON document and return the selected nodes in the order RFC 9535 gives them, each with its value and its Normalized Path (RFC 9535 section 2.7), and the number of nodes. A query that is not valid RFC 9535 is an error, not an empty result.
   - Key Inputs: The JSON document (any JSON value) and the query.

2. **Feature: Validate Query**
   - Description: Check a query without a document: whether it is valid, and if it is, whether it is a singular query (RFC 9535 section 2.3.5.1: one that can select at most one node). An invalid query is an error that says why.
   - Key Inputs: The query.`

export const tools = [
  {
    name: 'query',
    description: 'Apply an RFC 9535 JSONPath query to a JSON document: the nodes, each with value and Normalized Path, and the count.',
    parameters: { type: 'object', properties: { document: { description: 'The JSON document (any JSON value).' }, path: { type: 'string', description: 'The JSONPath query, e.g. $.store.book[?@.price < 10].title' } }, required: ['document', 'path'] },
  },
  {
    name: 'validate_query',
    description: 'Check an RFC 9535 JSONPath query: valid or an error, and whether it is singular.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'The JSONPath query.' } }, required: ['path'] },
  },
]

// ---- Parser (RFC 9535 grammar) ----
const MAXI = 2 ** 53 - 1
class Bad extends Error {}
const bad = (msg, at) => { throw new Bad(`${msg} at position ${at}`) }
const isNameFirst = c => /[A-Za-z_]/.test(c) || (c >= '\u0080' && !(c >= '\uD800' && c <= '\uDFFF')) || /[\uD800-\uDBFF]/.test(c)
const isDigit = c => c >= '0' && c <= '9'
const BLANK = ' \t\n\r'

function parse(src) {
  let i = 0
  const peek = (k = 0) => src[i + k] ?? ''
  const ws = () => { while (BLANK.includes(peek()) && peek()) i++ }
  const eat = s => { if (src.startsWith(s, i)) { i += s.length; return true } return false }
  const expect = s => { if (!eat(s)) bad(`expected ${s}`, i) }

  function int() {
    const st = i
    if (peek() === '-') i++
    if (peek() === '0') { i++; if (src[st] === '-') bad('-0 is not an integer', st) }
    else if (isDigit(peek())) while (isDigit(peek())) i++
    else bad('expected an integer', st)
    const n = Number(src.slice(st, i))
    if (Math.abs(n) > MAXI) bad('integer out of range', st)
    return n
  }
  function string() {
    const q = peek(), st = i
    i++
    let out = ''
    for (;;) {
      const c = peek()
      if (c === '') bad('unterminated string', st)
      if (c === q) { i++; return out }
      if (c < ' ') bad('control character in a string', i)
      if (c === '\\') {
        i++
        const e = peek(); i++
        if (e === 'b') out += '\b'; else if (e === 'f') out += '\f'; else if (e === 'n') out += '\n'; else if (e === 'r') out += '\r'; else if (e === 't') out += '\t'
        else if (e === '/' || e === '\\') out += e
        else if (e === q) out += q
        else if (e === 'u') {
          const hex = () => { const h = src.slice(i, i + 4); if (!/^[0-9A-Fa-f]{4}$/.test(h)) bad('bad \\u escape', i); i += 4; return parseInt(h, 16) }
          const a = hex()
          if (a >= 0xDC00 && a <= 0xDFFF) bad('lone low surrogate', i)
          if (a >= 0xD800 && a <= 0xDBFF) {
            if (!eat('\\u')) bad('lone high surrogate', i)
            const b = hex()
            if (b < 0xDC00 || b > 0xDFFF) bad('bad surrogate pair', i)
            out += String.fromCharCode(a, b)
          } else out += String.fromCharCode(a)
        } else bad('bad escape', i - 1)
      } else { out += c; i++ }
    }
  }
  function name() {
    const st = i
    if (!isNameFirst(peek())) bad('expected a member name', i)
    while (peek() && (isNameFirst(peek()) || isDigit(peek()) || /[\uDC00-\uDFFF]/.test(peek()))) i++
    return src.slice(st, i)
  }
  function selector() {
    const c = peek()
    if (c === "'" || c === '"') return { t: 'name', v: string() }
    if (c === '*') { i++; return { t: 'wild' } }
    if (c === '?') { i++; ws(); return { t: 'filter', e: logical() } }
    // index or slice
    let a = null, b = null, s = null
    if (c === '-' || isDigit(c)) a = int()
    ws()
    if (peek() !== ':') { if (a === null) bad('expected a selector', i); return { t: 'index', v: a } }
    i++; ws()
    if (peek() === '-' || isDigit(peek())) { b = int(); ws() }
    if (peek() === ':') { i++; ws(); if (peek() === '-' || isDigit(peek())) s = int() }
    return { t: 'slice', a, b, s }
  }
  function bracket() {
    expect('['); ws()
    const sels = [selector()]
    ws()
    while (eat(',')) { ws(); sels.push(selector()); ws() }
    expect(']')
    return sels
  }
  function segments() {
    const segs = []
    for (;;) {
      const save = i
      ws()
      if (src.startsWith('..', i)) {
        i += 2
        if (peek() === '[') segs.push({ desc: true, sels: bracket() })
        else if (eat('*')) segs.push({ desc: true, sels: [{ t: 'wild' }] })
        else segs.push({ desc: true, sels: [{ t: 'name', v: name() }] })
      } else if (peek() === '.') {
        i++
        if (eat('*')) segs.push({ desc: false, sels: [{ t: 'wild' }] })
        else segs.push({ desc: false, sels: [{ t: 'name', v: name() }] })
      } else if (peek() === '[') segs.push({ desc: false, sels: bracket() })
      else { i = save; return segs }
    }
  }
  function query() {
    const root = peek()
    if (root !== '$' && root !== '@') bad('expected $ or @', i)
    i++
    return { root, segs: segments() }
  }
  // ---- Filter expressions ----
  function logical() {
    const ors = [and()]
    for (;;) { ws(); if (!eat('||')) break; ws(); ors.push(and()) }
    return ors.length === 1 ? ors[0] : { t: 'or', v: ors }
  }
  function and() {
    const ands = [basic()]
    for (;;) { ws(); if (!eat('&&')) break; ws(); ands.push(basic()) }
    return ands.length === 1 ? ands[0] : { t: 'and', v: ands }
  }
  function basic() {
    const st = i
    if (eat('!')) {
      ws()
      if (eat('(')) { ws(); const e = logical(); ws(); expect(')'); return { t: 'not', v: e } }
      const q = testable(st)
      return { t: 'not', v: q }
    }
    if (eat('(')) { ws(); const e = logical(); ws(); expect(')'); return e }
    // comparison or test
    const left = operand()
    ws()
    const op = ['==', '!=', '<=', '>=', '<', '>'].find(o => src.startsWith(o, i))
    if (op) {
      i += op.length; ws()
      const right = operand()
      for (const x of [left, right]) {
        if (x.t === 'query' && !x.singular) bad('a comparison needs a singular query', st)
        if (x.t === 'fn' && x.type !== 'value') bad(`${x.name}() does not return a value`, st)
      }
      return { t: 'cmp', op, l: left, r: right }
    }
    if (left.t === 'lit') bad('a literal is not a test', st)
    if (left.t === 'fn' && left.type === 'value') bad(`${left.name}() returns a value, not a logical result`, st)
    return left.t === 'fn' ? left : { t: 'exists', q: left }
  }
  function testable(st) {
    const x = operand()
    if (x.t === 'lit') bad('a literal is not a test', st)
    if (x.t === 'fn' && x.type === 'value') bad(`${x.name}() returns a value, not a logical result`, st)
    return x.t === 'fn' ? x : { t: 'exists', q: x }
  }
  function operand() {
    const c = peek(), st = i
    if (c === '$' || c === '@') { const q = query(); return { t: 'query', q, singular: isSingular(q) } }
    if (c === "'" || c === '"') return { t: 'lit', v: string() }
    if (c === '-' || isDigit(c)) {
      const m = src.slice(i).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)
      if (!m) bad('bad number', i)
      i += m[0].length
      return { t: 'lit', v: Number(m[0]) }
    }
    for (const [w, v] of [['true', true], ['false', false], ['null', null]]) if (src.startsWith(w, i) && !/[A-Za-z0-9_]/.test(src[i + w.length] ?? '')) { i += w.length; return { t: 'lit', v } }
    if (/[a-z]/.test(c)) {
      const m = src.slice(i).match(/^[a-z][a-z0-9_]*/)
      i += m[0].length
      if (peek() !== '(') bad('expected (', i)
      i++; ws()
      const args = []
      if (peek() !== ')') { args.push(fnArg()); ws(); while (eat(',')) { ws(); args.push(fnArg()); ws() } }
      expect(')')
      return fn(m[0], args, st)
    }
    bad('expected an expression', st)
  }
  function fnArg() {
    const st = i
    const c = peek()
    if (c === '$' || c === '@' || c === "'" || c === '"' || c === '-' || isDigit(c) || /[a-z]/.test(c)) {
      const x = operand()
      ws()
      // A function argument may itself be a logical expression (a comparison etc.).
      if (['==', '!=', '<', '>', '&&', '||'].some(o => src.startsWith(o, i))) { i = st; return { t: 'logical', e: logical() } }
      return x
    }
    if (c === '!' || c === '(') return { t: 'logical', e: logical() }
    bad('expected a function argument', st)
  }
  function fn(name, args, st) {
    const asValue = a => { if (a.t === 'lit') return true; if (a.t === 'query') return a.singular; if (a.t === 'fn') return a.type === 'value'; return false }
    const asNodes = a => a.t === 'query'
    const need = (n) => { if (args.length !== n) bad(`${name}() takes ${n} argument${n > 1 ? 's' : ''}`, st) }
    if (name === 'length') { need(1); if (!asValue(args[0])) bad('length() needs a value', st); return { t: 'fn', name, args, type: 'value' } }
    if (name === 'count') { need(1); if (!asNodes(args[0])) bad('count() needs a query', st); return { t: 'fn', name, args, type: 'value' } }
    if (name === 'value') { need(1); if (!asNodes(args[0])) bad('value() needs a query', st); return { t: 'fn', name, args, type: 'value' } }
    if (name === 'match' || name === 'search') { need(2); if (!args.every(asValue)) bad(`${name}() needs two values`, st); return { t: 'fn', name, args, type: 'logical' } }
    bad(`unknown function ${name}()`, st)
  }

  if (BLANK.includes(src[0] ?? '') || BLANK.includes(src[src.length - 1] ?? '')) bad('leading or trailing whitespace', 0)
  if (peek() !== '$') bad('a query starts with $', 0)
  const q = query()
  if (i !== src.length) bad('unexpected text', i)
  return q
}
const isSingular = q => q.segs.every(s => !s.desc && s.sels.length === 1 && (s.sels[0].t === 'name' || s.sels[0].t === 'index'))

// ---- Evaluation ----
const NOTHING = Symbol('nothing')
const kind = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
function deepEq(a, b) {
  if (kind(a) !== kind(b)) return false
  if (kind(a) === 'array') return a.length === b.length && a.every((x, k) => deepEq(x, b[k]))
  if (kind(a) === 'object') { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && deepEq(a[k], b[k])) }
  return a === b
}
function cmpCodepoints(a, b) { const x = [...a], y = [...b]; for (let k = 0; k < Math.min(x.length, y.length); k++) { const d = x[k].codePointAt(0) - y[k].codePointAt(0); if (d) return d } return x.length - y.length }
function compare(op, a, b) {
  const eq = () => (a === NOTHING || b === NOTHING ? a === b : deepEq(a, b))
  const lt = (x, y) => x !== NOTHING && y !== NOTHING && ((typeof x === 'number' && typeof y === 'number' && x < y) || (typeof x === 'string' && typeof y === 'string' && cmpCodepoints(x, y) < 0))
  if (op === '==') return eq()
  if (op === '!=') return !eq()
  if (op === '<') return lt(a, b)
  if (op === '>') return lt(b, a)
  if (op === '<=') return lt(a, b) || eq()
  return lt(b, a) || eq()
}
function iregexp(p, whole) {
  // I-Regexp (RFC 9485) in JavaScript's u mode: "." matches anything but \n and \r.
  let out = '', cls = false
  for (let k = 0; k < p.length; k++) {
    const c = p[k]
    if (c === '\\') { out += c + (p[k + 1] ?? ''); k++; continue }
    if (cls) { if (c === ']') cls = false; out += c; continue }
    if (c === '[') { cls = true; out += c; continue }
    out += c === '.' ? '[^\\n\\r]' : c
  }
  try { return new RegExp(whole ? `^(?:${out})$` : out, 'u') } catch { return null }
}
function evalFn(f, cur, root) {
  const val = a => {
    if (a.t === 'lit') return a.v
    if (a.t === 'query') { const ns = run(a.q, cur, root); return ns.length === 1 ? ns[0].v : NOTHING }
    if (a.t === 'fn') return evalFn(a, cur, root)
    return NOTHING
  }
  if (f.name === 'length') {
    const v = val(f.args[0])
    if (typeof v === 'string') return [...v].length
    if (Array.isArray(v)) return v.length
    if (kind(v) === 'object') return Object.keys(v).length
    return NOTHING
  }
  if (f.name === 'count') return run(f.args[0].q, cur, root).length
  if (f.name === 'value') { const ns = run(f.args[0].q, cur, root); return ns.length === 1 ? ns[0].v : NOTHING }
  const s = val(f.args[0]), p = val(f.args[1])
  if (typeof s !== 'string' || typeof p !== 'string') return false
  const re = iregexp(p, f.name === 'match')
  return re ? re.test(s) : false
}
function test(e, cur, root) {
  if (e.t === 'or') return e.v.some(x => test(x, cur, root))
  if (e.t === 'and') return e.v.every(x => test(x, cur, root))
  if (e.t === 'not') return !test(e.v, cur, root)
  if (e.t === 'exists') return run(e.q.q, cur, root).length > 0
  if (e.t === 'fn') return evalFn(e, cur, root) === true
  if (e.t === 'cmp') {
    const v = x => (x.t === 'lit' ? x.v : x.t === 'fn' ? evalFn(x, cur, root) : (ns => (ns.length ? ns[0].v : NOTHING))(run(x.q, cur, root)))
    return compare(e.op, v(e.l), v(e.r))
  }
  throw new Error('bad expression')
}
const children = n => (Array.isArray(n.v) ? n.v.map((v, k) => ({ v, p: [...n.p, k] })) : kind(n.v) === 'object' ? Object.keys(n.v).map(k => ({ v: n.v[k], p: [...n.p, k] })) : [])
function select(sel, n, root) {
  if (sel.t === 'name') return kind(n.v) === 'object' && Object.hasOwn(n.v, sel.v) ? [{ v: n.v[sel.v], p: [...n.p, sel.v] }] : []
  if (sel.t === 'wild') return children(n)
  if (sel.t === 'index') {
    if (!Array.isArray(n.v)) return []
    const k = sel.v < 0 ? n.v.length + sel.v : sel.v
    return k >= 0 && k < n.v.length ? [{ v: n.v[k], p: [...n.p, k] }] : []
  }
  if (sel.t === 'slice') {
    if (!Array.isArray(n.v)) return []
    const len = n.v.length, step = sel.s ?? 1
    if (step === 0) return []
    const norm = x => (x >= 0 ? x : len + x)
    const out = []
    if (step > 0) {
      const lo = Math.min(Math.max(norm(sel.a ?? 0), 0), len), hi = Math.min(Math.max(norm(sel.b ?? len), 0), len)
      for (let k = lo; k < hi; k += step) out.push({ v: n.v[k], p: [...n.p, k] })
    } else {
      const hi = Math.min(Math.max(sel.a === null ? len - 1 : norm(sel.a), -1), len - 1), lo = Math.min(Math.max(sel.b === null ? -len - 1 : norm(sel.b), -1), len - 1)
      for (let k = hi; k > lo; k += step) out.push({ v: n.v[k], p: [...n.p, k] })
    }
    return out
  }
  return children(n).filter(c => test(sel.e, c, root))
}
function descendants(n) { const out = [n]; for (const c of children(n)) out.push(...descendants(c)); return out }
function run(q, cur, root) {
  let nodes = [q.root === '$' ? { v: root, p: [] } : cur]
  for (const s of q.segs) {
    const next = []
    for (const n of nodes) for (const m of s.desc ? descendants(n) : [n]) for (const sel of s.sels) next.push(...select(sel, m, root))
    nodes = next
  }
  return nodes
}
const esc = s => s.replace(/[\\'\u0000-\u001f]/g, c => ({ '\\': '\\\\', "'": "\\'", '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' })[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
const normalized = p => '$' + p.map(x => (typeof x === 'number' ? `[${x}]` : `['${esc(x)}']`)).join('')

export function compile(path) {
  if (typeof path !== 'string') throw new Error('the query must be a string')
  try { return parse(path) } catch (e) { if (e instanceof Bad) throw new Error(`invalid JSONPath query: ${e.message}`); throw e }
}
export function evaluate(document, path) {
  const q = compile(path)
  return run(q, null, document).map(n => ({ path: normalized(n.p), value: n.v }))
}

export const impl = {
  query: ({ document, path }) => { const nodes = evaluate(document, path); return { count: nodes.length, nodes } },
  validate_query: ({ path }) => ({ valid: true, singular: isSingular(compile(path)) }),
}

const store = {
  store: {
    book: [
      { category: 'reference', author: 'Nigel Rees', title: 'Sayings of the Century', price: 8.95 },
      { category: 'fiction', author: 'Evelyn Waugh', title: 'Sword of Honour', price: 12.99 },
      { category: 'fiction', author: 'Herman Melville', title: 'Moby Dick', isbn: '0-553-21311-3', price: 8.99 },
      { category: 'fiction', author: 'J. R. R. Tolkien', title: 'The Lord of the Rings', isbn: '0-395-19395-8', price: 22.99 },
    ],
    bicycle: { color: 'red', price: 399 },
  },
}
const items = [{ a: 1, b: 1 }, { a: 2 }, { b: 3 }, {}, { a: [1, 2], b: [1, 2] }, { a: { x: 'y' }, b: { x: 'y' } }, { a: null, b: null }]
const words = { tags: ['ab', 'a\nb', 'abc', 'xaby', 'ä', 'naïve'], 'it\'s': { 'line\nbreak': 7, '\u0007bell': 8 } }
const nums = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

export const tests = [
  { tool: 'query', arguments: { document: store, path: '$.store.book[?@.price < 10].title' } },
  { tool: 'query', arguments: { document: store, path: '$..price' } },
  { tool: 'query', arguments: { document: store, path: '$..book[?@.isbn]' } },
  { tool: 'query', arguments: { document: store, path: '$..book[-1:]' } },
  { tool: 'query', arguments: { document: store, path: '$.store.*' } },
  { tool: 'query', arguments: { document: store, path: '$..*[?@.price > 100]' } },
  // Missing values: Nothing == Nothing is true; comparisons of arrays and objects are deep.
  { tool: 'query', arguments: { document: items, path: '$[?@.a == @.b]' } },
  { tool: 'query', arguments: { document: items, path: '$[?@.a != @.b]' } },
  { tool: 'query', arguments: { document: items, path: '$[?@.a <= @.b]' } },
  { tool: 'query', arguments: { document: items, path: '$[?@.a]' } },
  { tool: 'query', arguments: { document: items, path: '$[?!@.a && @.b]' } },
  // Slices, including negative steps.
  { tool: 'query', arguments: { document: nums, path: '$[::-3]' } },
  { tool: 'query', arguments: { document: nums, path: '$[7:2:-2]' } },
  { tool: 'query', arguments: { document: nums, path: '$[-3:-100:-1]' } },
  { tool: 'query', arguments: { document: nums, path: '$[1:4, -2, 0:1]' } },
  { tool: 'query', arguments: { document: ['a', 'b', 'c', 'd', 'e', 'f'], path: '$[5:2]' } },
  // Functions: length counts code points; match is whole-string, search is a substring; "." stops at a newline.
  { tool: 'query', arguments: { document: words, path: '$.tags[?length(@) == 2]' } },
  { tool: 'query', arguments: { document: words, path: '$.tags[?match(@, "a.b")]' } },
  { tool: 'query', arguments: { document: words, path: '$.tags[?search(@, "a.")]' } },
  { tool: 'query', arguments: { document: store, path: '$.store[?count(@.*) == 2]' } },
  { tool: 'query', arguments: { document: store, path: '$.store.book[?value(@..isbn) == "0-553-21311-3"].author' } },
  // Normalized paths escape quotes and control characters.
  { tool: 'query', arguments: { document: words, path: "$['it\\'s'].*" } },
  // Invalid queries are errors.
  { tool: 'query', arguments: { document: nums, path: '$[01]' } },
  { tool: 'query', arguments: { document: nums, path: '$[-0]' } },
  { tool: 'query', arguments: { document: store, path: '$.store.book[?length(@.title)]' } },
  { tool: 'query', arguments: { document: store, path: '$.store.book[?match(@.title, "M.*") == true]' } },
  { tool: 'query', arguments: { document: store, path: '$.store.book[?@.* == 1]' } },
  { tool: 'query', arguments: { document: store, path: ' $.store' } },
  { tool: 'validate_query', arguments: { path: "$.store['book'][0].title" } },
  { tool: 'validate_query', arguments: { path: '$.store.book[0,1]' } },
  { tool: 'validate_query', arguments: { path: '$.a.b[?@.c == @..d]' } },
]
