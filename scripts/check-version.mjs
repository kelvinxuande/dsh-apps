#!/usr/bin/env node
// A release has one version (docs/versioning.md). This checks what a file can show:
//
//   npm run check:version          both plugins' package.json and package-lock.json name the same version
//   npm run check:version v0.2.0   and that version is the tag's (a tag is v<version>)
//
// test.yml runs it on every push and pull request, and with the tag's name when a tag v* is pushed;
// release.yml runs it with the tag it releases.
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PLUGINS = ['plugins/apps', 'plugins/whitelabel']
const tag = process.argv[2]
const found = []
for (const plugin of PLUGINS) {
  for (const file of ['package.json', 'package-lock.json']) {
    found.push([`${plugin}/${file}`, JSON.parse(await readFile(join(repo, plugin, file), 'utf8')).version])
  }
}
const problems = []
const version = found[0][1]
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? '')) problems.push(`${found[0][0]}: "${version}" is not a version`)
for (const [file, v] of found) if (v !== version) problems.push(`${file} says ${v}; ${found[0][0]} says ${version}`)
if (tag && tag !== `v${version}`) problems.push(`the tag is ${tag}; the plugins are at ${version}, so the tag would be v${version}`)
if (problems.length) {
  for (const p of problems) console.error(`check:version: ${p}`)
  process.exit(1)
}
console.log(`check:version: both plugins are at ${version}${tag ? `, as the tag ${tag} says` : ''}`)
