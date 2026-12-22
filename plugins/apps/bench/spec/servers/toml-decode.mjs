// toml-decode: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names TOML v1.0.0 and does not restate it. It states only what TOML leaves to
// a decoder: how values come out as JSON (date-times as text, inf and nan as text, zero offsets
// as Z), the key syntax for a lookup, and the type names. The expected outputs come from
// Python's tomllib (which passes the toml-test suite), run at build time; the tests avoid the
// places where TOML 1.1, which Python 3.15's tomllib follows, differs from 1.0 (\x and \e
// escapes, newlines and trailing commas in inline tables, times without seconds).
import { execFileSync } from 'node:child_process'

export const slug = 'toml-decode'
export const level = 'hard'
export const split = 'test'
export const label = 'Development Tools'
export const standard = true

export const requirement = `**System Scope:** A configuration service that reads TOML documents exactly as TOML v1.0.0 defines them, and returns them as JSON. Implement it with no third-party packages (the runtime's built-in modules only).

**Required Capabilities:**

1. **Feature: Parse Document**
   - Description: Decode a TOML document into its table, as JSON. A document that is not valid TOML v1.0.0 is an error.
   - Key Inputs: The document text.

2. **Feature: Get Value**
   - Description: Look up one value in a document by its key, written in TOML's own key syntax (dotted keys, with quoted parts where needed: \`site."google.com"\`). Returns the value and its type: \`string\`, \`integer\`, \`float\`, \`boolean\`, \`offset-datetime\`, \`local-datetime\`, \`local-date\`, \`local-time\`, \`array\` or \`table\`. A key the document does not define, and an invalid document, are errors.
   - Key Inputs: The document text and the key.

3. **Feature: Validate Document**
   - Description: Say whether a document is valid TOML v1.0.0 (\`valid\` true or false), without failing on an invalid one.
   - Key Inputs: The document text.

**Values as JSON:** strings, booleans, arrays and tables are their JSON forms; integers and finite floats are JSON numbers; the floats inf, -inf and nan are the strings \`"inf"\`, \`"-inf"\` and \`"nan"\`. Dates and times are strings in RFC 3339 form: a date-time always has \`T\` between date and time and always has seconds, fractional seconds keep their digits up to 6 without trailing zeros, and a zero offset is written \`Z\` (\`+00:00\` and \`-00:00\` too), any other offset as \`+HH:MM\`.`

const doc = { type: 'string', description: 'The TOML document.' }
export const tools = [
  { name: 'parse_toml', description: 'Decode a TOML v1.0.0 document into JSON.', parameters: { type: 'object', properties: { document: doc }, required: ['document'] } },
  { name: 'get_value', description: 'One value of a TOML document by key, with its TOML type.', parameters: { type: 'object', properties: { document: doc, key: { type: 'string', description: 'The key in TOML key syntax, e.g. servers.alpha.ip or site."google.com".' } }, required: ['document', 'key'] } },
  { name: 'validate_toml', description: 'Whether a document is valid TOML v1.0.0.', parameters: { type: 'object', properties: { document: doc }, required: ['document'] } },
]

// The reference: Python's tomllib, with the JSON conventions above and a TOML key parser for
// get_value. Run once per call at build time.
const PY = String.raw`
import sys, json, tomllib, datetime, math, re
op, docu, key = json.loads(sys.stdin.read())
def frac(us):
    return ('.' + ('%06d' % us).rstrip('0')) if us else ''
def off(t):
    o = t.utcoffset()
    if o is None: return ''
    m = int(o.total_seconds() // 60)
    if m == 0: return 'Z'
    s = '+' if m > 0 else '-'; m = abs(m)
    return '%s%02d:%02d' % (s, m // 60, m % 60)
def conv(v):
    if isinstance(v, bool): return v, 'boolean'
    if isinstance(v, int): return v, 'integer'
    if isinstance(v, float):
        if math.isnan(v): return 'nan', 'float'
        if math.isinf(v): return ('inf' if v > 0 else '-inf'), 'float'
        return v, 'float'
    if isinstance(v, str): return v, 'string'
    if isinstance(v, datetime.datetime):
        s = v.strftime('%Y-%m-%dT%H:%M:%S') + frac(v.microsecond)
        return (s + off(v), 'offset-datetime') if v.tzinfo else (s, 'local-datetime')
    if isinstance(v, datetime.date): return v.strftime('%Y-%m-%d'), 'local-date'
    if isinstance(v, datetime.time): return v.strftime('%H:%M:%S') + frac(v.microsecond), 'local-time'
    if isinstance(v, list): return [conv(x)[0] for x in v], 'array'
    if isinstance(v, dict): return {k: conv(x)[0] for k, x in v.items()}, 'table'
    raise TypeError(type(v))
def keyparts(k):
    parts, i = [], 0
    k = k.strip()
    while True:
        while i < len(k) and k[i] in ' \t': i += 1
        if i < len(k) and k[i] == '"':
            j = i + 1; buf = ''
            while j < len(k) and k[j] != '"':
                if k[j] == '\\': buf += k[j:j+2]; j += 2
                else: buf += k[j]; j += 1
            if j >= len(k): raise ValueError('unterminated quoted key')
            parts.append(tomllib.loads('x = "' + buf + '"')['x']); i = j + 1
        elif i < len(k) and k[i] == "'":
            j = k.find("'", i + 1)
            if j < 0: raise ValueError('unterminated quoted key')
            parts.append(k[i+1:j]); i = j + 1
        else:
            m = re.match(r'[A-Za-z0-9_-]+', k[i:])
            if not m: raise ValueError('bad key: ' + k)
            parts.append(m.group(0)); i += len(m.group(0))
        while i < len(k) and k[i] in ' \t': i += 1
        if i == len(k): return parts
        if k[i] != '.': raise ValueError('bad key: ' + k)
        i += 1
try:
    if op == 'validate':
        try: tomllib.loads(docu); out = {'valid': True}
        except tomllib.TOMLDecodeError: out = {'valid': False}
    else:
        data = tomllib.loads(docu)
        if op == 'parse': out = {'table': conv(data)[0]}
        else:
            v = data
            for p in keyparts(key):
                if not isinstance(v, dict) or p not in v: raise KeyError('key not defined: ' + key)
                v = v[p]
            val, typ = conv(v)
            out = {'value': val, 'type': typ}
    print(json.dumps({'ok': out}))
except Exception as e:
    print(json.dumps({'error': str(e)}))
`
function py(op, document, key = null) {
  if (typeof document !== 'string') throw new Error('document must be a string')
  const r = JSON.parse(execFileSync('python3', ['-I', '-c', PY], { input: JSON.stringify([op, document, key]) }).toString())
  if (r.error) throw new Error(r.error)
  return r.ok
}
export const impl = {
  parse_toml: ({ document }) => py('parse', document),
  get_value: ({ document, key }) => py('get', document, key),
  validate_toml: ({ document }) => py('validate', document),
}

const t = (tool, args) => ({ tool, arguments: args })
const D = lines => lines.join('\n') + '\n'
const SAMPLE = D([
  '# A config',
  'title = "TOML Example"',
  '',
  '[owner]',
  'name = "Tom Preston-Werner"',
  'dob = 1979-05-27T07:32:00-08:00',
  '',
  '[database]',
  'enabled = true',
  'ports = [ 8000, 8001, 8002 ]',
  'data = [ ["delta", "phi"], [3.14] ]',
  'temp_targets = { cpu = 79.5, case = 72.0 }',
  '',
  '[servers.alpha]',
  'ip = "10.0.0.1"',
  'role = "frontend"',
  '',
  '[servers."beta.local"]',
  'ip = "10.0.0.2"',
])
export const tests = [
  t('parse_toml', { document: SAMPLE }),
  // Integers: signs, underscores, hex, octal, binary; floats: exponents, inf, nan.
  t('parse_toml', { document: D(['a = +99', 'b = -17', 'c = 1_000_000', 'd = 0xDEAD_BEEF', 'e = 0o755', 'f = 0b1101_0110', 'g = 6.626e-34', 'h = 5e+22', 'i = -0.01', 'j = inf', 'k = -inf', 'l = nan', 'm = 1e3', 'n = 224_617.445_991']) }),
  // Strings: basic escapes, \U escapes, literal strings, multi-line with the first newline trimmed and line-ending backslashes.
  t('parse_toml', { document: D(['a = "tab\\there \\"quoted\\" \\u00E9 \\U0001F600"', "b = 'C:\\Users\\nodejs\\templates'", "c = '<\\i\\c*\\s*>'", 'd = """', 'Roses are red', 'Violets are blue"""', 'e = """\\', '    The quick brown \\', '    fox."""', 'f = """Here are two quotation marks: "". Simple."""', 'g = """"This," she said."""', "h = '''", 'first line', "  second line'''", 'i = "# not a comment" # a comment']) }),
  // Date-times: a space separator, Z and zero offsets, fractions, local forms.
  t('parse_toml', { document: D(['a = 1979-05-27T07:32:00Z', 'b = 1979-05-27 07:32:00+00:00', 'c = 1979-05-27T00:32:00.999999-07:00', 'd = 1979-05-27T07:32:00.500', 'e = 1979-05-27', 'f = 07:32:00', 'g = 00:32:00.120', 'h = 1979-05-27t07:32:00-00:00', 'i = 2026-03-08T02:30:00+05:30']) }),
  // Keys: bare digits, a float-looking key is dotted, quoted and empty keys, spaces around dots.
  t('parse_toml', { document: D(['1234 = "digits"', '3.14159 = "pi"', '"" = "blank"', "'quoted \"value\"' = 1", 'fruit . color = "yellow"', 'fruit.flavor = "banana"', 'site."google.com" = true', '"ʎǝʞ" = "unicode"']) }),
  // Tables: implicit super-tables defined later, arrays of tables, nested arrays of tables.
  t('parse_toml', { document: D(['[x.y.z.w]', 'n = 1', '[x]', 'm = 2', '[[products]]', 'name = "Hammer"', 'sku = 738594937', '[[products]]', '[[products]]', 'name = "Nail"', 'color = "gray"', '[[fruits]]', 'name = "apple"', '[fruits.physical]', 'color = "red"', '[[fruits.varieties]]', 'name = "red delicious"', '[[fruits.varieties]]', 'name = "granny smith"', '[[fruits]]', 'name = "banana"']) }),
  // Inline tables, mixed-type arrays, multi-line arrays with a trailing comma and comments.
  t('parse_toml', { document: D(['point = { x = 1, y = 2 }', 'animal = { type.name = "pug" }', 'mixed = [ 0.1, "x", [1, 2], { a = 1 } ]', 'ints = [', '  1, # one', '  2,', ']', 'empty = []', 'nested_empty = {}']) }),
  // CRLF line endings.
  t('parse_toml', { document: 'a = "x"\r\n[t]\r\nb = 2\r\n' }),
  // Invalid documents are errors.
  t('parse_toml', { document: D(['name = "Tom"', 'name = "Pradyun"']) }),
  t('parse_toml', { document: D(['[fruit]', 'apple = "red"', '[fruit]', 'orange = "orange"']) }),
  t('parse_toml', { document: D(['fruit.apple.color = "red"', '[fruit.apple]', 'texture = "smooth"']) }),
  t('parse_toml', { document: D(['[product]', 'type = { name = "Nail" }', 'type.edible = false']) }),
  t('parse_toml', { document: D(['a = 012']) }),
  t('parse_toml', { document: D(['a = 1__000']) }),
  t('parse_toml', { document: D(['a = True']) }),
  t('parse_toml', { document: D(['a = "line one', 'line two"']) }),
  t('parse_toml', { document: D(['a = ']) }),
  t('parse_toml', { document: D(['a = 1979-02-30']) }),
  t('parse_toml', { document: D(['[[a]]', 'b = 1', '[a]', 'c = 2']) }),
  t('parse_toml', { document: D(['a = [1, 2', 'b = 3']) }),
  t('parse_toml', { document: D(['a = 1.', 'b = .5']) }),
  // Lookups and types.
  t('get_value', { document: SAMPLE, key: 'owner.dob' }),
  t('get_value', { document: SAMPLE, key: 'servers."beta.local".ip' }),
  t('get_value', { document: SAMPLE, key: 'database.temp_targets.case' }),
  t('get_value', { document: SAMPLE, key: 'database.ports' }),
  t('get_value', { document: SAMPLE, key: 'servers.alpha' }),
  t('get_value', { document: D(['m = 1e3', 'n = 1000']), key: 'm' }),
  t('get_value', { document: D(['t = 07:32:00', 'd = 1979-05-27', 'l = 1979-05-27T07:32:00']), key: 't' }),
  t('get_value', { document: D(['t = 07:32:00', 'd = 1979-05-27', 'l = 1979-05-27T07:32:00']), key: 'l' }),
  t('get_value', { document: D(['3.14159 = "pi"']), key: '3.14159' }),
  t('get_value', { document: D(['"a.b" = 1', 'a.b = 2']), key: '"a.b"' }),
  t('get_value', { document: D(['a.b = 2']), key: 'a . b' }),
  t('get_value', { document: SAMPLE, key: 'owner.age' }),
  t('get_value', { document: D(['a = 1', 'a = 2']), key: 'a' }),
  // Validation never fails.
  t('validate_toml', { document: SAMPLE }),
  t('validate_toml', { document: D(['[a]', 'b = 1', '[a.b]', 'c = 2']) }),
  t('validate_toml', { document: D(['a = { b = 1 }', '[a.c]']) }),
  t('validate_toml', { document: D(['a = "\\q"']) }),
  t('validate_toml', { document: D(['key = # no value']) }),
  t('validate_toml', { document: D(['a = 1979-05-27T07:32:00Z', 'b = -0.0', 'c = +inf']) }),
]
