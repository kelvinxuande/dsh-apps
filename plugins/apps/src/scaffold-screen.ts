import { requestBody } from './request-body.js'
/**
 * The screen of a scaffolded app, written from the plan's screen contract (runs.ts,
 * ScreenContract): the controls the user agreed to, each as the kind the plan says, wired to one
 * host-side operation that the agent's tool calls as well.
 *
 * Why it is generated and not described: every app trial checks the screen against the contract
 * (screen.ts, contractProblems), and a screen written by hand from prose misses a label or makes a
 * list a field. Generated from the same contract the check reads, the first trial finds the screen
 * it expects, and what is left for the builder is the operation, not the markup.
 *
 * What is generated and what is not. The controls, their labels and their kinds are the contract's,
 * so they are written in full. The wording the plan says the screen shows (`shows`) is the app's
 * own work: the screen earns those words by doing something, and a scaffold that printed them
 * would make the plan's examples pass while the app did nothing. They are left in a comment and in
 * docs/DETAIL.md, as what the operation still owes.
 *
 * A file control's bytes go to the host half as base64 inside the request, capped at a megabyte, so
 * one request carries every control's value. An app whose only input is a large file is better
 * started from `apps_scaffold` kind app with `input: "file"`, which streams the bytes.
 */
import type { ControlKind, ScreenContract, ScreenControl } from './runs.js'

/** One control of the contract with the name the generated code calls its value by. */
export interface NamedControl extends ScreenControl { key: string }

const RESERVED = new Set(['action', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'do', 'else', 'export', 'false', 'for', 'function', 'if', 'import', 'in', 'let', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield'])

/**
 * The name the code calls one control's value by, from its label: the label's words in camel case.
 * A label with nothing to make a name from, a name a keyword takes, and two labels that give the
 * same name are all numbered, so every control has a name of its own.
 */
export function controlKeys(controls: readonly ScreenControl[]): NamedControl[] {
  const taken = new Set<string>()
  return controls.map((c, i) => {
    const words = String(c.label).toLowerCase().match(/[a-z0-9]+/g) ?? []
    const base = words.map((w, n) => (n === 0 ? w : w[0].toUpperCase() + w.slice(1))).join('')
    let key = /^[a-z]/.test(base) && !RESERVED.has(base) ? base : `control${i + 1}`
    while (taken.has(key)) key = `${key}2`
    taken.add(key)
    return { ...c, key }
  })
}

const q = (v: unknown) => JSON.stringify(v)
const indent = (lines: string[], by: string) => lines.map(l => `${by}${l}`).join('\n')

/** The value a control starts at, as source. */
const initial = (c: NamedControl): string => (c.kind === 'checkbox' ? 'false' : c.kind === 'file' ? (c.multiple ? '[]' : 'null') : c.kind === 'list' ? q(c.options?.[0] ?? '') : "''")

/** One control as the screen draws it: the kind the plan says, labelled with the plan's own words. */
function controlMarkup(c: NamedControl): string {
  const label = q(c.label)
  switch (c.kind) {
    case 'field':
      return `h('label', { className: 'k-field' }, ${label},
  h('input', { type: 'text', name: ${q(c.key)}, autoComplete: 'off', className: 'k-input', value: values.${c.key}, onChange: event => set(${q(c.key)}, event.target.value) }))`
    case 'list':
      return `h('label', { className: 'k-field' }, ${label},
  h('span', { className: 'k-select' },
    h('select', { className: 'k-input', name: ${q(c.key)}, value: values.${c.key}, onChange: event => set(${q(c.key)}, event.target.value) },
      OPTIONS.${c.key}.map(option => h('option', { key: option, value: option }, option)))))`
    case 'checkbox':
      return `h('label', { className: 'k-check' },
  h('input', { type: 'checkbox', name: ${q(c.key)}, checked: values.${c.key}, onChange: event => set(${q(c.key)}, event.target.checked) }),
  ${label})`
    case 'file':
      if (c.multiple) return `h('div', { className: 'k-stack' },
  h('label', { className: 'k-drop' + (over === ${q(c.key)} ? ' k-over' : ''), onDragEnter: () => setOver(${q(c.key)}), onDragLeave: () => setOver(''), onDrop: () => setOver('') },
    Icon('upload'),
    h('strong', null, ${label}),
    h('span', null, 'Choose files or drop them here: up to ' + MOST_FILES + ', 1 MB each.'),
    // Each file chosen is added to those already there; one of the same name takes its place.
    h('input', { type: 'file', multiple: true, name: ${q(c.key)}, 'aria-label': ${label}, onChange: event => { const chosen = [...event.target.files]; event.target.value = ''; set(${q(c.key)}, [...values.${c.key}.filter(was => !chosen.some(file => file.name === was.name)), ...chosen].slice(-MOST_FILES)); } })),
  values.${c.key}.length ? h('ul', { className: 'k-list' }, values.${c.key}.map(file => h('li', { key: file.name, className: 'k-row' },
    Icon('file'), h('span', null, file.name),
    h('button', { type: 'button', className: 'k-button k-quiet k-small', 'aria-label': 'Remove ' + file.name, onClick: () => set(${q(c.key)}, values.${c.key}.filter(was => was !== file)) }, 'Remove')))) : null)`
      return `h('label', { className: 'k-drop' + (over === ${q(c.key)} ? ' k-over' : ''), onDragEnter: () => setOver(${q(c.key)}), onDragLeave: () => setOver(''), onDrop: () => setOver('') },
  Icon(values.${c.key} ? 'file' : 'upload'),
  h('strong', null, values.${c.key} ? values.${c.key}.name : ${label}),
  h('span', null, 'Choose a file or drop it here, up to 1 MB.'),
  h('input', { type: 'file', name: ${q(c.key)}, 'aria-label': ${label}, onChange: event => set(${q(c.key)}, event.target.files[0] ?? null) }))`
    default:
      return `h('button', { type: 'submit', className: 'k-button', disabled: busy, onClick: () => press(${label}) }, ${label})`
  }
}

/** The kinds that carry a value the operation is given; a button says which action was pressed. */
const inputs = (controls: readonly NamedControl[]) => controls.filter(c => c.kind !== 'button')
const buttons = (controls: readonly NamedControl[]) => controls.filter(c => c.kind === 'button')

const toolType = (kind: ControlKind) => (kind === 'checkbox' ? 'boolean' : 'string')
/** One tool parameter as source: several files are several paths. */
const toolParam = (c: NamedControl) => (c.kind === 'file' && c.multiple ? `{ type: 'array', items: { type: 'string' }, description: ${q(toolNote(c))} }` : `{ type: ${q(toolType(c.kind))}, description: ${q(toolNote(c))} }`)

/** What a tool's caller is told one parameter is: a file control takes a path, since a tool sends no bytes. */
const toolNote = (c: NamedControl) =>
  c.kind === 'file' ? (c.multiple ? `The paths of the files for "${c.label}", one or more.` : `The path of the file for "${c.label}".`)
    : c.kind === 'list' ? `"${c.label}": one of ${(c.options ?? []).map(o => `"${o}"`).join(', ')}.`
      : c.kind === 'checkbox' ? `"${c.label}": on or off.`
        : `What the user types in "${c.label}".`

/** What the route takes in one request: each file control's most (1 MB a file, ten files for one that takes several) as base64, and the other values. */
const bodyLimit = (files: readonly NamedControl[]) =>
  Math.max(2_000_000, files.reduce((n, c) => n + (c.multiple ? 15_400_000 : 1_400_000), 600_000)).toLocaleString('en-US').replaceAll(',', '_')

export interface ScreenSource {
  /** The host half: the operation, the route the screen calls and the tool the agent calls. */
  index: string
  /** The browser half: the controls of the contract, in the kinds it names. */
  client: string
  /** The bundle's own test of the operation, the route and the registration. */
  test: string
  /** The wording the plan says the screen shows, which the operation still owes. */
  owes: string[]
}

export interface ScreenScaffold {
  name: string
  title: string
  description: string
  /** The package name without its scope: the route, the row id and the tool's name are built from it. */
  id: string
  /** The tool's name: the package name in snake case with the action appended. */
  tool: string
  screen: ScreenContract
  /** The source of the screen's markup shared by every scaffolded app (scaffold.ts, appScreen). */
  styles: string
  about: string
  register: string
}

/**
 * The host half, the screen and the test for an app whose controls the plan names. The operation
 * (`run`) is an example that says what it was given: it is what the builder replaces, and the test
 * beside it is what tells them the shape to keep.
 */
export function screenSource(o: ScreenScaffold): ScreenSource {
  const controls = controlKeys(o.screen.controls)
  const given = inputs(controls)
  const pressed = buttons(controls)
  const files = given.filter(c => c.kind === 'file')
  const lists = given.filter(c => c.kind === 'list')
  const route = `/${o.id}/run`
  const owes = [...o.screen.shows]
  const optionsSource = lists.length ? `\n/** What each list of the screen offers, as the plan says: a value not among them is refused. */\nexport const OPTIONS = ${JSON.stringify(Object.fromEntries(lists.map(c => [c.key, c.options ?? []])), null, 2)}\n` : ''
  const actions = pressed.map(c => c.label)
  // A screen with no controls only shows something: it asks for its answer when it opens.
  const shown = controls.length === 0

  const index = `/**
 * ${o.title}: ${o.description}
 *
 * The host half of an app. One operation, two callers: the screen (client.js) calls it through the
 * route below, and the agent through the tool, so both always agree. Replace what \`run\` does with
 * the app's real work and keep its shape; the screen and the tool need no change for that.
 *
 * The screen's controls are the ones the user agreed to in the plan, and every app trial checks
 * them against it. Changing a label, adding a control or taking one away needs the plan to say so
 * first (apps_plan), or the next trial refuses the screen.
 *
 * What the plan says this screen shows, and \`run\` still owes:
${owes.map(s => ` *   ${s}`).join('\n') || ' *   (the plan names no wording of its own)'}
 *
 * To use a connector, ask for its service with \`ctx.inject(['hubspot'], scoped => …)\` inside apply,
 * not in \`inject\`: there a missing connector stops the app from loading (recipe connector-call in
 * the playbook's recipes guide). Never copy its code.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
${files.length ? "import { readFile } from 'node:fs/promises'\nimport { basename, isAbsolute, resolve } from 'node:path'\n" : ''}
export const name = '${o.name}'
export const inject = ['tools']
export const ROUTE = '${route}'
${optionsSource}${actions.length ? `\n/** The buttons the plan gives the screen: the operation is told which one was pressed. */\nexport const ACTIONS = ${q(actions)}\n` : ''}
/**
 * The app's work, with the screen's controls as its input${files.length ? ' (a file control arrives as `{ name, bytes }`)' : ''}.
 * Tests and the tool call it directly, so there is one answer for the screen and the agent alike.
 *
 * ${shown ? 'This example only says that it ran.' : 'This example only says what it was given.'} Replace with what this plugin really does, and keep
 * the shape: apps_check refuses a bundle that still holds this line.
 */
export function run(input = {}) {
${lists.map(c => `  if (input.${c.key} && !OPTIONS.${c.key}.includes(input.${c.key})) throw new Error(\`"\${input.${c.key}}" is not one of ${(c.options ?? []).join(', ')}\`)`).join('\n')}${lists.length ? '\n' : ''}${actions.length ? `  const action = input.action ?? ACTIONS[0]
  if (!ACTIONS.includes(action)) throw new Error(\`"\${action}" is not one of \${ACTIONS.join(', ')}\`)\n` : ''}${shown ? "  return { summary: 'It ran' }" : `  const given = [
${given.map(c => `    ${q(c.label)} + ': ' + ${c.kind === 'file' && c.multiple ? `(input.${c.key}?.length ? input.${c.key}.map(file => file.name + ' (' + (file.bytes?.length ?? 0) + ' bytes)').join(', ') : 'no files')` : c.kind === 'file' ? `(input.${c.key} ? input.${c.key}.name + ' (' + (input.${c.key}.bytes?.length ?? 0) + ' bytes)' : 'no file')` : c.kind === 'checkbox' ? `(input.${c.key} ? 'on' : 'off')` : `(input.${c.key} || 'nothing')`},`).join('\n')}
  ]
  return { summary: ${actions.length ? "action + ' with ' + given.join(', ')" : "given.join(', ')"} }`}
}

/** The route's handler: Node's request and response. A failure is answered with its reason, which the screen shows. */
export async function handle(req, res) {
  const reply = (status, body) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)) }
  try {
    if (req.method !== 'POST') return reply(405, { error: 'use POST' })
    ${requestBody(bodyLimit(files), "return reply(413, { error: 'the request is too large' })", '    ')}
    const sent = JSON.parse(body || '{}')
    const bytesOf = file => ({ name: String(file?.name ?? 'file'), bytes: Buffer.from(String(file?.base64 ?? ''), 'base64') })
    reply(200, await run({ ...sent${files.map(c => c.multiple ? `, ${c.key}: (Array.isArray(sent.${c.key}) ? sent.${c.key} : []).map(bytesOf)` : `, ${c.key}: sent.${c.key} ? bytesOf(sent.${c.key}) : null`).join('')} }))
  } catch (error) {
    reply(400, { error: String(error?.message ?? error) })
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: '${o.tool}',
    description: ${q(`${o.description} The same operation the app's screen does.`)},
    parameters: {
${given.map(c => `      ${c.key}: ${toolParam(c)},`).join('\n')}${actions.length ? `\n      action: { type: 'string', description: ${q(`Which button's work to do: ${actions.join(', ')}.`)} },` : ''}
    },
    output: {
      // dsh requires every object schema to say additionalProperties explicitly. \`rows\` is what
      // the screen draws as a table, each row keyed by the column heading it shows.
      schema: { type: 'object', additionalProperties: false, properties: { summary: { type: 'string' }, rows: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
      render: (_args, value) => [{ type: 'text', text: value.summary }],
    },
    async execute(args${files.length ? ', exec' : ''}) {${files.length ? `
      // A relative path is taken from the session's working directory: the host's own folder is not the user's workspace.
      const read = async path => {
        const file = isAbsolute(path) ? path : resolve(await ctx.get('workingDirectory').ensure(exec.agent, exec.signal), path)
        return { name: basename(file), bytes: await readFile(file) }
      }` : ''}
      return run({ ...args${files.map(c => c.multiple ? `, ${c.key}: await Promise.all((args.${c.key} ?? []).map(read))` : `, ${c.key}: args.${c.key} ? await read(args.${c.key}) : null`).join('')} })
    },
  })), '${o.id}.tool')
  // dsh's web server serves the page and this route from one origin. Headless dsh has no web
  // server, so the route is optional: the tool still works there. dsh adds no sign-in to a route.
  ctx.inject(['webServer'], scoped => {
    scoped.effect(() => scoped.webServer.register({ kind: 'exact', path: ROUTE, match: 'exact', handler: handle }), '${o.id}.route')
  })
}
`

  const sendBody = `{ ${[...(actions.length ? ['action'] : []), ...given.map(c => (c.kind === 'file' ? (c.multiple ? `${c.key}: await Promise.all(values.${c.key}.map(sent))` : `${c.key}: await sent(values.${c.key})`) : `${c.key}: values.${c.key}`))].join(', ')} }`
  const client = `// ${o.title}: the screen. It opens from its tile on the Apps page, in a panel as wide as the main
// column, and calls the host half through its route.
//
${shown ? `// The plan gives it no control: it asks the host half for its answer when it opens, and shows it.
` : `// Its controls are the ones the plan names, in the kinds it names, labelled with its words: every
// app trial checks them against the plan, and finds each one by the label you see below. Change a
// label only where the plan changed first.
`}//
// What the plan says this screen shows, which the host half's work must put on the page:
${owes.map(s => `//   ${s}`).join('\n') || '//   (the plan names no wording of its own)'}
window.__ModuleLoader__.load({
  id: '${o.name}',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // The host half's route: index.js registers the same path. A route of the app's own (a download, say) hangs below it.
    const ROUTE = '${route}';
    ${o.styles}
    // Rows the host half answered with, as a table. Its headings are the keys of the first row, so
    // the operation names its own columns: \`rows: [{ Company: 'Acme', Role: 'Frontend' }]\`. A
    // number is read in a column of its own (k-num). An operation that answers nothing to list
    // leaves \`rows\` out, and the screen shows only what it said.
    const Rows = rows => h('table', { className: 'k-table' },
      h('thead', null, h('tr', null, Object.keys(rows[0]).map(column => h('th', { key: column, className: typeof rows[0][column] === 'number' ? 'k-num' : null }, column)))),
      h('tbody', null, rows.map((row, at) => h('tr', { key: at }, Object.keys(rows[0]).map(column => h('td', { key: column, className: typeof row[column] === 'number' ? 'k-num' : null }, String(row[column] ?? '')))))));${lists.length ? `\n    // What each list offers, as the plan says. The host half holds the same list.\n    const OPTIONS = ${JSON.stringify(Object.fromEntries(lists.map(c => [c.key, c.options ?? []])))};` : ''}${files.length ? `
    // A file goes to the host half as base64 inside the request, so one request carries every value.
    const MOST = 1_000_000;${files.some(c => c.multiple) ? `
    // The most files one control holds: with the size above, what the route takes in one request.
    const MOST_FILES = 10;` : ''}
    const sent = file => file ? new Promise((done, fail) => {
      if (file.size > MOST) return fail(new Error(file.name + ' is larger than 1 MB'));
      const reader = new FileReader();
      reader.onerror = () => fail(new Error('could not read ' + file.name));
      reader.onload = () => done({ name: file.name, base64: String(reader.result).split(',')[1] ?? '' });
      reader.readAsDataURL(file);
    }) : null;` : ''}
    function App() {
${shown ? '' : `      const [values, setValues] = React.useState({${given.map(c => ` ${c.key}: ${initial(c)}`).join(',')} });
`}      // What the host half answered: its \`summary\` in words, and its \`rows\` when it has a list.
      const [result, setResult] = React.useState(null);
      const [error, setError] = React.useState('');
      const [busy, setBusy] = React.useState(false);${files.length ? "\n      const [over, setOver] = React.useState('');" : ''}
${shown ? '' : `      const set = (key, value) => setValues(was => ({ ...was, [key]: value }));
`}      async function press(${actions.length ? 'action' : ''}) {
        setBusy(true);
        setError('');
        try {
          const response = await fetch(ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${sendBody}) });
          const body = await response.json();
          if (response.ok) setResult(body); else setError(body.error ?? 'the app answered ' + response.status);
        } catch (problem) {
          setError(problem.message);
        } finally {
          setBusy(false);
        }
      }
${shown ? `      React.useEffect(() => { press(); }, []);
` : ''}      return Screen(
        h('p', { className: 'k-lead' }, ${q(o.description)}),
${shown ? '' : `        h('form', { className: 'k-card k-stack', onSubmit: event => { event.preventDefault(); press(${actions.length ? q(actions[0]) : ''}); } },
${indent(given.map(controlMarkup).map(s => `${s},`), '          ')}
          h('div', { className: 'k-row' },
${indent(pressed.length ? pressed.map((c, i) => `h('button', { type: ${i === 0 ? "'submit'" : "'button'"}, className: 'k-button${i === 0 ? '' : ' k-quiet'}', disabled: busy${i === 0 ? '' : `, onClick: () => press(${q(c.label)})`} }, ${q(c.label)}),`) : ["h('button', { type: 'submit', className: 'k-button', disabled: busy }, 'Go'),"], '            ')}
            busy ? h('progress', { 'aria-label': 'Working' }) : null)),
`}        error ? h('p', { className: 'k-error', role: 'status' }, error) : null,
        h('section', { className: 'k-card' },
          h('div', { className: 'k-head' },
            h('h3', { className: 'k-title' }, 'Result'),
            result?.summary ? h(CopyButton, { text: result.summary, label: 'Copy' }) : null),
          h('output', { 'aria-live': 'polite', className: 'k-result' }, result?.summary ?? ''),
          result?.rows?.length ? Rows(result.rows) : null,
          ${shown ? `busy ? h('progress', { 'aria-label': 'Working' }) : null` : `result ? null : h('div', { className: 'k-empty' }, Icon('sparkles'), h('strong', null, 'Nothing yet'), ${q(`Fill the form above, then press ${pressed[0]?.label ?? 'Go'}.`)})`}));
    }
    ${o.about}
    return {
      inject: ['slots'],
      apply(ctx) {
        ${o.register}
      },
    };
  },
});
`

  const sample = (c: NamedControl) => (c.kind === 'checkbox' ? 'true' : c.kind === 'file' && c.multiple ? "[{ name: 'sample.txt', bytes: Buffer.from('hello') }, { name: 'other.txt', bytes: Buffer.from('hi') }]" : c.kind === 'file' ? "{ name: 'sample.txt', bytes: Buffer.from('hello') }" : c.kind === 'list' ? q(c.options?.[0] ?? '') : q('something'))
  const test = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import * as plugin from '../index.js'

${shown ? '// What the screen sends when it opens: it has no control.' : "// The input the screen sends when every control is filled. Keep it in step with the plan's screen."}
const filled = {${given.map(c => ` ${c.key}: ${sample(c)}`).join(',')} }

test('the operation answers${shown ? '' : ' with what it was given'}', () => {
  const { summary } = plugin.run(filled)
${shown ? '  assert.ok(summary)\n' : ''}${given.map(c => `  assert.match(summary, /${c.label.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/)`).join('\n')}
})
${lists.length ? `
test('a list value the plan does not offer is refused', () => {
  assert.throws(() => plugin.run({ ...filled, ${lists[0].key}: 'something the plan never named' }), /is not one of/)
})
` : ''}${actions.length ? `
test('the operation says which button was pressed, and refuses one the plan has no button for', () => {
  assert.match(plugin.run({ ...filled, action: ${q(actions[0])} }).summary, /${actions[0].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/)
  assert.throws(() => plugin.run({ ...filled, action: 'Explode' }), /is not one of/)
})
` : ''}
test('the plugin registers ${o.tool}, and its route when dsh has a web server', () => {
  const tools = [], routes = []
  const ctx = {
    tools: { register: t => { tools.push(t); return () => {} } },
    effect: start => start(),
    inject: (_names, use) => use({ effect: start => start(), webServer: { register: r => { routes.push(r); return () => {} } } }),
  }
  plugin.apply(ctx)
  assert.deepEqual(tools.map(t => t.name), ['${o.tool}'])
  assert.deepEqual(routes.map(r => r.path), [plugin.ROUTE])
})

test('the route gives the screen the same answer as the operation, and a reason when it fails', async () => {
  const call = async (method, body) => {
    const req = Object.assign(Readable.from([body]), { method })
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(text) { this.body = JSON.parse(text) } }
    await plugin.handle(req, res)
    return res
  }
  const ok = await call('POST', JSON.stringify({${given.map(c => ` ${c.key}: ${c.kind === 'file' && c.multiple ? "[{ name: 'sample.txt', base64: Buffer.from('hello').toString('base64') }, { name: 'other.txt', base64: Buffer.from('hi').toString('base64') }]" : c.kind === 'file' ? "{ name: 'sample.txt', base64: Buffer.from('hello').toString('base64') }" : sample(c)}`).join(',')} }))
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.body.summary, plugin.run(filled).summary)
  const bad = await call('POST', 'not json')
  assert.equal(bad.statusCode, 400)
  assert.ok(bad.body.error)
})
`
  return { index, client, test, owes }
}

/** What docs/DETAIL.md says about a screen the plan names: its controls, and the wording it owes. */
export function screenDetail(o: ScreenScaffold): string {
  const controls = controlKeys(o.screen.controls)
  const says = (c: NamedControl) => (c.kind === 'list' ? `a list of ${(c.options ?? []).map(v => `**${v}**`).join(', ')}` : c.kind === 'field' ? 'a field to type in' : c.kind === 'checkbox' ? 'a box to tick' : c.kind === 'file' ? (c.multiple ? 'files to choose, one or more' : 'a file to choose') : 'a button to press')
  return `# ${o.title}

${o.description}

## Screen

Opens from its tile on the Apps page. ${controls.length ? `The controls are the ones the plan names:

${controls.map(c => `- **${c.label}**: ${says(c)}`).join('\n')}` : 'It has no control: it asks for its answer when it opens.'}

It shows:

${o.screen.shows.map(s => `- ${s}`).join('\n')}

## Tools

- \`${o.tool}\`: does the same work as the screen.
`
}
