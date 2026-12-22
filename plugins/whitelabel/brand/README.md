# Brand

The one place that says what this product is called and what it looks like. The plugin's client bundle (`npm run build`) and `../desktop/build-desktop.mjs` both read it.

As shipped, `appId`, `homepage`, `contactUrl` and `copyright` in `brand.json` are placeholders: text containing "Your Product", "Your Company" or "yourcompany", or an `.example` address. The Desktop build refuses to run until you fill them in; the sidebar plugin does not need them.

As shipped, `logo.svg` is the dsh-apps mark, the Pair, and `logo: "logo.svg"` puts it where dsh shows DeepSeek's whale. To use your own, replace `logo.svg`. Both builds refuse `"logo.svg"` while the file is missing.

| Field | Used for |
| --- | --- |
| `logo` | `"logo.svg"` (as shipped; a `brand.json` without the field means `"dsh"`): `logo.svg` (below) replaces dsh's own marks, which are DeepSeek's (sidebar, new-chat page, and in the Desktop build the app icon). `"dsh"` keeps DeepSeek's marks: fine on your own machine, not for an app you give to others. The plugin treats any other value as `"dsh"`; the Desktop build refuses it |
| `name` | Sidebar name (when dsh doesn't report its build version; else in the version's tooltip), the logo's accessible label, app name, window titles, menus, browser title, all UI text that said "DeepSeek Harness". Starts with a letter or digit; then letters, digits, spaces, `.`, `_` and `-` only |
| `headline` | Optional. The line on the new-chat page, in place of dsh's "Into the Unknown" (in every language). Left out, dsh's own line stays. |
| `slug` | Lowercase letters, digits and hyphens: installer file names and the `User-Agent` sent to model APIs |
| `appId` | macOS bundle id of the unsigned Desktop build (reverse DNS, e.g. `com.yourco.app`) |
| `homepage` | URL in the model-request `User-Agent` (must be https) |
| `contactUrl` | Settings "contact us" link (must be https) |
| `copyright` | Your copyright line, shown next to the MIT notice |

`logo.svg`: a square SVG. Use `currentColor` for the parts that should follow the light/dark theme. It also becomes the favicon and app icon, so keep it legible at 16 px. For a separate, full-colour app icon, add `icon.png` (1024x1024); it too is used only with `logo: "logo.svg"`.

Trademark: DeepSeek's [brand guidelines](https://github.com/deepseek-ai/deepseek-harness/blob/main/BRAND_GUIDELINES.md) ask that a project's name not contain "DeepSeek Harness", recommend "DSH" for a name that shows the tie, and ask that its brand materials not be used in a way that suggests endorsement. The Desktop build refuses a `name` that contains "DeepSeek Harness".
