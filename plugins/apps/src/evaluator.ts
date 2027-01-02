/**
 * The evaluator: checks of an app's screen written by someone other than its builder.
 *
 * The builder of an app also writes the screen steps its own trial does, so a screen that does
 * half of what the user asked for is trialled by steps that ask for half. Here a model with a
 * fresh context, shown only the plan the user agreed to, writes what a person would do on the
 * screen and what it must then show:
 *
 *   - one journey per acceptance example: the clicks and the typing, ending in what must appear;
 *   - one more journey that is held out, which does what two examples do in one run, in one go.
 *     A screen that does each thing alone and loses the first when the second is done fails it,
 *     and the builder is told only that it failed, never its steps. It does not stop the install:
 *     a check the builder cannot read is one it can only guess at, so its failure goes to the user. Its last steps must between them
 *     show something the second part changed, a count or a total over both parts where the plan
 *     names one; they may also name what the first part left on the screen (screen.ts).
 *
 * A journey may name only what the plan names. The model is not asked which of its checks are
 * mechanical: every step is a click, some typing or text that must show, and the browser decides
 * (screen.ts). The model writes the checks; it never grades the result. So a journey cannot ask
 * for a thing the user never agreed to, and the builder cannot argue with a screenshot.
 *
 * They are kept under <apps home>/evaluator/<session>/<bundle>/, where the builder's agent can
 * neither read nor write (gate.ts keeps it out of the apps home). `apps_trial` with
 * `evaluator: true` runs them against the builder's bundle, and the builder is told the step that
 * stopped a journey and what the screen showed there: never the journey itself.
 *
 * A journey can be wrong where the app is right: its expects after a step show nothing the step changed,
 * or types into a field that takes a file. Such a failure is the journey's own (checkFault), and
 * no change to the app answers it. The model is asked once to write that journey again, told what
 * was wrong with it; one that fails the same way again is set aside for this plan, with the reason
 * kept, and its example is owed to a trial of the builder's own. The run then goes by the rest.
 * A journey that stops at the same step the last two times it ran, the app changed between them, is
 * set aside the same way: the builder could not make the screen answer it, so the user hears of it.
 * So is one that passed on this very folder with other settings: every journey of a run is given the
 * same settings, so two that need different data in the service can never both pass in one run.
 *
 * What the model was asked and what it answered is kept beside the journeys (asks.jsonl), with
 * every set of journeys by the plan it was written for, so a run can be read back afterwards.
 *
 * With DSH_APPS_APP_MUTANTS=1 (the benchmark sets it), after a passing run the host also breaks the app itself and runs the journeys on each copy
 * (mutants.ts): its screen first (a control that does nothing, a result not shown, a field not sent),
 * then its host half as a connector's code is broken. The count is recorded and shown, and nothing is
 * held to it: a journey does what the plan's examples do and no more, so a break in a part of the screen
 * no example uses passes every journey, and counts as a miss although nothing is wrong with the journeys.
 *
 * On unless the mode row's `evaluator` says `off`.
 */
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stepFault, type Blame } from './blame.js'
import { appsHome } from './runtime.js'
import type { ControlKind, Plan, PlanBundle, ScreenContract } from './runs.js'
import { describeStep, filesOf, isCheck, stepsProblem, type ScreenStep } from './screen.js'
import type { Ask } from './verifier.js'

/**
 * One journey as the builder is shown it: the steps the evaluator wrote for one example, each
 * marked as it ran. Only an example's own journey is ever shown this way, never the held-out one,
 * and a run of one journey counts for nothing: the install needs a run of them all (tools.ts). One
 * with a starting point of its own (`setup`) is only ever run so, and a pass counts for its example.
 */
export function journeyShown(journey: Journey, ran: Pick<JourneyRun, 'ok' | 'steps' | 'why'>): string {
  const steps = ran.steps.length
    ? ran.steps.map(s => `  ${s.ok ? '\u2713' : '\u2717'} ${s.step}${s.detail ? `\n    ${s.detail}` : ''}${s.note ? `\n    ${s.note}` : ''}`)
    : journey.steps.map(s => `  \u2013 ${describeStep(s)}`)
  return [
    `The evaluator's journey for ${journey.example}, ${ran.ok ? 'which passed' : 'which failed'}, step by step:`,
    ...steps,
    ...(ran.ok || !ran.why ? [] : [`  it could not run: ${ran.why}`]),
    journey.setup ? `It starts from: ${journey.setup}. ${ran.ok ? `This run counts for ${journey.example}, if the settings you gave put that in place.` : `First check that the settings you gave put that in place: if they do not, change those and not the app. Otherwise make the screen do what the plan says.`}` : `This run is of one journey, so it counts for nothing: the app is installed only once a run of every journey passes (\`evaluator: true\` with no \`example\`). The steps are the evaluator's own, written from the plan: change the screen to answer them, not the plan, and nothing here is a step to copy into a trial of your own.`,
  ].join('\n')
}

/** What a person does on the screen for one example, and what the screen must then show. */
export interface Journey {
  /** The acceptance example it shows; the held-out one names the first of the two it joins. */
  example: string
  steps: ScreenStep[]
  /** Held out: its steps are never shown to the builder, only that it failed. */
  held?: boolean
  /** What must be in place before the app is opened, for an example that does not start where the others do. It is run by itself, with the settings that give it that (`example`), and such a run counts for its example. */
  setup?: string
  /** Its `setup` is the host's (ALONE): it starts where the others do, and the recording of their run could not answer it. */
  alone?: boolean
  /** The held-out journey: the examples it does in one run. */
  joins?: string[]
  /** Set aside: it failed twice for a reason of its own (checkFault), so no run counts it. Why, in words. */
  aside?: string
}

/** What a journey the recording could not answer starts from, once it is run by itself. */
export const ALONE = 'the data the other examples start from, on a fresh stand-in that no earlier run has changed'

/** The evaluator's checks for one app, as they are kept. */
export interface Written {
  /** The plan they were written for (planKey): they are written again when what it says changes. */
  plan: string
  journeys: Journey[]
  /** What the model found the plan leaves unsaid, for the user to settle before they agree. */
  questions?: string[]
  /** The examples the plan gives no value to type or to expect for, a journey written for one on a second asking or not. */
  unclear?: Unclear[]
}

/** An example the panel shows, and the value the plan must give before a journey can be written for it. */
export interface Unclear { example: string; needs: string }

/** Each confirmation consumes a distinct approval and changes its account. The recording
 * of one refund cannot authorize a second one or answer a request for another charge.
 */
export function isolateRefunds(written: Written): Written {
  const confirms = (j: Journey) => j.steps.some(s => s.action === 'click' && s.text === 'Confirm refund')
  const shared = written.journeys.filter(j => !j.held && !j.aside && !j.setup)
  const writes = shared.filter(confirms)
  if (!written.journeys.some(confirms)) return written
  // Keep a shared journey when every example confirms a refund.
  const first = writes.length === shared.length ? writes[0] : undefined
  const journeys = written.journeys.map(j => {
    if (j.aside || j.setup || !confirms(j)) return j
    if (j.held) return { ...j, aside: 'a separate approval and a fresh account are needed for this combined check' }
    if (j === first) return j
    return { ...j, setup: 'a fresh, isolated Stripe simulator with this charge still refundable and the response specified in the example' }
  })
  return { ...written, journeys }
}

const evaluatorRoot = (env: NodeJS.ProcessEnv = process.env) => join(appsHome(env), 'evaluator')
export const evaluatorDir = (session: string, bundle: string, env: NodeJS.ProcessEnv = process.env) => join(evaluatorRoot(env), session.replace(/[^\w.-]/g, '_'), bundle.replace(/[^\w.-]/g, '_'))

const SYSTEM = `You write the checks for an app that another agent will build. An app is a plugin with a screen the user opens from the Harness's Apps page: a panel with fields and buttons. You are shown what the user agreed to: what the app is for, and the examples it must do. You never see the app's code, and its builder never sees what you write.

Write what a person does on that screen and what it must then show.

The app is already open when a journey starts: the host opens it from its tile. Never write a step that opens the app, goes to the Apps page or clicks the app's own name. Only {"action": "reopen"} leaves the app and opens it again.

1. One journey for each example: the steps a person takes, in order, ending with the text that must be on the screen once they are done.

   A step is one of:
     {"action": "type", "label": "<the field>", "text": "<what they type>"}
     {"action": "click", "text": "<the button's words>"}
     {"action": "upload", "label": "<the file field>", "file": "<the sample file's path>"}
     {"action": "reopen"}
     {"action": "expect", "text": "<text that must be on the screen>"}
     {"action": "gone", "text": "<text the step before it must have taken off the screen>"}
   For a repeated button or status in a list, use "row" on the click or expect with the visible identifier from the example. Use the same identifier when checking the result.

   Name a field by the label the plan gives it and a button by the words the plan gives it. Use only labels, button words and wording the plan states: never invent a field, a button or a message, and never use a CSS selector. If an example needs something the plan does not name, leave that journey out and say so in "questions", naming the example's id there. When what it lacks is a value (what to type, the row to use, the count or name then shown), name the example in "unclear" too, with the value it needs.

   A "type" replaces what the field held, as a person who selects a filled field and types over it; with "" as its "text" it clears the field, which is how a journey takes a filter off again.

   To choose from a list (a dropdown), use "type" with the list's label and the option's words as "text". To tick a box, "click" its label. To give a file, use "upload" with the path of a sample file the plan names (such as test/sample.png). For a single selection of several files, give "file" as an ordered array of the paths named in the example or its sent values: never type a file's name into a field, and when the plan names no sample file for an example that needs one, leave that journey out and say so in "questions".

   Where an example is about a list (rows, files, messages), expect one of its items too, by the text that tells it from the others, such as its title or number: a count alone also passes a screen that lists nothing. When the plan names no item that example shows, write its journey without one and name the example in "unclear" as well, with "one item the list then shows".

   An example about what the app shows as soon as it is opened needs no click or typing: its journey is the "expect" steps alone.

   Every step happens inside the app's own panel. Some examples are not about that panel at all: one where the user asks the agent in the chat, and the agent answers through a tool, is shown by the chat and not by a field of the app. Write no journey for such an example; name its id in "questions" and say the example is not one the panel shows. The journeys run against one and the same account with the same data in it, so write most of them for the starting point most examples share. An example that starts from another one (exactly one item where the rest have twelve, or none; a wrong, missing or refused key; a service that is down or slow) gets a journey too, with "setup": what must be in place before the app is opened, in one sentence, from what the plan says of that example ("the space holds exactly one page", "the service refuses the token"). The host runs it apart, on that starting point, so its steps begin with the app open there and are often "expect" steps alone. Give "setup" only to an example that cannot start where the rest do, and never to all of them. Where no journey could show an example even so (nothing of it is seen on the panel), write none, name its id in "questions" with the reason, and name it in "outside" too. Never type into a field the panel does not have, the chat's own box least of all. One example may be left to a question for any other reason and no more: write a journey for every other one, from what the plan does say.

   After each thing a person does, at least one of the "expect" steps that follow it must name something only that step put on the screen: a value the app worked out, or the result it added. The others may name what is still there, such as a row that stayed after a filter. Never the words of the button they pressed, and never the text still standing in the field the user typed it into. Where a step only takes something away (a Cancel that closes a preview, a Delete), follow it with a "gone" that names text only the part that goes was showing, such as a label of the preview, and nothing else on the screen; then an "expect" of something still there, since a screen that went blank has lost that text too. That "gone" is what the step changed. The screen refuses a step whose expects show nothing it changed, so after a step that leaves a value as it was (a refresh that finds the same count), expect something else the plan says that step shows, or leave that step out.

   An example about what is still there once the app is closed and opened again is one journey with no "setup": nothing is saved when a journey starts, so do what makes the app save it, expect it, then give the step {"action": "reopen"}, and expect it again. Leave "within" out of the expects after a "reopen": what was saved shows at once.

   Never expect the wording of a text a model writes (a summary, a reply, a description it makes), even where the plan quotes one: it is another each time, and an app passes such a check only on a canned answer. Expect what the app itself decides: the item's title, a count, a status such as "20 of 20 summarised".

   An "expect" waits 10 seconds for its text. Where the plan says the result takes longer (a model writes it, a service is called), add "within": the seconds to wait, up to 180.

2. One more journey, marked "held": true, that does what two of the examples do in one run, one after the other. It adds nothing the examples do not already ask for. Its builder never sees it, so it tells an app that works from one that was fitted to the other journeys: a screen that loses the first example's result when the second is done fails it.

   End it on text only the second part puts there. Where the plan names something that counts or adds up what is on the screen, and the second part changes that value, expect the new value: it is new text, and it is wrong unless the first part's result is still there. The expects after the second part's last step may also name the first part's result, still shown, but at least one must name what only the second part put there: never only a value the second part leaves as it was, which is what an example that is refused does. Where the second part is refused, expect the words the plan says it answers with and nothing else. Join two examples whose second part changes what the screen shows; never two that end on the same text. Where one of the two changes something in a service (adds, sends, uploads), make it the second, and join two that both do only when no other pair is left: this journey is answered from what the service said to each example on its own, so what it would say after the first one's change is not known. Do not go back to an earlier view between the two. It may join an example you left to a question for want of text to expect, as the first of the two, and never one named in "outside" or one with a "setup". When fewer than two examples have a journey of their own and you can join no two, leave it out. The screen refuses a step whose expects show nothing it changed, and the steps after it never run, so one such step fails the journey however good the app is.

Answer with one JSON object and nothing else:
{"journeys": [{"example": "<the example's id>", "steps": [...]}, {"example": "<the id of one that starts elsewhere>", "setup": "<what must be in place first>", "steps": [...]}, {"example": "<the first of the two>", "held": true, "joins": ["<id>", "<id>"], "steps": [...]}], "questions": ["<anything the plan leaves unsaid>"], "outside": ["<the id of an example nothing on the panel shows>"], "unclear": [{"example": "<the id of an example left out for want of a value, or about a list with no item named>", "needs": "<the value the plan must give>"}]}`

/** One failed read, one user action, and a distinct result after the action. */
export function showsRetry(steps: readonly ScreenStep[], retry: NonNullable<Plan['examples'][number]['retry']>): boolean {
  const clicks = steps.filter(s => s.action === 'click' && s.text === retry.button)
  if (clicks.length !== 1) return false
  const index = steps.indexOf(clicks[0]!)
  return steps.slice(0, index).some(s => s.action === 'expect' && s.text === retry.failure)
    && steps.slice(index + 1).some(s => s.action === 'expect' && s.text === retry.recovery)
}

/** Match the service address as configured, including a path prefix on a shared stand-in. */
export function retryService(setting: string, settings: readonly (Record<string, unknown> | undefined)[]) {
  const addresses = settings.flatMap(values => Object.entries(values ?? {}).flatMap(([name, address]) => {
    if (typeof address !== 'string' || !URL.canParse(address)) return []
    const url = new URL(address)
    return [{ name, origin: url.origin, path: url.pathname.replace(/\/+$/, '') }]
  }))
  if (!addresses.some(a => a.name === setting)) return undefined
  // A more specific endpoint on the same server takes precedence over the root address.
  addresses.sort((a, b) => b.path.length - a.path.length)
  return (read: { origin: string; url: string }) => {
    const path = read.url.split('?')[0]!
    const target = addresses.find(t => t.origin === read.origin && (path === t.path || path.startsWith(t.path + '/')))
    return target?.name === setting
  }
}

/** Bind a visible retry to the read that failed, across the actual browser click. */
export function retryEvidence<T extends { origin: string; method: string; url: string; status: number }>(retry: NonNullable<Plan['examples'][number]['retry']>, requests: readonly T[]) {
  const start = requests.length
  let failureAt = -1
  let clickedAt = -1
  let recoveryAt = -1
  const failure = () => requests.slice(start, failureAt).findLast(r => r.method === 'GET' && r.status >= 400)
  return {
    failure,
    beforeStep(step: ScreenStep) {
      if (step.action === 'click' && step.text === retry.button) clickedAt = requests.length
    },
    afterStep(step: ScreenStep) {
      if (step.action === 'expect' && step.text === retry.failure) failureAt = requests.length
      if (step.action === 'expect' && step.text === retry.recovery && clickedAt >= 0) recoveryAt = requests.length
    },
    passed() {
      if (failureAt < start || clickedAt < failureAt || recoveryAt <= clickedAt) return false
      const failed = failure()
      if (!failed) return false
      const sameRead = (r: typeof failed) => r.method === 'GET' && r.origin === failed.origin && r.url === failed.url
      if (requests.slice(start, clickedAt).filter(sameRead).length !== 1) return false
      const retried = requests.slice(clickedAt, recoveryAt).filter(sameRead)
      return retried.length === 1 && retried[0]!.status >= 200 && retried[0]!.status < 300
    },
  }
}

/** What the evaluator's model is shown: one app of the agreed plan, its screen and its examples. */
export function evaluatorPrompt(bundle: PlanBundle, plan: Pick<Plan, 'summary' | 'examples'>): { system: string; user: string } {
  const screen = bundle.screen
  const user = [
    `The app: ${bundle.name}`,
    ...(plan.summary ? [`What is being built: ${plan.summary}`] : []),
    // The screen the user agreed to: the only controls a journey may work, and the only wording it may
    // expect of the screen's own. Without it a journey has to guess at a control, and a guess fails
    // every app however good it is.
    ...(screen ? ['', 'The screen the user agreed to. These are the only controls it has, and a journey may name no other:',
      ...screen.controls.map(c => `- ${c.label}: ${c.kind === 'field' ? 'a field, worked with "type"' : c.kind === 'list' ? `a list, worked with "type" and one of its options as the text: ${(c.options ?? []).join(', ')}` : c.kind === 'checkbox' ? 'a box, ticked with "click" on its label' : c.kind === 'file' ? (c.multiple ? 'a file field that takes several files: use an ordered array in one "upload" for a single selection, or separate "upload" steps to add files one by one' : 'a file field, worked with "upload"') : 'a button, pressed with "click" on its words'}`),
      ...(screen.shows.length ? [`The wording the screen itself puts on the page: ${screen.shows.join('; ')}. An "expect" names one of these, or a value the plan says the screen works out.`] : [])] : []),
    ...(bundle.protectedWrites?.length ? ['Give each example that presses "Confirm refund" a setup with its own fresh test account and the response the example requires. Keep the shared journeys and any held-out check to reading, previewing and cancelling. Never join two confirmations.'] : []),
    '', 'The examples the user agreed to:',
    ...plan.examples.map(e => `- ${e.id}: given ${e.input}, expect ${e.expect}${e.retry ? ` (expect "${e.retry.failure}", click "${e.retry.button}" once, then expect "${e.retry.recovery}" in this journey. Use a stand-in that fails once.)` : ''}${e.from ? ` (the user asked: "${e.from}")` : ''}${e.sent?.length ? ` (the service must receive, word for word: ${e.sent.map(v => `"${v}"`).join(', ')}; the host checks that, so do what sends it and type these values where the user is the one who gives them)` : ''}`),
  ].join('\n')
  return { system: SYSTEM, user }
}

/**
 * Why a step cannot be used against the screen the user agreed to, or undefined: it names a control
 * the screen does not have, or works one in a way its kind is not worked (typing into a button,
 * clicking a field, typing a file's name into a file field), or chooses an option a list does not
 * offer. Without a contract nothing here applies: the plan's words are all there is to hold it to.
 */
function contractProblem(step: ScreenStep, screen: ScreenContract | undefined): string | undefined {
  if (!screen || !screen.controls.length) return undefined
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const find = (v: string) => screen.controls.find(c => same(c.label, v))
  const kinds = (ks: ControlKind[]) => screen.controls.filter(c => ks.includes(c.kind)).map(c => `"${c.label}"`).join(', ') || 'none'
  if (step.action === 'type' || step.action === 'upload') {
    const label = step.label ?? ''
    const control = find(label)
    if (!control) return `the screen has no control labelled "${label}". It has ${screen.controls.map(c => `"${c.label}" (${c.kind})`).join(', ')}`
    if (step.action === 'upload' && filesOf(step).length > 1 && control.kind === 'file' && !control.multiple) return `"${label}" allows one file at a time`
    if (step.action === 'upload' && control.kind !== 'file') return `"${label}" is a ${control.kind}, not a file field: upload to one of ${kinds(['file'])}`
    if (step.action === 'type' && control.kind !== 'field' && control.kind !== 'list') return `"${label}" is a ${control.kind}: ${control.kind === 'file' ? 'give a file with an "upload" step' : control.kind === 'checkbox' ? 'tick it with a "click" on its label' : 'press it with a "click" on its words'}`
    if (step.action === 'type' && control.kind === 'list' && (control.options ?? []).length && !(control.options ?? []).some(o => same(o, step.text ?? ''))) return `the list "${label}" does not offer "${step.text}": it offers ${(control.options ?? []).map(o => `"${o}"`).join(', ')}`
  }
  if (step.action === 'click') {
    const words = step.text ?? step.label ?? ''
    const control = find(words)
    if (!control) return `the screen has no button or box whose words are "${words}". Its buttons and boxes are ${kinds(['button', 'checkbox'])}`
    if (control.kind !== 'button' && control.kind !== 'checkbox') return `"${words}" is a ${control.kind}, not something to press: ${control.kind === 'file' ? 'give a file with an "upload" step' : 'type into it with a "type" step'}`
  }
  return undefined
}

/**
 * What journeys are written from, as a key: the plan's summary, its examples (with the words of the
 * request each quotes, which the evaluator is shown and whose quoted values it may expect, and what the
 * service must receive) and the screen contract (whether a file control takes several files included). A plan recorded again with
 * the same words has the same key, so its journeys and a passing run of them stand; a change to any
 * of it gives another, and the journeys are written again. A field a plan leaves out adds nothing.
 */
export const planKey = (plan: Pick<Plan, 'summary' | 'examples'>, screen?: ScreenContract): string =>
  createHash('sha256').update(JSON.stringify([plan.summary ?? '', plan.examples.map(e => [e.id, e.input, e.expect, ...(e.owner ? [{ owner: e.owner }] : []), ...(e.retry ? [e.retry] : []), ...(e.from ? [e.from] : []), ...(e.sent?.length ? [{ sent: e.sent }] : [])]), screen ? [screen.controls.map(c => [c.label, c.kind, c.options ?? [], ...(c.multiple ? [true] : [])]), screen.shows] : null])).digest('hex').slice(0, 16)

/** Whether an evaluator run was of the plan as it says now. A run noted before runs named their plan counts. */
export const evaluatedPlan = (t: { evaluator?: { plan?: string } }, plan: Pick<Plan, 'summary' | 'examples'> | undefined, screen?: ScreenContract): boolean =>
  !plan || (!t.evaluator?.plan && !plan.examples.some(e => e.owner)) || t.evaluator?.plan === planKey(plan, screen)

/** Everything the plan says, as one text: a journey may name nothing else. The screen contract is part of it. */
export const planWords = (plan: Pick<Plan, 'summary' | 'examples'>, screen?: ScreenContract): string =>
  [plan.summary ?? '', ...plan.examples.map(e => [e.input, e.expect, ...(e.sent ?? []).filter(v => v.startsWith('file: '))].join(' ')), ...(screen ? [...screen.controls.flatMap(c => [c.label, ...(c.options ?? [])]), ...screen.shows] : [])].join(' ').toLowerCase()

/** The wording a screen puts on the page as the plan gives it: what it shows, its controls' labels and options. */
const screenWording = (screen: ScreenContract): string =>
  [...screen.shows, ...screen.controls.flatMap(c => [c.label, ...(c.options ?? [])])].join('\n').toLowerCase().replace(/[ \t]+/g, ' ')

/** Expected text of this many words or more is a sentence: it must be the screen's own wording, as the plan gives it. */
const SENTENCE_WORDS = 6

/**
 * An "expect" or "gone" step that describes the screen rather than quoting it, or undefined: a sentence that is
 * not the wording the plan says the screen shows. The plan's examples say what a result is in words of
 * their own ("the image appears with 2048x2048 under it"), and every word of such a sentence is the
 * plan's, so grounding alone lets it through; no screen prints it, so the step would wait out its time.
 * Text an example quotes is not such a sentence: it is a value the screen shows (a post's title, a
 * line of the data), given word for word, so a journey may expect it whatever its length.
 */
export function describesScreen(step: ScreenStep, screen?: ScreenContract, quoted: readonly string[] = []): string | undefined {
  if (!isCheck(step) || !screen || !step.text) return undefined
  const text = step.text.toLowerCase().replace(/\s+/g, ' ').trim()
  if (text.split(' ').length < SENTENCE_WORDS) return undefined
  const bare = text.replace(/[.!]+$/, '')
  if (quoted.some(q => q.toLowerCase().replace(/\s+/g, ' ').trim().includes(bare))) return undefined
  return screenWording(screen).includes(bare) ? undefined : step.text
}

/**
 * The steps without each "expect" that describes the screen, where another "expect" checks the same
 * moment: one the same action led to, with no action between them. Long data an example gives without
 * quotes reads as such a sentence, and asked again the evaluator writes it again. A step that is the
 * only check of its moment stays, and the answer is refused for it.
 */
export function withoutDescriptions(steps: readonly ScreenStep[], describes: (step: ScreenStep) => boolean): ScreenStep[] {
  const checked = (from: number, by: number): boolean => {
    for (let i = from + by; steps[i] && isCheck(steps[i]!); i += by) if (!describes(steps[i]!)) return true
    return false
  }
  return steps.filter((s, i) => s.action === 'gone' || !describes(s) || !(checked(i, -1) || checked(i, 1)))
}

/** The spans the plan's examples put in quotes ("…", '…', “…”, ‘…’): values given word for word. An apostrophe inside a word opens none. */
export const quotedSpans = (plan: Pick<Plan, 'examples'>): string[] =>
  plan.examples.flatMap(e => [e.input, e.expect, e.from ?? ''].flatMap(t => [...t.matchAll(/"([^"\n]+)"|“([^”\n]+)”|‘([^’\n]+)’|(?<![\p{L}\p{N}])'([^'\n]+)'(?![\p{L}\p{N}])/gu)].map(m => (m[1] ?? m[2] ?? m[3] ?? m[4]).trim()))).filter(Boolean)

/** Why a retry's texts could not be looked for on the screen: a description of the result is never shown word for word. */
export function unquotedRetry(example: Plan['examples'][number]): string | undefined {
  if (!example.retry) return undefined
  const { failure, recovery } = example.retry
  const said = quotedSpans({ examples: [{ ...example, input: '', from: '' }] })
  const prose = Object.entries({ failure, recovery }).find(([, text]) => !said.includes(text.trim()))
  return prose && `${example.id}: retry.${prose[0]} is looked for on the screen word for word, and \`expect\` does not quote it: ${JSON.stringify(prose[1].slice(0, 120))}. Give only the words the screen shows, such as a count or an error's wording, and quote the same words in \`expect\`.`
}

/**
 * Why a check could not expect a message an example gives, or undefined: the example says the screen shows a
 * sentence without quoting it, and the screen's `shows` has no such wording, so it reads as a description
 * (describesScreen). One with a comma or a joining word is left alone: that is a description.
 */
export function unlistedWording(example: Plan['examples'][number], screen: ScreenContract): string | undefined {
  for (const m of example.expect.matchAll(/\b(?:shows?|says?|reads?|displays?)(?: the (?:message|words|text))?:? +(\p{Lu}[^"“”‘\n.!?:;,]*)(?:[.!?]|$)/gu)) {
    const text = m[1]!.trim()
    if (text.split(/\s+/).length < SENTENCE_WORDS || /\b(?:and|with|while|but|for|in place of)\b/i.test(text)) continue
    if (!screenWording(screen).includes(text.toLowerCase().replace(/\s+/g, ' '))) return text
  }
  return undefined
}

/** An example about a list, in the words plans use for one. */
const LISTS = /\b(?:rows?|lists?|listed|table)\b/i

/** Whether the checks of these journeys find only wording the screen always has: what its `shows` lists, whatever the number in it. A `row` names an item, and so does a name that ends in a number ("Part 101"). */
const namesNoItem = (journeys: readonly Journey[], screen: ScreenContract): boolean => {
  const plain = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').replace(/\d+/g, '0').trim()
  const wording = plain(screenWording(screen))
  return journeys.length > 0 && journeys.every(j => j.steps.every(s => !isCheck(s) || (!s.row && !/\p{L}.*\d$/u.test(s.text ?? '') && wording.includes(plain(s.text ?? '')))))
}

/** The words of a step that must come from the plan: a label, a button's words, the text expected. */
const grounds = (s: ScreenStep): string[] => (s.action === 'type' ? [s.label ?? ''] : s.action === 'upload' ? [s.label ?? '', ...filesOf(s)] : [s.label ?? '', s.text ?? '']).filter(Boolean)

/**
 * Is every word of this step in the plan? A value the user types is theirs to choose, so typing is
 * held only to the field's label; everything else must be named by the plan the user agreed to.
 */
export function ungrounded(step: ScreenStep, words: string): string[] {
  return grounds(step).filter(v => !words.includes(v.trim().toLowerCase()))
}

const ACTIONS = new Set(['type', 'click', 'upload', 'reopen', 'expect', 'gone'])
const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
function uploadFiles(value: unknown): string | string[] | undefined {
  if (Array.isArray(value)) {
    const files = value.map(str)
    return files.length && files.every(Boolean) ? files : undefined
  }
  return str(value) || undefined
}
const letters = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '')
/** What is missing from a step as the model wrote it, or undefined. */
const shortStep = (s: Record<string, unknown>): boolean => {
  const a = str(s?.action)
  // A "type" of no text clears the field, which a journey needs to take a filter off again: the
  // field is still named, and the screen selects what it holds and deletes it (screen.ts).
  return ACTIONS.has(a) && (a === 'type' ? !(str(s?.label) && typeof s?.text === 'string') : a === 'click' ? !(str(s?.text) || str(s?.label)) : a === 'upload' ? !(str(s?.label) && uploadFiles(s?.file)) : isCheck({ action: a }) && !str(s?.text))
}
const SHORT = 'is missing its parts: a "type" needs "label" (the field) and "text" (what is typed, "" to clear the field), a "click" needs the button\'s "text", an "upload" needs "label" (the file field) and "file" (one sample path or a list of sample paths), an "expect" needs the "text" that must be on the screen, a "gone" needs the "text" that must no longer be'
const stepsOf = (raw: unknown): ScreenStep[] => (Array.isArray(raw) ? raw as Record<string, unknown>[] : []).map(s => {
  const within = Number(s?.within)
  const file = str(s?.action) === 'upload' ? uploadFiles(s.file) : undefined
  return {
    action: str(s?.action) as ScreenStep['action'],
    ...(str(s?.label) ? { label: str(s.label) } : {}),
    ...(str(s?.row) ? { row: str(s.row) } : {}),
    // A "type" keeps its text even when it is empty: that is the step that clears the field.
    ...(str(s?.text) || (str(s?.action) === 'type' && typeof s?.text === 'string') ? { text: str(s.text) } : {}),
    ...(file ? { file } : {}),
    ...(isCheck({ action: str(s?.action) }) && within >= 1 && within <= 180 ? { within: Math.round(within) } : {}),
  }
}).filter(s => ACTIONS.has(s.action))

/**
 * Why one journey's steps cannot be used, apart from what the plan says, or undefined: they must
 * be a screen trial of an app already open (screen.ts, stepsProblem), and must not open the app
 * themselves, which the host has done by then.
 */
export function journeyProblem(steps: readonly ScreenStep[], app?: string): string | undefined {
  const opens = app ? steps.find(s => s.action === 'click' && s.text && (letters(s.text).includes(letters(app)) || /^open\b/i.test(s.text))) : undefined
  if (opens) return `a step clicks "${opens.text}" to open the app. The app is already open when a journey starts: leave that step out`
  if (/\.(png|jpe?g|gif|webp|pdf|wav|mp3|mp4|csv|txt|json)\b/i.test(steps.filter(s => s.action === 'type').map(s => s.text ?? '').join(' ')) && steps.some(s => s.action === 'type' && /\b(file|image|photo|upload|attach|document|recording)s?\b/i.test(s.label ?? ''))) return 'a step types a file\'s name into a field. A file is given with an "upload" step that names a sample file the plan names; when the plan names none, leave that journey out and say so in "questions"'
  return stepsProblem(steps, { opened: true })
}

/**
 * The evaluator's answer, checked; `problem` says why it cannot be used. `app` is the app's name, which no step may click.
 * `unseen`, with a problem, is the evaluator's reasons when it wrote no journey at all and gave one for every
 * example: nothing in the plan is seen on the app's screen, which only a change to the plan answers.
 */
export function parseWritten(text: string, plan: Pick<Plan, 'summary' | 'examples'>, app?: string, screen?: ScreenContract): { written: Written; questions: string[] } | { problem: string; unseen?: string[]; unclear?: Unclear[] } {
  const body = text.match(/\{[\s\S]*\}/)?.[0]
  let v: Record<string, unknown>
  try { v = JSON.parse(body ?? '') as Record<string, unknown> } catch { return { problem: 'its answer was not one JSON object' } }
  const ids = new Set(plan.examples.map(e => e.id))
  const words = planWords(plan, screen)
  // A step missing its parts cannot run, and dropping it would leave a journey that asks for less
  // than the example does, so the evaluator is asked again instead.
  const raw = (Array.isArray(v.journeys) ? v.journeys as Record<string, unknown>[] : []).flatMap(j => (Array.isArray(j?.steps) ? j.steps as Record<string, unknown>[] : []))
  const short = raw.find(shortStep)
  // The step is quoted as the model wrote it: the rule alone names no step, and an answer asked
  // again against the rule alone came back the same four times over.
  if (short) return { problem: `this step of its answer ${SHORT}: ${JSON.stringify(short)}` }
  const all: Journey[] = (Array.isArray(v.journeys) ? v.journeys as Record<string, unknown>[] : []).map(j => ({
    example: str(j?.example),
    steps: stepsOf(j?.steps),
    ...(j?.held === true ? { held: true } : str(j?.setup) ? { setup: str(j?.setup).slice(0, 300) } : {}),
    ...(Array.isArray(j?.joins) ? { joins: (j.joins as unknown[]).map(str).filter(x => ids.has(x)) } : {}),
  })).filter(j => ids.has(j.example) && j.steps.length)
  // A journey proves nothing unless it ends in what the screen must then show.
  const ends = all.filter(j => j.steps.at(-1)!.action === 'expect')
  const shown = ends.filter(j => !j.held)
  for (const example of plan.examples) {
    if (!example.retry) continue
    const journey = shown.find(j => j.example === example.id)
    if (!journey || !showsRetry(journey.steps, example.retry)) return { problem: `${example.id} needs one journey that expects "${example.retry.failure}", clicks "${example.retry.button}" once and expects "${example.retry.recovery}" afterward.` }
  }
  const questions = (Array.isArray(v.questions) ? v.questions as unknown[] : []).map(str).filter(Boolean).slice(0, 5)
  // An example the panel does not show (the user asking the agent in the chat) gets no journey, but
  // only when a question names it: then the builder is told to put it to the user, rather than the
  // example being quietly dropped. Such an example is still owed, and the builder's own task trial shows it.
  // It may let one go that way and no more: a gate the evaluator can empty by asking is no gate.
  const asked = (id: string) => questions.some(q => q.includes(id))
  const uncovered = [...ids].filter(id => !shown.some(j => j.example === id))
  const missing = uncovered.filter(id => !asked(id))
  const away = new Set((Array.isArray(v.outside) ? v.outside as unknown[] : []).map(str))
  const vague = (Array.isArray(v.unclear) ? v.unclear as Record<string, unknown>[] : []).map(u => ({ example: str(u?.example), needs: str(u?.needs).slice(0, 300) })).filter(u => ids.has(u.example) && !away.has(u.example) && u.needs && (uncovered.includes(u.example) || (screen !== undefined && namesNoItem(shown.filter(j => j.example === u.example), screen))))
  // One with a journey counts too when the journey finds only such wording as a count: a list that shows no row passes it.
  // The evaluator does not always say so, and where a journey only opens the app and looks, its steps and the example settle it.
  for (const e of plan.examples) {
    const own = shown.filter(j => j.example === e.id)
    if (screen && LISTS.test(e.expect) && !vague.some(u => u.example === e.id) && own.every(j => !j.setup && j.steps.every(isCheck)) && namesNoItem(own, screen)) vague.push({ example: e.id, needs: 'one item the list then shows' })
  }
  const unclear = vague.length ? { unclear: vague } : {}
  const reasons = (Array.isArray(v.questions) ? v.questions as unknown[] : []).map(str).filter(Boolean)
  const unseen = !raw.length && ids.size > 0 && [...ids].every(id => reasons.some(q => new RegExp(`\\b${id}\\b`).test(q))) ? reasons : undefined
  if (!shown.length || missing.length) return { ...(unseen ? { unseen } : {}), ...unclear, problem: `it wrote no usable journey for ${missing.length ? `example ${missing.join(', ')}` : 'any example'} (each needs an "expect" last; an example the panel does not show needs its id in "questions")` }
  // An example whose setup lies outside the panel is let go however many the plan holds, so long as
  // a question names it too. A plan may put two behind settings the panel cannot reach — a key the
  // service refuses and a second spreadsheet — and one allowance between them forces a journey for
  // the other that cannot pass whatever the app does: it asks for a refused key beside a working
  // one. The allowance of one stays for every other reason, and the held-out journey still needs
  // two examples of its own to join, so asking cannot empty the gate.
  const outside = new Set((Array.isArray(v.outside) ? v.outside as unknown[] : []).map(str).filter(id => ids.has(id) && asked(id)))
  const chosen = uncovered.filter(id => !outside.has(id))
  if (chosen.length > 1) return { ...unclear, problem: `it wrote no journey for examples ${chosen.join(', ')}. Only one example may be left to a question, unless the panel cannot reach its setup and "outside" names it as well; write a journey for the rest` }
  // The held-out journey may join the one example left to a question: its steps can be done on the
  // panel though the plan gives no text to end a journey of its own on. It never joins one whose setup
  // the panel cannot reach. With one example alone to do on the panel there may be no two to join, so
  // it is asked for only when two have journeys of their own; its failure stops no install either way.
  const covered = new Set(shown.filter(j => !j.setup).map(j => j.example))
  // The install needs a run of the journeys that share a starting point: with every one set apart there would be none to run.
  if (!covered.size) return { problem: 'every journey has a "setup". The examples most of them start from is the shared starting point: leave "setup" out of those' }
  const joinable = new Set([...covered, ...chosen])
  const joined = (j: Journey) => new Set((j.joins ?? []).filter(id => joinable.has(id))).size >= 2
  const held = ends.find(j => j.held && joined(j))
  if (!held && covered.size >= 2) {
    const wrote = all.find(j => j.held)
    const may = `The examples it may join: ${[...joinable].join(', ')}`
    return { problem: !wrote ? `it wrote no held-out journey (one more, "held": true, that does what two examples do in one run, naming them in "joins"). ${may}`
      : joined(wrote) ? 'its held-out journey does not end in an "expect"'
      : `its held-out journey joins ${(wrote.joins ?? []).join(', ') || 'no example'}, and must join two different examples that can be done on the panel. ${may}` }
  }
  const journeys = [...shown, ...(held ? [held] : [])]
  // Groundedness: the checks may hold the app to the plan the user agreed to, and to nothing else.
  const loose = journeys.flatMap(j => j.steps.flatMap(s => ungrounded(s, words).map(w => `"${w}"`)))
  if (loose.length) return { problem: `its steps name ${[...new Set(loose)].join(', ')}, which the plan does not say. A check may hold the app only to what the user agreed to` }
  const quoted = quotedSpans(plan)
  for (const j of journeys) {
    j.steps = withoutDescriptions(j.steps, s => describesScreen(s, screen, quoted) !== undefined)
    const said = j.steps.map(s => describesScreen(s, screen, quoted)).find(Boolean)
    if (said) return { problem: `the ${j.held ? 'held-out journey' : `journey for ${j.example}`} expects "${said}", which says what the screen does and is not wording it shows. An "expect" names a few words the screen puts on the page: one of the wordings the screen shows, or a value the plan says it works out (a count, a size, a name), never an example's own sentence` }
  }
  // A journey the screen would refuse whatever the app does is found here, not after the app was changed to answer it.
  for (const j of journeys) { const wrong = journeyProblem(j.steps, app); if (wrong) return { problem: `the ${j.held ? 'held-out journey' : `journey for ${j.example}`} cannot run: ${wrong}` } }
  // A step against the screen the user agreed to: a control it does not have, or one worked the wrong way.
  for (const j of journeys) for (const s of j.steps) { const off = contractProblem(s, screen); if (off) return { problem: `the ${j.held ? 'held-out journey' : `journey for ${j.example}`} does not fit the screen the user agreed to: ${off}` } }
  return { written: { plan: planKey(plan, screen), journeys, ...(questions.length ? { questions } : {}), ...unclear }, questions }
}

export async function readWritten(dir: string): Promise<Written | undefined> {
  try { return JSON.parse(await readFile(join(dir, 'journeys.json'), 'utf8')) as Written } catch { return undefined }
}

/** Keep what the model was asked and what it answered, for whoever reads the run back. The first line holds the instructions it was given. */
async function noteAsk(dir: string, system: string, entry: Record<string, unknown>): Promise<void> {
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'asks.jsonl')
  const first = await readFile(file, 'utf8').then(() => false, () => true)
  await appendFile(file, `${first ? `${JSON.stringify({ system })}\n` : ''}${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`).catch(() => undefined)
}

/** Keep the journeys: as the ones in use, and by the plan they were written for. */
export async function saveWritten(dir: string, written: Written): Promise<void> {
  await mkdir(dir, { recursive: true })
  const text = `${JSON.stringify(written, null, 2)}\n`
  await writeFile(join(dir, 'journeys.json'), text)
  await writeFile(join(dir, `journeys-${written.plan}.json`), text).catch(() => undefined)
}

/**
 * The checks for one app of an agreed plan: read when they were written for what the plan says
 * now, else written now (two tries) and kept. `unseen` is given only when both tries say that no
 * example is seen on the app's screen (parseWritten): one try alone is sometimes wrong about it.
 */
export async function ensureWritten(opts: { dir: string; bundle: PlanBundle; plan: Plan; ask: Ask }): Promise<WrittenOrNot> {
  if (!opts.plan.examples.length) return { problem: 'the plan has no example', unseen: [] }
  // One writing at a time for a folder: a trial that comes while the journeys are being written
  // ahead (writeAhead) waits for them, then reads them back if they are for the plan as it is now.
  const key = planKey(opts.plan, opts.bundle.screen)
  for (let running = writing.get(opts.dir); running; running = writing.get(opts.dir)) {
    const done = await running.catch(() => undefined)
    if (done && 'written' in done && done.written.plan === key) return done
    if (writing.get(opts.dir) === running) break
  }
  const job = writeOnce(opts)
  writing.set(opts.dir, job)
  try { return await job } finally { if (writing.get(opts.dir) === job) writing.delete(opts.dir) }
}

type WrittenOrNot = { written: Written; questions?: string[] } | { problem: string; unseen?: string[]; unclear?: Unclear[] }
const writing = new Map<string, Promise<WrittenOrNot>>()

/**
 * Start writing an agreed plan's journeys for one app, for its evaluator trial to find ready.
 * They depend on nothing the build makes, so the model writes them while the builder builds.
 * A failure is left for the trial, which asks again.
 */
export function writeAhead(opts: { dir: string; bundle: PlanBundle; plan: Plan; ask: Ask }): void {
  void ensureWritten(opts).catch(() => undefined)
}

async function writeOnce(opts: { dir: string; bundle: PlanBundle; plan: Plan; ask: Ask }): Promise<WrittenOrNot> {
  const had = await readWritten(opts.dir)
  if (had && had.plan === planKey(opts.plan, opts.bundle.screen)) return { written: had, ...(had.questions?.length ? { questions: had.questions } : {}) }
  const { system, user } = evaluatorPrompt(opts.bundle, opts.plan)
  let problem = ''
  const unseen: (string[] | undefined)[] = []
  // Kept from an answer that could not be used: asked again, the model fills the gap with a check of little worth.
  let unclear: Unclear[] | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    let answer: string
    const asked = attempt ? `${user}\n\nYour last answer could not be used: ${problem}. Answer again with the one JSON object.` : user
    try { answer = await opts.ask(system, asked) } catch (e) { await noteAsk(opts.dir, system, { plan: planKey(opts.plan, opts.bundle.screen), user: asked, failed: (e as Error).message }); return { problem: `the model could not be asked: ${(e as Error).message}` } }
    const parsed = parseWritten(answer, opts.plan, opts.bundle.name, opts.bundle.screen)
    await noteAsk(opts.dir, system, { plan: planKey(opts.plan, opts.bundle.screen), user: asked, answer, ...('problem' in parsed ? { problem: parsed.problem } : {}) })
    if ('problem' in parsed) { problem = parsed.problem; unseen.push(parsed.unseen); unclear = parsed.unclear ?? unclear; continue }
    const written: Written = { ...parsed.written, ...(unclear && !parsed.written.unclear ? { unclear } : {}) }
    await saveWritten(opts.dir, written)
    return { written, ...(parsed.questions.length ? { questions: parsed.questions } : {}) }
  }
  return { problem, ...(unseen.every(Boolean) ? { unseen: unseen.at(-1)! } : {}), ...(unclear ? { unclear } : {}) }
}

/**
 * Whether a journey failed for a reason of its own, which no change to the app answers: the
 * screen's own words for it (screen.ts). Expects after a step that show nothing it changed, or
 * typing into a field that takes a file.
 */
export const checkFault = (f: { detail?: string; why?: string }): string | undefined => stepFault(`${f.detail ?? ''} ${f.why ?? ''}`)

/**
 * One journey written again, after it failed for a reason of its own. The model is shown the plan,
 * the journey it wrote and what was wrong with it. Undefined when it could not be asked or its
 * answer cannot be used: the journey is then set aside.
 */
export async function rewriteJourney(opts: { dir: string; bundle: PlanBundle; plan: Plan; ask: Ask; journey: Journey; step?: string; fault: string }): Promise<Journey | undefined> {
  const { system, user } = evaluatorPrompt(opts.bundle, opts.plan)
  const asked = `${user}\n\nYou wrote this journey${opts.journey.held ? ' (the held-out one)' : ` for ${opts.journey.example}`}:\n${JSON.stringify({ example: opts.journey.example, ...(opts.journey.held ? { held: true, joins: opts.journey.joins } : {}), ...(opts.journey.setup ? { setup: opts.journey.setup } : {}), steps: opts.journey.steps })}\n\nIt failed on a screen for a reason of its own${opts.step ? `, at the step "${opts.step}"` : ''}: ${opts.fault}. Nothing the app's builder can do answers that. Write this one journey again so that every "expect" names text only the step before it puts on the screen, or, where that step only takes something away, a "gone" names what went and an "expect" after it what is still there${opts.journey.held ? '; you may join two other examples' : ''}. Answer with one JSON object: {"journeys": [<the one journey>]}`
  let answer: string
  try { answer = await opts.ask(system, asked) } catch (e) { await noteAsk(opts.dir, system, { plan: planKey(opts.plan, opts.bundle.screen), rewrite: opts.journey.example, user: asked, failed: (e as Error).message }); return undefined }
  const problem = ((): string | Journey => {
    let v: Record<string, unknown>
    try { v = JSON.parse(answer.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown> } catch { return 'its answer was not one JSON object' }
    const j = (Array.isArray(v.journeys) ? v.journeys as Record<string, unknown>[] : [])[0]
    if (!j) return 'it gave no journey'
    if ((Array.isArray(j.steps) ? j.steps as Record<string, unknown>[] : []).some(shortStep)) return `a step ${SHORT}`
    const ids = new Set(opts.plan.examples.map(e => e.id))
    const steps = stepsOf(j.steps)
    if (!steps.length || steps.at(-1)!.action !== 'expect') return 'it does not end in an "expect"'
    const joins = Array.isArray(j.joins) ? (j.joins as unknown[]).map(str).filter(x => ids.has(x)) : opts.journey.joins
    if (opts.journey.held && (joins ?? []).length < 2) return 'the held-out journey must name two examples in "joins"'
    const loose = steps.flatMap(s => ungrounded(s, planWords(opts.plan, opts.bundle.screen)))
    if (loose.length) return `its steps name ${loose.map(w => `"${w}"`).join(', ')}, which the plan does not say`
    const wrong = journeyProblem(steps, opts.bundle.name)
    if (wrong) return wrong
    for (const s of steps) { const off = contractProblem(s, opts.bundle.screen); if (off) return off }
    const retry = opts.plan.examples.find(e => e.id === opts.journey.example)?.retry
    if (!opts.journey.held && retry && !showsRetry(steps, retry)) return 'the rewritten journey dropped the required retry sequence'
    if (JSON.stringify(steps) === JSON.stringify(opts.journey.steps)) return 'it is the same journey'
    return { example: opts.journey.held ? joins![0]! : opts.journey.example, steps, ...(opts.journey.held ? { held: true, joins } : opts.journey.setup ? { setup: opts.journey.setup, ...(opts.journey.alone ? { alone: true } : {}) } : {}) }
  })()
  await noteAsk(opts.dir, system, { plan: planKey(opts.plan, opts.bundle.screen), rewrite: opts.journey.example, user: asked, answer, ...(typeof problem === 'string' ? { problem } : {}) })
  return typeof problem === 'string' ? undefined : problem
}

/** What one journey's trial showed: the steps as the browser did them. */
export interface JourneyRun {
  /** The app did not load, so the journey could not run. */
  unloadable?: boolean
  /** A broken copy sent a request the recording lacks, so the run says nothing of it. */
  unscored?: boolean
  ok: boolean
  steps: { step: string; ok: boolean; detail?: string; note?: string }[]
  /** A picture of the screen as the journey left it. */
  picture?: string
  /** Why it failed apart from a step: the app did not load, the screen could not be opened. */
  why?: string
  /** Whose fault the failure is (blame.ts). */
  blame?: Blame
  /** A shared starting count was disproved or the recording lacked a required request. */
  setupMismatch?: 'count' | 'recording'
}

export interface Failure { example: string; /** The step it stopped at, in words. */ step?: string; detail?: string; why?: string; /** What steps before it that passed could not tell apart (screen.ts). */ notes?: string[]; /** A picture of the screen where it stopped. */ picture?: string; held?: boolean; /** The held-out journey: the examples it joins. */ joins?: string[] }
export interface EvaluatorRun {
  /** The journeys that count: those written, less the ones set aside. */
  journeys: number
  passed: number
  failures: Failure[]
  /** Journeys that failed for a reason of their own, and were written again or set aside: never the app's failures. */
  faults: { example: string; held?: boolean; step?: string; fault: string; outcome: 'rewritten' | 'set aside' | 'disputed' | 'other settings' }[]
  /** The examples whose own journey ran and passed, whatever the run came to. */
  answered: string[]
  /** Some journey could not run because the app did not load. */
  unloadable: boolean
  /** A journey of a broken copy could not be answered from the recording. */
  unscored?: boolean
  /** What the screens showed, in a form two runs can be compared by (mutants.ts). */
  trace: string
  /** The journeys as this run left them: one written again in place of the one that failed of itself, one set aside marked so. Kept when they differ from those given. */
  written: Written
  /** Journeys not run: one that failed last time failed again first (failedBefore). */
  notRun?: number
  setupMismatch?: JourneyRun['setupMismatch']
}

/**
 * Run every journey through `trial`. A journey that fails for a reason of its own (checkFault) is
 * not the app's failure: with `repair`, it is written again once and that one is run; a journey
 * that fails the same way again, or cannot be written again, is set aside. A journey set aside
 * before is not run. One that stops at the step `stoppedBefore` gives for it is set aside as disputed,
 * and one that `passedOtherwise` names, when it fails, as needing other settings than this run's.
 */
export async function runJourneys(written: Written, trial: (journey: Journey) => Promise<JourneyRun>, opts: { /** Stop at the first journey that fails: enough to know the run failed. */ stopAtFailure?: boolean; /** The journeys that failed last time (an example's id, or `held`): run first, and the run stops when one fails again, the rest not run. */ failedBefore?: readonly string[]; /** Where each journey stopped the last time it ran, the app changed since: stopping there again sets it aside. */ stoppedBefore?: Readonly<Record<string, string>>; /** The examples whose journey passed on this folder as it is, with other settings: failing now sets it aside. */ passedOtherwise?: readonly string[]; repair?: (journey: Journey, stopped: { step?: string; fault: string }) => Promise<Journey | undefined> } = {}): Promise<EvaluatorRun> {
  const failures: Failure[] = []
  const faults: EvaluatorRun['faults'] = []
  const answered: string[] = []
  const trace: string[] = []
  let unloadable = false
  let unscored = false
  let counted = 0
  let notRun = 0
  let setupMismatch: JourneyRun['setupMismatch']
  const idOf = (j: Journey) => j.held ? 'held' : j.example
  const before = new Set(opts.failedBefore ?? [])
  // A journey that failed last time is the likeliest to fail again: run first, it tells a still-broken app in its own time.
  const all = written.journeys.map((j, at) => ({ j, at }))
  const order = before.size ? [...all.filter(x => before.has(idOf(x.j))), ...all.filter(x => !before.has(idOf(x.j)))] : all
  // Each journey as the run leaves it, at its place in the order written.
  const kept: Journey[] = [...written.journeys]
  for (const { j: first, at: place } of order) {
    const after = { push: (x: Journey) => { kept[place] = x } }
    // One with a starting point of its own is run by itself (tools.ts), never among those that share one.
    if (first.aside || first.setup) { after.push(first); continue }
    if (opts.stopAtFailure && failures.length) { after.push(first); counted++; continue }
    if (setupMismatch || failures.some(f => !f.held && before.has(f.example))) { after.push(first); notRun++; continue }
    let journey = first
    let r = await trial(journey)
    const faultOf = (x: JourneyRun) => { const stopped = x.steps.find(s => !s.ok); const fault = x.ok ? undefined : checkFault({ ...(stopped?.detail ? { detail: stopped.detail } : {}), ...(x.why ? { why: x.why } : {}) }); return fault ? { ...(stopped ? { step: stopped.step } : {}), fault } : undefined }
    let fault = r.setupMismatch ? undefined : faultOf(r)
    if (fault && opts.repair) {
      const again = await opts.repair(journey, fault).catch(() => undefined)
      if (again) {
        faults.push({ example: first.example, ...(first.held ? { held: true } : {}), ...fault, outcome: 'rewritten' })
        journey = again
        r = await trial(journey)
        fault = faultOf(r)
      }
    }
    if (fault && opts.repair) {
      // Twice for a reason of its own, or no second writing: no run counts it, and its example is owed to a trial of the builder's.
      faults.push({ example: first.example, ...(first.held ? { held: true } : {}), ...fault, outcome: 'set aside' })
      after.push({ ...journey, aside: fault.fault })
      continue
    }
    // The recording says nothing of the app here: the example is owed to a run by itself, and the others go on.
    if (r.setupMismatch === 'recording') {
      after.push(journey.held ? { ...journey, aside: 'the recording of the earlier journeys could not answer it' } : { ...journey, setup: ALONE, alone: true })
      continue
    }
    setupMismatch = r.setupMismatch
    const stop = r.ok || setupMismatch ? undefined : r.steps.find(s => !s.ok)?.step
    const again = stop !== undefined && !journey.held && opts.stoppedBefore?.[idOf(journey)] === stop
    if (again) {
      const why = `it stopped at ${stop} the last two times it ran, with the app changed between them`
      faults.push({ example: first.example, step: stop, fault: why, outcome: 'disputed' })
      after.push({ ...journey, aside: why })
      continue
    }
    if (stop !== undefined && !journey.held && opts.passedOtherwise?.includes(journey.example)) {
      const why = `it passed on this folder as it is with other settings, and stopped at ${stop} with the settings of this run`
      faults.push({ example: first.example, step: stop, fault: why, outcome: 'other settings' })
      after.push({ ...journey, aside: why })
      continue
    }
    after.push(journey)
    counted++
    if (r.ok && !journey.held) answered.push(journey.example)
    if (r.unloadable) unloadable = true
    if (r.unscored) unscored = true
    // In the order written, so that two runs that took the journeys in another order compare.
    trace[place] = (`${journey.example}${journey.held ? ' (held)' : ''}: ${r.steps.map(s => `${s.ok ? '✓' : '✗'} ${s.step}`).join(' | ')}${r.why ? ` | ${r.why}` : ''}`)
    if (r.ok) continue
    const stopped = r.steps.find(s => !s.ok)
    const notes = r.steps.filter(s => s.ok && s.note).map(s => s.note!)
    failures.push({ example: journey.example, ...(notes.length ? { notes } : {}), ...(r.picture ? { picture: r.picture } : {}), ...(stopped ? { step: stopped.step, ...(stopped.detail ? { detail: stopped.detail } : {}) } : {}), ...(r.why ? { why: r.why } : {}), ...(journey.held ? { held: true, ...(journey.joins ? { joins: journey.joins } : {}) } : {}) })
  }
  return { journeys: counted, passed: counted - failures.length, failures, faults, answered, unloadable, trace: trace.filter(Boolean).join('\n'), ...(unscored ? { unscored } : {}), written: { ...written, journeys: kept }, ...(notRun ? { notRun } : {}), ...(setupMismatch ? { setupMismatch } : {}) }
}

/** An evaluator run as a trial's record keeps it: what a later run of the same folder is compared with. */
type PastRun = { fingerprint?: string; with?: { dir: string; fingerprint: string }[]; evaluator?: { plan?: string; stops?: Record<string, string>; answered?: string[]; given?: string; notRun?: number } }

/** The settings a run is given, its connectors' included, as a key: two runs can be told apart by it, and no value is kept. */
export const settingsKey = (own: unknown, others: readonly { dir: string; settings?: unknown }[]): string =>
  createHash('sha256').update(JSON.stringify([own ?? {}, others.map(o => [o.dir, o.settings ?? {}])])).digest('hex').slice(0, 12)

/**
 * What the earlier runs of a folder say of each journey, for the plan as it is now (`runJourneys`):
 * where it stopped the last time it ran, when the folder changed since, and whether it passed on the
 * folder and the connectors as they are now with other settings. A run that stopped early did not run
 * every journey, so each is looked up in the last run that did.
 */
export function pastOf(earlier: readonly PastRun[], now: { plan: string; fingerprint: string; with?: { dir: string; fingerprint: string }[]; given: string }, ids: readonly string[]): { stoppedBefore: Record<string, string>; passedOtherwise: string[] } {
  const runs = [...earlier].reverse().filter(t => t.evaluator?.plan === now.plan)
  const stoppedBefore: Record<string, string> = {}
  for (const id of ids) {
    const last = runs.find(t => t.evaluator!.stops?.[id] !== undefined || t.evaluator!.answered?.includes(id) || !t.evaluator!.notRun)
    const stop = last?.evaluator!.stops?.[id]
    if (stop !== undefined && last!.fingerprint !== now.fingerprint) stoppedBefore[id] = stop
  }
  const beside = JSON.stringify(now.with ?? [])
  const same = runs.filter(t => t.fingerprint === now.fingerprint && JSON.stringify(t.with ?? []) === beside && t.evaluator!.given !== undefined && t.evaluator!.given !== now.given)
  return { stoppedBefore, passedOtherwise: ids.filter(id => same.some(t => t.evaluator!.answered?.includes(id))) }
}

/**
 * The examples a run showed: each with a journey of its own that did not fail; the held-out one's
 * failure is no example's, though it names the first it joins. An example left to a
 * question has no journey, and one whose journey was set aside has none that counts, so no run shows
 * either: it stays owed to a trial of the builder's own.
 */
export const journeyed = (written: Pick<Written, 'journeys'>, run: Pick<EvaluatorRun, 'failures' | 'notRun'> & Partial<Pick<EvaluatorRun, 'answered'>>): string[] =>
  run.notRun ? [...new Set(run.answered ?? [])] : [...new Set(written.journeys.filter(j => !j.held && !j.aside && !j.setup).map(j => j.example))].filter(id => !run.failures.some(f => !f.held && f.example === id))

/**
 * A run passes when every journey that counts ran and passed. The held-out journey's failure is the
 * user's to hear of, not a stop. A run with every journey set aside passes with nothing shown: each
 * example is then owed to a trial of the builder's own, which the install still asks for.
 */
export const evaluatorPassed = (run: Pick<EvaluatorRun, 'journeys' | 'failures' | 'notRun'> & { written?: Pick<Written, 'journeys'> }) =>
  (run.journeys > 0 || Boolean(run.written?.journeys.some(j => j.aside))) && !run.notRun && run.failures.every(f => f.held)

/** The journeys a run of them all leaves out, since each starts from something of its own: what the builder is told to run, and with what in place. */
export function setupsText(journeys: readonly Journey[], shown: ReadonlySet<string> = new Set()): string {
  const own = journeys.filter(j => j.setup && !j.held && !j.aside && !shown.has(j.example))
  return own.length ? `These examples start from something of their own, and each has its check written already. Run each by itself: apps_trial with \`evaluator: true\`, \`example\` naming it, and the \`settings\` (a stand-in's address, a key it refuses) that put this in place. A pass counts for the example, so write no \`screen\` steps for it:\n${own.map(j => `  - ${j.example}: ${j.setup}`).join('\n')}` : ''
}

/** What a failed journey's earlier steps could not tell apart: a fact of the screen, which the builder can act on. */
const beforeIt = (f: Failure) => `${(f.notes ?? []).map(n => `\n  before it: ${n}`).join('')}${f.picture ? `\n  a picture of the screen where it stopped: ${f.picture} (look at it with read_image before you change the app)` : ''}`

/**
 * What the builder is told: the count, and for each failure the step the screen did not answer and
 * what it showed instead. Of the held-out journey, never its steps or the text it expects: the two
 * examples it does in one run, whether it stopped at something to do or at a result, and what the
 * screen showed then. A journey that failed for a reason of its own is said to be that, so the
 * builder does not change an app that was right.
 */
export function evaluatorText(run: EvaluatorRun): string {
  const lines = [`${evaluatorPassed(run) ? 'Evaluator passed' : 'Evaluator FAILED'}: ${run.passed}/${run.journeys} journeys on the app's screen${run.failures.some(f => f.held) && evaluatorPassed(run) ? ', every one that counts' : ''}.`]
  for (const j of run.written?.journeys ?? []) if (j.held && j.aside && !run.faults.some(f => f.held)) {
    lines.push('The held-out check was set aside: ' + j.aside + '. Report this limitation.')
  }
  for (const f of run.failures.filter(f => f.held)) {
    const shown = /Shown instead: ([\s\S]*)$/.exec(f.detail ?? '')?.[1]
    const at = !f.step ? `it could not run: ${f.why ?? 'the screen could not be opened'}`
      : /^expect /.test(f.step) ? `the result of the ${shown === undefined ? 'run' : 'last thing done'} was not shown${shown !== undefined ? `. The screen showed: ${shown}` : ''}`
      : `a field or button the plan names could not be used: ${(f.detail ?? '').replace(/"[^"]*"/g, 'one the plan names')}`
    lines.push(`✗ the held-out journey failed. It does what ${f.joins?.length ? `examples ${f.joins.join(' and ')} do` : 'two of the examples do'} in one run, one after the other, on one open screen. Its steps and the text it expects are not shown. Where it stopped: ${at}. It does not stop the install. Do those examples one after the other yourself, without opening the app again between them, and fix what the screen then shows if you can; if it still fails, say in your report that the check of ${f.joins?.length ? f.joins.join(' and ') : 'two examples'} done one after the other did not pass.${beforeIt(f)}`)
  }
  for (const f of run.failures.filter(f => !f.held)) lines.push(`✗ ${f.example}\n  the screen stopped at: ${f.step ?? f.why ?? 'it could not be opened'}${f.detail ? `\n  ${f.detail}` : ''}${beforeIt(f)}`)
  if (run.unloadable) lines.push('✗ the app did not load, so its screen could not be used.')
  if (run.setupMismatch === 'count') lines.push('The stand-in has the wrong starting data. Select the fixture for this example and run the evaluator again before changing the app.')
  if (run.notRun && run.setupMismatch) lines.push(`– ${run.notRun} remaining ${run.notRun === 1 ? 'journey' : 'journeys'} skipped because they share this starting state.`)
  if (run.notRun && !run.setupMismatch) lines.push(`– ${run.notRun} other journey${run.notRun === 1 ? ' was' : 's were'} not run: the journeys that failed last time ran first, and one failed again. Once the app is changed, the next run tries them first again, then all the others.`)
  for (const f of run.faults.filter(f => f.outcome === 'disputed')) lines.push(`– the journey for ${f.example} was set aside: ${f.fault}. ${f.example} is owed to a trial of your own that names it in \`examples\`. Say in your report that the evaluator's check of ${f.example} never passed, and what the screen showed at that step.`)
  for (const f of run.faults.filter(f => f.outcome === 'other settings')) lines.push(`– the journey for ${f.example} was set aside: ${f.fault}. What it needs is in the settings and not in the app: change nothing in the app for it. ${f.example} is owed to a trial of your own, given the settings it needs, that names it in \`examples\`.`)
  for (const f of run.faults.filter(f => f.outcome === 'set aside')) lines.push(`– ${f.held ? 'the held-out journey' : `the journey for ${f.example}`} was set aside: ${f.fault}. That is the journey's fault, not the app's: change nothing in the app for it.${f.held ? '' : ` ${f.example} is owed to a trial of your own that names it in \`examples\`.`}`)
  if (!run.setupMismatch && run.failures.some(f => !f.held)) lines.push(`to see one of these journeys step by step, as it ran, run this trial again with \`example: "${run.failures.find(f => !f.held)!.example}"\`: that run is of the one journey and counts for nothing, and the held-out journey is never shown.`)
  if (!run.setupMismatch && run.failures.some(f => !f.held)) lines.push('what to do: these journeys were written from the plan the user agreed to, by a model that never saw this bundle. They do what a person does on the screen: type in the fields the plan names, choose from the lists it names, press the buttons it names, and read what the screen then shows. Make the screen do what the plan says, with the labels and the wording it gives. Keep each control the kind the plan says or the user would expect (a list stays a list, a file is chosen and not typed): the journeys work a list and a file field as a person does. Do not fit the screen to the words above, and do not change the plan to get past them: the plan changes only when the user asks.')
  else if (!run.setupMismatch && !evaluatorPassed(run) && !run.notRun) lines.push('No journey could be run that counts, so this run shows nothing about the app. Tell the user that the evaluator could not write a usable check from the plan, and ask whether to reword an example so that it names what the screen newly shows.')
  return lines.join('\n')
}
