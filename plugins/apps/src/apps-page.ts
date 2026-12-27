/**
 * The Apps page as a bundle of its own, for a trial. An app's screen opens from its tile on the
 * Apps page (client/apps.js), so a trial of an app needs that page in its profile. The whole of
 * Apps Agent would bring its mode and its tools into a trial of something else; this writes the page
 * alone: the same browser half under the same package name, with a host half that does nothing.
 */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const own = (rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url))

/** Whether a bundle's sources register a screen on the Apps page. */
export const onAppsPage = (sources: readonly string[]) => sources.some(s => /['"`]dsh-apps\.apps['"`]/.test(s))

/**
 * Why a kind "app" trial of this bundle is not run, or undefined when it may be: the plan's app is
 * opened from its tile on the Apps page, and a screen registered elsewhere has no tile there. A
 * bundle the plan does not call an app (a connector with a form for its key) is not held to this.
 */
export function appOffPage(bundles: readonly { name: string; role: string }[] | undefined, folder: string, sources: readonly string[]): string | undefined {
  if (!bundles?.some(b => b.role === 'app' && b.name === folder) || onAppsPage(sources)) return undefined
  return `${folder} is this plan's app, and its screen is not on the Apps page, where a user finds an app. In its client, register the screen in the slot "dsh-apps.apps" (\`ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: '<the package\'s name>', label: '<the app\'s title>' }, App))\`, with \`App.app = { description, icon }\` for its tile), as apps_scaffold kind "app" writes it, and take out its registration in any other slot (\`sidebar.footer.action\` is a column too narrow for a result), unless the request itself asked for a panel in the sidebar: then keep both, the same component in each, and bound the height of the one in the sidebar. The trial then opens the tile itself: start \`screen\` with the first thing the user does in the app.`
}

/** Writes the page's bundle into `folder` (made when missing) and returns the folder. */
export async function writeAppsPageBundle(folder: string): Promise<string> {
  const pkg = JSON.parse(await readFile(own('package.json'), 'utf8')) as { name: string; version: string; engines?: Record<string, string>; dsh?: { client?: unknown } }
  await mkdir(join(folder, 'client'), { recursive: true })
  await copyFile(own('client/apps.js'), join(folder, 'client', 'apps.js'))
  await writeFile(join(folder, 'package.json'), `${JSON.stringify({
    name: pkg.name,
    version: pkg.version,
    private: true,
    description: 'The Apps page alone, for a trial of an app.',
    type: 'module',
    main: 'index.js',
    exports: { '.': './index.js', './client': './client/apps.js', './package.json': './package.json' },
    engines: pkg.engines,
    dsh: { bundle: { patch: './cordis.patch.yml' }, client: pkg.dsh?.client },
  }, null, 2)}\n`)
  await writeFile(join(folder, 'index.js'), `export const name = ${JSON.stringify(pkg.name)}\nexport function apply() {}\n`)
  await writeFile(join(folder, 'cordis.patch.yml'), `- insert:\n    - id: apps-page\n      name: ${pkg.name}\n`)
  return folder
}
