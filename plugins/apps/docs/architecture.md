# How Apps Agent works

The plugin from the inside: what keeps it self-contained, a build from request to install, the playbook, the run records, and how the mode is made from Creator. Words are as in the [glossary](glossary.md); what each part does exactly is in the [reference](reference.md).

## A self-contained plugin

dsh-apps is a dsh package of its own, built, tested and worked on apart from the repository that holds it, and apart from dsh-whitelabel. Keep it that way:

- Everything the plugin needs at runtime is inside this folder and listed in `package.json` `files`: `lib/`, `client/` (the browser half: [the Apps page](apps.md#the-apps-page)), the patch, `preset/`, `playbook/`, `upstream/`, `integrations/` (where Activepieces' and n8n's code for each service is), `icons/` (the glyphs an app's icon is drawn from), `prompts.yml`, `NOTICE`, and `docs/`, which the README links to. It finds them relative to its own install (`import.meta.url`).
- Its commands run here, with nothing from the repo root, and it installs into any dsh profile ([README](../README.md#install)).
- The plugin's runtime code never imports from or reads the repository around it or another plugin.
- `lib/` also carries what only the benchmark calls (`src/units.ts`, `src/stages.ts` and a few options of `src/trial.ts`), and what only the tests and the scripts call (`src/recipes.ts`, `src/library-index.ts`), so that the benchmark tries a bundle with the code a build uses.

## A build, start to finish

What happens when a user asks Apps Agent for something, in order. Each row names what comes into play and links to the section that owns the detail; the steps the agent itself follows are the persona's, in `prompts.yml`.

| Stage | What happens | What comes into play |
|---|---|---|
| App start | The host plugin copies Creator's live preset, applies `preset/mode.yml` and registers the mode; the mode row then asks the bundle library's remote for updates | Creator's tools and skills, less the rows Apps Agent removes; the persona; the playbook's own skill loader ([How the mode is made](#how-the-mode-is-made)) |
| Request | Apps Agent pins down the request, and asks only when the answer changes what it builds. A single plugin has a short version of the next two stages: the library is looked at, one `apps_plan` call records its one bundle, and there is no research, and no wait unless the plan has acceptance examples | The persona (`prompts.yml`); the recorder, from the session's first event ([Run records](#run-records)) |
| Discover | `apps_library` for what was built before (every build; it asks the library's remote only for updates the user wants, `check: true`). For an app, or anything that talks to an outside service: the playbook for rules and guides, then, for each connector it must build, how Activepieces and n8n call the service (`apps_integrations`, read and never copied) and the service's own reference until its brief is written | The bundle library; the `apps-playbook` skill and its `guides/research.md`; the integration index; Creator's web and `cordis_inspect_*` tools, and `apps_page` for a documentation page that draws itself in the browser; the research guards ([Other guards](reference.md#other-guards)) |
| Plan | `apps_plan` records the plan and returns it with its checklist; for an app, the evaluator's journeys are written now and their steps are part of what the user sees. Apps Agent shows the user the plan and waits for a yes, given once; after it, the plan changes only when the user asks. On the yes, each brief is saved into its connector's entry in the library | `apps_plan` and [the plan and its checklist](reference.md#the-plan-and-its-checklist) |
| Scaffold | `apps_scaffold` writes a working bundle in a new folder, in the checklist's order: each missing connector first, then the app | The scaffold kinds ([reference](reference.md#scaffold-kinds)) |
| Build | The agent replaces the example with the real behaviour | dsh's `dsh-doc` skill for UI and services; the playbook's *Modular, and on dsh*; the guards on profiles, on Apps Agent's data and on stopping processes by name |
| Check | `apps_check`, each failure with a fix line. `apps_trial` runs it first, so the agent seldom calls it alone | The static checks and the bundle's own tests |
| Trial | `apps_trial` installs the bundle into a throwaway dsh home with the user's model routes and proves it there | The [trial kinds](reference.md#trial-kinds), `with` for an app's connectors, `examples` for the plan's examples, `settings` for a stand-in, `profile: "web"` |
| Independent checks | For an app of the agreed plan, `apps_trial` with `evaluator: true`: screen journeys written from the plan by a model that never sees the bundle, run in a real browser. With `verifier: connectors`, the same for each connector: a stand-in and specs written from the plan, then the host's broken copies of the connector. After an app trial, its screen is looked at, by the agent with `read_image` or by a picture-reading model with `apps_look` | [The evaluator](reference.md#the-evaluator) (on by default), [the verifier](reference.md#the-verifier) (off by default), [the look](reference.md#the-look) (gates nothing) |
| Broken twin | For work that will be reused, the same trial is run on a deliberately broken copy and must fail, before the install. For a connector the host breaks the copies itself once its trial passes; the builder makes one only when none of those failed | `src/rerun.ts`, and a playbook rule ([The playbook](#the-playbook)). For a connector the checklist has an item for it, ticked from the record; the gate does not require it |
| Install | `plugin_manager` `install_bundle` of the folder, connectors before the app | The [install gate](reference.md#install-gate): the trial of the kind the folder needs, the connectors it ran beside, the examples shown, a passing evaluator run for an app (and verifier run for a connector, when on) |
| Turn end | If the plan waits unasked, the build is failing or not installed, or it is installed with no verdict, Apps Agent steers the agent on, once for each reason | The continuation, and "Not installed:" |
| Report | Apps Agent says what it built and what it could not verify, and for each connector built whether a trial reached the real service or only a stand-in, asks keep, change or revert, and records the answer | `apps_verdict`; the run record |
| Afterwards | Apps Agent writes or updates the entry of each bundle it built, beside it in the library, and a template or pattern in the playbook when the build proved one. The user commits the library; Apps Agent never does. Each problem the user reports becomes a new acceptance example | The playbook's entry format and rules; [the bundle library](reference.md#the-bundle-library) |

### The journey by who handles each step

The same build as a diagram of calls between the parts: the session's model decides and writes, each tool does one job, and the host plugin's listeners sit on every call without the model asking. A trial is a second, separate agent run, on the same model routes, in a throwaway dsh home.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant M as Agent (the session's model, Apps Agent persona)
    participant F as apps_* tools (src/tools.ts)
    participant D as dsh tools from Creator (skill, read, write, edit, bash, web_fetch, plugin_manager)
    participant H as Host listeners (gate, guards, steer, recorder)
    participant T as Trial: throwaway dsh home (a second agent on the same model routes, headless Chrome for a screen)
    participant L as Bundle library (git folder)
    participant W as The service's documentation (web)

    Note over H: Every tool call passes tools/pre-execute (guards, install gate). Every session event reaches the recorder.

    U->>M: Request
    rect rgb(235, 242, 250)
        Note over M,W: discover
        M->>F: apps_library
        F->>L: read shelves and entries (no network)
        F-->>M: what exists, what is reusable as it is
        M->>D: skill apps-playbook, read guides/research.md
        M->>D: web_fetch, once per part of a brief
        D->>W: fetch the reference pages
        W-->>M: pages
    end
    rect rgb(240, 247, 235)
        Note over U,L: plan
        M->>F: apps_plan (bundles, briefs, needs, examples)
        F-->>M: plan and checklist, each tick read from the run record
        M->>U: the plan and checklist
        U->>M: yes
        M->>F: apps_plan (approved)
        F->>L: write each brief into the connector's entry
    end
    rect rgb(250, 244, 232)
        Note over M,L: build, for each connector and then the app
        M->>F: apps_scaffold
        F->>L: a working bundle, dependencies installed
        M->>D: write and edit the real behaviour, bash for its tests and a stand-in
        H--)D: refused when a call changes a profile, reaches Apps Agent's data, or stops processes by name
        M->>F: apps_trial
        F->>F: apps_check first, and stop if it fails
        F->>T: install the bundle, run the task or use the screen
        T-->>F: what dsh's own session log recorded
        F-->>M: passed or failed, why, fingerprint, examples still owed
        M->>F: apps_trial evaluator: true, for an app (verifier: true, for a connector when on)
        F->>T: journeys or specs written from the plan by a model that never saw the bundle, then, for a connector (an app in a benchmark run), the host's broken copies
        T-->>F: what the screen or the tools did
        F-->>M: passed or failed, the step that failed, broken copies caught (never the steps themselves)
        F->>F: the same trial on copies the host breaks, one of which must fail
        M->>D: plugin_manager install_bundle
        H--)D: install gate: refused unless this folder, as it is, passed the trial it needs
        D-->>M: installed
    end
    rect rgb(245, 238, 248)
        Note over U,L: hand over
        M->>U: report: what was built, real service or stand-in
        U->>M: keep, change or revert
        M->>F: apps_verdict
        M->>D: write the entry beside each bundle
        D->>L: one entry file per bundle, on its shelf
        U->>L: git commit (never Apps Agent)
    end
    H--)M: once per session, at a turn's end with the build failing or not installed: a steer back to the trial
```

| Part | What it is | Decides or enforces |
|---|---|---|
| Agent | The session's model (the profile's default, or the one the user picked) under Apps Agent's persona | Every choice in the build: what to reuse, the brief, the plan, the code, when to trial. Nothing it says counts as proof |
| `apps_*` tools | The tools only Apps Agent's sessions have ([reference](reference.md#tools)) | Do one job each and answer with the next step. `apps_plan` and `apps_trial` refuse input that is incomplete |
| dsh tools from Creator | Creator's rows as Apps Agent inherits them, less the rows `preset/mode.yml` removes ([How the mode is made](#how-the-mode-is-made)) | Nothing by themselves; they are how the agent reads, writes, runs and installs |
| Host listeners | `tools/pre-execute`, `tools/post-execute`, `tools/result`, `agent/pre-step`, `agent/turn-stopping` and `session/event`, in the mode row, the `apps-compact` row and the host plugin | The install gate, the guards, the note of an install that went in, the cut of heavy results, the summary of a long chat, the steers at a turn's end, and the run record. The model cannot skip or call them |
| Trial | A throwaway dsh home with the bundle installed, the running profile's model routes, and for kind `app` a headless browser. The routes are the rows of that profile's patch with the ids `llm-pi-ai`, `llm-deepseek`, `llm-deepseek-api-key` and `agent-default-model`: only these are copied, so a provider row under another id gives the trial no model | Whether the bundle works, judged from dsh's own log of that run |
| Bundle library | A git folder outside the plugin | What can be reused with no new trial: only what the user committed and a run record on this machine bears out |

## The playbook

`playbook/apps-playbook/` is a dsh skill that only Apps Agent mode loads: what Apps Agent has proven before (app templates and lessons about dsh; the connectors, apps and plugins themselves are in the bundle library, whose rules it also holds), so each build starts from it and online research covers only its gaps. Who may write which part is in the repository's [development guide](../../../docs/development.md#rules). Its `SKILL.md` is the source for the index and for what a build needs from its first step. Every later step of a build reads again what the skill put in the chat, so what only one stage needs is in a file beside it, which Apps Agent opens at that stage: `entry-format.md` holds the entry format (`proposed`, `proven`, `stale`, `retired`) and the rules for changing the playbook, for a hand over; `plan-form.md` holds the plan's full form, the brief's parts, the checklist's phases and what the verifier's and evaluator's own checks are, for the plan. What every stage needs and no tool enforces stays on `SKILL.md`, the page every build reads.

- **Where it lives.** In the plugin, beside the code its rules are tied to (plan form, entry format, what `proven` takes, library reuse).
- **What checks them.** `test/playbook.test.mjs` fails on a guide without sources or its headings, an entry that breaks the format, a template or app without its `## Plan` in `apps_plan`'s form, a `proven` entry without its twin (or `broken_copy: host`), or an index out of step with the folders. It checks that the evidence is written down, not that it is true.
- **How only Apps Agent sees it.** `preset/mode.yml` appends a second skill loader (`@deepseek-ai/dsh-skill-filesystem`, row and provider `apps-playbook`, `includeDefaultRoots: false`) beside Creator's own, so it scans only `playbook/`. At start the host plugin fills in the folder's path in the installed plugin (`src/index.ts`, `withSkillDirs` in `src/preset.ts`). A row in a preset is scoped to that mode, so other modes' sessions do not list the skill.
- **Where agents' edits land.** Wherever the plugin is installed. Linked from a clone, as in the repository's Desktop profile, that is the clone's `playbook/`, so changes show in `git status` for review. dsh re-reads a skill on every load, and a change to `SKILL.md` by `write` or `edit` refreshes the skill catalog at once.

## Run records

Every Apps Agent session gets `<dsh home>/dsh-apps/runs/<session id>/`, written by a host-side recorder from dsh's own session events, so it exists even if the model never calls an Apps Agent tool:

- `run.json`: model, turns and when each ended, the tokens of each model reply, every tool call (arguments kept for the `apps_*` tools, install and file-writing tools (`write`, `edit`, `apply_patch`), the shell (`bash`, `pwsh`), and for `read`, `read_image`, `web_fetch`, `web_search` and `skill`, so that the checklist can tell which of a brief's sources were read; strings cut at 2,000 characters), files written, installs, checks, trials, the plan (bundles with their briefs, acceptance examples), the setting names a trial was given (in `trials`, never their values), the continuation if one was sent, any folder found in the profile that the gate did not let in (`outside`), the words of the user's own messages that could name a package or an address (`named`), what the user typed, message by message and at most 20,000 characters in all, which the plan's examples must quote (`asked`), the faults of Apps Agent or the machine the agent noted with `apps_problem` (`problems`), the verdict. `tools[].args` keeps the values an `apps_trial` was given in `settings`;
- `checks/<n>.json`: each apps_check result;
- beside `runs/`, `receipts/<fingerprint>.json`: one line of facts for each passing trial of a bundle as it was (session, trial number, kind, what was asked, the names of its settings, the dsh version), so that what a fingerprint passed can be looked up without knowing the session;
- `trials/<n>/`: `summary.json` for every trial that started. One stopped by a failing check has none, and neither has one whose throwaway profile could not be set up (the profile could not be created, a bundle could not be installed into it, `settings` had no row to go to, no browser was found). A boot, mode, app or web-profile trial whose profile then fails to start still writes one; a headless task trial also keeps `events.jsonl`, `stderr.txt` and the trial's session log (not when the trial was given a credential, as every `real` trial is), a boot trial `stderr.txt`, an app trial `screen.png`.

**Stages** (`src/stages.ts`). A record is cut into the stages of the build by code, from its tool calls, so each stage can be looked at and scored apart from the rest. A stage is a span: a start, an end, its cost (seconds, tool calls, turns, tokens) and the facts code can tell about it. The shape is a trace's (session, stage, tool call); nothing is sent anywhere.

| Stage | From | To | Facts |
|---|---|---|---|
| `discover` | The session's start | The first plan `apps_plan` accepts | Library and playbook looked at, the research guide read, pages fetched, calls to a service's own API address (a host that begins `api.`, a path that begins with a version or holds `api/v<n>`, or any address under a base address a brief of the first plan names), plans refused, and for each connector what stands behind each part of its brief |
| `plan` | That plan | The user's answer, when `apps_plan` asked them, or else the call that records their agreement (no length for a single plugin) | Whether a turn ended or a question was asked before the agreement was recorded, plans recorded, examples, each brief as it stood at the agreement |
| `build` | The agreement | The end of the record | Scaffolds, trials, installs, the continuation, the verdict, evaluator runs and journeys set aside, plans recorded after the agreement, questions, and the seconds to the first passing app trial of the builder's own and from there to the last install. One span: not split into each connector, its broken copy, the app and hand over |

`bench/stages.mjs` scores the first two ([`bench/README.md`](../bench/README.md#scoring-one-stage)).

The chat itself stays in dsh's `sessions/`; `run.json` names the session id. Nothing prunes the records. The keys of the model routes reach a trial only as environment variables. A credential given with `real`, like any trial setting, is written into the throwaway profile's patch, which is deleted with that home when the trial ends. In a trial's folder the key values and key-shaped strings are redacted, except in the trial's session log, which is copied as dsh wrote it (usually zstd-compressed). `run.json` and `checks/` get the key-shaped patterns only, not the values. Treat the whole folder as holding secrets.

## How the mode is made

A dsh mode is an agent preset. Apps Agent's preset (`id: apps`, `order: 5`) is Creator's preset with a few changes, so it keeps Creator's tools and skills except the rows `mode.yml` removes. It is not a fixed copy. At every start the host plugin:

1. waits for Creator (preset `cordis`) to register, then reads Creator's **live** plugin list from dsh's preset registry: what the installed dsh ships, plus any profile edits to Creator;
2. applies `preset/mode.yml`: name, description and order; the rows in `remove` left out; the `persona` row replaced, with its texts from `prompts.yml`; the `dsh-apps/mode` row and the playbook's skill loader appended; the `dsh-apps/compact` row added into Creator's `compaction` group;
3. registers the result as `apps`.

So a dsh update that changes Creator reaches Apps Agent on the next start, with no rebuild. If `mode.yml` names a row the new Creator no longer has, that change is skipped with a warning in the log and the mode still loads. If Creator itself is not registered within 30 s (turned off, or renamed in a dsh release), the mode is built from the copy in `upstream/` and a warning is logged. The registration belongs to the plugin's row (`dsh-apps`): turning the plugin or its bundle off on the **Plugins** page removes the mode; turning it on adds it back. Creator is never overridden.

**Creator is the base, not the target.** Apps Agent starts from Creator's live rows because that tracks dsh with nothing to maintain; staying like Creator is not a goal. The goal is a better builder, so a row Creator has may be changed or taken out of Apps Agent when it does not help a build or works against the gate. Each such change is decided from evidence (the run records list every tool call; dsh's own package docs say what a row does). `remove` in `mode.yml` lists what is out, each with its reason; it takes top-level rows only. `into` adds a row at the end of one of Creator's groups, for a row that needs a service the group keeps to itself; the group's own rows stay as Creator has them.

| Row | State | Why |
|---|---|---|
| `tool-schedule` | Removed | It schedules agent tasks for later; no step of a build uses it. An app's timed work uses dsh's `schedule` service, which this row does not provide |
| `tool-goal`, `command-goal` | Kept | They are the user's `/goal`: unattended rounds toward an objective in one session, which suits a long build |
| `delegation` | Removed | No step of a build uses its seven tools (`subagent`, `subagent_fork`, `workflow` and the agent controls), and their schemas weigh on every request |
| `tool-todo` | Removed | The checklist `apps_plan` returns is the order of work |
| `present` | Removed | A build reports in its final reply |
| `tool-plugin-market` | Kept | Its tool is not offered in a stock profile: the market service it waits for is off by default |
| The user skill root | Kept | It is how the user's own skills, and the repository's (`skills/`), reach Apps Agent |

| File | What |
|---|---|
| `cordis.patch.yml` | The bundle patch: one host row, `dsh-apps` |
| `preset/mode.yml` | What Apps Agent changes on top of Creator: rows removed, replaced and appended, and rows added into one of Creator's groups (`into`) |
| `prompts.yml` | The persona, the `apps_*` tools' descriptions and the rules given when a step of the build begins, the texts `optimize/` tunes (by default `persona.suffix`, `steps` and the descriptions `DEFAULT_KEYS` in `optimize/optimize.py` names; `$APPS_PROMPTS` names another file). Parameter descriptions, refusals and hints are in `src/` |
| `playbook/apps-playbook/` | The playbook skill, loaded in Apps Agent only |
| `client/apps.js` | The Apps page: Apps Agent's browser half, plain JavaScript with no build step ([The Apps page](apps.md#the-apps-page)) |
| `src/index.ts` | The host plugin: copies Creator live, registers the mode, fills in the playbook's folder, runs the recorder |
| `src/preset.ts` | Builds the preset from Creator's rows and `mode.yml` (pure, tested) |
| `src/mode.ts` | The mode row: registers the tools, the install gate, the other guards, the continuation and the library's update check; hides what `hideTools`/`hideSections` name, and each global tool that registers during a call of its sessions |
| `src/tools.ts` | The `apps_*` tools and the text of their results |
| `src/page.ts`, `src/render.ts` | Reading a documentation page that draws itself in the browser: the prose its scripts carry as data, and, when that holds no body, the text the page shows in a headless Chrome |
| `src/gate.ts`, `src/fingerprint.ts` | The install gate, the refusals that close the ways round it (a write or shell command that changes a profile or reaches Apps Agent's data) and the kill-by-name refusal, and the content hash that ties a trial to the exact bundle it passed |
| `src/evaluator.ts` | The evaluator: screen journeys for an app, written from the agreed plan by a model that never sees the bundle, with what the model was asked and answered kept beside them; the install gate holds an app of the plan to them unless the mode row's `evaluator` is `off` |
| `src/verifier.ts` | The verifier: a stand-in and specs for a connector, written from the agreed plan by a model that never sees the bundle, kept from the builder and run against its bundle |
| `src/mutants.ts` | The host's broken copies of a bundle, one change each, and the count of how many the verifier's checks catch for a connector, or the evaluator's journeys for an app |
| `src/sandbox.ts` | The sandbox a trial's dsh runs in: its rules, its environment, and the proxy that lets it reach the listed hosts only |
| `src/installed.ts` | What the gate let into the profile, and the check at each start and session that it is still what was trialled |
| `src/outside.ts` | What came into the profile past the gate, read from the profile itself, and whether a call of the session's own brought it |
| `src/compact.ts` | The `dsh-apps/compact` row: when a chat's older part is put into a summary, earlier than dsh does by itself ([reference](reference.md#when-a-chat-is-condensed)) |
| `src/trim.ts` | What a heavy answer of dsh's inspection tools is cut to before it enters the chat ([reference](reference.md#what-a-heavy-result-is-cut-to)) |
| `src/continue.ts` | The continuation when a turn ends before the build does: the plan unasked, the build not working, or the verdict not recorded |
| `src/scaffold-credential.ts` | The parts of a connector scaffolded with `credential: true`: its key form, the route that keeps the key in dsh's credential store, and `keyOf` |
| `src/apps-page.ts` | The Apps page alone as a bundle, put into an app trial's profile |
| `src/look.ts` | `apps_look`: a picture-reading model looks at an app trial's pictures against the screen contract and returns faults; it gates nothing ([reference](reference.md#the-look)) |
| `src/kit.ts` | The look kit: the stylesheet and line icons a scaffolded app's screen starts with, built on dsh's theme tokens, written into the app as its own `client.kit.js` ([reference](reference.md#scaffold-kinds)). The look guide (`guides/look.md`) lists its classes |
| `src/icon.ts`, `icons/` | An app's icon: the ink and pen every icon shares, the glyphs that ship (a part of the Lucide set, with its licence), and the rules an own glyph is held to |
| `src/scaffold.ts`, `src/mode-scaffold.ts`, `src/check.ts`, `src/trial.ts`, `src/lint.ts` | What the tools do; plain functions, usable without dsh |
| `src/scaffold-screen.ts`, `src/recipes.ts` | An app's screen and host half written from the plan's screen contract; and the recipes that drop into it (a list the user narrows, a download, a connector's service, saved state), run by `test/recipes.test.mjs` and written into `playbook/apps-playbook/guides/recipes.md` by `scripts/recipes.mjs` |
| `src/integrations.ts`, `integrations/index.json` | The integration index: where Activepieces' pieces and n8n's nodes for each service are, at a pinned commit of each repository; the lookup `apps_integrations` answers from; and what tells an integration's code from the service's own reference, for `apps_plan` and `apps_check` |
| `src/library.ts` | The bundle library: its shelves, when a bundle is reusable as it is, and what its remote has new (tested against real git repositories) |
| `src/plan.ts` | The checklist made from a plan, its ticks read from the run record, and the fixed text the user is shown (pure, tested) |
| `src/playbook.ts` | The playbook's entry and guide format, checked by `test/playbook.test.mjs` over the shipped files and by the checklist's hand-over item over each template or pattern a build wrote |
| `src/stages.ts` | The stages of a build read from a run record, each with its cost and facts (pure, tested) |
| `src/units.ts`, `src/web.ts`, `src/screen.ts` | Calling an installed bundle's tools with no model (the benchmark's hidden checks); a throwaway web profile for mode, app and web-profile task trials; and the headless browser an app trial drives |
| `src/prompts.ts` | Loads and validates `prompts.yml` |
| `src/steps.ts` | Which rules of a step go with a tool result, and how much reading is left |
| `src/agree.ts` | Puts a plan to the user through dsh's question service and reads their answer |
| `src/spec.ts` | Reads a service's own description (OpenAPI, Google discovery, GraphQL) and says what it refuses of the requests a trial sent (pure, tested) |
| `src/spec-store.ts` | Fetches the description a brief names when the plan is recorded, and keeps it under Apps Agent's home for the trials |
| `src/blame.ts` | Whose fault a failed trial is, from what the host saw: the app's, or the check's, the stand-in's, the model's or this machine's; and what each stand-in of a session answered at first |
| `src/tap.ts` | Stands between a bundle on trial and its stand-in: records each request and answer, or answers from a recording |
| `src/rerun.ts` | A passing trial run again on its recording: as the repeat of one that wrote to its stand-in, with one read refused by a 429, and on copies the host broke |
| `src/evidence.ts` | What counts as proof: when a broken twin counts, when a passing trial left out a check earlier trials asked (one rule for the install gate and the checklist), an entry's evidence held to the run record it names, and the receipt each passing trial leaves (pure apart from reading and writing those files, tested) |
| `src/recorder.ts`, `src/runs.ts` | The run recorder, and the run records it writes (plus the in-memory trial list and plan the gate trusts) |
| `src/runtime.ts` | Facts about the running dsh: version, CLI, data folder, npm/pnpm, redaction |
| `upstream/cordis.preset.yml`, `upstream/version.json` | Fallback copy of Creator's preset and the dsh-web-app version it came from; also the tests' fixture |
| `scripts/e2e.mjs` | `npm run e2e`: the builder end to end outside Desktop, through the functions the tools call; its header lists what it covers. Needs the Desktop app, network and the profile's key |
| `src/library-index.ts`, `scripts/library-index.mjs` | `npm run library:index`: the bundle library's `index.json`, its proven and pushed bundles in dsh's plugin index format ([reference](reference.md#the-bundle-library)) |
| `scripts/integrations-index.mjs` | `npm run integrations:index`: writes `integrations/index.json` again from sparse clones of both repositories (git and the network needed) |
| `scripts/recipes.mjs` | `npm run recipes`: rewrites the recipes in `guides/recipes.md` from `src/recipes.ts`; the recipe test fails until the two match |
| `scripts/refresh-upstream.mjs` | `npm run upstream` (compare only) and `upstream:refresh` (after a dsh update: rewrites `upstream/` from the installed app, or `$DSH_APP`) |
| `docs/` | These pages |
| `test/` | `npm test`: unit tests, plus fixtures (`test/fixtures/`). `reviewer-mode` is used only by `scripts/e2e.mjs`. The integration plugins, built from the train and val references, are checked by `npm test` only for being there and for local addresses in their shipped settings; `bench/integration/selfcheck.mjs` runs them through dsh |
| `bench/`, `optimize/` | Benchmark and prompt tuning ([`bench/README.md`](../bench/README.md)) |
