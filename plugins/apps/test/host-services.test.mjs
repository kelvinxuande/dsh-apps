// The services guide points at the running Harness's own documentation instead of repeating it.
// These tests keep the pointers true: every file it names is in the Harness installed here, and
// every call and error code it quotes is still in the README it took them from. On a machine with
// no Harness (CI is Linux) they skip: there is nothing to check them against.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const guidePath = fileURLToPath(new URL('../playbook/apps-playbook/guides/host-services.md', import.meta.url))
const guide = readFileSync(guidePath, 'utf8')
const ASAR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'

/** One text file out of Desktop's app.asar: a header of JSON, then the bytes it gives offsets into. */
function fromAsar(path) {
  const fd = openSync(ASAR, 'r')
  try {
    const head = Buffer.alloc(16)
    readSync(fd, head, 0, 16, 0)
    const size = head.readUInt32LE(12)
    const json = Buffer.alloc(size)
    readSync(fd, json, 0, size, 16)
    let node = JSON.parse(json.toString('utf8'))
    for (const part of path.split('/').filter(Boolean)) node = node?.files?.[part]
    if (!node || node.files || node.size === undefined) return undefined
    const body = Buffer.alloc(Number(node.size))
    readSync(fd, body, 0, Number(node.size), 16 + size + Number(node.offset))
    return body.toString('utf8')
  } finally { closeSync(fd) }
}

const inHarness = { skip: existsSync(ASAR) ? false : 'no DeepSeek Harness installed here' }
const pkg = name => `dsh/node_modules/@deepseek-ai/${name}`

test('the guide names the files it took its answers from', () => {
  // Every package the guide sends a build to, and the two references it starts from.
  for (const named of ['dsh-storage-domain', 'dsh-storage', 'dsh-attachment', 'dsh-jobs']) assert.match(guide, new RegExp(`@deepseek-ai/${named}\\b`), named)
  assert.match(guide, /references\/packages\.md/)
  assert.match(guide, /references\/locate-docs\.md/)
  assert.match(guide, /^checked: \d{4}-\d{2}-\d{2}$/m)
})

test('the references the guide starts from are in the Harness installed here', inHarness, () => {
  const doc = `${pkg('dsh-agent-preset')}/skills/dsh-doc/references`
  const catalogue = fromAsar(`${doc}/packages.md`)
  assert.ok(catalogue, 'the generated package catalogue')
  assert.match(catalogue, /GENERATED from workspace manifests/, 'it is still the generated one, as the guide says')
  assert.match(catalogue, /@deepseek-ai\/dsh-storage-domain/, 'it still lists the packages the guide sends a build to')
  assert.ok(fromAsar(`${doc}/locate-docs.md`), 'how to find the running installation\'s documentation')
})

test('what the guide says about saved state is what the storage READMEs say', inHarness, () => {
  const domain = fromAsar(`${pkg('dsh-storage-domain')}/README.md`)
  const hub = fromAsar(`${pkg('dsh-storage')}/README.md`)
  assert.ok(domain && hub, 'both READMEs are in the Harness')
  // The calls the guide writes out, each as its README has it.
  for (const call of ['defineDomain', 'ctx.storageDomain.open', '.put(', '.get(', '.update(', 'domain.close()']) assert.ok(domain.includes(call), call)
  assert.match(domain, /zod/, 'the record schemas are zod, as the guide says')
  assert.match(domain, /synchronous/, 'reads are synchronous')
  // The failures the guide tells a build to act on.
  for (const code of ['backend-not-found', 'form-not-mounted', 'invalid-record', 'missing-key', 'closed']) assert.ok(domain.includes(code) || hub.includes(code), code)
  // The three rows, and which of them the consumer uses.
  for (const row of ['@deepseek-ai/dsh-storage', '@deepseek-ai/dsh-storage-json', '@deepseek-ai/dsh-storage-domain']) assert.ok(hub.includes(row), row)
  assert.match(hub, /not a session event log|non-session storage/, 'it is not the session log, as the guide says')
})

test('what the guide says about settings is what Schemastery documents and the scaffold writes', async () => {
  // The guide sends a build to its own scaffolded file first, and to the package for the rest.
  assert.match(guide, /@deepseek-ai\/schemastery/)
  assert.match(guide, /settings: true/)
  const { scaffold } = await import('../lib/scaffold.js')
  const dir = join(await mkdtemp(join(tmpdir(), 'apps-settings-')), 'echo')
  try {
    await scaffold({ kind: 'tool', name: 'echo', title: 'Echo', description: 'Echoes text.', dshVersion: '0.2.2-rc.3', dir, settings: true })
    const index = await readFile(join(dir, 'index.js'), 'utf8')
    // What the guide promises is already written: the import, the object, and a row of each part.
    assert.match(index, /import Schema from '@deepseek-ai\/schemastery'/)
    assert.match(index, /export const Config = Schema\.object\(\{/)
    assert.match(index, /Schema\.string\(\)\.default\(.*\)\.description\(/)
  } finally { await rm(dirname(dir), { recursive: true, force: true }) }
})

test('the Schemastery README in the Harness still documents the rows the guide names', inHarness, () => {
  const readme = fromAsar(`${pkg('schemastery')}/README.md`)
  assert.ok(readme, 'the package the scaffolded settings import is in the Harness')
  for (const call of ['Schema.object', 'Schema.string', 'Schema.number', 'Schema.boolean', 'Schema.array', 'Schema.dict', '.default(', '.description(', '.required(']) assert.ok(readme.includes(call), call)
})

test('the attachment and jobs packages are still what the guide says they are', inHarness, () => {
  assert.match(fromAsar(`${pkg('dsh-attachment')}/README.md`) ?? '', /Attach images and generic files/)
  assert.match(fromAsar(`${pkg('dsh-jobs')}/README.md`) ?? '', /long-running work/)
})
