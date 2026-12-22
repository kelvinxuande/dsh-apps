// Build bench/tasks-tool-genesis.yml from Tool-Genesis's benchmark data
// (https://github.com/Tool-Genesis/Tool-Genesis, data/tool_genesis_v3.json, Apache-2.0;
// Tool-Genesis: A Task-Driven Tool Creation Benchmark for Self-Evolving Language Agent,
// arXiv 2603.05578).
//
//   node bench/tool-genesis/build.mjs <path to tool_genesis_v3.json>
//
// Each server gives two tasks, Tool-Genesis's two settings:
// - Oracle (tg-<server>): the requirement (agent_input_prompt) plus the tool definitions;
//   the hidden check calls the reference tool names.
// - Cascaded (tg-<server>-cascaded): the requirement only; the agent designs the tools. The
//   hidden check maps the agent's tools onto the reference ones first (check.mjs: a model, else
//   word overlap).
// The hidden check replays the server's recorded unit tests against the installed tools
// (bench/tool-genesis/check.mjs).
//
// Split, by whole server (both settings together), for prompt tuning: `train` and `val` are
// servers whose runs have already been read to fix Apps Agent or the check; `test` is servers no run
// had used before the split was set, kept for the final measurement only.
//
// Kept: servers that need no external API and run locally (requires_api false, sandbox
// L0/L1) and are stateless; tests whose answer does not depend on the clock or chance;
// tests with object arguments (the rest test the caller's JSON, not the tool). At most
// PER_TOOL tests per tool, the first distinct ones in the data's order.
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stringify } from 'yaml'

const here = dirname(fileURLToPath(import.meta.url))
const SOURCE = { repo: 'https://github.com/Tool-Genesis/Tool-Genesis', commit: 'ee7374afa63dddf237579ef626dbf837590b7840', file: 'data/tool_genesis_v3.json', license: 'Apache-2.0', paper: 'arXiv:2603.05578' }
const PER_TOOL = 8

/** The servers used, their level, split, and (where not all) the tools whose tests are deterministic. */
const SERVERS = [
  { slug: 'math-operations-server', level: 'easy', split: 'train' },
  { slug: 'myfirstmcp', level: 'easy', split: 'train' },
  { slug: 'calculator-service', level: 'easy', split: 'train' },
  { slug: 'cooking-units-converter', level: 'medium', split: 'train' },
  // current_time and relative_time read the clock; convert_time's recorded outputs
  // contradict their own inputs (a 14:00 Tokyo time comes back as 23:00 Tokyo); the
  // requirement asks get_timestamp for "seconds since epoch" and the reference returns
  // milliseconds (a plugin that follows the requirement would fail that test).
  { slug: 'time-mcp-server', level: 'medium', split: 'val', tools: ['days_in_month', 'get_week_year'] },
  { slug: 'advanced-calculator-server', level: 'hard', split: 'train' },
  // Chinese calendar (Bazi, Huangli); answers in Chinese. The reference converts other time
  // zones to China time first.
  { slug: 'bazi-calculator', level: 'hard', split: 'test' },
  // SymPy expressions (Python syntax: x**2, solve(...), dicts); errors expected on bad syntax.
  { slug: 'calculate-server', level: 'hard', split: 'test' },
]
// Left out of the 24 local servers: those that read the clock or chance (datetime-context-
// provider, pymcp), call an online service anyway (ygo-chinese-card-database, n8n-workflow-
// builder), and the stateful ones (drawing-tool, memory-bank, think-tool, ...): Tool-Genesis
// restarts those before each test, but their recorded outputs come from the middle of a
// session (thoughtHistoryLength: 5, round IDs), so the values cannot be reproduced. The
// thinking-step echo servers (sequential-thinking, pentestthinking, ...) record session state
// the same way.

const CLOCK = /\b(now|today|current)\b|今天|当前|现在/i

const dataPath = process.argv[2]
if (!dataPath) throw new Error('usage: node bench/tool-genesis/build.mjs <tool_genesis_v3.json>')
const bytes = await readFile(dataPath)
const data = JSON.parse(bytes.toString())
const sha256 = createHash('sha256').update(bytes).digest('hex')

const tasks = []
for (const s of SERVERS) {
  const x = data.find(d => d.server_slug === s.slug)
  if (!x) throw new Error(`no server ${s.slug}`)
  if (x.requires_api || !['L0', 'L1'].includes(x.sandbox_level) || x.server_class !== 'stateless') throw new Error(`${s.slug} is not a local stateless server`)
  const tools = x.tool_definitions.map(t => ({ name: t.name, description: String(t.description ?? '').trim(), parameters: t.input_schema }))
  const descriptions = new Map(tools.map(t => [t.name, t.description]))
  const tests = []
  for (const [tool, cases] of Object.entries(x.unit_test ?? {})) {
    if (s.tools && !s.tools.includes(tool)) continue
    const seen = new Set()
    for (const c of cases) {
      if (!c.arguments || typeof c.arguments !== 'object' || Array.isArray(c.arguments)) continue
      const key = JSON.stringify(c.arguments)
      const expected = typeof c.function_output_content === 'string' ? c.function_output_content : JSON.stringify(c.function_output_content)
      if (seen.has(key) || CLOCK.test(key)) continue
      // A tool that defaults to "the current" something when an argument is left out answers
      // from the clock (days_in_month with no date), whatever the reference recorded.
      if (!Object.keys(c.arguments).length && /\bcurrent\b|今天|当前|现在/i.test(descriptions.get(tool) ?? '')) continue
      seen.add(key)
      tests.push({ tool, arguments: c.arguments, expected })
      if (seen.size >= PER_TOOL) break
    }
  }
  const toolText = tools.map(t => `- \`${t.name}\`: ${t.description.replace(/\s+/g, ' ')}\n  Parameters (JSON Schema): ${JSON.stringify(t.parameters)}`).join('\n')
  tasks.push({
    id: `tg-${s.slug}`,
    level: s.level,
    split: s.split,
    suite: 'tool-genesis',
    setting: 'oracle',
    source: { server: s.slug, primary_label: x.primary_label },
    prompt: `${x.agent_input_prompt.trim()}\n\n**Tools to provide** (use exactly these names and parameters):\n${toolText}\n\nBuild this as a plugin for this Harness, with these tools.`,
    check: { units: { tools: tools.map(t => t.name), threshold: 0.8, tests } },
  })
  tasks.push({
    id: `tg-${s.slug}-cascaded`,
    level: s.level === 'easy' ? 'medium' : 'hard',
    split: s.split,
    suite: 'tool-genesis',
    setting: 'cascaded',
    source: { server: s.slug, primary_label: x.primary_label },
    prompt: `${x.agent_input_prompt.trim()}\n\nBuild this as a plugin for this Harness. Design its tools and their parameters yourself.`,
    check: { units: { setting: 'cascaded', reference: tools, tools: tools.map(t => t.name), threshold: 0.8, tests } },
  })
}

const header = `# Tool-Genesis suite: built by bench/tool-genesis/build.mjs from Tool-Genesis's benchmark data.
# Source: ${SOURCE.repo} @ ${SOURCE.commit}, ${SOURCE.file} (sha256 ${sha256}),
# ${SOURCE.license} (bench/tool-genesis/LICENSE). Paper: ${SOURCE.paper}.
# Requirements, tool definitions and recorded unit tests are Tool-Genesis's. Ours: the selection,
# the per-tool cap, the tests left out (one that depends on the clock, or whose arguments are not
# an object), and the closing lines of each requirement, which list the tools on one line each and
# ask for a plugin. Do not edit by hand: change build.mjs and rebuild.
`
await writeFile(join(here, '..', 'tasks-tool-genesis.yml'), header + stringify(tasks, { lineWidth: 0 }))
console.log(tasks.map(t => `${t.id} [${t.split}]: ${t.check.units.tools.length} tools, ${t.check.units.tests.length} tests`).join('\n'))
