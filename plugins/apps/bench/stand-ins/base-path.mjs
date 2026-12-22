// The path a request means, whatever its caller's base URL already carried.
//
// A service's own reference gives its address with a prefix in it: Drive's is
// `https://www.googleapis.com/drive/v3`, Graph's ends in `/v1.0`, Stripe's in `/v1`. An app told to
// take that address from a setting, "by default the real one", may keep the whole documented address
// and append `/files`, or keep the host and append `/drive/v3/files`. Both are the service as its
// reference documents it, so a stand-in answers either: pointed at a test server, the first reading
// arrives here as `/files` and means the request `/drive/v3/files` names.
//
// Without this a correct build scores nothing for the wrong reason, which is the benchmark's fault
// and not the build's. `hacker-news.mjs` and `modelark.mjs` have always been lenient this way; this
// is the same leniency, as one rule the other stand-ins share.

/**
 * A reader of `URL.pathname` that returns the path a stand-in matches on.
 *
 * `prefix` is the tail of the service's documented address. Any path already under it, or under one
 * of `canonical` (an address the service gives whole, such as an upload session's), is returned as it
 * came; anything else is read as relative to the prefix. Trailing slashes go, and `/` stays `/`.
 */
export const under = (prefix, ...canonical) => pathname => {
  const path = pathname.replace(/\/+$/, '')
  if (!path) return '/'
  for (const p of [prefix, ...canonical]) if (path === p || path.startsWith(`${p}/`)) return path
  return `${prefix}${path}`
}

/**
 * A test for the endpoint a service documents as one whole address, such as Shopify's
 * `/admin/api/<version>/graphql.json` or Linear's `/graphql`.
 *
 * `segments` is that path, a string or a pattern per segment. A request matches when its path is a
 * tail of it, the empty tail — the base itself — included: whichever part of the documented address
 * the caller kept in its setting, the rest arrives in the path, and the two together are the address.
 * Nothing else matches, so a build that asks for another endpoint is still answered 404.
 */
export const endpoint = (...segments) => path => {
  const got = path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  if (got.length > segments.length) return false
  const tail = segments.slice(segments.length - got.length)
  return got.every((part, i) => (typeof tail[i] === 'string' ? tail[i] === part : tail[i].test(part)))
}
