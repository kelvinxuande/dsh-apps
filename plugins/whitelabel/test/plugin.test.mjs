// Checks the built plugin (run `npm run build` first; `npm test` does both).
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const root = new URL('..', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')
const pkg = JSON.parse(await read('package.json'))
const brand = JSON.parse(await read('brand/brand.json'))

/** Loads lib/client.js the way dsh's page does, with stub host modules. */
async function loadClient() {
  let loaded
  globalThis.window = { __ModuleLoader__: { load: m => { loaded = m } } }
  try {
    new Function(await read('lib/client.js'))()
  } finally {
    delete globalThis.window
  }
  assert.equal(loaded.id, pkg.name)
  const jsx = () => null
  return loaded.factory(name => {
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' }
    if (name === 'react') return {}
    throw new Error(`unexpected host module ${name}`)
  })
}

test('host half is an empty plugin named after the package', async () => {
  const host = await import(new URL('lib/index.js', root))
  assert.equal(host.name, pkg.name)
  assert.equal(typeof host.apply, 'function')
})

test('bundle patch inserts this plugin and switches off the official brand and DeepSeek\'s provider', async () => {
  const patch = await read('cordis.patch.yml')
  assert.match(patch, new RegExp(`name: ${pkg.name}\\b`))
  assert.match(patch, /- id: ui-brand-official\n\s+disabled: true/)
  assert.match(patch, /- id: llm-deepseek\n\s+disabled: true/)
})

test('client fills the brand slots that brand.json asks for', async () => {
  const client = await loadClient()
  const slots = []
  const ctx = { slots: { inject: (name, fn) => { slots.push(name); fn() }, register: () => () => {} } }
  client.apply(ctx)
  const expected = ['sidebar.brand.name']
  if (brand.logo === 'logo.svg') expected.push('sidebar.brand.mark', 'conversation.hero.brand.mark')
  assert.deepEqual(slots, expected)
})

test('with a logo, the client paints it over the whale tail of a running turn', async () => {
  const client = await read('lib/client.js')
  if (brand.logo !== 'logo.svg') return
  assert.match(client, /_runningIcon/)
  assert.match(client, /_runningWhale/)
  assert.match(client, /data:image\/svg\+xml/)
})

test('with a headline, the client writes it over the new-chat page\'s own', async () => {
  const client = await read('lib/client.js')
  if (!brand.headline) return
  assert.match(client, /_titleGroup/)
  assert.ok(client.includes(JSON.stringify(brand.headline)))
})

test('brand.json has the fields the Desktop build needs', async () => {
  for (const key of ['name', 'slug', 'appId', 'homepage', 'contactUrl', 'copyright']) {
    assert.equal(typeof brand[key], 'string', key)
  }
  assert.ok(['dsh', 'logo.svg', undefined].includes(brand.logo))
  // a logo is needed only when brand.json asks for it
  if (brand.logo === 'logo.svg') assert.match(await read('brand/logo.svg'), /<svg\b/)
})
