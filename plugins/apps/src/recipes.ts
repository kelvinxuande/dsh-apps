import { requestBody } from './request-body.js'
/**
 * Recipes: the few pieces of an app whose shape is settled, as source a build can take as it is.
 *
 * Why they are source in this repo and not prose in the playbook: a recipe nobody runs goes stale
 * quietly, and a build that takes a stale recipe pays for it twice. Each one here is exercised by
 * test/recipes.test.mjs — the screen halves in a real browser, the host halves in this process — so
 * what the guide shows a builder is what passed. The guide (playbook/apps-playbook/guides/
 * recipes.md) holds the same text, and a test keeps the two identical.
 *
 * A recipe is not a template. It is one part of a bundle the scaffold has already written: the
 * builder keeps the scaffold's shape (one operation, two callers; the contract's controls) and
 * drops the recipe into it.
 */

export interface Recipe {
  /** Its name in the guide and in `apps_scaffold`'s answer. */
  id: string
  title: string
  /** When a build should reach for it, in the words of the need, not the technique. */
  when: string
  /** What it rests on, and what a build still owes after taking it. */
  notes: readonly string[]
  /** Source for the host half (index.js), where the recipe has one. */
  host?: string
  /** Source for the screen (client.js), where the recipe has one. */
  screen?: string
}

/**
 * A list the user narrows. The filtering is the host half's work, not the screen's: the screen
 * sends what the controls hold and draws what comes back, so the agent's tool narrows the same list
 * the same way, and a trial of either proves the one operation.
 */
const listWithFilter: Recipe = {
  id: 'list-with-filter',
  title: 'A list the user narrows',
  when: 'the app shows rows and a control narrows them (a keyword, a list, a box to tick)',
  notes: [
    'The scaffolded screen already draws `rows` as a table, with the keys of the first row as its headings: the operation names its own columns.',
    'Filter in the host half, never in the screen. A screen that filters what it was given answers a different question from the tool, and the plan\'s example then passes on the screen and fails for the agent.',
    'Say the count in `summary`, in the plan\'s own words. That is what the plan\'s `shows` wording is checked against.',
    'A row\'s value that is a number stays a number: the screen reads it in a column of its own.',
  ],
  host: `/** Everything the app can show, from wherever it comes: the service, a file, saved state. */
async function everything() {
  // Replace with the real source. Keep it apart from the filtering: a trial can then
  // put known rows in front of the filter without reaching the service.
  return []
}

/** The rows that match what the user asked for. One place, so the screen and the tool agree. */
export function matching(rows, { keywords = '', remoteOnly = false } = {}) {
  const words = String(keywords).toLowerCase().split(/\\s+/).filter(Boolean)
  return rows.filter(row => {
    if (remoteOnly && !row.Remote) return false
    const text = Object.values(row).join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  })
}

export async function run(input = {}) {
  const rows = matching(await everything(), input)
  // The words the plan says the screen shows. One row and many read differently: say both.
  return { summary: \`\${rows.length} \${rows.length === 1 ? 'post' : 'posts'}\`, rows }
}`,
}

/** A file the app makes and the user keeps. */
const fileOut: Recipe = {
  id: 'file-out',
  title: 'A file the user downloads',
  when: 'the app makes something the user keeps as a file (an export, a report, a converted file)',
  notes: [
    'The bytes come from the host half, through a route of its own, so the screen never builds the file: the agent\'s tool answers with the same bytes, written where it was asked.',
    'A screen cannot save a file by itself. It asks the route, then puts the answer on an `<a download>` it clicks: a blob URL, revoked once the browser has taken it.',
    'The button that calls `download` is one the plan names: the scaffold already wrote it, so give its `onClick` (or its branch of `press`) to `download` instead of adding a button of your own.',
    'Name the file in the route\'s `content-disposition`, and keep the same name in the tool, so what the user gets and what the agent writes are one file.',
    'A trial cannot take a download from the browser. Prove the bytes through the tool (an `expect_text` of what the file holds) and prove the screen offers the file (an `expect` of the line it shows once the download is asked for).',
  ],
  host: `export const FILE_ROUTE = \`\${ROUTE}/file\`

// Register it beside the route the scaffold wrote, inside the same \`ctx.inject(['webServer'], …)\`:
//   scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: FILE_ROUTE, match: 'exact', handler: handleFile }), '<id>.file')

/** The file's bytes and its name, from the same work the screen and the tool both ask for. */
export async function fileOf(input = {}) {
  const { rows } = await run(input)
  const head = Object.keys(rows[0] ?? { Nothing: '' })
  const lines = [head.join(','), ...rows.map(row => head.map(column => csv(row[column])).join(','))]
  return { name: 'rows.csv', type: 'text/csv', bytes: Buffer.from(\`\${lines.join('\\n')}\\n\`, 'utf8') }
}

/** One CSV value: a comma, a quote or a line break means it is quoted. */
const csv = value => {
  const text = String(value ?? '')
  return /[",\\n]/.test(text) ? \`"\${text.replace(/"/g, '""')}"\` : text
}

/** The route the screen downloads from. The bytes are the body; the name is in the header. */
export async function handleFile(req, res) {
  try {
    ${requestBody("16_000_000", "{ res.statusCode = 413; res.end('request too large'); return }", '    ')}
    // A file control arrives as \`{ name, bytes }\`, as it does in \`handle\`.
    const input = JSON.parse(body || '{}', (_key, value) => typeof value?.base64 === 'string' ? { name: String(value.name ?? 'file'), bytes: Buffer.from(value.base64, 'base64') } : value)
    const file = await fileOf(input)
    res.statusCode = 200
    res.setHeader('content-type', file.type)
    res.setHeader('content-disposition', \`attachment; filename="\${file.name}"\`)
    res.end(file.bytes)
  } catch (error) {
    res.statusCode = 400
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: String(error?.message ?? error) }))
  }
}`,
  screen: `// The route the file comes from, below the screen's own: the same path the host half registered.
const FILE_ROUTE = ROUTE + '/file';

// Ask the host half for the file, then let the browser take it. A download gives the screen no
// answer of its own, so it says what happened in the words the result area already shows.
async function download() {
  setBusy(true);
  setError('');
  try {
    // A file the user chose travels as base64, through the scaffold's own \`sent\`.
    const packed = async value => Array.isArray(value) ? Promise.all(value.map(packed)) : value instanceof File ? sent(value) : value;
    const input = Object.fromEntries(await Promise.all(Object.entries(values).map(async ([key, value]) => [key, await packed(value)])));
    const response = await fetch(FILE_ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    if (!response.ok) throw new Error((await response.json()).error ?? 'the app answered ' + response.status);
    const name = (response.headers.get('content-disposition') ?? '').match(/filename="([^"]+)"/)?.[1] ?? 'download';
    const url = URL.createObjectURL(await response.blob());
    const link = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setResult({ summary: name + ' saved' });
  } catch (problem) {
    setError(problem.message);
  } finally {
    setBusy(false);
  }
}`,
}

/** The connector's side of a service an app uses: what connector-call asks for. */
const connectorService: Recipe = {
  id: 'connector-service',
  title: 'A connector\'s service for its apps',
  when: 'a connector of this build is used by an app (the plan has both), so the app calls the connector\'s operations by name',
  notes: [
    '`apps_scaffold` kind tool writes this part already for a connector that an app of the plan uses: `SERVICE` and the `ctx.provide` call. Put the real operations on it.',
    'Set retry policy per operation. For a user-controlled retry, surface the first failure to the caller, including a 503 with no Retry-After. Give that read its own retry policy even when it shares a helper with the feed. Keep the failed row in place, and on a click repeat only that row. Exercise one failed read, a visible error, the click, the recovered row and a reload that does not repeat saved work. A feed or metadata read can use bounded automatic retries.',
    'Provide the same functions the connector\'s tools call, never a second version of them: the app\'s example and the tool\'s example then prove one piece of code.',
    '`ctx.provide` is cordis\'s own: the service is gone when the connector is turned off or uninstalled, and an app that asked for it with `ctx.inject` loses its tool with it. Call it once in `apply`, not inside `ctx.effect`.',
    'Name the service in camelCase (`hnHiring`), and write that name in the app\'s `ctx.inject` (recipe *Calling a connector\'s service*). Nothing else declares it: no row and no field of package.json.',
    'The key stays here. An operation the service offers reads the key itself (`keyOf`, for a connector with a key form); the app never passes one.',
  ],
  host: `export const inject = ['tools']

/** The name an app asks for: ctx.inject(['hiringSource'], …). */
export const SERVICE = 'hiringSource'

/** The operation, one function: the service and the tool both call it. */
export async function posts(config) {
  const response = await fetch(\`\${config.baseUrl}/posts.json\`)
  if (!response.ok) throw new Error(\`the service answered \${response.status}\`)
  return response.json()
}

export function apply(ctx, config) {
  ctx.provide(SERVICE, { posts: () => posts(config) })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'hiring_posts',
    description: 'Lists this month\\'s hiring posts.',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: false, properties: { count: { type: 'number' } } }, render: (_a, v) => [{ type: 'text', text: \`\${v.count} posts\` }] },
    async execute() { return { count: (await posts(config)).length } },
  })), 'hiring-source.tool')
}`,
}

/** Using a connector this build also made, or one already installed. */
const connectorCall: Recipe = {
  id: 'connector-call',
  title: 'Calling a connector\'s service',
  when: 'the app needs an outside service a connector of this build (or one already installed) reaches',
  notes: [
    'Ask for the connector\'s service by name and call it. Never copy the connector\'s code or its key into the app: one bundle owns the service, and the app asks it.',
    'Ask with `ctx.inject([service], …)`, not in the bundle\'s own `inject`: a service named there that is not mounted stops the whole app from loading, while `ctx.inject` lets it load and say the connector is missing.',
    'The scaffold\'s route goes inside the same `apply`, beside the tool; it is left out here only to keep the recipe short.',
    'An app trial names each connector in `with`, so the trial installs them beside the app and fingerprints them; a trial that does not name them tests an app with no service.',
    'The key stays in the connector: the app never reads it, and a trial of the app gives the connector\'s settings, not the app\'s.',
  ],
  host: `export const inject = ['tools']

export function apply(ctx) {
  // The connector's service, if the Harness has it. Without the wrapper the whole app fails to
  // load where the connector is not installed; with it, the app loads and says so.
  ctx.inject(['hiringSource'], scoped => {
    scoped.effect(() => scoped.tools.register(defineTool({
      name: 'hiring_radar_run',
      description: 'Lists this month\\'s hiring posts.',
      parameters: { keywords: { type: 'string', description: 'Words a post must hold.' } },
      output: { schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' } } }, render: (_a, v) => [{ type: 'text', text: v.summary }] },
      async execute(args) { return run({ ...args, source: scoped.hiringSource }) },
    })), 'hiring-radar.tool')
  })
}

/** The work, with the service passed in: a test gives it a stand-in, and no call is hidden. */
export async function run(input = {}) {
  const source = input.source
  if (!source) return { summary: 'The hiring source is not installed yet.', rows: [] }
  const rows = matching(await source.posts(), input)
  return { summary: \`\${rows.length} \${rows.length === 1 ? 'post' : 'posts'}\`, rows }
}`,
}

/** State that outlives a restart, and the screen's controls put back as the user left them. */
const savedState: Recipe = {
  id: 'saved-state',
  title: 'State that outlives a restart',
  when: 'the app keeps something between visits (what the user saved, chose or wrote), or its screen opens with the controls as the user left them',
  notes: [
    'The shape, the rows it needs and its failures are in the services guide (`guides/host-services.md`, *Saved state*). This is that, as code.',
    'Check the rows are mounted here (`cordis_inspect_list`) before planning on it. Where they are not, the plan says where the data goes instead.',
    'Reads are synchronous once the domain is open; a write resolves only when it is durable. Hold the handle, and close it in the disposer of the effect that opened it.',
    'The screen puts back what was kept once, when it opens, and only into a control the user has not changed meanwhile: the answer can come after the user has started typing, and what they typed wins. Each control\'s `onChange` calls `change`, not `set`.',
    'Keep restoring apart from loading. An answer to the screen\'s own route never writes into the controls: a load the user started with one value that answers after they changed it would put the old value back. A screen that loads on open loads with what the controls hold once the restore has answered.',
    'Nothing is written until the user changes something, so opening the screen never overwrites what was kept. A file the user chose is not kept: it does not survive JSON.',
    'What the screen keeps is the user\'s, written only by the screen, through its own route. Keep the write out of the operation the screen and the tool share (`run`): an agent that asks the tool once would otherwise leave its question in the user\'s controls the next time they open the app. The tool may read what was kept; it writes it only where the plan says the agent keeps things for the user.',
    'Prove it across a restart: a trial that writes and reads in one go shows nothing about durability.',
  ],
  host: `import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

export const inject = ['tools']

/** Declared once, by the bundle that owns the data. The version rises when the shape changes. */
export const notes = defineDomain({
  name: 'hiring-radar',
  version: 1,
  tables: { saved: domainTable(z.object({ values: z.string(), at: z.string() })) },
})

/** Where the screen reads and keeps what its controls hold: below the screen's own route. */
export const KEPT_ROUTE = \`\${ROUTE}/kept\`

// Register it beside the route the scaffold wrote, inside the same \`ctx.inject(['webServer'], …)\`:
//   scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: KEPT_ROUTE, match: 'exact', handler: handleKept }), '<id>.kept')

let domain
let opening = Promise.resolve()

export function apply(ctx) {
  // Without the storage rows the app still loads; it just keeps nothing.
  ctx.inject(['storageDomain'], scoped => {
    scoped.effect(() => {
      opening = scoped.storageDomain.open(notes).then(opened => { domain = opened })
      // The agent may read what the user kept; only the screen writes it.
      scoped.effect(() => scoped.tools.register(defineTool({
        name: 'hiring_radar_kept',
        description: 'What the user left in the app\\'s controls, which it opens with next time.',
        parameters: {},
        output: { schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' } } }, render: (_a, v) => [{ type: 'text', text: v.summary }] },
        async execute() {
          await opening
          const values = kept()
          return { summary: Object.keys(values).length ? \`The app opens with \${JSON.stringify(values)}\` : 'The app keeps nothing yet.' }
        },
      })), 'hiring-radar.kept')
      return () => { domain?.close(); domain = undefined }
    }, 'hiring-radar.storage')
  })
}

/** What was kept, or nothing. Synchronous: the domain holds it in memory. */
export function kept(handle = domain) {
  const row = handle?.table('saved').get('last')
  return row ? JSON.parse(row.values) : {}
}

/** Keeps what the controls hold. Resolves once it is durable. */
export async function keep(values, handle = domain) {
  if (!handle) throw new Error('this app keeps nothing here: the storage rows are not mounted')
  await handle.table('saved').put('last', { values: JSON.stringify(values), at: new Date().toISOString() })
}

/** The screen's route: GET answers what was kept, PUT keeps the body. */
export async function handleKept(req, res) {
  res.setHeader('content-type', 'application/json')
  try {
    await opening
    if (req.method === 'GET') { res.statusCode = 200; res.end(JSON.stringify(kept())); return }
    ${requestBody("16_000_000", "{ res.statusCode = 413; res.end('request too large'); return }", '    ')}
    await keep(JSON.parse(body || '{}'))
    res.statusCode = 200
    res.end('{}')
  } catch (error) {
    res.statusCode = 400
    res.end(JSON.stringify({ error: String(error?.message ?? error) }))
  }
}`,
  screen: `// Where the screen keeps what its controls hold: the path the host half registered.
const KEPT_ROUTE = ROUTE + '/kept';

// Inside App, below \`set\`. Each control's onChange calls \`change\` in place of \`set\`, so the
// screen knows which controls the user has touched.
const touched = React.useRef(new Set());
const change = (key, value) => { touched.current.add(key); set(key, value); };
// What was kept, put back once when the screen opens, into the controls the user has not changed:
// the answer can come after they have started, and what they did wins.
React.useEffect(() => {
  let live = true;
  fetch(KEPT_ROUTE).then(response => (response.ok ? response.json() : {})).then(kept => {
    if (!live) return;
    for (const [key, value] of Object.entries(kept)) if (key in values && !touched.current.has(key)) set(key, value);
  }).catch(() => {});
  return () => { live = false; };
}, []);
// What the controls hold, kept half a second after the user stops changing them. Nothing is
// written before they change something, so opening the screen never overwrites what was kept.
React.useEffect(() => {
  if (!touched.current.size) return;
  const later = setTimeout(() => {
    // A chosen file does not survive JSON: its control is left out, and opens empty.
    const keeps = value => !(value instanceof File) && !(Array.isArray(value) && value.some(each => each instanceof File));
    const plain = Object.fromEntries(Object.entries(values).filter(([, value]) => keeps(value)));
    fetch(KEPT_ROUTE, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(plain) }).catch(() => {});
  }, 500);
  return () => clearTimeout(later);
}, [values]);`,
}

export const RECIPES: readonly Recipe[] = [listWithFilter, fileOut, connectorService, connectorCall, savedState]

export const recipe = (id: string): Recipe | undefined => RECIPES.find(r => r.id === id)

/** One recipe as the guide shows it: its heading, when to use it, its source and what it rests on. */
export function recipeMarkdown(r: Recipe): string {
  return [
    `### ${r.title}`,
    '',
    `**Use when** ${r.when}.`,
    '',
    ...(r.host ? ['The host half (index.js):', '', '```js', r.host, '```', ''] : []),
    ...(r.screen ? ['The screen (client.js):', '', '```js', r.screen, '```', ''] : []),
    ...r.notes.map(n => `- ${n}`),
  ].join('\n')
}
