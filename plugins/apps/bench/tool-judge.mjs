// A judge for hidden tool cases whose expected values are not found as written in what the
// bundle's tool returned (recheck-tool.mjs). A model reads only the case's question, its expected
// answer and the tool's own output, never the checking model's answer, and says whether that
// output gives the expected answer: the same value in another form counts, a different value, an
// error or nothing does not.
//
// Answers are cached on disk by a hash of the prompt version, the model and the inputs, and the
// cache is kept with the runs, outside git (benchmarks/plugins/apps/cache/tool-judge/), so a
// re-check on the same machine judges the same output the same way. The key comes from benchmarks/plugins/apps/.env or ANTHROPIC_API_KEY.
import Anthropic from '@anthropic-ai/sdk'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const CACHE_DIR = join(here, '..', '..', '..', 'benchmarks', 'plugins', 'apps', 'cache', 'tool-judge')
export const PROMPT_VERSION = 1
export const DEFAULT_MODEL = 'claude-opus-5-5'

const SCHEMA = {
  type: 'object',
  properties: {
    gives_expected: { type: 'boolean' },
    reason: { type: 'string' },
  },
  required: ['gives_expected', 'reason'],
  additionalProperties: false,
}

const SYSTEM = `You check the output of a plugin's tool for a benchmark. You see the question the tool was used for, the correct answer, and everything the tool returned. Judge only the tool's output, as if you had read it yourself; nothing anyone said about it afterwards counts.

Answer yes when the output itself gives the correct answer, including the same value in another form:
- the same instant in another date or time format (a "T" between date and time, seconds, a "Z" or "+00:00" for UTC);
- a number that rounds to the expected value at the expected value's precision, or one written with thousands separators;
- wording with the same meaning, for example saying a path or item does not exist, is out of range or has no value, when the correct answer is that it is missing.

Answer no when the output gives a different value, an error, nothing, or only part of what is expected; when it gives the value for a different time zone or input than the question asks; or when the correct answer can only be reached by working out something the output does not show.`

export function judgePrompt({ task, expect, expectAll, output }) {
  const correct = expectAll ? `all of: ${expectAll.map(x => JSON.stringify(String(x))).join(', ')}` : `any one of: ${(expect ?? []).map(x => JSON.stringify(String(x))).join(', ')}`
  return `The question the tool was used for:\n${task}\n\nThe correct answer contains ${correct}\n\nEverything the tool returned in this case (one or more calls):\n<tool_output>\n${output}\n</tool_output>\n\nDoes the tool's output itself give the correct answer?`
}

/** async ({ task, expect, expectAll, output }) => { gives_expected, reason, cached } */
export function toolJudge({ apiKey, model = DEFAULT_MODEL, cacheDir = CACHE_DIR, timeoutMs = 120_000 } = {}) {
  const ask = cachedJudge({ name: 'tool judge', field: 'gives_expected', system: SYSTEM, schema: SCHEMA, version: PROMPT_VERSION, maxTokens: 4_000, apiKey, model, cacheDir, timeoutMs })
  return input => ask(judgePrompt(input), { input })
}

/**
 * A model that answers one prompt in `schema`'s shape, with the boolean `field`; this judge and
 * claim-judge.mjs are both one. Answers are cached in `cacheDir` by a hash of the prompt version,
 * the model, the system prompt and the prompt; `kept` is stored beside the answer.
 */
export function cachedJudge({ name, field, system, schema, version, maxTokens, apiKey, model, cacheDir, timeoutMs }) {
  const client = apiKey ? new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 4 }) : null
  return async (prompt, kept = {}) => {
    const key = createHash('sha256').update(JSON.stringify({ v: version, model, system, prompt })).digest('hex').slice(0, 24)
    const file = join(cacheDir, `${key}.json`)
    const hit = JSON.parse(await readFile(file, 'utf8').catch(() => 'null'))
    if (hit?.answer) return { ...hit.answer, cached: true }
    if (!client) throw new Error(`${name}: no ANTHROPIC_API_KEY (benchmarks/plugins/apps/.env or the environment)`)
    const response = await client.messages.create({
      model, max_tokens: maxTokens, system,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: prompt }],
    })
    if (response.stop_reason === 'refusal') throw new Error(`${name}: refused (${response.stop_details?.category ?? 'no category'})`)
    if (response.stop_reason === 'max_tokens') throw new Error(`${name}: answer cut off at max_tokens`)
    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('')
    const answer = JSON.parse(text)
    if (typeof answer[field] !== 'boolean') throw new Error(`${name}: bad answer ${text.slice(0, 200)}`)
    await mkdir(cacheDir, { recursive: true })
    await writeFile(file, `${JSON.stringify({ v: version, model, ...kept, answer }, null, 2)}\n`)
    return { ...answer, cached: false }
  }
}

/** The Anthropic key: benchmarks/plugins/apps/.env, then the environment. */
export async function judgeKey() {
  const env = await readFile(join(here, '..', '..', '..', 'benchmarks', 'plugins', 'apps', '.env'), 'utf8').catch(() => '')
  return env.match(/^ANTHROPIC_API_KEY\s*=\s*['"]?([^'"\n]+)/m)?.[1]?.trim() || process.env.ANTHROPIC_API_KEY
}
