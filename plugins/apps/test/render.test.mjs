import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readPage } from '../lib/page.js'
import { renderPage } from '../lib/render.js'
import { findChrome } from '../lib/screen.js'

// A page like Seed Speech's reference: the HTML holds menus and an empty root, and a script fetches the article after load.
const article = `Recognise an audio file. Send a POST with the header X-Api-Key and a JSON body that holds the audio as base64 text. ${'The answer holds the transcript, its language and the time each sentence starts. '.repeat(20)}`
const shell = `<!doctype html><html><head><title>Docs</title></head><body><nav>Docs Pricing API Reference Search</nav><a href="/docs/recognise/fast-mode">Audio File Fast Mode</a><a href="https://elsewhere.example.com/">Elsewhere</a><main id="root"></main>
<script>setTimeout(() => fetch('/api/article').then(r => r.json()).then(d => { document.getElementById('root').innerText = d.text }), 300)</script></body></html>`

test('a page whose script fetches its article after load is read as a browser draws it', { skip: !findChrome() }, async () => {
  const server = createServer((req, res) => {
    if (req.url === '/api/article') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ text: article })) }
    else { res.setHeader('content-type', 'text/html'); res.end(shell) }
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}/docs/recognise`
  try {
    const fetched = await readPage(url)
    assert.doesNotMatch(fetched.text, /X-Api-Key/, 'the HTML alone does not carry the article')
    const drawn = await renderPage(findChrome(), url)
    assert.match(drawn.text, /header X-Api-Key/)
    assert.match(drawn.text, /time each sentence starts/)
    assert.doesNotMatch(drawn.text, /Pricing/, 'the page\'s main article is taken, not its menus')
    assert.deepEqual(drawn.links, [{ href: `http://127.0.0.1:${server.address().port}/docs/recognise/fast-mode`, text: 'Audio File Fast Mode' }], 'its links on its own site, for following the navigation')
  } finally { server.close() }
})
