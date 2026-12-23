import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addressExamples, misplaced, MISPLACED } from '../lib/requests.js'
import { applyEvent } from '../lib/recorder.js'

const PAGE = `Pass \`filter_properties\` once per property in the query string.

\`\`\`bash curl theme={null}
curl -X POST "https://api.example.com/v1/data_sources/$DATA_SOURCE_ID/query?filter_properties=title&filter_properties=Status" \\
  -H "Authorization: Bearer $KEY" \\
  --data '{
    "page_size": 100
  }'
\`\`\`
`
const log = (...entries) => entries.map(e => JSON.stringify(e)).join('\n') + '\n'
const names = (page, ...entries) => misplaced(addressExamples(page), log(...entries)).map(f => f.name)

test('a value the example has in the address and the request has in its body is found', () => {
  assert.deepEqual(addressExamples(PAGE), [{ method: 'POST', path: '/v1/data_sources/$DATA_SOURCE_ID/query', names: ['filter_properties'], shown: 'https://api.example.com/v1/data_sources/$DATA_SOURCE_ID/query?filter_properties=title&filter_properties=Status' }])
  const body = { page_size: 100, filter_properties: ['Name', 'Status'] }
  const wrong = { at: 'x', method: 'POST', url: '/v1/data_sources/tasks-2026/query', body }
  assert.deepEqual(names(PAGE, wrong), ['filter_properties'])
  assert.deepEqual(names(PAGE, { ...wrong, body: JSON.stringify(body) }), ['filter_properties'], 'a body logged as text')
  assert.deepEqual(names(PAGE, { ...wrong, url: '/data_sources/tasks-2026/query' }), ['filter_properties'], 'a base address that holds the version')
  assert.match(MISPLACED(misplaced(addressExamples(PAGE), log(wrong))), /`filter_properties` in its body.*POST https:\/\/api\.example\.com.*\?filter_properties=title.*correct the stand-in/)
})

test('a request made as the example shows, or to another operation, is left alone', () => {
  const right = { method: 'POST', url: '/v1/data_sources/tasks-2026/query?filter_properties=title&filter_properties=Status', body: { page_size: 100 } }
  assert.deepEqual(names(PAGE, right), [])
  assert.deepEqual(names(PAGE, { method: 'POST', path: '/v1/data_sources/t/query', query: { filter_properties: ['title'] }, body: { filter_properties: ['title'] } }), [], 'in the address too')
  assert.deepEqual(names(PAGE, { method: 'POST', url: '/v1/data_sources/t/templates', body: { filter_properties: [] } }), [])
  assert.deepEqual(names(PAGE, { method: 'PATCH', url: '/v1/data_sources/t/query', body: { filter_properties: [] } }), [])
  assert.deepEqual(misplaced(addressExamples(PAGE), 'POST /v1/data_sources/t/query filter_properties\n\nnull\n'), [], 'a log that is not JSON')
  // One name, two operations: in the address to list, in the body to create.
  const pulls = 'curl "https://api.example.com/repos/OWNER/REPO/pulls?head=me:branch"\n\ncurl -X POST https://api.example.com/repos/OWNER/REPO/pulls -d \'{"head":"branch"}\''
  assert.deepEqual(names(pulls, { method: 'POST', url: '/repos/a/b/pulls', body: { head: 'branch' } }), [])
  // An example with the name in both places settles nothing.
  assert.deepEqual(addressExamples('curl -X POST "https://api.example.com/v1/items?mode=fast" -d \'{"mode":"fast"}\''), [])
})

test('raw HTTP examples and curl with no method named are read; a page without examples gives none', () => {
  assert.deepEqual(addressExamples('```http\nPATCH https://api.example.com/v1/items/{id}?updateMask=name HTTP/1.1\nContent-Type: application/json\n\n{ "name": "x" }\n```').map(e => [e.method, e.names]), [['PATCH', ['updateMask']]])
  assert.deepEqual(addressExamples("curl 'https://api.example.com/v1/items?upsert=true' --data '{}'").map(e => [e.method, e.names]), [['POST', ['upsert']]])
  // The same page read as text, with spaces around what it highlights.
  assert.deepEqual(addressExamples(PAGE.replace('$DATA_SOURCE_ID', ' $DATA_SOURCE_ID ')), addressExamples(PAGE))
  assert.deepEqual(addressExamples('See https://example.com/search?q=items, or POST your items.'), [])
})

test('the run record keeps what the examples of a page read put in the address', () => {
  const record = { tools: [], files: [], installs: [], turns: 0 }
  applyEvent(record, { type: 'tool/call', data: { name: 'web_fetch', callId: 'c1', arguments: '{"url":"https://docs.example.com/query"}' } })
  applyEvent(record, { type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: PAGE }] } } })
  assert.deepEqual(record.tools[0].inAddress.map(e => e.names), [['filter_properties']])
})
