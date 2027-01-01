import { requestBody } from './request-body.js'
/**
 * apps_scaffold: write a working starting bundle for one kind of plugin into a new
 * workspace directory. Every bundle comes with display metadata (title, description,
 * an original icon), a bundle patch and `engines.dsh` for the running dsh, so it passes
 * apps_check, apart from the check for leftover example text, before the agent changes anything.
 * Kinds tool, app and mcp-server also get a test; kind mode has none, and ui and mcp hold what
 * dsh's shipped template holds. Only tool and app have dependencies (`@deepseek-ai/*`, pinned).
 *
 * Kinds:
 *   tool  a host plugin registering one model-facing tool (needs @deepseek-ai/dsh-tools,
 *         pinned to the running dsh and installed into the bundle)
 *   app   a screen the user acts on: a panel, the host route it calls and a tool for the same
 *         operation, all working (appFiles)
 *   ui    a web UI decoration, from dsh's own shipped template
 *   mcp   a configuration-only bundle connecting an MCP server, from dsh's shipped template
 *   mcp-server  a bundle that ships its own MCP server (stdio, no dependencies) and mounts it
 *         with @deepseek-ai/dsh-mcp-client; its tools appear as mcp__<server>__<name>
 *   mode  a new agent mode: Creator's plugin list minus the forbidden tools (mode-scaffold.ts)
 */
import { credentialName, credentialSources } from './scaffold-credential.js'
import { KIT_ROOT, SCREEN_GLYPHS, kitCss } from './kit.js'
import { compareVersions, dshRange } from './runtime.js'
import { flatIcon, glyphMarkup, glyphNames, namedIcon, nearestGlyphs, placeholderIcon } from './icon.js'
import { mkdir, readFile, readdir, writeFile, stat, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { modeId, modePatch, modeRows, type ModeRows } from './mode-scaffold.js'
import { refundScreen } from './scaffold-refund.js'
import { writeProblem } from './approval.js'
import type { ProtectedWrite } from './runs.js'
import { screenDetail, screenSource } from './scaffold-screen.js'
import type { Entry } from './preset.js'
import type { ScreenContract } from './runs.js'

export type Kind = 'tool' | 'ui' | 'mcp' | 'mcp-server' | 'mode' | 'app'
export const KINDS: Kind[] = ['tool', 'ui', 'mcp', 'mcp-server', 'mode', 'app']

export interface ScaffoldOptions {
  kind: Kind
  /** Package name: lowercase, digits and hyphens; a scope (@local/...) is allowed. */
  name: string
  /** The icon's glyph, by its name in icons/glyphs.json. Without one the bundle gets the placeholder. */
  icon?: string
  /** Absolute target directory; must not exist or be empty. */
  dir: string
  /** One sentence for the Plugins page. */
  description: string
  /** Sentence-case title for the Plugins page. */
  title: string
  /** Running dsh version: pins engines.dsh and, for kinds tool and app, the @deepseek-ai/* dependencies. */
  dshVersion: string
  /** dsh-doc's templates folder in the running dsh (for ui and mcp). */
  shippedTemplates?: string
  /**
   * kind tool only: the plugin has settings (a Config schema with defaults), with an example
   * setting read inside the tool. dsh shows no form for them: they are changed in the
   * profile's patch. Needs schemasteryVersion.
   */
  settings?: boolean
  /**
   * kind tool only: a connector that needs the user's own credential (an API key). Adds a form for
   * it on the Plugins page (client.js), a route that keeps it in dsh's credential store, and the
   * settings `apiKey` (for a trial) and `endpoint`. Needs schemasteryVersion. See scaffold-credential.ts.
   */
  credential?: boolean
  /**
   * kind tool only: the name of the service the connector provides to the apps of the build
   * (camelCase, e.g. `hnHiring`). The connector then calls `ctx.provide` with the same operation
   * its tool calls, and an app asks for it with `ctx.inject([name], …)` (recipe connector-call).
   */
  service?: string
  /** kind app only: what the user gives the panel. 'file' starts from a panel that takes a file (fileAppFiles); the default, 'text', from one that takes typed text. */
  input?: 'text' | 'file'
  /**
   * kind app only: the screen the user agreed to in the plan (runs.ts, ScreenContract). With one,
   * the screen is written from it — its controls, in the kinds it names, with its labels — so the
   * first app trial finds the screen the contract check expects (scaffold-screen.ts).
   */
  screen?: ScreenContract
  protectedWrites?: ProtectedWrite[]
  /** The running dsh's @deepseek-ai/schemastery version, pinned for settings. */
  schemasteryVersion?: string
  /** kind mode: Creator's plugin rows to start from (live registry, else the bundled copy). */
  creator?: readonly Entry[]
  /** kind mode: the preset id (default: from the package name). */
  modeId?: string
  /** kind mode: tools the mode must not offer. */
  forbidTools?: readonly string[]
}

export interface ScaffoldResult {
  dir: string
  kind: Kind
  files: string[]
  /** Commands still to run, in order (e.g. installing dependencies). */
  next: string[]
  /** kind mode: the preset id and what was taken out of Creator's list. */
  mode?: ModeRows & { id: string }
}

const NAME = /^(@[a-z0-9-]+\/)?[a-z][a-z0-9-]{1,60}$/
export const rowId = (name: string) => name.replace(/^@[^/]+\//, '')
const snake = (s: string) => rowId(s).replace(/-/g, '_')

/** The bundle's icon: the glyph it named on the family's tile, else the placeholder (src/icon.ts). */
function iconOf(o: ScaffoldOptions): string {
  if (!o.icon) return placeholderIcon(o.title)
  const icon = namedIcon(o.icon)
  if (!icon) throw new Error(`icon "${o.icon}" is not one of Apps Agent's glyphs. Nearest: ${nearestGlyphs(o.icon).join(', ')}. All of them: ${glyphNames().join(' ')}`)
  return icon
}

async function ensureEmpty(dir: string) {
  const s = await stat(dir).catch(() => undefined)
  if (!s) return mkdir(dir, { recursive: true })
  if (!s.isDirectory()) throw new Error(`${dir} exists and is not a directory`)
  if ((await readdir(dir)).length > 0) throw new Error(`${dir} is not empty; choose a new directory`)
}

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`

/** The slot Apps Agent's Apps page declares (client/apps.js). An app's screen registers in it. */
const APPS_SLOT = 'dsh-apps.apps'

/** The first dsh an app's kit is a chunk on: package-local chunks are checked there. On an earlier one the kit is inlined in client.js. */
const KIT_CHUNK_SINCE = '0.2.2-rc.5'
const kitIsChunk = (dshVersion: string) => compareVersions(dshVersion, KIT_CHUNK_SINCE) >= 0
const kitIcons = () => JSON.stringify(Object.fromEntries(SCREEN_GLYPHS.map(name => [name, glyphMarkup(name) ?? ''])))

/**
 * An app's own copy of the look kit: dsh's package-local chunk format (a factory registered as
 * `client.kit.js` of the package, which the screen fetches with `require.async`). It is in the
 * bundle, so its fingerprint covers it and the app keeps the look its trial saw; and it is apart from
 * client.js, so the agent that reads the screen to change it does not read the kit.
 */
function kitChunk(o: Pick<ScaffoldOptions, 'name'>): string {
  return `// ${o.name}'s look kit: the stylesheet and line icons its screen (client.js) is built from, so it
// looks like a page of the Harness. Written by the scaffold; the screen fetches it when it opens.
window.__ModuleLoader__.load({
  id: ${JSON.stringify(o.name)},
  chunk: 'client.kit.js',
  factory() {
    return {
      css: \`${kitCss(rowId(o.name))}\`,
      icons: ${kitIcons()},
    };
  },
});
`
}

/**
 * Source text both app screens share: dsh's theme tokens for a screen as wide as the main column,
 * what the Apps page shows on the app's tile, and the registration that puts the tile there.
 * The component is named `App` in both.
 */
function appScreen(o: ScaffoldOptions) {
  return {
    styles: `${kitIsChunk(o.dshVersion) ? `// The look kit: the classes a screen is built from, so it looks like a page of the Harness (the
    // playbook's guides/look.md lists them), and the line icons. It is this app's own, in
    // client.kit.js beside this file, which dsh fetches when the screen first opens: there is no need
    // to read or change it. Build the screen from its classes. Add a rule of your own only for what
    // it lacks, with dsh's theme tokens; apps_check refuses a colour that is not a token.
    let kit = null;
    const loadKit = () => kit ? Promise.resolve(kit) : require.async('./client.kit.js').then(k => (kit = k));
    const useKit = () => { const [k, setK] = React.useState(kit); React.useEffect(() => { let live = true; if (!k) loadKit().then(x => { if (live) setK(x); }); return () => { live = false; }; }, []); return k; };
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    function KitRoot({ children }) {
      const k = useKit();
      return h('div', { className: '${KIT_ROOT}', 'data-app': '${rowId(o.name)}' }, k ? h('style', null, k.css) : null, h('div', { className: 'k-page' }, children));
    }
    const Screen = (...children) => h(KitRoot, null, ...children);
    // A line icon for a button or an empty state, drawn in the text colour: Icon('copy'). The names are
    // client.kit.js's; one it lacks goes in ICONS, as the elements of a 24 by 24 line drawing.
    const ICONS = {};
    function KitIcon({ name }) {
      const k = useKit();
      return h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: ICONS[name] ?? k?.icons[name] ?? '' } });
    }
    const Icon = name => h(KitIcon, { name });` : `// The look kit: the classes a screen is built from, so it looks like a page of the Harness (the
    // playbook's guides/look.md lists them). Its sizes are the Harness's own, its
    // colours are dsh's theme tokens, which follow the user's light or dark choice, and its text
    // follows the size the user set. Build the screen from these classes. Add a rule of your own
    // below the kit only for what it lacks, with the same tokens; apps_check refuses a colour that
    // is not a token.
    const KIT = \`${kitCss(rowId(o.name))}\`;
    // The root every screen is wrapped in: the kit's rules apply only inside it.
    const Screen = (...children) => h('div', { className: '${KIT_ROOT}', 'data-app': '${rowId(o.name)}' }, h('style', null, KIT), h('div', { className: 'k-page' }, ...children));
    // Line icons for buttons and empty states, drawn in the text colour: Icon('copy').
    const ICONS = ${kitIcons()};
    const Icon = name => h('svg', { className: 'k-icon', viewBox: '0 0 24 24', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: ICONS[name] ?? '' } });`}
    // A card's Copy button: it says so in its own words, since a plugin has no toast.
    function CopyButton({ text, label }) {
      const [copied, setCopied] = React.useState(false);
      const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } };
      return h('button', { type: 'button', className: 'k-button k-quiet k-small', onClick: copy }, Icon(copied ? 'check' : 'copy'), copied ? 'Copied' : label);
    }`,
    about: `// What the Apps page shows on this app's tile: one line, and the icon (the same drawing as icon.svg).
    App.app = { description: ${JSON.stringify(o.description)}, icon: ${JSON.stringify(flatIcon(iconOf(o)))} };`,
    register: `// The Apps page (Apps Agent's) declares the slot "${APPS_SLOT}" and shows a tile for each registration.
        // The id is this package's name: apps_trial opens the tile by it. dsh removes the registration,
        // and so the tile, when this app is turned off or uninstalled.
        ctx.slots.inject('${APPS_SLOT}', () => ctx.slots.register({ name: '${APPS_SLOT}', id: '${o.name}', label: ${JSON.stringify(o.title)} }, App));`,
  }
}

function toolFiles(o: ScaffoldOptions): Record<string, string> {
  const files = toolFilesOf(o)
  return o.service ? { ...files, 'index.js': withService(files['index.js']!, o.service, o.credential ? 'credential' : o.settings ? 'settings' : 'plain'), 'test/plugin.test.mjs': testWithService(files['test/plugin.test.mjs']!) } : files
}

/** The bundle's own test, with a ctx that keeps what the plugin provides, and a test that it provides its service. */
function testWithService(source: string): string {
  if (!source.includes('plugin.apply({')) throw new Error('the tool template\'s test has no plugin.apply({ to give a provide to')
  return source
    .replace("import * as plugin from '../index.js'\n", "import * as plugin from '../index.js'\n\n/** What the plugin provided, by service name, as cordis keeps it for the apps that ask. */\nconst provided = {}\nconst provide = (name, value) => { provided[name] = value; return () => {} }\n")
    .replaceAll('plugin.apply({', 'plugin.apply({ provide,')
    + `\ntest('the plugin provides the service the apps of its build ask for, with the operation its tool calls', () => {\n  assert.equal(typeof provided[plugin.SERVICE]?.echo, 'function')\n})\n`
}

/** A service name an app can ask for: camelCase, from a bundle name such as `hn-hiring`. */
export const serviceName = (name: string): string => rowId(name).replace(/-+([a-z0-9])/g, (_m, c: string) => c.toUpperCase())

/**
 * The connector's index.js with the service the apps of its build use: its name exported, and
 * `ctx.provide` with the same operation its tool calls. cordis removes the service when the plugin
 * unloads, so an app that asked for it with `ctx.inject` loses its tool with it.
 */
function withService(index: string, service: string, variant: 'plain' | 'settings' | 'credential'): string {
  const call = variant === 'credential' ? 'async text => echo(text, { key: await keyOf(ctx, config), endpoint: config.endpoint || DEFAULT_ENDPOINT })' : variant === 'settings' ? 'text => echo(text, config)' : 'text => echo(text)'
  const head = /^export function apply\(ctx(?:, config)?\) \{\n/m
  if (!head.test(index)) throw new Error('the tool template has no apply(ctx) to put the service in')
  return index
    .replace(head, m => `/** The name an app of this build asks for: \`ctx.inject(['${service}'], …)\`. */\nexport const SERVICE = '${service}'\n\n${m}  // What the apps of this build call, by name: the same operations as the tools, never a copy of\n  // them in an app. cordis removes it when this plugin is turned off. Replace echo with the real ones.\n  ctx.provide(SERVICE, {\n    echo: ${call},\n  })\n`)
}

function toolFilesOf(o: ScaffoldOptions): Record<string, string> {
  const id = rowId(o.name)
  const tool = `${snake(o.name)}_echo`
  if (o.credential) {
    const src = credentialSources({ name: o.name, id, tool, title: o.title, description: o.description })
    return {
      'package.json': json({
        name: o.name,
        version: '0.1.0',
        private: true,
        description: o.description,
        type: 'module',
        main: 'index.js',
        exports: { '.': './index.js', './client': './client.js', './locale/*.json': './locale/*.json', './icon': './icon.svg', './package.json': './package.json' },
        files: ['index.js', 'client.js', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg'],
        engines: { node: '>=22.19.0', dsh: dshRange(o.dshVersion) },
        // The form waits for the Plugins page, whose slot it fills.
        dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', immediately: true, inject: ['@deepseek-ai/dsh-client-ui-plugin-manager'] } },
        scripts: { test: 'node --test "test/**/*.test.mjs"' },
        dependencies: { '@deepseek-ai/dsh-tools': o.dshVersion, '@deepseek-ai/schemastery': o.schemasteryVersion ?? '3.19.0' },
      }),
      'cordis.patch.yml': `# ${o.title}: one row. Its host half is index.js; client.js is the form for the user's API key on the Plugins page. Applied after dsh's own bundles; the user's profile patch still wins.\n- insert:\n    - id: ${id}\n      name: '${o.name}'\n`,
      'index.js': src.host,
      'client.js': src.client,
      'test/plugin.test.mjs': src.test,
      'locale/en.json': json({ meta: { title: o.title, description: o.description, detail: 'docs/DETAIL.md' } }),
      'docs/DETAIL.md': `# ${o.title}\n\n${o.description}\n\nIt needs your API key: save it in the form below. (It is stored as \`${credentialName(id)}\`.)\n\n## Tools\n\n- \`${tool}\`: sends a text to the service (example; replace).\n`,
      'icon.svg': iconOf(o),
    }
  }
  return {
    'package.json': json({
      name: o.name,
      version: '0.1.0',
      private: true,
      description: o.description,
      type: 'module',
      main: 'index.js',
      exports: { '.': './index.js', './locale/*.json': './locale/*.json', './icon': './icon.svg', './package.json': './package.json' },
      files: ['index.js', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg'],
      engines: { node: '>=22.19.0', dsh: dshRange(o.dshVersion) },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      scripts: { test: 'node --test "test/**/*.test.mjs"' },
      // dsh resolves nothing for a bundle outside its installation: the bundle installs its own copy, pinned exactly.
      dependencies: { '@deepseek-ai/dsh-tools': o.dshVersion, ...(o.settings ? { '@deepseek-ai/schemastery': o.schemasteryVersion ?? '3.19.0' } : {}) },
    }),
    'cordis.patch.yml': `# ${o.title}: one host plugin row. Applied after dsh's own bundles; the user's profile patch still wins.\n- insert:\n    - id: ${id}\n      name: '${o.name}'\n`,
    'index.js': o.settings ? `/**
 * ${o.title}: ${o.description}
 *
 * Host plugin with settings. \`Config\` declares them: dsh fills in defaults and passes the
 * values to apply(). It shows no form for them (they are changed in the profile's patch). Read them inside execute(), not at
 * registration, and they stay current when the user edits them. Replace the example setting
 * and the example tool with the real ones.
 */
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = '${o.name}'
export const inject = ['tools']

/** The plugin's settings, with their defaults. */
export const Config = Schema.object({
  prefix: Schema.string().default('Echo').description('Text put before the echoed text. Replace with this plugin\\'s real settings.'),
})

/** The tool's work, kept separate from registration so tests can call it directly. */
export function echo(text, config) {
  return { text: \`\${config.prefix}: \${text}\`, length: text.length }
}

export function apply(ctx, config) {
  ctx.tools.register(defineTool({
    name: '${tool}',
    description: 'Echo a piece of text back with its length. Replace with what this plugin really does.',
    parameters: {
      text: { type: 'string', required: true, description: 'The text to echo back.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly.
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' }, length: { type: 'integer' } } },
      render: (_args, value) => [{ type: 'text', text: \`\${value.text} (\${value.length} characters)\` }],
    },
    async execute(args) {
      return echo(args.text, config)
    },
  }))
}
` : `/**
 * ${o.title}: ${o.description}
 *
 * Host plugin. It registers one model-facing tool on dsh's tool registry. Replace the
 * example tool with the real one; keep the schema flat, with a description on every parameter.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = '${o.name}'
export const inject = ['tools']

/** The tool's work, kept separate from registration so tests can call it directly. */
export function echo(text) {
  return { text, length: text.length }
}

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: '${tool}',
    description: 'Echo a piece of text back with its length. Replace with what this plugin really does.',
    parameters: {
      text: { type: 'string', required: true, description: 'The text to echo back.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly.
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' }, length: { type: 'integer' } } },
      render: (_args, value) => [{ type: 'text', text: \`\${value.text} (\${value.length} characters)\` }],
    },
    async execute(args) {
      return echo(args.text)
    },
  }))
}
`,
    'test/plugin.test.mjs': o.settings ? `import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../index.js'

test('the plugin registers ${tool}', () => {
  const tools = []
  plugin.apply({ tools: { register: t => { tools.push(t); return () => {} } } }, plugin.Config({}))
  assert.deepEqual(tools.map(t => t.name), ['${tool}'])
})

test('settings have defaults, and a changed setting changes the result', () => {
  assert.equal(plugin.Config({}).prefix, 'Echo')
  assert.deepEqual(plugin.echo('hi', plugin.Config({})), { text: 'Echo: hi', length: 2 })
  assert.deepEqual(plugin.echo('hi', plugin.Config({ prefix: 'Said' })), { text: 'Said: hi', length: 2 })
})
` : `import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../index.js'

test('the plugin registers ${tool}', () => {
  const tools = []
  plugin.apply({ tools: { register: t => { tools.push(t); return () => {} } } })
  assert.deepEqual(tools.map(t => t.name), ['${tool}'])
})

test('${tool} echoes the text with its length', async () => {
  assert.deepEqual(plugin.echo('hello'), { text: 'hello', length: 5 })
})
`,
    'locale/en.json': json({ meta: { title: o.title, description: o.description, detail: 'docs/DETAIL.md' } }),
    'docs/DETAIL.md': `# ${o.title}\n\n${o.description}\n\n## Tools\n\n- \`${tool}\`: echoes text with its length (example; replace).\n`,
    'icon.svg': iconOf(o),
  }
}

/** The MCP server name dsh namespaces the tools with (mcp__<serverName>__<tool>): [A-Za-z0-9_-]{1,32}. */
const mcpServerName = (name: string) => snake(name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32)

/**
 * kind mcp-server. The patch mounts dsh's MCP client on the bundle's own server.mjs, started
 * with the Node that runs dsh (process.execPath with ELECTRON_RUN_AS_NODE, since inside the
 * Desktop app that is Electron), the script resolved from this package wherever it is installed.
 */
function mcpServerFiles(o: ScaffoldOptions): Record<string, string> {
  const id = rowId(o.name)
  const serverName = mcpServerName(o.name)
  return {
    'package.json': json({
      name: o.name,
      version: '0.1.0',
      private: true,
      description: o.description,
      type: 'module',
      exports: { './server.mjs': './server.mjs', './locale/*.json': './locale/*.json', './icon': './icon.svg', './package.json': './package.json' },
      files: ['server.mjs', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg'],
      engines: { node: '>=22.19.0', dsh: dshRange(o.dshVersion) },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      scripts: { test: 'node --test "test/**/*.test.mjs"' },
    }),
    'cordis.patch.yml': `# ${o.title}: mounts this bundle's own MCP server (server.mjs) with dsh's MCP client.
# Its tools are registered as mcp__${serverName}__<tool name>.
- insert:
    - id: ${id}
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: ${serverName}
        transport: stdio
        command: !!js process.execPath
        args:
          - !!js process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('${o.name}/server.mjs')
        env:
          ELECTRON_RUN_AS_NODE: '1'
        failOnStartupError: true
`,
    'server.mjs': `/**
 * ${o.title}: ${o.description}
 *
 * A Model Context Protocol server over stdio, with no dependencies: newline-delimited
 * JSON-RPC 2.0 on stdin/stdout (the MCP stdio transport), diagnostics on stderr only.
 * dsh starts it through @deepseek-ai/dsh-mcp-client (cordis.patch.yml) and registers each
 * tool as mcp__<serverName>__<name>.
 *
 * Add the real tools to TOOLS: a name, a description, a JSON Schema for the arguments, and
 * run(args), which returns the result (a string, or any JSON value) or throws for an error
 * the caller should see. Replace the example tool.
 */
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

export const SERVER = { name: '${serverName}', version: '0.1.0' }

export const TOOLS = [
  {
    name: 'echo',
    description: 'Echo a piece of text back with its length. Replace with what this server really does.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'The text to echo back.' } },
      required: ['text'],
      additionalProperties: false,
    },
    run: ({ text }) => ({ text, length: text.length }),
  },
]

/** One tool call, as the server answers it: MCP content, with isError for a failure. */
export async function callTool(name, args = {}) {
  const tool = TOOLS.find(t => t.name === name)
  if (!tool) return { content: [{ type: 'text', text: \`Error: unknown tool \${name}\` }], isError: true }
  try {
    const value = await tool.run(args)
    return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] }
  } catch (error) {
    return { content: [{ type: 'text', text: \`Error: \${error instanceof Error ? error.message : String(error)}\` }], isError: true }
  }
}

/** The answer to one JSON-RPC request; undefined for a notification. */
export async function handle(message) {
  const { id, method, params } = message
  if (id === undefined || id === null) return undefined
  const ok = result => ({ jsonrpc: '2.0', id, result })
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: SERVER })
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
    case 'tools/call':
      return ok(await callTool(params?.name, params?.arguments ?? {}))
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: \`Method not found: \${method}\` } }
  }
}

function serve() {
  const lines = createInterface({ input: process.stdin })
  lines.on('line', async line => {
    if (!line.trim()) return
    let message
    try { message = JSON.parse(line) } catch { process.stdout.write(\`\${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\\n\`); return }
    const reply = await handle(message)
    if (reply) process.stdout.write(\`\${JSON.stringify(reply)}\\n\`)
  })
  lines.on('close', () => process.exit(0))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) serve()
`,
    'test/server.test.mjs': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { callTool } from '../server.mjs'

/** Start the server as dsh does (stdio), send requests, and collect the answers by id. */
async function talk(requests) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] })
  const answers = new Map()
  let buffer = ''
  child.stdout.on('data', chunk => {
    buffer += chunk
    for (let i; (i = buffer.indexOf('\\n')) >= 0; buffer = buffer.slice(i + 1)) { const m = JSON.parse(buffer.slice(0, i)); answers.set(m.id, m) }
  })
  for (const r of requests) child.stdin.write(\`\${JSON.stringify({ jsonrpc: '2.0', ...r })}\\n\`)
  const want = requests.filter(r => r.id !== undefined).length
  for (let t = 0; answers.size < want && t < 100; t++) await new Promise(r => setTimeout(r, 50))
  child.stdin.end()
  return answers
}

test('the server answers the MCP handshake, lists its tools and runs them over stdio', async () => {
  const a = await talk([
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hello' } } },
  ])
  assert.equal(a.get(1).result.protocolVersion, '2025-06-18')
  assert.deepEqual(a.get(2).result.tools.map(t => t.name), ['echo'])
  assert.deepEqual(JSON.parse(a.get(3).result.content[0].text), { text: 'hello', length: 5 })
})

test('a tool that throws answers with isError', async () => {
  assert.equal((await callTool('no_such_tool')).isError, true)
})
`,
    'locale/en.json': json({ meta: { title: o.title, description: o.description, detail: 'docs/DETAIL.md' } }),
    'docs/DETAIL.md': `# ${o.title}\n\n${o.description}\n\n## Tools\n\n- \`mcp__${serverName}__echo\`: echoes text with its length (example; replace).\n`,
    'icon.svg': iconOf(o),
  }
}

/** Copy one of dsh's shipped templates, renamed, with English display text replaced. */
async function shippedFiles(o: ScaffoldOptions, template: 'decoration' | 'mcp'): Promise<Record<string, string | { copy: string }>> {
  if (!o.shippedTemplates) throw new Error(`the ${o.kind} kind copies dsh's shipped template, which this process cannot locate; run inside DeepSeek Harness`)
  const src = join(o.shippedTemplates, template)
  const oldName = template === 'decoration' ? '@local/my-decoration' : '@local/demo-mcp'
  const oldId = rowId(oldName)
  const id = rowId(o.name)
  const out: Record<string, string | { copy: string }> = {}
  const walk = async (rel: string) => {
    for (const entry of await readdir(join(src, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) { await walk(r); continue }
      if (r.startsWith('locale/') && r !== 'locale/en.json') continue // other locales hold template copy
      if (r === 'icon.svg' || r === 'docs/preview.svg') continue // replaced below: no template artwork
      if (/\.(json|ya?ml|js|mjs|md)$/.test(r)) out[r] = (await readFile(join(src, r), 'utf8')).split(oldName).join(o.name).split(oldId).join(id)
      else out[r] = { copy: join(src, r) }
    }
  }
  await walk('')
  const pkg = JSON.parse(out['package.json'] as string)
  pkg.description = o.description
  pkg.version = '0.1.0'
  pkg.engines = { ...(pkg.engines ?? {}), dsh: dshRange(o.dshVersion) }
  out['package.json'] = json(pkg)
  out['locale/en.json'] = json({ meta: { title: o.title, description: o.description, detail: 'docs/DETAIL.md' } })
  out['docs/DETAIL.md'] = `# ${o.title}\n\n${o.description}\n`
  out['icon.svg'] = iconOf(o)
  return out
}

/**
 * kind app: a screen the user acts on, opened from its tile on Apps Agent's Apps page, and the host
 * half that does the work. One operation (`countWords`) with two callers, as dsh's own guidance
 * asks: the panel, through a route on dsh's web server, and the agent, through a tool. It starts
 * with a slot that takes a panel and a route from the panel to its host half, both working.
 *
 * In dsh's web profile (checked on 0.2.2-rc.3), the page and a `webServer` route share one origin,
 * the handler gets Node's request and response, and dsh adds no sign-in to the route.
 */
function appFiles(o: ScaffoldOptions): Record<string, string> {
  const id = rowId(o.name)
  const screen = appScreen(o)
  const tool = `${snake(o.name)}_count`
  const route = `/${id}/count`
  return {
    'package.json': json({
      name: o.name,
      version: '0.1.0',
      private: true,
      description: o.description,
      type: 'module',
      main: 'index.js',
      exports: { '.': './index.js', './client': './client.js', './locale/*.json': './locale/*.json', './icon': './icon.svg', './package.json': './package.json' },
      files: ['index.js', 'client.js', ...(kitIsChunk(o.dshVersion) ? ['client.kit.js'] : []), 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg'],
      engines: { node: '>=22.19.0', dsh: dshRange(o.dshVersion) },
      dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', immediately: true, inject: ['@deepseek-ai/dsh-client-ui-sidebar'] } },
      scripts: { test: 'node --test "test/**/*.test.mjs"' },
      dependencies: { '@deepseek-ai/dsh-tools': o.dshVersion },
    }),
    ...(kitIsChunk(o.dshVersion) ? { 'client.kit.js': kitChunk(o) } : {}),
    'cordis.patch.yml': `# ${o.title}: one row. Its host half is index.js, its screen client.js${kitIsChunk(o.dshVersion) ? ', whose look kit is client.kit.js' : ''}. Applied after dsh's own bundles; the user's profile patch still wins.\n- insert:\n    - id: ${id}\n      name: '${o.name}'\n`,
    'index.js': `/**
 * ${o.title}: ${o.description}
 *
 * The host half of an app. One operation, two callers: the screen (client.js) calls it through
 * the route below, and the agent through the tool, so both always agree. Replace the example
 * operation with the real one, and keep it in one function that both call.
 *
 * To use a connector, ask for its service with \`ctx.inject(['hubspot'], scoped => …)\` inside apply,
 * not in \`inject\` above: there a missing connector stops the app from loading (recipe
 * connector-call in the playbook's recipes guide). Never copy its code. To give the app its own agent mode, add the rows \`apps_scaffold\` kind
 * mode writes to this bundle's patch.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = '${o.name}'
export const inject = ['tools']
export const ROUTE = '${route}'

/** The operation. Tests call it directly. */
export function countWords(text) {
  return { words: String(text ?? '').trim().split(/\\s+/).filter(Boolean).length }
}

/** The route's handler: Node's request and response. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res) {
  const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') return reply(405, { error: 'use POST' })
    ${requestBody("1_000_000", "return reply(413, { error: 'the request is too large' })", '    ')}
    reply(200, await countWords(JSON.parse(body || '{}').text))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: '${tool}',
    description: 'Count the words in a piece of text. Replace with what this plugin really does.',
    parameters: {
      text: { type: 'string', required: true, description: 'The text to count the words of.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly.
      schema: { type: 'object', additionalProperties: false, properties: { words: { type: 'integer' } } },
      render: (_args, value) => [{ type: 'text', text: \`\${value.words} words\` }],
    },
    async execute(args) {
      return countWords(args.text)
    },
  })), '${id}.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: handle }), '${id}.route')
  })
}
`,
    'client.js': `// ${o.title}: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column. It calls the host half through its route and shows the result, or the reason for a
// failure. Name each field with a label a user would read: apps_trial kind "app" opens this screen
// from its tile, then finds fields and buttons by those names.
window.__ModuleLoader__.load({
  id: '${o.name}',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    ${screen.styles}
    function App() {
      const [text, setText] = React.useState('');
      const [result, setResult] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      async function count() {
        setBusy(true);
        try {
          const response = await fetch('${route}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
          const body = await response.json();
          setResult(response.ok ? body.words + ' words' : 'Could not count: ' + (body.error ?? response.status));
        } catch (error) {
          setResult('Could not count: ' + error.message);
        } finally {
          setBusy(false);
        }
      }
      return Screen(
        h('p', { className: 'k-lead' }, ${JSON.stringify(o.description)}),
        h('form', { className: 'k-card', onSubmit: event => { event.preventDefault(); count(); } },
          h('label', { className: 'k-field' }, 'Text to count',
            h('input', { type: 'text', name: 'text', autoComplete: 'off', className: 'k-input', value: text, placeholder: 'Type or paste some text', onChange: event => setText(event.target.value) })),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, 'Count'),
            busy ? h('progress', { 'aria-label': 'Counting' }) : null)),
        h('section', { className: 'k-card' },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, 'Result'),
            result ? h(CopyButton, { text: result, label: 'Copy' }) : null),
          h('output', { 'aria-live': 'polite', className: 'k-result' }, result),
          result ? null : h('div', { className: 'k-empty' }, Icon('sparkles'), h('strong', null, 'Nothing counted yet'), 'Type some text above, then press Count.')));
    }
    ${screen.about}
    return {
      inject: ['slots'],
      apply(ctx) {
        ${screen.register}
      },
    };
  },
});
`,
    'test/plugin.test.mjs': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

test('the operation counts words', () => {
  assert.deepEqual(plugin.countWords('the quick  brown fox'), { words: 4 })
  assert.deepEqual(plugin.countWords(''), { words: 0 })
})

test('the plugin registers ${tool}, and its route when dsh has a web server', () => {
  const tools = [], routes = []
  const ctx = {
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }
  plugin.apply(ctx)
  assert.deepEqual(tools.map(t => t.name), ['${tool}'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
})

test('the route gives the screen the same answer as the tool, and a reason when it fails', async () => {
  const call = async (method, body) => {
    const req = Object.assign(Readable.from([body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res)
    return res
  }
  const ok = await call('POST', JSON.stringify({ text: 'one two three' }))
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(ok.body, { words: 3 })
  const bad = await call('POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
})
`,
    'locale/en.json': json({ meta: { title: o.title, description: o.description, detail: 'docs/DETAIL.md' } }),
    'docs/DETAIL.md': `# ${o.title}\n\n${o.description}\n\n## Screen\n\nOpens from its tile on the Apps page (example; replace).\n\n## Tools\n\n- \`${tool}\`: counts the words in a text (example; replace).\n`,
    'icon.svg': iconOf(o),
  }
}

/**
 * kind app whose plan names its screen: the same bundle as appFiles, with the screen, the host
 * half and the test written from the contract instead of the word-counting example
 * (scaffold-screen.ts). The package, its patch, its icon and its locale are the same.
 */
function contractAppFiles(o: ScaffoldOptions & { screen: ScreenContract }): Record<string, string> {
  const named = { name: o.name, title: o.title, description: o.description, id: rowId(o.name), tool: `${snake(o.name)}_run`, screen: o.screen, ...appScreen(o) }
  const protectedApp = Boolean(o.protectedWrites?.length)
  const source = protectedApp ? refundScreen(named) : screenSource(named)
  const files = appFiles(o)
  if (protectedApp) {
    const pkg = JSON.parse(files['package.json']!)
    pkg.dependencies['@deepseek-ai/schemastery'] = o.schemasteryVersion ?? '3.19.0'
    pkg.dependencies['@deepseek-ai/dsh-storage-domain'] = o.dshVersion
    pkg.dependencies.zod = '4.6.6'
    files['package.json'] = json(pkg)
  }
  return {
    ...files,
    'index.js': source.index,
    'client.js': source.client,
    'test/plugin.test.mjs': source.test,
    'docs/DETAIL.md': protectedApp ? '# Stripe refunds\n\nConfigure apiKey and baseUrl in the profile. The host asks for approval for each preview. Keep index.js intact. Use an isolated stand-in for trials.\n' : screenDetail(named),
  }
}

/**
 * kind app with `input: 'file'`: the same app (appFiles) with a file in place of typed text. The
 * panel sends the file's bytes as the body of its request to the route, its name in a header; the
 * tool takes a path and reads the same bytes; both call one operation on the bytes. Nothing of the
 * file is kept. A file is sent this way and not through dsh's `fileUploads`, which a headless
 * trial does not have.
 */
function fileAppFiles(o: ScaffoldOptions): Record<string, string> {
  const base = appFiles(o)
  const id = rowId(o.name)
  const screen = appScreen(o)
  const tool = `${snake(o.name)}_lines`
  const route = `/${id}/lines`
  return {
    ...base,
    'index.js': `/**
 * ${o.title}: ${o.description}
 *
 * The host half of an app that takes a file. One operation on the file's bytes, two callers: the
 * screen (client.js) sends the bytes as the body of a request to the route below, and the agent's
 * tool reads them from a path, so both always agree. Replace the example operation with the real
 * one, and keep it in one function that both call.
 *
 * To use a connector, ask for its service with \`ctx.inject(['transcribe'], scoped => …)\` inside apply,
 * not in \`inject\` above: there a missing connector stops the app from loading (recipe
 * connector-call in the playbook's recipes guide). Never copy its code. Work that takes more than a few seconds: answer the screen when it is done
 * and let the screen show that it is working meanwhile (a trial's "expect" step can wait with
 * \`within\`).
 */
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = '${o.name}'
export const inject = ['tools']
export const ROUTE = '${route}'
/** The largest file taken. Say it on the screen and in the tool's description when you change it. */
export const MAX_BYTES = 20_000_000

/** The operation, on the file's bytes. Tests call it directly. */
export function countLines(bytes, fileName) {
  if (!bytes?.length) throw new Error('the file is empty')
  if (bytes.length > MAX_BYTES) throw new Error(\`the file is larger than \${MAX_BYTES / 1_000_000} MB\`)
  const text = Buffer.from(bytes).toString('utf8')
  return { name: String(fileName || 'file'), bytes: bytes.length, lines: text.split('\\n').length - (text.endsWith('\\n') ? 1 : 0) }
}

/** The route's handler: Node's request and response. The body is the file; \`x-file-name\` its name. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res) {
  const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') return reply(405, { error: 'use POST' })
    const chunks = []
    let size = 0
    for await (const chunk of req) { const part = Buffer.from(chunk); size += part.length; if (size > MAX_BYTES) return reply(413, { error: \`the file is larger than \${MAX_BYTES / 1_000_000} MB\` }); chunks.push(part) }
    let fileName = ''
    try { fileName = decodeURIComponent(String(req.headers?.['x-file-name'] ?? '')) } catch { /* a name that does not decode is left out */ }
    reply(200, await countLines(Buffer.concat(chunks), basename(fileName)))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: '${tool}',
    description: 'Count the lines of a text file. Replace with what this plugin really does.',
    parameters: {
      path: { type: 'string', required: true, description: 'The file, by its path; a relative path is taken from the working directory.' },
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly.
      schema: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, bytes: { type: 'integer' }, lines: { type: 'integer' } } },
      render: (_args, value) => [{ type: 'text', text: \`\${value.lines} lines in \${value.name}\` }],
    },
    async execute(args, exec) {
      // The session's working directory: the host's own folder is not the user's workspace.
      const from = await ctx.get('workingDirectory').ensure(exec.agent, exec.signal)
      const file = isAbsolute(args.path) ? args.path : resolve(from, args.path)
      return countLines(await readFile(file), basename(file))
    },
  })), '${id}.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: handle }), '${id}.route')
  })
}
`,
    'client.js': `// ${o.title}: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column. The user chooses a file; its bytes go to the host half as the body of one request, and
// the screen shows the result, or the reason for a failure. Name each field with a label a user
// would read: apps_trial kind "app" opens this screen from its tile, then finds the file field and
// the buttons by those names.
window.__ModuleLoader__.load({
  id: '${o.name}',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    ${screen.styles}
    function App() {
      const [file, setFile] = React.useState(null);
      const [over, setOver] = React.useState(false);
      const [result, setResult] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      async function count() {
        if (!file) { setResult('Choose a file first.'); return; }
        setBusy(true);
        setResult('');
        try {
          const response = await fetch('${route}', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) }, body: file });
          const body = await response.json();
          setResult(response.ok ? body.lines + ' lines in ' + body.name : 'Could not count: ' + (body.error ?? response.status));
        } catch (error) {
          setResult('Could not count: ' + error.message);
        } finally {
          setBusy(false);
        }
      }
      return Screen(
        h('p', { className: 'k-lead' }, ${JSON.stringify(o.description)}),
        h('form', { className: 'k-card', onSubmit: event => { event.preventDefault(); count(); } },
          // The file field fills the drop zone, unseen: a click or a dropped file reaches it, and so do
          // the keyboard and a trial's "upload" step, which finds it by its aria-label.
          h('label', { className: 'k-drop' + (over ? ' k-over' : ''), onDragEnter: () => setOver(true), onDragLeave: () => setOver(false), onDrop: () => setOver(false) },
            Icon(file ? 'file' : 'upload'),
            h('strong', null, file ? file.name : 'Choose a file or drop it here'),
            h('span', null, file ? 'Choose another to replace it.' : 'A text file, up to 20 MB.'),
            h('input', { type: 'file', name: 'file', 'aria-label': 'File to count', onChange: event => setFile(event.target.files[0] ?? null) })),
          h('div', { className: 'k-row' },
            h('button', { type: 'submit', className: 'k-button', disabled: busy }, 'Count lines'),
            busy ? h('progress', { 'aria-label': 'Counting' }) : null)),
        h('section', { className: 'k-card' },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, 'Result'),
            result ? h(CopyButton, { text: result, label: 'Copy' }) : null),
          h('output', { role: 'status', className: 'k-result' }, result),
          result ? null : h('div', { className: 'k-empty' }, Icon('sparkles'), h('strong', null, 'Nothing counted yet'), 'Choose a file above, then press Count lines.')));
    }
    ${screen.about}
    return {
      inject: ['slots'],
      apply(ctx) {
        ${screen.register}
      },
    };
  },
});
`,
    'test/sample.txt': 'one\ntwo\nthree\n',
    'test/plugin.test.mjs': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

const sample = new URL('./sample.txt', import.meta.url)

test('the operation counts the lines of a file, and refuses an empty one', async () => {
  assert.deepEqual(plugin.countLines(await readFile(sample), 'sample.txt'), { name: 'sample.txt', bytes: 14, lines: 3 })
  assert.throws(() => plugin.countLines(Buffer.alloc(0), 'empty.txt'), /empty/)
})

test('the plugin registers ${tool}, and its route when dsh has a web server', () => {
  const tools = [], routes = []
  const ctx = {
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }
  plugin.apply(ctx)
  assert.deepEqual(tools.map(t => t.name), ['${tool}'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
})

test('the route gives the screen the same answer as the tool, and a reason when it fails', async () => {
  const call = async (method, chunks, name) => {
    const req = Object.assign(Readable.from(chunks), { method, headers: { 'x-file-name': encodeURIComponent(name) } })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res)
    return res
  }
  const ok = await call('POST', [await readFile(sample)], 'sample.txt')
  assert.equal(ok.statusCode, 200)
  assert.deepEqual(ok.body, { name: 'sample.txt', bytes: 14, lines: 3 })
  const bad = await call('POST', [], 'empty.txt')
  assert.equal(bad.statusCode, 400)
  assert.match(bad.body.error, /empty/)
})
`,
    'docs/DETAIL.md': `# ${o.title}\n\n${o.description}\n\n## Screen\n\nOpens from its tile on the Apps page and takes a file (example; replace).\n\n## Tools\n\n- \`${tool}\`: counts the lines of a text file (example; replace).\n`,
  }
}

function modeFiles(o: ScaffoldOptions): { files: Record<string, string>; mode: ModeRows & { id: string } } {
  if (!o.creator?.length) throw new Error('kind mode needs Creator\'s plugin list, and none was found')
  const id = o.modeId ?? modeId(o.name)
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('mode id must be lowercase letters, digits and hyphens')
  const persona = `You are ${o.title}, an agent mode of DeepSeek Harness powered by the {{model}} model. ${o.description}`
  const rows = modeRows(o.creator, o.forbidTools ?? [], persona)
  const pkg = {
    name: o.name, version: '0.1.0', private: true, type: 'module', description: o.description,
    engines: { dsh: dshRange(o.dshVersion) },
    exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg', './package.json': './package.json' },
    files: ['cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg'],
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }
  return {
    mode: { ...rows, id },
    files: {
      'package.json': json(pkg),
      'cordis.patch.yml': modePatch({ id, title: o.title, description: o.description, plugins: rows.plugins }),
      'locale/en.json': json({ meta: { title: o.title, description: o.description, detail: 'docs/DETAIL.md' } }),
      'docs/DETAIL.md': `# ${o.title}\n\n${o.description}\n\nSelect **${o.title}** in the agent mode selector of a new session.\n`,
      'icon.svg': iconOf(o),
    },
  }
}

export async function scaffold(o: ScaffoldOptions): Promise<ScaffoldResult> {
  if (!KINDS.includes(o.kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`)
  const invalid = writeProblem(o.protectedWrites)
  if (invalid) throw new Error(invalid)
  if (o.protectedWrites?.length && (o.kind !== 'app' || !o.screen)) throw new Error('Protected writes need an app with a screen')
  if (o.settings && o.kind !== 'tool') throw new Error('settings is only for kind tool')
  if (o.credential && o.kind !== 'tool') throw new Error('credential is only for kind tool')
  if (o.service && o.kind !== 'tool') throw new Error('service is only for kind tool')
  if (o.service && !/^[a-z][A-Za-z0-9]*$/.test(o.service)) throw new Error('service must be a camelCase name, such as hnHiring')
  if (o.input && o.kind !== 'app') throw new Error('input is only for kind app')
  if (o.screen && o.kind !== 'app') throw new Error('screen is only for kind app')
  if (o.screen && o.input === 'file') throw new Error('a screen the plan names already says which of its controls take a file: leave `input` out')
  if (o.forbidTools?.length && o.kind !== 'mode') throw new Error('forbid_tools is only for kind mode')
  if (!/^\d+\.\d+\.\d+/.test(String(o.dshVersion ?? ''))) throw new Error('dshVersion is required: the running dsh\'s version, which pins engines.dsh')
  if (!NAME.test(o.name)) throw new Error('name must be lowercase letters, digits and hyphens, optionally scoped (@local/my-plugin)')
  if (o.icon) iconOf(o) // an unknown glyph is refused before anything is written
  const built = o.kind === 'mode' ? modeFiles(o) : undefined
  const dir = resolve(o.dir)
  await ensureEmpty(dir)
  const files = built ? built.files : o.kind === 'tool' ? toolFiles(o) : o.kind === 'app' ? (o.screen ? contractAppFiles({ ...o, screen: o.screen }) : o.input === 'file' ? fileAppFiles(o) : appFiles(o)) : o.kind === 'mcp-server' ? mcpServerFiles(o) : await shippedFiles(o, o.kind === 'ui' ? 'decoration' : 'mcp')
  for (const [rel, content] of Object.entries(files)) {
    const target = join(dir, rel)
    await mkdir(join(target, '..'), { recursive: true })
    if (typeof content === 'string') await writeFile(target, content)
    else await copyFile(content.copy, target)
  }
  return {
    dir,
    kind: o.kind,
    files: Object.keys(files).sort(),
    next: o.kind === 'tool' || o.kind === 'app' ? [`npm install (in ${dir})`] : [],
    ...(built ? { mode: built.mode } : {}),
  }
}
