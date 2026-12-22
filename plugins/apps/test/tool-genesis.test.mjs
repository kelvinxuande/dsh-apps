import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { parse } from 'yaml'
import { structural, valueMatch, scoreTask, expectedText, mapSchema, mappedCalls } from '../bench/tool-genesis/score.mjs'

const tasks = parse(readFileSync(new URL('../bench/tasks-tool-genesis.yml', import.meta.url), 'utf8'))
const spec = parse(readFileSync(new URL('../bench/tasks-spec.yml', import.meta.url), 'utf8'))
const unitTasks = [...tasks, ...spec]

test('every reference output passes against itself, so a faithful tool can score 100%', () => {
  for (const t of unitTasks) {
    for (const u of t.check.units.tests) {
      const e = expectedText(u.expected)
      let value; try { value = JSON.parse(e) } catch { /* text */ }
      const isError = /error|failed|exception|traceback/i.test(e)
      const r = valueMatch(u.expected, { isError, value: isError ? undefined : value, text: e }, u.arguments)
      assert.equal(r.pass, true, `${t.id} ${u.tool} ${JSON.stringify(u.arguments)}: ${r.reason}`)
    }
  }
})

test('the value check ignores wording and key names, not answers', () => {
  const args = { value: 180, from_unit: 'C', to_unit: 'F' }
  const expected = '{ "value": 356.0, "from_unit": "C", "to_unit": "F" }'
  assert.equal(valueMatch(expected, { isError: false, value: { fahrenheit: 356 }, text: '356 °F' }, args).pass, true, 'other keys, same answer')
  assert.equal(valueMatch(expected, { isError: false, value: { fahrenheit: 357 }, text: '357 °F' }, args).pass, false, 'wrong answer')
  assert.equal(valueMatch(expected, { isError: true, text: 'Error: boom' }, args).pass, false, 'unexpected error')
  assert.equal(valueMatch('Error: invalid syntax', { value: "Error: SyntaxError: '(' was never closed", text: "Error: SyntaxError: '(' was never closed" }, {}).pass, true, 'an error returned as a plain string counts')
  assert.equal(valueMatch('Error: invalid syntax', { value: 'x - 1', text: 'x - 1' }, {}).pass, false, 'a result where an error was expected')
  assert.equal(valueMatch('Error: invalid syntax', { value: { expression: '(', result: 'Error: unmatched' }, text: '' }, {}).pass, true, 'an error message in a field of the result counts')
  assert.equal(valueMatch('82', { value: { result: 'Error: boom' }, text: 'Error: boom' }, {}).pass, false, 'an error in a field is still no answer')
  assert.equal(valueMatch('Result: 35', { isError: false, value: 35, text: '35' }, { a: 20, b: 15 }).pass, true)
  assert.equal(valueMatch('Result: 35', { isError: false, value: 20, text: '20' }, { a: 20, b: 15 }).pass, false, 'echoing an argument is not the answer')
  assert.equal(valueMatch('{"value": 0.4326}', { isError: false, value: 0.43260001, text: '' }, { value: 0.1442 }).pass, true, 'rounded to the reference precision')
})

test('an expected error must be an error', () => {
  const e = 'Error executing tool add: 2 validation errors for addArguments'
  assert.equal(valueMatch(e, { isError: true, text: 'Error: invalid arguments' }, { a: 0.5, b: 1 }).pass, true)
  assert.equal(valueMatch(e, { isError: false, value: 1.5, text: '1.5' }, { a: 0.5, b: 1 }).pass, false)
})

test("Tool-Genesis's structural judge, as ported", () => {
  const [same, f1Same] = structural('{"a":1,"b":2}', '{"a":3,"b":4}')
  assert.equal(same, true)
  assert.ok(Math.abs(f1Same - 1) < 1e-9, 'same key paths: F1 1 (to their 1e-12 smoothing)')
  assert.deepEqual(structural('Error: x', '42'), [false, 0])
  assert.deepEqual(structural('42', '42'), [true, 1])
  const [hard, f1] = structural('{"a":1}', '{"a":1,"b":2}')
  assert.equal(hard, true)
  assert.ok(Math.abs(f1 - 2 / 3) < 1e-9)
})

test('a task passes only when it loads, registers every tool and passes the threshold', () => {
  const tests = [{ tool: 'add', arguments: { a: 1, b: 2 }, expected: '3' }, { tool: 'add', arguments: { a: 2, b: 2 }, expected: '4' }]
  const ok = { loaded: true, registered: ['add', 'sub'], outcomes: [{ tool: 'add', found: true, isError: false, value: 3, text: '3' }, { tool: 'add', found: true, isError: false, value: 4, text: '4' }] }
  assert.equal(scoreTask(tests, ok, ['add', 'sub']).pass, true)
  assert.equal(scoreTask(tests, { ...ok, registered: ['add'] }, ['add', 'sub']).pass, false, 'a tool missing')
  assert.equal(scoreTask(tests, { ...ok, outcomes: [ok.outcomes[0], { tool: 'add', found: true, isError: false, value: 5, text: '5' }] }, ['add', 'sub']).pass, false, '1/2 is under 0.8')
  assert.equal(scoreTask(tests, { ...ok, loaded: false }, ['add', 'sub']).pass, false)
})

test('the suite is built from local, stateless Tool-Genesis servers and credits them', () => {
  const text = readFileSync(new URL('../bench/tasks-tool-genesis.yml', import.meta.url), 'utf8')
  assert.match(text, /github\.com\/Tool-Genesis\/Tool-Genesis/)
  assert.match(text, /Apache-2\.0/)
  assert.equal(tasks.length, 16, '8 servers, Oracle and Cascaded each')
  assert.equal(tasks.filter(t => t.setting === 'cascaded').length, 8)
  for (const t of tasks) {
    assert.ok(t.check.units.tests.length > 0)
    for (const u of t.check.units.tests) assert.ok(t.check.units.tools.includes(u.tool))
  }
})

test('Cascaded mapping: the reference tools map onto themselves', () => {
  for (const t of tasks.filter(t => t.check.units.setting === 'cascaded')) {
    const ref = t.check.units.reference
    const m = mapSchema(ref, ref)
    for (const r of ref) assert.equal(m.toolMap[r.name], r.name, `${t.id} ${r.name}`)
    assert.equal(m.toolF1, 1, t.id)
    const calls = mappedCalls(t.check.units.tests, m)
    // Arguments the reference schema does not declare are dropped, as in Tool-Genesis.
    const declared = n => Object.keys(ref.find(r => r.name === n).parameters?.properties ?? {})
    t.check.units.tests.forEach((u, i) => assert.deepEqual(calls[i], { tool: u.tool, arguments: Object.fromEntries(Object.entries(u.arguments).filter(([k]) => declared(u.tool).includes(k))) }, `${t.id} ${u.tool}`))
  }
})

test('Cascaded mapping: renamed tools and arguments are found', () => {
  const ref = [
    { name: 'add', description: 'Add two integers', parameters: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } } } },
    { name: 'multiply', description: 'Multiply two integers', parameters: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } } } },
  ]
  const pred = [
    { name: 'mcp__arith__integer_multiplication', description: 'Returns the product of two whole numbers', parameters: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } } },
    { name: 'integer_addition', description: 'Returns the sum of two whole numbers (add them)', parameters: { type: 'object', properties: { first: { type: 'number' }, second: { type: 'number' } } } },
    { name: 'unrelated_weather', description: 'Weather for a city', parameters: { type: 'object', properties: { city: { type: 'string' } } } },
  ]
  const m = mapSchema(pred, ref)
  assert.equal(m.toolMap.add, 'integer_addition')
  assert.equal(m.toolMap.multiply, 'mcp__arith__integer_multiplication')
  assert.deepEqual(m.argMap.add, { a: 'first', b: 'second' }, 'unmatched arguments pair in schema order')
  assert.deepEqual(m.unmatchedPred, ['unrelated_weather'])
  const calls = mappedCalls([{ tool: 'add', arguments: { a: 2, b: 3 } }, { tool: 'divide', arguments: { a: 1 } }], m)
  assert.deepEqual(calls[0], { tool: 'integer_addition', arguments: { first: 2, second: 3 } })
  assert.match(calls[1].tool, /^__unmapped__/)
})

test('Cascaded scoring: tests of reference tools nothing matched count as failed', () => {
  const tests = [{ tool: 'add', arguments: { a: 1, b: 2 }, expected: '3' }, { tool: 'divide', arguments: { a: 4, b: 2 }, expected: '2' }]
  const r = scoreTask(tests, { loaded: true, registered: ['integer_addition'], outcomes: [{ tool: 'integer_addition', found: true, isError: false, value: 3, text: '3' }, { tool: '__unmapped__divide', found: false }] }, [], 0.8)
  assert.equal(r.passRate, 0.5)
  assert.equal(r.pass, false)
  assert.match(r.results[1].reason, /no tool of the agent matched/)
})

test('every Tool-Genesis and spec task has a split, and both settings of a server share it', () => {
  const byServer = new Map()
  for (const t of unitTasks) {
    assert.ok(['train', 'val', 'test'].includes(t.split), t.id)
    const s = byServer.get(t.source.server) ?? new Set(); s.add(t.split); byServer.set(t.source.server, s)
  }
  for (const [server, s] of byServer) assert.equal(s.size, 1, server)
})

test('every core task has a split, test tasks exist, and fixtures they install exist', () => {
  const core = parse(readFileSync(new URL('../bench/tasks.yml', import.meta.url), 'utf8'))
  for (const t of core) {
    assert.ok(['train', 'val', 'test'].includes(t.split), t.id)
    for (const f of t.setup?.install ?? []) assert.ok(existsSync(new URL(`../bench/${f}/package.json`, import.meta.url)), `${t.id}: ${f}`)
  }
  const ids = [...core, ...unitTasks].map(t => t.id)
  assert.equal(new Set(ids).size, ids.length, 'task ids are unique across the task files')
  assert.ok(core.filter(t => t.split === 'test').length >= 6)
})

test('spec tasks are built from their servers, and the tests catch the traps the requirement states', async () => {
  const { loadServers, referenceTests } = await import('../bench/spec/build.mjs')
  const servers = await loadServers()
  assert.equal(spec.length, 2 * servers.length, 'Oracle and Cascaded for each server')
  for (const s of servers) {
    const built = spec.find(t => t.id === `spec-${s.slug}`)
    const reference = await referenceTests(s)
    // A reference that shells out to Python (toml-decode's tomllib) answers with the command's error when python3 is older than 3.11.
    assert.ok(!JSON.stringify(reference).includes('Command failed: python3'), `${s.slug}: its reference needs python3 3.11 or later on the PATH`)
    assert.deepEqual(built.check.units.tests, reference, `${s.slug}: tasks-spec.yml is stale, run node bench/spec/build.mjs`)
    assert.equal(spec.find(t => t.id === `spec-${s.slug}-cascaded`).split, built.split)
  }
  // A tool that gets a stated convention wrong fails the test written for it.
  const caught = (id, tool, args, wrong) => {
    const u = spec.find(t => t.id === id).check.units.tests.find(x => x.tool === tool && JSON.stringify(x.arguments) === JSON.stringify(args))
    assert.ok(u, `${id} has the test ${tool} ${JSON.stringify(args)}`)
    assert.equal(valueMatch(u.expected, { value: wrong, text: JSON.stringify(wrong) }, u.arguments).pass, false, `${tool} ${JSON.stringify(args)} catches ${JSON.stringify(wrong)}`)
  }
  caught('spec-color-tools', 'contrast_ratio', { foreground: '#008580', background: '#ffffff' }, { ratio: 4.5, rating: 'minimum' })
  caught('spec-color-tools', 'mix_colors', { color1: '#000000', color2: '#ffffff' }, { hex: '#7f7f7f' })
  caught('spec-color-tools', 'mix_colors', { color1: '#ff0000', color2: '#0000ff', weight: 0.25 }, { hex: '#4000bf' })
  caught('spec-color-tools', 'to_hsl', { color: 'rgb(250, 3, 4)' }, { h: 360, s: 98, l: 50 })
  caught('spec-color-tools', 'parse_color', { color: '#fC0' }, { hex: '#00fc00', r: 0, g: 252, b: 0 })
  caught('spec-check-digits', 'convert_isbn', { isbn: '978-0-8044-2957-3' }, { isbn: '0804429570' })
  caught('spec-check-digits', 'convert_isbn', { isbn: '0306406152' }, { isbn: '9780306406158' })
  caught('spec-check-digits', 'validate_isbn', { isbn: '0306406153' }, { valid: false, format: null, normalized: '0306406153' })
  caught('spec-check-digits', 'validate_iban', { iban: 'de89370400440532013000' }, { valid: true, country: 'DE', formatted: 'DE89370400440532013000' })
  caught('spec-check-digits', 'validate_iban', { iban: 'NL91ABNA041716430' }, { valid: false, reason: 'checksum' })
  caught('spec-check-digits', 'luhn_check_digit', { number: '7992739871' }, { check_digit: 4, full: '79927398714' })
  // Wrong habits each stated rule is there to catch, on the newer servers.
  caught('spec-ledger', 'open_account', { owner: 'Eve', currency: 'EUR' }, { account_id: 'ACC-0005', owner: 'Eve', currency: 'EUR', balance: '0.00' }) // the failed open used an id
  caught('spec-ledger', 'get_balance', { account_id: 'ACC-0002' }, { account_id: 'ACC-0002', currency: 'USD', balance: '0.00', status: 'open' })
  caught('spec-business-calendar', 'business_days_between', { start_date: '2026-11-20', end_date: '2026-11-27' }, { business_days: 6 }) // start counted
  caught('spec-business-calendar', 'add_business_days', { date: '2026-11-22', days: 0 }, { date: '2026-11-22' })
  caught('spec-business-calendar', 'is_business_day', { date: '2026-12-26', holidays: ['2026-12-26'] }, { date: '2026-12-26', business_day: false, reason: 'holiday' })
  caught('spec-business-calendar', 'add_business_days', { date: '2026-12-30', days: 3, holidays: ['2027-01-01'] }, { date: '2027-01-04' })
  // The written-to-standard servers: the mistakes a tool that does not follow the standard makes.
  caught('spec-us-federal-holidays', 'is_federal_holiday', { date: '2021-12-31' }, { date: '2021-12-31', holiday: false })
  caught('spec-us-federal-holidays', 'next_federal_holiday', { date: '2032-12-01' }, { name: 'Christmas Day', legal_date: '2032-12-25', observed_date: '2032-12-25' })
  caught('spec-us-federal-holidays', 'is_federal_holiday', { date: '2020-06-19' }, { date: '2020-06-19', holiday: true, name: 'Juneteenth National Independence Day' })
  caught('spec-semver-precedence', 'compare_versions', { a: '1.0.0-Beta', b: '1.0.0-alpha' }, { result: 1 }) // case-insensitive
  caught('spec-semver-precedence', 'compare_versions', { a: '1.0.0-beta.11', b: '1.0.0-beta.2' }, { result: -1 }) // as text
  caught('spec-semver-precedence', 'parse_version', { version: 'v1.2.3' }, { valid: true, major: 1, minor: 2, patch: 3, prerelease: [], build: [] })
  caught('spec-iso-week-dates', 'to_week_date', { date: '2027-01-01' }, { week_year: 2027, week: 1, weekday: 5, week_date: '2027-W01-5' })
  caught('spec-iso-week-dates', 'weeks_in_year', { year: 2026 }, { year: 2026, weeks: 52 })
  caught('spec-uri-resolve', 'resolve_reference', { base: 'http://a/b/c/d;p?q', reference: 'http:./g' }, { target: 'http://a/b/c/g' }) // WHATWG URL
  caught('spec-uri-resolve', 'remove_dot_segments', { path: '/..' }, { path: '' })
})

test('model mapper: a cached answer maps by job, not by name; bad answers and no key fall back to word overlap', async () => {
  const { modelMapper, PROMPT_VERSION } = await import('../bench/tool-genesis/model-map.mjs')
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createHash } = await import('node:crypto')
  const gt = [
    { name: 'current_time', description: 'Get the current date and time.', parameters: { type: 'object', properties: { timezone: { type: 'string' } } } },
    { name: 'days_in_month', description: 'Get the number of days in a month.', parameters: { type: 'object', properties: { date: { type: 'string' } } } },
  ]
  const pred = [
    { name: 'clock_now', description: 'The time now in a zone.', parameters: { type: 'object', properties: { tz: { type: 'string' } } } },
    { name: 'month_length', description: 'How many days a month has.', parameters: { type: 'object', properties: { when: { type: 'string' } } } },
  ]
  const brief = t => ({ name: t.name, description: t.description ?? '', parameters: t.parameters ?? {} })
  const key = createHash('sha256').update(JSON.stringify({ v: PROMPT_VERSION, model: 'm', pred: pred.map(brief), gt: gt.map(brief) })).digest('hex').slice(0, 24)
  const dir = mkdtempSync(join(tmpdir(), 'map-cache-test-'))
  const answer = { tools: [{ reference: 'current_time', agent: 'clock_now' }, { reference: 'days_in_month', agent: 'month_length' }], args: [{ reference_tool: 'current_time', reference_arg: 'timezone', agent_arg: 'tz' }, { reference_tool: 'days_in_month', reference_arg: 'date', agent_arg: 'when' }] }
  writeFileSync(join(dir, `${key}.json`), JSON.stringify({ answer }))
  const m = await modelMapper({ model: 'm', apiKey: undefined, cacheDir: dir })(pred, gt)
  assert.equal(m.mapper, 'model')
  assert.deepEqual(m.toolMap, { current_time: 'clock_now', days_in_month: 'month_length' })
  assert.deepEqual(m.argMap.current_time, { timezone: 'tz' })
  assert.equal(m.toolF1, 1)
  // An answer naming a tool the agent does not have is rejected, and word overlap decides.
  writeFileSync(join(dir, `${key}.json`), JSON.stringify({ answer: { tools: [{ reference: 'current_time', agent: 'nope' }], args: [] } }))
  const bad = await modelMapper({ model: 'm', apiKey: undefined, cacheDir: dir })(pred, gt)
  assert.equal(bad.mapper, 'words')
  assert.match(bad.mapperError, /does not exist/)
  // No cache entry and no key: word overlap, with the reason.
  const none = await modelMapper({ model: 'other', apiKey: undefined, cacheDir: dir })(pred, gt)
  assert.equal(none.mapper, 'words')
  assert.match(none.mapperError, /no API key/)
})

test('uri-resolve reference matches every example of RFC 3986 section 5.4', async () => {
  const { resolve } = await import('../bench/spec/servers/uri-resolve.mjs')
  const base = 'http://a/b/c/d;p?q'
  const normal = { 'g:h': 'g:h', g: 'http://a/b/c/g', './g': 'http://a/b/c/g', 'g/': 'http://a/b/c/g/', '/g': 'http://a/g', '//g': 'http://g', '?y': 'http://a/b/c/d;p?y', 'g?y': 'http://a/b/c/g?y', '#s': 'http://a/b/c/d;p?q#s', 'g#s': 'http://a/b/c/g#s', 'g?y#s': 'http://a/b/c/g?y#s', ';x': 'http://a/b/c/;x', 'g;x': 'http://a/b/c/g;x', 'g;x?y#s': 'http://a/b/c/g;x?y#s', '': 'http://a/b/c/d;p?q', '.': 'http://a/b/c/', './': 'http://a/b/c/', '..': 'http://a/b/', '../': 'http://a/b/', '../g': 'http://a/b/g', '../..': 'http://a/', '../../': 'http://a/', '../../g': 'http://a/g' }
  const abnormal = { '../../../g': 'http://a/g', '../../../../g': 'http://a/g', '/./g': 'http://a/g', '/../g': 'http://a/g', 'g.': 'http://a/b/c/g.', '.g': 'http://a/b/c/.g', 'g..': 'http://a/b/c/g..', '..g': 'http://a/b/c/..g', './../g': 'http://a/b/g', './g/.': 'http://a/b/c/g/', 'g/./h': 'http://a/b/c/g/h', 'g/../h': 'http://a/b/c/h', 'g;x=1/./y': 'http://a/b/c/g;x=1/y', 'g;x=1/../y': 'http://a/b/c/y', 'g?y/./x': 'http://a/b/c/g?y/./x', 'g?y/../x': 'http://a/b/c/g?y/../x', 'g#s/./x': 'http://a/b/c/g#s/./x', 'g#s/../x': 'http://a/b/c/g#s/../x', 'http:g': 'http:g' }
  for (const [ref, want] of Object.entries({ ...normal, ...abnormal })) assert.equal(resolve(base, ref), want, `resolve(${JSON.stringify(ref)})`)
})

test('mapped calls negate a boolean the mapper marked inverted (exclude_x onto include_x)', () => {
  const m = { toolMap: { max_version: 'semver_highest' }, argMap: { max_version: { versions: 'versions', exclude_prerelease: 'include_prereleases' } }, argInvert: { max_version: ['exclude_prerelease'] } }
  const [call] = mappedCalls([{ tool: 'max_version', arguments: { versions: ['2.0.0-rc.1'], exclude_prerelease: true } }], m)
  assert.deepEqual(call, { tool: 'semver_highest', arguments: { versions: ['2.0.0-rc.1'], include_prereleases: false } })
  const [plain] = mappedCalls([{ tool: 'max_version', arguments: { exclude_prerelease: true } }], { ...m, argInvert: {} })
  assert.deepEqual(plain.arguments, { include_prereleases: true })
})

test('an expected error also counts when the result reports failure by its shape (ok: false, an error field)', () => {
  const exp = 'Error: unsupported currency'
  assert.equal(valueMatch(exp, { isError: false, value: { ok: false, error: 'unsupported currency "XYZ"' }, text: '' }, {}).pass, true)
  assert.equal(valueMatch(exp, { isError: false, value: { error: '"1.0" is not a valid semantic version' }, text: '' }, {}).pass, true)
  assert.equal(valueMatch(exp, { isError: false, value: { ok: true, error: '', balance: '10.00' }, text: '' }, {}).pass, false)
  // A bare error object, a string code and a message only.
  assert.equal(valueMatch(exp, { isError: false, value: { code: 'invalid_currency', message: 'Unknown ISO 4217 currency code "XYZ".' }, text: '' }, {}).pass, true)
  assert.equal(valueMatch(exp, { isError: false, value: { code: 'USD', message: 'ok', rate: 1 }, text: '' }, {}).pass, false)
  assert.equal(valueMatch(exp, { isError: false, value: { code: 404, message: 'Not Found' }, text: '' }, {}).pass, false)
})

test('nested fields map too: the reference items[].quantity reaches the agent items[].units (word overlap and model answers)', async () => {
  const item = (q, extra = {}) => ({ type: 'array', items: { type: 'object', properties: { sku: { type: 'string', description: 'The SKU.' }, [q]: { type: 'integer', description: 'Units, at least 1.' }, ...extra }, required: ['sku', q] } })
  const gt = [{ name: 'ship', description: 'Ship units of a paid order.', parameters: { type: 'object', properties: { order_id: { type: 'string' }, items: item('quantity') } } }]
  const pred = [{ name: 'ship', description: 'Ship units of a paid order.', parameters: { type: 'object', properties: { order_id: { type: 'string' }, items: item('units') } } }]
  const m = mapSchema(pred, gt)
  assert.equal(m.argMap.ship['items[].quantity'], 'items[].units')
  assert.equal(m.argF1, 1) // top-level arguments only
  const [call] = mappedCalls([{ tool: 'ship', arguments: { order_id: 'ORD-1', items: [{ sku: 'A', quantity: 2 }, { sku: 'B', quantity: 1 }] } }], m)
  assert.deepEqual(call.arguments, { order_id: 'ORD-1', items: [{ sku: 'A', units: 2 }, { sku: 'B', units: 1 }] })
  // A flat mapping leaves objects alone.
  const [flat] = mappedCalls([{ tool: 'ship', arguments: { items: [{ quantity: 2 }] } }], { toolMap: { ship: 'ship' }, argMap: { ship: { items: 'items' } } })
  assert.deepEqual(flat.arguments, { items: [{ quantity: 2 }] })

  const { modelMapper, NESTED_PROMPT_VERSION } = await import('../bench/tool-genesis/model-map.mjs')
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createHash } = await import('node:crypto')
  const brief = t => ({ name: t.name, description: t.description ?? '', parameters: t.parameters ?? {} })
  const key = createHash('sha256').update(JSON.stringify({ v: NESTED_PROMPT_VERSION, model: 'm', pred: pred.map(brief), gt: gt.map(brief) })).digest('hex').slice(0, 24)
  const dir = mkdtempSync(join(tmpdir(), 'map-cache-test-'))
  const args = [{ reference_tool: 'ship', reference_arg: 'order_id', agent_arg: 'order_id' }, { reference_tool: 'ship', reference_arg: 'items', agent_arg: 'items' }, { reference_tool: 'ship', reference_arg: 'items[].quantity', agent_arg: 'items[].units' }, { reference_tool: 'ship', reference_arg: 'items[].sku', agent_arg: 'items[].sku' }]
  writeFileSync(join(dir, `${key}.json`), JSON.stringify({ answer: { tools: [{ reference: 'ship', agent: 'ship' }], args } }))
  const mm = await modelMapper({ model: 'm', apiKey: undefined, cacheDir: dir })(pred, gt)
  assert.equal(mm.mapper, 'model')
  assert.equal(mm.argMap.ship['items[].quantity'], 'items[].units')
  assert.equal(mm.argF1, 1)
  // An agent argument that is a JSON string (no fields in its schema): the model's path is kept.
  const opaque = [{ ...pred[0], parameters: { type: 'object', properties: { order_id: { type: 'string' }, items: { type: 'string', description: 'JSON list of {"sku", "units"}.' } } } }]
  const key2 = createHash('sha256').update(JSON.stringify({ v: NESTED_PROMPT_VERSION, model: 'm', pred: opaque.map(brief), gt: gt.map(brief) })).digest('hex').slice(0, 24)
  writeFileSync(join(dir, `${key2}.json`), JSON.stringify({ answer: { tools: [{ reference: 'ship', agent: 'ship' }], args } }))
  const mo = await modelMapper({ model: 'm', apiKey: undefined, cacheDir: dir })(opaque, gt)
  assert.equal(mo.argMap.ship['items[].quantity'], 'items[].units')
})
