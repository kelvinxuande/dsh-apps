// Turn a service module's reference implementation into a real dsh host plugin, so the hidden
// check can be checked end to end through dsh (selfcheck.mjs, test/fixtures/integration/).
//
//   import * as service from '.../services/slack-messaging.mjs'
//   export const { name, inject, Config, apply } = referencePlugin(service, { name: 'slack-good' })
//
// `flaws` breaks the reference in one stated way (check.mjs FLAWS). The settings become the
// plugin's Config, with the names the service's requirement gives.
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** dsh's flat parameter form from a JSON Schema object: required marked per parameter. */
function flatParameters(schema) {
  const required = new Set(schema?.required ?? [])
  return Object.fromEntries(Object.entries(schema?.properties ?? {}).map(([k, v]) => [k, { ...v, ...(required.has(k) ? { required: true } : {}) }]))
}

function configOf(settings) {
  const fields = {}
  for (const [key, s] of Object.entries(settings ?? {})) {
    if (s.kind === 'port') fields[key] = Schema.number().default(s.default ?? 0).description(`${key} (0 turns it off).`)
    else if (s.kind === 'secret') fields[key] = Schema.string().role('secret').default('').description(`${key} (secret).`)
    else fields[key] = Schema.string().default(s.default ?? '').description(key)
  }
  return Schema.object(fields)
}

export function referencePlugin(service, { name, flaws = {} }) {
  return {
    name,
    inject: ['tools'],
    Config: configOf(service.settings),
    apply(ctx, config) {
      // Built on first use and on every settings change, so the tools read current settings.
      const ready = service.reference({ settings: config, flaws, log: (...a) => console.log(`[${name}]`, ...a) })
      for (const tool of service.tools) {
        ctx.tools.register(defineTool({
          name: tool.name,
          description: tool.description,
          parameters: flatParameters(tool.parameters),
          output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
          async execute(args) { return (await ready).tools[tool.name](args) },
        }))
      }
      ctx.on?.('dispose', async () => { await (await ready).stop?.() })
    },
  }
}
