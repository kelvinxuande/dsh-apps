/** Inline in each standalone host. Count bytes before decoding a complete UTF-8 stream. */
export function requestBody(limit: string, overflow: string, indent = '    '): string {
  return [
    '// dsh-apps request reader v2',
    'const parts = []',
    'let received = 0',
    'for await (const chunk of req) {',
    '  const bytes = Buffer.from(chunk)',
    '  received += bytes.length',
    '  if (received > ' + limit + ') ' + overflow,
    '  parts.push(bytes)',
    '}',
    "const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, received))",
  ].join('\n' + indent)
}
