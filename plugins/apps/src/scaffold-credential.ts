/**
 * The files of a connector that needs the user's credential (apps_scaffold kind tool, `credential: true`).
 *
 * dsh draws no form from a plugin's `Config`: a bundle that wants a field on the Plugins page
 * registers its own form in one of the page's slots: `plugins.bundle.config` puts it on the
 * bundle's own page, under its description (dsh-client-ui-plugin-manager, README). A key declared
 * as a secret setting has nowhere to be entered.
 *
 * So the connector ships that form (client.js), and the form hands the key to the host half
 * through one route, which keeps it in dsh's credential store (`ctx.credentials`): out of every
 * configuration file, never sent back to the page, and read again at each call. A trial against a
 * stand-in gives the key as the setting `apiKey`, which wins over the store.
 *
 * The generated sources use no template literals, so this file can hold them as plain text.
 */

const HOST = String.raw`/**
 * __TITLE__: __DESCRIPTION__
 *
 * A connector that needs the user's own credential. Three parts:
 *
 *   the tool        what the agent (and an app that injects this plugin) calls
 *   the credential  kept in dsh's credential store under the name CREDENTIAL; never in a file of
 *                   this bundle, never in the chat, never sent back to the page
 *   the form        client.js: a field on this plugin's page under Plugins, which saves the
 *                   credential through the route below
 *
 * Replace the example tool and the example call with the real ones. Keep keyOf(): it is how every
 * call finds the credential, and what apps_trial's real-service check relies on.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = '__NAME__'
export const inject = ['tools']
/** The name the credential is stored under in dsh's credential store. */
export const CREDENTIAL = '__CREDENTIAL__'
export const ROUTE = '/__ID__/credential'
/** Where the service is called. Replace with the real address. */
export const DEFAULT_ENDPOINT = 'https://api.example.com/v1/echo'

export const Config = Schema.object({
  apiKey: Schema.string().role('secret').default('').description('For a trial only: a key given here is used in place of the saved one. Leave it empty in use; the key is entered on the Plugins page.'),
  endpoint: Schema.string().default(DEFAULT_ENDPOINT).description('Address of the service. Leave it as it is unless you must point at a test server.'),
})

/** The credential for one call: the trial's setting when given, else what the user saved. Undefined when there is none. */
export async function keyOf(ctx, config) {
  const given = String(config?.apiKey ?? '').trim()
  if (given) return given
  const store = ctx.get?.('credentials')
  const hit = store ? await store.resolve(CREDENTIAL) : undefined
  return String(hit?.value ?? '').trim() || undefined
}

export const NO_KEY = 'No API key is saved for __TITLE__. Open Plugins, choose __TITLE__, and save your key in the form on its page.'

/**
 * One call of the service, for every operation to go through. A refusal that says when to come
 * back (429 or 503 with Retry-After) is waited out and the same request sent again, three times at most.
 */
export async function call(doFetch, url, init) {
  for (let tries = 0; ; tries++) {
    const response = await doFetch(url, init)
    const seconds = Number(response.headers.get('retry-after'))
    if (tries === 3 || ![429, 503].includes(response.status) || !(seconds > 0 && seconds <= 60)) return response
    await response.body?.cancel()
    await new Promise(resolve => setTimeout(resolve, seconds * 1000))
  }
}

/** The operation. Tests call it directly with a fetch of their own. */
export async function echo(text, { key, endpoint, fetch: doFetch = fetch }) {
  if (!key) throw new Error(NO_KEY)
  const response = await call(doFetch, endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ text }),
  })
  const raw = await response.text()
  if (response.status === 401 || response.status === 403) throw new Error('The service refused the API key (HTTP ' + response.status + '). Check the key saved for __TITLE__ on the Plugins page.')
  if (!response.ok) throw new Error('The service answered HTTP ' + response.status + ': ' + raw.slice(0, 300))
  return { text: String(JSON.parse(raw).text ?? '') }
}

/**
 * The route the form calls. GET says whether a key is saved (never the key); POST saves one;
 * DELETE removes it. A request must carry JSON, which a page of another origin cannot send
 * without the browser asking first.
 */
export function credentialRoute(ctx) {
  return async function handle(req, res) {
    const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
    try {
      const store = ctx.get?.('credentials')
      if (!store) return reply(503, { error: 'This Harness has no credential store.' })
      if (req.method === 'GET') {
        const info = await store.describe(CREDENTIAL)
        return reply(200, { saved: Boolean(info?.configured) })
      }
      if (!String(req.headers?.['content-type'] ?? '').startsWith('application/json')) return reply(415, { error: 'send JSON' })
      if (req.method === 'DELETE') {
        await store.unset(CREDENTIAL)
        return reply(200, { saved: false })
      }
      if (req.method !== 'POST') return reply(405, { error: 'use GET, POST or DELETE' })
      let body = ''
      for await (const chunk of req) { body += chunk; if (body.length > 20_000) return reply(413, { error: 'the key is too long' }) }
      const value = String(JSON.parse(body || '{}').value ?? '').trim()
      if (!value) return reply(400, { error: 'Enter the key first.' })
      await store.set(CREDENTIAL, value)
      reply(200, { saved: true })
    } catch (error) {
      reply(400, { error: String(error?.message ?? error) })
    }
  }
}

export function apply(ctx, config) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: '__TOOL__',
    description: 'Send a piece of text to the service and return what it answers. Replace with what this connector really does.',
    parameters: {
      text: { type: 'string', required: true, description: 'The text to send.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly.
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } } },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args) {
      // Read at each call, so a key the user has just saved or changed is the one used.
      return echo(args.text, { key: await keyOf(ctx, config), endpoint: config.endpoint || DEFAULT_ENDPOINT })
    },
  })), '__ID__.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server and no page, so the route is optional: the tool still works there.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: credentialRoute(ctx) }), '__ID__.credential-route')
  })
}
`

const CLIENT = String.raw`// __TITLE__: the form for the user's API key, on the Plugins page. dsh draws no form from a
// plugin's settings; a bundle registers its own in the page's "plugins.bundle.config" slot, keyed
// by its package name, and the page shows it on the bundle's own page, under its description. The form sends
// the key to the host half's route and never gets it back: it shows only whether one is saved.
// Name each field with a label a user would read: apps_trial kind "app" finds them by those names.
window.__ModuleLoader__.load({
  id: '__NAME__',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const ROUTE = '/__ID__/credential';
    const send = async (method, body) => {
      const response = await fetch(ROUTE, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(answer.error ?? 'HTTP ' + response.status);
      return answer;
    };
    // dsh's own theme tokens, with a fallback for each: the form follows the light and the dark theme.
    const line = '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.35))';
    const field = { padding: '8px 10px', borderRadius: 8, border: line, background: 'transparent', color: 'inherit', font: 'inherit', minWidth: 0 };
    const button = primary => ({ padding: '6px 14px', borderRadius: 8, font: 'inherit', fontWeight: 500, cursor: 'pointer', border: primary ? '1px solid transparent' : line, background: primary ? 'var(--dsw-alias-label-primary, #111)' : 'transparent', color: primary ? 'var(--dsw-alias-bg-base, #fff)' : 'inherit' });
    const pill = on => ({ fontSize: '0.86em', fontWeight: 500, padding: '2px 8px', borderRadius: 999, border: line, opacity: on ? 1 : 0.7 });
    function KeyForm(props) {
      const [saved, setSaved] = React.useState(null);
      const [value, setValue] = React.useState('');
      const [note, setNote] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      React.useEffect(() => { fetch(ROUTE).then(r => r.json()).then(a => setSaved(Boolean(a.saved))).catch(() => setSaved(false)); }, []);
      const status = saved === null ? 'Checking...' : saved ? 'An API key is saved' : 'No API key is saved yet';
      if (props.view === 'summary') return status;
      const run = async (method, body, done) => {
        setBusy(true); setNote('');
        try { const answer = await send(method, body); setSaved(Boolean(answer.saved)); setValue(''); setNote(done); }
        catch (error) { setNote('Could not do that: ' + error.message); }
        finally { setBusy(false); }
      };
      const idle = busy || !value.trim();
      return h('form', { style: { display: 'grid', gap: 12, maxWidth: 560, padding: 16, margin: '16px 0', border: line, borderRadius: 12 }, onSubmit: event => { event.preventDefault(); run('POST', { value }, 'Saved. The next call uses it.'); } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
          h('strong', { style: { fontSize: '1.07em' } }, 'Your API key'),
          h('span', { role: 'status', style: pill(saved) }, status)),
        h('label', { style: { display: 'grid', gap: 6, fontSize: '0.93em' } }, 'API key',
          h('input', { type: 'password', autoComplete: 'off', value, placeholder: saved ? 'Enter a new key to replace the saved one' : 'Paste your key', onChange: event => setValue(event.target.value), style: field })),
        h('div', { style: { fontSize: '0.86em', opacity: 0.7, lineHeight: 1.5 } }, 'Kept in this Harness\'s credential store. It is never shown again, never written to a settings file, and never sent to the chat.'),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h('button', { type: 'submit', disabled: idle, style: Object.assign(button(true), idle ? { opacity: 0.4, cursor: 'default' } : null) }, saved ? 'Replace key' : 'Save key'),
          saved ? h('button', { type: 'button', disabled: busy, onClick: () => run('DELETE', {}, 'Removed.'), style: button(false) }, 'Remove key') : null,
          h('output', { 'aria-live': 'polite', style: { fontSize: '0.93em', opacity: 0.8 } }, note)));
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', key: '__NAME__',
        }, KeyForm));
      },
    };
  },
});
`

const TEST = String.raw`import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

/** A credential store as dsh's is used here: describe says whether one is set, never its value. */
const store = () => {
  const kept = new Map()
  return { kept, resolve: async ref => kept.has(ref) ? { value: kept.get(ref), source: 'store' } : undefined, describe: async ref => ({ configured: kept.has(ref), writable: true }), set: async (ref, value) => { kept.set(ref, value) }, unset: async ref => { kept.delete(ref) } }
}
const ctxWith = credentials => ({ get: name => name === 'credentials' ? credentials : undefined })

test('the plugin registers __TOOL__, and its credential route when dsh has a web server', () => {
  const tools = [], routes = []
  plugin.apply({
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    get: () => undefined,
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }, plugin.Config({}))
  assert.deepEqual(tools.map(t => t.name), ['__TOOL__'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
})

test('the key is the saved one, a trial\'s setting wins over it, and with neither the user is told where to enter it', async () => {
  const credentials = store()
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), undefined)
  await assert.rejects(plugin.echo('hi', { key: undefined, endpoint: 'http://x' }), /Open Plugins/)
  credentials.kept.set(plugin.CREDENTIAL, 'saved-key')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({})), 'saved-key')
  assert.equal(await plugin.keyOf(ctxWith(credentials), plugin.Config({ apiKey: 'trial-key' })), 'trial-key')
})

test('a call carries the key, and a refused key is said in words', async () => {
  const seen = []
  const ok = async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ text: 'HI' }), { status: 200 }) }
  assert.deepEqual(await plugin.echo('hi', { key: 'k1', endpoint: 'http://x/echo', fetch: ok }), { text: 'HI' })
  assert.equal(seen[0].init.headers.authorization, 'Bearer k1')
  const answers = [new Response('slow down', { status: 429, headers: { 'retry-after': '0.01' } }), Response.json({ text: 'HI' })]
  assert.deepEqual(await plugin.echo('hi', { key: 'k1', endpoint: 'http://x', fetch: async () => answers.shift() }), { text: 'HI' }, 'a refusal that says when to come back is waited out')
  await assert.rejects(plugin.echo('hi', { key: 'bad', endpoint: 'http://x', fetch: async () => new Response('no', { status: 401 }) }), /refused the API key/)
})

test('the form\'s route saves, reports and removes the key, and never returns it', async () => {
  const credentials = store()
  const handle = plugin.credentialRoute(ctxWith(credentials))
  const call = async (method, body, type = 'application/json') => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), { method, headers: { 'content-type': type } })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.text = text; this.body = JSON.parse(text) } }
    await handle(req, res)
    return res
  }
  assert.deepEqual((await call('GET')).body, { saved: false })
  const saved = await call('POST', JSON.stringify({ value: ' my-secret-key ' }))
  assert.deepEqual(saved.body, { saved: true })
  assert.equal(credentials.kept.get(plugin.CREDENTIAL), 'my-secret-key')
  const read = await call('GET')
  assert.deepEqual(read.body, { saved: true })
  assert.ok(!read.text.includes('my-secret-key'))
  assert.equal((await call('POST', JSON.stringify({ value: '' }))).statusCode, 400)
  assert.equal((await call('POST', 'value=x', 'application/x-www-form-urlencoded')).statusCode, 415, 'a form of another page cannot save a key')
  assert.deepEqual((await call('DELETE', '{}')).body, { saved: false })
  assert.equal(credentials.kept.size, 0)
})
`

export interface CredentialNames { name: string; id: string; tool: string; title: string; description: string }

/** The name a connector's credential is stored under: the package name in capitals, then _API_KEY. */
export const credentialName = (id: string) => `${id.replace(/-/g, '_').toUpperCase()}_API_KEY`

/** index.js, client.js and the test of a connector with a credential, with the bundle's names put in. */
export function credentialSources(n: CredentialNames): { host: string; client: string; test: string } {
  // A title or description may hold a quote or an asterisk-slash; they go into comments and quoted strings.
  const safe = (s: string) => s.replace(/\\/g, '').replace(/'/g, '’').replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ')
  const fill = (text: string) => text
    .replaceAll('__NAME__', n.name).replaceAll('__ID__', n.id).replaceAll('__TOOL__', n.tool)
    .replaceAll('__CREDENTIAL__', credentialName(n.id)).replaceAll('__TITLE__', safe(n.title)).replaceAll('__DESCRIPTION__', safe(n.description))
  return { host: fill(HOST), client: fill(CLIENT), test: fill(TEST) }
}
