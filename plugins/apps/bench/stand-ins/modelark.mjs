// A stand-in for BytePlus ModelArk's image generation call, for the app suite's hidden check.
//
//   POST …/images/generations  with `Authorization: Bearer <KEY>` and a JSON body: model and prompt
//                              (required), size ("1K", "1.5K", "2K" or "<width>x<height>"), output_format
//                              ("png" or "jpeg"), response_format ("url" or "b64_json"), watermark,
//                              image (a data URI or URL, or up to 10 of them)
//   GET  /generated.png        the image an answer of URLs points at
//
// It answers {model, created, data: [{url or b64_json, size, output_format}]} with the size in pixels,
// and keeps what it received, so a check can tell what reached the service from what the screen showed.
//
// `response_format` is answered both ways because the service documents both.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

export const KEY = 'bench-test-key'
/** The samples a check uploads as reference images: the field takes up to 10, so it is given more than one. */
export const SAMPLES = ['sample.png', 'sample-wide.png', 'sample-tall.png'].map(name => new URL(`./${name}`, import.meta.url))
/** The first of them, which the other tasks' file fields take on their own. */
export const SAMPLE = SAMPLES[0]
const TIER = { '1K': '1024x1024', '1.5K': '1536x1536', '2K': '2048x2048' }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

/** What one request is answered: a status and a body. */
export function answer(auth, body, url) {
  if (auth !== `Bearer ${KEY}`) return [401, { error: { code: 'unauthorized', message: 'invalid api key' } }]
  if (typeof body?.model !== 'string' || !body.model) return [400, { error: { code: 'invalid_parameter', message: 'model is required' } }]
  if (typeof body.prompt !== 'string' || !body.prompt) return [400, { error: { code: 'invalid_parameter', message: 'prompt is required' } }]
  const images = body.image === undefined ? [] : Array.isArray(body.image) ? body.image : [body.image]
  if (images.length > 10) return [400, { error: { code: 'invalid_parameter', message: 'at most 10 images' } }]
  const size = body.size === undefined ? TIER['2K'] : /^\d+x\d+$/.test(String(body.size)) ? String(body.size) : TIER[String(body.size)]
  if (!size) return [400, { error: { code: 'invalid_parameter', message: `invalid size: ${body.size}` } }]
  const format = body.response_format === undefined ? 'url' : String(body.response_format)
  if (format !== 'url' && format !== 'b64_json') return [400, { error: { code: 'invalid_parameter', message: `invalid response_format: ${body.response_format}` } }]
  const image = format === 'b64_json' ? { b64_json: PNG.toString('base64') } : { url: `${url}/generated.png` }
  return [200, { model: body.model, created: 1780000000, data: [{ ...image, size, output_format: body.output_format === 'jpeg' ? 'jpeg' : 'png' }] }]
}

/**
 * What is wrong with what the service received, given what the check's steps did: a first image from a
 * prompt alone, at the default size and with the watermark box as the app drew it, then one at 16:9 as
 * a JPEG from every sample the file field was given, with the watermark box unticked.
 */
export function problemsOf(received) {
  const ok = received.filter(r => r.status === 200)
  const first = ok.find(r => /fox/i.test(r.body.prompt ?? '')), second = ok.find(r => /skyline/i.test(r.body.prompt ?? ''))
  const out = []
  if (!first) out.push('the service received no accepted request for the first prompt')
  else {
    if (!['2K', '2048x2048', undefined].includes(first.body.size)) out.push(`the first request asked for size ${first.body.size}, not the default 2K`)
    // The box is ticked until the check unticks it, so the first request is not the one that turns it off.
    if (first.body.watermark === false) out.push('the first request asked for watermark false, where the "Watermark" box was still ticked')
  }
  if (!second) out.push('the service received no accepted request for the second prompt')
  else {
    const [w, h] = /^\d+x\d+$/.test(String(second.body.size)) ? String(second.body.size).split('x').map(Number) : [0, 1]
    if (Math.abs(w / h - 16 / 9) > 0.02) out.push(`the second request asked for size ${second.body.size}, not a 16:9 size in pixels`)
    if (second.body.output_format !== 'jpeg') out.push(`the second request asked for output_format ${second.body.output_format}, not jpeg`)
    // Every file the field was given is a reference image, which is why the service takes a list of them.
    const want = SAMPLES.map(f => digest(readFileSync(f)))
    const missing = want.filter(d => !second.images.includes(d)).length
    if (missing) out.push(`the second request carried ${want.length - missing} of the ${want.length} images chosen in the file field, as data URIs (${second.images.length} image(s) received)`)
    if (second.body.watermark !== false) out.push(`the second request asked for watermark ${second.body.watermark}, where the "Watermark" box was unticked`)
  }
  return out
}

/** Start it on a free port of this machine. */
export async function start() {
  const received = []
  let url = ''
  const server = createServer((req, res) => {
    let text = ''
    req.on('data', c => { text += c })
    req.on('end', () => {
      const path = new URL(req.url, 'http://x').pathname
      if (req.method === 'GET' && path === '/generated.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG) }
      let body = {}
      try { body = JSON.parse(text || '{}') } catch { /* answered as a request with no model */ }
      const [status, out] = req.method === 'POST' && path.endsWith('/images/generations') ? answer(String(req.headers.authorization ?? ''), body, url) : [404, { error: { code: 'not_found', message: 'no such route' } }]
      const images = (Array.isArray(body.image) ? body.image : body.image === undefined ? [] : [body.image]).map(i => { const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/.exec(String(i)); return m ? digest(Buffer.from(m[1], 'base64')) : String(i).slice(0, 80) })
      received.push({ path, status, body: { ...body, image: undefined }, images })
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(out))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${server.address().port}`
  return { url, settings: { baseUrl: url, apiKey: KEY }, received, reset: () => { received.length = 0 }, problems: () => problemsOf(received), close: () => new Promise(r => server.close(r)) }
}
