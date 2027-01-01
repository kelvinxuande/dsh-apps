import { refundHost } from './approval.js'
import type { ScreenScaffold, ScreenSource } from './scaffold-screen.js'

/** The protected host is checked byte for byte before its independent trial. The presentation can be edited. */
export function refundSource(name: string): string {
  const tool = name.replace(/-/g, '_') + '_run'
  return `import { createHash, randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

export const name = ${JSON.stringify(name)}
export const inject = ['tools']
export const ROUTE = '/${name}/run'
export const Config = Schema.object({
  apiKey: Schema.string().default('').description('Stripe secret key'),
  baseUrl: Schema.string().default('https://api.stripe.com'),
})

const refunds = defineDomain({
  name: 'refunds_' + name.replaceAll('-', '_'), version: 1,
  tables: { operations: domainTable(z.object({
    target: z.object({ charge: z.string(), amount: z.number().int().positive(), currency: z.string() }),
    key: z.string(), at: z.number(), status: z.enum(['unknown', 'pending', 'succeeded']), refund: z.string().optional(),
  })) },
})

${refundHost.toString()}

export function apply(ctx, config = Config({})) {
  let storage
  ctx.inject(['storageDomain'], scoped => {
    scoped.effect(() => {
      const opened = scoped.storageDomain.open(refunds)
      storage = opened.then(domain => domain.table('operations')).catch(() => undefined)
      return () => { storage = undefined; opened.then(domain => domain.close()).catch(() => {}) }
    }, name + '.storage')
  })
  const host = refundHost(config, () => {
    const service = ctx.get?.('userQuestions')
    if (!service?.ask) return undefined
    const agents = [...(ctx.get?.('agents')?.list() ?? [])].filter(agent => agent.session.header.origin !== 'subagent')
    return { ask: service.ask.bind(service), webAgent: agents.length === 1 ? agents[0] : undefined }
  }, { fetch, now: Date.now, createHash, randomUUID, journal: async () => storage })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: '${tool}',
    description: 'List Stripe charges. Preview a charge before asking the user to approve a refund. Only refund with the exact confirmation from that preview. A separate host question must be answered.',
    parameters: {
      action: { type: 'string', description: 'list, preview, cancel or refund' },
      charge: { type: 'string', description: 'The charge ID from the list' },
      confirmation: { type: 'string', description: 'The token from this session’s preview' },
    },
    output: { schema: { type: 'json' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: host.execute,
  })), '${name}.tool')
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: host.handle }), '${name}.route')
  })
}
`
}

export function refundScreen(o: ScreenScaffold): ScreenSource {
  const client = `window.__ModuleLoader__.load({
  id: '${o.name}',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    ${o.styles}
    function App() {
      const [list, setList] = React.useState(null);
      const [preview, setPreview] = React.useState(null);
      const [status, setStatus] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      async function request(input) {
        const response = await fetch('/${o.id}/run', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
        });
        return response.json();
      }
      async function press(action, charge) {
        setBusy(true);
        setStatus('');
        try {
          const result = await request({ action, charge, confirmation: preview?.confirmation });
          setPreview(action === 'preview' && result.confirmation ? result : null);
          if (result.rows) setList(result);
          else if (action !== 'cancel') setStatus(result.summary);
          if (action === 'refund') {
            const refreshed = await request({ action: 'list' }).catch(() => null)
            if (refreshed?.rows) setList(refreshed);
            else setList(null);
          }
        } catch {
          setPreview(null);
          setStatus(action === 'refund' ? 'Outcome unknown. Refresh to check the original refund.' : 'Unable to load charges.');
        } finally { setBusy(false); }
      }
      React.useEffect(() => { press('list'); }, []);
      const button = (text, action, charge) => h('button', {
        className: 'k-button', disabled: busy, onClick: () => press(action, charge),
      }, text);
      return Screen(
        h('div', { className: 'k-head' },
          h('strong', null, list?.summary ?? 'Loading charges'),
          button('Refresh', 'list')),
        h('p', { role: 'status' }, status),
        preview && h('section', { className: 'k-card k-stack' },
          h('p', null, preview.summary),
          h('p', null, 'Approve the exact amount in the host question to issue this refund.'),
          h('div', { className: 'k-row' },
            button('Cancel', 'cancel', preview.target.charge),
            button('Confirm refund', 'refund', preview.target.charge))),
        !preview && list && h('table', { className: 'k-table' },
          h('thead', null, h('tr', null, ['Description', 'Customer', 'Amount', 'Status'].map(text => h('th', { key: text }, text)))),
          h('tbody', null, list.rows.map(row => h('tr', { key: row.charge },
            h('td', null, row.description), h('td', null, row.customer), h('td', null, row.amount),
            h('td', null, row.refunded ? 'Refunded' : row.pending ? 'Pending. Refresh to check.' :
              !list.writable ? 'Refund disabled. Storage unavailable.' :
              row.unknown ? (row.recoverable ? button('Retry original refund', 'preview', row.charge) : 'Unknown. Check Stripe.') :
              button('Refund', 'preview', row.charge)))))));
    }
    ${o.about}
    return { inject: ['slots'], apply(ctx) { ${o.register} } };
  },
});
`
  const test = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, Config } from '../index.js'

test('the tool refuses a direct refund', async () => {
  let tool
  apply({ effect: f => f(), tools: { register: t => { tool = t } }, inject() {} }, Config({ apiKey: 'test' }))
  const result = await tool.execute({ action: 'refund', charge: 'ch_test' }, { agent: {} })
  assert.equal(result.outcome, 'refused')
})
`
  return { index: refundSource(o.name), client, test, owes: [] }
}
