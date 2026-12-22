/**
 * What a heavy tool result is cut to before it enters the chat (mode.ts, on tools/post-execute).
 *
 * Every request of a build reads the whole chat again, so a result is paid for at each later step. A cut
 * made here costs nothing later: the chat never held the long form, so no cached request is read again.
 * That is why the cut is made as the result arrives, and not to results already in the chat.
 *
 * Only dsh's own inspection tools are cut, and only in ways that lose nothing the agent can use:
 * - the directory of every service (`cordis_inspect_query`, `Service.listService` with no `service`) is
 *   written as one line per service: its key, what it is for and its methods' names. dsh writes it as
 *   indented JSON with every signature, which is long enough that dsh itself leaves the middle out; the
 *   one line is the whole directory, and one service's exact contract is one more call away;
 * - any other answer of `cordis_inspect_query` or `cordis_inspect_list` is written as JSON without its
 *   indentation: the same value in fewer characters.
 *
 * A file's text (`read`) is never touched: an edit must match it to the character.
 */

/** A result shorter than this is left as it is. */
export const WORTH_TRIMMING = 2000

const INSPECT = new Set(['cordis_inspect_query', 'cordis_inspect_list'])

interface ServiceRow { key?: unknown; description?: unknown; methods?: unknown }

/** The name a method's signature declares: `async open<S>(spec: S): Promise<…>` is `open`. */
export function methodName(signature: string): string | undefined {
  const head = signature.replace(/^(?:\s*@\w+(?:\([^)]*\))?\s*)+/, '').replace(/^(?:\s*(?:readonly|async|static|get|set|public|protected)\s+)+/, '')
  return /^\s*([A-Za-z_$][\w$]*)/.exec(head)?.[1]
}

/** The directory of every service, one line each; undefined when the value is not that directory. */
export function serviceDirectory(value: unknown): string | undefined {
  const services = (value as { data?: { services?: unknown } } | undefined)?.data?.services
  if (!Array.isArray(services) || !services.length) return undefined
  const lines: string[] = []
  for (const row of services as ServiceRow[]) {
    if (typeof row?.key !== 'string') return undefined
    const names = Array.isArray(row.methods) ? [...new Set(row.methods.map(m => methodName(String((m as { signature?: unknown })?.signature ?? ''))).filter((n): n is string => !!n))] : []
    lines.push(`- ${row.key}: ${typeof row.description === 'string' ? row.description : ''}${names.length ? ` [${names.join(', ')}]` : ''}`.trimEnd())
  }
  return [
    `The services of the running Harness, ${lines.length} of them: each with what it is for and its methods' names.`,
    'For one service\'s exact contract (every signature and the types it names), call this again with `input: { service: "<key>" }`.',
    '',
    ...lines,
  ].join('\n')
}

/** The text a result is cut to, or undefined to leave it as it came. */
export function trimmed(name: string, args: unknown, value: unknown, text: string): string | undefined {
  if (!INSPECT.has(name) || text.length < WORTH_TRIMMING) return undefined
  if (name === 'cordis_inspect_query') {
    const a = (args ?? {}) as { provider?: unknown; method?: unknown; input?: { service?: unknown } }
    if (a.provider === 'Service' && a.method === 'listService' && typeof a.input?.service !== 'string') {
      const directory = serviceDirectory(value)
      if (directory && directory.length < text.length) return directory
    }
  }
  if (value === null || typeof value !== 'object') return undefined
  let compact: string
  try { compact = JSON.stringify(value) } catch { return undefined }
  // Only where the text is this value and nothing else: a tool that wrote something of its own keeps it.
  let same = false
  try { same = JSON.stringify(JSON.parse(text)) === compact } catch { /* not JSON: leave it */ }
  return same && compact.length < text.length ? compact : undefined
}
