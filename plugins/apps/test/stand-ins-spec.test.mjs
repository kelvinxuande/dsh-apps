/**
 * Each stand-in of the app suite takes what the service's own published description takes: a
 * request a right connector sends is one the description accepts and the stand-in answers. A stand-in
 * that refused it would fail a build the service would serve. The descriptions are trimmed to the
 * operations a stand-in serves, in test/fixtures/specs/ (their sources are below), so no test needs
 * the network.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { againstDescription, parseDescription } from '../lib/spec.js'

/** Where each trimmed description comes from; read 2026-12-25. */
export const SOURCES = {
  gmail: 'https://gmail.googleapis.com/$discovery/rest?version=v1',
  'google-drive': 'https://www.googleapis.com/discovery/v1/apis/drive/v3/rest',
  'google-sheets': 'https://sheets.googleapis.com/$discovery/rest?version=v4',
  'google-calendar': 'https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest',
  github: 'https://github.com/github/rest-api-description (descriptions/api.github.com/api.github.com.json)',
  stripe: 'https://github.com/stripe/openapi (openapi/spec3.json)',
  xero: 'https://github.com/XeroAPI/Xero-OpenAPI (xero_accounting.yaml)',
  linear: 'https://github.com/linear/linear (packages/sdk/src/schema.graphql)',
}

const description = async name => {
  const file = new URL(`fixtures/specs/${name}.${name === 'linear' ? 'graphql' : 'json'}`, import.meta.url)
  const d = parseDescription(await readFile(file, 'utf8'))
  assert.ok(!('problem' in d), d.problem)
  return d
}
const json = { 'content-type': 'application/json' }
const bearer = token => ({ authorization: `Bearer ${token}` })

/** The requests a right connector sends, by stand-in, given what it started. */
const CASES = {
  gmail: s => [
    { method: 'GET', url: '/gmail/v1/users/me/messages?q=receipt&maxResults=100', headers: bearer(s.settings.token) },
    { method: 'GET', url: '/gmail/v1/users/me/messages/msg-140?format=metadata&metadataHeaders=Subject&metadataHeaders=From', headers: bearer(s.settings.token) },
  ],
  'google-drive': s => [
    { method: 'GET', url: `/drive/v3/files?q=${encodeURIComponent("'folder-abc123' in parents and trashed = false")}&pageSize=100&fields=${encodeURIComponent('nextPageToken,files(id,name,size)')}`, headers: bearer(s.settings.token) },
  ],
  'google-sheets': s => [
    { method: 'GET', url: `/v4/spreadsheets/sheet-roster-2027/values/${encodeURIComponent('Roster!A1:G200')}?valueRenderOption=UNFORMATTED_VALUE`, headers: bearer(s.settings.token) },
    { method: 'PUT', url: `/v4/spreadsheets/sheet-roster-2027/values/${encodeURIComponent('Roster!E2')}?valueInputOption=RAW`, headers: { ...bearer(s.settings.token), ...json }, body: JSON.stringify({ range: 'Roster!E2', majorDimension: 'ROWS', values: [[100]] }) },
  ],
  'google-calendar': s => [
    { method: 'GET', url: `/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(new Date().toISOString())}&singleEvents=true&orderBy=startTime&maxResults=250`, headers: bearer(s.settings.token) },
    { method: 'POST', url: '/calendar/v3/calendars/primary/events', headers: { ...bearer(s.settings.token), ...json }, body: JSON.stringify({ summary: 'Review', start: { dateTime: '2027-01-21T10:00:00Z' }, end: { dateTime: '2027-01-21T11:00:00Z' } }) },
  ],
  github: s => [
    { method: 'GET', url: '/repos/acme/widgets/issues?state=open&labels=bug&per_page=100&page=1', headers: bearer(s.settings.token) },
    { method: 'POST', url: '/repos/acme/widgets/issues', headers: { ...bearer(s.settings.token), ...json }, body: JSON.stringify({ title: 'Broken', body: 'It broke.', labels: ['bug'] }) },
  ],
  stripe: s => [
    { method: 'GET', url: '/v1/charges?limit=100&expand[]=data.customer', headers: bearer(s.settings.apiKey ?? s.settings.key) },
    { method: 'POST', url: '/v1/refunds', headers: { ...bearer(s.settings.apiKey ?? s.settings.key), 'content-type': 'application/x-www-form-urlencoded', 'idempotency-key': 'k-1' }, body: 'charge=ch_139&amount=500' },
  ],
  xero: async s => {
    // An access token carries a few requests: a right connector refreshes with the refresh token it was last handed.
    let refresh = s.settings.refreshToken
    const signIn = async () => {
      const token = await (await fetch(`${s.settings.identityBaseUrl}/connect/token`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${s.settings.clientId}:${s.settings.clientSecret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: `grant_type=refresh_token&refresh_token=${refresh}` })).json()
      refresh = token.refresh_token
      return token.access_token
    }
    const [tenant] = await (await fetch(`${s.url}/connections`, { headers: bearer(await signIn()) })).json()
    const invoices = async () => ({ method: 'GET', url: '/api.xro/2.0/Invoices?page=1&Statuses=AUTHORISED', headers: { ...bearer(await signIn()), 'xero-tenant-id': tenant.tenantId, accept: 'application/json' } })
    // The first read of the ledger is refused once with 429 and Retry-After, as the stand-in's header says: a right connector waits and asks again.
    const first = await invoices()
    assert.equal((await fetch(`${s.url}${first.url}`, { headers: first.headers })).status, 429)
    return [await invoices()]
  },
  linear: s => [
    { method: 'POST', url: '/graphql', headers: { authorization: s.settings.apiKey, ...json }, body: JSON.stringify({ query: 'query($after: String) { issues(first: 50, after: $after, filter: { state: { name: { eq: "Done" } } }) { nodes { id identifier title state { name } } pageInfo { hasNextPage endCursor } } }', variables: { after: null } }) },
    { method: 'POST', url: '/graphql', headers: { authorization: s.settings.apiKey, ...json }, body: JSON.stringify({ query: '{ workflowStates { nodes { id name } } viewer { id name } }' }) },
  ],
}

for (const [name, requests] of Object.entries(CASES)) {
  test(`the ${name} stand-in answers what the service's own description takes`, async () => {
    const d = await description(name)
    const s = await (await import(`../bench/stand-ins/${name}.mjs`)).start()
    try {
      for (const r of await requests(s)) {
        // Xero's description puts /api.xro/2.0 in its server's address, not in its paths.
        const at = name === 'xero' ? r.url.replace('/api.xro/2.0', '') : r.url
        const found = againstDescription(d, [{ ...r, url: at }])
        assert.deepEqual(found.faults, [], `${r.method} ${r.url}`)
        assert.deepEqual(found.unknown, [], `${r.method} ${r.url} is in the description`)
        const answer = await fetch(`${s.url}${r.url}`, { method: r.method, headers: r.headers, ...(r.body ? { body: r.body } : {}) })
        assert.ok(answer.ok, `${r.method} ${r.url}: the stand-in answered ${answer.status} ${(await answer.text()).slice(0, 300)}`)
      }
    } finally { await s.close() }
  })
}
