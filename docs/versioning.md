# Versioning

Both plugins carry one version, the release's, and a release is the tag `v<version>` on `main`. `npm run check:version` (run by `test.yml` and `release.yml`) holds the two `package.json` and lockfiles to one version, and a pushed tag to that version.

The number says what an update does to **what Apps Agent already built for a user**: the bundles in their profile and their bundle library.

| Change | While `0.x` | From `1.0` |
|---|---|---|
| **Breaking:** after the update a bundle Apps Agent built before, left as it is, no longer loads, loses its tile or its key, or can no longer be reused from the library without a new trial | minor (`0.1.x` → `0.2.0`) | major |
| A new ability, or a change to how Apps Agent builds that leaves earlier bundles as they were | patch | minor |
| A fix | patch | patch |

What a built bundle and its entry rely on, so a change to any of these is breaking:

- the Apps page's contract: the slot `dsh-apps.apps`, and a registration's `id`, `label` and `App.app`; and what a scaffolded app carries in its own files, the look kit's root class `apps-kit` and its chunk `client.kit.js` on dsh 0.2.2-rc.5 and later (registered as the package's chunk, a factory returning `{ css, icons }`);
- the names a user's setup or an entry holds: the folder `<dsh home>/dsh-apps/` (the library link and the run records), `DSH_APPS_LIBRARY`, the mode's preset id `apps`, and the `apps_*` tool names;
- the bundle library's layout (`connectors/`, `apps/`, `plugins/`, each bundle's entry and stand-in beside it) and the entry format the playbook's `entry-format.md` sets;
- how a bundle's fingerprint is computed: a `proven` entry names it, so a new method makes every entry stale;
- the names of the mode row's settings in `preset/mode.yml` (`library`, `checkLibrary`, `integrations`, `unsandboxedTrials`, `verifier`, `evaluator`, `look`, `hideTools`, `hideSections`) and of the `apps-compact` row's (`afterAgreement`, `afterInstall`, `limit`), and the fields of whitelabel's `brand.json`;
- the plugins' package names (`dsh-apps`, `dsh-whitelabel`): an install under the old name must be removed before one under the new name goes in;
- the lowest dsh version in `engines.dsh`: raising it leaves users of an older app without the mode.

Nothing before the first published tag is supported: no code or doc carries what an unpublished tree wrote. The first published version is the one the two `package.json` hold at that tag; the numbers below it were never released.

Not breaking: Apps Agent's prompts, tools, checks, trials and gate, however much they change, since they act on the next build; the run records' format, which nothing outside Apps Agent reads; and the benchmark tooling.

## Releasing

The version in the two `package.json` is the next release's: a change that calls for a higher one raises it in its own commit, not when the tag is pushed. To release:

1. In `CHANGELOG.md`, rename *Unreleased* to `## [<version>] - <date>` and start a new *Unreleased*. `release.yml` takes the release notes from that section and fails without it.
2. Tag that commit `v<version>` on `main` and push the tag. `release.yml` tests the tree, packs both plugins and drafts the release.
3. Read the draft on GitHub and publish it. Nothing is downloadable before that.
