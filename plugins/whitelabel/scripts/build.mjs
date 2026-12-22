// Builds lib/index.js (the empty host half) and lib/client.js in the module
// format dsh's web UI loads plugin bundles in:
// window.__ModuleLoader__.load({ id, factory: (require) => module.exports }).
// React and cordis are provided by the host page through `require`.
// brand/brand.json and brand/logo.svg are inlined. Without logo.svg the bundle holds an
// empty logo, and the build refuses when brand.json asks for it.
import { build, context } from 'esbuild'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const pkg = JSON.parse(await readFile(`${root}/package.json`, 'utf8'))
const HOST_MODULES = ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/cordis']
const watching = process.argv.includes('--watch')
const logoFile = `${root}/brand/logo.svg`
if (JSON.parse(await readFile(`${root}/brand/brand.json`, 'utf8')).logo === 'logo.svg' && !existsSync(logoFile)) {
  console.error('brand.json says logo: "logo.svg", and brand/logo.svg does not exist. Add your logo there (brand/README.md), or set logo to "dsh".')
  process.exit(1)
}
/** With no brand/logo.svg, the import of it gives an empty string. */
const noLogo = {
  name: 'no-logo',
  setup(b) {
    b.onResolve({ filter: /brand\/logo\.svg$/ }, () => existsSync(logoFile) ? undefined : { path: 'brand/logo.svg', namespace: 'no-logo' })
    b.onLoad({ filter: /.*/, namespace: 'no-logo' }, () => ({ contents: '', loader: 'text' }))
  },
}

await mkdir(`${root}/lib`, { recursive: true })
await build({
  entryPoints: [`${root}/src/index.ts`],
  outfile: `${root}/lib/index.js`,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  logLevel: 'warning',
})

async function emit(result) {
  if (result.errors.length > 0) return
  const code = result.outputFiles[0].text
  for (const match of code.matchAll(/require\("([^"]+)"\)/g)) {
    if (!HOST_MODULES.includes(match[1])) throw new Error(`client bundle requires "${match[1]}", which the dsh page does not provide`)
  }
  const wrapped = `window.__ModuleLoader__.load({
\tid: ${JSON.stringify(pkg.name)},
\tfactory: (require) => {
\t\tvar module = { exports: {} };
\t\tvar exports = module.exports;
${code}
\t\treturn module.exports;
\t}
});
`
  await writeFile(`${root}/lib/client.js`, wrapped)
  console.log(`${watching ? `[${new Date().toLocaleTimeString()}] ` : ''}lib/client.js: ${(wrapped.length / 1024).toFixed(1)} KiB`)
}

const options = {
  entryPoints: [`${root}/src/client/index.tsx`],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.svg': 'text' },
  external: HOST_MODULES,
  minify: false,
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [noLogo],
}

if (watching) {
  const ctx = await context({
    ...options,
    plugins: [noLogo, { name: 'dsh-wrap', setup: b => b.onEnd(result => emit(result).catch(e => console.error(e.message))) }],
  })
  await ctx.watch()
  console.log('watching src/client/ and brand/ for changes…')
} else {
  await emit(await build(options))
}
