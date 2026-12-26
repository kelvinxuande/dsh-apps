// The benchmark's count of refused calls (bench/refusals.mjs).
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import { PREDICTABLE, refusalFacts } from '../bench/refusals.mjs'

const call = (callId, name) => ({ type: 'tool/call', data: { callId, name } })
const result = (toolCallId, text, isError = true) => ({ type: 'tool/result', data: { message: { toolCallId, isError, content: [{ type: 'text', text }] } } })

test('a refused call is counted, one the host could have spared the agent by its kind, and a command that failed not at all', () => {
  const facts = refusalFacts([
    call('1', 'apps_plan'), result('1', 'Error: no plan is recorded yet: give `summary`, `bundles` and, for an app or a connector, `examples`'),
    call('2', 'apps_plan'), result('2', 'Error: two bundles have the same name'),
    call('3', 'web_fetch'), result('3', 'Error: Not fetched: 12 pages were read in this turn and no plan is recorded. More'),
    call('4', 'bash'), result('4', 'Error: Refused: `kill -1` stops every process'),
    call('5', 'bash'), result('5', 'Error: command failed (exit 1)'),
    call('6', 'read_image'), result('6', 'Error: cannot read "a.png" as an image: model "m" does not declare image input;'),
    call('7', 'apps_plan'), result('7', 'no plan is recorded yet: give `summary`', false),
  ])
  assert.deepEqual(facts, { refusals: 5, predictableRefusals: 3, refusalKinds: { 'no-plan-yet': 1, 'research-spent': 1, 'no-picture-model': 1 } })
  assert.deepEqual(refusalFacts([]), {}, 'a run with no session measured nothing')
})

test('every kind is still worded as the source words it', async () => {
  const dir = new URL('../src/', import.meta.url)
  // A template's inserted values stand as a number, and an escaped quote as a quote.
  const source = (await Promise.all((await readdir(dir)).filter(f => f.endsWith('.ts')).map(f => readFile(new URL(f, dir), 'utf8')))).join('\n').replace(/\$\{[^{}]*\}/g, '1').replace(/\\'/g, "'").replace(/\\`/g, '`')
  for (const [kind, words] of Object.entries(PREDICTABLE)) assert.match(source, words, kind)
})
