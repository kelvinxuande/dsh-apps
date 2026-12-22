/**
 * Source edits that turn an upstream DeepSeek Harness checkout into the brand
 * described by brand/brand.json. Applied by build-desktop.mjs to a clean
 * checkout of upstream's newest `next` release (or the --ref given); nothing
 * here is a hand-kept diff.
 *
 * Every edit states how many matches it expects. If upstream changes a file so
 * an edit no longer matches, the build stops and names the edit, instead of
 * shipping a half-branded app. Fix it here and build again.
 */

/**
 * UI and app-shell files whose "DeepSeek Harness" text is the product name. An entry that ends
 * in "/" is a folder: every file directly in it (one per language, so a new language follows).
 */
const RENAME_FILES = [
  // Desktop shell: menus, dialogs, window titles, tray, installer, CLI shim, packaging scripts
  // (the scripts refer to "<name>.app" and "MacOS/<name>", so they must follow productName).
  'apps/desktop/src/locale.ts',
  'apps/desktop/src/main.ts',
  'apps/desktop/installer/locales/',
  'apps/desktop/installer/extract-report.h',
  'apps/desktop/installer/restart-banner.h',
  'apps/desktop/installer/restart-status.h',
  'apps/desktop/cli/dsh',
  'apps/desktop/cli/dsh.cmd',
  'apps/desktop/electron-builder.config.d.mts',
  'apps/desktop/scripts/electron-builder-config.mjs',
  'apps/desktop/scripts/development-app.ts',
  'apps/desktop/scripts/package-macos.ts',
  'apps/desktop/scripts/package-target.ts',
  'apps/desktop/scripts/verify-retained-desktop.ts',
  // Browser UI: tab title, PWA manifest, translated UI text.
  'scripts/client-build-environment.ts',
  'apps/web/public/manifest.webmanifest',
  'packages/client/ui-plugin-manager/src/client/locales.ts',
  'packages/client/ui-settings-account/src/client/locales.ts',
  'packages/client/ui-settings-account/src/client/locales/onboarding.ts',
  'packages/computer-use/cua/src/client/locales.ts',
  'packages/client/ui-sidebar-documentpreview/src/client/office/locales.ts',
  // CLI help text and the agent's own identity line in the system prompt.
  'apps/cli/src/args.ts',
  'apps/cli/src/plugin.ts',
  'packages/bundle/web-app/src/startup.ts',
  'packages/core/system-prompt/src/index.ts',
]

/**
 * @param {{ name: string, slug: string, appId: string, homepage: string, contactUrl: string, copyright: string }} brand
 * @returns {Array<{ title: string, files: string[], find: string | RegExp, replace: string | ((match: string, ...rest: any[]) => string), expect: number | 'some' }>}
 */
export function brandEdits(brand) {
  const q = (value) => JSON.stringify(value)
  // The neutral preview notice, by the language table it stands in (`export const <code> = {`).
  // A language added upstream gets the English one until it has a line here.
  const notices = {
    en: `${brand.name} is in preview. Features may change between versions, and feedback is welcome.`,
    zh: `${brand.name} 目前处于预览阶段，功能可能在版本之间变化，欢迎反馈。`,
    ja: `${brand.name} はプレビュー版です。機能はバージョン間で変わることがあります。ご意見をお寄せください。`,
    es: `${brand.name} está en versión preliminar. Las funciones pueden cambiar entre versiones, y los comentarios son bienvenidos.`,
    fr: `${brand.name} est en version préliminaire. Les fonctionnalités peuvent changer d'une version à l'autre, et vos retours sont les bienvenus.`,
    de: `${brand.name} ist eine Vorschauversion. Funktionen können sich zwischen Versionen ändern, und Feedback ist willkommen.`,
    ru: `${brand.name} находится в предварительной версии. Функции могут меняться от версии к версии, и мы будем рады отзывам.`,
    pt: `${brand.name} está em versão prévia. Os recursos podem mudar entre versões, e comentários são bem-vindos.`,
  }
  return [
    // ── Text that differs from a plain rename (runs before the rename) ─────────
    {
      title: 'Preview notice: replace the DeepSeek release note with a neutral one',
      files: ['packages/client/ui-settings-models/src/client/locales.ts'],
      // The key is written bare or quoted, and the text in single or double quotes.
      find: /'?welcomeBody'?: (?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g,
      replace: (_match, offset, source) => {
        const language = [...source.slice(0, offset).matchAll(/^export const (\w+)\b/gm)].at(-1)?.[1]
        return `welcomeBody: ${q(notices[language] ?? notices.en)}`
      },
      expect: 'some',
    },
    // ── Product name everywhere the user sees it ──────────────────────────────
    {
      title: 'Rename "DeepSeek Harness" in UI and app-shell text',
      files: RENAME_FILES,
      find: /DeepSeek Harness/g,
      replace: brand.name,
      expect: 'some',
    },
    // ── Desktop packaging ─────────────────────────────────────────────────────
    {
      title: 'Bundle id for local (unsigned) macOS builds',
      files: ['apps/desktop/scripts/desktop-package-environment.mjs'],
      find: "DSH_DESKTOP_APP_ID: 'com.deepseek.harness',",
      replace: `DSH_DESKTOP_APP_ID: ${q(brand.appId)},`,
      expect: 1,
    },
    {
      title: 'Installer and archive file names',
      files: [
        'apps/desktop/scripts/electron-builder-config.mjs',
        'apps/desktop/scripts/package-target.ts',
        'apps/desktop/scripts/package-macos.ts',
      ],
      find: /(?<![/\w])deepseek-harness-/g,
      replace: `${brand.slug}-`,
      expect: 'some',
    },
    // Runs after the rename above on purpose: that pass would otherwise turn this "DeepSeek Harness" into the brand name.
    {
      // Upstream sets `copyright` itself a line above; this one comes later in the same object, so it wins.
      title: 'Copyright line (About panel) with the required credit to upstream',
      files: ['apps/desktop/scripts/electron-builder-config.mjs'],
      find: '    // Unsigned builds carry their own suffix',
      replace: `    copyright: ${q(`${brand.copyright}. Built on DeepSeek Harness (MIT License).`)},\n    // Unsigned builds carry their own suffix`,
      expect: 1,
    },
    {
      title: 'Ship the MIT license and third-party notices inside the app',
      files: ['apps/desktop/scripts/electron-builder-config.mjs'],
      find: '    extraResources: [\n',
      replace: "    extraResources: [\n"
        + "      { from: fileURLToPath(new URL('../../../LICENSE', import.meta.url)), to: 'licenses/DeepSeek-Harness-LICENSE.txt' },\n"
        + "      { from: fileURLToPath(new URL('../../../THIRD_PARTY_NOTICES.md', import.meta.url)), to: 'licenses/THIRD_PARTY_NOTICES.md' },\n",
      expect: 1,
    },
    // ── DeepSeek account flows ────────────────────────────────────────────────
    {
      title: 'Skip the Desktop welcome window (DeepSeek sign-in or DeepSeek API key)',
      files: ['apps/desktop/src/welcome-api.ts'],
      find: 'return !authentication.loggedIn && !authentication.hasApiKey',
      replace: 'void authentication // whitelabel: models are set up in Settings → Models, not via a DeepSeek sign-in\n  return false',
      expect: 1,
    },
    {
      title: 'Skip the DeepSeek top-up onboarding on a fresh install',
      files: ['packages/client/ui-settings-account/src/onboarding-settings.ts'],
      find: "step: z.union(['welcome', 'credit', 'purpose', 'process', 'done']).default('welcome'),",
      replace: "step: z.union(['welcome', 'credit', 'purpose', 'process', 'done']).default('done'),",
      expect: 1,
    },
    {
      title: 'Remove the "Sign in to your DeepSeek account" get-started dialog',
      files: ['packages/client/ui-settings-models/src/client/index.ts'],
      find: "  ctx.slots.inject('settings.onboarding', () => ctx.slots.register({\n    name: 'settings.onboarding',\n    id: 'deepseek-official',",
      replace: "  // whitelabel: the DeepSeek sign-in dialog is not registered.\n  if (Date.now() < 0) ctx.slots.inject('settings.onboarding', () => ctx.slots.register({\n    name: 'settings.onboarding',\n    id: 'deepseek-official',",
      expect: 1,
    },
    {
      title: 'Contact link in Settings',
      files: ['packages/client/ui-settings-account/src/contact-config.ts'],
      find: /\.default\('https:\/\/trtgsjkv6r\.feishu\.cn[^']*'\)/,
      replace: `.default(${q(brand.contactUrl)})`,
      expect: 1,
    },
    {
      title: 'Official DeepSeek sidebar wordmark off',
      files: ['packages/bundle/web-app/cordis.patch.yml'],
      find: "    - id: ui-brand-official\n      name: '@deepseek-ai/dsh-client-ui-brand-official'\n",
      replace: "    - id: ui-brand-official\n      name: '@deepseek-ai/dsh-client-ui-brand-official'\n      disabled: true\n",
      expect: 1,
    },
    // ── Identity sent to model providers ──────────────────────────────────────
    {
      title: 'User-Agent on model requests',
      files: ['packages/llm/llm/src/attribution.ts'],
      find: "  product: 'deepseek-harness',",
      replace: `  product: ${q(brand.slug)},`,
      expect: 1,
    },
    {
      title: 'User-Agent homepage',
      files: ['packages/llm/llm/src/attribution.ts'],
      find: "  url: 'https://github.com/deepseek-ai/deepseek-harness',",
      replace: `  url: ${q(brand.homepage)},`,
      expect: 1,
    },
    // ── Data sent to DeepSeek: off by default in this build ───────────────────
    {
      title: 'Desktop product analytics row off',
      files: ['packages/bundle/web-app/cordis.patch.yml'],
      find: "    - id: product-analytics\n      name: '@deepseek-ai/dsh-client-product-analytics'\n      disabled: !!js \"ctx.get('profileContext')?.name !== 'desktop'\"",
      replace: "    - id: product-analytics\n      name: '@deepseek-ai/dsh-client-product-analytics'\n      disabled: true",
      expect: 1,
    },
    {
      title: 'Desktop analytics exporter off',
      files: ['packages/bundle/web-app/cordis.patch.yml'],
      find: "    - id: desktop-product-telemetry\n      name: '@deepseek-ai/dsh-host-product-telemetry-otel'\n      disabled: !!js \"ctx.get('profileContext')?.name !== 'desktop'\"",
      replace: "    - id: desktop-product-telemetry\n      name: '@deepseek-ai/dsh-host-product-telemetry-otel'\n      disabled: true",
      expect: 1,
    },
    {
      title: 'Session-log upload on feedback off',
      files: ['packages/bundle/base/cordis.patch.yml'],
      find: "mode: !!js process.env.DSH_TELEMETRY_MODE || 'FEEDBACK_ONLY'",
      replace: "mode: !!js process.env.DSH_TELEMETRY_MODE || 'DISABLED'",
      expect: 1,
    },
    {
      title: 'Plugin-registry ping off',
      files: ['packages/client/ui-plugin-manager/src/index.ts'],
      find: 'registryProbeEnabled: z.boolean().default(true),',
      replace: 'registryProbeEnabled: z.boolean().default(false),',
      expect: 1,
    },
  ]
}
