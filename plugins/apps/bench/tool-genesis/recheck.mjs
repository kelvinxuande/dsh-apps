// Re-run the Tool-Genesis and spec suites' hidden check on the plugins a run's agents built, with the
// current tasks file, runner and scoring. Used when the check itself was fixed after a run.
//
//   node bench/tool-genesis/recheck.mjs <run folder> [task regex]   writes <run>/recheck.json and prints a summary
//
// With a task regex, only the matching runs are re-checked (recheck.json then holds only those).
// Cascaded tools are mapped by MAP_MODEL (default claude-opus-5-5, model-map.mjs, key from
// benchmarks/plugins/apps/.env or ANTHROPIC_API_KEY), or by word overlap with MAP_MODEL=words.
// RECHECK_OUT names the output file instead of recheck.json.
//
// Each run folder keeps the plugin source the agent wrote (built/, no node_modules). For each
// run that installed something, the installed bundle's folder is copied to a fresh work folder,
// absolute paths into the agent's old work folder (now deleted) are pointed at the copy, its
// dependencies are installed, and the check runs as in bench.mjs. The recorded results and
// report.md are left as they were.
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { parse } from 'yaml'
import { findDsh } from '../../lib/runtime.js'
import { checkUnits } from './check.mjs'
import { modelMapper } from './model-map.mjs'
import { judgeKey } from '../tool-judge.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const tasks = [...parse(await readFile(join(here, '..', 'tasks-tool-genesis.yml'), 'utf8')), ...parse(await readFile(join(here, '..', 'tasks-spec.yml'), 'utf8'))]
const mapModel = (process.env.MAP_MODEL ?? 'claude-opus-5-5') === 'words' ? null : (process.env.MAP_MODEL ?? 'claude-opus-5-5')
const mapper = mapModel ? modelMapper({ model: mapModel, apiKey: await judgeKey() }) : undefined
const dsh = findDsh()
const OLD_WORK = /\/(?:private\/)?var\/folders\/[^\s'"`]*?\/apps-bench-[A-Za-z0-9]+\/work\//g

async function textFiles(dir) {
  const out = []
  const walk = async d => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') await walk(p) }
      else if (/\.(m?js|cjs|json|ya?ml|ts)$/.test(e.name)) out.push(p)
    }
  }
  await walk(dir)
  return out
}

async function bundleDir(builtRoot, name) {
  for (const e of await readdir(builtRoot, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue
    const pkg = JSON.parse(await readFile(join(builtRoot, e.name, 'package.json'), 'utf8').catch(() => '{}'))
    if (pkg.name === name) return join(builtRoot, e.name)
  }
}

const run = resolve(process.argv[2])
const rows = []
const only = process.argv[3] ? new RegExp(process.argv[3]) : undefined
for (const f of (await readdir(run)).filter(f => /^(tg|spec)-.*-\d+\.json$/.test(f) && (!only || only.test(f))).sort()) {
  const r = JSON.parse(await readFile(join(run, f), 'utf8'))
  const task = tasks.find(t => t.id === r.task)
  const row = { run: f.replace(/\.json$/, ''), mode: r.mode, recorded: { pass: r.pass, testsPassed: r.check?.testsPassed, tests: r.check?.tests } }
  if (!task || !(r.installed ?? []).length) { rows.push({ ...row, rechecked: { pass: false, why: r.installed?.length ? 'no task' : 'nothing installed' } }); continue }
  const src = await bundleDir(join(run, row.run, 'built'), r.installed[0])
  if (!src) { rows.push({ ...row, rechecked: { pass: false, why: 'installed bundle not in built/' } }); continue }
  const base = await mkdtemp(join(tmpdir(), 'tg-recheck-'))
  try {
    const work = join(base, 'work')
    const dir = join(work, src.split('/').pop())
    await cp(src, dir, { recursive: true })
    for (const p of await textFiles(dir)) {
      const t = await readFile(p, 'utf8')
      if (OLD_WORK.test(t)) await writeFile(p, t.replace(OLD_WORK, `${work}/`))
      OLD_WORK.lastIndex = 0
    }
    if (existsSync(join(dir, 'package.json'))) execFileSync('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir, stdio: 'ignore' })
    const tests = task.check.units.tests
    const { unitRun: u, score: s } = await checkUnits({ dir, dsh, units: task.check.units, mapper })
    rows.push({ ...row, rechecked: { pass: s.pass, testsPassed: s.results.filter(x => x.pass).length, tests: tests.length, passRate: s.passRate, utHard: s.utHard, structF1: s.structF1, missingTools: s.missingTools, ...(s.mapping ? { toolF1: s.mapping.toolF1, argF1: s.mapping.argF1, toolMap: s.mapping.toolMap, mapper: s.mapping.mapper, mapperError: s.mapping.mapperError } : {}), loaded: u.loaded, setupError: u.setupError, failures: s.results.filter(x => !x.pass).slice(0, 5) } })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
  const last = rows.at(-1)
  console.log(`${last.run}: recorded ${last.recorded.pass ? 'pass' : 'fail'} ${last.recorded.testsPassed}/${last.recorded.tests} -> ${last.rechecked.pass ? 'pass' : 'fail'} ${last.rechecked.testsPassed}/${last.rechecked.tests}`)
}
const perMode = {}
for (const x of rows) { const m = (perMode[x.mode] ??= { runs: 0, recorded: 0, rechecked: 0 }); m.runs++; if (x.recorded.pass) m.recorded++; if (x.rechecked.pass) m.rechecked++ }
await writeFile(join(run, process.env.RECHECK_OUT ?? 'recheck.json'), `${JSON.stringify({ note: 'Hidden check re-run on the archived plugins with the current tasks file, runner and scoring (bench/tool-genesis/recheck.mjs).', only: process.argv[3] ?? null, mapper: mapModel ?? 'words', tasksFileSha: Object.fromEntries(await Promise.all(['tasks-tool-genesis.yml', 'tasks-spec.yml'].map(async f => [f, createHash('sha256').update(await readFile(join(here, '..', f))).digest('hex')]))), perMode, rows }, null, 2)}\n`)
console.log(JSON.stringify(perMode))
