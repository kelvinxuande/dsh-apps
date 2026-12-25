import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildIndex, isIntegrationPackage, isIntegrationSource, key, loadIndex, lookup, parseNode, parsePiece, PROJECTS, rawUrl } from '../lib/integrations.js'
import { backing, briefGaps } from '../lib/plan.js'
import { checkBundle } from '../lib/check.js'

const SOURCES = { activepieces: { repo: 'activepieces/activepieces', commit: 'a'.repeat(40), license: 'MIT' }, n8n: { repo: 'n8n-io/n8n', commit: 'b'.repeat(40), license: 'Sustainable Use License' } }

test('a piece is read for its name, its auth and its source files', () => {
  const piece = parsePiece('packages/pieces/community/hubspot', {
    'src/index.ts': "export const hubspot = createPiece({ displayName: 'HubSpot', auth: hubspotAuth, actions: [] })",
    'src/lib/auth.ts': 'export const hubspotAuth = PieceAuth.OAuth2({ scope: [] })',
    'src/lib/actions/create-contact.ts': 'createAction({})',
    'src/lib/actions/create-contact.test.ts': 'test',
    'src/i18n/de.ts': 'x',
  })
  assert.deepEqual(piece, { dir: 'packages/pieces/community/hubspot', name: 'HubSpot', auth: ['OAuth2'], files: ['src/index.ts', 'src/lib/actions/create-contact.ts', 'src/lib/auth.ts'] })
  assert.equal(parsePiece('x', { 'src/lib/a.ts': '' }), undefined, 'no index, no piece')
})

test('an n8n node is read for its name, the credentials it names and its docs page', () => {
  const node = "description = { displayName: 'GitHub', name: 'github', credentials: [{ name: 'githubApi', required: true, displayOptions: { show: { authentication: ['accessToken'] } } }, { name: 'githubOAuth2Api' }] }"
  const credentials = { 'packages/nodes-base/credentials/GithubApi.credentials.ts': "name = 'githubApi';", 'packages/nodes-base/credentials/GithubOAuth2Api.credentials.ts': "name = 'githubOAuth2Api';", 'packages/nodes-base/credentials/Other.credentials.ts': "name = 'other';" }
  const codex = JSON.stringify({ resources: { primaryDocumentation: [{ url: 'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.github/' }] } })
  const found = parseNode('packages/nodes-base/nodes/Github', node, ['Github.node.ts', 'GenericFunctions.ts', 'github.svg', 'test/Github.node.test.ts'], credentials, codex)
  assert.deepEqual(found, { dir: 'packages/nodes-base/nodes/Github', name: 'GitHub', auth: ['githubApi', 'githubOAuth2Api'], files: ['GenericFunctions.ts', 'Github.node.ts'], credentials: ['packages/nodes-base/credentials/GithubApi.credentials.ts', 'packages/nodes-base/credentials/GithubOAuth2Api.credentials.ts'], docs: 'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.github/' })
})

test('a lookup names each project\'s integration, its main and helper files first, then the operations asked about', () => {
  const index = buildIndex(SOURCES, {
    activepieces: [{ dir: 'p/shopify', name: 'Shopify', auth: ['OAuth2'], files: ['src/index.ts', 'src/lib/common/index.ts', 'src/lib/actions/create-product.ts', 'src/lib/actions/list-orders.ts'] }, { dir: 'p/jira-cloud', name: 'Jira Cloud', auth: ['CustomAuth'], files: ['src/index.ts'] }],
    n8n: [{ dir: 'n/Shopify', name: 'Shopify Trigger', auth: ['shopifyApi'], files: ['ShopifyTrigger.node.ts'], credentials: ['c/ShopifyApi.credentials.ts'] }, { dir: 'n/Jira', name: 'Jira Software', auth: [], files: ['Jira.node.ts'] }],
  })
  assert.equal(key('Shopify Trigger'), 'shopify')
  const found = lookup(index, 'shopify', 'list orders')
  assert.deepEqual(found.map(f => f.project), ['activepieces', 'n8n'])
  assert.deepEqual(found[0].read, ['src/index.ts', 'src/lib/common/index.ts', 'src/lib/actions/list-orders.ts'].map(f => rawUrl(SOURCES.activepieces, `p/shopify/${f}`)))
  assert.equal(found[0].more, 1)
  assert.deepEqual(found[1].read, [rawUrl(SOURCES.n8n, 'c/ShopifyApi.credentials.ts')], 'a trigger is not the main file, its credential still is named')
  assert.deepEqual(lookup(index, 'Jira').map(f => f.name), ['Jira Cloud', 'Jira Software'], 'no exact name: the nearest of each project')
  assert.deepEqual(lookup(index, 'Nothing like it'), [])
})

test('the shipped index is pinned to a commit of each project and covers the services the benchmark asks for', () => {
  const index = loadIndex()
  for (const p of PROJECTS) assert.match(index.sources[p].commit, /^[0-9a-f]{40}$/, p)
  assert.match(index.sources.n8n.license, /never copied/)
  for (const s of ['GitHub', 'Stripe', 'Shopify', 'Google Sheets', 'Gmail', 'Airtable', 'Notion']) assert.deepEqual(lookup(index, s).map(f => f.project).sort(), ['activepieces', 'n8n'], s)
  for (const s of index.services) for (const p of PROJECTS) if (s[p]) assert.ok(s[p].files.every(f => f.endsWith('.ts')), `${s.key} ${p}`)
})

test('an integration\'s code or page is told apart from the service\'s own reference', () => {
  for (const at of ['https://raw.githubusercontent.com/activepieces/activepieces/abc/packages/pieces/community/hubspot/src/index.ts', 'https://github.com/n8n-io/n8n/blob/master/packages/nodes-base/nodes/Github/Github.node.ts', 'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.github/', 'https://n8n.io/integrations/github/', 'https://www.activepieces.com/pieces/hubspot']) assert.equal(isIntegrationSource(at), true, at)
  for (const at of ['https://docs.github.com/en/rest/issues', 'https://github.com/octokit/rest.js', 'https://docs.n8n.io/hosting/', 'request', '/library/connectors/hubspot.md']) assert.equal(isIntegrationSource(at), false, at)
  for (const p of ['@activepieces/pieces-framework', '@activepieces/piece-hubspot', 'n8n-workflow', 'n8n-nodes-base', '@n8n/client']) assert.equal(isIntegrationPackage(p), true, p)
  assert.equal(isIntegrationPackage('node-fetch'), false)
  for (const at of ['https://api.github.com/repos/n8n-io/n8n/contents/packages/nodes-base/nodes/Stripe/Stripe.node.ts', 'https://cdn.jsdelivr.net/gh/n8n-io/n8n@master/packages/nodes-base/nodes/Stripe/Stripe.node.ts', 'https://www.npmjs.com/package/n8n-nodes-base', 'https://unpkg.com/@activepieces/piece-stripe/src/index.js']) assert.equal(isIntegrationSource(at), true, at)
  for (const at of ['https://github.com/n8n-io/n8n-docs', 'https://github.com/stripe/stripe-node', 'https://www.npmjs.com/package/stripe']) assert.equal(isIntegrationSource(at), false, at)
})

test('a brief part an integration alone covers is refused until the service\'s reference covers it too', () => {
  const PIECE = 'https://raw.githubusercontent.com/activepieces/activepieces/abc/packages/pieces/community/hubspot/src/lib/auth.ts'
  const DOCS = 'https://developers.hubspot.com/docs/api/crm/contacts'
  const brief = { service: 'POST /crm/v3/objects/contacts', auth: 'A private app token as Bearer', spec: 'None found: looked in the docs, their llms.txt and GitHub', limits: 'None found: assumed 100 a second', sources: [{ at: DOCS, covers: ['service'] }, { at: PIECE, covers: ['auth', 'limits'] }] }
  const gaps = briefGaps(brief)
  assert.equal(gaps.length, 1, gaps.join('; '))
  assert.match(gaps[0], /a page of the service's own reference that covers `auth`: an integration's code/)
  assert.deepEqual(briefGaps({ ...brief, sources: [{ at: DOCS, covers: ['service', 'auth'] }, { at: PIECE, covers: ['auth'] }] }), [], 'beside the page that confirms it, an integration is a source like any')
  assert.deepEqual(briefGaps({ ...brief, sources: [{ at: DOCS, covers: ['service', 'auth'] }, { at: PIECE, covers: ['webhook'] }] }), [], 'a part the brief leaves empty asks for no page')
  const tools = [DOCS, PIECE].map(url => ({ at: '', tool: 'web_fetch', args: { url } }))
  assert.deepEqual(backing(brief, tools), { read: ['service'], named: [], none: ['auth'] })
})

test('check refuses a bundle that depends on or imports an Activepieces or n8n package', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-test-'))
  try {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'hubspot', version: '0.1.0', type: 'module', main: 'index.js', dependencies: { 'n8n-workflow': '1.0.0' }, engines: { dsh: '>=0.2.2-rc.3 <0.3.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    await writeFile(join(dir, 'cordis.patch.yml'), '- insert:\n    - id: hubspot\n      name: hubspot\n')
    await writeFile(join(dir, 'index.js'), "import { hubspot } from '@activepieces/piece-hubspot'\nexport function apply() {}\n")
    const r = await checkBundle(dir, { dshVersion: '0.2.2-rc.3', runTests: false })
    const c = r.checks.find(x => x.name === 'no integration packages')
    assert.equal(c?.ok, false)
    assert.equal(c.detail, '@activepieces/piece-hubspot, n8n-workflow')
    assert.match(c.fix, /never run or copied into a bundle/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
