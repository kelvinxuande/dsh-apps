# The installer

Apps Agent (dsh-apps) and dsh-whitelabel for people who are not developers, on an Apple silicon Mac: no Homebrew, git, Node, build or clone of this repo. Why it works this way is in [distribution](../docs/distribution.md).

| File | What |
|---|---|
| `install.sh` | Installs both plugins into the Desktop profile from a release; run again, it updates them |
| `uninstall.sh` | Removes them |
| `test.sh` | Tests both end to end against a throwaway home and a local web server |

## What `install.sh` does

1. When DeepSeek Harness is not in `/Applications`, downloads the current stable release named by DeepSeek's update feed (`download.deepseek.com/dsh-desk/feeds/mac-arm64/stable-mac.yml`), checks it against the feed's sha512, and copies it in. It is DeepSeek's signed app, unchanged.
2. When the app has no Desktop profile yet, opens it once and waits for it to make one (the user may need to pass a first-run screen; it waits five minutes). The app has to make it: `dsh plugin add` on a profile that does not exist yet makes a bare one with no web UI.
3. Quits the app: dsh will not change the Desktop profile's plugins while it runs.
4. Checks that both tarballs are reachable, before it changes anything.
5. Copies the profile's `package.json`, `pnpm-lock.yaml` and `cordis.patch.yml` to `~/.dsh/apps-installer/backups/<time>/`.
6. Runs the app's own `dsh plugin --profile desktop add <release URL>/dsh-apps-<version>.tgz <release URL>/dsh-whitelabel-<version>.tgz`, which also adds both to the profile's bundle list, and checks that it did. On any failure it puts the backed-up files back (a `pnpm-lock.yaml` the failed install made new, and `node_modules`, are left).
7. Reopens the app, and says what to do next: a model provider's key and a model in Settings → Models, then the Apps Agent mode.

It changes `~/.dsh` and, in step 1 only, `/Applications`; never the app itself, and never the user's settings (`cordis.patch.yml`). It runs as the user and refuses root (`sudo`).

`uninstall.sh` quits the app, takes the same backup, runs `dsh plugin --profile desktop remove` for whichever of the two is installed (which also takes them out of the bundle list) and reopens the app. It restores no backup: the install changed nothing that `remove` does not undo, and a backup from before the install would undo whatever the user changed since. The backups stay, for a person helping the user.

## Running it

```sh
sh install.sh --from <URL> --version <x.y.z>   # the folder the tarballs are in, and their version
sh uninstall.sh
```

`--no-open` leaves the app closed at the end. `DSH_APP` and `DSH_HOME` move the app and the dsh home. A release carries both scripts, its `install.sh` with the release's address and version written in by `.github/workflows/release.yml`, so it runs with no options: `curl -fsSL <release>/install.sh | sh`. A copy without them refuses to run without `--from` and `--version`.

## Testing it

```sh
npm run test:installer     # at the repo root; or installer/test.sh
```

It packs both plugins from their built `lib/` (run `npm run build` first), serves the tarballs on `127.0.0.1`, writes a profile shaped like a fresh Desktop one into a throwaway home, and runs both scripts with `DSH_APP` pointing at a stand-in app whose `dsh` links to the installed one. The stand-in never runs, so the scripts neither quit nor open the real app. It checks that the packed plugins hold no private detail (`scripts/check-public.mjs`: a build can write the builder's own path into `lib/`), the refusals, that a missing release changes nothing, the bundle list after an install, an install run twice and an uninstall, that the user's settings are untouched, that a copy of the profile composes with both plugins and no patch that misses its target, and that the backup exists. It needs Node, npm, the npm registry (pnpm fetches the plugins' dependencies) and DeepSeek Harness installed.

Not covered by `test.sh`:

- **Piped from `curl`**, the way a published release's one line runs it: `test.sh` runs each script from a file (`sh install.sh`).
- **The app download**, which fetches the whole app: run it by hand after a change to step 1.
- **Opening, waiting for and quitting the real app.** `bootstrap.sh` opens, waits for and quits the app the same way, except that it names the app by its bundle id where these scripts use its path.
- **Booting with the plugins** is checked by composing the profile, not by starting it.
