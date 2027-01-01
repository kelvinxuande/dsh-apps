// A development check of the screen, retry and saved state. The canned model never supplies a scored run.
import { createServer } from 'node:http'
import { cp, readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, basename } from 'node:path'
import { parse, stringify } from 'yaml'
import { checkScreen } from './app-check.mjs'
import { findDsh } from '../lib/runtime.js'
import { mutantsOf } from '../lib/mutants.js'
import { runTrial } from '../lib/trial.js'

const retryCopy = process.argv.includes('--retry-copy')
const dirs = process.argv.slice(2).filter(arg => arg !== '--retry-copy')
if (!dirs.length) throw new Error('Usage: node bench/show-hn-rehearsal.mjs <installed connector directory> <app directory>')
const { check } = parse(await readFile(new URL('tasks-app.yml', import.meta.url), 'utf8')).find(t => t.id === 'app-show-hn-digest')
const profile = await mkdtemp(join(tmpdir(), 'apps-hn-model-'))
let calls = 0
const titles = new Set()
const progress = []
const started = Date.now()
const model = createServer(async (req, res) => {
  try {
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    const request = JSON.parse(Buffer.concat(parts).toString())
    const content = request.messages.findLast(m => m.role === 'user')?.content
    const text = typeof content === 'string' ? content : content?.map(part => part.text).join('\n')
    const title = text?.match(/^(?:Post title|Title): (.+)$/mi)?.[1]
    if (!title) throw new Error('Expected a post title')
    titles.add(title)
    const reply = title.slice(0, 100) + '\nA project shared with readers.'
    const chunk = { id: 'local-' + ++calls, model: 'fixture', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000) }
    res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
    for (const [delta, finish_reason] of [[{ role: 'assistant', content: reply }, null], [{}, 'stop']]) {
      res.write('data: ' + JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
    progress.push({ call: calls, elapsedMs: Date.now() - started })
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'Expected a summary request with a post title' } }))
  }
})
try {
  await new Promise((ready, fail) => model.once('error', fail).listen(0, '127.0.0.1', ready))
  const provider = {
    displayName: 'Local fixture', api: 'openai-completions', apiKeyEnv: 'APPS_REHEARSAL_KEY',
    baseURL: 'http://127.0.0.1:' + model.address().port + '/v1',
    models: [{ id: 'fixture', name: 'Fixture', inputModalities: ['text'] }],
  }
  await writeFile(join(profile, 'cordis.patch.yml'), stringify([
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { fixture: provider } } },
    { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model', config: { provider: 'fixture', model: 'fixture' } },
  ]))
  const bundles = dirs.map(dir => ({ dir: resolve(dir), name: basename(dir) }))
  const options = { dsh: findDsh(), sourceProfileDir: profile, resolveKey: async () => 'local-only', descriptions: async () => [] }
  let beforeReopen
  const trial = args => runTrial({ ...args, afterStep: (step, index) => {
    args.afterStep?.(step, index)
    if (step.action === 'open' && step.path === '/') beforeReopen = calls
  } })
  const result = await checkScreen(check.screen, bundles, { ...options, trial })
  const ok = result.pass && calls === 20 && titles.size === 20 && beforeReopen === calls
  console.log(JSON.stringify({ rehearsal: true, ok, steps: result.stepsPassed, total: result.stepsTotal, calls, distinct: titles.size,
    afterReopen: beforeReopen === undefined ? undefined : calls - beforeReopen, progress, problems: result.serviceProblems, why: result.setupError ?? result.why }))
  if (!ok) process.exitCode = 1
  if (ok && retryCopy) {
    const app = bundles.at(-1)
    const source = await readFile(join(app.dir, 'client.js'), 'utf8')
    const mutant = mutantsOf([{ file: 'client.js', text: source }], 100).find(m => m.control?.label === 'Retry summary')
    if (!mutant) throw new Error('No Retry summary handler found in the app.')
    const dir = join(profile, app.name)
    await cp(app.dir, dir, { recursive: true })
    await writeFile(join(dir, mutant.file), mutant.text)
    const click = check.screen.steps.findIndex(s => s.text === 'Retry summary')
    const steps = check.screen.steps.slice(0, click + 2)
    // The local model responds immediately. Only the copy's final wait can be shorter.
    steps[click + 1] = { ...steps[click + 1], within: 2 }
    const broken = await checkScreen({ ...check.screen, steps }, [...bundles.slice(0, -1), { ...app, dir }], { ...options, primaryOnly: true })
    const caught = broken.loaded && !broken.pass && broken.stepsPassed === click + 1 && broken.setupError?.includes('20 of 20 summarised')
    console.log(JSON.stringify({ retryCopy: true, caught, steps: broken.stepsPassed, failure: broken.setupError?.slice(0, 150) }))
    if (!caught) process.exitCode = 1
  }
} finally {
  model.close()
  await rm(profile, { recursive: true, force: true })
}
