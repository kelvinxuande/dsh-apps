# dsh-apps

**Apps Agent** is an agent mode in DeepSeek Harness (dsh), listed after Creator. It builds apps for end users on dsh, the connectors to outside services those apps need, and single plugins, and it installs only what it has shown to work: it checks each bundle, trials it in a throwaway dsh home, and installs only a bundle whose trial passed. If it cannot make one pass, it says so instead of claiming success. Creator, dsh's own builder mode, installs what it builds without a trial.

The mode has its own persona and workflow, its own `apps_*` tools, an install gate, a record of every session, an **Apps** page for what it built, and a playbook of what it has built and proven before.

## Install

It needs dsh `>=0.2.2-rc.3 <0.3.0 || >=0.3.0-0 <0.4.0` and Node 22.19 or later.

```sh
npm ci && npm run build
dsh plugin --profile <name> add link:<this folder>
```

In the Desktop app, use the repository's `scripts/bootstrap.sh` or its [installer](../../installer/README.md) instead. Restart the app; **Apps Agent** is then listed after Creator.

## Use

Pick the Apps Agent mode and ask for an app, a connector or a plugin. Apps Agent pins down the request, looks in the bundle library for what it built before, researches each outside service, and writes a plan for you to agree to. It then builds, checks and trials each bundle, installs only what passed, and asks you to try the result. An installed app opens from the **Apps** item in the sidebar.

To have Apps Agent reuse its work, give it a **bundle library**: a git repository of your own, linked at `~/.dsh/dsh-apps/library` or named by the mode's `library` setting ([where Apps Agent looks](docs/reference.md#the-bundle-library)). Apps Agent builds into it; you review and commit.

The mode's settings (`library`, `checkLibrary`, `integrations`, `unsandboxedTrials`, `verifier`, `evaluator`, `look`, `hideTools`, `hideSections`) and the environment variables it reads are in the [reference](docs/reference.md#settings-and-environment); they are named here too, for a reader of this page, and `test/mode.test.mjs` keeps the two lists in step. The `apps-compact` row takes `afterAgreement`, `afterInstall` and `limit` ([When a chat is condensed](docs/reference.md#when-a-chat-is-condensed)).

## Documentation

| Read | For |
|---|---|
| [Glossary](docs/glossary.md) | Tool, plugin, bundle, role, connector, app and kind: what each means |
| [How Apps Agent works](docs/architecture.md) | A build from request to install, the playbook, run records, and how the mode is made from Creator |
| [Reference](docs/reference.md) | Each tool, the bundle library, the plan and checklist, scaffold and trial kinds, the install gate and guards, settings and environment |
| [Apps and connectors](docs/apps.md) | What an app is made of, and the Apps page |
| [Benchmark](bench/README.md) | How Apps Agent is measured against Creator, and prompt tuning (`optimize/`) |
| [Changelog](../../CHANGELOG.md) | What changed in each version |

## Development

`npm test`, `npm run build`, `npm run watch` and `npm run e2e` run in this folder. The plugin is self-contained ([what that takes](docs/architecture.md#a-self-contained-plugin)); the repository's rules are in [its development guide](../../docs/development.md).

## License

[Apache License 2.0](LICENSE); see [`NOTICE`](NOTICE).
