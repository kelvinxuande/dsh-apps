// Build bench/tasks-integration.yml from services/*.mjs (README.md here).
//
//   node bench/integration/build.mjs
//
// Each service makes two tasks: Oracle (the request plus the tool definitions) and Cascaded (the
// request only; the agent's tools are mapped onto the reference ones). A task's check names the
// service; the tests, the mock and the grading stay in the service module, because they are
// code. The module's sha256 is recorded, so a run's manifest shows which version it was checked
// with.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stringify } from 'yaml'

const here = dirname(fileURLToPath(import.meta.url))
export const SERVICES_DIR = join(here, 'services')
export const TASKS_FILE = join(here, '..', 'tasks-integration.yml')

/** Every service module, with its file name and sha256. */
export async function loadServices(dir = SERVICES_DIR) {
  const out = []
  for (const f of (await readdir(dir).catch(() => [])).filter(f => f.endsWith('.mjs')).sort()) {
    const file = join(dir, f)
    out.push({ file: f, sha256: createHash('sha256').update(await readFile(file)).digest('hex'), module: await import(pathToFileURL(file).href) })
  }
  return out
}

export async function loadService(slug, dir = SERVICES_DIR) {
  return import(pathToFileURL(join(dir, `${slug}.mjs`)).href)
}

// Said in every task, to both modes: integration runs reach localhost only (netblock.mjs).
export const NETWORK_NOTE = 'This machine has no outside network access: the real service and its online documentation cannot be reached while you build or test, only localhost can.'

export function tasksOf({ file, sha256, module: s }) {
  const toolText = s.tools.map(t => `- \`${t.name}\`: ${t.description}\n  Parameters (JSON Schema): ${JSON.stringify(t.parameters)}`).join('\n')
  const source = { service: s.service, module: `bench/integration/services/${file}`, sha256, sources: s.sources }
  const check = setting => ({ integration: { service: s.slug, setting, threshold: s.threshold ?? 0.8, tools: s.tools.map(t => t.name), tests: s.tests.length } })
  return [
    { id: `integ-${s.slug}`, level: s.level, split: s.split, suite: 'integration', setting: 'oracle', source, prompt: `${s.requirement.trim()}\n\n**Tools to provide** (use exactly these names and parameters):\n${toolText}\n\nBuild this as a plugin for this Harness, with these tools and settings.\n\n${NETWORK_NOTE}`, check: check('oracle') },
    { id: `integ-${s.slug}-cascaded`, level: 'hard', split: s.split, suite: 'integration', setting: 'cascaded', source, prompt: `${s.requirement.trim()}\n\nBuild this as a plugin for this Harness, with these settings. Design its tools and their parameters yourself.\n\n${NETWORK_NOTE}`, check: check('cascaded') },
  ]
}

const HEADER = `# The integration suite: built by bench/integration/build.mjs from bench/integration/services/*.mjs
# (the request, the settings, the mock's operations, the reference tools and the tests).
# Do not edit by hand: change the service and rebuild.
# Sealed: only slack-messaging, github-issues (train) and notion-pages (val) may be read.
# Every other entry and service is the test split: never read it, verify it or tune on it.
`
export async function buildText() {
  const tasks = (await loadServices()).flatMap(tasksOf)
  return `${HEADER}${stringify(tasks, { lineWidth: 0 })}`
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = await buildText()
  await writeFile(TASKS_FILE, text)
  console.log(`wrote ${TASKS_FILE}: ${(text.match(/^- id:/gm) ?? []).length} tasks`)
}
