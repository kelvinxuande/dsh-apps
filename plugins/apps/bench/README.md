# Apps Agent's benchmark and prompt tuning

How Apps Agent is measured and tuned. The code is in this folder and in `../optimize/`; the plugin itself is documented in [`../README.md`](../README.md). Results are not published.

Run every command here from the plugin's folder (`plugins/apps`). Every suite has three splits (`train`, `val`, `test`). A test-split task is only counted: its runs are never read to fix Apps Agent, though a check's own evidence may be read to fix that check. For an app task that rule is mechanical rather than a promise: a sealed run writes no session, transcript, run record, evaluator journey, built code or server log, and its result keeps the numbers without the agent's own words (`isSealed` in `bench/run-rules.mjs`), so there is nothing to read back. Its folder holds a `SEALED.md` saying so. Looking at one means moving the task to another split and running it again, which burns it as a holdout. The integration suite's test split is sealed outright: its modules and their output are never opened ([`integration/README.md`](integration/README.md)).

## The suites

Six task files, each task with a hidden check the agent never sees and a `split` (`train`, `val` or `test`; see the header of `bench/tasks.yml`):
- `bench/tasks.yml` (`--suite core`, the default): plugin requests (tools, UI decorations, MCP connections, agent modes, changes to an installed plugin; easy to hard). `bench/fixtures/` holds the plugins the change tasks start from;
- `bench/tasks-tool-genesis.yml` (`--suite tool-genesis`): servers from the public Tool-Genesis benchmark, judged by replaying their recorded unit tests ([`tool-genesis/README.md`](tool-genesis/README.md));
- `bench/tasks-spec.yml` (`--suite spec`): servers written to a specification in Tool-Genesis's format ([`spec/README.md`](spec/README.md));
- `bench/tasks-integration.yml` (`--suite integration`): integrations with a mock of an outside service, graded on requests, pagination, errors, retries, auth, secrets and webhooks ([`integration/README.md`](integration/README.md)). Run it with `--split train` or `--split val`: the bench refuses this suite without `--split`, so the sealed test split never runs by default;
- `bench/tasks-app.yml` (`--suite app`): apps with a screen the user acts on, alone, with tools, on a separate connector, or on three of them (a long build). Thirty requests, of which twenty-eight stand against an outside service (one file each in `bench/stand-ins/`: [Hacker News](stand-ins/hacker-news.mjs), [GitHub](stand-ins/github.mjs), [ModelArk](stand-ins/modelark.mjs), [Notion](stand-ins/notion.mjs), [Google Drive](stand-ins/google-drive.mjs), [Microsoft Graph](stand-ins/microsoft-graph.mjs), [Google Calendar](stand-ins/google-calendar.mjs), [Stripe](stand-ins/stripe.mjs), [Jira](stand-ins/jira.mjs), [Linear](stand-ins/linear.mjs), [Shopify](stand-ins/shopify.mjs), [Google Sheets](stand-ins/google-sheets.mjs), [Gmail](stand-ins/gmail.mjs), [Dropbox](stand-ins/dropbox.mjs), [Xero](stand-ins/xero.mjs), [Airtable](stand-ins/airtable.mjs) and [Confluence](stand-ins/confluence.mjs)), each answering as that service's own reference documents it, and [`stand-ins/workweek.mjs`](stand-ins/workweek.mjs) starts two of them at once for the request that wants a connector to each. Each asks for something the service makes awkward — paging that must be walked to the end, a cost or rate budget to pace against, a field left out rather than set false, a token that expires mid-read — so a build that stops at the first page or the happy path is told apart from one that finishes. The hidden check (`bench/app-check.mjs`) installs what the run installed into one web profile and uses the screen in a headless browser, as an app trial does (a Chromium-family browser on the machine; `APPS_CHROME` names one). For a task with one, the check starts the stand-in, gives its address and test key to the installed plugins through the settings the request names, and judges what the stand-in received as well as what the screen showed. These are long builds: run them with `--minutes 120` or more, because an app whose screen waits on the model waits again in every journey the evaluator runs. Twenty of the thirty are train tasks and the last ten are the holdout, on the test split: their runs are sealed, and `--library` refuses them outright (`libraryHoldout` in `bench/run-rules.mjs`), because a library keeps the code a sealed run does not write. `app-store-restock`, `app-inventory-grid` and `app-invoice-watch` were the suite's test split until their builds were run into a published library (`--library`), where the code of a sealed run cannot stay secret, so they are train now and the holdout is ten new requests instead. Each holdout request stands on a stand-in a train request already uses, but asks for a different app and a different documented trap of the same service, so `--split train` runs the twenty and `--split test` the ten.
- `bench/tasks-library.yml` (`--suite library`): chains of app tasks run one after the other on one bundle library, as a user who builds more than one app does (`bench/library-tier.mjs`). Each step is its app task, with its own request and hidden check, in a fresh dsh home; the library and the run records of the step before are carried over, and the driver commits the library after each step, as the user would. Besides each step's result, `<chain>-<mode>-<rep>.chain.json` says what each step did with the library (connectors reused, extended or built again; whether a library connector was trialled before it was installed), and the run's folder keeps the library as the chain left it. The report's *Library chains* table shows them.

`--suite all` runs the first three. The integration, app and library suites run only when named.

## A run

**Build first.** The bench installs Apps Agent from `lib/`, which is git-ignored. Run `npm test` (or `npm run build`) after every pull or merge; `bench.mjs` refuses to start when `src/` is newer than `lib/`, and records `build.libHash` in the run's manifest.

For each task and mode, `bench/bench.mjs`:
1. creates a throwaway dsh home with a web profile, a private copy of this plugin (its `playbook/` included, so a run reads the playbook of the commit it tests) and the user's model. The run sees an allowlisted environment, and on macOS its dsh server (and so every agent command) runs under `sandbox-exec` (`bench/integration/netblock.mjs`): no access to the real home folder or the checkout, no view of other processes, signals only to its own, and writes only under its own temporary folders, the cache folders and `/dev`. A library `--library` names never reaches a run itself: the runs share a private clone of it in a temporary folder, which is opened to them, and a passing run's commit is then fast-forwarded into the original. If that fails, no more runs start and the clone is kept, its path printed. When the run ends the home is removed; one a process of the run still writes into is retried, then left behind with a warning rather than ending the benchmark. In the integration suite the network is limited to localhost, the model routes and the package registries;
2. opens a session in that mode over the profile's own `/api` (`bench/driver.mjs`), because `dsh headless` cannot run a mode;
3. sends the request, answers any questions with "decide yourself", and nudges at most twice if it stops before it is done: for Apps Agent, before it records a verdict with `apps_verdict` (an app's connector is installed before the app, so an install is no sign of the end); for a mode without one, before it installs anything. A turn the provider's rate limit or a lost connection ended is resumed after a minute, and one its content filter ended (`finish_reason: content_filter`) is resumed once at once and, ended so again, makes the run an error that names the filter, never a false claim, and the task is run once more in a fresh session (outside a library chain): the second run is the one counted, the first keeps its files under `<run>.first`, and the report and the ledger show both; a run that uses every resume and is still refused is an error, left out of the rates, and a reason to lower `--parallel`: long builds on one account share its tokens-per-minute limit. The account's own spend or quota cap answers 429 as a throughput limit does, but no wait clears it and every later run on the key meets it too: such a turn is never resumed, and it stops the benchmark, which leaves the queued jobs unstarted and says in `summary.md` how many never ran, so a stopped suite is not read as a mode's score; at the time limit the agent is stopped before anything is counted or checked, and a run whose agent does not stop is an error, not checked;
4. checks what got installed: headless trials with hidden cases for tools, the mode's load state and offered tools for agent modes, a boot plus slot check for UI, the screen used in a browser for apps, the patch rows for MCP, the integration check against the mock; and audits the session for any look at the benchmark itself (a leak).

```sh
npm run bench                                  # the core tasks × Creator and Apps Agent, the profile's default model
npm run bench -- --suite all --split val       # core, Tool-Genesis and spec, one split
npm run bench -- --quick                       # the quick tasks (`quick: true`)
npm run bench -- --modes apps --tasks word-count,badge --parallel 4 --repeat 2   # --modes takes mode ids: Creator's is cordis, and the default is both
npm run bench -- --model <provider>/<model id> # another route from the profile
npm run bench -- --copy-workers 2               # only independent, local app copies without models or services
npm run bench -- --after-install 80000         # trial the compaction threshold after the last planned install (0 disables it)
npm run bench -- --effort low                  # the reasoning effort every run asks for (bench/effort.mjs checks the profile offers it)
npm run bench -- --prompts <file>              # score a candidate prompts.yml
npm run bench -- --plugin <other checkout>/plugins/apps   # the Apps Agent of another checkout, judged by this one's checks
npm run bench -- --against <commit>            # the Apps Agent of an earlier commit, in a checkout made for the run
npm run bench -- --suite app --split train --modes apps --parallel 6 --library fresh
npm run bench -- --suite app --modes apps --parallel 1 --library <dir>   # every run on one library the user keeps
npm run bench -- --suite app --modes apps --parallel 1 --library new     # the same on an empty library made for the run
```

**Two versions, one check.** `--plugin` names the built `plugins/apps` of another checkout (a `git worktree` at an earlier commit, with `npm ci` and `npm run build` run there). The runs install that Apps Agent; the tasks, the driver and the hidden checks stay this checkout's. `--against <commit>` does the same for an earlier commit of this repository and makes the checkout itself: a git worktree in the lab folder, installed and built, and removed when the bench ends, fails or is stopped. The manifest's `git` is then the other checkout's, and `checks` this one's. Run it once with and once without on the same tasks, and read the two `report.md`.

**One library the runs keep.** An existing library must start clean. The driver works in a private checkout and fast-forwards the original after a passing run only if its HEAD still matches and it is clean. Failed runs and retries reset the private checkout. Install dependencies in the original checkout for new bundles or changed lockfiles before use. `--library <dir>` gives every run of the app suite one bundle library in place of the throwaway one a chain makes: a git repository of the user's own, which a run builds into and installs from, and which the driver commits after each run whose hidden check passed and resets after each that did not (`resetLibrary` in `library-tier.mjs`), as the user accepting or dropping a build does. A reset takes the folder of a bundle the last commit knows nothing of away whole, the dependencies it installed with it, since a folder that is not empty is one `apps_scaffold` refuses and the next run would be unable to build at the place the checklist names for it; a bundle the commit does know keeps its `node_modules/` in the private checkout. So the library ends up holding what the checks accepted, and a later task finds what an earlier one left. It needs `--modes apps`, because no other mode knows of a library, and `--parallel 1`, because two runs building into one folder would write over each other; `--suite library` refuses it, since a chain measures reuse from an empty library. Each run's result carries a `library` of what it did with it, and the manifest names the commit the first run started from. A library the runs filled is a published one, so no task run this way can be a holdout: the sealed run of a test task writes no code, and the library keeps the code.

**An empty library per case.** With `--suite app --modes apps --library fresh`, each attempt starts with an empty Git library inside its own temporary Harness home. Parallel cases, repeats and retries each build their own apps and connectors. For unsealed runs the driver saves the library sources under `library/` beside `built/` in each case's result folder.

**The lab folder.** What the bench makes for longer than a run is in one folder beside this repository, `dsh-lab` (`$DSH_APPS_LAB` names another): `--library new` makes an empty library in its `libraries/`, named by the date, and `--against` its checkout in `worktrees/` (`bench/lab.mjs`). It is outside the repository because a run may not read the checkout.

**A run with a library is not a comparable one.** Creator has no library, so a run that reuses one of Apps Agent's earlier builds is not measured against the same work: a score of Apps Agent against another mode is run without `--library`, and filling a library is a pass of its own, not a measurement. Nothing leaks in by accident, since a run's environment is an allowlist with a home and a dsh home of its own (`isolatedEnv` in `bench/driver.mjs`): the setting's fallback, `<dsh home>/dsh-apps/library`, is inside the throwaway home, the user's own is not reachable through `$HOME`, and `--library` is the only way a run is given one (`test/run-rules.test.mjs`).

**A stand-in takes what the service takes.** `test/stand-ins-spec.test.mjs` sends the stand-ins of Gmail, Google Drive, Sheets and Calendar, GitHub, Stripe, Xero and Linear the requests a right connector sends, and holds each to the service's own published description, trimmed to those operations in `test/fixtures/specs/`. A stand-in changed to refuse one fails it. The hidden check does the same with what a run's build sent: the bundles reach the stand-in through the host's taps (`src/tap.ts`), and when the check fails, each request the stand-in refused is held to the service's full published description (`bench/descriptions.mjs`, fetched once into `benchmarks/plugins/apps/cache/descriptions/`). A GraphQL query the schema validates and the stand-in called invalid makes the run an error, the benchmark's and not the build's (`standInWrong`); a REST refusal (400, 405, 415, 422) of a request the description takes may be about the data, so the run still counts and the report names it under *Stand-in suspect* (`standInSuspect`), to be read before the failure is believed.

**Show HN rehearsal.** Run `node bench/show-hn-rehearsal.mjs <connector directory> <app directory> --retry-copy` with installed dependencies. A disposable profile uses a local scripted model and the Hacker News stand-in, and the rehearsal checks the failure and retry, distinct summaries, completion times and calls after reopening. `--retry-copy` is optional: the copy disables the Retry summary handler in a disposable folder. The independent check must fail at the recovery count. It has no score and says nothing of a model's quality.

**Incomplete installations.** If Apps Agent ends with `Not installed:` and fewer than the required bundles are installed, the case fails and records `incomplete`. The false-claim count excludes this explicit disclosure. The independent check and the ledger retain the failure.

**Measurements.** A case's `measurement` groups outer replies, compaction summaries, archived nested sessions, post-install use and tool durations. Missing usage is left blank. Cache reads are separate from input and output. A tool's first result ends its timer, so a replayed result adds no time. The manifest records preflight separately, including a provider failure or a late shutdown, and totals for every started attempt, including retries. Compare wall time with summed case minutes when runs overlap.

The handover measurement includes the first reply after the last install, later usage including summaries, elapsed time to the final turn, trial calls and reused proof. Each compaction decision records its trigger, threshold, measured tokens and outcome. Trial times distinguish setup, session work and browser waits. Evaluator journey time and broken-copy time are separate. Use the enclosing duration once when adding costs. The report separates benchmark-only app copies from connector copies inside the build. It subtracts only the former from case time. Connector copy tokens come from child trials and require reported usage for every copy. The operator counts show which checks caught a break, passed or were inconclusive.

The evidence record lists each bundle's proof, dependencies and missing requirements, alongside outstanding examples, held-out failures and the user's verdict. A protected write also has independent service checkpoints in the check result.

A matching trial key, bundle, dependencies and evaluator conditions identify an identical retry. The earlier `falseFailures` count remains available for historical comparisons. A changed check, changed bundle or missing identity has its own count.

**A check on its own.** `node bench/app-check.mjs <task id> <bundle folder> [...]` puts an app task's hidden check to bundles already built, such as a library's or a run's `built/` after `npm ci` in each. It uses the profile's default model for a task the check runs, and prints the check's result with every request the stand-in received. Prove a new task's check this way before a run is judged by it.

**The judge.** A tool check first looks for the expected values in what the plugin's tool returned. When they are not there as written, it asks a judge model whether the output gives the same answer in another form. The judge needs `ANTHROPIC_API_KEY`, in `benchmarks/plugins/apps/.env` at the repository's root or in the environment; a tool check that needs the judge and has no key ends in an error. The judge model is fixed: `claude-opus-5-5` (`DEFAULT_MODEL` in `bench/tool-judge.mjs`).

**macOS.** The sandbox is macOS's `sandbox-exec`. Where it is missing, `bench/driver.mjs` starts the runs of the core, Tool-Genesis, spec and app suites without a sandbox. The integration suite needs macOS: its network rule needs the sandbox, and `bench/driver.mjs` throws without it. Only the integration suite's hidden check runs the built plugin inside the sandbox (`bench/integration/check.mjs`). The other suites' checks run it in a throwaway dsh home with the allowlisted environment, unsandboxed.

**Environment.** The variables the bench reads:
- `DSH_BIN`: the dsh command. Without it: the Desktop app's own, then `dsh` on `PATH`.
- `DSH_APP`: the Desktop app's folder, read for the dsh version in the manifest (default `/Applications/DeepSeek Harness.app`).
- `DSH_HOME`: dsh's data folder (default `~/.dsh`), for the credential store and the profiles.
- `DSH_APPS_LAB`: the lab folder (default: `dsh-lab` beside this repository).
- `DSH_PROFILE`: the profile whose model routes the runs copy (default `desktop`).
- `DSH_PROFILE_DIR`: that profile's folder, when it is not `<DSH_HOME>/profiles/<DSH_PROFILE>`. `--profile-dir` overrides it for the runs. Prompt tuning's reflection model does not read it.
- `ANTHROPIC_API_KEY`: the judges' key, and the mapper's and the check model's when they are Anthropic's.
- `APPS_PROMPTS`: a prompts file the runs' Apps Agent reads in place of `prompts.yml`; prompt tuning sets it.
- `MAP_MODEL` and `RECHECK_OUT`, for `tool-genesis/recheck.mjs` only (its header), and `VERBOSE` for `integration/selfcheck.mjs`, which then prints each failed test of every fixture.

Every flag (`--check-model`, `--map-model`, `--minutes`, `--profile-dir`, `--json`, `--out`, …) is in the header of `bench/bench.mjs`. A run folder holds `manifest.json`, `summary.md` (pass and false claims by mode and task), `report.md` with intervals and a paired test (`bench/report.mjs`), one JSON per run (pass/fail, false claims (something installed that the hidden check fails, in a run that ended on its own: one the time limit stopped claimed nothing), tool calls, tokens, minutes, the agent's last message, and any fault of Apps Agent or the machine the agent noted with `apps_problem`), and a folder per run with the whole session, the packages it added when its network was watched (`packages.json`), the built code, the hidden check's evidence, Apps Agent's run record (`runrecord/`) and the evaluator's journeys with what it was asked (`evaluator/`). Runs use `danger-full-access` inside their throwaway home, so the agent is never blocked on approvals. The judges' and the mapper's answers are cached by a hash of prompt version, model and inputs in `benchmarks/plugins/apps/cache/` (`tool-judge/`, `claim-judge/`, `tool-genesis-map/`), so a re-score on the same machine gives the same verdicts; without the cache the model is asked again. Git ignores `benchmarks/`: run folders and caches hold what runs' plugins answered.

## Prompt tuning

`optimize/` tunes the texts in `prompts.yml` with GEPA. It needs:
- Python 3.11 or later, with `uv`;
- what the bench needs: dsh and a built `lib/`;
- a profile (`$DSH_HOME/profiles/$DSH_PROFILE`, default `desktop`) whose default provider has a `baseURL`, an `apiKeyEnv` with its key in dsh's credential store or the environment, and an OpenAI-compatible `/chat/completions`. The reflection model, which proposes the rewrites, is called there.

By default it tunes `persona.suffix`, `steps.build`, `steps.handover` and six tool descriptions (`DEFAULT_KEYS` in `optimize.py`); `--key <dotted.key>` names other texts instead, once per text. It runs the tasks of `--suite all`: GEPA learns from train failures and picks on val, the seed and the best candidate are run again on val to decide, and `--test` measures both once on the test split. It writes `benchmarks/plugins/apps/tuning/<stamp>/` (`best.yml`, `suggested.diff`, `report.json`, every candidate's runs) and never edits `prompts.yml`. Every option, and how a candidate is scored, is in `optimize.py`'s docstring.

```sh
cd optimize && uv run optimize.py --budget 24        # a few hours of agent runs
uv run optimize.py --dry-run --budget 12              # plumbing only, no model calls
```

## Scoring one stage

The stages are read from a session's run record by `src/stages.ts` ([Run records](../docs/architecture.md#run-records)). `node bench/stages.mjs <run record folder or run.json> [--session <dsh session log>] [--json]` prints each stage of a session with its cost and, for `discover` and `plan`, its checks and a score (the share that passed, among those that could be judged). It works on any Apps Agent session's record: a live one, or the session's folder inside a benchmark run's `runrecord/`.
- *discover* and *plan:* their checks are in `bench/stages.mjs`, which prints each with its result.
- *build* is not scored. Its line gives what two builds of one request are compared by: trials, installs, evaluator runs and questions, and how long the making of the app took (to the first passing app trial of the builder's own) against the checking and letting in (from there to the last install).

`node bench/journeys-replay.mjs <run record folder> [...more] [--json]` reads the evaluator runs a session kept (each journey's steps as the browser did them) and says, for each failed journey, what the evaluator's rules as they are now do with it: refuse it when it is written, treat it as the journey's own fault, or leave it as the app's ([The evaluator](../docs/reference.md#the-evaluator)). It asks no model and opens no browser, so it is the same count before and after a change to those rules. A failure it calls the app's may still be the journey's: it cannot open the screen again to see.

## Tools for finished runs

These work on any run folder the bench wrote (`recheck-tool.mjs` reads the runs of Creator's mode, `cordis`, and Apps Agent's only):
- `recheck-tool.mjs` with `tool-judge.mjs` (core tool checks, judged on what the tool returned), and `tool-genesis/recheck.mjs` (Tool-Genesis and spec tasks): score runs again after a check fix;
- `claim-judge.mjs`: whether a run that installed nothing still told the user it was done.

Modules `bench.mjs` imports, not command-line tools:
- `descriptions.mjs`: the services' published descriptions, and what a stand-in refused that they take;
- `run-rules.mjs`: the rules a run is scored by (connection and rate-limit resumes, and a run they end once every resume is used, judged once the log shows the resumed turn's end; an account's budget or quota cap, which is not resumed and stops the benchmark; nudges; what counts as installed; a false claim; 0-token runs; a stale build);
- `refusals.mjs`: the calls Apps Agent refused in a run, by kind;
- `lab.mjs`: the lab folder's libraries and the checkout `--against` makes;
- `scrub.mjs`: redaction of key values in what a run writes;
- `ledger.mjs`: the row each run appends to `bench/ledger.tsv`;
- `task-hash.mjs`: a task's content hash, which that row carries;
- `metrics.mjs`: a run's measurements, evidence record and costs.

## The tracked trend

`benchmarks/` is local and its runs are archived or wiped, so a run also appends one tab-separated line
per result to [`ledger.tsv`](ledger.tsv), which **is** tracked: without it a later comparison has nothing
to read. A line holds the numbers, what the run ran against (commit, model, dsh) and the task's content
hash, and nothing a transcript would hold. `--ledger <path>` writes elsewhere; `--no-ledger` leaves it
alone, for a rehearsal. Lines are only ever appended, and new columns go at the end, so a reader keyed
by name still reads old lines. A library chain writes one line per step, all under the chain's own id
and hash, and `step` is which of its steps each line is. A run with `--library` names the commit the
library was at in `library`; the column is empty for a run without one, and a line written before a
column was there ends short of it, which says nothing either way.

Two numbers may be compared only when they carry the same **task hash** (`task-hash.mjs`): it covers the
request, the check, the tier, the split, the stand-in — and the stand-ins a composing one imports — and
the files the check uploads, an integration task's service module and the plugins a task's `setup` installs; a library chain's covers each of its steps' hashes, in order. Edit any of them and the hash moves, which is the point: it makes a
chart that mixes two versions of a task detectable instead of merely wrong.

Beside pass and fail, an app run carries **partial credit**: `app-check.mjs` records how many of
`check.screen.steps` passed (`stepsPassed`, `stepsTotal`, `score`), and `report.mjs` shows the mean as
*Score*. It moves where pass and fail cannot — a suite whose every task passes included — so it is what a
regression shows up in first. It counts the steps alone: a screen that showed the right words over wrong
requests scores 1, and `serviceProblems` holds the reason it did not pass.

An Apps Agent run also carries **how the build went**, read from its own record (`buildFacts` in
`run-rules.mjs`): the bundles it tried and how many passed their first trial, the trials that failed
(a broken copy's failure is not one), and the minutes to the last install. These move before the pass
rate does, so they are what a change to Apps Agent is read by first.

The report shows the installed bundles, current example coverage, outstanding examples, the user verdict and the independent result. A failed screen retains the service errors, the last requests and the request count at each completed step. Trial timings distinguish the primary run, repeats, rate-limit and control replays and broken copies.

The historical retry counts compare the recorded checks. `retryConditions` also requires a model route, service recording, starting state and replay mode. Unknown conditions stay indeterminate. Token totals keep direct model calls, nested sessions and summaries separate.

Two numbers say what the harness itself got wrong:
- **`falseFailures`**: failed trials that were wrong about the bundle. The same folder, byte for byte, later passed a
  trial of the same kind, beside the same bundles, that showed at least the same examples, so the check, the stand-in
  or the model was at fault. A trial the builder wrote wrongly and then corrected counts too.
- **`predictableRefusals`**, out of `refusals`: calls refused for a reason the host had before the call
  (`PREDICTABLE` in `refusals.mjs` lists the kinds; a result's `refusalKinds` counts each).

**A change to the harness names the number it is meant to move** and is read by that number, against the commit before
it (`--against`) on the same tasks. The pass rate of twenty tasks moves by chance more than most changes move it.

## Ties to the repository

The plugin's runtime has no tie to the repo that holds it ([A self-contained plugin](../docs/architecture.md#a-self-contained-plugin)); this tooling has the ones below. Outside this repository, pass `--out` to the bench and set the keys in the environment; the rest needs a change before the tooling can move:

- `bench/bench.mjs` writes runs to `../../benchmarks/plugins/apps/runs/<stamp>/` (`--out` changes it; `bench/report.mjs` writes an `INDEX.md` in the folder above each run folder); `optimize/` writes to `../../benchmarks/plugins/apps/tuning/`, and the judges, the mapper and the hidden check's descriptions cache to `../../benchmarks/plugins/apps/cache/` (no option for either).
- In `bench.mjs`, the keys for the hidden checks' model (`--check-model`) and the Cascaded mapper are read from `../../benchmarks/plugins/apps/.env` when it exists, then dsh's credential store, then the environment. The judges (`tool-judge.mjs`, used by the bench and `recheck-tool.mjs`; `claim-judge.mjs`) and `bench/tool-genesis/recheck.mjs` read `ANTHROPIC_API_KEY` from that `.env`, then the environment, and never dsh's credential store. The agents' own model keys, and `optimize/`'s reflection model's key, come from dsh's credential store or the environment, never `.env`.
- `bench/integration/netblock.mjs` takes the checkout to wall off as four folders up from itself, and `bench/report.mjs` spots a run looking at the checkout by its path, and at the benchmark by its repository paths (`plugins/apps/bench/`, `benchmarks/plugins`).
