import { test } from 'node:test'
import assert from 'node:assert/strict'

import { LOOK_SYSTEM, lookPrompt, lookText, parseFindings } from '../lib/look.js'

const screen = {
  controls: [{ label: 'Prompt', kind: 'field' }, { label: 'Size', kind: 'list', options: ['1:1', '16:9'] }, { label: 'Generate', kind: 'button' }],
  shows: ['2048x2048', 'Nothing generated yet'],
}
const pictures = [
  { name: 'wide-light', path: '/t/wide-light.png', width: 1280, scheme: 'light' },
  { name: 'narrow-light', path: '/t/narrow-light.png', width: 480, scheme: 'light' },
]

test('the look is asked about one screen: the controls agreed, the wording agreed, and which pictures follow', () => {
  const user = lookPrompt({ app: 'image-studio', screen, pictures })
  assert.match(user, /The app: image-studio/)
  assert.match(user, /- Size: list \(1:1, 16:9\)/)
  assert.match(user, /The wording the screen puts on the page: 2048x2048; Nothing generated yet/)
  assert.match(user, /wide-light \(1280 px wide, light\), narrow-light \(480 px wide, light\)/)
  // It reports what a picture shows and is told not to grade what it cannot see.
  assert.match(LOOK_SYSTEM, /name the picture it is in/)
  assert.match(LOOK_SYSTEM, /whether a button works/)
  // An app with no agreed screen can still be looked at.
  assert.doesNotMatch(lookPrompt({ app: 'notes', pictures }), /controls/)
})

test('findings are kept to the pictures that were sent, and an answer that cannot be read says so', () => {
  const answer = JSON.stringify({ findings: [
    { picture: 'narrow-light', what: 'the Generate button is cut off at the right edge', where: 'Generate' },
    { picture: 'wide-light', what: '' },
    { picture: 'wide-dark', what: 'the field is light on light', where: 'Prompt' },
    { what: 'something', where: 'Size' },
  ] })
  const parsed = parseFindings(answer, pictures.map(p => p.name))
  assert.deepEqual(parsed.findings, [{ picture: 'narrow-light', what: 'the Generate button is cut off at the right edge', where: 'Generate' }])
  assert.deepEqual(parseFindings(JSON.stringify({ findings: [] }), ['wide-light']).findings, [])
  assert.match(parseFindings('I had a look and it seems fine', ['wide-light']).problem, /not one JSON object/)
  assert.match(parseFindings(JSON.stringify({ ok: true }), ['wide-light']).problem, /no "findings" list/)
  // One picture only: a finding that names it loosely still belongs to it.
  assert.deepEqual(parseFindings(JSON.stringify({ findings: [{ picture: 'the screenshot', what: 'the title overlaps the bar' }] }), ['wide-light']).findings, [{ picture: 'wide-light', what: 'the title overlaps the bar' }])
})

test('what the builder is told: the faults, the pictures, and that nothing is held to them', () => {
  const nothing = lookText([], pictures, 'zai/glm-4.6v')
  assert.match(nothing, /nothing wrong was reported/)
  assert.match(nothing, /not a check/)
  const some = lookText([{ picture: 'narrow-light', what: 'Generate is cut off', where: 'Generate' }], pictures, 'zai/glm-4.6v')
  assert.match(some, /- narrow-light — Generate: Generate is cut off/)
  assert.match(some, /nothing is held to them/)
  assert.match(some, /picture narrow-light: \/t\/narrow-light.png/)
})
