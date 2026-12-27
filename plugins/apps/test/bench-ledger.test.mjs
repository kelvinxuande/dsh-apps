// The benchmark's tracked trend: a task's content hash (bench/task-hash.mjs) and the row a run
// appends (bench/ledger.mjs). Both decide whether two numbers may be compared at all, so both are
// checked here rather than only in a run.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { append, COLUMNS, row } from '../bench/ledger.mjs'
import { standInSources, taskHash } from '../bench/task-hash.mjs'

const tasks = parse(await readFile(new URL('../bench/tasks-app.yml', import.meta.url), 'utf8'))

test('every app task hashes to its own value', async () => {
  const seen = new Map()
  for (const t of tasks) {
    const h = await taskHash(t)
    assert.match(h, /^[0-9a-f]{16}$/, `${t.id} has no hash`)
    assert.equal(seen.get(h), undefined, `${t.id} and ${seen.get(h)} hash alike`)
    seen.set(h, t.id)
  }
})

test('a hash follows the request, the check, the tier and the stand-in', async () => {
  const [t] = tasks.filter(x => x.check.screen.standIn)
  const was = await taskHash(t)
  assert.notEqual(await taskHash({ ...t, prompt: `${t.prompt} And one more thing.` }), was, 'the request is not in the hash')
  assert.notEqual(await taskHash({ ...t, level: 'medium' }), was, 'the tier is not in the hash')
  assert.notEqual(await taskHash({ ...t, split: 'val' }), was, 'the split is not in the hash')
  assert.notEqual(await taskHash({ ...t, check: { ...t.check, screen: { ...t.check.screen, steps: t.check.screen.steps.slice(1) } } }), was, 'the steps are not in the hash')
  assert.notEqual(await taskHash({ ...t, check: { ...t.check, screen: { ...t.check.screen, standIn: 'hacker-news' } } }), was, 'the stand-in is not in the hash')
})

test('a hash follows an integration task\'s service and what a task installs first, and changes for no task without them', async () => {
  const t = tasks[0]
  const was = await taskHash(t)
  const source = sha256 => taskHash({ ...t, source: { sha256 } })
  assert.notEqual(await source('a'), was)
  assert.notEqual(await source('a'), await source('b'), 'the service module is not in the hash')
  const setup = dir => taskHash({ ...t, setup: { install: [dir] } })
  assert.notEqual(await setup('fixtures/word-count'), was)
  assert.notEqual(await setup('fixtures/word-count'), await setup('fixtures/price-format'), 'the fixture is not in the hash')
  assert.equal(await taskHash({ ...t, source: { sources: ['a page'] } }), was)
})

test('a composed stand-in brings in the text of the ones it imports', async () => {
  const sources = await standInSources('workweek')
  const named = sources.map(s => s.split('\n')[0])
  assert.ok(named.includes('workweek'), 'its own text is missing')
  for (const part of ['google-calendar', 'notion']) assert.ok(named.includes(part), `${part} is not in workweek's sources`)
  // Each once, however many import it.
  assert.equal(new Set(named).size, named.length, 'a stand-in is counted twice')
  for (const s of sources) assert.ok(s.length > 50, `a stand-in's text did not load: ${s.split('\n')[0]}`)
})

test('the uploaded file is in the hash of the task that uploads it', async () => {
  // A check's upload step names a sample kept with the stand-ins, one or a list of them, and what the
  // step asserts follows those bytes: app-onedrive-shipper asserts sample.png's byte count.
  const uploads = tasks.filter(x => x.check.screen?.steps.some(s => s.file))
  assert.ok(uploads.length, 'no task uploads a file')
  for (const t of uploads) {
    const sources = await standInSources(t.check.screen.standIn)
    assert.ok(sources.length, `${t.id}: the stand-in has no text`)
    assert.match(await taskHash(t), /^[0-9a-f]{16}$/, t.id)
  }
})

test('a row carries what a trend needs, with nothing for what was not measured', () => {
  const r = row({ task: 'app-word-panel', mode: 'apps', rep: 1, pass: true, falseClaim: false, totalMinutes: 2.5, turns: 1, toolCalls: 12, nudges: 0, tokens: { total: 138_000 }, check: { score: 1, stepsPassed: 3, stepsTotal: 3 }, level: 'medium' }, { stamp: '2026-12-16T14-04-49', suite: 'app', taskHash: 'abc123', commit: 'deadbeef', dirty: 0, model: 'modelark/x', effort: '', dsh: '0.2.9' })
  assert.equal(r.task, 'app-word-panel')
  assert.equal(r.split, 'train', 'a task with no split is train')
  assert.equal(r.score, 1)
  assert.equal(r.tokens, 138_000)
  assert.equal(r.error, 0)
  // A run that never reached the check has no score, and the cell is left empty rather than read as a zero.
  const none = row({ task: 'x', mode: 'apps', rep: 1, error: 'the run died' }, { stamp: 's', suite: 'app', taskHash: 'h' })
  assert.equal(none.score, undefined)
  assert.equal(none.error, 1)
  assert.equal(none.pass, false)
  assert.equal(r.step, undefined, 'a task outside a chain is no step of one')
  assert.equal(r.library, undefined, 'a run without --library names none')
  assert.equal(row({ task: 'x', library: { commit: 'abc' } }, { stamp: 's', suite: 'app', taskHash: 'h' }).library, 'abc')
})

// Every step of a library chain is scored on its own, and all of its rows carry the chain's id and
// hash: without the step number they differ in nothing a reader could key on.
test('a library chain\'s rows say which step each was', () => {
  const of = step => row({ task: `lib-graph-pair.${step}-app-onedrive-shipper`, chain: { id: 'lib-graph-pair', step }, mode: 'apps', rep: 1, pass: step === 1 }, { stamp: 's', suite: 'library', taskHash: 'h' })
  const rows = [of(1), of(2)]
  assert.deepEqual(rows.map(r => r.task), ['lib-graph-pair', 'lib-graph-pair'], 'a chain is one task in the ledger')
  assert.deepEqual(rows.map(r => r.step), [1, 2])
})

test('append writes the header once and never rewrites a line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-bench-ledger-'))
  try {
    const path = join(dir, 'ledger.tsv')
    const one = { task: 'a', pass: true, score: 0.5, minutes: 1 }
    assert.equal(await append(path, [one]), 1)
    assert.equal(await append(path, [{ task: 'b', pass: false }, { task: 'c', pass: true }]), 2)
    // Not trimmed: a row whose last columns were not measured ends in empty cells, which are part of it.
    const lines = (await readFile(path, 'utf8')).split('\n').slice(0, -1)
    assert.equal(lines.length, 4, 'a header and three rows')
    assert.equal(lines[0], COLUMNS.join('\t'))
    assert.equal(lines[1].split('\t')[COLUMNS.indexOf('task')], 'a')
    assert.equal(lines[1].split('\t')[COLUMNS.indexOf('pass')], '1', 'a boolean is 1 or 0')
    assert.equal(lines[2].split('\t')[COLUMNS.indexOf('pass')], '0')
    assert.equal(lines[3].split('\t')[COLUMNS.indexOf('task')], 'c')
    for (const l of lines) assert.equal(l.split('\t').length, COLUMNS.length, 'a row has a cell for every column')
    // Nothing to add changes nothing, so a rehearsal leaves no header behind.
    const empty = join(dir, 'empty.tsv')
    assert.equal(await append(empty, []), 0)
    await assert.rejects(readFile(empty, 'utf8'))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a cell holds no tab and no newline, so a row stays one line', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'apps-bench-ledger-'))
  try {
    const path = join(dir, 'ledger.tsv')
    await append(path, [{ task: 'a\tb', stamp: 'one\ntwo', model: '  spaced  ' }])
    const lines = (await readFile(path, 'utf8')).trim().split('\n')
    assert.equal(lines.length, 2, 'the newline split the row')
    assert.equal(lines[1].split('\t')[COLUMNS.indexOf('task')], 'a b')
    assert.equal(lines[1].split('\t')[COLUMNS.indexOf('stamp')], 'one two')
    assert.equal(lines[1].split('\t')[COLUMNS.indexOf('model')], 'spaced')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('the tracked ledger\'s header names every column a run appends', async () => {
  const text = await readFile(new URL('../bench/ledger.tsv', import.meta.url), 'utf8')
  assert.equal(text.slice(0, text.indexOf('\n')), COLUMNS.join('\t'))
})
