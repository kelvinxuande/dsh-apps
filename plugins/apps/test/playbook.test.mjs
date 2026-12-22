/**
 * The playbook's entries keep the format playbook/apps-playbook/entry-format.md gives them, and the
 * broken-twin steps it describes work with Apps Agent's install gate and continuation.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { playbookRoot } from '../lib/index.js'
import { installGate } from '../lib/gate.js'
import { bundleFingerprint } from '../lib/fingerprint.js'
import { continuation } from '../lib/continue.js'
import { emptyRecord } from '../lib/runs.js'
import { HEADINGS, entryProblems as problems, guideProblems, playbookDir, playbookEntryProblems } from '../lib/playbook.js'

const ROOT = join(playbookRoot(), 'apps-playbook')
const FOLDERS = ['templates', 'patterns', 'guides']
/** The files beside SKILL.md: each holds what only one stage of a build needs, so that page stays the short one. */
const BESIDE = ['SKILL.md', 'entry-format.md', 'plan-form.md']
const GOOD = `---
title: X
use_when: the app needs X
status: proven
evidence:
  - session: abc
    trial: 2
    fingerprint: aaaa
    twin: { trial: 3, fingerprint: bbbb, broke: the second page is never fetched, failed_on: 'expected text in the answer: NO' }
dsh: '>=0.2.2-rc.3 <0.3.0'
checked: 2026-11-30
target: baseline-widely
---
## Plan
Summary: a form that saves a lead
Bundles:
- crm: connector
- leads: app
Needs:
- the CRM's API key (the token setting)
Examples:
- a name and an email, then Save → "Saved" and the new id
## Do
- a
## Don't
- b
## Fallback
None
## Prove it
- c
`
const INDEX = '| [X](templates/x.md) | the app needs X | proven |'

test('every playbook entry keeps the entry format and is in the index, and the index names no missing file', async () => {
  const index = await readFile(join(ROOT, 'SKILL.md'), 'utf8')
  for (const e of await readdir(ROOT, { withFileTypes: true })) {
    if (BESIDE.includes(e.name) || e.name === '.DS_Store') continue
    assert.ok(e.isDirectory() && FOLDERS.includes(e.name), `${e.name}: only ${BESIDE.slice(1).join(', ')}, ${FOLDERS.join(', ')} beside SKILL.md`)
    for (const f of await readdir(join(ROOT, e.name))) {
      if (f === '.DS_Store') continue
      assert.match(f, /\.md$/)
      const path = `${e.name}/${f}`
      assert.deepEqual((e.name === 'guides' ? guideProblems : problems)(path, await readFile(join(ROOT, path), 'utf8'), index), [], path)
    }
  }
  for (const [, path] of index.matchAll(/\]\(((?:templates|patterns|guides)\/[\w.-]+\.md)\)/g)) await readFile(join(ROOT, path), 'utf8')
})

test('the entry check accepts a good entry and refuses each broken copy of it', () => {
  assert.deepEqual(problems('templates/x.md', GOOD, INDEX), [])
  // a proven connector says what answered its trial
  const connector = GOOD.replace(/## Plan\n[\s\S]*?(?=## Do)/, '').replace('target: baseline-widely\n', '')
  const row = INDEX.replace('templates/x.md', 'connectors/x.md')
  assert.match(problems('connectors/x.md', connector, row).join(), /says what it was proven against/)
  assert.ok(!problems('connectors/x.md', connector.replace('status: proven', 'status: proven\nproven_against: stand-in'), row).join().includes('proven_against'))
  const broken = {
    'no evidence': [GOOD.replace(/evidence:[\s\S]*?(?=dsh:)/, ''), /proven without evidence/],
    'no twin': [GOOD.replace(/ {4}twin:.*\n/, ''), /without a broken twin/],
    'twin is the same trial': [GOOD.replace('trial: 3', 'trial: 2'), /same trial/],
    'twin is the same bundle': [GOOD.replace('bbbb', 'aaaa'), /same bundle/],
    'twin before the passing trial': [GOOD.replace('trial: 3', 'trial: 1'), /before the passing trial/],
    'placeholder left in': [GOOD.replace('session: abc', 'session: <session id>'), /evidence without session/],
    'unknown status': [GOOD.replace('status: proven', 'status: done'), /status done/],
    'proven against something else': [GOOD.replace('status: proven', 'status: proven\nproven_against: mock'), /proven_against mock/],
    'unknown target': [GOOD.replace('baseline-widely', 'chrome'), /target chrome/],
    'template with no target': [GOOD.replace('target: baseline-widely\n', ''), /names its target/],
    'no use_when': [GOOD.replace('use_when: the app needs X\n', ''), /no use_when/],
    'missing heading': [GOOD.replace('## Fallback\nNone\n', ''), /no "## Fallback"/],
    'template with no plan': [GOOD.replace(/## Plan\n[\s\S]*?(?=## Do)/, ''), /no "## Plan"/],
    'plan with no examples': [GOOD.replace(/Examples:\n.*\n/, ''), /the plan has no "Examples:"/],
    'plan examples without a result': [GOOD.replace(' → "Saved" and the new id', ''), /not written as input → expect/],
    'headings out of order': [GOOD.replace('## Do\n', '## Prove it\n').replace('## Prove it\n- c', '## Do\n- c'), /out of order/],
  }
  for (const [name, [text, why]] of Object.entries(broken)) assert.match(problems('templates/x.md', text, INDEX).join('; '), why, name)
  assert.match(problems('templates/x.md', GOOD, '').join(), /no index row/)
  assert.match(problems('templates/x.md', GOOD, INDEX.replace('proven', 'proposed')).join(), /lacks the status/)
  assert.deepEqual(problems('patterns/x.md', GOOD.replace(/## Plan\n[\s\S]*?(?=## Do)/, '').replace('status: proven', 'status: proposed').replace(/evidence:[\s\S]*?(?=dsh:)/, '').replace('target: baseline-widely\n', ''), '| [X](patterns/x.md) | the app needs X | proposed |'), [])
  // a plan belongs to templates and apps: a connector's entry has none
  assert.match(problems('patterns/x.md', GOOD, INDEX.replace('templates/', 'patterns/')).join('; '), /only a template or an app has a "## Plan"/)
})

test('a broken twin trialled before the install neither blocks it, opens the gate for itself, nor triggers the continuation', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'apps-twin-'))
  const dir = join(cwd, 'totals'), twin = join(cwd, 'totals-twin')
  await mkdir(dir)
  await writeFile(join(dir, 'package.json'), '{"name":"totals"}')
  await writeFile(join(dir, 'index.js'), 'export const total = (a, b) => a + b\n')
  await cp(dir, twin, { recursive: true })
  await writeFile(join(twin, 'index.js'), 'export const total = (a, b) => a - b\n')
  const record = emptyRecord('s', 'apps')
  const trial = async (folder, ok, at) => record.trials.push({ at, dir: folder, ok, folder: '', kind: 'task', fingerprint: await bundleFingerprint(folder), expectTool: 'total', ...(ok ? {} : { why: 'expected text in the answer: NO' }) })
  await trial(dir, true, '2026-11-30T08:00:00.000Z')
  await trial(twin, false, '2026-11-30T08:01:00.000Z')
  const gate = target => installGate({ tool: 'plugin_manager', args: { action: 'install_bundle', target }, cwd, record, fingerprint: bundleFingerprint })
  assert.equal((await gate('./totals')).kind, 'allow')
  assert.equal((await gate('./totals-twin')).kind, 'deny')
  record.installs.push({ at: '2026-11-30T08:02:00.000Z', action: 'install_bundle', target: './totals' })
  assert.equal(continuation(record), undefined)
  // run again after the install, the failing twin still says nothing about the build
  await trial(twin, false, '2026-11-30T08:03:00.000Z')
  assert.equal(continuation(record), undefined)
})

test('what only one stage of a build needs is in a file beside SKILL.md, not on the page every build reads', async () => {
  const skill = await readFile(join(ROOT, 'SKILL.md'), 'utf8')
  const form = await readFile(join(ROOT, 'plan-form.md'), 'utf8')
  // The plan's own form is one apps_plan enforces, so the page a build opens with points at it instead of carrying it
  assert.match(skill, /\n- \*\*Before you record a plan, read `plan-form\.md`\*\* beside this page\./)
  for (const word of ['`service`', '`auth`', '`stand_in`', '`sources`', 'verifier', 'evaluator', '| Phase | Items |', 'real: true']) assert.ok(form.includes(word), word)
  // and does not keep a copy of what moved
  for (const word of ['| Phase | Items |', 'The verifier\'s checks are not yours', 'The evaluator\'s journeys are not yours', 'A trial is sandboxed']) assert.ok(!skill.includes(word), word)
  // what no tool enforces stays where every build reads it
  for (const word of ['The form is `apps_plan`\'s', 'The checklist is made from the plan, not written', 'wait for their yes', 'Start from what is here']) assert.ok(skill.includes(word), word)
})

test('entry-format.md describes the format the entry check enforces, and SKILL.md what a build needs before hand over', async () => {
  const skill = await readFile(join(ROOT, 'SKILL.md'), 'utf8')
  const format = await readFile(join(ROOT, 'entry-format.md'), 'utf8')
  for (const h of HEADINGS) assert.ok(format.includes(`\`## ${h}\``), h)
  for (const word of ['use_when:', 'twin:', 'failed_on:', 'target: baseline-widely', '`## Plan`', '`Summary:`', '`Bundles:`', '`Examples:`', 'input → expect', 'update the index in `SKILL.md`']) assert.ok(format.includes(word), word)
  // every build reads SKILL.md and only a hand over reads the format, so the format is not on the page a build opens with
  assert.ok(!skill.includes('failed_on:'))
  assert.match(skill, /\n## Entry format\n\nBefore you write or change an entry, here or in the library, read `entry-format\.md`/)
  // what a build needs before its install stays where every build reads it
  for (const word of ['\n## Broken twin\n', '\n## Browser target\n', 'before you install it', 'target: baseline-widely', 'target: desktop', '`connectors/<name>.md`', '`apps/<name>.md`', 'Never commit, push or pull']) assert.ok(skill.includes(word), word)
  for (const status of ['proposed', 'proven', 'stale', 'retired']) assert.ok(skill.includes(`- \`${status}\`:`) && format.includes(`- \`${status}\`:`), status)
  for (const f of FOLDERS) assert.ok(skill.includes(`\`${f}/\``), f)
  // the prompt sends Apps Agent here for which dsh service does what
  assert.ok(skill.includes('\n## Modular, and on dsh\n'))
  assert.match(await readFile(join(ROOT, '../../prompts.yml'), 'utf8'), /Keep it modular and on DSH/)
})

test('a guide names its sources and is not an entry', async () => {
  const index = '| [Screens on dsh](guides/x.md) | the bundle has a screen |'
  const good = `---\ntitle: Screens on dsh\nuse_when: the bundle has a screen\nchecked: 2026-12-02\ndsh: '>=0.2.2-rc.3 <0.3.0'\nsources:\n  - dsh's own docs\n---\n## Do\n- a\n## Don't\n- b\n## Fallback\nNone\n## Prove it\n- c\n`
  assert.deepEqual(guideProblems('guides/x.md', good, index), [])
  assert.match(guideProblems('guides/x.md', good.replace(/sources:\n  - .*\n/, ''), index).join(), /names its sources/)
  assert.match(guideProblems('guides/x.md', good.replace('checked:', 'status: proven\nchecked:'), index).join(), /not an entry/)
  assert.match(guideProblems('guides/x.md', good.replace("## Don't\n- b\n", ''), index).join(), /no "## Don't"/)
  assert.match(guideProblems('guides/x.md', good, '').join(), /no index row/)
  // the shipped screens guide keeps dsh's rules and says where dsh overrides general web guidance
  const screens = await readFile(join(ROOT, 'guides', 'screens.md'), 'utf8')
  for (const word of ['--dsw-alias-', 'cordis_inspect_query', 'no `prefers-color-scheme` rule', 'dsh-client-ui-primitives', 'showModal()', ':user-invalid', 'isComposing', 'CC-BY 4.0']) assert.ok(screens.includes(word), word)
})

test('Apps Agent checks a template or pattern it wrote as this test does, and says what to do about its index row', async () => {
  assert.equal(playbookDir(), ROOT)
  const dir = await mkdtemp(join(tmpdir(), 'apps-playbook-'))
  await mkdir(join(dir, 'patterns'))
  const entry = GOOD.replace(/## Plan\n[\s\S]*?(?=## Do)/, '').replace('status: proven', 'status: proposed').replace(/evidence:[\s\S]*?(?=dsh:)/, '').replace('target: baseline-widely\n', '').replace('use_when: the app needs X', 'use_when: the app needs X, or Y is new')
  await writeFile(join(dir, 'patterns', 'x.md'), entry)
  // a row that carries only the first half of use_when is refused
  await writeFile(join(dir, 'SKILL.md'), '| [X](patterns/x.md) | the app needs X | proposed |\n')
  const found = await playbookEntryProblems(join(dir, 'patterns', 'x.md'), dir)
  assert.match(found, /^patterns\/x\.md: its row in SKILL\.md's index does not carry its use_when word for word/)
  await writeFile(join(dir, 'SKILL.md'), '| [X](patterns/x.md) | the app needs X, or Y is new | proposed |\n')
  assert.equal(await playbookEntryProblems(join(dir, 'patterns', 'x.md'), dir), undefined)
  // any other file the agent wrote is not the playbook's business
  assert.equal(await playbookEntryProblems(join(dir, 'SKILL.md'), dir), undefined)
  assert.equal(await playbookEntryProblems('/elsewhere/patterns/x.md', dir), undefined)
})
