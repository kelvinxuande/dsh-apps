/** The host's broken copies of a bundle (src/mutants.ts): what each operator changes in a connector's code and in an app's screen, and how the kills are counted. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageMarkers, closing, countKills, journeysForCopy, isScreen, killsEnough, killsText, mutantsOf, KILL_RATE, onlyApart, killCounts } from '../lib/mutants.js'

test('a broken control is exercised first without changing the original order or losing other checks', () => {
  const written = { journeys: [
    { example: 'E1', steps: [{ action: 'expect', text: 'Rows' }] },
    { example: 'E2', steps: [{ action: 'click', text: 'Clear' }] },
    { example: 'E3', steps: [{ action: 'click', text: 'Publish' }] },
  ] }
  const [copy] = mutantsOf([{ file: 'client.js', text: 'function App() { return h("button", { onClick: publish }, "Publish") }' }])
  assert.deepEqual(journeysForCopy(written, copy).journeys.map(j => j.example), ['E3', 'E2', 'E1'])
  assert.deepEqual(written.journeys.map(j => j.example), ['E1', 'E2', 'E3'])
})

const SOURCE = `import { defineTool } from '@deepseek-ai/dsh-tools'
export async function listMessages(config, channel) {
  const out = []
  let cursor = ''
  do {
    const r = await fetch(config.baseUrl + '/conversations.history?channel=' + channel + '&cursor=' + cursor, { headers: { Authorization: \`Bearer \${config.token}\` } })
    if (!r.ok) throw new Error('the service answered ' + r.status)
    const body = await r.json()
    // a brace in a comment } and one in a string '}' are not the loop's
    out.push(...body.messages.map(m => ({ id: m.ts, text: m.text, user: m.user })))
    cursor = body.response_metadata?.next_cursor ?? ''
  } while (cursor)
  for (const m of out) m.text = m.text.trim()
  return out
}
`
const apply = (op, n = 0) => mutantsOf([{ file: 'index.js', text: SOURCE }], 50).filter(m => m.op === op)[n]

test('each operator makes the one change it names, and the result still parses', async () => {
  const parses = async text => { await import(`data:text/javascript,${encodeURIComponent(text.replace(/^import .*$/m, ''))}`) }
  const all = mutantsOf([{ file: 'index.js', text: SOURCE }], 50)
  assert.deepEqual([...new Set(all.map(m => m.op))].sort(), ['drop-field', 'error-as-success', 'first-page', 'no-credential', 'swap-fields'])
  for (const m of all) { assert.notEqual(m.text, SOURCE, m.op); await parses(m.text) }

  const first = apply('first-page')
  assert.match(first.text, /next_cursor \?\? ''\n  ; break \} while \(cursor\)/)
  assert.match(first.what, /the loop at line 5 stops after its first pass/)
  assert.equal(mutantsOf([{ file: 'index.js', text: SOURCE }], 50).filter(m => m.op === 'first-page').length, 1, 'a loop over a list in hand is not paging')

  assert.match(apply('no-credential').text, /headers: \{ Authorization: '' \}/)
  assert.match(apply('error-as-success').text, /if \(false\) throw new Error/)
  assert.match(apply('drop-field').text, /map\(m => \(\{ id: m\.ts, text: m\.text\}\)\)/)
  assert.match(apply('drop-field').what, /the field user is left out/)
  assert.match(apply('swap-fields').text, /map\(m => \(\{ id: m\.text, text: m\.ts, user: m\.user \}\)\)/)
})

test('a recorded page link selects the paging loop ahead of retries and unrelated reads', () => {
  const origin = 'http://127.0.0.1:5577'
  const next = '/items?cursor=two'
  const first = { origin, method: 'GET', url: '/items', status: 200, answer: Buffer.from(JSON.stringify({ '@odata.nextLink': origin + next })) }
  const second = { ...first, url: next, answer: Buffer.from('{}') }
  const source = [
    'function retry() { for (let n = 0; n < 3; n++) { send() } }',
    'function list() { while (url) { url = get(url)["@odata.nextLink"] } }',
  ].join('\n')
  const files = [{ file: 'index.js', text: source }]
  const markers = pageMarkers([first, second])
  assert.deepEqual(markers, ['@odata.nextLink'])
  assert.equal(mutantsOf(files, 1, markers)[0].site, 'list:2')
  assert.equal(mutantsOf(files, 1)[0].site, 'retry:1')
  assert.deepEqual(pageMarkers([first, { ...second, url: '/other?cursor=two' }]), [])
  assert.deepEqual(pageMarkers([first, { ...second, method: 'POST' }]), [])
  assert.deepEqual(pageMarkers([first, { ...second, origin: 'http://127.0.0.1:9999' }]), [])
  assert.deepEqual(pageMarkers([{ ...first, answer: Buffer.from('not JSON') }, second]), [])
})

test('a short list holds one of each kind before a second of any; a source with no such place makes none', () => {
  const two = `${SOURCE}\nexport async function other(r) { if (r.status >= 400) return null; while (r.next) { r = await r.next() } return r }\n`
  const five = mutantsOf([{ file: 'index.js', text: two }], 5)
  assert.deepEqual(five.map(m => m.op), ['first-page', 'no-credential', 'error-as-success', 'drop-field', 'swap-fields'])
  assert.equal(mutantsOf([{ file: 'index.js', text: two }], 50).filter(m => m.op === 'error-as-success').length, 2)
  assert.deepEqual(mutantsOf([{ file: 'index.js', text: 'export const add = (a, b) => a + b\n' }]), [])
  const braces = '{ a: "}" /* } */ // }\n }'
  assert.equal(closing(braces, 0), braces.length - 1, 'braces in a string and in comments are not counted')
  assert.equal(closing('{ never closed', 0), -1)
})

test('a copy that fails the checks is killed; one that does not load, or changes nothing the checks see, is left out', async () => {
  const mutants = mutantsOf([{ file: 'index.js', text: SOURCE }], 50)
  const original = { trace: 'E1: three messages\nGET /conversations.history Bearer k' }
  const runs = { 'first-page': { unloadable: false, passed: false, trace: 'x' }, 'no-credential': { unloadable: false, passed: false, trace: 'y' }, 'error-as-success': { unloadable: false, passed: true, trace: original.trace }, 'drop-field': { unloadable: false, passed: true, trace: 'E1: three messages, no user\nGET /conversations.history Bearer k' }, 'swap-fields': { unloadable: true, passed: false, trace: '' } }
  const k = await countKills(mutants, original, async m => runs[m.op])
  assert.deepEqual({ ...k, missed: k.missed.length }, { made: 5, killed: 2, survived: 1, equivalent: 1, unloadable: 1, rate: 2 / 3, missed: 1 })
  assert.match(k.missed[0], /^drop-field: the field user is left out/)
  assert.equal(killsEnough(k), true)
  assert.match(killsText(k), /broke this connector 5 ways[\s\S]*2 failed them, 1 passed them \(2 left out: 1 changed nothing the checks could see, 1 did not load\)\. Kill rate 67%\.$/)
  // what the builder reads never says which break got through
  assert.ok(!killsText(k).includes('user'))

  const weak = await countKills(mutants, original, async m => ({ unloadable: false, passed: m.op !== 'first-page', trace: m.op }))
  assert.equal(weak.rate, 1 / 5)
  assert.equal(killsEnough(weak), false)
  assert.match(killsText(weak), /Kill rate 20%, under the 60%[\s\S]*stays `proposed`[\s\S]*not yours to fix/)
  const nothing = await countKills(mutants, original, async () => ({ unloadable: true, passed: false, trace: '' }))
  assert.equal(nothing.rate, undefined)
  assert.equal(killsEnough(nothing), false, 'no copy that showed anything is no proof')
  assert.match(killsText(nothing), /shows nothing either way/)
  assert.equal(KILL_RATE, 0.6)
})

const SCREEN = `export default defineClient({ setup() {
    const KIT = \`.apps-kit { color: red }\`
    function CopyButton({ text }) { return h('button', { onClick: () => navigator.clipboard.writeText(text) }, 'Copy') }
    function App() {
      const [notes, setNotes] = React.useState([])
      const [text, setText] = React.useState('')
      const [error, setError] = React.useState('')
      async function add(event) {
        event.preventDefault()
        setError('')
        const response = await fetch('/notes/api', { method: 'POST', body: JSON.stringify({ op: 'add', text }) })
        const body = await response.json()
        if (!response.ok) { setError(body.error ?? 'Could not add the note.'); return }
        setText('')
        setNotes(body.notes)
      }
      return h('form', { onSubmit: add },
        h('input', { value: text, onChange: event => setText(event.target.value) }),
        h('button', { type: 'submit' }, 'Add note'),
        h('ul', null, notes.map(note => h('li', { key: note.id }, note.text))), error)
    }
    return { App }
} })
`
const screen = (op, n = 0) => mutantsOf([{ file: 'client.js', text: SCREEN }], 50).filter(m => m.op === op)[n]

test('a screen is broken as a screen: a dead control, a result not shown, a field not sent', () => {
  const all = mutantsOf([{ file: 'client.js', text: SCREEN }], 50)
  assert.deepEqual([...new Set(all.map(m => m.op))].sort(), ['dead-control', 'stale-screen', 'unsent-field'])
  for (const m of all) { assert.equal(m.seen, true, m.op); assert.doesNotThrow(() => new Function(m.text.replace(/^export default /, 'return ')), m.what) }

  assert.match(screen('dead-control').text, /h\('form', \{ onSubmit: event => \{ event\?\.preventDefault\?\.\(\) \} \},/)
  assert.match(screen('dead-control', 1).text, /value: text, onChange: event => \{ event\?\.preventDefault\?\.\(\) \} \}\)/)
  assert.ok(all.every(m => m.text.includes('onClick: () => navigator.clipboard.writeText(text)')), 'the kit above the App component is left alone')

  const stale = all.filter(m => m.op === 'stale-screen')
  assert.deepEqual(stale.map(m => m.what.split(' ')[0]), ['setNotes', 'setError'], 'what was asked for before what a failure says; a reset and a typed value are not sites')
  assert.match(stale[0].text, /setText\(''\)\n {8}void 0\n/)

  assert.match(screen('unsent-field').text, /JSON\.stringify\(\{ op: 'add' \}\)/)
  assert.match(screen('unsent-field').what, /the field text is left out of what is sent at line 11/)
})

test('an app\'s screen is broken before its host half, and a connector\'s own page is not a screen to break', () => {
  assert.ok(isScreen('client.js') && isScreen('src/client.js') && !isScreen('index.js') && !isScreen('client.json'))
  const app = mutantsOf([{ file: 'index.js', text: SOURCE }, { file: 'client.js', text: SCREEN }], 6)
  assert.deepEqual(app.map(m => m.op), ['dead-control', 'stale-screen', 'unsent-field', 'first-page', 'no-credential', 'error-as-success'])
  assert.ok(mutantsOf([{ file: 'index.js', text: SCREEN }], 50).every(m => !m.seen), 'only the file named client.js is a screen')
})

test('a break no user would meet is not made, and one that shows a failure comes last', () => {
  const reader = "async function handle(req) { const parts = []; for await (const chunk of req) { parts.push(chunk) } return parts }\nasync function all(pages) { for await (const page of pages) { use(page) } }"
  assert.deepEqual(mutantsOf([{ file: 'index.js', text: reader }], 9).filter(x => x.op === 'first-page').map(x => x.site), ['all:2'])
  const text = `function App() {
  const [values, setValues] = React.useState({})
  const [view, setView] = React.useState(null)
  const set = (key, value) => setValues(was => ({ ...was, [key]: value }))
  const load = body => {
    if (!body.ok) setView({ rows: [], error: body.error })
    else setView({ rows: body.rows, error: '' })
  }
  return h('p', null, view.rows.length)
}`
  const stale = mutantsOf([{ file: 'client.js', text }], 9).filter(x => x.op === 'stale-screen').map(x => x.what.split(' no longer')[0])
  assert.deepEqual(stale, ['setView at line 7', 'setView at line 6'], 'state the screen never reads is no site')
  const waits = mutantsOf([{ file: 'client.js', text: text.replace('    if (!body.ok)', "    setView('Loading the rows…'); setView('Loading...')\n    if (!body.ok)") }], 9).filter(x => x.op === 'stale-screen').map(x => x.what.split(' no longer')[0])
  assert.deepEqual(waits, ['setView at line 8', 'setView at line 7'], 'a text that says to wait is no site')
  assert.match(mutantsOf([{ file: 'client.js', text: text.replace('view.rows.length', 'values.name') }], 9).find(x => x.op === 'stale-screen').what, /^setValues at line 4/)
})

test('a field only one button sends is not scored when no journey run on copies presses that button', () => {
  const text = `function App() {
  const retry = postId => fetch('/run', { method: 'POST', body: JSON.stringify({ action: 'Retry summary', postId }) })
  return h('button', { onClick: () => retry(1) }, 'Retry summary')
}`
  const unsent = mutantsOf([{ file: 'client.js', text }], 9).find(m => m.op === 'unsent-field')
  const click = { action: 'click', text: 'Retry summary' }
  assert.equal(onlyApart({ journeys: [{ example: 'E2', setup: 'one summary fails', steps: [click] }] }, unsent), true)
  assert.equal(onlyApart({ journeys: [{ example: 'E2', steps: [click] }] }, unsent), false)
  const any = mutantsOf([{ file: 'client.js', text: text.replace("'Retry summary', postId", 'action, postId') }], 9).find(m => m.op === 'unsent-field')
  assert.equal(any.control, undefined, 'a field more than one button may send is scored')
})

test('a copy that could not be scored is neither caught, missed nor said not to load', async () => {
  const text = "function App() { return h('button', { onClick: () => retry(1) }, Icon('refresh-cw'), 'Retry summary') }"
  const [dead] = mutantsOf([{ file: 'client.js', text }], 1)
  const click = { action: 'click', text: 'Retry summary' }
  const apart = { journeys: [{ example: 'E1', steps: [{ action: 'expect', text: '20 posts' }] }, { example: 'E2', setup: 'one summary fails', steps: [click] }] }
  assert.equal(onlyApart(apart, dead), true)
  const trailing = mutantsOf([{ file: 'client.js', text: "function App() { return h('button', {\n  disabled: busy,\n  onClick: () => press('preview'),\n}, 'Refund') }" }], 9).find(m => m.op === 'dead-control')
  assert.equal(trailing.control.label, 'Refund', 'a comma may end the button\'s properties')
  assert.equal(onlyApart({ journeys: [...apart.journeys, { example: 'E3', steps: [click] }] }, dead), false, 'a journey run on copies uses it')
  assert.equal(onlyApart({ journeys: [apart.journeys[0]] }, dead), false, 'a control no journey uses is a miss')
  const k = await countKills([dead, dead], { trace: '' }, async () => ({ unloadable: false, unscored: true, passed: true, trace: '' }))
  assert.deepEqual([k.unscored, k.unloadable, k.survived, k.rate], [2, 0, 0, undefined])
  assert.equal(killCounts(k).unscored, 2)
  assert.match(killsText(k), /0 did not load, 2 could not be scored/)
})

test('a broken screen that passes every journey is a miss, never left out', async () => {
  const screens = mutantsOf([{ file: 'client.js', text: SCREEN }], 3)
  const k = await countKills(screens, { trace: 'same' }, async m => ({ unloadable: false, passed: m.op !== 'dead-control', trace: 'same' }))
  assert.deepEqual([k.killed, k.survived, k.equivalent], [1, 2, 0])
  assert.equal(k.rate, 1 / 3)
  assert.equal(k.missed.length, 2)
})

test('two isolated workers count all copies in the same order as one', async () => {
  const copies = Array.from({ length: 5 }, (_, i) => ({ file: 'client.js', op: 'screen', what: String(i), seen: true }))
  let busy = 0
  let peak = 0
  const run = async m => {
    busy++
    peak = Math.max(peak, busy)
    await new Promise(resolve => setTimeout(resolve, m.what === '0' ? 10 : 1))
    busy--
    return { trace: m.what, passed: m.what !== '1', unloadable: false }
  }
  const one = await countKills(copies, { trace: 'baseline' }, run)
  assert.equal(peak, 1)
  const two = await countKills(copies, { trace: 'baseline' }, run, 2)
  assert.equal(peak, 2)
  assert.equal(two.made, copies.length)
  assert.deepEqual(two, one)
})

test('a named sidebar panel mutates its result rather than the look kit', () => {
  const text = `const loadKit = () => require.async('./client.kit.js')
    const [k, setK] = React.useState(kit)
    loadKit().then(x => setK(x))
    function WordPanel() { setResult(answer) }`
  const [m] = mutantsOf([{ file: 'client.js', text }])
  assert.match(m.what, /^setResult/)
  assert.ok(m.text.includes('setK(x)'))
})
