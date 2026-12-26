import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePrompts, loadPrompts, promptsPath } from '../lib/prompts.js'

test("the shipped prompts.yml has the persona and every tool's description", async () => {
  const p = parsePrompts(await readFile(new URL('../prompts.yml', import.meta.url), 'utf8'))
  assert.match(p.persona.prefix, /You are Apps Agent/)
  assert.match(p.steps.build, /apps_check/)
  assert.match(p.steps.handover, /Once every bundle of the plan is installed, and not before, stop working/)
  for (const t of ['apps_scaffold', 'apps_check', 'apps_trial', 'apps_verdict', 'apps_plan', 'apps_library', 'apps_page', 'apps_problem', 'apps_look', 'apps_integrations']) assert.ok(p.tools[t].description.length > 40, t)
})

test('a candidate file named by APPS_PROMPTS replaces the shipped one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-prompts-'))
  try {
    const shipped = await readFile(new URL('../prompts.yml', import.meta.url), 'utf8')
    const file = join(dir, 'candidate.yml')
    await writeFile(file, shipped.replace('You are Apps Agent', 'You are Candidate Apps Agent'))
    assert.equal(promptsPath({ APPS_PROMPTS: file }), file)
    assert.match(loadPrompts({ APPS_PROMPTS: file }).persona.prefix, /Candidate Apps Agent/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a prompts file with missing texts or unknown template variables is refused', () => {
  assert.throws(() => parsePrompts('persona: { prefix: x }'), /persona.suffix/)
  const four = Object.fromEntries(['apps_scaffold', 'apps_check', 'apps_trial', 'apps_verdict'].map(t => [t, { description: 'd' }]))
  assert.throws(() => parsePrompts(JSON.stringify({ persona: { prefix: 'On {{model}}', suffix: '' }, tools: four })), /tools.apps_plan.description/)
  const steps = { build: 'b', handover: 'h' }
  const tools = { ...four, apps_plan: { description: 'd' }, apps_library: { description: 'd' }, apps_page: { description: 'd' }, apps_problem: { description: 'd' }, apps_integrations: { description: 'd' } }
  assert.throws(() => parsePrompts(JSON.stringify({ persona: { prefix: 'On {{model}}', suffix: '' }, tools, steps })), /tools.apps_look.description/)
  tools.apps_look = { description: 'd' }
  assert.throws(() => parsePrompts(JSON.stringify({ persona: { prefix: 'Hi {{cwd}}', suffix: '' }, tools, steps })), /\{\{cwd\}\}/)
  assert.throws(() => parsePrompts(JSON.stringify({ persona: { prefix: 'x', suffix: '' }, tools, steps: { build: 'b' } })), /steps\.handover/)
  assert.equal(parsePrompts(JSON.stringify({ persona: { prefix: 'On {{model}}', suffix: '' }, tools, steps })).tools.apps_page.description, 'd')
})
