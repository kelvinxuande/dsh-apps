# Distribution

[Setup](development.md#setup) is for developers. Releases are the only channel: both plugins are `private` in their `package.json`, so neither is ever published to npm. People who only want to use Apps Agent get both plugins, pre-built, from the installer ([`installer/`](../installer/README.md)), on an Apple silicon Mac with the stock DeepSeek Harness app. A `v*` tag makes a draft GitHub release (`.github/workflows/release.yml`): both tarballs, a copy of `install.sh` that names them, and `uninstall.sh`, so that once a maintainer publishes it a user runs one line, `curl -fsSL <release>/install.sh | sh`. With the stock app, whitelabel shows the dsh build version where the DeepSeek wordmark was; the renamed Desktop build is not part of this.

**Why it works without a developer's tools.** The app carries its own `dsh` command (`Contents/Resources/runtime/cli/bin/dsh`) and its own pnpm, and `dsh plugin --profile <name> add <spec>` hands its arguments to that pnpm. Each plugin is self-contained and carries its own patch, so a pre-built tarball is all a user's machine needs. `installer/test.sh` checks this on every push ([*Testing it*](../installer/README.md#testing-it)), including that `remove dsh-apps dsh-whitelabel` takes both out again, which is the whole uninstall.

**Where an install changes things.** Only `~/.dsh`, never the app. The app is signed by DeepSeek and updates itself, so a change inside `DeepSeek Harness.app` would break its signature and be undone by the next update; `~/.dsh` survives updates.

**Signing.** None, which is why the installer is a script run from Terminal: `curl` does not quarantine what it fetches. Signing and notarization need an Apple Developer ID; see whitelabel's *Limitations*.
