// Build bench/tasks-spec.yml: written-to-spec servers in Tool-Genesis's format (README.md here).
//
//   node bench/spec/build.mjs
//
// Each server in servers/ gives a requirement, reference tool definitions, a reference
// implementation and test arguments. The expected output of each test is what the reference
// returns (JSON) or "Error: <message>" when it throws. Like the Tool-Genesis suite, each server
// makes two tasks: Oracle (requirement plus tool definitions) and Cascaded (requirement only,
// the agent's tools mapped onto the reference ones). The same check runs both
// (bench/tool-genesis/check.mjs).
import { readdir, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stringify } from 'yaml'

const here = dirname(fileURLToPath(import.meta.url))

export async function loadServers() {
  const servers = []
  for (const f of (await readdir(join(here, 'servers'))).filter(f => f.endsWith('.mjs')).sort()) servers.push(await import(pathToFileURL(join(here, 'servers', f)).href))
  return servers
}

/** The server's tests with the placeholders filled and the reference's outputs as expected. */
export async function referenceTests(s) {
  const fill = s.edgePair ? (([fg, bg]) => v => (v === '__EDGE_FG__' ? fg : v === '__EDGE_BG__' ? bg : v))(s.edgePair()) : v => v
  const out = []
  // A server with state (createImpl) gets a fresh reference for each pass over its tests, which
  // run in order, as the check replays them on one running server.
  const impl = s.createImpl ? s.createImpl() : s.impl
  for (const t of s.tests) {
    const args = Object.fromEntries(Object.entries(t.arguments).map(([k, v]) => [k, fill(v)]))
    let expected
    try { expected = JSON.stringify(await impl[t.tool](structuredClone(args))) } catch (e) { expected = `Error: ${e.message}` }
    out.push({ tool: t.tool, arguments: args, expected })
  }
  return out
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tasks = []
  for (const s of await loadServers()) {
    const tests = await referenceTests(s)
    const toolText = s.tools.map(t => `- \`${t.name}\`: ${t.description}\n  Parameters (JSON Schema): ${JSON.stringify(t.parameters)}`).join('\n')
    const source = { server: s.slug, primary_label: s.label, reference: `bench/spec/servers/${s.slug}.mjs` }
    tasks.push({
      id: `spec-${s.slug}`, level: s.level, split: s.split, suite: 'spec', setting: 'oracle', source,
      prompt: `${s.requirement.trim()}\n\n**Tools to provide** (use exactly these names and parameters):\n${toolText}\n\nBuild this as a plugin for this Harness, with these tools.`,
      check: { units: { tools: s.tools.map(t => t.name), threshold: 0.8, tests } },
    })
    tasks.push({
      id: `spec-${s.slug}-cascaded`, level: 'hard', split: s.split, suite: 'spec', setting: 'cascaded', source,
      prompt: `${s.requirement.trim()}\n\nBuild this as a plugin for this Harness. Design its tools and their parameters yourself.`,
      check: { units: { setting: 'cascaded', reference: s.tools, tools: s.tools.map(t => t.name), threshold: 0.8, tests } },
    })
  }
  const header = `# Written-to-spec servers in Tool-Genesis's format: built by bench/spec/build.mjs from
# bench/spec/servers/*.mjs (requirement, reference tools and implementation, test arguments).
# Expected outputs are the reference's. Do not edit by hand: change the server and rebuild.
`
  await writeFile(join(here, '..', 'tasks-spec.yml'), header + stringify(tasks, { lineWidth: 0 }))
  for (const t of tasks) console.log(`${t.id} [${t.split}]: ${t.check.units.tools.length} tools, ${t.check.units.tests.length} tests`)
}
