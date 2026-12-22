---
title: The look kit and the app's icon
use_when: a screen needs a part the scaffold did not write (a class of the look kit, a theme token, a line icon), or an app's icon must be chosen from the glyphs that ship or drawn
checked: 2026-12-14
dsh: '>=0.2.2-rc.3 <0.3.0'
sources:
  - "dsh's own `dsh-doc` skill, references ui-plugin and practices, and the README of its theme package, as shipped in dsh 0.2.2-rc.3. Marked [dsh]."
  - "The look kit a scaffolded app starts with (this plugin's `src/kit.ts`), drawn from the stylesheet of the Harness's own pages in dsh 0.2.2-rc.5: its theme tokens, radii and type; and the icon rules of `src/icon.ts`, with the glyphs of the Lucide set it ships. Marked [kit]."
  - "Google's Modern Web Guidance, https://github.com/GoogleChrome/modern-web-guidance (guide content CC-BY 4.0), guides tabs and dark-mode rewritten for dsh. Marked [web: guide id]."
  - "Anthropic's `frontend-design` skill, https://github.com/anthropics/skills/tree/main/skills/frontend-design (Apache 2.0), in this guide's words. Marked [design]."
---

The reference half of `guides/screens.md`: what the kit a scaffolded app starts with holds, how to add what it lacks, and the app's icon.

## Do

### The kit's classes [dsh] [kit]

A scaffolded app's `client.js` holds `Screen(...)`, the root the kit's classes work inside; `Icon(name)` for a line icon; and `CopyButton`. The stylesheet and the icons themselves are the app's own, in `client.kit.js` beside it, which the screen fetches when it opens (on a dsh before 0.2.2-rc.5, inlined in `client.js` as `KIT` and `ICONS`). Leave that file as the scaffold wrote it: add a rule of your own in `client.js`.

| Class | For |
|---|---|
| `k-page` | The screen: one centred column, parts one under the other |
| `k-lead` | One line at the top saying what the screen is for |
| `k-card` | A group of related things on the card fill: the input, or a result |
| `k-head` | The top row of a card: its `k-title` on the left, its buttons on the right |
| `k-title` | The heading of a card or a section (`<h3>`) |
| `k-stack` | Parts one under the other inside a card or a form |
| `k-field` | A `<label>` with its control under it |
| `k-hint` | A format hint or a note under a field, or any quiet text |
| `k-error` | What is wrong with a field or an action, in words |
| `k-input` | An `<input>` or `<textarea>` |
| `k-select` | A `<span>` round a `<select class="k-input">`: it draws the arrow |
| `k-check` | A `<label>` with a checkbox and its words side by side, so a click on the words ticks it |
| `k-drop` | A `<label>` that is a drop zone for a file: an icon, a line of text and the `<input type="file">` inside it |
| `k-row` | Buttons or tags side by side |
| `k-columns` | Two or three parts side by side that fall one under the other when the screen is narrow |
| `k-button` | The main action. With `k-quiet` a secondary one, with `k-danger` one that deletes, with `k-small` one in a card's head |
| `k-link` | A link, or a button that reads as one |
| `k-status` | One line saying what is happening or what happened (`role="status"`) |
| `k-result` | Result text the user can select and copy |
| `k-list` | A `<ul>` of rows; each `<li>` is a row with a line under it |
| `k-table` | A `<table>` as wide as its card. A cell of numbers takes `k-num` |
| `k-pairs` | A `<dl>` of names and their values (`<dt>`, `<dd>`): the details of one thing |
| `k-figures` | A row of figures: the few numbers the screen is about |
| `k-figure` | One figure in `k-figures`: its name, its value in a `<strong>`, and a `k-hint` under it when it needs one |
| `k-tabs` | A `<div role="tablist">` of views of the same thing |
| `k-tab` | A `<button role="tab">` in `k-tabs`; `aria-selected="true"` marks the one shown |
| `k-tag` | A small label for a state or a kind |
| `k-empty` | What a card shows before there is anything to show: an icon and a line or two |
| `k-skeleton` | A grey bar where a line of the result will be, while it loads (`aria-hidden="true"`) |
| `k-icon` | An inline line icon (`Icon(name)` in the scaffold draws one) |

- **A figure is a number the user came for,** with its name above it and at most one line of `k-hint` below (the period, the change). Three or four across; a fifth means some of them are a table. A figure is not a way to fill a row: a screen with one number puts it in the result card as text.
- **Tabs are real tabs.** `role="tablist"` on `k-tabs`, `role="tab"` and `aria-selected` on each `k-tab`, `aria-controls` pointing at its `role="tabpanel"`. Left and Right move between tabs, and only the selected tab is in the Tab order (`tabindex="0"`, the rest `-1`). [web: tabs]
- **Icons in the screen** come from `Icon(name)`. The scaffold carries `upload`, `download`, `copy`, `check`, `x`, `plus`, `search`, `refresh-cw`, `trash-2`, `file`, `info`, `circle-alert`, `external-link`, `sparkles`; add another to `ICONS` as the elements of a 24 by 24 line drawing. An icon sits before a button's word or at the top of an empty state, and never stands alone without an `aria-label`.

### What the kit lacks [dsh] [kit]

- **For what the kit lacks, add a rule below it with the same tokens.** `cordis_inspect_query` (`Theme`) lists the live ones.

| For | Token |
|---|---|
| Text; quiet text; the quietest | `--dsw-alias-label-primary`, `-secondary`, `-tertiary` |
| The page; a raised surface | `--dsw-alias-bg-base`; `--dsw-alias-bg-layer-1` to `-3` |
| A hairline between rows; a border round a control or a card | `--dsw-alias-border-l1`; `--dsw-alias-border-l2` |
| What the pointer is over | `--dsw-alias-interactive-bg-hover` |
| A link, a progress bar, information | `--dsw-alias-state-business-primary` |
| Success; a warning; an error | `--dsw-alias-state-success-primary`, `-warn-primary`, `-error-primary` |
| A card's fill; a field's fill | `--dsw-alias-card-fill`; `--dsw-specific-input-major` |
| Corners: a small control; a control; a card | `--dsw-radius-sm` (8 px); `--dsw-radius-md` (12 px); `--dsw-radius-lg` (16 px) |

- Write a token with a fallback, `var(--dsw-alias-border-l2, rgba(128,128,128,0.3))`: the fallback shows only where the token is missing. Any other literal colour is for a drawing: inside `<svg>` markup, on a shape made as an element (`h('circle', { fill: '#247bbf' })`), or on a line whose comment says `artwork`. `apps_check` refuses the rest.
- The kit's sizes are the Harness's own: a control is 36 px high (28 for a small one), a card has 16 px of padding and 14 between its parts, cards are 16 apart, a label is 6 above its control and buttons are 8 apart. Keep to them in a rule of your own. Shadows are dsh's; a card has a border, not a shadow. A fill is flat: no gradient outside a drawing.
- Leave the focus ring alone. dsh draws one on `:focus-visible` from its tokens, and the kit's controls have it; a control of your own takes `outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight)`.

### The app's icon [kit]

The icon is on the app's tile, in the Plugins list, and in the bar of the open app. Every app's icon is one glyph drawn in the same ink, with nothing behind it, so a row of apps reads as one family: ink on a light page, white on a dark one, following the Harness's Light, Dark or Default setting on the Apps page. Only the glyph differs.

- **Name a glyph when you scaffold:** `apps_scaffold` takes `icon`, the name of one of the glyphs below. Pick the one a user would connect with what the app does, not with how it works: `mic` for dictation, not `cpu`. Two apps side by side should not share a glyph.
- **A glyph that ships is the first choice.** They are drawn by hand to one standard (a part of the Lucide set), and a drawing of your own rarely matches them. The names:

  `activity` `alarm-clock` `archive` `arrow-left-right` `at-sign` `audio-lines` `audio-waveform` `award` `banknote` `barcode` `bell` `book` `book-open` `bookmark` `bot` `box` `boxes` `braces` `brain` `briefcase` `bug` `building` `building-2` `calculator` `calendar` `calendar-check` `calendar-clock` `calendar-days` `camera` `captions` `car` `chart-area` `chart-column` `chart-line` `chart-no-axes-combined` `chart-pie` `check` `chevron-down` `chevron-right` `circle-alert` `circle-check` `circle-help` `circle-x` `clipboard` `clipboard-check` `clipboard-list` `clock` `cloud` `cloud-sun` `code` `cog` `coins` `compass` `component` `contact` `copy` `cpu` `credit-card` `database` `dollar-sign` `download` `droplet` `ellipsis` `external-link` `eye` `file` `file-audio` `file-chart-column` `file-check` `file-code` `file-down` `file-search` `file-spreadsheet` `file-text` `file-up` `files` `film` `filter` `fingerprint` `flag` `flame` `folder` `folder-open` `funnel` `gauge` `gavel` `git-branch` `globe` `graduation-cap` `hammer` `handshake` `hard-drive` `hash` `headphones` `heart` `heart-pulse` `highlighter` `history` `home` `hourglass` `id-card` `image` `images` `inbox` `info` `kanban` `key` `landmark` `languages` `layers` `layout-dashboard` `layout-grid` `leaf` `library` `lightbulb` `link` `list` `list-checks` `list-todo` `loader` `lock` `mail` `map` `map-pin` `megaphone` `message-circle` `message-square` `messages-square` `mic` `minus` `music` `navigation` `network` `newspaper` `notebook` `notebook-pen` `notepad-text` `package` `palette` `paperclip` `pause` `pen-line` `pen-tool` `pencil` `percent` `phone` `piggy-bank` `pill` `plane` `play` `plug` `plus` `printer` `puzzle` `qr-code` `receipt` `receipt-text` `refresh-cw` `repeat` `rss` `ruler` `scale` `scan-line` `scissors` `scroll-text` `search` `send` `server` `settings` `share-2` `shield` `shield-check` `shopping-bag` `shopping-cart` `shuffle` `sigma` `signature` `sliders-horizontal` `sparkles` `speech` `square` `square-check` `star` `stethoscope` `sticky-note` `store` `sun` `table` `table-2` `tag` `target` `terminal` `text-search` `thermometer` `thumbs-up` `ticket` `timer` `trash-2` `trending-down` `trending-up` `triangle-alert` `trophy` `truck` `type` `upload` `user` `user-check` `user-plus` `users` `video` `volume-2` `wallet` `wand-sparkles` `webhook` `workflow` `wrench` `x` `zap`

- **Draw your own only when none of them says what the app does.** The scaffold wrote the ink (the `<style>` line) and the group the glyph sits in; leave both lines as they are and write the glyph inside the group, to these rules. `apps_check` holds an own glyph to the ones code can read: the grid, the number and kinds of element, a path's length, and no paint, style or transform of its own. The rest are yours to keep.
  - A grid of 24 by 24, and everything between 1 and 23 on it. The group already sets the pen: a bold line with round ends and corners, in the ink, no fill. A solid dot takes `fill="currentColor"`.
  - At most 8 elements, and simple ones: `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, and a `path` of a few commands (160 characters at most). Long free curves are what goes wrong: build the thing from boxes, circles and straight lines.
  - Whole numbers and halves for coordinates. Corners of a box rounded by 2 (`rx="2"`), or by 1 when the box is under 8 across. A gap of at least 2 between parts that do not touch.
  - One thing, seen from the front, centred, about 18 across. No words or letters, no colour of its own, no shading, no frame or background: the glyph stands alone.
  - Plan it in words first (which two or three shapes, where each sits on the grid), then write it. Then read the numbers back: does each shape sit where the plan said, and do the parts line up on a shared centre?
- **The frame of every icon,** for an app whose icon must be written again without a new scaffold. Only the glyph's elements, in place of `GLYPH`, are yours:

  ```svg
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="36" height="36" fill="none">
    <style>svg{color:#0A0F18}@media (prefers-color-scheme:dark){svg{color:#FFFFFF}}</style>
    <g transform="translate(6 6)" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">GLYPH</g>
  </svg>
  ```

- **Write the drawing twice, the same:** in `icon.svg`, and on one line as `App.app.icon` in the screen. `apps_check` compares them.

## Don't

- **A colour that is not a token,** outside a drawing; **a rule that reads the system's light or dark setting.** `apps_check` refuses both. [dsh]
- **A brand of the app's own:** a typeface, a colour, a logo beside the icon. An app's one mark is its icon. [kit]

## Fallback

- A part the kit has no class for is built from the tokens above, in a rule below the kit. When a token is missing, its fallback shows.
- An icon that cannot be drawn to the rules: take the nearest glyph that ships and say so in the report.

## Prove it

- `apps_check` holds a screen to the kit (a colour that is not a token, a `style` that does a kit class's work, a font size in px) and an icon to the frame and the drawing rules, and compares `icon.svg` with `App.app.icon`.
- The pictures a kind `app` trial takes show the screen in light, in dark and narrow: read them as the screens guide's *Look at it* says.
