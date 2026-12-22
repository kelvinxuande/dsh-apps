// uri-resolve: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names the standard (RFC 3986) and does not restate its algorithms; the
// reference implements RFC 3986 sections 3, 5.2 and 5.3 (strict parser), and its resolutions
// are checked against the RFC's own examples (section 5.4) in test/tool-genesis.test.mjs.

export const slug = 'uri-resolve'
export const level = 'hard'
export const split = 'val'
export const label = 'Web & Networking'
export const standard = true

export const requirement = `**System Scope:** URI tools for a crawler that must follow RFC 3986 (Uniform Resource Identifier: Generic Syntax) exactly, not a browser's URL rules.

**Required Capabilities:**

1. **Feature: Split a URI Reference**
   - Description: The five components of a URI reference as RFC 3986 defines them: scheme, authority, path, query and fragment. A component that is absent is null, which is different from one that is present but empty (\`http://a/b?\` has an empty query).
   - Key Inputs: The URI reference.

2. **Feature: Resolve a Reference**
   - Description: Resolve a URI reference against a base URI into a target URI, as RFC 3986 section 5 specifies (with a strict parser), including the removal of dot segments.
   - Key Inputs: The base URI (it must have a scheme; one without is an error) and the reference.

3. **Feature: Remove Dot Segments**
   - Description: A path with its \`.\` and \`..\` segments removed as RFC 3986 section 5.2.4 specifies.
   - Key Inputs: The path.`

export const tools = [
  {
    name: 'split_uri',
    description: 'The scheme, authority, path, query and fragment of a URI reference (null when absent).',
    parameters: { type: 'object', properties: { uri: { type: 'string', description: 'The URI reference.' } }, required: ['uri'] },
  },
  {
    name: 'resolve_reference',
    description: 'Resolve a URI reference against a base URI (RFC 3986 section 5, strict).',
    parameters: { type: 'object', properties: { base: { type: 'string', description: 'The base URI, with a scheme.' }, reference: { type: 'string', description: 'The URI reference.' } }, required: ['base', 'reference'] },
  },
  {
    name: 'remove_dot_segments',
    description: 'Remove . and .. segments from a path (RFC 3986 section 5.2.4).',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'The path.' } }, required: ['path'] },
  },
]

// RFC 3986 appendix B.
const PARTS = /^(([^:/?#]+):)?(\/\/([^/?#]*))?([^?#]*)(\?([^#]*))?(#(.*))?$/
function splitUri(u) {
  const m = String(u ?? '').match(PARTS)
  return { scheme: m[2] ?? null, authority: m[4] ?? null, path: m[5], query: m[7] ?? null, fragment: m[9] ?? null }
}
// RFC 3986 5.2.4.
function removeDots(input) {
  let s = input, out = ''
  while (s.length) {
    if (s.startsWith('../')) s = s.slice(3)
    else if (s.startsWith('./')) s = s.slice(2)
    else if (s.startsWith('/./')) s = s.slice(2)
    else if (s === '/.') s = '/'
    else if (s.startsWith('/../')) { s = s.slice(3); out = out.slice(0, Math.max(0, out.lastIndexOf('/'))) }
    else if (s === '/..') { s = '/'; out = out.slice(0, Math.max(0, out.lastIndexOf('/'))) }
    else if (s === '.' || s === '..') s = ''
    else { const i = s.indexOf('/', s.startsWith('/') ? 1 : 0); const seg = i < 0 ? s : s.slice(0, i); out += seg; s = s.slice(seg.length) }
  }
  return out
}
// RFC 3986 5.3.
function recompose({ scheme, authority, path, query, fragment }) {
  let r = ''
  if (scheme !== null) r += `${scheme}:`
  if (authority !== null) r += `//${authority}`
  r += path
  if (query !== null) r += `?${query}`
  if (fragment !== null) r += `#${fragment}`
  return r
}
// RFC 3986 5.2.2 (strict) with 5.2.3 merge.
export function resolve(base, ref) {
  const B = splitUri(base), R = splitUri(ref)
  if (B.scheme === null) throw new Error('the base URI has no scheme')
  const T = {}
  if (R.scheme !== null) Object.assign(T, R, { path: removeDots(R.path) })
  else {
    if (R.authority !== null) Object.assign(T, { authority: R.authority, path: removeDots(R.path), query: R.query })
    else {
      if (R.path === '') Object.assign(T, { path: B.path, query: R.query !== null ? R.query : B.query })
      else {
        if (R.path.startsWith('/')) T.path = removeDots(R.path)
        else {
          const merged = B.authority !== null && B.path === '' ? `/${R.path}` : `${B.path.slice(0, B.path.lastIndexOf('/') + 1)}${R.path}`
          T.path = removeDots(merged)
        }
        T.query = R.query
      }
      T.authority = B.authority
    }
    T.scheme = B.scheme
  }
  T.fragment = R.fragment
  return recompose(T)
}

export const impl = {
  split_uri: ({ uri }) => splitUri(uri),
  resolve_reference: ({ base, reference }) => ({ target: resolve(base, reference) }),
  remove_dot_segments: ({ path }) => ({ path: removeDots(String(path ?? '')) }),
}

const BASE = 'http://a/b/c/d;p?q'
export const tests = [
  { tool: 'split_uri', arguments: { uri: 'http://www.ics.uci.edu/pub/ietf/uri/#Related' } },
  { tool: 'split_uri', arguments: { uri: 'http://a/b?' } },
  { tool: 'split_uri', arguments: { uri: 'mailto:fred@example.com' } },
  { tool: 'split_uri', arguments: { uri: '//host/p#' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: 'g' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: '//g' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: '?y' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: ';x' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: '' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: '../..' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: '../../../g' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: 'g;x=1/../y' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: 'g?y/./x' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: 'g#s/../x' } },
  { tool: 'resolve_reference', arguments: { base: BASE, reference: 'http:./g' } },
  { tool: 'resolve_reference', arguments: { base: 'http://a', reference: 'g' } },
  { tool: 'resolve_reference', arguments: { base: '/no/scheme', reference: 'g' } },
  { tool: 'remove_dot_segments', arguments: { path: '/a/b/c/./../../g' } },
  { tool: 'remove_dot_segments', arguments: { path: 'mid/content=5/../6' } },
  { tool: 'remove_dot_segments', arguments: { path: '/..' } },
]
