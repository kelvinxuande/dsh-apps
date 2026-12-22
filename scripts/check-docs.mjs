#!/usr/bin/env node
// Do the docs still match the tree, and do they say what is true now rather than how it came to be?
//
//   npm run check:docs     exit 1 and list each problem as file:line
//
// It reads the Markdown files git tracks, except what this repo does not write by hand: the
// playbook's entries, which only Apps Agent's builds write (patterns/, templates/), the copy of
// Creator's preset (upstream/), and test fixtures. It finds:
//   - a link to a file that is not tracked, or to a heading that is not there;
//   - a path in backticks to a folder (`x/`) or to a code or text file (`src/x.ts`) that is not in
//     the tree, checked when its first folder is beside the doc or above it, unless git ignores it;
//   - history in a doc that should state only what is true now: a date, "in one build", "the first
//     build", a session id. That belongs in the commit message and CHANGELOG.md. Not read for it:
//     the changelog, and a guide's `checked:` line, the one date a guide carries;
//   - a link to one issue or to a search of the issues, in a doc, and `issue #<n>` in a code comment:
//     work to do is not written in this repository (docs/development.md, Rules);
//   - the same build stories in a code comment (a .ts, .mjs, .sh, .py or .yml line that starts as one);
//   - a script nothing names: a .mjs, .sh or .py under scripts/ or a plugin's scripts/ or bench/
//     whose file name no other tracked file holds (the changelog and the playbook aside).
// Fix the doc or the tree. Add a rule here when a new kind of drift turns up; no exception for a file.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20 })
const tracked = git('ls-files').split('\n').filter(Boolean)
const files = new Set(tracked)
const dirs = new Set(tracked.flatMap(f => f.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))
const inTree = p => files.has(p) || dirs.has(p)

const NOT_OURS = [/\/playbook\/[^/]+\/(patterns|templates)\//, /\/test\/fixtures\//, /\/upstream\//]
const KEEPS_HISTORY = [/(^|\/)CHANGELOG\.md$/]
const CHECKED = /^checked: /
const docs = tracked.filter(f => f.endsWith('.md') && !NOT_OURS.some(r => r.test(f)) && existsSync(join(repo, f)))

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens. */
const slug = text => text.trim().toLowerCase().replace(/<[^>]+>/g, '').replace(/[`*_~]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
const anchorCache = new Map()
function anchors(file) {
  if (!anchorCache.has(file)) {
    const seen = new Map()
    const out = new Set()
    let fence = false
    for (const line of readFileSync(join(repo, file), 'utf8').split('\n')) {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence
      const h = !fence && /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
      if (!h) continue
      const base = slug(h[1])
      const n = seen.get(base) ?? 0
      seen.set(base, n + 1)
      out.add(n ? `${base}-${n}` : base)
    }
    anchorCache.set(file, out)
  }
  return anchorCache.get(file)
}

/** History in a doc that should say only what is true now. */
const HISTORY = [
  { name: 'a date', find: /\b20\d\d-[01]\d-[0-3]\d\b/g },
  { name: 'a build story', find: /\b(?:in|from|by) (?:one|a single|the first|the last) builds?\b|\bthe first build\b/gi },
  { name: 'a session id', find: /\bsession-[0-9a-f]{8}-[0-9a-f]{4}-/g },
]

const ignored = new Set()
function isIgnored(paths) {
  const todo = [...new Set(paths)].filter(p => !ignored.has(p))
  if (!todo.length) return
  try {
    const out = execFileSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: repo, input: todo.join('\n'), encoding: 'utf8' })
    for (const p of out.split('\n').filter(Boolean)) ignored.add(p)
  } catch (e) { for (const p of String(e.stdout ?? '').split('\n').filter(Boolean)) ignored.add(p) }
}

const problems = []
const say = (file, line, text) => problems.push(`${file}:${line}: ${text}`)
const pathish = /^(?![a-z]+:)(?!~)[A-Za-z0-9_.@-][A-Za-z0-9_.@/-]*$/
const CODE_EXT = new Set(['.md', '.mjs', '.js', '.cjs', '.ts', '.tsx', '.sh', '.py', '.yml', '.yaml', '.json', '.toml'])
const unresolvedPaths = []

for (const doc of docs) {
  const here = posix.dirname(doc)
  const bases = []
  for (let d = here; ; d = posix.dirname(d)) { bases.push(d === '.' ? '' : d); if (d === '.' || d === '') break }
  const lines = readFileSync(join(repo, doc), 'utf8').split('\n')
  let fence = false
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return }
    if (fence) return
    // Links: [text](target) to a tracked file, and to a heading in it.
    const prose = line.replace(/`[^`\n]*`/g, '')
    for (const m of prose.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1]
      if (/^[a-z]+:/i.test(target)) continue
      const [path, anchor] = target.split('#')
      const file = path ? posix.normalize(posix.join(here, decodeURIComponent(path))).replace(/\/$/, '') : doc
      if (path && !inTree(file)) { say(doc, i + 1, `link to ${target}: ${file} is not tracked`); continue }
      if (anchor && file.endsWith('.md') && !anchors(file).has(anchor.toLowerCase())) say(doc, i + 1, `link to ${target}: ${file} has no heading #${anchor}`)
    }
    // Paths in backticks.
    for (const m of line.replace(/\]\([^)]*\)/g, '').matchAll(/`([^`\n]+)`/g)) {
      const token = m[1].replace(/[:,.]$/, '')
      if (!pathish.test(token) || token.includes('..')) continue
      const parts = token.replace(/\/$/, '').split('/')
      // A path of two parts or more, to a folder or to a file of a kind this repo writes. A bare
      // name (`report.json`) is mostly something a run writes, and an image is often yours to add.
      if (parts.length < 2 || !(token.endsWith('/') || CODE_EXT.has(extname(token)))) continue
      const rooted = bases.map(b => posix.join(b, parts.join('/'))).filter(Boolean)
      const starts = bases.filter(b => inTree(posix.join(b, parts[0])))
      if (!starts.length) continue
      if (rooted.some(inTree)) continue
      unresolvedPaths.push({ doc, line: i + 1, token, candidates: starts.map(b => posix.join(b, parts.join('/'))) })
    }
    // Work to do is not written here: no doc points at an issue.
    for (const m of line.matchAll(/\/issues\/\d+|\/issues\?q=/g)) say(doc, i + 1, `a link to an issue ("${m[0]}"): say the limit as a fact here, and keep work to do out of the repository`)
    // History.
    if (!KEEPS_HISTORY.some(r => r.test(doc)) && !CHECKED.test(line)) {
      for (const rule of HISTORY) for (const m of prose.matchAll(rule.find)) say(doc, i + 1, `${rule.name} ("${m[0]}"): say what is true now; the story goes in the commit message`)
    }
  })
}

// History in a code comment: the same build stories, and the phrases a story starts with. Dates
// are left alone here, since code cites a source's version or a test's day.
const CODE_HISTORY = [HISTORY[1], HISTORY[2], { name: 'an issue', find: /\bissue #\d+\b/gi }, { name: 'a story', find: /\b(?:an? (?:agent|build|session|run|trial)|Apps Agent) once\b|\bseen once\b|\ban earlier version\b|\bbefore this\b|\bas before\b|\bused to (?:be|show|let|hide|say)\b/gi }]
const comment = /^\s*(?:\/\/|#|\*|\/\*)/
for (const file of tracked.filter(f => /\.(?:ts|tsx|mjs|js|cjs|sh|py|ya?ml)$/.test(f) && !NOT_OURS.some(r => r.test(f)) && !KEEPS_HISTORY.some(r => r.test(f)) && f !== 'scripts/check-docs.mjs' && existsSync(join(repo, f)))) {
  readFileSync(join(repo, file), 'utf8').split('\n').forEach((line, i) => {
    if (!comment.test(line)) return
    for (const rule of CODE_HISTORY) for (const m of line.matchAll(rule.find)) say(file, i + 1, `${rule.name} in a comment ("${m[0]}"): say what is true now; the story goes in the commit message`)
  })
}

// A path git ignores (a build's lib/, your own profiles/desktop/) is fine to name.
isIgnored(unresolvedPaths.flatMap(u => u.candidates.flatMap(c => [c, `${c}/`])))
for (const u of unresolvedPaths) if (!u.candidates.some(c => ignored.has(c) || ignored.has(`${c}/`))) say(u.doc, u.line, `\`${u.token}\` is not in the tree`)

// Scripts nothing names.
const scripts = tracked.filter(f => /\.(mjs|sh|py)$/.test(f) && existsSync(join(repo, f)) && /^(scripts\/|plugins\/[^/]+\/(scripts|bench)\/)/.test(f))
const texts = new Map(tracked.filter(f => !/\.(svg|png|wav|mp3|lock)$|package-lock\.json$/.test(f) && existsSync(join(repo, f))).map(f => [f, readFileSync(join(repo, f), 'utf8')]))
for (const script of scripts) {
  const name = basename(script)
  const stem = name.replace(/\.[^.]+$/, '')
  const named = [...texts].some(([f, text]) => f !== script && !KEEPS_HISTORY.some(r => r.test(f)) && !f.includes('/playbook/') && (text.includes(name) || new RegExp(`['"/]${stem}(\\.js)?['"]`).test(text)))
  if (!named) say(script, 1, 'no other tracked file names this script: remove it, or say in a README what it is for')
}

if (problems.length) {
  console.error(`check:docs: ${problems.length} problem${problems.length === 1 ? '' : 's'}\n${problems.map(p => `  ${p}`).join('\n')}`)
  process.exit(1)
}
console.log(`check:docs: ${docs.length} docs and ${scripts.length} scripts, nothing out of step`)
