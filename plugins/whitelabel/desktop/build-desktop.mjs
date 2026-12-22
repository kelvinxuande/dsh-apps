#!/usr/bin/env node
/**
 * Build a whitelabelled Desktop app from upstream DeepSeek Harness. Options: README,
 * "The Desktop build".
 *
 * Upstream's release (by default the newest on its `next` npm line) is checked out into
 * desktop/.upstream, reset to a clean tree on every run, then edited from brand/ by
 * edits.mjs, so there is no long-lived fork to maintain. An edit that no longer matches a
 * new release stops the build and names itself.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { brandEdits } from './edits.mjs'

/** Upstream's release line the build follows unless --ref says otherwise. */
const UPSTREAM_LINE = 'next'
/** The package whose npm dist-tags name upstream's release lines. */
const LINE_PACKAGE = '@deepseek-ai/dsh-base'
const UPSTREAM_URL = 'https://github.com/deepseek-ai/deepseek-harness.git'

const KIT = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(KIT)
const BRAND_DIR = join(ROOT, 'brand')

const { values: args } = parseArgs({
  options: {
    'apply-only': { type: 'boolean', default: false },
    target: { type: 'string', default: 'mac-arm64' },
    ref: { type: 'string', default: UPSTREAM_LINE },
    'allow-placeholders': { type: 'boolean', default: false },
    src: { type: 'string', default: join(KIT, '.upstream') },
  },
})

const TARGETS = { 'mac-arm64': 'package:desktop:mac:arm64:unsigned', 'mac-x64': 'package:desktop:mac:x64:unsigned', 'win-x64': 'package:desktop:win:x64:unsigned' }
if (!(args.target in TARGETS)) fail(`--target must be one of ${Object.keys(TARGETS).join(', ')}`)

function fail(message) {
  console.error(`\nwhitelabel: ${message}`)
  process.exit(1)
}
function step(message) { console.log(`\n▸ ${message}`) }
function run(cmd, cmdArgs, cwd) { execFileSync(cmd, cmdArgs, { cwd, stdio: 'inherit' }) }

// ── 1. Brand ───────────────────────────────────────────────────────────────
const brand = JSON.parse(readFileSync(join(BRAND_DIR, 'brand.json'), 'utf8'))
for (const key of ['name', 'slug', 'appId', 'homepage', 'contactUrl', 'copyright']) {
  if (typeof brand[key] !== 'string' || brand[key].trim() === '') fail(`brand/brand.json: "${key}" is required`)
}
if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(brand.name)) fail('brand.name: letters, digits, spaces, "." "_" "-" only (it becomes the .app file name)')
if (/deepseek\s*harness/i.test(brand.name)) fail('brand.name must not contain "DeepSeek Harness" (DeepSeek trademark guidelines)')
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(brand.slug)) fail('brand.slug: lowercase letters, digits and "-" only')
if (!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(brand.appId)) fail('brand.appId: reverse-DNS, e.g. com.yourco.app')
for (const key of ['homepage', 'contactUrl']) {
  let url
  try { url = new URL(brand[key]) } catch { fail(`brand.${key}: not a URL`) }
  if (url.protocol !== 'https:') fail(`brand.${key}: must be an https URL`)
  brand[key] = url.href
}
// brand.logo: "dsh" keeps upstream's DeepSeek whale icons; "logo.svg" replaces them from brand/logo.svg.
const logoMode = brand.logo ?? 'dsh'
if (logoMode !== 'dsh' && logoMode !== 'logo.svg') fail('brand.logo: "dsh" or "logo.svg"')
const customLogo = logoMode === 'logo.svg'
if (customLogo && !existsSync(join(BRAND_DIR, 'logo.svg'))) fail('brand.logo is "logo.svg" and brand/logo.svg does not exist: add your logo there (brand/README.md)')
const logo = customLogo ? readFileSync(join(BRAND_DIR, 'logo.svg'), 'utf8') : ''
if (customLogo && !logo.includes('<svg')) fail('brand/logo.svg is not an SVG')
const placeholders = Object.entries(brand).filter(([, v]) => /your ?(product|company)|yourcompany|\.example\b/i.test(v)).map(([k]) => `brand.json "${k}"`)
if (placeholders.length > 0) {
  const message = `placeholder brand values still in use: ${placeholders.join(', ')}`
  if (!args['allow-placeholders'] && !args['apply-only']) fail(`${message}. Fill in brand/ or pass --allow-placeholders for a test build.`)
  console.warn(`! ${message}`)
}

// A release line (next, alpha) becomes its newest release's tag, read from npm on every run.
if (args.ref === 'latest') args.ref = 'next'
if (!args.ref.startsWith('dsh-v')) {
  const line = args.ref
  let version = ''
  try { version = execFileSync('npm', ['view', `${LINE_PACKAGE}@${line}`, 'version'], { encoding: 'utf8' }).trim().split('\n').at(-1).trim() } catch {}
  if (!/^\d+\.\d+\.\d+/.test(version)) fail(`could not look up upstream's "${line}" release (npm view ${LINE_PACKAGE}@${line} version); check the network, or pass --ref dsh-v<version>`)
  args.ref = `dsh-v${version}`
  console.log(`Upstream line "${line}": ${args.ref}`)
}
const tagFound = execFileSync('git', ['ls-remote', '--tags', '--refs', UPSTREAM_URL, args.ref], { encoding: 'utf8' }).trim()
if (!tagFound) fail(`upstream has no tag ${args.ref}`)
console.log(`Brand: ${brand.name} (${brand.appId}) on upstream ${args.ref}`)

// ── 2. Clean upstream checkout ─────────────────────────────────────────────
const src = resolve(args.src)
step(`Upstream checkout at ${src}`)
if (!existsSync(join(src, '.git'))) {
  mkdirSync(dirname(src), { recursive: true })
  run('git', ['clone', '--depth', '1', '--branch', args.ref, UPSTREAM_URL, src])
} else {
  // The checkout is reset hard and cleaned below, so it must be upstream's and nothing else: a
  // --src that names a fork or another repository would lose its uncommitted work.
  let origin = ''
  try { origin = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: src, encoding: 'utf8' }).trim() } catch {}
  if (origin !== UPSTREAM_URL) fail(`${src} is a git checkout whose origin is not ${UPSTREAM_URL}; it would be reset hard. Pass --src a folder that does not exist yet, or a clone this script made.`)
  run('git', ['fetch', '--depth', '1', 'origin', 'tag', args.ref, '--no-tags'], src)
  run('git', ['checkout', '--force', '--detach', args.ref], src)
  // This folder belongs to the kit: drop every earlier edit. node_modules is ignored, so it survives.
  run('git', ['reset', '--hard', '--quiet'], src)
  run('git', ['clean', '-fd', '--quiet'], src)
}

// ── 3. Source edits ────────────────────────────────────────────────────────
step('Applying brand edits')
for (const edit of brandEdits(brand)) {
  let total = 0
  // An entry ending in "/" is a folder: every file directly in it.
  const files = edit.files.flatMap(file => {
    if (!file.endsWith('/')) return [file]
    if (!existsSync(join(src, file))) fail(`"${edit.title}": ${file} no longer exists upstream; update desktop/edits.mjs`)
    return readdirSync(join(src, file), { withFileTypes: true }).filter(e => e.isFile()).map(e => file + e.name).sort()
  })
  for (const file of files) {
    const path = join(src, file)
    if (!existsSync(path)) fail(`"${edit.title}": ${file} no longer exists upstream; update desktop/edits.mjs`)
    const before = readFileSync(path, 'utf8')
    let count = 0
    let after
    if (typeof edit.find === 'string') {
      const parts = before.split(edit.find)
      count = parts.length - 1
      after = parts.join(typeof edit.replace === 'string' ? edit.replace : edit.replace(edit.find))
    } else {
      after = before.replace(edit.find, (...match) => { count++; return typeof edit.replace === 'string' ? edit.replace : edit.replace(...match) })
    }
    if (edit.expect === 'some' && count === 0) fail(`"${edit.title}": nothing matched in ${file}; update desktop/edits.mjs`)
    total += count
    if (count > 0) writeFileSync(path, after)
  }
  if (typeof edit.expect === 'number' && total !== edit.expect) {
    fail(`"${edit.title}": expected ${edit.expect} match(es), found ${total}; update desktop/edits.mjs`)
  }
  console.log(`  ✓ ${edit.title} (${total})`)
}

// ── 4. Vector assets (no tools needed) ─────────────────────────────────────
step('Logos and favicons')
const solid = (color) => logo.replace(/currentColor/g, color)
const iconSvg = customLogo ? appIconSvg(solid('#111111')) : ''
if (customLogo) {
  writeFileSync(join(src, 'apps/web/public/favicon.svg'), solid('#111111'))
  writeFileSync(join(src, 'apps/web/public/favicon-dark.svg'), solid('#ffffff'))
  writeFileSync(join(src, 'apps/desktop/renderer/assets/welcome-brand.svg'), solid('#111111'))
  for (const name of ['icon.svg', 'icon-macos.svg', 'icon-windows.svg']) writeFileSync(join(src, 'apps/desktop/resources', name), iconSvg)
  console.log('  ✓ favicon.svg, favicon-dark.svg, welcome-brand.svg, resources/icon*.svg')
} else {
  console.log('  ✓ kept upstream DeepSeek whale (brand.logo is "dsh")')
}

if (args['apply-only']) {
  step('Done (--apply-only). PNG icons are rendered during a full build.')
  console.log(`Inspect the result with: git -C ${JSON.stringify(src)} diff --stat`)
  process.exit(0)
}

// ── 5. Install, render PNG icons, package ──────────────────────────────────
step('Installing upstream dependencies (first run takes a while)')
run('corepack', ['pnpm', 'install', '--frozen-lockfile'], src)

step('App icons')
// brand/icon.png replaces the icon rendered from logo.svg; with brand.logo "dsh" every upstream icon is kept.
const customIcon = join(BRAND_DIR, 'icon.png')
if (customLogo) {
  const sharp = createRequire(join(src, 'apps/desktop/package.json'))('sharp')
  const iconInput = existsSync(customIcon) ? readFileSync(customIcon) : Buffer.from(iconSvg)
  await sharp(iconInput, { density: 300 }).resize(1024, 1024).png().toFile(join(src, 'apps/desktop/resources/icon-macos.png'))
  await sharp(iconInput, { density: 300 }).resize(1024, 1024).png().toFile(join(src, 'apps/desktop/resources/icon-windows.png'))
  await sharp(iconInput, { density: 300 }).resize(1104, 1104).png().toFile(join(src, 'apps/desktop/resources/icon.png'))
  console.log(`  ✓ icon-macos.png, icon-windows.png, icon.png from ${existsSync(customIcon) ? 'brand/icon.png' : 'brand/logo.svg'}`)
} else {
  console.log('  ✓ kept upstream app icons')
}
if (args.target.startsWith('win')) console.log('  ! Windows tray icon (resources/tray-windows.ico) is not rebranded; replace it by hand for Windows builds.')

step(`Packaging ${args.target} (unsigned${args.target.startsWith('mac') ? ': no auto-update, no DeepSeek update servers' : ''})`)
run('corepack', ['pnpm', 'run', TARGETS[args.target]], src)

const artifacts = join(src, 'apps/desktop/.desktop-build/targets', args.target)
step(`Built. The installer (${brand.slug}-*.dmg / .exe) is under ${artifacts}`)

/** Rounded-square app icon around the logo, sized for macOS's 1024 grid. */
function appIconSvg(mark) {
  // The logo's own size and place give way to the icon's: an attribute given twice is not valid XML.
  const inner = mark.replace(/<\?xml[^>]*>/, '').replace(/<svg\b([^>]*)>/, (_, attributes) => `<svg x="232" y="232" width="560" height="560"${attributes.replace(/\s(?:x|y|width|height)\s*=\s*("[^"]*"|'[^']*')/g, '')}>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <rect x="100" y="100" width="824" height="824" rx="185" fill="#ffffff"/>
  ${inner}
</svg>
`
}
