# dsh-whitelabel

Your product name and logo in DeepSeek Harness, from one place: [`brand/`](brand/README.md). It has two parts, and they read the same brand files:

| Part | Path | What |
|---|---|---|
| dsh plugin | `src/`, `cordis.patch.yml` | Fills dsh's sidebar name slot and, with `brand.logo: "logo.svg"`, the sidebar and new-chat logo slots, and switches off dsh's own brand plugin (`ui-brand-official`). Install it into any dsh profile, stock app included |
| Desktop build | `desktop/` | Builds the Desktop app itself under your name, icon and bundle id, from the upstream release |

This project is not affiliated with or endorsed by DeepSeek. "DeepSeek" and "DeepSeek Harness" are DeepSeek's trademarks, and its [brand guidelines](https://github.com/deepseek-ai/deepseek-harness/blob/main/BRAND_GUIDELINES.md) say how a project built on it may use them. If you give a built app to other people, keep `brand.logo: "logo.svg"` and put your own logo in `brand/logo.svg`: `"dsh"` keeps DeepSeek's.

It is self-contained: everything it needs is in this folder (`brand/` is compiled into `lib/`), every command below runs here, nothing in it reads the repository around it, and it installs into any dsh profile with `dsh plugin --profile <name> add link:<this folder>`. In this repo your `profiles/desktop` loads it, set up as the [development guide](../../docs/development.md#setup) says.

## The plugin

```sh
npm install
npm test        # typecheck, build lib/, tests
npm run watch   # rebuild the client when src/client/ or brand/ changes; Desktop reloads it (src/index.ts needs npm run build)
```

The sidebar name shows the running dsh build (e.g. `0.2.2-rc.5-332895e`), with `brand.name` as the fallback. With `brand.logo: "logo.svg"` the logo also replaces the whale tail dsh draws beside a running turn, and `brand.headline` replaces "Into the Unknown" on the new-chat page; dsh has no slot for either, so a style sheet does it, and a dsh that renames those elements keeps its own. The bundle patch also switches off dsh's own DeepSeek provider (`llm-deepseek`), so Settings → Models lists no DeepSeek row; a profile that wants it back sets `disabled: false` on that id in its own patch. Brand files are compiled into `lib/client.js`, so rebuild after changing them.

## The Desktop build

```sh
# in this plugin's folder
npm run desktop:check   # check the edits apply (fast, no install)
npm run desktop         # full build: mac-arm64 .dmg, unsigned
npm run desktop -- --target mac-x64   # an Intel Mac build
```

Other options, after `--`:

| Option | Does |
|---|---|
| `--target mac-arm64 \| mac-x64 \| win-x64` | What to build. Upstream builds a Mac target only on a Mac (`mac-arm64` only on Apple silicon) and `win-x64` only on Windows x64. Windows: see [*Limitations*](#limitations) |
| `--ref next \| alpha \| <version> \| dsh-v<version>` | Which upstream release. The default is `next`; `latest` means `next` too, since upstream's npm `latest` tag is an old release |
| `--apply-only` | Check out and apply the edits, then stop. `desktop:check` is this |
| `--allow-placeholders` | Build although `brand/` still holds placeholder values |
| `--src <folder>` | Where upstream is checked out, in place of `desktop/.upstream/`. The folder is reset hard and cleaned on every run, so the build refuses a git checkout whose `origin` is not upstream's repository |

The full build refuses placeholder values in `brand/` ([brand/README.md](brand/README.md)); `desktop:check` only warns. Both look up upstream's newest release, so both need the network.

The Desktop build needs what upstream needs, which is more than the plugin does: the Node named under `engines` in its `package.json` at the release you build (the plugin itself runs on 22.19), git, npm and corepack (where Node does not bring it, `npm install -g corepack`). The first full build downloads upstream's dependencies, Electron and bundled runtimes: it takes a while and several GB of disk.

## What it changes

| Area | Change |
| --- | --- |
| Name | "DeepSeek Harness" becomes `brand.name` in the app name, Dock, window titles, About/Hide/Quit menus, tray, dialogs, installer text, browser tab title, settings text, CLI help and the agent's identity line |
| Icons | With `brand.logo: "logo.svg"`: favicon and welcome art rendered from `brand/logo.svg`; the app icon from it too, or from `brand/icon.png` if present. With `"dsh"`: upstream's DeepSeek whale is kept |
| Bundle id | `brand.appId` (the macOS bundle id of the unsigned build) |
| File names | Installers and archives start with `<slug>-` instead of `deepseek-harness-` (e.g. `<slug>-<version>-mac-arm64-unsigned.dmg`) |
| Model requests | `User-Agent: <slug>/<version> (+<homepage>)` |
| Settings | Contact link is `brand.contactUrl`; the preview notice in Settings → Models is replaced by neutral text |
| Sidebar wordmark | dsh's own brand plugin (`ui-brand-official`) is switched off in the built app, which also removes the whale on the empty new-chat page. Without this plugin dsh shows its built-in mark and a "local build" label with the version |
| DeepSeek account | No DeepSeek welcome window, top-up onboarding or "sign in to DeepSeek" dialog; set up models in Settings → Models |
| Data to DeepSeek | Product analytics and feedback session-log upload are off by default; plugin-registry ping is off |
| Updates | On macOS, no auto-updater and no mandatory-update checks (an unsigned Mac build ships neither) |
| Legal | Upstream `LICENSE` and `THIRD_PARTY_NOTICES.md` are copied into the app's `Resources/licenses/` (the licence as `DeepSeek-Harness-LICENSE.txt`); About shows your copyright plus "Built on DeepSeek Harness (MIT License)" |

The sidebar and new-chat logos come from the plugin, so install it into the built app as usual. This repository's `scripts/bootstrap.sh` (quit and open, by bundle id) and `scripts/doctor.mjs` look for the stock app's executable name, so with a renamed build quit and open it by hand (`DSH_APP` moves only the path).

## Kept on purpose

- The `dsh` command, `~/.dsh` home folder, `dsh://` links and `@deepseek-ai/*` package names. DeepSeek's brand guidelines suggest "DSH" naming for derivatives, and renaming these would turn upgrades into a fork. The built app shares `~/.dsh` with the stock app, so remove the stock app to avoid two apps fighting over `dsh://` links.
- The words "DeepSeek" where they name DeepSeek's models or API.

## Following upstream

- **The Desktop build** builds upstream's newest `next` release (the `next` npm tag of `@deepseek-ai/dsh-base`), looked up on every run.
- **The plugin** runs on the dsh versions Apps Agent does (`engines.dsh`), the ones it is tested on. Its dsh types are pinned with Apps Agent's and move with them: `node scripts/dsh-release.mjs move <version>` at the root moves both plugins' `@deepseek-ai` packages.

The built app has no auto-updater, so a new release reaches it only when you build again (`desktop:check` first). If upstream moved a string an edit looks for, the run stops and names the edit in `desktop/edits.mjs` to update. Your profiles, plugins, sessions and privacy rows live in `~/.dsh` and carry over.

## Limitations

- Signing and notarization: on macOS 15 and later an unsigned build is not let through by right-click → Open; the first time, open it, then click Open Anyway in System Settings → Privacy & Security. For distribution you need an Apple Developer ID; upstream's signed path also enables its own update feed, so it would need more edits. The installer for users who are not developers ships unsigned too ([distribution](../../docs/distribution.md)).
- Windows. `--target win-x64` runs upstream's Windows packaging on a Windows machine and has not been tried. Three things are known to differ there: the tray icon (`resources/tray-windows.ico`) is not replaced; `brand.appId` is a macOS bundle id and is not applied; and upstream keeps its mandatory-update policy in an unsigned Windows build, so "no update checks" above holds for macOS only.
