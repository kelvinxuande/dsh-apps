# The plan a build is agreed on, and the checklist it is worked through

Read before you record a plan with `apps_plan`; the rest of the playbook is in `SKILL.md`.

## Before the plan

- **A connector to build has a brief** (`service`, `auth`, `limits`, `webhook`, `stand_in`, `sources`), and `apps_plan` refuses one without it. Read `guides/research.md` first: it says which page holds which part, where each part may come from, and when to stop.

## The plan the user agrees to

- **An agreed brief is kept at once.** When the user's yes is recorded and there is a library, `apps_plan` writes each brief into its connector's entry (`connectors/<name>.md`) between two marker lines, making a `proposed` entry when there is none. Tell the user. At hand over, update that entry (its title, `use_when`, status and headings) and leave the brief where it is. To correct a brief, record it again with `apps_plan`.
- **A changed plan is agreed to again.** If a bundle or an example must change after the user's yes, record the change, show the plan as returned and ask with `ask_user_question` whether they agree, so their answer comes back in this turn (end your turn only when that tool is not offered). `apps_plan` refuses `approved: true` in a call that changes the plan, and when the user has had no turn since it last changed. Do not rewrite an example to fit what you built, or to fit a check of it: an example leaves the plan only because the user no longer wants it. When you replace the examples (`replace: true`), give each one you keep in the words it had: it keeps its id and the trials that showed it, and `apps_plan` names the ones the new plan drops, which you tell the user.
- **An example says what the service receives** (`sent`): what the screen shows is not what the service got, and a form can show "Saved" and never send it.
- **A good acceptance example** is one a trial can run and can fail: a concrete input, and a result that only the working behaviour gives (a value on the screen, a text in the answer, a request the service receives). Cover each thing the user asked for at least once, and one failure the user will meet (a wrong key, an empty input).
- **An example invents no step the request did not ask for.** Where the request says the app shows something — a list, a count, a total — that showing is what opening the app does, and the example's input is opening it, with the controls the request names used only for what it says they do (narrowing the list, not fetching it). An example whose input is "press Search" makes pressing Search part of the agreed plan, so the trial presses it, the evaluator's journeys press it, and a screen that shows nothing until it is pressed passes all of them. The user then opens the app and sees an empty card.

## The checklist

| Phase | Items |
|---|---|
| Discover | Each connector's research |
| Plan | The user's agreement, given once, to the whole plan |
| Connectors | For each: a scaffold; a passing trial of the bundle as it is, against its stand-in when the brief names one; for a bundle that calls the Harness's model, also a passing trial given no `settings`; when the verifier is on, a passing verifier run; the same trial failing on its broken copy (see *Broken twin*); an install. A reused connector has one item: installed |
| App, and Plugin for a bundle of role `plugin` | A scaffold, a passing trial and an install; for a bundle that calls the Harness's model, also a passing trial given no `settings`; for an app, that its screen was looked at (optional, `[-]`) and, when the evaluator is on, a passing evaluator run. Then each example shown by a passing trial: under App when the plan has an app, otherwise under the heading of the last bundle (Connectors, for a plan of connectors only) |
| Hand over | First, for each connector built, one trial that called the real service with the user's own credential (optional, marked `[-]` until done: it needs the key saved in the connector's form). Then the report and the verdict, then the entry |

A single plugin's items stand with no headings. A bundle of role `plugin` in a plan that is shown in phases has those items under a heading of its own, Plugin. Connectors come first; apps and plugins follow in the order the plan gives them, so Plugin can come before App.

## What the trials prove

- **The verifier's checks are not yours.** When the checklist has an item for the verifier, run `apps_trial` on the connector with `verifier: true`. Its checks were written from the agreed plan by a model that never saw your bundle: when one fails, go back to the brief and the sources, and never fit the connector to its values. One check is held out, and a connector fitted to the others fails it. Any tool of yours that returns counts, so name your tools as the plan does.
- **The evaluator's journeys are not yours.** When the checklist has an item for the evaluator, run `apps_trial` on the app with `evaluator: true`. Its journeys were written from the plan by a model that never saw your bundle, and the user saw their steps in the plan they agreed to: one per example, and one held out that does two in one run, whose failure goes in your report and does not stop the install. They name a control or a message only as the plan does: give the screen the plan's words, keep each control the kind the plan says, and never fit the screen or the plan to the step that failed. A journey that stops at the same step twice, the app changed between, is set aside: show its example with a trial of your own, and say in your report that the evaluator's check never passed. A passing run counts for the plan as it was when the journeys were written: after its summary or examples change, run it again.
- **A pass must repeat.** A trial with `expect_text`, and an app trial whose screen the app's model fills, runs three times and passes only if all three do. So expect a value the behaviour decides (a count, an id, a name the service returned), never a phrase the model may word differently next time.
- **A trial is sandboxed.** The bundle under trial reaches the model, the package registries and, on this machine, only the ports its `settings` name, and nothing else: no other host, no other service on this machine, no file of the user's outside the bundle, and no variable of the environment. Give it its service as a stand-in on this machine, with the stand-in's address in `settings`: an address written into the bundle is refused. Only a trial the user agreed to (`real`) reaches the service, at the address the brief names, and only through `fetch`; it reaches no package registry, so what the bundle needs is installed in it before that trial. A result that lists refused hosts means the bundle called out: fix the address it was given, not the sandbox.
- **The stand-in comes from the brief, not from the plugin.** Write it from what the sources say the service answers, including one refusal (a wrong credential, a missing field). A stand-in written to match the plugin proves only that the two agree. Have it refuse a request whose body is not shaped as the reference's example is (a field missing, or one level too deep), with the status the service gives: a stand-in that answers anything passes a connector that sends the wrong thing.

## Hand over

- **One trial against the real service, when the user has a credential.** A stand-in written from the documentation shares the connector's mistakes about the service, so its trials pass with them. So, after a connector's stand-in trials pass and it is installed:
  1. End your turn and ask the user to save their key in the connector's form under Plugins, naming the plugin.
  2. Run one `apps_trial` of the connector with `real: true` and no stand-in address in `settings`.
  3. Choose the operation that only reads, or the one that costs least (the shortest sample, the smallest page). An operation that writes to the user's account or is billed by use needs their yes first, said in the plan.
  4. When it fails where the stand-in passed, the service's answer is the fact. Correct the connector and the stand-in together, pass the stand-in trials again, install again, then run it once more. After three such trials of one bundle the tool stops and you ask the user.
  - It does not replace the stand-in trials: they show the refusals and the cases one real call does not.
  - In the report, say for each connector built whether a trial with `real` passed; when none did, write "not checked against the real service" and how the user can check it.
- **The user's credential is saved in the connector's own form** (`apps_scaffold` kind tool, `credential: true`: the form, the route to the credential store, and `keyOf`; keep all three). dsh draws no form from a plugin's settings. Never ask for the value in the chat, and never write it into a bundle, an entry or a trial's `settings` (a stand-in trial gives any text as `apiKey`).
- **Write the plan back.** A template's or an app's entry carries a `## Plan`. In the library's `apps/` it is the plan as the user agreed to it. In `templates/` it is the same plan made general: the roles a build of this kind has, the shape of a good example, what users are usually asked for.
