// base-encoding: a written-to-standard server in Tool-Genesis's format (bench/spec/README.md).
// The requirement names RFC 4648 and states only the choices the RFC leaves to an
// implementation (padding, case, what decoding rejects).

export const slug = 'base-encoding'
export const level = 'medium'
export const split = 'test'
export const label = 'Development Tools'
export const standard = true

export const requirement = `**System Scope:** Encoding tools for an API gateway that must follow RFC 4648 (The Base16, Base32, and Base64 Data Encodings) exactly.

**Required Capabilities:**

1. **Feature: Encode Text**
   - Description: Encode a text's UTF-8 bytes in one of RFC 4648's encodings: \`base64\`, \`base64url\`, \`base32\`, \`base32hex\` or \`base16\`. Output always carries its padding, and base16 and the base32 encodings use upper case.
   - Key Inputs: The text and the encoding.

2. **Feature: Decode**
   - Description: Decode data in one of those encodings into its bytes, given as lowercase hex, and as text when the bytes are valid UTF-8 (null otherwise). Decoding is strict: missing or wrong padding, any character outside the encoding's alphabet (white space included), and non-zero pad bits are errors. Only base16 and the base32 encodings also accept lower case.
   - Key Inputs: The encoded data and its encoding.

3. **Feature: Re-encode**
   - Description: Decode data from one encoding and encode the same bytes in another, with the same rules as above.
   - Key Inputs: The data, the encoding it is in, and the encoding wanted.

Any other encoding name is an error.`

const enc = what => ({ type: 'string', enum: ['base64', 'base64url', 'base32', 'base32hex', 'base16'], description: what })
export const tools = [
  {
    name: 'encode_text',
    description: "Encode a text's UTF-8 bytes in an RFC 4648 encoding, with padding.",
    parameters: { type: 'object', properties: { text: { type: 'string', description: 'The text.' }, encoding: enc('The encoding.') }, required: ['text', 'encoding'] },
  },
  {
    name: 'decode_data',
    description: 'Decode RFC 4648 data strictly into hex bytes and, when valid UTF-8, text.',
    parameters: { type: 'object', properties: { data: { type: 'string', description: 'The encoded data.' }, encoding: enc('Its encoding.') }, required: ['data', 'encoding'] },
  },
  {
    name: 'reencode_data',
    description: 'Decode data from one RFC 4648 encoding and encode the bytes in another.',
    parameters: { type: 'object', properties: { data: { type: 'string', description: 'The encoded data.' }, from: enc('The encoding it is in.'), to: enc('The encoding wanted.') }, required: ['data', 'from', 'to'] },
  },
]

const ALPHA = {
  base64: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
  base64url: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_',
  base32: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
  base32hex: '0123456789ABCDEFGHIJKLMNOPQRSTUV',
  base16: '0123456789ABCDEF',
}
const BITS = { base64: 6, base64url: 6, base32: 5, base32hex: 5, base16: 4 }
const GROUP = { 6: 4, 5: 8, 4: 1 } // characters per padded quantum
function kind(e) { if (!(e in ALPHA)) throw new Error(`unknown encoding: ${e}`); return e }

function encode(bytes, e) {
  const a = ALPHA[kind(e)], b = BITS[e]
  let out = '', acc = 0, n = 0
  for (const x of bytes) { acc = (acc << 8) | x; n += 8; while (n >= b) { n -= b; out += a[(acc >> n) & ((1 << b) - 1)] } acc &= (1 << n) - 1 }
  if (n > 0) out += a[(acc << (b - n)) & ((1 << b) - 1)]
  while (out.length % GROUP[b]) out += '='
  return out
}
function decode(s, e) {
  const b = BITS[kind(e)], fold = e === 'base16' || e.startsWith('base32')
  const str = String(s ?? ''), a = ALPHA[e]
  if (str.length % GROUP[b]) throw new Error('wrong length or missing padding')
  const body = str.replace(/=+$/, ''), pads = str.length - body.length
  const okPads = { 6: [0, 1, 2], 5: [0, 1, 3, 4, 6], 4: [0] }[b]
  if (!okPads.includes(pads)) throw new Error('wrong padding')
  const bytes = []
  let acc = 0, n = 0
  for (const ch of body) {
    const i = a.indexOf(fold ? ch.toUpperCase() : ch)
    if (i < 0) throw new Error(`character outside the alphabet: ${JSON.stringify(ch)}`)
    acc = (acc << b) | i; n += b
    if (n >= 8) { n -= 8; bytes.push((acc >> n) & 255); acc &= (1 << n) - 1 }
  }
  if (b === 4 && body.length % 2) throw new Error('odd number of hex digits')
  if (acc !== 0) throw new Error('non-zero pad bits')
  if (n >= b) throw new Error('wrong length')
  return Uint8Array.from(bytes)
}
const hex = u => [...u].map(x => x.toString(16).padStart(2, '0')).join('')
function text(u) { try { return new TextDecoder('utf-8', { fatal: true }).decode(u) } catch { return null } }

export const impl = {
  encode_text: ({ text: t, encoding }) => ({ encoded: encode(new TextEncoder().encode(String(t ?? '')), encoding) }),
  decode_data: ({ data, encoding }) => { const u = decode(data, encoding); return { hex: hex(u), text: text(u) } },
  reencode_data: ({ data, from, to }) => { kind(to); return { encoded: encode(decode(data, from), to) } },
}

export const tests = [
  { tool: 'encode_text', arguments: { text: 'foobar', encoding: 'base64' } },
  { tool: 'encode_text', arguments: { text: 'fo', encoding: 'base64' } },
  { tool: 'encode_text', arguments: { text: '<<???>>', encoding: 'base64url' } },
  { tool: 'encode_text', arguments: { text: 'f', encoding: 'base32' } },
  { tool: 'encode_text', arguments: { text: 'foob', encoding: 'base32hex' } },
  { tool: 'encode_text', arguments: { text: 'naïve ✓', encoding: 'base16' } },
  { tool: 'encode_text', arguments: { text: 'hi', encoding: 'base58' } },
  { tool: 'decode_data', arguments: { data: 'Zm9vYg==', encoding: 'base64' } },
  { tool: 'decode_data', arguments: { data: 'Zm9vYg', encoding: 'base64' } },
  { tool: 'decode_data', arguments: { data: 'Zm9=', encoding: 'base64' } },
  { tool: 'decode_data', arguments: { data: 'PDw_Pz8-Pg==', encoding: 'base64' } },
  { tool: 'decode_data', arguments: { data: 'PDw_Pz8-Pg==', encoding: 'base64url' } },
  { tool: 'decode_data', arguments: { data: 'my======', encoding: 'base32' } },
  { tool: 'decode_data', arguments: { data: 'MZXW6===', encoding: 'base32' } },
  { tool: 'decode_data', arguments: { data: 'MZXQ====', encoding: 'base32' } },
  { tool: 'decode_data', arguments: { data: '/w==', encoding: 'base64' } },
  { tool: 'decode_data', arguments: { data: '66 6F', encoding: 'base16' } },
  { tool: 'decode_data', arguments: { data: '666f6F', encoding: 'base16' } },
  { tool: 'reencode_data', arguments: { data: 'Zm9vYmFy', from: 'base64', to: 'base32' } },
  { tool: 'reencode_data', arguments: { data: '666F6F', from: 'base16', to: 'base64url' } },
  { tool: 'reencode_data', arguments: { data: 'CPNMUOJ1', from: 'base32hex', to: 'base64' } },
]
