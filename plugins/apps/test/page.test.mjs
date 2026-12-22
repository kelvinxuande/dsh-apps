import { test } from 'node:test'
import assert from 'node:assert/strict'
import { embeddedText, readPage, visibleText } from '../lib/page.js'

const article = `## Request\n\n**Request Path:** \`https://voice.example.com/api/v3/recognize\`\n\n**X\\-Api\\-Key** \`string\` <span data-api-tag="require">required</span>\n\nA single key from the console. ${'The body holds the audio as base64 text, with its format and the language to recognise. '.repeat(6)}`
const html = `<!doctype html><html><head><title>Recognise - Docs</title><script>window.__CONFIG__={"cdn":"https://cdn.example.com/static/app.9f3c.js","flags":"a,b,c"}</script></head>
<body><nav>Docs Pricing API Reference Search</nav><div id="root"></div>
<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData: { page: { Title: 'Recognise', MDContent: article, Icon: `data:image/svg+xml;base64,${'A'.repeat(600)}` } } })}</script>
<script>!function(){var a=function(b){return b+1};${'var x=a(1);if(x){x=a(x)};'.repeat(40)}}()</script></body></html>`

test('a page that draws itself in the browser gives the text its own data carries', () => {
  assert.equal(visibleText(html), 'Recognise - Docs\n\nDocs Pricing API Reference Search')
  const text = embeddedText(html)
  assert.match(text, /^## Request/)
  assert.match(text, /\*\*X-Api-Key\*\* `string` required/, 'tags and Markdown escapes are taken out')
  assert.match(text, /https:\/\/voice\.example\.com\/api\/v3\/recognize/)
  assert.doesNotMatch(text, /base64,AAAA|function\(b\)|cdn\.example/, 'an image, code and an address are not prose')
  assert.equal(embeddedText('<html><body><p>All here.</p><script>var a = "short"</script></body></html>'), '')
  // JSON carried inside a string is looked into once, and a piece held whole by a longer one is dropped
  const nested = `<script>self.__next_f.push(${JSON.stringify(JSON.stringify({ a: article, b: article.slice(0, 400) }))})</script>`
  assert.equal(embeddedText(nested), embeddedText(html))
  assert.match(embeddedText(html, 200), /\[cut at 200 characters of \d+\]$/)
})

test('readPage takes the data when it holds more than the elements show, the elements\' text otherwise, and refuses a failed answer', async () => {
  const answer = (body, type = 'text/html', status = 200) => async () => new Response(body, { status, headers: { 'content-type': type } })
  const drawn = await readPage('https://docs.example.com/recognise', { fetch: answer(html) })
  assert.equal(drawn.from, 'data')
  assert.match(drawn.text, /Request Path/)
  const plain = await readPage('https://docs.example.com/plain', { fetch: answer(`<html><body><h1>Limits</h1><p>${'Ten calls a second for each key. '.repeat(30)}</p></body></html>`) })
  assert.equal(plain.from, 'text')
  assert.match(plain.text, /^Limits\nTen calls a second/)
  const raw = await readPage('https://docs.example.com/openapi.json', { fetch: answer('{"openapi":"3.1.0"}', 'application/json') })
  assert.deepEqual([raw.from, raw.text], ['text', '{"openapi":"3.1.0"}'])
  await assert.rejects(readPage('https://docs.example.com/gone', { fetch: answer('no', 'text/html', 404) }), /answered HTTP 404/)
})
