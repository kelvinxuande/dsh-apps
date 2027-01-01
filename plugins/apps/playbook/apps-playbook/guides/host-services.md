---
title: The Harness's own services
use_when: the bundle needs something of the Harness itself — state that outlives a restart, an attachment, background work, a route, its own settings — and no entry covers it
checked: 2026-12-13
dsh: '>=0.2.2-rc.3 <0.3.0'
sources:
  - "The running Harness's own documentation, as shipped in 0.2.2-rc.3: the `dsh-doc` skill's `references/packages.md` (the generated catalogue of loadable packages) and `references/locate-docs.md`, and the READMEs of `@deepseek-ai/dsh-storage`, `@deepseek-ai/dsh-storage-domain`, `@deepseek-ai/dsh-attachment` and `@deepseek-ai/dsh-jobs`. Marked [dsh]."
  - "Apps Agent's own builds of the apps in the benchmark's app suite (`bench/tasks-app.yml`, all train). Marked [build]."
  - "The decision of this plugin's maintainers. Marked [decided]."
---

What a bundle can ask the Harness for, and the one file to read for each: the Harness ships its own
documentation, so none of this has to be worked out from the code that implements it.

## Choose

| The need | What answers it | Where to read |
|---|---|---|
| The screen calls its host half | `webServer`, a route the bundle registers | Already written by `apps_scaffold` kind `app`: keep the route and change what it does |
| State that outlives a restart | `ctx.storageDomain` | `@deepseek-ai/dsh-storage-domain`, *Use this package*, and *Do* below |
| A file or an image kept and shown again | the attachment service | `@deepseek-ai/dsh-attachment` |
| Work that goes on while the agent carries on | the jobs service | `@deepseek-ai/dsh-jobs` |
| Asking the Harness's model something | the `llm` service | [Calling the Harness's model from a plugin](model-calls.md) |
| The user's own key for a service | the credential store and a form of the bundle's own | `apps_scaffold` kind `tool` with `credential: true` writes both |
| Settings of the bundle's own, that the user may change | a Schemastery `Config` the bundle exports | `apps_scaffold` kind `tool` with `settings: true` writes one; *Settings* below |

## Do

### Read the Harness's own documentation

- **The catalogue of everything loadable.** dsh's own `dsh-doc` skill holds
  `references/packages.md`: every package a bundle patch can name in a row, by family, one line
  each, and whether its row takes `config`. It is generated from the Harness's manifests, so it is
  true for the Harness you are in. Start there when you do not know which package owns a thing. [dsh]
- **One package's own README**, at `<the running dsh>/node_modules/@deepseek-ai/<package>/README.md`,
  which `read` opens inside Desktop's `app.asar` as if it were a folder; the README, and a `src/` file it sends you to, are all you open there. Each has a *Use this
  package* section with the calls, the configuration the row takes and the errors it throws. `src/`
  is the contract where the README sends you to it; `lib/` is built code and answers nothing a
  README does not. [dsh]
- **What is mounted here.** A README says what a package offers once its rows are in the
  composition. `cordis_inspect_list` says what this Harness has mounted now, and
  `cordis_inspect_query` reads a live service's own methods. [dsh]

### Saved state

The one most builds reach for, and the one whose shape is least guessable. [dsh]

- **It is not the session log.** `storageDomain` holds records that must survive a restart and stay
  valid against a schema. It is host-side only, and no part of it is what the model sees.
- **Three rows, not one.** The hub (`@deepseek-ai/dsh-storage`), a backend
  (`@deepseek-ai/dsh-storage-json` keeps JSON under a `root` it is configured with) and the domain
  form (`@deepseek-ai/dsh-storage-domain`, whose `backend` names the default route). The domain form
  is what a consumer uses, and it waits for its backend, so row order is not a failure.
- **The owning bundle declares its domain once**, with `defineDomain({ name, version, tables })`
  over zod record schemas, and exports it. A bad name, or a version that is not a non-negative
  integer, fails at module load.
- **A consumer opens it and keeps the handle**: `await ctx.storageDomain.open(spec)`, then
  `domain.table('<table>').put(id, record)` (durable before it resolves), `.get(id)` (synchronous,
  from memory), `.update(id, record => …)`. Close it with `domain.close()` in the disposer of the
  effect that opened it.
- **Its failures have names to act on**: `backend-not-found` (the route names a backend no row
  mounts), `form-not-mounted` (a read before the domain row loaded), `invalid-record` (a stored
  record fails its schema, naming the table and the key), `missing-key` (an `update` on nothing),
  `closed` (any use after close).
- **What an app's screen keeps is the user's:** the screen writes it through its own route, never
  the operation it shares with the agent's tool. The recipes guide's *State that outlives a restart*
  has both halves as tested code.

### Settings

What the user may change about the bundle: an address to point at a test server, a cap, a default.
Not the user's key, which belongs in the credential store (`apps_scaffold` kind `tool` with
`credential: true`). [dsh]

- **`apps_scaffold` with `settings: true` writes the `Config` and a test that changes it.** Take
  that file and change the rows; there is nothing to look up. Its import is
  `@deepseek-ai/schemastery`, which the Harness ships. [dsh]
- **A row is a type, a default and a description**, and the description is what the user reads:
  `Schema.object({ baseUrl: Schema.string().default(DEFAULT).description('…') })`. The types a
  bundle needs are `string`, `number`, `boolean`, `array`, `dict` and `object`; `.required()` makes
  a row the user must fill. The package's own README
  (`<the running dsh>/node_modules/@deepseek-ai/schemastery/README.md`) has them all. [dsh]
- **The row's `config` in the bundle's patch is what the `Config` validates**, and the user's
  profile patch wins over the bundle's own. A setting the user must give is named under what you
  need from them, not defaulted to something that silently works. [dsh]
- **dsh draws no form from a `Config`.** The user changes it in their profile's patch, so a
  connector that needs the user to type something (a key, an address) needs a screen of its own:
  that is what `credential: true` writes. [dsh]

## Don't

- **Don't read `lib/`, or a backend's source, for a method's name.** The README has it, and the
  driver you find may not be the one this composition routes to. [dsh]
- **Don't probe with `ELECTRON_RUN_AS_NODE` node one-liners** for what `cordis_inspect_query`
  answers about a live service, or for what a README says. [build]
- **Don't go looking for how settings are declared.** A scaffold with `settings: true` has written
  one in the bundle you are holding. [build]
- **Don't list `@deepseek-ai` to find out what exists.** The generated catalogue is the list, with a
  line saying what each package is for. [build]
- **Don't copy a service's code into the bundle.** Ask for the service with
  `ctx.inject([...], scoped => …)` and call it. [dsh]
- **Don't plan an app around a service you have not seen in `cordis_inspect_list`.** [dsh]

## Fallback

- **The service a need wants is not mounted here**: say so under what you need from the user, and
  plan the app without it. An app's own data then goes in the session's workspace, never the
  bundle's folder, whose fingerprint a written file changes, and the plan says so. [decided]
- **The catalogue names no package for the need**: it is not something the Harness does. Use
  `dsh-doc` and `cordis_inspect_query` on the live services once, and if the need stands, it belongs
  to the bundle's own code or an outside service with a connector. [decided]

## Prove it

- **A trial, not a reading.** A service's README is how it is called; that the app uses it right is
  shown by a passing `apps_trial` of the bundle, as for anything else. [decided]
- **State that outlives a restart is proven across one**: a trial that writes through the screen,
  then reads the value back after the app is opened again, is what shows the record was durable and
  not held in memory. A trial that only writes and reads in one go proves nothing about storage. [decided]
