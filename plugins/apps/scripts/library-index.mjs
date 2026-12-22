// Writes the bundle library's index.json: its proven, committed and pushed bundles in dsh's plugin index
// format, so the library can be added as a source on the Plugins page's Discover tab (src/library-index.ts).
// `npm run library:index [-- <library folder>] [--title <title>]`; without a folder, the library Apps Agent
// uses. Commit the file it writes; it lists each bundle left out, with why.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bundleFingerprint } from '../lib/fingerprint.js'
import { libraryIndex } from '../lib/library-index.js'
import { libraryRoot } from '../lib/library.js'

const args = process.argv.slice(2)
const at = args.indexOf('--title')
const title = at >= 0 ? args.splice(at, 2)[1] : undefined
const root = libraryRoot(args[0])
if (!root) throw new Error(`no library folder${args[0] ? ` at ${args[0]}` : ': name one, or set one up as docs/development.md says'}`)
const { index, left } = await libraryIndex(root, { fingerprint: bundleFingerprint, ...(title ? { title } : {}) })
await writeFile(join(root, 'index.json'), `${JSON.stringify(index, null, 2)}\n`)
console.log(`wrote ${join(root, 'index.json')}: ${index.plugins.length} bundle${index.plugins.length === 1 ? '' : 's'}`)
for (const l of left) console.log(`  left out ${l.name}: ${l.why}`)
