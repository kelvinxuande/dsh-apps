<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/readme-header@2x.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/readme-header-light@2x.png">
    <img src="docs/brand/readme-header@2x.png" width="100%" alt="dsh-apps: Not everything should be AI, every time.">
  </picture>
</p>

# dsh-apps

**Not everything should be AI, every time.**

Apps Agent is a builder mode for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh). It reuses what it has already proven and writes only what is missing. Then it trials every new piece in a sandbox and installs only what passes. The agent that builds a piece never decides whether it installs: host code does, after its trial passes.

It is the trust layer for personal software: tools checked by something other than their builder, kept as code you own, and run without a model where none is needed. It runs on your own dsh, your library is a git repository you own, and it works with any OpenAI-compatible model provider, including one you host.

English · [中文](README.zh-CN.md)

<p align="center">
  <a href="docs/brand/components-white-animated.svg"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/components-ink-animated.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/components-white-animated.svg">
    <img src="docs/brand/components-white@2x.png" width="100%" alt="Component diagram: dsh, dsh-apps and dsh-apps-library, and one build from request to reuse">
  </picture></a>
</p>

<p align="center">
  <img src="docs/brand/demo.gif" width="100%" alt="Apps Agent builds Carpark Finder; its blind check catches a bug before install, then SG Weather Now extends and reuses the same data.gov.sg connector (sped up)">
</p>

**dsh** (DeepSeek Harness) is the host: the Desktop app, the agent runtime and your profile. **dsh-apps** is a plugin for it that adds Apps Agent, a builder mode. **dsh-apps-library** is a git repository of the bundles Apps Agent has built, each with an entry that records the trial it passed.

## Why

Generating code is cheap. Trusting it is not.

- **An agent redoes the job every run; software doesn't.** Regenerating is a new gamble every time: each request can bring fresh bugs, and the code looks finished before anything has run it.
- **Most of what you ask for has been built before.** A connector to a service works the same in the next app. It should be reused, not written again.
- **A test that can't fail proves nothing.** So a part is reused without a new trial only when a broken twin of it failed the same trial.
- **The builder never approves its own work.** Your commit to the library is the approval, and Apps Agent never commits.

So Apps Agent uses AI for what is new, and proven code for everything else.

## How it works

1. **Reuse first.** Your *bundle library*, a git repository you own, holds connectors, apps and plugins. The *playbook* holds guides and lessons from past builds. Apps Agent reuses a bundle as it is, changes it for everyone, copies and changes it, or builds new, in that order.
2. **Agree the plan by examples, not code.** Apps Agent proposes the parts and 3 to 5 example inputs with the results you expect. Anyone can judge those, developer or not.
3. **Trial every new piece.** A second agent runs the task in a throwaway dsh home, and a headless browser clicks through the app, against every example.
4. **Twin-check the trial.** The same trial runs on a broken twin, a copy broken on purpose, which must fail.
5. **Gate the install.** If Apps Agent cannot make it pass, it says so. A problem you report later becomes a new example.

Apps Agent runs on dsh's own agent loop and adds a hook to every tool call. That hook holds the guards and the install gate. It also adds its own `apps_*` tools, a playbook only it can read, and a run record of each session. For the detail, see [the architecture](plugins/apps/docs/architecture.md).

## The rule

Nothing installs until its trial passes. A bundle is `proven`, and reused with no new trial, only when the same trial also failed on its broken twin. Each bundle in the library carries a status:

| Status | Means |
|---|---|
| `proven` | The trial passed and the broken twin failed |
| `proposed` | Trialled without the twin, changed since its trial, or only planned |
| `stale` | Proven on a dsh version outside the range now running |
| `retired` | Wrong or replaced; its entry says by what |

A fingerprint is taken of the exact folder; change the code and the proof is void.

## From one developer to a team

The library is a git repository, so a team can share one the same way it shares code. Apps Agent is designed to run on-premise or in your VPC.

## What is in this repository

Two dsh plugins and the settings that load them. They sit on top of a stock dsh install; nothing here forks dsh.

| Plugin | What |
|---|---|
| [`plugins/apps/`](plugins/apps/README.md) | **dsh-apps**: the Apps Agent mode, listed after Creator, and an **Apps** page for what it builds |
| [`plugins/whitelabel/`](plugins/whitelabel/README.md) | **dsh-whitelabel**: your brand in dsh's sidebar and new-chat page, and a renamed Desktop build |

## Install

- **To use Apps Agent:** the [installer](installer/README.md) puts both plugins into the app from a release, with no developer tools ([distribution](docs/distribution.md)). It needs an Apple silicon Mac and a model key in Settings → Models; Windows is not supported. Then open the app: **Apps Agent** is listed after Creator, and the sidebar has an **Apps** item.
- **To work on it:** clone this repository and run `./scripts/bootstrap.sh`, which installs Node and the app if missing, builds and tests the plugins and loads them into the app ([development setup](docs/development.md#setup)).

## Documentation

| Read | For |
|---|---|
| [Apps Agent](plugins/apps/README.md) | What the mode does, its settings, and how it is built |
| [Development](docs/development.md) | Setup, layout, commands, how the app loads the plugins, and the rules for changing this repository |
| [Versioning](docs/versioning.md) | What a version number promises about what Apps Agent already built |
| [Distribution](docs/distribution.md) | How the installer reaches people who are not developers and why it works that way |
| [Benchmark](plugins/apps/bench/README.md) | How Apps Agent is measured against Creator (results are not published) |
| [Changelog](CHANGELOG.md) | What changed in each version |

## Contributing

An issue is the way to help: a bug, an idea, or an app you would like Apps Agent to build. Pull requests from outside are not accepted ([CONTRIBUTING.md](CONTRIBUTING.md)). The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere. Report a vulnerability as [SECURITY.md](SECURITY.md) says, never in an issue.

## License

[Apache License 2.0](LICENSE). Material from other projects, and its licenses, is listed in [`NOTICE`](NOTICE).

This project is not affiliated with or endorsed by DeepSeek. DeepSeek Harness is DeepSeek's own project, and "DeepSeek" and "DeepSeek Harness" are its trademarks. The model providers and services named here (BytePlus ModelArk among them) are named as what the example profile and the installer were tried with; their names belong to their owners.
