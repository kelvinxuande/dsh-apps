/**
 * Word count: Counts the words in a piece of text.
 *
 * Host plugin. It registers one model-facing tool on dsh's tool registry. 
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'word-count'
export const inject = ['tools']

/** The tool's work, kept separate from registration so tests can call it directly. */
export function countWords(text) {
  return { words: text.trim().split(/\s+/).filter(Boolean).length }
}

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'word_count',
    description: 'Count the words in a piece of text. Returns the exact count; use it instead of counting yourself.',
    parameters: {
      text: { type: 'string', required: true, description: 'The text whose words to count.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly.
      schema: { type: 'object', additionalProperties: false, properties: { words: { type: 'integer' } } },
      render: (_args, value) => [{ type: 'text', text: `${value.words} words` }],
    },
    async execute(args) {
      return countWords(args.text)
    },
  }))
}
