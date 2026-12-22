#!/usr/bin/env node
// The bundled copy of Creator's preset (upstream/) is only a fallback: at start the
// plugin copies Creator live from the running dsh. This script keeps the fallback
// and the tests' fixture current.
//
//   npm run upstream          report whether upstream/ matches the installed app
//   npm run upstream:refresh  copy Creator's preset from the installed app into upstream/
//
// The installed app is /Applications/DeepSeek Harness.app, or $DSH_APP. Its files sit
// inside app.asar, which only Electron's own Node can read, so the read runs through
// the app binary with ELECTRON_RUN_AS_NODE=1.
import { readFile, writeFile, access } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
export const paths = {
  upstream: join(root, 'upstream', 'cordis.preset.yml'),
  upstreamVersion: join(root, 'upstream', 'version.json'),
}
const exists = p => access(p).then(() => true, () => false)

/** The installed Desktop app's dsh-web-app version and Creator preset text, or null when no app is found. */
export async function readInstalled(app = process.env.DSH_APP || '/Applications/DeepSeek Harness.app') {
  const electron = join(app, 'Contents', 'MacOS', 'DeepSeek Harness')
  if (!(await exists(electron))) return null
  const dir = join(app, 'Contents', 'Resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-web-app')
  const script = `const fs=require('fs');const d=${JSON.stringify(dir)};process.stdout.write(JSON.stringify({version:JSON.parse(fs.readFileSync(d+'/package.json','utf8')).version,text:fs.readFileSync(d+'/presets/cordis.patch.yml','utf8')}))`
  const r = spawnSync(electron, ['-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000 })
  if (r.status !== 0) throw new Error(`could not read Creator's preset from ${app}: ${r.stderr || r.error}`)
  return JSON.parse(r.stdout)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const installed = await readInstalled()
  if (!installed) { console.log('no installed DeepSeek Harness app found (set DSH_APP to its .app path)'); process.exit(0) }
  const bundled = JSON.parse(await readFile(paths.upstreamVersion, 'utf8'))['dsh-web-app']
  const same = installed.version === bundled && installed.text === await readFile(paths.upstream, 'utf8')
  if (process.argv.includes('--refresh')) {
    if (same) { console.log(`upstream/ already matches dsh-web-app ${installed.version}`); process.exit(0) }
    await writeFile(paths.upstream, installed.text)
    await writeFile(paths.upstreamVersion, `${JSON.stringify({ 'dsh-web-app': installed.version }, null, 2)}\n`)
    console.log(`upstream/ updated: dsh-web-app ${bundled} -> ${installed.version}; review with git diff upstream/`)
  } else {
    console.log(same
      ? `upstream/ matches the installed app (dsh-web-app ${installed.version})`
      : `upstream/ is from dsh-web-app ${bundled}, the app ships ${installed.version}: Apps Agent still copies Creator live; run npm run upstream:refresh to update the fallback`)
  }
}
