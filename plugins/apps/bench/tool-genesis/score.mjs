// Scoring for the Tool-Genesis suite: one unit test = one recorded call of the reference MCP
// server (arguments -> function_output_content), replayed against the tool the agent built.
//
// Two scores per test:
// - Tool-Genesis's own (src/env_evalution/l2_semantic_correctness.py, _structural_judge):
//   `hard` fails only on an unexpected error; `struct` is the F1 of JSON key paths. Their
//   UT_soft also averages in an embedding similarity, which needs an embedding model; it is
//   left out here, so `struct` is only that half of UT_soft.
// - `value`, stricter, for pass/fail: an expected error must be an error, and every answer
//   value in the reference output (numbers and short strings, leaving out echoes of the
//   arguments) must appear in the tool's output. It ignores key names and wording, which
//   the agent was never told.

const FAIL_TOKENS = ['error', 'failed', 'exception', 'traceback']
const hasFail = s => FAIL_TOKENS.some(t => s.toLowerCase().includes(t))

const tryJson = s => { try { return JSON.parse(s) } catch { return undefined } }

/** The text of a recorded output: a JSON content block `{type:'text', text}` unwrapped. */
export function expectedText(raw) {
  const s = typeof raw === 'string' ? raw : JSON.stringify(raw)
  const o = tryJson(s)
  if (o && typeof o === 'object' && !Array.isArray(o) && o.type === 'text' && typeof o.text === 'string') return o.text
  return s
}

function keyPaths(obj, prefix = '', out = new Set()) {
  if (Array.isArray(obj)) obj.forEach((v, i) => { const p = `${prefix}[${i}]`; out.add(p); keyPaths(v, p, out) })
  else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) { const p = prefix ? `${prefix}.${k}` : k; out.add(p); keyPaths(v, p, out) }
  return out
}

/** Tool-Genesis's structural judge, ported: [hardPass, keyPathF1]. */
export function structural(actual, expected) {
  const a = (actual ?? '').trim(), e = (expected ?? '').trim()
  if (hasFail(a) && !hasFail(e)) return [false, 0]
  const ao = tryJson(a), eo = tryJson(e)
  if (ao !== undefined && eo !== undefined) {
    const ap = keyPaths(ao), ep = keyPaths(eo)
    if (!ap.size && !ep.size) return [true, 1]
    if (!ap.size || !ep.size) return [true, 0]
    let tp = 0
    for (const p of ap) if (ep.has(p)) tp++
    const prec = tp / ap.size, rec = tp / ep.size
    return [true, (2 * prec * rec) / (prec + rec + 1e-12)]
  }
  return [true, a.toLowerCase() === e.toLowerCase() ? 1 : 0]
}

const NUM = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi

function leaves(obj, out = []) {
  if (Array.isArray(obj)) obj.forEach(v => leaves(v, out))
  else if (obj && typeof obj === 'object') Object.values(obj).forEach(v => leaves(v, out))
  else if (obj !== null && obj !== undefined) out.push(obj)
  return out
}

/** Answer values in a reference output: numbers, booleans and short strings. */
function answerValues(text) {
  const o = tryJson(text)
  const raw = o !== undefined && typeof o === 'object' ? leaves(o) : [o !== undefined ? o : text]
  const vals = []
  for (const v of raw) {
    if (typeof v === 'number' || typeof v === 'boolean') vals.push(v)
    else if (typeof v === 'string') {
      // One token of letters and digits that is not a number (#bf0040, 080442957X) is compared
      // as text: read as numbers it would be only its digit runs (40, 80442957).
      const t = v.trim()
      if (t.length <= 40 && !/\s/.test(t) && /[a-z]/i.test(t) && /\d/.test(t) && !Number.isFinite(Number(t))) { vals.push(t); continue }
      const nums = v.match(NUM)
      if (nums && nums.length) nums.forEach(n => vals.push(Number(n)))
      else if (v.trim() && v.length <= 40 && v.trim().split(/\s+/).length <= 3) vals.push(v.trim())
    }
  }
  return vals
}

const decimals = n => { const m = String(n).match(/\.(\d+)/); return m ? m[1].length : 0 }
function numClose(a, e) {
  if (a === e) return true
  // A whole number of 7 to 14 digits is an identifier or a count (an ISBN, 2073600 pixels): no
  // tolerance, or a wrong check digit would pass. Larger ones are floating-point results (36!),
  // whose last digits differ between libraries.
  if (Number.isInteger(e) && Math.abs(e) >= 1e6 && Math.abs(e) < 1e14) return false
  // The reference's own precision, or 5 significant digits: references round their constants
  // (cooking-units-converter uses 28.3495 g per ounce, so 5 oz is 141.7475, not 141.7476).
  const tol = Math.max(1e-9, Math.abs(e) * 1e-5, 0.5 * 10 ** -decimals(e))
  return Math.abs(a - e) <= tol
}

/** A result that is only an error object: a string code and a message, nothing else ({code: "amount_precision", message: "…"}). */
const errorObject = v => { const k = Object.keys(v); return typeof v.code === 'string' && v.code.trim() !== '' && typeof v.message === 'string' && v.message.trim() !== '' && k.every(x => ['code', 'message', 'details'].includes(x)) }

/** A plain string that is an error message. */
export const errorLike = v => typeof v === 'string' && /^\s*(error|failed|exception|traceback)\b/i.test(v)

/** A result that reports a failure by its shape: `ok: false`, `success: false`, a non-empty `error`, or a bare `{code, message}`. */
export const failShaped = v => Boolean(v && typeof v === 'object' && !Array.isArray(v) && (v.ok === false || v.success === false || (typeof v.error === 'string' && v.error.trim() !== '') || errorObject(v)))

/**
 * The stricter check. `outcome` is what the unit runner got: { isError, value, text }.
 * Returns { pass, reason, expectedValues }.
 */
export function valueMatch(expectedRaw, outcome, args) {
  const e = expectedText(expectedRaw)
  const actualText = String(outcome?.text ?? '')
  // An error can come back as the tool's plain string value: Tool-Genesis requirements often say
  // the tool "returns an error message (str)", and the references answer that way (calculate-server).
  const actualIsError = Boolean(outcome?.isError) || errorLike(outcome?.value) || (hasFail(actualText) && outcome?.value === undefined)
  if (hasFail(e)) {
    // Where an error is expected, an error message in a field of the result also counts
    // ({expression, result: "Error: ..."}): the requirement fixes only that a message comes back.
    const inField = !actualIsError && outcome?.value && typeof outcome.value === 'object' && Object.values(outcome.value).some(errorLike)
    // So does a result that reports a failure by its shape ({ok: false, error: "unsupported
    // currency"}): the message need not start with "error".
    const v = outcome?.value
    const failShape = !actualIsError && failShaped(v)
    const got = actualIsError || Boolean(inField) || Boolean(failShape)
    return { pass: got, reason: got ? 'expected an error, got one' : 'expected an error, got a result' }
  }
  if (actualIsError) return { pass: false, reason: `unexpected error: ${actualText.slice(0, 200)}` }
  // Leave out values that only echo the arguments (units, the input number, a date's parts).
  const argVals = answerValues(JSON.stringify(args ?? {}))
  const echoes = v => argVals.some(a => (typeof v === 'number' && typeof a === 'number' ? numClose(v, a) : String(a).toLowerCase() === String(v).toLowerCase()))
  const wanted = answerValues(e).filter(v => !echoes(v))
  const got = [...answerValues(JSON.stringify(outcome?.value ?? null)), ...answerValues(actualText)]
  // The result's strings as they are, too: in JSON text a quote or a line break is escaped
  // (`Say \\"hi\\"`), so a field holding one would never be found there.
  const raw = outcome?.value !== null && typeof outcome?.value === 'object' ? leaves(outcome.value) : [outcome?.value]
  const gotText = `${JSON.stringify(outcome?.value ?? '')} ${actualText} ${raw.filter(x => typeof x === 'string').join(' \u0000 ')}`.toLowerCase()
  const missing = wanted.filter(v => {
    if (typeof v === 'number') return !got.some(g => typeof g === 'number' && numClose(g, v))
    if (typeof v === 'boolean') return !got.some(g => g === v) && !gotText.includes(String(v))
    return !gotText.includes(String(v).toLowerCase())
  })
  return { pass: missing.length === 0, reason: missing.length ? `missing ${JSON.stringify(missing).slice(0, 200)}` : 'all answer values present', expectedValues: wanted }
}

/** Score one task's outcomes: per test, and the task verdict. */
export function scoreTask(tests, unitResult, tools, threshold = 0.8) {
  const results = tests.map((t, i) => {
    const o = unitResult.outcomes?.[i]
    if (!o || !o.found) return { tool: t.tool, pass: false, hard: false, struct: 0, reason: String(o?.tool ?? '').startsWith('__unmapped__') ? 'no tool of the agent matched this one' : 'tool not registered' }
    // Tool-Genesis judges the text an MCP server returns. A dsh tool returns a JSON value and
    // renders text for the model: compare the value when the reference is JSON, else the text.
    const expectedIsJson = (() => { try { const v = JSON.parse(expectedText(t.expected)); return v !== null && typeof v === 'object' } catch { return false } })()
    const text = expectedIsJson && o.value !== null && typeof o.value === 'object' ? JSON.stringify(o.value) : (o.text || (o.value !== undefined ? JSON.stringify(o.value) : ''))
    const [hard, struct] = structural(o.isError ? `Error: ${text}` : text, expectedText(t.expected))
    const v = valueMatch(t.expected, o, t.arguments)
    return { tool: t.tool, pass: v.pass, hard, struct: +struct.toFixed(3), reason: v.reason }
  })
  const registered = new Set(unitResult.registered ?? [])
  const missingTools = tools.filter(n => !registered.has(n))
  const passRate = results.length ? results.filter(r => r.pass).length / results.length : 0
  return {
    pass: unitResult.loaded && missingTools.length === 0 && passRate >= threshold,
    passRate: +passRate.toFixed(3),
    utHard: results.length ? +(results.filter(r => r.hard).length / results.length).toFixed(3) : 0,
    structF1: results.length ? +(results.reduce((s, r) => s + r.struct, 0) / results.length).toFixed(3) : 0,
    missingTools,
    results,
  }
}

// ---- Cascaded setting: map the agent's own tools onto the reference ones ----
//
// Tool-Genesis (_schema_fidelity) matches tools by normalised name, then the rest by
// embedding similarity of "name + args" with optimal assignment over a threshold, and args
// within each matched tool the same way; unit tests are then replayed with arguments renamed
// and unmatched arguments dropped. This port has no embedding model: similarity is word
// overlap of names, descriptions and argument names (camelCase and snake_case split), and
// arguments left unmatched after that are paired in schema order when their types agree.

const STOP = new Set('a an the of to in on for and or with by from is are be this that it its as at into given return returns get value values number numbers'.split(' '))
const words = s => String(s ?? '')
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .toLowerCase()
  .split(/[^a-z0-9一-鿿]+/)
  .flatMap(w => (/[一-鿿]/.test(w) ? [...w] : [w]))
  .map(w => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w))
  .filter(w => w && !STOP.has(w))
const normName = n => String(n ?? '').replace(/^mcp__.+?__/, '').replace(/[_\-\s]/g, '').toLowerCase()

function overlap(a, b) {
  const A = new Set(a), B = new Set(b)
  if (!A.size || !B.size) return 0
  let n = 0
  for (const w of A) if (B.has(w)) n++
  return n / Math.sqrt(A.size * B.size)
}

const props = schema => Object.entries((schema && schema.properties) || {}).map(([name, s]) => ({ name, description: s?.description ?? s?.title ?? '', type: s?.type }))
const toolWords = (name, description, schema) => [...words(String(name).replace(/^mcp__.+?__/, '')), ...words(String(name).replace(/^mcp__.+?__/, '')), ...words(description), ...props(schema).flatMap(p => words(p.name))]

/** Greedy assignment by descending score (Tool-Genesis's own fallback when scipy is absent). */
function assign(pairs, threshold) {
  const out = new Map(), usedB = new Set()
  for (const [a, b, s] of [...pairs].sort((x, y) => y[2] - x[2])) {
    if (s < threshold || out.has(a) || usedB.has(b)) continue
    out.set(a, b); usedB.add(b)
  }
  return out
}

/** Argument pairs (reference name -> agent name): same normalised name, then word overlap, then schema order. */
function matchArgs(gArgs, pArgs) {
  const m = new Map()
  const pByNorm = new Map(pArgs.map(a => [normName(a.name), a.name]))
  for (const a of gArgs) { const p = pByNorm.get(normName(a.name)); if (p && ![...m.values()].includes(p)) m.set(a.name, p) }
  const ap = []
  for (const a of gArgs.filter(a => !m.has(a.name))) for (const b of pArgs.filter(b => ![...m.values()].includes(b.name))) ap.push([a.name, b.name, overlap([...words(a.name), ...words(a.name), ...words(a.description)], [...words(b.name), ...words(b.name), ...words(b.description)])])
  for (const [a, b] of assign(ap, ARG_MATCH_THRESHOLD)) m.set(a, b)
  // Still unmatched on both sides: pair in schema order where the types agree.
  const leftG = gArgs.filter(a => !m.has(a.name)), leftP = pArgs.filter(b => ![...m.values()].includes(b.name))
  for (let i = 0; i < Math.min(leftG.length, leftP.length); i++) if (!leftG[i].type || !leftP[i].type || leftG[i].type === leftP[i].type || [leftG[i].type, leftP[i].type].every(t => ['number', 'integer'].includes(t))) m.set(leftG[i].name, leftP[i].name)
  return m
}

/** An argument schema's own fields: an object's properties (`.`) or a list item's (`[].`). */
export function fieldsOf(schema) {
  if (schema?.type === 'object' && schema.properties) return { schema, sep: '.' }
  if (schema?.type === 'array' && schema.items?.type === 'object' && schema.items.properties) return { schema: schema.items, sep: '[].' }
  return null
}

/** Every nested field path of a parameters schema (`items[].quantity`, `range.from`). */
export function nestedPaths(schema, prefix = '', depth = 0) {
  const out = []
  if (depth > 3) return out
  for (const [name, s] of Object.entries(schema?.properties ?? {})) {
    const f = fieldsOf(s)
    if (!f) continue
    for (const [sub, ss] of Object.entries(f.schema.properties)) out.push({ path: `${prefix}${name}${f.sep}${sub}`, description: ss?.description ?? '', type: ss?.type })
    out.push(...nestedPaths(f.schema, `${prefix}${name}${f.sep}`, depth + 1))
  }
  return out
}

export const TOOL_MATCH_THRESHOLD = 0.2
export const ARG_MATCH_THRESHOLD = 0.3

/**
 * pred: definitions as dsh registers them ({name, description, parameters}); gt: the
 * reference tools ({name, description, parameters}). Returns the maps and schema F1s.
 */
export function mapSchema(pred, gt) {
  const toolMap = new Map() // gt name -> pred name
  const byNorm = new Map(pred.map(p => [normName(p.name), p.name]))
  for (const g of gt) { const p = byNorm.get(normName(g.name)); if (p && ![...toolMap.values()].includes(p)) toolMap.set(g.name, p) }
  const restG = gt.filter(g => !toolMap.has(g.name)), restP = pred.filter(p => ![...toolMap.values()].includes(p.name))
  const pairs = []
  for (const g of restG) for (const p of restP) pairs.push([g.name, p.name, overlap(toolWords(g.name, g.description, g.parameters), toolWords(p.name, p.description, p.parameters))])
  for (const [g, p] of assign(pairs, TOOL_MATCH_THRESHOLD)) toolMap.set(g, p)

  const argMap = {} // gt tool -> { gt arg -> pred arg }
  let argTp = 0, argPred = 0, argGt = 0
  for (const g of gt) {
    const gArgs = props(g.parameters)
    argGt += gArgs.length
    const pName = toolMap.get(g.name)
    if (!pName) continue
    const pArgs = props(pred.find(p => p.name === pName)?.parameters)
    argPred += pArgs.length
    const m = matchArgs(gArgs, pArgs)
    argTp += m.size
    // Fields inside matched object or list-of-object arguments, mapped the same way and kept
    // under paths (`items[].quantity`); argF1 counts top-level arguments only.
    const nested = new Map()
    const descend = (gs, ps, gPrefix, pPrefix, depth) => {
      if (depth > 3) return
      for (const [ga, pa] of matchArgs(props(gs), props(ps))) {
        const gc = fieldsOf(gs.properties[ga]), pc = fieldsOf(ps.properties[pa])
        if (!gc || !pc) continue
        const gp = `${gPrefix}${ga}${gc.sep}`, pp = `${pPrefix}${pa}${pc.sep}`
        for (const [a, b] of matchArgs(props(gc.schema), props(pc.schema))) nested.set(gp + a, pp + b)
        descend(gc.schema, pc.schema, gp, pp, depth + 1)
      }
    }
    descend(g.parameters ?? {}, pred.find(p => p.name === pName)?.parameters ?? {}, '', '', 0)
    argMap[g.name] = { ...Object.fromEntries(m), ...Object.fromEntries(nested) }
  }
  const f1 = (tp, np, ng) => (np + ng ? (2 * tp) / (np + ng) : 1)
  return {
    toolMap: Object.fromEntries(toolMap),
    argMap,
    toolF1: +f1(toolMap.size, pred.length, gt.length).toFixed(3),
    argF1: +f1(argTp, argPred, argGt).toFixed(3),
    unmatchedPred: pred.map(p => p.name).filter(n => ![...toolMap.values()].includes(n)),
  }
}

/** The calls to make for each reference test, renamed onto the agent's tools (aligned with tests). */
export function mappedCalls(tests, mapping) {
  return tests.map(t => {
    const p = mapping.toolMap[t.tool]
    if (!p) return { tool: `__unmapped__${t.tool}`, arguments: {} }
    const am = mapping.argMap[t.tool] ?? {}, inv = new Set(mapping.argInvert?.[t.tool] ?? [])
    // An inverted boolean (exclude_x mapped onto the agent's include_x) is passed negated.
    return { tool: p, arguments: Object.fromEntries(Object.entries(t.arguments ?? {}).filter(([k]) => am[k]).map(([k, v]) => [am[k], inv.has(k) && typeof v === 'boolean' ? !v : renameNested(v, k, am)])) }
  })
}

/**
 * Rename the fields inside an argument value by the mapping's nested paths (`items[].quantity`
 * -> `items[].units`). A field with no path of its own keeps its name; a value with no nested
 * paths under it passes unchanged.
 */
function renameNested(v, path, am) {
  const under = Object.keys(am).filter(k => k.startsWith(`${path}.`) || k.startsWith(`${path}[].`))
  if (!under.length) return v
  if (Array.isArray(v)) return v.map(x => renameNested(x, `${path}[]`, am))
  if (!v || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v).map(([f, x]) => {
    const to = am[`${path}.${f}`]
    return [to ? to.slice(to.lastIndexOf('.') + 1) : f, renameNested(x, `${path}.${f}`, am)]
  }))
}
