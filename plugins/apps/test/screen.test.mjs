import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contractProblems, CONTRACT_STEP, describeStep, driveScreen, findChrome, SHOTS, stepsProblem, withModelTime } from '../lib/screen.js'
import { screensDir, SHOTS_NEXT, trialText, trialWhy } from '../lib/tools.js'
import { lookedAt } from '../lib/plan.js'
import { explainLoadFailure } from '../lib/lint.js'
import { stepFault } from '../lib/blame.js'

const good = [{ action: 'type', selector: '#words', text: 'a b c' }, { action: 'click', text: 'Count' }, { action: 'expect', selector: '#out', text: '3 words' }]

test('screen steps must act as a user would and end by saying what is shown', () => {
  assert.equal(stepsProblem(good), undefined)
  assert.match(stepsProblem(undefined), /needs `screen`/)
  assert.match(stepsProblem([]), /needs `screen`/)
  assert.match(stepsProblem([{ action: 'expect', text: 'Word panel' }]), /do nothing a user would do/)
  assert.match(stepsProblem([{ action: 'click', text: 'Count' }]), /end without an "expect"/)
  assert.match(stepsProblem([{ action: 'expect', text: 'ready' }, { action: 'click', text: 'Count' }]), /end without an "expect"/, 'an expect before the last action checks nothing it did')
  assert.match(stepsProblem([{ action: 'type', selector: '#words' }, ...good]), /"type" step needs/)
  assert.match(stepsProblem([{ action: 'click' }, ...good]), /"click" step needs/)
  assert.match(stepsProblem([...good, { action: 'expect', text: ' ' }]), /"expect" step needs `text`/)
  assert.match(stepsProblem([{ action: 'hover', selector: '#x' }, ...good]), /not one of open, reopen, click, type, upload, expect, gone/)
  assert.equal(stepsProblem([{ action: 'open', path: '/settings' }, ...good]), undefined)
  assert.equal(stepsProblem([{ action: 'type', label: 'Words to count', text: 'a b' }, { action: 'click', text: 'Count' }, { action: 'expect', text: '2 words' }]), undefined, 'a field is named by its label, as a user would')
  assert.equal(describeStep({ action: 'type', label: 'Bill', text: '80' }), 'type "80" into the field "Bill"')
})

test('a file is chosen as a user would, and a result may be given time', () => {
  const file = [{ action: 'upload', label: 'Recording', file: '/b/test/hello.wav' }, { action: 'click', text: 'Transcribe' }, { action: 'expect', text: 'hello world', within: 90 }]
  assert.equal(stepsProblem(file), undefined)
  assert.equal(stepsProblem(file.slice(0, 1).concat(file.slice(2))), undefined, 'choosing a file is something a user does')
  assert.match(stepsProblem([{ action: 'upload', label: 'Recording' }, ...file.slice(1)]), /"upload" step needs `file`/)
  assert.match(stepsProblem([{ action: 'upload', file: '/b/test/hello.wav' }, ...file.slice(1)]), /`label` or `selector`/, 'dsh\'s own page has a file field, so the step names its own')
  assert.match(stepsProblem([...file.slice(0, 2), { action: 'expect', text: 'x', within: 600 }]), /up to 180/)
  assert.match(stepsProblem([{ action: 'click', text: 'Go', within: 20 }, { action: 'expect', text: 'x' }]), /`within` is for an "expect" step/)
  assert.deepEqual(file.map(describeStep), ['upload hello.wav to the file field "Recording"', 'click "Transcribe"', 'expect "hello world" within 90 s'])
  // A field that takes several files is given them all in one step, as a picker gives them.
  const many = [{ action: 'upload', label: 'Input images', file: ['/b/test/a.png', '/b/test/b.png'] }, ...file.slice(1)]
  assert.equal(stepsProblem(many), undefined)
  assert.equal(describeStep(many[0]), 'upload a.png, b.png to the file field "Input images"')
  assert.match(stepsProblem([{ action: 'upload', label: 'Input images', file: [] }, ...file.slice(1)]), /"upload" step needs `file`/)
  assert.match(stepsProblem([{ action: 'upload', label: 'Input images', file: ['/b/test/a.png', ' '] }, ...file.slice(1)]), /"upload" step needs `file`/)
})

test('an expect must name what only the result shows, not a button\'s own text', () => {
  const steps = [{ action: 'upload', label: 'Photo to analyze', file: '/b/test/people.jpg' }, { action: 'click', text: 'Find heads' }]
  assert.match(stepsProblem([...steps, { action: 'expect', text: 'head', within: 180 }]), /part of a button's or a field's own text/)
  assert.match(stepsProblem([...steps, { action: 'expect', text: 'Photo' }]), /part of a button's or a field's own text/)
  assert.equal(stepsProblem([...steps, { action: 'expect', text: 'heads found in' }]), undefined)
  assert.equal(stepsProblem([...steps, { action: 'expect', text: 'head', selector: '#head-count' }]), undefined, 'a selector names where the result is')
  assert.equal(stepsProblem([...steps, { action: 'expect', text: 'head' }, { action: 'expect', text: '3 heads found' }]), undefined, 'another expect checks the result')
})

test('steps read as what a user did', () => {
  assert.deepEqual(good.map(describeStep), ['type "a b c" into #words', 'click "Count"', 'expect "3 words" in #out'])
  assert.equal(describeStep({ action: 'open' }), 'open /')
})

test('a browser is found from APPS_CHROME, and a missing one is not invented', () => {
  assert.equal(findChrome({ APPS_CHROME: process.execPath }), process.execPath)
  const found = findChrome({ APPS_CHROME: '/no/such/browser' })
  assert.ok(found === undefined || found !== '/no/such/browser')
})

test('a failed screen step is in the result and in the reason kept for the continuation', () => {
  const r = { ok: false, loaded: true, loadFailures: [], completed: true, finalReason: 'loaded', toolsCalled: [], bundleTools: [], issues: [], durationMs: 13000, modes: [],
    setupError: 'the screen failed at "expect "3 words" in #out": not shown within 10 s. Shown instead: (nothing)',
    screen: [{ step: 'click "Count"', ok: true }, { step: 'expect "3 words" in #out', ok: false, detail: 'not shown within 10 s. Shown instead: (nothing)' }], pageErrors: ['TypeError: x is not a function'] }
  const text = trialText(r)
  assert.match(text, /✓ screen: click "Count"/)
  assert.match(text, /✗ screen: expect "3 words" in #out: not shown within 10 s/)
  assert.match(text, /! the page threw: TypeError/)
  assert.match(trialWhy(r), /✗ screen: expect "3 words"/)
})

test('a missing service points to a web profile or to the connector that provides it', () => {
  assert.match(explainLoadFailure('pending (waiting for service: credentials)'), /credentials: a dsh service that the headless profile of a task trial lacks\. Run the trial with `profile: "web"`/)
  assert.doesNotMatch(explainLoadFailure('pending (waiting for service: credentials)'), /Take .* out of `inject` \(a tool plugin/)
  assert.match(explainLoadFailure('pending (waiting for service: stockService)'), /give that bundle's folder in apps_trial's `with`/)
  assert.match(explainLoadFailure('pending (waiting for services: config, webServer)'), /Take 'config' out of `inject`/)
})

test('a turn that ended in an error is told apart from one that ended', async () => {
  const { factsOf } = await import('../lib/trial.js')
  const ok = factsOf([{ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }])
  assert.equal(ok.turnEnded, true)
  assert.equal(ok.turnError, undefined)
  const bad = factsOf([{ type: 'turn/start' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: "Cannot read properties of undefined (reading 'indexOf')", code: 'UNKNOWN' } } } }])
  assert.match(bad.turnError, /reading 'indexOf'/)
})

test('a page that fails to load because of a single-occupant slot says which slots to use', async () => {
  const { loadFailureLines } = await import('../lib/lint.js')
  // what dsh's page showed when a live Apps Agent build registered in "sidebar"
  const lines = loadFailureLines('Failed to load plugins\nweb boot: 1 required entry did not activate\n@deepseek-ai/dsh-client-ui-sidebar (required): failed: Error: single slot "sidebar" already has a registration at priority 0 (registered by WC) — register at a different priority to shadow it (lowest renders)')
  assert.match(lines.join('\n'), /single slot "sidebar"/)
  assert.match(lines.join('\n'), /→ the slot "sidebar" holds one occupant.*`sidebar\.footer\.action`/)
})

test('a trial of an app on the Apps page first does what a user does to reach it, and says so in words', async () => {
  const { openAppSteps, describeStep, stepsProblem } = await import('../lib/screen.js')
  const steps = openAppSteps('word-app')
  assert.deepEqual(steps.map(s => s.action), ['click', 'click'])
  assert.equal(steps[0].selector, 'button[aria-label="Apps"]')
  assert.equal(steps[1].selector, '[data-apps-app="word-app"]')
  assert.deepEqual(steps.map(describeStep), ['open the Apps page from the sidebar', 'open the app from its tile on the Apps page'])
  assert.equal(describeStep({ action: 'click', text: 'Count' }), 'click "Count"', 'a step without `says` reads from its text')
})

test('an expect in an app that calls the model has time for it, but not after the app is opened again', () => {
  const steps = [{ action: 'expect', text: 'a' }, { action: 'expect', text: 'b', within: 5 }, { action: 'reopen' }, { action: 'expect', text: 'c' }, { action: 'expect', text: 'd' }, { action: 'click', text: 'Go' }, { action: 'expect', text: 'e' }]
  assert.deepEqual(withModelTime(steps).map(s => s.within), [120, 5, undefined, undefined, undefined, undefined, 120])
  assert.equal(stepsProblem(steps, { opened: true }), undefined)
  assert.match(stepsProblem(steps), /"reopen" step is for an app on the Apps page/)
  assert.match(stepsProblem([{ action: 'expect', text: 'a' }, { action: 'reopen' }], { opened: true }), /end without an "expect"/)
})

test('a reopen shows what the app saved, and not what it only held on the screen', { skip: !findChrome() }, async () => {
  let saved = ''
  const html = `<!doctype html><html><body><button aria-label="Apps" onclick="tile.hidden = false">Apps</button><button id="tile" hidden data-apps-app="notes">Notes</button>
  <div id="panel" hidden><button id="save">Save</button><button id="hold">Hold</button><p id="out"></p></div><script>
    tile.onclick = async () => { panel.hidden = false; out.textContent = await (await fetch('/saved')).text() || 'nothing yet' }
    save.onclick = async () => { await fetch('/save'); out.textContent = 'kept note' }
    hold.onclick = () => { out.textContent = 'kept note' }
  </script></body></html>`
  const server = createServer((req, res) => {
    if (req.url === '/save') { saved = 'kept note'; return res.end() }
    if (req.url === '/saved') return res.end(saved)
    res.setHeader('content-type', 'text/html'); res.end(html)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  try {
    const { openAppSteps } = await import('../lib/screen.js')
    const run = press => driveScreen({ chrome: findChrome(), url: `http://127.0.0.1:${server.address().port}/`, app: 'notes', stepMs: 1500,
      steps: [...openAppSteps('notes'), { action: 'click', text: press }, { action: 'expect', text: 'kept note' }, { action: 'reopen' }, { action: 'expect', text: 'kept note' }] })
    const held = await run('Hold')
    assert.equal(held.ok, false)
    assert.match(held.steps.at(-1).detail, /not shown within 1.5 s[\s\S]*nothing yet/)
    const kept = await run('Save')
    assert.equal(kept.ok, true, JSON.stringify(kept.steps))
    assert.equal(kept.steps.at(-2).step, 'leave the app and open it again')
  } finally { await new Promise(r => server.close(r)) }
})

test('a row click selects its own control and refuses missing or ambiguous identifiers', { skip: !findChrome() }, async () => {
  const site = await serve(`<table><tr><td>cus_1390</td><td><button onclick="out.textContent='wrong'">Refund</button></td></tr>
    <tr><td>Team</td><td>cus_139</td><td><button onclick="out.textContent='right'">Refund</button></td></tr></table><p id="out"></p>`)
  try {
    const run = row => driveScreen({ chrome: findChrome(), url: site.url, stepMs: 800,
      steps: [{ action: 'click', text: 'Refund', row }, { action: 'expect', text: 'right' }] })
    assert.equal((await run('cus_139')).ok, true)
    assert.equal((await run('Team cus_139')).ok, true, 'an identifier may be taken from two cells')
    for (const row of ['cus_13', 'cus_']) assert.match((await run(row)).steps[0].detail, /expected one visible/)
  } finally { await site.close() }
})

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47])
const page = body => `<!doctype html><html><head><style>${body}</style></head><body><input id="words"><button onclick="out.textContent = words.value.split(' ').length + ' words'">Count</button><p id="out"></p></body></html>`
const serve = async html => {
  const server = createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(html) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise(r => server.close(r)) }
}

test('a screen trial takes a picture wide in light, wide in dark and narrow, of the screen as the steps left it', { skip: !findChrome() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-shots-'))
  const site = await serve(page('@media (prefers-color-scheme: dark) { body { background: #111; color: #eee } }'))
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, steps: good, shots: join(dir, 'shots') })
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.deepEqual(r.shots.map(s => [s.name, s.width, s.scheme]), SHOTS.map(s => [s.name, s.width, s.scheme]))
    assert.equal(r.shotsNote, undefined)
    for (const s of r.shots) assert.deepEqual((await readFile(s.path)).subarray(0, 4), PNG, s.name)
    const size = async name => { const b = await readFile(join(dir, 'shots', `${name}.png`)); return [b.readUInt32BE(16), b.readUInt32BE(20)] }
    assert.deepEqual(await size('wide-dark'), [1280, 850])
    assert.deepEqual(await size('narrow-light'), [480, 850])
  } finally { await site.close(); await rm(dir, { recursive: true, force: true }) }
})

test('a page that does not turn dark gets no picture called dark, and the trial says so', { skip: !findChrome() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-shots-'))
  const site = await serve(page('body { background: #fff }'))
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, steps: good, shots: join(dir, 'shots') })
    assert.deepEqual(r.shots.map(s => s.name), ['wide-light', 'narrow-light'])
    assert.match(r.shotsNote, /did not turn dark/)
    // and a trial asked for no pictures takes none
    const plain = await driveScreen({ chrome: findChrome(), url: site.url, steps: good })
    assert.equal(plain.shots, undefined)
  } finally { await site.close(); await rm(dir, { recursive: true, force: true }) }
})

test('a trial names its pictures and what to do with them, and the checklist reads a look from the record', () => {
  const dir = screensDir('s/1', '/w/leads')
  assert.ok(dir.startsWith(tmpdir()) && dir.endsWith(join('apps-screens', 's_1', 'leads')), dir)
  const shot = { name: 'wide-dark', path: join(dir, 'wide-dark.png'), width: 1280, height: 850, scheme: 'dark' }
  const r = { ok: true, loaded: true, loadFailures: [], completed: true, finalReason: 'loaded', toolsCalled: [], bundleTools: [], issues: [], durationMs: 9000, modes: [], screen: [{ step: 'click "Count"', ok: true }], shots: [shot] }
  const text = trialText(r)
  assert.ok(text.includes(`wide-dark (1280 wide, dark) ${shot.path}`), text)
  assert.ok(text.includes(SHOTS_NEXT))
  assert.match(trialText({ ...r, shots: undefined, shotsNote: 'the page did not turn dark' }), /pictures: the page did not turn dark/)
  assert.ok(!trialText({ ...r, shots: undefined }).includes('read_image'))
  // a look is a read_image of one of that bundle's pictures, made after the trial, that did not fail
  const read = (at, path, isError) => ({ tools: [{ at, tool: 'read_image', args: { path }, ...(isError ? { isError } : {}) }] })
  assert.equal(lookedAt(read('5', shot.path), 'leads', '4'), true)
  assert.equal(lookedAt(read('3', shot.path), 'leads', '4'), false)
  assert.equal(lookedAt(read('5', shot.path, true), 'leads', '4'), false)
  assert.equal(lookedAt(read('5', shot.path), 'lead', '4'), false)
  assert.equal(lookedAt(read('5', join('/w/leads', 'icon.png')), 'leads', '4'), false)
  assert.equal(lookedAt({ tools: [{ at: '5', tool: 'read', args: { path: shot.path } }] }, 'leads', '4'), false)
  // or a model that reads pictures was asked to look in the builder's place (look.ts)
  const look = (at, dir, isError) => ({ tools: [{ at, tool: 'apps_look', args: { dir }, ...(isError ? { isError } : {}) }] })
  assert.equal(lookedAt(look('5', '/w/leads'), 'leads', '4'), true)
  assert.equal(lookedAt(look('5', '/w/leads', true), 'leads', '4'), false)
  assert.equal(lookedAt(look('3', '/w/leads'), 'leads', '4'), false)
  assert.equal(lookedAt(look('5', '/w/notes'), 'leads', '4'), false)
})

test('with a dialog open, a step acts on what the dialog holds before the page behind it', { skip: !findChrome() }, async () => {
  // As on the Apps page: a tile named "Greet" behind the opened app, whose own button is "Greet" too.
  const html = `<!doctype html><html><body>
    <button aria-label="Greet" onclick="gone.textContent = 'tile pressed'">Greet</button><input aria-label="Name" id="behind">
    <div role="dialog" aria-modal="true"><input aria-label="Name" id="name"><button onclick="out.textContent = 'Hello, ' + document.getElementById('name').value + '!'">Greet</button><p id="out"></p><button onclick="this.closest('[role=dialog]').remove(); gone.textContent = 'closed'">Close app</button></div>
    <button onclick="gone.textContent = 'page button pressed'">Elsewhere</button><p id="gone"></p></body></html>`
  const site = await serve(html)
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, steps: [{ action: 'type', label: 'Name', text: 'Ada' }, { action: 'click', text: 'Greet' }, { action: 'expect', text: 'Hello, Ada!' }] })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
    // what the dialog does not hold is still found on the page, and so is everything once the dialog is gone
    const out = await driveScreen({ chrome: findChrome(), url: site.url, steps: [{ action: 'click', text: 'Elsewhere' }, { action: 'expect', text: 'page button pressed' }, { action: 'click', text: 'Close app' }, { action: 'click', text: 'Greet' }, { action: 'expect', text: 'tile pressed' }] })
    assert.equal(out.ok, true, JSON.stringify(out.steps))
  } finally { await site.close() }
})

test('a button of the open app that reads like the Harness\'s notice is left for a step to press', { skip: !findChrome() }, async () => {
  const html = `<!doctype html><html><body>
    <div class="appspage-dialog" role="dialog" aria-modal="true"><input aria-label="Name" id="name"><button onclick="n.textContent = Number(n.textContent) + 1 + ' pressed'">OK</button><button onclick="out.textContent = 'Saved ' + document.getElementById('name').value">Save</button><p id="n">0</p><p id="out"></p></div></body></html>`
  const site = await serve(html)
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, steps: [{ action: 'type', label: 'Name', text: 'Ada' }, { action: 'click', text: 'Save' }, { action: 'expect', text: 'Saved Ada' }, { action: 'click', text: 'OK' }, { action: 'expect', text: '1 pressed' }] })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
  } finally { await site.close() }
})

test('a press that would land on something else fails and names it; a cover on its way out is waited for', { skip: !findChrome() }, async () => {
  const over = (more = '') => page('#words{display:none} #cover{position:fixed;inset:0;background:#fff}').replace('</body>', `<div id="cover">Saving your work</div>${more}</body>`)
  const steps = [{ action: 'click', text: 'Count' }, { action: 'expect', text: '1 words' }]
  const [covered, leaving] = await Promise.all([serve(over()), serve(over('<script>setTimeout(() => cover.remove(), 900)</script>'))])
  try {
    const [stuck, fine] = await Promise.all([covered, leaving].map(site => driveScreen({ chrome: findChrome(), url: site.url, steps })))
    assert.equal(stuck.ok, false)
    assert.equal(stuck.steps[0].detail, '"Count" is covered: a press on it lands on <div> "Saving your work". A person cannot press it either')
    assert.equal(fine.ok, true, JSON.stringify(fine.steps))
  } finally { await covered.close(); await leaving.close() }
})

test('a step waits for what the step before it set off: a field the page empties when its request is answered keeps what is typed next', { skip: !findChrome() }, async () => {
  // A notes panel that sends the note, greys its button meanwhile, and empties the field when the answer is in.
  const html = `<!doctype html><html><body><input aria-label="New note" id="note"><button id="add">Add note</button><p id="count">0 notes</p><ul id="list"></ul><script>
    const notes = []
    add.onclick = async () => { const text = note.value.trim(); if (!text) return; add.disabled = true; await fetch('/slow'); notes.push(text); note.value = ''; add.disabled = false
      count.textContent = notes.length + (notes.length === 1 ? ' note' : ' notes'); list.innerHTML = notes.map(n => '<li>' + n + '</li>').join('') }
  </script></body></html>`
  const server = createServer((req, res) => { if (req.url === '/slow') return setTimeout(() => res.end('ok'), 600); res.setHeader('content-type', 'text/html'); res.end(html) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  try {
    const add = text => [{ action: 'type', label: 'New note', text }, { action: 'click', text: 'Add note' }]
    const r = await driveScreen({ chrome: findChrome(), url: `http://127.0.0.1:${server.address().port}/`, steps: [...add('buy oat milk'), ...add('call the bank'), { action: 'expect', text: '2 notes' }, { action: 'expect', text: 'call the bank' }] })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
  } finally { await new Promise(r => server.close(r)) }
})

test('a "type" step leaves the field holding its text, in place of what the field held', { skip: !findChrome() }, async () => {
  // A form that starts filled in, as a page that remembers its last search does.
  const html = `<!doctype html><html><body><input aria-label="Place" id="place" value="Orchard Road"><textarea aria-label="Notes" id="notes">old note</textarea><button id="go">Go</button><p id="out"></p><script>
    go.onclick = () => { out.textContent = '[' + place.value + '] [' + notes.value + ']' }
  </script></body></html>`
  const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(html) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  try {
    const r = await driveScreen({ chrome: findChrome(), url: `http://127.0.0.1:${server.address().port}/`, steps: [{ action: 'type', label: 'Place', text: 'Bugis' }, { action: 'type', label: 'Notes', text: 'new' }, { action: 'click', text: 'Go' }, { action: 'expect', text: '[Bugis] [new]' }] })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
  } finally { await new Promise(r => server.close(r)) }
})

test('a "type" of no text clears the field, so a journey can take a filter off again', { skip: !findChrome() }, async () => {
  // A list the field filters: clearing it is the step that brings the rest back.
  const html = `<!doctype html><html><body><input aria-label="Label" id="label" value="bug"><ul id="out"></ul><script>
    const all = ['crash on save', 'dark mode forgets', 'export drops a row']
    const draw = () => { out.innerHTML = all.filter(x => label.value === '' || x.includes('crash')).map(x => '<li>' + x + '</li>').join('') + '<li>' + (label.value === '' ? all.length : 1) + ' issues</li>' }
    label.oninput = draw; draw()
  </script></body></html>`
  const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(html) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  try {
    const r = await driveScreen({ chrome: findChrome(), url: `http://127.0.0.1:${server.address().port}/`, steps: [
      { action: 'expect', text: '1 issues' },
      { action: 'type', label: 'Label', text: '' },
      { action: 'expect', text: '3 issues' },
    ] })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
    assert.match(r.steps[1].step, /clear the field "Label"/, 'the step reads as what the user did')
  } finally { await new Promise(r => server.close(r)) }
})

test('opening the app is something a user does: once the trial has opened it, steps may only read what it shows', () => {
  const reads = [{ action: 'expect', text: 'Acme Corp' }, { action: 'expect', text: '5 jobs' }]
  assert.match(stepsProblem(reads), /do nothing a user would do/, 'a page nobody opened shows no result')
  assert.equal(stepsProblem(reads, { opened: true }), undefined)
  assert.match(stepsProblem([{ action: 'click', text: 'Refresh' }], { opened: true }), /end without an "expect"/)
  // The same text expected again after an act is for the screen to judge: it may be shown anew (a second row that says "Refunded").
  assert.equal(stepsProblem([{ action: 'expect', text: '12 charges' }, { action: 'click', text: 'Refund' }, { action: 'expect', text: '12 charges' }, { action: 'expect', text: 'Refunded' }], { opened: true }), undefined)
  // A task with no screen steps is a task trial: the refusal says so.
  assert.match(stepsProblem(undefined, { task: true }), /needs `screen`.*To run a task with no screen.*`kind: "task"`/s)
  assert.doesNotMatch(stepsProblem(undefined), /kind: "task"/)
})

test('a click on an option\'s words chooses it from a list, and a file field takes no typing', { skip: !findChrome() }, async () => {
  const html = `<!doctype html><html><body>
    <label>Prompt <textarea id="words"></textarea></label>
    <label>Size <select id="size"><option>2K</option><option>16:9</option></select></label>
    <label>Reference images <input type="file" id="refs"></label>
    <button onclick="out.textContent = 'Made at ' + size.value + ' from ' + words.value">Generate</button><p id="out"></p></body></html>`
  const site = await serve(html)
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 2_000, steps: [{ action: 'type', label: 'Prompt', text: 'a fox' }, { action: 'click', text: '16:9' }, { action: 'click', text: 'Generate' }, { action: 'expect', text: 'Made at 16:9 from a fox' }] })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
    // Typed at a file field, the text must not land in the field the user was in before.
    const typed = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 2_000, steps: [{ action: 'type', label: 'Prompt', text: 'a fox' }, { action: 'type', label: 'Reference images', text: 'two.png' }, { action: 'click', text: 'Generate' }, { action: 'expect', text: 'Made at' }] })
    assert.equal(typed.ok, false)
    assert.match(typed.steps[1].detail, /is a file field: nothing can be typed into it\. A file is chosen with an "upload" step/)
    const none = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 1_000, steps: [{ action: 'click', text: '21:9' }, { action: 'expect', text: 'x' }] })
    assert.match(none.steps[0].detail, /nothing visible on the page matches the text "21:9"/)
  } finally { await site.close() }
})

test('the expects after an act must between them show something it changed, and each alone need only be shown', { skip: !findChrome() }, async () => {
  // A table of charges: 2 of 4 already say "Refunded", the others "Not refunded" with a button. A
  // refund changes one row's words, so the page holds the word as often as it did, in a new place.
  const html = `<!doctype html><html><body><p id="count">4 charges</p><table>${[1, 2, 3, 4].map(n => `<tr><td>Order ${n}</td><td><span>${n % 2 ? 'Refunded' : 'Not refunded'}</span>${n % 2 ? '' : `<button onclick="this.previousSibling.textContent = 'Refunded'; this.remove()">Refund</button>`}</td></tr>`).join('')}</table>
    <label>Name <input id="name" oninput="for (const tr of document.querySelectorAll('tr')) tr.hidden = !tr.textContent.includes(this.value); count.textContent = [...document.querySelectorAll('tr')].filter(tr => !tr.hidden).length + ' charges'"></label>
    <button onclick="">Nothing</button></body></html>`
  const site = await serve(html)
  try {
    const run = steps => driveScreen({ chrome: findChrome(), url: site.url, stepMs: 1_500, steps })
    const refund = await run([{ action: 'click', text: 'Refund' }, { action: 'expect', text: '4 charges' }, { action: 'expect', text: 'Refunded' }])
    assert.equal(refund.ok, true, JSON.stringify(refund.steps))
    // A row that stayed after a filter may be expected beside the count the filter changed, in either order.
    const filtered = await run([{ action: 'type', label: 'Name', text: 'Order 3' }, { action: 'expect', text: 'Order 3' }, { action: 'expect', text: '1 charges' }])
    assert.equal(filtered.ok, true, JSON.stringify(filtered.steps))
    const first = await run([{ action: 'type', label: 'Name', text: 'Order 3' }, { action: 'expect', text: '1 charges' }, { action: 'expect', text: 'Order 3' }])
    assert.equal(first.ok, true, JSON.stringify(first.steps))
    // Nothing changed: what the expects name was there before, and none of them shows the act.
    const idle = await run([{ action: 'click', text: 'Nothing' }, { action: 'expect', text: 'Order 1' }, { action: 'expect', text: 'Refunded' }])
    assert.equal(idle.ok, false)
    assert.equal(idle.steps[1].ok, true, 'a text that is shown passes on its own')
    assert.match(idle.steps.at(-1).detail, /was already on the page before the step that came before this one, in the same words and as often, and no "expect" since that step shows anything it changed/)
  } finally { await site.close() }
})

test('text the page showed before a step counts as its result only where the step shows it once more', { skip: !findChrome() }, async () => {
  const html = `<!doctype html><html><body>
    <label>Size <select id="size"><option>2K (2048x2048)</option><option>16:9 (2816x1584)</option></select></label>
    <button onclick="out.textContent = size.value.match(/\\((.*)\\)/)[1]">Generate</button>
    <button onclick="">Nothing</button><p id="out"></p></body></html>`
  const site = await serve(html)
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 2_000, steps: [{ action: 'click', text: 'Generate' }, { action: 'expect', text: '2048x2048' }, { action: 'type', label: 'Size', text: '16:9 (2816x1584)' }, { action: 'click', text: 'Generate' }, { action: 'expect', text: '2816x1584' }] })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
    const idle = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 1_000, steps: [{ action: 'click', text: 'Nothing' }, { action: 'expect', text: '2048x2048' }] })
    assert.equal(idle.ok, false)
    assert.match(idle.steps.at(-1).detail, /was already on the page before the step that came before this one, in the same words and as often/)
  } finally { await site.close() }
})

test('a click whose words two controls have presses the first, and says so', { skip: !findChrome() }, async () => {
  const html = `<!doctype html><html><body>
    <header><button onclick="out.textContent = 'Reloaded'">Retry</button></header>
    <ul><li>Post 1004: Summary unavailable <button onclick="out.textContent = 'Summary saved'">Retry</button></li></ul>
    <button onclick="one.textContent = 'Done'">Save</button><p id="out"></p><p id="one"></p></body></html>`
  const site = await serve(html)
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 2_000, steps: [{ action: 'click', text: 'Retry' }, { action: 'expect', text: 'Summary saved' }] })
    assert.equal(r.ok, false, 'the first Retry, in the head, is the one pressed')
    assert.match(r.steps[0].note, /^2 controls on the screen read "Retry", and the first of them in the page's order was pressed/)
    const one = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 2_000, steps: [{ action: 'click', text: 'Save' }, { action: 'expect', text: 'Done' }] })
    assert.equal(one.ok, true)
    assert.equal(one.steps[0].note, undefined, 'one control with the words: nothing to note')
  } finally { await site.close() }
})

test('what is wrong between the screen the plan names and the screen as it is', () => {
  const controls = [{ label: 'Keywords', kind: 'field' }, { label: 'Size', kind: 'list', options: ['1:1', '16:9'] }, { label: 'Generate', kind: 'button' }]
  assert.deepEqual(contractProblems([{ label: 'Keywords', kind: 'field', is: 'field' }, { label: 'Size', kind: 'list', is: 'list', options: ['1:1', '16:9'] }, { label: 'Generate', kind: 'button', is: 'button' }], controls), [])
  assert.deepEqual(contractProblems([{ label: 'Keywords', kind: 'field' }], controls), ['the screen has nothing labelled "Keywords", which the plan says is a field'])
  assert.deepEqual(contractProblems([{ label: 'Generate', kind: 'button', is: 'field' }], controls), ['"Generate" is a field on the screen, and the plan says a button'])
  assert.deepEqual(contractProblems([{ label: 'Size', kind: 'list', is: 'list', options: ['1:1'] }], controls), ['the list "Size" does not offer "16:9", which the plan says it offers (it offers "1:1")'])
})

const contractPage = `<!doctype html><html><body>
  <label>Keywords <input id="words"></label>
  <label>Size <select><option>1:1</option><option>16:9</option></select></label>
  <label>Remote only <input type="checkbox"></label>
  <button onclick="out.textContent = '1 post'">Generate</button>
  <p id="out"></p>
</body></html>`

test('a screen trial checks the screen against the controls the plan names, and fails on one of another kind', { skip: !findChrome() }, async () => {
  const site = await serve(contractPage)
  const steps = [{ action: 'click', text: 'Generate' }, { action: 'expect', text: '1 post' }]
  try {
    const controls = [{ label: 'Keywords', kind: 'field' }, { label: 'Size', kind: 'list', options: ['1:1', '16:9'] }, { label: 'Remote only', kind: 'checkbox' }, { label: 'Generate', kind: 'button' }]
    const r = await driveScreen({ chrome: findChrome(), url: site.url, steps, contract: { controls, after: 0 } })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
    assert.equal(r.steps[0].step, CONTRACT_STEP)
    assert.deepEqual(r.steps.map(s => s.ok), [true, true, true])
    assert.deepEqual(r.controls, { shown: ['Keywords', 'Size', 'Remote only', 'Generate'], missing: [] })
    // A control the plan names that is not on this screen: reported, and owed to another trial by the gate, not a failure of this one.
    const short = await driveScreen({ chrome: findChrome(), url: site.url, steps, contract: { controls: [...controls, { label: 'Pin it', kind: 'checkbox' }], after: 0 } })
    assert.equal(short.ok, true, JSON.stringify(short.steps))
    assert.deepEqual(short.controls.missing, ['Pin it'])
    assert.match(short.steps[0].note, /not on the screen during these steps: "Pin it"/)
    // A control that is there as another kind, and a list short of an option the plan says it offers.
    const wrong = await driveScreen({ chrome: findChrome(), url: site.url, steps, contract: { controls: [{ label: 'Keywords', kind: 'button' }, { label: 'Size', kind: 'list', options: ['1:1', '4:3'] }], after: 0 } })
    assert.match(wrong.steps[0].detail, /"Keywords" is a field on the screen, and the plan says a button/)
    assert.match(wrong.steps[0].detail, /the list "Size" does not offer "4:3"/)
  } finally { await site.close() }
})

test('a control counts when the screen shows it at any moment: after the data came, and before the act that takes it away', { skip: !findChrome() }, async () => {
  const site = await serve(`<!doctype html><html><body><p id="n"></p><div id="rows"></div>
    <script>setTimeout(() => { n.textContent = '1 charge'; rows.innerHTML = '<button onclick="rows.textContent = \\'Refunded\\'">Refund</button>' }, 600)</script></body></html>`)
  const contract = { controls: [{ label: 'Refund', kind: 'button' }], after: 0 }
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, steps: [{ action: 'click', text: 'Refund' }, { action: 'expect', text: 'Refunded' }], contract })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
    assert.deepEqual(r.controls, { shown: ['Refund'], missing: [] })
  } finally { await site.close() }
})

test('what an app shows when it opens counts though the page behind it shows it too, and an expect that proves nothing is told what did change', { skip: !findChrome() }, async () => {
  const site = await serve(`<!doctype html><html><body><aside><p>0 notes</p></aside>
    <button onclick="document.querySelector('aside').innerHTML = ''; host.innerHTML = '<div class=appspage-body><p>0 notes</p><button onclick=&quot;out.textContent = 1 + \\' note\\'&quot;>Add note</button><p id=out></p></div>'">Notes</button><div id="host"></div></body></html>`)
  const open = { action: 'click', text: 'Notes' }
  try {
    const r = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 2_000, steps: [open, { action: 'expect', text: '0 notes' }] })
    assert.equal(r.ok, true, JSON.stringify(r.steps))
    // Within the open app the rule holds too.
    const stale = await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 2_000, steps: [open, { action: 'click', text: 'Add note' }, { action: 'expect', text: '0 notes' }] })
    assert.equal(stale.ok, false)
    assert.match(stale.steps[2].detail, /was already on the page before the step[\s\S]*What that step changed on the page: "1 note"$/)
  } finally { await site.close() }
})

test('expected text counts only as words of its own: not inside a longer word or number', async () => {
  const { timesShown } = await import('../lib/screen.js')
  const shown = (page, want) => timesShown(page, want)
  assert.equal(shown('Refund Desk\n1 charges', '1 charge'), 0)
  assert.equal(shown('Refund Desk\n1 charge\nOrder 1', '1 charge'), 1)
  assert.equal(shown('12 notes', '2 notes'), 0)
  assert.equal(shown('2 notes, then 12 notes and 2 Notes.', ' 2 notes '), 2, 'whatever its case, each time it is shown')
  assert.equal(shown('Refunded', 'Refund'), 0)
  assert.equal(shown('$1,045.00', '45.00'), 0)
  assert.equal(shown('Uploaded sample.png, 463 bytes', 'Uploaded sample.png'), 1)
  // A count set against its word by the layout alone, and a script written without spaces.
  assert.equal(shown('3notes', '3'), 1)
  assert.equal(shown('共12条记录', '条记'), 1)
  assert.equal(shown('anything', '  '), 0)
})

test('a screen that shows the wanted text only inside a longer word fails, and the step says so', { skip: !findChrome() }, async () => {
  const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><html><body><button onclick="out.textContent=\'1 charges\'">Load</button><p id="out"></p></body></html>') })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  try {
    const run = text => driveScreen({ chrome: findChrome(), url: `http://127.0.0.1:${server.address().port}/`, stepMs: 1_000, steps: [{ action: 'click', text: 'Load' }, { action: 'expect', text }] })
    const [wrong, right] = await Promise.all([run('1 charge'), run('1 charges')])
    assert.equal(wrong.ok, false)
    assert.match(wrong.steps[1].detail, /not shown within 1 s as words of its own: the page has it only as part of a longer word or number\. Shown instead: .*1 charges/)
    assert.equal(right.ok, true, JSON.stringify(right.steps))
  } finally { await new Promise(r => server.close(r)) }
})

test('an "expect" in a row that is not there, or not the only one, says so and names the row', { skip: !findChrome() }, async () => {
  const site = await serve('<!doctype html><html><body><table><tr><td>131</td> <td>Rollback steps</td></tr><tr><td>7</td><td>Login loops</td></tr><tr><td>8</td><td>Login fails</td></tr></table></body></html>')
  try {
    const run = row => driveScreen({ chrome: findChrome(), url: site.url, stepMs: 800, steps: [{ action: 'expect', text: 'Rollback steps', row }] })
    const [right, none, two, other, cells, turned] = await Promise.all(['131', '#131', 'Login', '7', '131 Rollback steps', 'Rollback steps 131'].map(run))
    assert.equal(right.ok, true, JSON.stringify(right.steps))
    assert.equal(cells.ok, true, 'an identifier may be taken from two cells')
    assert.equal(turned.ok, false, 'in the order the row has them')
    assert.equal(none.steps[0].step, 'expect "Rollback steps" in the row "#131"')
    assert.match(none.steps[0].detail, /^not shown within 0\.8 s: no row on the screen \(of a table or a list\) shows "#131" once, in those words\. Shown instead: .*131.*Rollback steps/)
    assert.match(other.steps[0].detail, /^not shown within 0\.8 s\. Shown instead: 7\s+Login loops$/)
    assert.match(two.steps[0].detail, /^not shown within 0\.8 s: 2 rows on the screen show "Login", so it does not say which\. Shown instead: /)
  } finally { await site.close() }
})

test('a "gone" step follows an act, names only text, and is followed by what the screen still shows', () => {
  const cancel = [{ action: 'click', text: 'Refund' }, { action: 'expect', text: 'Charge ID' }, { action: 'click', text: 'Cancel' }]
  const gone = { action: 'gone', text: 'Charge ID' }, still = { action: 'expect', text: '12 charges' }
  const problem = steps => stepsProblem(steps, { opened: true })
  assert.equal(problem([...cancel, gone, still]), undefined)
  assert.equal(problem([...cancel, gone, { action: 'expect', text: 'Refund' }]), undefined, 'what the step did is shown by the text that went, so a button still there may be expected')
  assert.match(problem([...cancel, still, gone]), /needs an "expect" after it/)
  assert.match(problem([...cancel, gone, { action: 'click', text: 'Refund' }, still]), /needs an "expect" after it, before the next step/)
  assert.match(problem([...cancel, gone, { action: 'expect', text: 'Charge ID' }]), /cannot be both gone and shown/)
  assert.match(problem([gone, still]), /put it after one/)
  assert.match(problem([{ action: 'reopen' }, gone, still]), /put it after one/)
  assert.match(problem([...cancel, { action: 'gone', selector: '#preview', text: 'Charge ID' }, still]), /nothing else to name it/)
  assert.equal(describeStep({ ...gone, within: 20 }), 'gone "Charge ID" within 20 s')
  assert.deepEqual(withModelTime([...cancel, gone, still]).map(s => s.within), [undefined, 120, undefined, 120, 120])
})

test('a "gone" step passes only when the act before it took the text off a screen that is still there', { skip: !findChrome() }, async () => {
  const site = await serve(`<p>12 charges</p><p>$45.00</p><button onclick="preview.hidden = false">Refund</button><section id="preview" hidden><p>Charge ID</p><p>$45.00</p>
    <button onclick="setTimeout(() => { preview.hidden = true }, 400)">Cancel</button><button>Dead</button><button onclick="document.body.textContent = ''">Blank</button></section>`)
  try {
    const run = async (press, text, before = []) => (await driveScreen({ chrome: findChrome(), url: site.url, stepMs: 1200,
      steps: [{ action: 'click', text: 'Refund' }, { action: 'expect', text: 'Charge ID' }, { action: 'click', text: press }, ...before, { action: 'gone', text }, { action: 'expect', text: '12 charges' }] })).steps.at(-1)
    const [closed, first, dead, blank, never, twice] = await Promise.all([run('Cancel', 'Charge ID'), run('Cancel', 'Charge ID', [{ action: 'expect', text: '12 charges' }]), run('Dead', 'Charge ID'), run('Blank', 'Charge ID'), run('Cancel', 'Refund preview'), run('Cancel', '$45.00')])
    assert.deepEqual(closed, { step: 'expect "12 charges"', ok: true })
    assert.equal(first.ok, true, 'an expect before it need not show what changed')
    assert.equal(dead.step, 'gone "Charge ID"')
    assert.match(dead.detail, /still shown after 1.2 s/)
    assert.equal(stepFault(dead.detail), undefined, 'a dead button is the app\'s fault')
    assert.equal(blank.step, 'expect "12 charges"')
    assert.equal(blank.ok, false)
    assert.match(stepFault(never.detail), /did not show before it/)
    assert.match(stepFault(twice.detail), /in other places too/)
  } finally { await site.close() }
})
