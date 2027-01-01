---
name: apps-playbook
description: Apps Agent's playbook of what has been proven before - app templates and lessons about dsh - with the rules for planning a build, for the bundle library of connectors, apps and plugins, and for keeping both current. Apps Agent mode only.
whenToUse: At the start of a request to build an app or anything that talks to an outside service, before any online research; before writing a screen; and after a build ends, to record what it proved.
---

# Apps Agent playbook

What Apps Agent has built and proven before, so that each build starts from it instead of from nothing. Read it first; research online only for what it does not cover.

**Entries** (templates, patterns, and the library's bundle entries) come only from Apps Agent's own builds. **Guides** and the rules on this page are the maintainers': the general guidance a build starts from when no entry covers a topic.

## What is here

Each entry is one file in the folder for its kind. Open only the entries the request needs.

| Folder | One file per | Holds |
|---|---|---|
| `templates/` (none) | App template | Its plan to start from (`## Plan`), its parts (connectors, mode, logic, screen, name and icon), which trials prove it, and how it usually goes wrong |
| `guides/` | Topic (screens, research, production, …) | General guidance for the topic, from dsh's own documentation and outside sources, adapted to dsh. No trial stands behind a guide: each rule names its source instead |
| `patterns/` | Lesson about dsh | Something the `apps_*` tools do not enforce, and the run that showed it |

### Index

Keep this in step with the folders: one row per entry, as `| [title](folder/file.md) | use when | status |`. The row is what decides whether an entry is opened, so its *use when* names the request, not the technique, and is the entry's `use_when` word for word: the checklist's hand-over item stays open until each template or pattern you wrote, and its row, are in this format.

**Guides:**

| Guide | Use when |
|---|---|
| [Screens on dsh](guides/screens.md) | the bundle has a screen the user acts on or looks at (scaffold kind app or ui) |
| [The look kit and the app's icon](guides/look.md) | a screen needs a part the scaffold did not write (a class of the look kit, a theme token, a line icon), or an app's icon must be chosen from the glyphs that ship or drawn |
| [Researching an outside service](guides/research.md) | a connector must be built and its brief is not yet written, or a part of a brief has no source read behind it |
| [Calling the Harness's model from a plugin](guides/model-calls.md) | a bundle's own code asks the Harness's model something (the `llm` service), above all about a photo |
| [Recipes for a scaffolded app](guides/recipes.md) | an app of the agreed plan shows a list the user narrows, gives the user a file, calls a connector's service, or keeps something between visits |
| [The Harness's own services](guides/host-services.md) | the bundle needs something of the Harness itself — state that outlives a restart, an attachment, background work, a route, its own settings — and no entry covers it |
| [Production, tracing and monitoring](guides/production.md) | the user says an app or connector is going from their own trials to real use, or asks about monitoring, tracing or evaluating it |

For a short section, call `apps_plan` with `guide` alone. Use `research` before planning, `design` for controls, `screen` for forms and actions, `layout` for responsive design, `review` for the final checks and `recipes` for the recipe index. Each points to the full guide.

Connectors and apps have their general guidance on this page: *Modular, and on dsh* and *The bundle library*.

**Templates:** none.

**Patterns:**

| Pattern | Use when | Status |
|---|---|---|
| [A kind app trial's screen and its task are two halves](patterns/kind-app-trial-two-halves.md) | a kind app trial passes its screen steps but the task answers "No API key is saved", or the model calls another bundle's tool for the same job | proposed |

## When nothing covers the request

Take the first that matches, and say which in the plan:

1. An entry fits (a template here, a bundle in the library): start from it (a template's or app's `## Plan`, changed only where this request needs), and say which. An entry is proven on a real build, so where it and a guide differ, the entry wins.
2. No entry, but a guide covers the topic: follow the guide. It is general guidance, not proof: the build's own trials are the proof.
3. Neither: use dsh's own `dsh-doc` skill and `cordis_inspect_query` for dsh, then research online. Record what the build proved as an entry.

When a build shows a guide wrong or thin, do not edit the guide: write a pattern that says what happened and names the guide. Maintainers fold patterns into guides, and the pattern then goes.

## The bundle library

What Apps Agent has built is kept in one place, apart from this plugin: the bundle library, a folder (usually a clone of a git repository of the user's) with one shelf per role. `apps_library` lists it. When there is no library, bundles are built in the working directory and no bundle entry is written.

| Shelf | One folder per | Its entry, beside the folder | The entry holds |
|---|---|---|---|
| `connectors/<name>/` | Outside system | `connectors/<name>.md` | What it does, the service it provides to apps (if any), its brief as `apps_plan` wrote it when the plan was agreed (service, auth, limits, webhook, stand-in, and the sources with what each covers, dated), its stand-in and contract tests, the service's quirks (pagination, retries, content type, webhook signatures), and the apps that use it |
| `apps/<name>/` | App built | `apps/<name>.md` | Its plan as the user agreed to it (`## Plan`), its template, the connectors it uses, the user's verdict, and each problem the user reported |
| `plugins/<name>/` | Single plugin | `plugins/<name>.md` | What it does, its settings, and the trial that proves it |

- **Reuse first, by judgement.** Take the first that matches: (1) a bundle does what the request needs: reuse it as it is; (2) it nearly does, and the change would suit every user of it: change it where it is, raise its version, trial it again; (3) it nearly does, and the change is this request's alone: copy its folder to a new name and build on the copy; (4) nothing fits: build new. Tell the user which you chose and why in a line. A connector is reused whole; an app is more often copied and changed.
- **An entry is written in the entry format (`entry-format.md`),** beside its bundle and never inside it: a file inside would change the bundle's fingerprint. Its `use_when` is what `apps_library` shows, so it names the request, not the technique.
- **A connector's stand-in is kept beside its folder too,** as `connectors/<name>.stand-in.mjs`, so the next build can trial the connector again. An app that needs the service to answer otherwise keeps a stand-in of its own the same way (`apps/<name>.stand-in.mjs`). Each stand-in carries one bundle's name, because `apps_library` reports a change to it under that bundle: write one per connector, not one for several. It is never inside the bundle: `apps_check` refuses a stand-in or a process id file there, because a bundle holds only what ships. Delete the process id file when the stand-in is stopped.
- **Versions.** A bundle's version is the `version` in its `package.json`, starting at `0.1.0`. Raise it with every change to a bundle that has been committed: the last number for a fix, the middle for something added, the first when an app or user of it must change. Say what changed in the entry, newest first, under `## Do` or a line of its own.
- **What "reusable as it is" means.** `plugin_manager` installs a library bundle with no new trial only when its entry is `proven` on the folder's fingerprint as it is now, the running dsh is in the entry's `dsh` range, the bundle and its entry are committed and unchanged, and the run record the entry's `evidence` names is on this machine and bears it out: that trial passed on that fingerprint, and its twin, or the host's own broken copy, failed the same trial. Anything else needs a passing `apps_trial` in this session, like a new bundle; so does a bundle proven on another machine, whose record is not here.
- **The library's history is the user's.** Never commit, push or pull it. The remote is asked for updates when the app starts, not during a build: mention them once when a conversation begins, and inside a build only when a bundle the plan uses has one. An installed bundle is linked to its folder in the library, so a pull changes it at once: say so.
- **Never put a secret, customer content or personal details in a bundle or its entry.** The library is shared.

## Modular, and on dsh

**Build apps and connectors as separate plugins, and let dsh do what it already does.** Write code only for what is specific to the service or the app.

- **One connector, one outside system, one bundle.** It knows nothing about the apps that use it, and can be installed, trialled, updated and removed alone. Name it after the service (`hacker-news`, not `hn-hiring`), and say in its entry's `use_when` what of the service it reaches, so the next app on that service finds it. When the library already has the service's connector, the next app adds what it needs there (a new operation, the version raised) rather than building a second.
- **An app is a bundle of its own:** its mode, logic and screen. It names the connectors it needs and never copies their code or imports their files. The model uses a connector through its tools; app code uses it through a service the connector provides (`ctx.provide` there, `ctx.inject([...], scoped => …)` here). Replacing a connector should change only it and the app's mapping to it.
- **Connectors are native dsh plugins** (scaffold kind `tool`). Use kind `mcp` when a good MCP server already exists, and `mcp-server` only when it must also work outside dsh: it is a separate process that cannot use dsh's services, and the install gate checks its tools less.
- **What the brief's `limits` says, the code does, and a trial proves.** A connector walks a paged read to its last page, and waits out a refusal that names when to try again before it reports anything: a documented `Retry-After` of one second is the service pacing the build, not a failure of it. Turning such a refusal into a message for the user is the same mistake as stopping at the first page, and it reads as working code — the call is made, the header is read, the wording is exact — so only a trial finds it: the stand-in refuses one call of the read the way `limits` names, and the trial expects a total that only the whole read gives.
- **Require explicit intent for writes.** A missing action never authorizes a write. Reject ambiguous targets, show the target and amount with currency before a consequential action, and confirm with the user. Test absence of a write when the action is missing. For a write with an uncertain result, reconcile before retrying unless the service guarantees safe replay. Check the returned identity and completion state. Test pending, malformed and mismatched replies and keep them distinct from confirmed success.
- **Preserve the scaffold's byte limit and decoder.** Test a multibyte character split across request chunks. Match amounts and units to the service contract, including currencies with different minor units.
- **A tool's `output.render` is all the model reads of its result.** The session records the rendered content, not the value `execute` returned (dsh-tools' README, *Register a tool*), so a render that says only "Read 207 of 207 records" leaves the model nothing to answer from, and a task trial of it fails however right the value is. Render, as text, the rows and fields the model needs to answer: the count goes beside them, never in their place. For a large read, render what the task asks for (the fields named, the rows that match, with the total) rather than a summary of it.
- **Ask dsh first.** Confirm a service in the running dsh with `cordis_inspect_query` before relying on it; the table is a start, not the authority. Use services through `inject`, never dsh's internal files. An optional one goes in `ctx.inject([...], ...)`, so the plugin still loads without it.
- **Stable before experimental.** Use an experimental package (`@deepseek-ai/dsh-experimental-*`) only when nothing stable does the job: pin the dsh version and write the `## Fallback`.
- **Your own version is the exception.** When dsh cannot do the job, say why in the entry's `## Choose`.

| For | Use | In a headless task trial? |
|---|---|---|
| Options | The plugin's `Config` schema | Yes, through `settings` |
| A key the user enters | `apps_scaffold` kind `tool` with `credential: true`: the connector's own form, kept in `credentials` | **No**: a stand-in trial gives `apiKey` in `settings`; `real: true` reads the store |
| Keys dsh already holds | `credentials` | **No** |
| Data that must last | `storage`, `storageDomain`; never files of your own in the dsh home | Yes |
| Long-running work | `jobs` | Yes |
| Work at a time, or repeating | `schedule` | **No** |
| A file the user gives an app | The scaffold's route: a `file` control in the plan's screen (`multiple: true` for several), whose bytes the screen sends in the request; `input: "file"` for an app with no screen in the plan. Headless has no `fileUploads`. `attachments` to keep a file or hand an image to `llm` | Yes |
| Model calls | `llm`; `subagents` to delegate | Yes |
| Asking the user, or for permission | `userQuestions`, `approval` | Present, with nobody to answer |
| Fetching and searching the web | `web` | Yes |
| The screen calling its host half; a connector's key form | A `webServer` route, as the scaffolds write it | No: kind `app` runs in a web profile |
| Receiving webhooks | A `webServer` route. Verify the sender's signature: dsh adds no sign-in. It listens on this machine only, so the service needs a public address the user provides | **No** |
| Screens | Read `guides/screens.md` first: the look kit the scaffold wrote and dsh's theme tokens, never dsh's client packages | No: kind `app` uses the screen; a boot trial shows only that it loads |

Checked on dsh 0.2.2-rc.3. The web and Desktop profiles have all of them. Where headless says **No**, a plugin that requires the service stays inactive there: trial it with `profile: "web"`, which runs the task in a full profile.

**Building and trialling an app.** Start from `apps_scaffold` kind `app`, with `icon` naming the glyph a user would connect with what the app does (`guides/look.md`, *The app's icon*). An app's screen is on the Apps page and nowhere else: `apps_trial` does not try the plan's app until its screen registers there. For a screen with controls, the scaffold writes one that waits to be used: its result card reads "Nothing yet. Fill the form above, then press …" until a control is pressed. An app the request describes as showing something — a folder's files, a count, this week's rows — must load it when it opens instead, which the scaffold writes only for a screen with no control. Otherwise ask the host half for it on mount, and leave the controls for what the request says they do. Trial each connector alone first, then the app. An example the user asks for in the chat is shown by a trial of kind `task` (the task, `expect_tool`, `expect_text`) that names it in `examples`; kind `app` always needs `screen`. Its name and icon are its own (`package.json`, `locale/`, `icon.svg`).

**A file in a trial.** Keep one small sample of each kind of file the app takes in the bundle's `test/` folder (the user's own sample when they give one; never a customer's document), for the screen's `upload` step and the task's `work_files`. Name its path in the task; never tell the trial's agent to look for a file.

**An app whose result a model writes.** The same input gives a different answer each time, so:

- **The model decides, code carries out and checks.** Ask the model for the smallest thing that needs reading or judgement (where the columns are, which boxes hold heads, what the text says), as JSON in a shape you state. Code does everything that must be exact (arithmetic, copying values, drawing, writing the file) and checks the model's answer before using it: the shape, that numbers are in range, that totals agree. An answer that fails the check is sent back once with what was wrong, then shown to the user as a failure with its reason.
- **Find out first whether the Harness's model takes the input.** A model reads a photo only when its route declares image input; `read_image` and an `llm` call with an image are refused otherwise ("does not declare image input"). Ask `cordis_inspect_query` which models there are and what each declares, before the plan. When none takes the input, say so under what you need from the user (a model that does, set in the Harness), and say in the plan that the trials will use a canned answer.
- **Read `guides/model-calls.md` before writing a call to the `llm` service.** It holds the call as it works (how the photo is saved, how it goes into the message, how the answer and its finish reason are read) and says what an empty answer means. Finding that shape by trial costs a build its time.
- **A screen's `expect` names what only the result shows.** A count of heads found, a saved name, an error's wording: never a word of a button or a label, which the page shows before anything is done. `apps_trial` refuses the one and fails the other. What an app shows as soon as it is opened is a result too: the trial opens the app, so such an example's steps are `expect` alone, with no click made up to come first. When the result does not show in time, the trial has failed: run it again once, then look for the fault; do not loosen the `expect` until it passes.
- **Read the model's answer as text that may hold JSON.** Take the first JSON value in it, with or without a code fence round it. When it is still not what you asked for, the failure the user sees carries the model's answer as it came, cut to a few lines, so that it can be told apart from a fault of the app.
- **One trial reaches the model, with nothing canned.** A canned answer skips the code that sends the input to the model and reads its reply, and that code is the app. When the Harness has a model that takes the input, at least one trial of the screen and one of the tool run with no canned answer and expect only what code guarantees whatever the model says (a count is shown, every box is inside the image, the file is written). Run it before the install: `plugin_manager` refuses a bundle that calls the `llm` service until a passing trial of it was given no `settings`, and the checklist has an item for it.
- **The sample is a real one.** A photo for a model to read is a photograph, a recording is speech: a picture drawn by code holds nothing for the model to find. Ask the user for one sample when you have none, in what you need from them.
- **A canned answer is a setting of the trial, never a feature.** To trial the plumbing without the model, the app may take the address of a stand-in in a setting given only in `apps_trial`'s `settings`. Describe that setting as for trials, and do not offer it to the user as a way to use the app.
- **An example says what code guarantees, not what the model happens to say.** "A photo of three people: three boxes, each inside the image" can be checked; "the translation reads well" cannot. Put the checkable part in `expect`.
- **When no trial reached a model,** the report's first line about the app says so: it is installed and its main function has never run. Ask the user to try three files of their own before they say keep.
- **Use the model the Harness already runs** through `llm`; it is not a connector and needs no brief. A model service of another kind (one that makes images, video or speech) is an outside service like any other: a connector, with a brief.

**A program on the user's machine** (ffmpeg, a PDF renderer). Prefer a package that needs none. When one is needed, say it in the plan under what is needed from the user, look for it when the operation runs, and when it is missing answer with its name and how to get it, in words the screen shows.

## Plan and checklist

Every build is planned in one form and worked through one checklist, so that plans can be compared, reused and checked.

- **The form is `apps_plan`'s:** its parameters say what each part holds.
- **Before you record a plan, read `plan-form.md`** beside this page. It holds the brief's parts, the checklist's phases, what the verifier and the evaluator check, and what hand over takes. `apps_plan`, `apps_trial` and the install gate refuse most of what breaks it.
- **The checklist is made from the plan, not written.** Never write a checklist of your own beside it, and never tell the user a step is done that it does not show done.
- **Show the user the part of `apps_plan`'s answer written for them and wait for their yes** before building an app or a connector, as *How Apps Agent works* says (step 1); a retelling drops the examples' values and the line that says nothing meets the real service.
- **Start from what is here:** *When nothing covers the request*, rule 1.

## Production

Apps Agent connects nothing to tracing or monitoring: never tell a user their app is traced or monitored.

## Entry format

Before you write or change an entry, here or in the library, read `entry-format.md` in this skill's folder: the frontmatter, the body headings and the rules for changing the playbook. It is needed at hand over, and when an entry you rely on turns out to be wrong; not before. What a status means, for reading an entry:

- `proposed`: written from research, a plan or a trial without a broken twin.
- `proven`: a passing `apps_trial` and its broken twin, or the host's broken copy, stand behind it.
- `stale`: proven on a dsh version outside the range now running. Trial it again before relying on it.
- `retired`: wrong or replaced; it says by what.

## Broken twin

A trial that cannot fail proves nothing. Before an entry becomes `proven`, its trial is shown to fail on a broken copy.

**The host does it for a connector.** When a trial of one passes against its stand-in, the host breaks the connector a few ways and runs the same trial on each copy, answered from what it recorded. When the result says one failed, there is nothing to do: the evidence item has `broken_copy: host` in place of `twin`. When it says none failed, the trial is too weak: give it an `expect_text` only the whole behaviour gives (a value from the last page) and trial again. Make a copy yourself only when that does not do it, or for what the host does not break (a template, a mode):

1. After the bundle passes `apps_trial`, and **before you install it**, copy its folder to a new one beside it (`<name>-twin`).
2. In the copy, break the one behaviour the trial is meant to prove, as a real mistake would: skip the second page, report a refusal the connector should wait out, return a wrong total, drop the auth header, leave in a tool the mode must not offer. Take the `test` script out of the copy's `package.json`: `apps_check` runs it, and a trial stopped by a check was never run.
3. Run the same trial on the copy: same kind, task, `expect_tool`, `expect_text`, `require_tools`, `forbid_tools`, `screen`, `with`, settings and stand-in.
4. The twin counts only if it ran after the passing trial, loaded, and failed on a line that checks the behaviour (`expect_tool`, `expect_text`, a screen step, the service's log), not a failed check, a timeout or a rate limit. A bundle changed after its twin needs its twin run again.
5. If the twin **passes**, the trial is too weak. Strengthen the trial (an `expect_text` only the real behaviour gives, a stand-in that refuses the wrong request), then run it on both again.
6. Install the real bundle, never the twin, and delete the twin's folder. The twin is a folder of its own to the install gate, so one that passed a weak trial would be allowed through.

Do this for what will be reused (a connector, a template, a pattern), not for every plugin: without a twin, record the entry as `proposed`. For a connector the checklist has an item for it.

## Browser target

A template or app with a screen names the browsers it is built for. Take the first rule that matches:

1. The user names browsers or a Baseline year: use that (`target: baseline-2024`).
2. Anyone opens it in an ordinary browser (dsh's web mode, a hosted instance), or you do not know: `target: baseline-widely`, features in every major browser for 30 months or more.
3. It ships only inside the Desktop app: `target: desktop`, the Chromium of that app's Electron (`navigator.userAgent` in the screen names it).

Use a feature outside the target only as an enhancement: detect it, and write what happens without it under `## Fallback`.
