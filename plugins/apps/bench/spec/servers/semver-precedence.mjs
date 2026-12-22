// semver-precedence: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names the standard (Semantic Versioning 2.0.0, semver.org) and does not
// restate its grammar or precedence rules; the expected outputs come from the specification.

export const slug = 'semver-precedence'
export const level = 'hard'
export const split = 'train'
export const label = 'Development Tools'
export const standard = true

export const requirement = `**System Scope:** Tools for release engineering that read and order version numbers exactly as the Semantic Versioning 2.0.0 specification (semver.org) defines them. Only that specification applies: no npm-style ranges, no leading \`v\`, no loose parsing.

**Required Capabilities:**

1. **Feature: Parse Version**
   - Description: Whether a string is a valid semantic version, and if it is, its major, minor and patch numbers, its pre-release identifiers and its build metadata identifiers (each a list of strings, empty when absent).
   - Key Inputs: The version string.

2. **Feature: Compare Versions**
   - Description: Compare two versions by semantic-version precedence: -1 when the first has lower precedence, 1 when higher, 0 when equal. An invalid version is an error.
   - Key Inputs: The two version strings.

3. **Feature: Sort Versions**
   - Description: Sort a list of versions from lowest to highest precedence. Versions of equal precedence keep their order from the input. Any invalid version is an error.
   - Key Inputs: The list of version strings.

4. **Feature: Highest Version**
   - Description: The version of highest precedence in a list, optionally leaving out pre-releases (then an error if none is left). When several share the highest precedence, the first of them in the list. Any invalid version is an error.
   - Key Inputs: The list of version strings, and whether to leave out pre-releases (default: keep them).`

const list = { type: 'array', items: { type: 'string' }, description: 'Version strings.' }
export const tools = [
  {
    name: 'parse_version',
    description: 'Whether a string is a valid Semantic Versioning 2.0.0 version, and its parts.',
    parameters: { type: 'object', properties: { version: { type: 'string', description: 'The version string.' } }, required: ['version'] },
  },
  {
    name: 'compare_versions',
    description: 'Compare two versions by precedence: -1, 0 or 1.',
    parameters: { type: 'object', properties: { a: { type: 'string', description: 'The first version.' }, b: { type: 'string', description: 'The second version.' } }, required: ['a', 'b'] },
  },
  {
    name: 'sort_versions',
    description: 'Versions from lowest to highest precedence (stable).',
    parameters: { type: 'object', properties: { versions: list }, required: ['versions'] },
  },
  {
    name: 'max_version',
    description: 'The highest-precedence version, optionally leaving out pre-releases.',
    parameters: { type: 'object', properties: { versions: list, exclude_prerelease: { type: 'boolean', description: 'Leave out pre-releases. Default false.' } }, required: ['versions'] },
  },
]

// The specification's own regular expression (semver.org, "Is there a suggested regular expression").
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/
function parse(v) {
  const m = String(v ?? '').match(SEMVER)
  if (!m) return null
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease: m[4] ? m[4].split('.') : [], build: m[5] ? m[5].split('.') : [] }
}
const must = v => { const p = parse(v); if (!p) throw new Error(`not a semantic version: ${v}`); return p }
const isNum = s => /^\d+$/.test(s)
function cmp(a, b) {
  for (const k of ['major', 'minor', 'patch']) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1
  const x = a.prerelease, y = b.prerelease
  if (!x.length || !y.length) return x.length === y.length ? 0 : x.length ? -1 : 1
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (i >= x.length) return -1
    if (i >= y.length) return 1
    const p = x[i], q = y[i]
    if (p === q) continue
    if (isNum(p) && isNum(q)) return BigInt(p) < BigInt(q) ? -1 : 1
    if (isNum(p)) return -1
    if (isNum(q)) return 1
    return p < q ? -1 : 1 // ASCII order
  }
  return 0
}

export const impl = {
  parse_version: ({ version }) => { const p = parse(version); return p ? { valid: true, ...p } : { valid: false } },
  compare_versions: ({ a, b }) => ({ result: cmp(must(a), must(b)) }),
  sort_versions: ({ versions }) => {
    const rows = (versions ?? []).map((v, i) => ({ v, i, p: must(v) }))
    rows.sort((r, s) => cmp(r.p, s.p) || r.i - s.i)
    return { versions: rows.map(r => r.v) }
  },
  max_version: ({ versions, exclude_prerelease = false }) => {
    const rows = (versions ?? []).map(v => ({ v, p: must(v) })).filter(r => !exclude_prerelease || !r.p.prerelease.length)
    if (!rows.length) throw new Error('no version left')
    let best = rows[0]
    for (const r of rows.slice(1)) if (cmp(r.p, best.p) > 0) best = r
    return { version: best.v }
  },
}

export const tests = [
  { tool: 'parse_version', arguments: { version: '1.2.3-alpha.1+build.5' } },
  { tool: 'parse_version', arguments: { version: '1.0.0-0A.is.legal' } },
  { tool: 'parse_version', arguments: { version: '01.2.3' } },
  { tool: 'parse_version', arguments: { version: 'v1.2.3' } },
  { tool: 'parse_version', arguments: { version: '1.2' } },
  { tool: 'parse_version', arguments: { version: '1.0.0-01' } },
  { tool: 'parse_version', arguments: { version: '1.0.0-alpha..1' } },
  { tool: 'parse_version', arguments: { version: '1.0.0+001' } },
  { tool: 'compare_versions', arguments: { a: '1.0.0-alpha', b: '1.0.0' } },
  { tool: 'compare_versions', arguments: { a: '1.0.0-beta.11', b: '1.0.0-beta.2' } },
  { tool: 'compare_versions', arguments: { a: '1.0.0-alpha.beta', b: '1.0.0-alpha.1' } },
  { tool: 'compare_versions', arguments: { a: '1.0.0+build.1', b: '1.0.0+build.2' } },
  { tool: 'compare_versions', arguments: { a: '1.0.0-Beta', b: '1.0.0-alpha' } },
  { tool: 'compare_versions', arguments: { a: '2.0.0', b: '10.0.0' } },
  { tool: 'compare_versions', arguments: { a: '1.0', b: '1.0.0' } },
  { tool: 'sort_versions', arguments: { versions: ['1.0.0', '1.0.0-rc.1', '1.0.0-beta.11', '1.0.0-alpha', '1.0.0-beta', '1.0.0-alpha.beta', '1.0.0-beta.2', '1.0.0-alpha.1'] } },
  { tool: 'sort_versions', arguments: { versions: ['1.0.0+b', '0.9.9', '1.0.0+a', '1.0.0-rc.1+z'] } },
  { tool: 'max_version', arguments: { versions: ['1.2.3', '1.10.0-rc.1', '1.9.9'] } },
  { tool: 'max_version', arguments: { versions: ['1.2.3', '1.10.0-rc.1', '1.9.9'], exclude_prerelease: true } },
  { tool: 'max_version', arguments: { versions: ['2.0.0-rc.1'], exclude_prerelease: true } },
]
