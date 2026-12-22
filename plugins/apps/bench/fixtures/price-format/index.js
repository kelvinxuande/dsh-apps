/**
 * Price format: Formats an amount as US dollars.
 *
 * Host plugin. It registers one model-facing tool on dsh's tool registry.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'price-format'
export const inject = ['tools']

/** The tool's work, kept separate from registration so tests can call it directly. */
export function formatPrice(amount) {
  const [whole, frac] = Math.abs(amount).toFixed(2).split('.')
  const sign = amount < 0 ? '-' : ''
  return { formatted: `${sign}$${Number(whole).toLocaleString('en-US')}.${frac}` }
}

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'format_price',
    description: 'Format an amount as US dollars, with thousands separators and two decimals (1234.5 -> $1,234.50).',
    parameters: {
      amount: { type: 'number', required: true, description: 'The amount in dollars.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly.
      schema: { type: 'object', additionalProperties: false, properties: { formatted: { type: 'string' } } },
      render: (_args, value) => [{ type: 'text', text: value.formatted }],
    },
    async execute(args) {
      return formatPrice(args.amount)
    },
  }))
}
