#!/usr/bin/env node
// Is every tracked file fit to be read by anyone?
//
//   npm run check:public            exit 1 and list what is not
//   npm run check:public -- --all   list every hit, not the first five of a folder
//   node scripts/check-public.mjs --dir <repo>   another repository's tracked files
//
// It reads the files git tracks and looks for what must not be in a public repository:
// a person's home folder, an endpoint ID of somebody's model account, a key, a private
// e-mail address. It does not read git history. Add a rule here when a new kind of private detail turns up;
// do not add an exception for a file, move the detail out of the file.
//
// Words of your own that must never appear (an employer, a machine name, a customer) are not
// written here, since this file is public. Put them one to a line in .check-public-words at the
// root of this repository (git ignores it), or in $CHECK_PUBLIC_WORDS separated by commas. A word
// matches whole, in any case.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const all = process.argv.includes('--all')
const dirAt = process.argv.indexOf('--dir')
const target = dirAt >= 0 && process.argv[dirAt + 1] ? resolve(process.argv[dirAt + 1]) : repo

/** The maintainer's own words: .check-public-words and $CHECK_PUBLIC_WORDS. */
function ownWords() {
  let text = process.env.CHECK_PUBLIC_WORDS?.replaceAll(',', '\n') ?? ''
  try { text += `\n${readFileSync(resolve(repo, '.check-public-words'), 'utf8')}` } catch {}
  return [...new Set(text.split('\n').map(w => w.trim()).filter(w => w && !w.startsWith('#')))]
}
const escaped = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What to look for. `allow` drops a match that is plainly not a private detail. */
const RULES = [
  { name: 'a home folder', find: /\/(?:Users|home)\/([A-Za-z0-9._-]+)/g, allow: m => ['Shared', 'you', 'me', 'user', 'username', 'runner', 'node', 'dsh-apps'].includes(m[1]) || /^[<$.]/.test(m[1]) },
  { name: 'a model endpoint ID', find: /\bep-20\d{12}-[a-z0-9]{4,}\b/g },
  { name: 'an API key', find: /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[A-Z0-9]{16}|xox[bap]-[A-Za-z0-9-]{20,})\b/g, allow: m => /BENCH|ABCDEFGH|1234567890|EXAMPLE|test|fake|placeholder/i.test(m[0]) },
  { name: 'an e-mail address', find: /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g, allow: m => /(^|\.)(example(\.(com|org|net))?|invalid|test)$/i.test(m[1]) || m[0].length < 8 || /users\.noreply\.github\.com$|^(anthropic|ollama|github|npmjs)\.com$/i.test(m[1]) || /\.(png|jpg|svg|js|ts|json|md|yml)$/i.test(m[1]) || /^\d/.test(m[1]) },
  ...ownWords().map(word => ({ name: 'a word of your own list', find: new RegExp(`(?<![A-Za-z0-9])${escaped(word)}(?![A-Za-z0-9])`, 'gi') })),
]

/** The hits in one file's text: [{ rule, line, text }]. */
function scan(text) {
  const hits = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    for (const rule of RULES) {
      for (const m of lines[i].matchAll(rule.find)) {
        if (rule.allow?.(m)) continue
        hits.push({ rule: rule.name, line: i + 1, text: m[0] })
      }
    }
  }
  return hits
}

const files = execFileSync('git', ['ls-files', '-z'], { cwd: target, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean)
const byFolder = new Map()
let total = 0
for (const file of files) {
  let text
  try { text = readFileSync(resolve(target, file), 'utf8') } catch { continue }
  if (text.includes('\u0000')) continue
  const hits = scan(text)
  if (!hits.length) continue
  total += hits.length
  const folder = file.split('/').slice(0, 3).join('/')
  if (!byFolder.has(folder)) byFolder.set(folder, [])
  for (const h of hits) byFolder.get(folder).push(`${file}:${h.line}: ${h.rule}: ${h.text}`)
}
if (!total) { console.log(`check:public: ${files.length} tracked files, nothing private found`); process.exit(0) }
for (const [folder, list] of [...byFolder].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`\n${folder}: ${list.length}`)
  for (const line of all ? list : list.slice(0, 5)) console.log(`  ${line}`)
  if (!all && list.length > 5) console.log(`  … ${list.length - 5} more (--all)`)
}
console.log(`\ncheck:public: ${total} private details in ${byFolder.size} places. This tree is not fit to publish.`)
process.exit(1)
