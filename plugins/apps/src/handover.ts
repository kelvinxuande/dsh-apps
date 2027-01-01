import { createHash } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { stringify } from 'yaml'
import { installs } from './continue.js'
import { droppedChecks, provenAgainst, trialNumber, twinProblem, verifyEvidence, type Proof } from './evidence.js'
import { bundleFingerprint } from './fingerprint.js'
import { bundleDir, entryPath } from './library.js'
import { awaitsAgreement, shownExamples, type ChecklistItem } from './plan.js'
import type { RunRecord, TrialEntry } from './runs.js'
import { hasApproval } from './approval-check.js'

/** Whether a package of this name is in the running profile: a reused bundle can be there with no install in the record. */
export type InProfile = (name: string) => boolean

/** Require the last successful install of each planned bundle and its current passing revision. */
export async function completedBuild(record: RunRecord, fingerprint = bundleFingerprint, inProfile: InProfile = () => false) {
  const bundles = record.plan?.bundles
  if (!bundles?.length || awaitsAgreement(record.plan)) return undefined
  const installed = []
  for (const bundle of bundles) {
    const install = record.installs.findLast(i => !i.isError && ['install_bundle', 'remove_bundle'].includes(i.action) && basename(i.target ?? '') === bundle.name)
    if (!install && !bundle.build && inProfile(bundle.name)) { installed.push({ bundle, trials: [] }); continue }
    if (install?.action !== 'install_bundle' || !install.target) return undefined
    const trials = record.trials.filter(t => installs(install.target, t.dir, record.cwd))
    const pass = trials.findLast(t => t.ok && t.fingerprint && t.at <= install.at)
    if (!pass) {
      if (bundle.build) return undefined
      installed.push({ bundle, install, trials })
      continue
    }
    if (await fingerprint(pass.dir) !== pass.fingerprint || droppedChecks(pass, trials, true).length) return undefined
    for (const dependency of pass.with ?? []) if (await fingerprint(dependency.dir) !== dependency.fingerprint) return undefined
    if (bundle.protectedWrites?.length && !hasApproval(bundle, pass)) return undefined
    installed.push({ bundle, install, trials, pass })
  }
  return installed
}

function sameDependencies(t: TrialEntry, pass: TrialEntry) {
  return (t.with?.length ?? 0) === (pass.with?.length ?? 0)
    && (t.with ?? []).every(w => pass.with?.some(p => resolve(p.dir) === resolve(w.dir) && p.fingerprint === w.fingerprint))
}

/** Use a matching trial of the installed revision, even when its last check was a different journey. */
export function proofOf(record: RunRecord, pass: TrialEntry): Proof | undefined {
  if (!pass.fingerprint) return undefined
  const candidates = record.trials.filter(t => t.ok && t.fingerprint === pass.fingerprint && t.at <= pass.at
    && installs(pass.dir, t.dir, record.cwd) && sameDependencies(t, pass))
  for (const candidate of candidates.reverse()) {
    const trial = trialNumber(candidate)
    if (!trial || droppedChecks(candidate, candidates).length) continue
    const proof = { session: record.sessionId, trial, fingerprint: pass.fingerprint }
    if (candidate.copies?.caught) return { ...proof, hostCopy: true }
    const twin = record.trials.find(t => trialNumber(t) && !twinProblem(record, candidate, t))
    if (twin) return { ...proof, twin: { trial: trialNumber(twin)!, fingerprint: twin.fingerprint! } }
  }
  return undefined
}

async function readEntry(path: string) {
  const stat = await lstat(path).catch(e => {
    if (e.code !== 'ENOENT') throw e
    return undefined
  })
  if (!stat) return undefined
  if (!stat.isFile()) throw new Error('The library entry must be a regular file.')
  return readFile(path, 'utf8')
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

function draft(text: string) {
  const front = text.match(/^---\n[\s\S]*?\n---\n/)?.[0]
  if (front?.includes('status: proposed') && text.slice(front.length).trimStart().startsWith('Proposed: written from research,')) return front
  return undefined
}

export async function handover(record: RunRecord, items: ChecklistItem[], root?: string, inProfile?: InProfile) {
  const installed = await completedBuild(record, bundleFingerprint, inProfile)
  if (!installed) return undefined
  const shown = await shownExamples(record.trials, bundleFingerprint, record.plan)
  if (record.plan!.examples.some(e => !shown.has(e.id)) || (record.verdict && record.verdict.outcome !== 'kept')) return undefined
  const lines = []
  const pendingEntries: string[] = []
  for (const { bundle, pass, trials } of installed) {
    if (!pass) { lines.push(bundle.name + ' reused'); continue }
    const version = JSON.parse(await readFile(join(pass.dir, 'package.json'), 'utf8')).version
    const proof = proofOf(record, pass)
    const proven = proof && !await verifyEvidence(proof)
    const tested = trials.filter(t => t.ok && t.fingerprint === pass.fingerprint && sameDependencies(t, pass))
    const against = tested.some(t => t.real?.length) ? 'real' : tested.some(t => t.standIn || t.settings?.length) ? 'stand-in' : 'local'
    const entry = record.entries?.findLast(e => e.name === bundle.name)
    let status = entry ? 'entry ' + entry.status : root ? 'entry pending' : undefined
    if (root && bundle.build && bundle.role !== 'plugin' && resolve(pass.dir) === resolve(bundleDir(root, bundle))) {
      const path = entryPath(root, bundle)
      const existing = await readEntry(path)
      if (!existing || draft(existing)) {
        pendingEntries.push(bundle.name)
        status = 'entry pending'
      } else if (!entry || entry.digest !== digest(existing) || entry.fingerprint !== pass.fingerprint) {
        status = 'existing entry, review in place'
      }
    }
    const dependencies = pass.with?.map(w => basename(w.dir)).join(', ')
    const held = trials.some(t => t.fingerprint === pass.fingerprint && sameDependencies(t, pass) && t.evaluator?.failed?.includes('held')) ? 'held-out check failed' : undefined
    lines.push([bundle.name, version, 'trial ' + (trialNumber(pass) ?? 'unrecorded'), against,
      dependencies && 'with ' + dependencies, held, pass.approvalProof && 'host approval checked',
      proven ? `proof verified on trial ${proof.trial}` : 'proof missing', status,
    ].filter(Boolean).join(' · '))
  }
  const pending = items.filter(i => !i.done && !i.optional)
  const next = pending[0]?.text ?? 'Every required item is done.'
  const examples = record.plan!.examples.map(e => e.id)
  const entries = record.verdict && pendingEntries.length > 0
    ? 'Call apps_plan once with entries for ' + pendingEntries.join(', ') + '. Supply name, use_when and a short explanation for each.'
    : undefined
  const request = record.plan!.summary
  const close = record.verdict ? [] : ['Use the recorded proof for library entries. If proof is missing, leave the entry proposed. Repeat a trial only for a changed build or a new user request.']
  return [
    request, 'Installed', ...lines, 'Examples demonstrated: ' + (examples.join(' · ') || 'none required'),
    'Verdict: ' + (record.verdict?.outcome ?? 'pending'), entries ?? ('Next: ' + next), ...close,
    'Use apps_plan with full: true for the full plan.',
  ].filter(Boolean).join('\n')
}

/** The agent supplies prose. The host owns the status, trial references, and user's recorded decision. */
export async function writeEntry(record: RunRecord, root: string, entry: { name: string; use_when: string; explanation: string }, dsh?: string, retry = false, inProfile?: InProfile) {
  if (!record.verdict) throw new Error('Record the user’s verdict with apps_verdict first.')
  const installed = await completedBuild(record, bundleFingerprint, inProfile)
  const current = installed?.find(i => i.bundle.build && i.bundle.name === entry.name)
  if (!current?.pass || resolve(current.pass.dir) !== resolve(bundleDir(root, current.bundle))) throw new Error('A current passing install in this library is required.')
  const { pass, bundle } = current
  const path = entryPath(root, bundle)
  const existing = await readEntry(path)
  const previous = record.entries?.findLast(e => e.name === entry.name)
  const front = existing && draft(existing)
  if (existing && !front && !(retry && previous && previous.fingerprint === pass.fingerprint && previous.digest === digest(existing))) {
    throw new Error('This entry already has its own text. Update it in place using the trial references in apps_plan.')
  }
  const proof = proofOf(record, pass)
  const shown = await shownExamples(record.trials, bundleFingerprint, record.plan)
  const complete = record.plan!.examples.every(e => shown.has(e.id))
  const proven = record.verdict.outcome === 'kept' && complete && proof && !await verifyEvidence(proof)
  const status = proven ? 'proven' : 'proposed'
  const header = stringify({
    title: bundle.name, use_when: entry.use_when.trim(), status,
    ...(dsh ? { dsh } : {}), checked: new Date().toISOString().slice(0, 10),
    ...(proven && proof ? { evidence: [{ session: proof.session, trial: proof.trial, fingerprint: proof.fingerprint, ...(proof.hostCopy ? { broken_copy: 'host' } : { twin: proof.twin }) }], proven_against: provenAgainst(record, pass.fingerprint!) } : {}),
  })
  const saved = { path, status, fingerprint: pass.fingerprint!, ...(proven && proof ? { proofTrial: proof.trial, reusedProof: proof.trial !== trialNumber(pass) } : {}) }
  if (existing && !front && previous) {
    if (previous.status !== status || previous.proofTrial !== saved.proofTrial || previous.verdictAt !== record.verdict.at) {
      throw new Error('The entry needs review because the verdict or evidence changed.')
    }
    return { ...saved, digest: previous.digest!, alreadySaved: true }
  }
  const body = existing && front ? existing.slice(front.length).replace(/^Proposed: written from research,.*$/m, '').trim() : undefined
  const text = ['---', header.trimEnd(), '---', '', 'User verdict: ' + record.verdict.outcome, '', ...(body ? [body, ''] : []), entry.explanation.trim(), ''].join('\n')
  if (await bundleFingerprint(pass.dir) !== pass.fingerprint) throw new Error('Bundle changed during handover. Run apps_trial again.')
  for (const dependency of pass.with ?? []) {
    if (await bundleFingerprint(dependency.dir) !== dependency.fingerprint) throw new Error('A dependency changed during handover. Run apps_trial again.')
  }
  if (existing && await readEntry(path) !== existing) throw new Error('Entry changed during handover. Read it again.')
  await writeFile(path, text, { flag: existing ? 'w' : 'wx' })
  return { ...saved, digest: digest(text), alreadySaved: false }
}
