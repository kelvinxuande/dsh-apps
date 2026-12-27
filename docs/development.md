# Development

How to work on this repository, by hand or with an agent: setting up a machine, the layout, the commands, how the Desktop app loads the plugins, and the rules.

## Setup

Needs an Apple silicon Mac with [Homebrew](https://brew.sh), and Python 3.11 or later on the PATH for Apps Agent's tests (macOS's own is older: `brew install python`). Everything else is installed for you.

1. Clone and bootstrap (any folder works):
   ```sh
   git clone https://github.com/kelvinxuande/dsh-apps ~/workspace/dsh-apps
   ~/workspace/dsh-apps/scripts/bootstrap.sh
   ```
   `bootstrap.sh` does every step and is safe to rerun:
   - installs Node.js 22.19+ and the Desktop app (Homebrew cask `deepseek-harness`) if they are missing;
   - if Desktop has no profile yet, opens it once so it creates one; quits Desktop, because dsh won't change plugins while it runs;
   - sets the repo's commit hook (`git config core.hooksPath .githooks`; run it yourself in a clone you do not bootstrap), installs each plugin's locked dependencies (`npm ci`), then builds and tests the plugins;
   - starts your `profiles/` from `profiles/example/` when you have none, copies it into `~/.dsh`, links the plugins into the profile and `~/.dsh/skills` to `skills/`;
   - runs `npm run doctor` and reopens Desktop.

   `--skip-tests` and `--no-open` shorten it.

   **On a machine that already uses dsh,** the first run merges the example into three files: the Desktop profile's `package.json` (its bundle list and dependencies) and `cordis.patch.yml` (model provider, default model and the app's own settings), and `~/.dsh/cordis.patch.yml` (the privacy rows for every profile: analytics, feedback upload and the registry probe off). A value both name, the default model say, is set to the example's, and the push prints each one it changed; what only your file has is kept, and named. It also wants `~/.dsh/skills` to be a link to this clone's `skills/`: a real folder there is left alone and `doctor` fails until it is moved. It keeps one `.bak` of each file it changes. To keep your values where they differ, copy them into `profiles/desktop/` and `profiles/home/` before the first run.

   **The example names one provider and model,** BytePlus ModelArk in `ap-southeast`, the one this repository is tried with. Name your own in `profiles/desktop/cordis.patch.yml`; its comments say what each row is for.
2. Optional, so that Apps Agent reuses what it built before: give it a bundle library, a git repository of your own that it builds into, and link it where Apps Agent looks. Without one Apps Agent builds in the session's working directory and reuses nothing.
   ```sh
   mkdir -p ~/workspace/my-apps-library/{connectors,apps,plugins} && git -C ~/workspace/my-apps-library init
   mkdir -p ~/.dsh/dsh-apps && ln -s ~/workspace/my-apps-library ~/.dsh/dsh-apps/library
   ```
   The author's own library, [dsh-apps-library](https://github.com/kelvinxuande/dsh-apps-library), is laid out the same way; its README says how to use a clone of it instead.
3. Enter your API keys in Desktop (Settings → Models). `doctor` names any key that is missing. A key is stored in dsh's own credential store under the name the profile's `apiKeyEnv` gives (the example's is `BYTEPLUS_MODELARK_API_KEY`), never in this repo.

Check it works by opening Desktop: the **Apps Agent** mode is listed after Creator, the sidebar has an **Apps** item below Plugins, and it shows the dsh build version where the DeepSeek wordmark was, with the logo in `plugins/whitelabel/brand/logo.svg` where the whale was. `npm run doctor` checks the setup at any time and changes nothing; it prints a fix for each failure.

## Day to day

| To | Do |
|---|---|
| Change a plugin | Keep `npm run watch` running (at the root it watches every plugin). Desktop picks up changes in a second or two, with no restart, except the Apps page ([*Commands*](#commands)). Run `npm test` before committing |
| Pull changes | `git pull` and `./scripts/bootstrap.sh`: it installs locked dependencies, tests, pushes `profiles/` into `~/.dsh` and runs doctor |
| Change settings in the app | Run `npm run profile:pull` before the next `profile:push` or `bootstrap.sh`. A push merges your `profiles/` into the live files: what you added in the app (a provider, a model, an app Apps Agent installed) is kept, but a value both files name is set back to your `profiles/`' (the push prints each one). Git does not track your `profiles/` ([details](#how-loading-works)) |
| Change settings in the repo | Edit your `profiles/`, run `npm run profile:push` (quit Desktop first if you changed `package.json`), restart Desktop. A change every clone should start from goes in `profiles/example/`, with no path or ID of your own |
| Add a skill | Create `skills/<name>/SKILL.md` (*Rules*), and add `!skills/<name>/` to `.gitignore` so git tracks it. It shows up in the next session, with no build. A skill only one plugin's mode should see belongs in that plugin instead. A skill of your own goes in `skills/` too (dsh reads one user root, and it is this folder); git ignores it |

## Branches

Work goes on `main`, in this repository and in dsh-apps-library alike. A release is a tag on `main`, so what has been vetted is the latest tag, not a branch.

- **Maintainers commit and push to `main`:** commit small, then `git pull --rebase` and `git push`. Several people or agent sessions can share `main` this way. Never force-push.
- **Everyone else opens an issue:** pull requests from outside are not accepted ([CONTRIBUTING.md](../CONTRIBUTING.md)).
- **Risky or experimental work** goes on a short-lived branch, as a pull request into `main`; merge it when CI passes. GitHub deletes the branch.
- **The library:** commit only the bundles and entries to keep; other builds stay uncommitted or go to a throwaway library.

## Layout

| Path | What | Read |
|---|---|---|
| `plugins/apps/` | **dsh-apps**: the Apps Agent mode, its Apps page (`client/`), its playbook (`playbook/`), and its benchmark and tuning tooling (`bench/`, `optimize/`) | `plugins/apps/README.md`, `plugins/apps/docs/`, `plugins/apps/bench/README.md` |
| `plugins/whitelabel/` | **dsh-whitelabel**: brand name and logo in dsh, and the renamed Desktop build (`desktop/`) | `plugins/whitelabel/README.md` |
| `docs/` | This guide, [versioning](versioning.md) and [distribution](distribution.md) | |
| `docs/brand/` | The logo, the README header and social preview, and the brand guide | `docs/brand/README.md` |
| `profiles/example/` | The tracked start of a profile, with `CHECKOUT` where a clone's path goes. Your own `profiles/desktop/` and `profiles/home/` start from it and are not tracked | [*How loading works*](#how-loading-works) |
| `skills/` | Skills loaded in every mode, through dsh's user skill root `~/.dsh/skills`, a symlink to this folder | *Rules* |
| `installer/` | The installer for people who are not developers, and its test | `installer/README.md` |
| `scripts/` | `bootstrap.sh`, `doctor.mjs`, `profile-sync.mjs` and its test `profile-sync.test.mjs`, the three checks (`check-public.mjs`, `check-docs.mjs`, `check-version.mjs`) and `dsh-release.mjs` (the plugins against another dsh version) | Each script's header; [*Commands*](#commands) |
| `.githooks/pre-commit` | Runs `check:public` and `check:docs` before every commit | *Rules* |
| `.github/workflows/` | `test.yml` (tests and checks on every push to `main`, pull request and `v*` tag), `dsh-release.yml` (daily: the plugins on a new dsh release, an issue when they fail or Creator's preset changed) and `release.yml` (a `v*` tag: a draft GitHub release) | Each workflow's header |
| `.github/dependabot.yml` | Weekly dependency pull requests, except the `@deepseek-ai` packages (the dsh pin) | Its header |
| `AGENTS.md`, `CLAUDE.md` | Pointers to this guide for coding agents | |
| `benchmarks/` *(made when used, not in git)* | Where the benchmark tooling writes runs and reads keys. Never edit a run's recorded output, and never commit anything from it | `plugins/apps/bench/README.md` |

## Commands

Run at the repo root. Each plugin's own commands (`npm install`, `npm test`, `npm run build`, `npm run watch`) also run in its folder alone.

```sh
./scripts/bootstrap.sh # new machine or after git pull (Setup; --skip-tests, --no-open)
npm run doctor         # read-only check of the setup, with a fix for each failure
npm run install:all    # npm ci in each plugin
npm run build          # each plugin's build, into its lib/
npm test               # each plugin's tests (Apps Agent's need python3 3.11 or later on the PATH), then the scripts' (scripts/*.test.mjs)
npm run watch          # every plugin's watcher, for live reload while editing
npm run profile:pull   # copy live ~/.dsh settings into your profiles/
npm run profile:push   # merge profiles/ into ~/.dsh, pointing the plugins' link: and hmr paths at this clone and ~/.dsh/skills at skills/ (-- --replace: write the files whole)
npm run check:public   # no tracked file holds a private detail
npm run check:docs     # docs name only what is in the tree and hold no build stories; every script is named somewhere
npm run check:version  # both plugins and their lockfiles name one version (with an argument, a tag's: v<version>)
npm run test:installer # installer/install.sh and uninstall.sh against a throwaway home (build first)
```

The Desktop app hot-reloads each plugin's rebuilt `lib/` through the profile's `hmr` roots. Apps Agent's browser half (`plugins/apps/client/`, the Apps page) is plain JavaScript with no build step, read when the app starts: restart the Desktop app after editing it.

## How loading works

- `~/.dsh/profiles/desktop/package.json` lists the plugins in `dsh.profile.bundles` and points `dependencies` at this clone with `link:` paths into `plugins/`.
- `~/.dsh/profiles/desktop/node_modules/` holds a symlink per plugin into the same folders, made by pnpm (`dsh plugin --profile desktop install`). `profile:push` runs that when `package.json` changed or a link is missing or points elsewhere; dsh refuses while Desktop is open. Moving a plugin folder without a push afterwards makes dsh fail to boot that bundle with a module-not-found error.
- `profiles/desktop/cordis.patch.yml` holds the `hmr` reload roots (each plugin's `lib/`) and config rows for dsh's own bundles (model providers, default model, UI settings). Each plugin's own rows live in that plugin's `cordis.patch.yml`.
- The `link:` and `hmr` paths are absolute paths to this clone. `profile:push` rewrites them to wherever the clone is (the example writes `CHECKOUT` there), and `profile:pull` copies them back as they are live.
- Skills are not a profile row: dsh's agent presets scan the user root `~/.dsh/skills` by default, and `profile:push` makes that a symlink to `skills/` here. It leaves a real `~/.dsh/skills` folder, or a working link to somewhere else, alone: move that away, then push again.
- **Your `profiles/` is yours.** Git ignores `profiles/desktop/` and `profiles/home/`; the first `profile:push` on a machine copies each missing file from `profiles/example/`.
- `profile:push` merges each file into the live one, because the app writes them too: rows and list items with an `id` (a row, a provider's model) are matched by it, other lists are joined, and where both files hold a value yours in `profiles/` wins. It reads YAML with `plugins/apps`' `yaml` dependency, so install the plugins first. Nothing is removed by a merge: to drop a row, delete it from your `profiles/` and push with `npm run profile:push -- --replace`, which writes each file whole. A push keeps one `.bak` of each file it changes (the next push overwrites it). `dsh --profile desktop --dump-config` does not work here: dsh refuses it because the Desktop app manages this profile. Check the files instead: the bundle list in `~/.dsh/profiles/desktop/package.json` and the links in its `node_modules/`; then open **Plugins** in the app.

### Adding or removing a plugin

The plugin list is written in each of these places. `bootstrap.sh` and `doctor.mjs` find plugins under `plugins/*/` by themselves; `scripts/dsh-release.mjs` also reads Apps Agent's own `package.json` and `upstream/` by path, since the dsh pin and the copy of Creator's preset are Apps Agent's.

- `profiles/example/desktop/package.json` (`bundles` and `dependencies`) and `profiles/example/desktop/cordis.patch.yml` (the `hmr` roots), and your own copies of both
- `PLUGINS` in `scripts/profile-sync.mjs`, `scripts/dsh-release.mjs` and `scripts/check-version.mjs`, and the folder names in `scripts/profile-sync.test.mjs`
- the root `package.json` scripts (`install:all`, `build`, `test`, `watch`)
- `PLUGINS` in `installer/install.sh` and `installer/uninstall.sh`, and in `installer/test.sh` the folder names (the version check and the pack loop) and the package names its checks look for
- the `npm ci` lines in the `plugins` and `installer` jobs of `.github/workflows/test.yml`, the two `npm install` lines of `.github/workflows/dsh-release.yml`, and the `npm ci` lines, pack loop and tarball names of `.github/workflows/release.yml`
- the plugin's `npm` entry in `.github/dependabot.yml`
- the lists a reader sees: the *Which part* options of `.github/ISSUE_TEMPLATE/bug_report.yml`, `SECURITY.md` (the versions to report, and the scope), the table in `README.md` and `README.zh-CN.md`, the root `package.json` description, the opening lines of `CHANGELOG.md`, `installer/README.md` (and the tarball names in its steps), the `remove` line in `docs/distribution.md`, the message in `installer/uninstall.sh` when neither is installed, the package names in `docs/versioning.md` and in *Rules* below, and the description in `skills/dsh-apps-repo/SKILL.md`

To add one, create `plugins/<name>/` as a self-contained package (*Rules*) and add it in each place. To remove one, delete its folder and drop it from each place; pnpm leaves the plugin's old symlink in `~/.dsh/profiles/desktop/node_modules/` (`prune` does not clear it), so delete that link by hand. Either way, quit Desktop and run `npm run profile:push` (to remove one, `npm run profile:push -- --replace`, since a merge keeps the live rows).

### Raising the dsh pin

The pin is the exact version of `@deepseek-ai/dsh-tools` in `plugins/apps/package.json`: the dsh the plugins are built and tested against. `node scripts/dsh-release.mjs move <version>` points each plugin's `@deepseek-ai` dependencies at another version and deletes its lockfile, and changes nothing else. The rest is by hand, in the same commit:

- `npm install` in each plugin, which writes its lockfile again;
- `npm run upstream:refresh` in `plugins/apps`, with the installed app on that version: it copies Creator's preset from the app;
- the playbook's guides and the service table in its `SKILL.md` (*Modular, and on dsh*), when dsh's major or minor version changed: check each again and update its `checked` and `dsh`;
- each plugin's `engines.dsh` and cordis peer range, when the new version falls outside them, written as npm reads them: a pre-release such as `0.4.0-rc.1` satisfies a range only through a comparator with a pre-release of the same `x.y.z`, so add a set such as `|| >=0.4.0-0 <0.5.0`. Raising the lowest dsh version is breaking ([versioning](versioning.md));
- the lists Apps Agent reads from dsh's packages, checked against the new version: `SHIPPED_MODES` in `src/trial.ts` and `ROW_TOOLS` in `src/mode-scaffold.ts` ([what each is](../plugins/apps/docs/reference.md#settings-and-environment));
- the docs that write a dsh version out: the range in `CHANGELOG.md`, `plugins/apps/README.md` and `plugins/apps/docs/reference.md` when `engines.dsh` changed, and the example version in `plugins/whitelabel/README.md` and `.github/ISSUE_TEMPLATE/bug_report.yml`;
- `npm test` at the root.

## Rules

- **Apps Agent builds the apps and connectors; agents working on this repo build Apps Agent.** Don't write an app, a connector or a playbook entry here in Apps Agent's place (a playbook guide, general guidance with its sources, is the maintainers' to write). When Apps Agent fails at one, find the general cause, fix Apps Agent (its tools, checks, trials, prompt or playbook rules), and have Apps Agent build it again. Exceptions: test fixtures, benchmark stand-ins, scaffold templates, and throwaway experiments, which are never installed or counted as Apps Agent's work.
- **Keep each plugin self-contained.** Everything a plugin needs at runtime is in its own folder, and it never reads the repo root, `profiles/`, `skills/` or another plugin, so it installs into any dsh profile and could move to a repository of its own ([what that takes](../plugins/apps/docs/architecture.md#a-self-contained-plugin)). Each plugin carries its own `LICENSE` and `NOTICE`, because its packed tarball ships without the root's. The root scripts only run each plugin's own scripts, and the root is not an npm workspace: a workspace would share one lockfile and hoist dependencies out of the plugins' folders. Something only one plugin's mode uses (Apps Agent's playbook, say) belongs in that plugin, not in `skills/`. The benchmark tooling's few ties back to this repo are listed in `plugins/apps/bench/README.md` (*Ties to the repository*); add no new ones.
- **Who writes the playbook.** It has three parts with different owners, kept apart so each can change on its own schedule. *Rules* (`SKILL.md`, and `plan-form.md` and `entry-format.md` beside it: the plan form, the entry format, what `proven` takes) are tied to the plugin's code and tests: change them with the code, in one commit, and keep `test/playbook.test.mjs` passing. *Guides* (`guides/`) are maintainers' and agents' to write: each rule cites a source (dsh's docs or source, outside guidance, this plugin's code and tests, a maintainer's decision, or what Apps Agent's sessions were seen to do, stated as the behaviour, never as a result or a count), and none claims a trial. A guide's `checked` is the date it was last checked and its `dsh` the range it holds for; each source names the version it was read on. It is checked again when dsh's major or minor version changes ([*Raising the dsh pin*](#raising-the-dsh-pin)). *Entries* (`templates/`, `patterns/`, and the library's bundle entries) are written only by Apps Agent's own builds; never write or edit one by hand. A change to a `proven` bundle is no exception, a rename across the library included: Apps Agent trials the bundle again, or its entry goes back to `proposed`. A fingerprint is never rewritten to fit. Setting an entry back to `proposed`, with a line that says why, is the one edit a maintainer makes, and with it they remove each `evidence` item the entry or its run record does not bear out (a trial of another fingerprint, a fingerprint cut short, a twin run before its trial), so that no entry names a proof it lacks. There are two removals, each deleted with its index row: an entry a change to the code has made untrue (it describes behaviour the code no longer has, or a check now refuses what it warned of), the commit naming that change; and a pattern a maintainer has folded into a guide, which names it among its sources, in the same commit. The playbook is in the plugin by decision ([*The playbook*](../plugins/apps/docs/architecture.md#the-playbook)).
- **What Apps Agent builds lives in the bundle library, not here:** a repository of its own, which Apps Agent builds into and never commits; the user does ([where Apps Agent looks, and what a commit means](../plugins/apps/docs/reference.md#the-bundle-library)).
- What Apps Agent should produce, separate plugins that use dsh's own services first, is in `plugins/apps/playbook/apps-playbook/SKILL.md` (*Modular, and on dsh*).
- Keep each plugin's `package.json` name stable (`dsh-whitelabel`, `dsh-apps`); the profile's bundles and patch rows address them by name.
- Never edit `~/.dsh` by hand when a file in your `profiles/` mirrors it: pull, edit here, push.
- A new skill is `skills/<name>/SKILL.md` with `name` (matching the folder) and `description` frontmatter, optional `whenToUse`. Nested `**/SKILL.md` is not discovered; a loose `.md` at the top of `skills/` is read as a flat skill, so keep notes inside a folder.
- **Every tracked file is fit to be read by anyone.** No home folder, model endpoint ID of an account, key, private e-mail address, or word of your own list (an employer, a machine name: `.check-public-words`, which git ignores); nothing from `benchmarks/` (git ignores the folder). `npm run check:public` looks at the files, and the pre-commit hook runs it; nothing looks at the history, which is public too. When it finds a new kind of private detail, add a rule to `scripts/check-public.mjs`; never an exception for a file.
- **One version for both plugins**, raised by the rule in [versioning](versioning.md).
- **Docs say what is true now, not how it came to be.** A README, a guide to the repo, a script's header or a code comment states the behaviour and the reason for it. The story (what a build or a run showed, when, how often) goes in the commit message, what changed in a line of `CHANGELOG.md`, and numbers nowhere, and a removed file takes its mentions with it. `npm run check:docs` refuses the mechanical cases (its header lists them); the rest is the reviewer's. When review finds a new kind, add a rule to `scripts/check-docs.mjs`. The playbook follows the same rule: a rule gives its reason, not the story of the build that showed it; a guide's `sources` name where a rule comes from in a line each, and an entry's *Prove it* is the one place that cites trials.
- `README.zh-CN.md` is a translation of `README.md` down to *Install*, plus its *Contributing* and *License*; change both in one commit. The other docs are in English only.
- Put each topic in one file and link to it from the others. Docs and code comments never list work to do or link to an issue; work to do lives in issues (bug reports, app requests, and the ones `dsh-release.yml` opens). A limit that is part of how something works today stays in the docs beside what it limits, said as a fact with no promise (`yet`, `so far`, `until`). A change a user would notice adds a line to `CHANGELOG.md`, under *Unreleased*, in the same commit.

### Rechecking the local library

Build the Apps plugin first. From the repository root run `npm run library:audit` for catalog and reuse status. The separate `npm run library:verify -- --all --jobs 2` command uses the configured library or a sibling checkout. Pass `--library /absolute/path` to select a different checkout. Install locked dependencies before checking. Desktop and its browser tooling must be available. Model-backed cases can consume model credits.

The library's `verification.yml` lists the dependencies, training case and unique source replacement for each broken copy. The verifier checks package locks, source structure and sandboxed package tests before running each app with its connectors. Word Count currently has no package suite. Its screen and mutation checks still run. Each broken copy must load and fail the specified expectation. An unrelated crash earns no credit. The original folders stay intact.

- Use `--plan` to see the browser queue, `--bundle jira` to include consumers of a connector, or `--local-only` for package checks.
- Use `--resume` or `--changed` after edits or an interruption. Both skip matching successful cases. Run `--due-days 7` weekly to include expired successes. No timer is installed. Run `--all` after changing the host, dependencies or trial infrastructure outside the hashed inputs.
- Add `--stage-failed` to copy failing cases and dependencies into a separate repair library under the run directory. Give that library and failures.json to the Apps Agent. Check the copy again using `--library` and review the diff before bringing back individual fixes.
- Add `--digest-checks` for six extra Show HN package mutations. These run even with an empty browser queue.
- Add `--live-read` for two public Hacker News GETs and offline replay through the connector. It runs independently of the browser queue. Other operations stay pending. Authenticated reads require a scoped adapter and permission for the specific account and operation. Writes and billable calls require an isolated test resource, an explicit action limit and a cleanup plan. The command cannot perform these operations.

The printed run directory contains report.json, per-case results and fingerprints. The review section includes previous matching runs. Pending live checks do not fail the local gate. Inspect live status separately. These reports support review only. Native Apps Agent trial records and human review are still required for promotion. No command here changes trust, commits a bundle or installs it in a user profile.
