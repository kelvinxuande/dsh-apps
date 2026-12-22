// Writes integrations/index.json: where Activepieces' pieces and n8n's nodes for each service are, at a
// pinned commit of each repository, for research to read (src/integrations.ts). Names and file paths only,
// no code. `npm run integrations:index [-- --activepieces <ref> --n8n <ref>]`; each ref defaults to the
// repository's default branch. Needs git and the network: it makes sparse clones in a temporary folder
// and deletes them. Commit the file it writes.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { buildIndex, parseNode, parsePiece } from '../lib/integrations.js'

const args = process.argv.slice(2)
const refOf = name => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : undefined }

const REPOS = {
  activepieces: { repo: 'activepieces/activepieces', paths: ['packages/pieces/community'], license: 'MIT outside packages/ee and packages/server/api/src/app/ee: read for research, never copied into a bundle or run' },
  n8n: { repo: 'n8n-io/n8n', paths: ['packages/nodes-base/nodes', 'packages/nodes-base/credentials'], license: 'Sustainable Use License: read for research, never copied into a bundle or run' },
}

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
const work = mkdtempSync(join(tmpdir(), 'integrations-'))
const files = (dir, root = dir) => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name), root) : [relative(root, join(dir, e.name))])

/** A sparse clone of one repository's named paths at a ref, and the commit it is at. */
function clone(name) {
  const { repo, paths } = REPOS[name]
  const dir = join(work, name)
  const ref = refOf(name)
  git(work, 'clone', '--quiet', '--depth', '1', '--filter=blob:none', '--sparse', ...(ref ? ['--branch', ref] : []), `https://github.com/${repo}`, dir)
  git(dir, 'sparse-checkout', 'set', ...paths)
  return { dir, commit: git(dir, 'rev-parse', 'HEAD') }
}

try {
  const ap = clone('activepieces')
  const pieces = []
  const community = join(ap.dir, 'packages/pieces/community')
  for (const slug of readdirSync(community).sort()) {
    const dir = join(community, slug)
    if (!statSync(dir).isDirectory() || !existsSync(join(dir, 'src'))) continue
    const texts = Object.fromEntries(files(dir).filter(f => f.startsWith('src/') && f.endsWith('.ts')).map(f => [f, readFileSync(join(dir, f), 'utf8')]))
    const piece = parsePiece(`packages/pieces/community/${slug}`, texts)
    if (piece) pieces.push(piece)
  }

  const n8n = clone('n8n')
  const base = join(n8n.dir, 'packages/nodes-base')
  const credentials = Object.fromEntries(files(join(base, 'credentials')).filter(f => f.endsWith('.credentials.ts')).map(f => [`packages/nodes-base/credentials/${f}`, readFileSync(join(base, 'credentials', f), 'utf8')]))
  const codexes = files(join(base, 'nodes')).filter(f => f.endsWith('.node.json'))
  const folders = [...new Set(codexes.map(dirname))].sort()
  const nodes = []
  for (const folder of folders) {
    // A folder's files, less those of a folder under it that is a node of its own.
    const inner = folders.filter(f => f !== folder && f.startsWith(`${folder}/`))
    const own = files(join(base, 'nodes', folder)).filter(f => !inner.some(i => join(folder, f).startsWith(`${i}/`)))
    const mains = codexes.filter(c => dirname(c) === folder).map(c => basename(c, '.node.json')).sort((a, b) => /Trigger$/.test(a) - /Trigger$/.test(b))
    const main = mains[0]
    const node = readFileSync(join(base, 'nodes', folder, `${main}.node.ts`), 'utf8')
    const codex = readFileSync(join(base, 'nodes', folder, `${main}.node.json`), 'utf8')
    // A node's credentials are named in its versions' files as often as in the main one.
    const named = own.filter(f => f.endsWith('.ts')).map(f => readFileSync(join(base, 'nodes', folder, f), 'utf8')).join('\n')
    const found = parseNode(`packages/nodes-base/nodes/${folder}`, `${node}\n${named.replace(/displayName:/g, 'label:')}`, own, credentials, codex)
    if (found) nodes.push(found)
  }

  const index = buildIndex({
    activepieces: { repo: REPOS.activepieces.repo, commit: ap.commit, license: REPOS.activepieces.license },
    n8n: { repo: REPOS.n8n.repo, commit: n8n.commit, license: REPOS.n8n.license },
  }, { activepieces: pieces, n8n: nodes })
  const out = new URL('../integrations/index.json', import.meta.url)
  writeFileSync(out, `${JSON.stringify(index)}\n`)
  console.log(`wrote ${out.pathname}: ${index.services.length} services (${pieces.length} pieces at ${ap.commit.slice(0, 12)}, ${nodes.length} nodes at ${n8n.commit.slice(0, 12)})`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
