/**
 * Brand occupants for dsh's brand slots: the sidebar name always, and with brand.logo
 * "logo.svg" the sidebar mark (wide and collapsed rail), the new-chat hero mark and the mark
 * beside a running turn; with brand.headline the new-chat page's headline. From
 * brand/brand.json and brand/logo.svg, inlined at build time.
 *
 * The bundle patch switches off upstream's `ui-brand-official`, so these are the only
 * occupants; a slot this plugin leaves empty shows dsh's built-in fallback.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// The slot types live in @deepseek-ai/dsh-client-ui-sidebar and -ui-conversation, which are
// not dev dependencies here, hence the `as never` casts.
import brand from '../../brand/brand.json'
import logo from '../../brand/logo.svg'

interface MarkProps { size: number; className?: string }

/** The logo as an inline SVG, so `currentColor` follows the theme. */
function BrandMark({ size, className }: MarkProps) {
  return (
    <span
      className={className}
      role="img"
      aria-label={brand.name}
      style={{ display: 'inline-flex', width: size, height: size }}
      // Our own build-time asset, not user content.
      dangerouslySetInnerHTML={{ __html: logo.replace('<svg ', `<svg width="${size}" height="${size}" `) }}
    />
  )
}

/** The running dsh build, e.g. "0.2.2-rc.5-332895e", the same text dsh's own local-build label shows. */
function buildVersion(): string | undefined {
  const release = (window as { __DSH_BOOT__?: { release?: { version?: string, commit?: string } } }).__DSH_BOOT__?.release
  if (!release?.version) return undefined
  return release.commit ? `${release.version}-${release.commit.slice(0, 7)}` : release.version
}

/** Sidebar name slot: the build version, falling back to brand.name when the host doesn't publish one. */
function BrandName() {
  const version = buildVersion()
  if (!version) return <span style={{ fontSize: 17, fontWeight: 600, whiteSpace: 'nowrap' }}>{brand.name}</span>
  return (
    <span title={`${brand.name} ${version}`}
      style={{ fontSize: 13, fontWeight: 500, whiteSpace: 'nowrap', fontFamily: 'var(--ds-font-family-code, ui-monospace, monospace)' }}>
      {version}
    </span>
  )
}

/**
 * dsh's chat draws a whale tail beside a running turn and has no slot for it. This sheet hides
 * the tail and paints the logo in its box, in the text colour. The class names carry a hash that
 * changes from build to build, so the selectors match on the part that does not. A dsh that
 * renames them keeps its whale tail there.
 */
function runningMarkCss(): string {
  const mask = `url("data:image/svg+xml,${encodeURIComponent(logo)}") center / contain no-repeat`
  const box = '[class*="_runningIcon"]:has(> [class*="_runningWhale"])'
  return [
    `${box} > * { display: none !important; }`,
    `${box} { background: currentColor; -webkit-mask: ${mask}; mask: ${mask}; }`,
    '@keyframes dsh-whitelabel-running { 50% { opacity: .35; } }',
    `@media (prefers-reduced-motion: no-preference) { ${box} { animation: dsh-whitelabel-running 1.6s ease-in-out infinite; } }`,
  ].join('\n')
}

/**
 * The new-chat page's headline ("Into the Unknown", one text for each language) has no slot
 * either. With brand.headline this sheet hides dsh's line and writes the brand's before it, in
 * the same box and so in the same type. Matched like the running mark: a dsh that renames the
 * elements keeps its own line.
 */
function headlineCss(headline: string): string {
  const group = '[class*="_titleGroup"]:has(> [class*="_previewBadge"])'
  return [
    `${group} > span:first-child { display: none !important; }`,
    `${group}::before { content: ${JSON.stringify(headline)}; }`,
  ].join('\n')
}

const STYLE_ID = 'dsh-whitelabel-sheet'

export function registerBrand(ctx: Context): void {
  // brand.logo "dsh" keeps dsh's own whale in both logo slots; "logo.svg" uses brand/logo.svg.
  const customLogo = (brand as { logo?: string }).logo === 'logo.svg'
  // inject() waits for each slot to be declared and cleans up with the plugin.
  ctx.slots.inject('sidebar.brand.name' as never, () =>
    ctx.slots.register({ name: 'sidebar.brand.name' } as never, BrandName as never))
  const headline = (brand as { headline?: string }).headline
  const sheets = [headline ? headlineCss(headline) : '', customLogo ? runningMarkCss() : ''].filter(Boolean)
  // effect() removes the sheet when the plugin is turned off.
  if (sheets.length > 0 && typeof document !== 'undefined') ctx.effect(() => {
    const sheet = document.createElement('style')
    sheet.id = STYLE_ID
    sheet.textContent = sheets.join('\n')
    document.head.appendChild(sheet)
    return () => sheet.remove()
  })
  if (!customLogo) return
  ctx.slots.inject('sidebar.brand.mark' as never, () =>
    ctx.slots.register({ name: 'sidebar.brand.mark' } as never, BrandMark as never))
  ctx.slots.inject('conversation.hero.brand.mark' as never, () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark' } as never, BrandMark as never))
}
