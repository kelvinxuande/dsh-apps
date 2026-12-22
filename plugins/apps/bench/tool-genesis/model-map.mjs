// Model-based tool mapping for the Cascaded setting, as Tool-Genesis does it: a model reads the
// reference tools and the agent's tools (names, descriptions, parameter schemas) and says which
// agent tool does each reference tool's job, and which argument carries each reference argument.
// score.mjs mapSchema (word overlap) misses tools whose names share no words with the reference
// (`bazi_chart` for `getBaziDetail`); this does not depend on wording.
//
// The answer is cached on disk by a hash of its inputs and the model, so a re-check or a rerun
// maps the same tools the same way, and the cache is kept with the runs, outside git
// (benchmarks/plugins/apps/cache/tool-genesis-map/). Any failure (no key, an API error, an answer that names tools
// that do not exist) falls back to mapSchema, and the result says which mapper decided.
import Anthropic from '@anthropic-ai/sdk'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mapSchema, nestedPaths, fieldsOf } from './score.mjs'

const here = dirname(fileURLToPath(import.meta.url))
export const CACHE_DIR = join(here, '..', '..', '..', '..', 'benchmarks', 'plugins', 'apps', 'cache', 'tool-genesis-map')
export const PROMPT_VERSION = 2
// References with fields inside object or list arguments get the nested-path paragraph and this
// version; flat references keep the version-2 prompt (and their cached answers) unchanged.
export const NESTED_PROMPT_VERSION = 3
const hasNested = gt => gt.some(t => nestedPaths(t.parameters).length > 0)

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tools', 'args'],
  properties: {
    tools: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['reference', 'agent'],
        properties: { reference: { type: 'string' }, agent: { type: 'string', description: 'The agent tool that does this job, or "" when none does.' } },
      },
    },
    args: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['reference_tool', 'reference_arg', 'agent_arg', 'inverted'],
        properties: { reference_tool: { type: 'string' }, reference_arg: { type: 'string' }, agent_arg: { type: 'string', description: 'The argument of the mapped agent tool that carries this value, or "" when none does.' }, inverted: { type: 'boolean', description: 'True only when both are booleans and the agent argument means the opposite (include_x for exclude_x): the value must be negated.' } },
      },
    },
  },
}

const brief = t => ({ name: t.name, description: t.description ?? '', parameters: t.parameters ?? {} })

function prompt(pred, gt) {
  return `You are checking a tool server that an AI agent built from a written requirement. A reference implementation of the same requirement defines the reference tools below. The agent chose its own tool names and parameters.

For each reference tool, say which agent tool does the same job: the one a caller would use to get that reference tool's result. Match on what the tools do (descriptions and parameters), not on how they are named. Each agent tool matches at most one reference tool. When no agent tool does a reference tool's job, answer "" for it. An agent tool that does several reference tools' jobs at once matches only the one it fits best.

Then, for each reference tool you matched, map each of its arguments to the argument of the matched agent tool that carries the same value, or "" when none does. When a boolean argument maps to an agent boolean that means the opposite (the reference's exclude_drafts is the agent's include_drafts), map it and mark it inverted; otherwise inverted is false.
${hasNested(gt) ? `
Some arguments are objects or lists of objects. Map their fields too, as entries whose reference_arg and agent_arg are paths: \`items[].quantity\` is the quantity field of each item of the items list, \`range.from\` the from field of the range object. A field path maps only to a field path of the agent argument that the field's parent maps to (\`items[].quantity\` to \`lines[].units\` when items maps to lines).
` : ''}
Reference tools:
${JSON.stringify(gt.map(brief), null, 1)}

Agent tools:
${JSON.stringify(pred.map(brief), null, 1)}`
}

/** The mapping with the same shape and F1 scores as mapSchema's, from model answers. */
function fromAnswer(answer, pred, gt) {
  const predNames = new Set(pred.map(p => p.name))
  const gtByName = new Map(gt.map(g => [g.name, g]))
  const toolMap = new Map()
  for (const { reference, agent } of answer.tools ?? []) {
    if (!agent) continue
    if (!gtByName.has(reference)) throw new Error(`the answer names a reference tool that does not exist: ${reference}`)
    if (!predNames.has(agent)) throw new Error(`the answer names an agent tool that does not exist: ${agent}`)
    if ([...toolMap.values()].includes(agent)) throw new Error(`the answer maps ${agent} twice`)
    toolMap.set(reference, agent)
  }
  const props = s => Object.keys(s?.properties ?? {})
  const argMap = {}, argInvert = {}
  let argTp = 0, argPred = 0, argGt = 0
  for (const g of gt) {
    const gArgs = props(g.parameters)
    argGt += gArgs.length
    const p = toolMap.get(g.name)
    if (!p) continue
    const pSchema = pred.find(x => x.name === p)?.parameters
    const pArgs = new Set(props(pSchema))
    argPred += pArgs.size
    const m = {}
    for (const a of answer.args ?? []) {
      if (a.reference_tool !== g.name || !a.agent_arg || !gArgs.includes(a.reference_arg) || !pArgs.has(a.agent_arg)) continue
      if (Object.values(m).includes(a.agent_arg)) continue
      m[a.reference_arg] = a.agent_arg
      if (a.inverted === true) (argInvert[g.name] ??= []).push(a.reference_arg)
    }
    argTp += Object.keys(m).length
    // Nested field paths, kept when the field's parent maps to the agent field's parent.
    const gPaths = new Set(nestedPaths(g.parameters).map(x => x.path)), pPaths = new Set(nestedPaths(pSchema).map(x => x.path))
    const parent = path => path.slice(0, path.lastIndexOf('.'))
    const nested = {}
    for (const a of answer.args ?? []) {
      if (a.reference_tool !== g.name || !gPaths.has(a.reference_arg) || typeof a.agent_arg !== 'string' || !a.agent_arg.includes('.')) continue
      const gp = parent(a.reference_arg), pp = parent(a.agent_arg), tail = s => s.replace(/\[\]$/, '')
      const gTop = tail(gp.split(/\.|\[\]\./)[0]), pTop = tail(pp.split(/\.|\[\]\./)[0])
      // The path must exist in the agent's schema, unless that argument does not describe its
      // fields at all (a JSON-encoded string, an object without properties): then the model's
      // reading of the description decides.
      const opaque = !fieldsOf(pSchema?.properties?.[pTop])
      if (!(pPaths.has(a.agent_arg) || opaque)) continue
      if (m[gTop] !== pTop || gp.endsWith('[]') !== pp.endsWith('[]') || Object.values(nested).includes(a.agent_arg)) continue
      nested[a.reference_arg] = a.agent_arg
    }
    argMap[g.name] = { ...m, ...nested }
  }
  const f1 = (tp, np, ng) => (np + ng ? (2 * tp) / (np + ng) : 1)
  return {
    toolMap: Object.fromEntries(toolMap), argMap, argInvert,
    toolF1: +f1(toolMap.size, pred.length, gt.length).toFixed(3),
    argF1: +f1(argTp, argPred, argGt).toFixed(3),
    unmatchedPred: pred.map(p => p.name).filter(n => ![...toolMap.values()].includes(n)),
  }
}

/**
 * A mapper for check.mjs: async (pred, gt) => mapping, with `mapper` ('model' or 'words') and,
 * after a fallback, `mapperError`. `model` and `apiKey` are for the Anthropic API.
 */
export function modelMapper({ model, apiKey, cacheDir = CACHE_DIR, timeoutMs = 90_000 }) {
  const client = apiKey ? new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 2 }) : null
  return async (pred, gt) => {
    const version = hasNested(gt) ? NESTED_PROMPT_VERSION : PROMPT_VERSION
    const key = createHash('sha256').update(JSON.stringify({ v: version, model, pred: pred.map(brief), gt: gt.map(brief) })).digest('hex').slice(0, 24)
    const file = join(cacheDir, `${key}.json`)
    try {
      let answer = JSON.parse(await readFile(file, 'utf8').catch(() => 'null'))?.answer
      if (!answer) {
        if (!client) throw new Error('no API key for the mapping model')
        const response = await client.messages.create({
          model, max_tokens: 16_000,
          output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
          messages: [{ role: 'user', content: prompt(pred, gt) }],
        })
        if (response.stop_reason !== 'end_turn') throw new Error(`the mapping model stopped with ${response.stop_reason}`)
        const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('')
        answer = JSON.parse(text)
        fromAnswer(answer, pred, gt) // validate before caching
        await mkdir(cacheDir, { recursive: true })
        await writeFile(file, `${JSON.stringify({ model, promptVersion: version, reference: gt.map(t => t.name), agent: pred.map(t => t.name), answer }, null, 1)}\n`)
      }
      return { ...fromAnswer(answer, pred, gt), mapper: 'model', mapperModel: model, cacheKey: key }
    } catch (e) {
      return { ...mapSchema(pred, gt), mapper: 'words', mapperError: String(e?.message ?? e).slice(0, 300) }
    }
  }
}
