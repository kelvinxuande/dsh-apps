# Apps and connectors

Apps Agent builds complete apps for end users on dsh, such as a document scanner (OCR), a transcription tool, or an image or video generator, and the **connectors** those apps need to outside services. A connector is a plugin bound to one outside system (WhatsApp, HubSpot, a ModelArk model), and every connector an app adds is reused by later apps.

An app is a bundle of its own that uses separate connector bundles, all proven by the same gates. Pieces are modular, and dsh's own services do whatever they can; the playbook's *Modular, and on dsh* ([SKILL.md](../playbook/apps-playbook/SKILL.md#modular-and-on-dsh)) owns that rule and lists the services.

| Part | What | Built with | Proven by |
|---|---|---|---|
| Connectors | The outside systems the app uses. Named, never copied in. Reused when one exists; otherwise Apps Agent builds it first, through the gates | kind `tool`; `mcp` or `mcp-server` when the playbook's rule says so | A task trial against a stand-in; kind `app` when it ships its own key form (`credential: true`), since the form is a screen the user acts on; `profile: "web"` when it needs a service headless lacks (a webhook route, `schedule`) |
| Mode | The app's persona, allowed tools and skills, when it needs its own | the rows kind `mode` writes, added to the app's patch | A mode or app trial with `require_tools` and `forbid_tools` |
| Logic | What the app does with its connectors: one function that the screen's route and the agent's tool both call | kind `app` | The app trial's `task`, with `with` naming the connectors |
| Screen | What the user acts on (a form, an upload area, a results view), opened from the app's tile on [the Apps page](#the-apps-page) and calling the host half through its route | kind `app` | The app trial's `screen` steps, after the trial has opened the tile |
| Name and icon | The app's own, in its bundle. dsh-whitelabel brands the whole Harness, not one app | `package.json`, `locale/`, `icon.svg` | `apps_check` |
| Acceptance examples | Inputs with expected results (`apps_plan` asks for 3 to 5 for an app or a connector), approved by the user before the build | the plan step, recorded with `apps_plan` | They become the trial's task and screen steps; each must be named by a passing trial before the app installs ([install gate](reference.md#install-gate)) |

## The Apps page

With Apps Agent turned on, the sidebar has an item **Apps** directly below Plugins. It opens a page that lists the apps installed and turned on: a search field and a **Build an app** button, then a row for each app with its icon in a box, its name, one line about it and **Open**, in as many columns at least 420 px wide as fit. The search keeps the rows whose name or description holds every word typed. A row is the app's tile: it opens its app in a large panel over that page; the sidebar stays in view and usable. This is where an app's screen belongs: the panel spans the main column (up to 1120 px), so a long result has room.

It is Apps Agent's browser half, `client/apps.js`: plain JavaScript with no build step, read when the app starts (restart Desktop after editing it).

| What | How |
|---|---|
| The sidebar item | A registration in dsh's `sidebar.panellist`, order 5: Plugins is 0, Automation tasks 10 |
| The page | A registration in dsh's `main` under the key `dsh-apps.apps`, the same text as the sidebar item's id. It declares a slot of its own, `dsh-apps.apps` |
| An app joins | By registering its screen in `dsh-apps.apps` with its package name as `id` (the name the Uninstall button hands to dsh's plugin manager) and its title as `label`. A line of description and an SVG icon ride on the component as `App.app = { description, icon }`, because dsh keeps only `id`, `order` and `label` from a registration. An app with no icon is shown as two letters |
| A trial of an app | `apps_trial` kind `app` puts the page alone into the trial's profile (the same browser half under the same package name, with a host half that does nothing: `src/apps-page.ts`), opens the Apps item and the app's tile, then does the steps it was given. Its result lists those two steps first. A missing tile is reported as that, with the registration to write |
| An app that is not on the page | `apps_trial` does not try the plan's app (role `app`) until its screen registers in `dsh-apps.apps`. A connector whose key form is tried on the Plugins page is not held to this, nor is a single plugin with a small control (kind `ui`) |
| An app leaves | dsh removes a plugin's registrations when it is turned off or uninstalled under Plugins, so the tile goes with it and comes back with it. The page keeps no list of its own |
| Uninstall | The open app's bar has an **Uninstall** button, and each tile a small bin icon that does the same, shown when the pointer is over the row or the key focus is on it (always, on a touch screen). It asks first, then makes the call the Plugins page makes (`remote.pluginManager.removeBundle`) for that package alone: the connectors the app uses stay installed, and so do saved keys and the bundle's folder in the library. When dsh refuses, the bar says why and offers the app's page under Plugins. The same bar, with the same offer, shows after an uninstall that takes effect only at a restart: it says the app will be gone when the Harness is restarted. The page asks dsh for the plugin manager apart from its own needs, so it still loads in a Harness without one. Whether another app still uses a connector is not shown |
| The open app | Stays mounted once opened, so closing the panel and opening it again shows what was there. Leaving the Apps page for a chat or for Plugins unmounts it |
| No apps | The page says so, and its button starts a session in Apps Agent's mode |

`test/apps-page.test.mjs` covers what the page registers, how registrations become tiles, which tiles a search keeps, the page-only bundle and the refusal.
