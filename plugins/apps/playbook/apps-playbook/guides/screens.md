---
title: Screens on dsh
use_when: the bundle has a screen the user acts on or looks at (scaffold kind app or ui)
checked: 2026-12-16
dsh: '>=0.2.2-rc.3 <0.3.0'
sources:
  - "dsh's own `dsh-doc` skill, references ui-plugin, practices, verification and user-actions, and the README of its theme package, as shipped in dsh 0.2.2-rc.3. Marked [dsh]."
  - "Google's Modern Web Guidance, https://github.com/GoogleChrome/modern-web-guidance (guide content CC-BY 4.0), guides forms, validate-input-after-interaction, accessibility, accessible-error-announcement, dialog, tabs, progress, spinner, dark-mode, color, responsive-design, motion, form-factor-adaptation and persistent-toast-notifications, rewritten for dsh. Marked [web: guide id]."
  - "Apps Agent's own live builds and checks. Marked [apps-agent]."
  - "The look kit a scaffolded app starts with (this plugin's `src/kit.ts`), drawn from the stylesheet of the Harness's own pages in dsh 0.2.2-rc.5: its theme tokens, radii and type. Marked [kit]."
  - "The Apps page of this plugin (`client/apps.js`), and the maintainers' check of a scaffolded app opened from its tile. Marked [apps]."
  - "The sidebar package `@deepseek-ai/dsh-client-ui-sidebar` 0.2.2-rc.5: its README and its slot contract, which declares `sidebar.footer.action`. Marked [dsh-sidebar]."
  - "The maintainers' trial pictures of a scaffolded app inside the Harness, in light, in dark and 480 px wide. Marked [pictures]."
  - "Anthropic's `frontend-design` skill, https://github.com/anthropics/skills/tree/main/skills/frontend-design (Apache 2.0), in this guide's words; its aim, a look of the app's own, is not taken. Marked [design]."
  - "Vercel's Web Interface Guidelines, https://github.com/vercel-labs/web-interface-guidelines (MIT), rewritten for dsh. Marked [interface]."
---

A screen in dsh is a component inside someone else's application, not a web page of its own. dsh's rules come first, because breaking one breaks the page or the look; general web craft second, cut to what applies inside a host. Where the two differ, dsh wins, and the difference is said.

## Choose

1. The request needs a result the user reads once (a status, a badge, a drawing): kind `ui`, in a slot that already has space for it. Stop at *Where it goes* and *Look*.
2. The user types, picks, uploads or clicks to make something happen: kind `app`. Read all of this.
3. The request is a full page with its own navigation: still kind `app`, one screen per job, and say in the plan that dsh gives a plugin a place in its layout, not a site of its own.

## Do

### Plan the screen before the code [design]

Write the plan in your reply before you change the scaffold's screen. It is a few lines, not a file:

1. **Who uses it, and for what one job.** One sentence. A second job is a second card, or a second app.
2. **Which layout** from the table in *Look*, and the parts top to bottom, each with its kit class.
3. **The one main action,** by the name its button will carry.
4. **The words of the four states:** what the screen says before anything is done, while it works, when it is done, and when it fails.

Then read the plan back against *Look* and *Words on the screen* and cut every part that tells the user nothing. A part is easier to cut from a plan than from a screen that works.

**The agreed plan's `screen` is the contract.** `apps_plan` holds the app's controls (each a label and a kind) and the wording the screen shows, and the user agreed to them. Build those controls, with those labels and that wording, and keep each the kind the plan says: a list stays a list, a file is chosen and not typed. Every app trial looks for the contract's controls as its steps run, and the install needs each of them on the screen in one of the trials; a row's button or a retry belongs only where there is something for it to act on, never on an empty or an error screen for a check's sake. The evaluator's journeys may name nothing else. A control you now think the screen needs, or a label you would rather change, goes to the user first: record it with `apps_plan`, show them the plan again, and wait.

**Plan the control the work takes.** One choice among several (a size, a model, a style) is a `list`, however many options it has: the scaffold draws it as a dropdown that stays one row high, and a check chooses from it by the option's words. A row of option buttons grows with every option and is no kind the contract has. Files the user gives together (images to combine, documents to compare) are one `file` control with `multiple: true`, never a field to type paths in: each file chosen is added to the list under it, each with a button to remove it, and a journey gives several files in one `upload` step, whose `file` takes a list of paths, or one at a time in a step each.

**The scaffold writes the contract's controls for you,** each wired to one operation (`run` in index.js) that the app's tool calls as well: write no markup of your own for them. What is left is what `run` does, and the wording the plan says the screen shows, which the scaffold leaves in a comment. When `run` answers `rows` beside its `summary`, the screen draws them as a table headed by the first row's keys; [the recipes](recipes.md) show that list, a download, a connector's service and saved state as tested source.

### Where it goes [dsh]

- Render a React component in a slot. React comes from dsh's browser module table: no second React, no CDN script.
- Find the slot in the running dsh, not from memory: `cordis_inspect_query` (`Slots.listSubTree`) lists the live slots with their props. Take one that already allocates space. A small decoration fits `conversation.composer.dock`; `shell.overlay` only when the request needs an overlay and you know where it sits.
- **An app's screen goes on the Apps page.** Apps Agent adds an item **Apps** to the sidebar, below Plugins: a page with a tile for each app, and a tile opens its app in a large panel over the page (up to 1120 px wide). Kind `app` starts there: its screen registers in the slot `dsh-apps.apps` with the package's name as `id` and the app's title as `label`, and says what its tile shows with `App.app = { description, icon }`. Keep that registration and the route, and change what the screen does. [apps]
- **Do not put an app's screen in the sidebar** (`sidebar.footer.action`). It is a column a few words wide: a transcript, a table or an image does not fit, and the user has no one place to find their apps. A control of a few words that belongs beside the chat is kind `ui`, not an app. [apps]
- **A panel the request itself puts in the sidebar** ("a small panel in the sidebar") is built as asked, and needs nothing read from dsh: register its component in the root-scoped list slot `sidebar.footer.action`, `ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({ name: 'sidebar.footer.action', id: '<package name>' }, Panel))`, with `"inject": ["@deepseek-ai/dsh-client-ui-sidebar"]` under `dsh.client` in package.json. It shows at the foot of the sidebar, under Settings. `Panel` receives `{ wide }`: false while the sidebar is collapsed to its 56 px rail, when it renders nothing. Keep it to a few controls and a line of result, and bound its height (`maxHeight: '40vh', overflowY: 'auto'`): the foot takes its room from the items above it, and a tall panel pushes Apps, Plugins and the session list out of reach. It has controls, so it is trialled kind `app` with `screen` steps; a boot trial is refused. When it is an app of the plan, register the same component on the Apps page as well, as `apps_scaffold` writes it: its trial opens it from there. The two are separate copies on one page, so keep what they show in one place. [dsh-sidebar]
- **An app does not list, install or remove tiles.** dsh removes a plugin's registrations when it is turned off or uninstalled, and the tile goes with it. The Apps page itself can uninstall an app, through dsh's plugin manager: it has an Uninstall button in the open app's bar and a bin icon on each tile. Do not write a list of apps, a setting to hide one, an uninstall of your own, or a second way in. [apps]
- Register through `ctx.slots.inject(ownerKey, () => ctx.slots.register(...))`, so the screen is removed and put back with its owner.
- Keep the component's factory free of side effects. Styles, timers and listeners are registered in `apply` with `ctx.effect` or `ctx.on`, each returning its cleanup.
- Put every visible text through the client locale service; the scaffold's `locale/` files are where the words live.

### Look [dsh] [kit]

An app should look like a page of the Harness it is in. The Harness is neutral: white or near-black surfaces, hairline borders, a main button in the text colour, and blue only for a link or a piece of information. An app adds no brand colour or typeface of its own; its one mark is its icon (`guides/look.md`, *The app's icon*). When the user asks for another look, say that it will look foreign beside the pages round it, and keep to tokens for everything but a drawing.

- **Build the screen from the kit** the scaffold wrote: give each element its class, and write no `style` for what a class already does. Open `guides/look.md` only to add a part the scaffold did not write: it lists each class, the theme tokens (`--dsw-alias-…`) for what the kit lacks, the line icons and the rules for a rule of your own.
- **Keep the scaffold's composition.** A screen is one centred column (`k-page`): a line saying what it is for (`k-lead`), a card that takes the input, and a card for each result, its title and its buttons in the card's head. A result's card shows `k-empty` until there is a result. A file is taken in a drop zone (`k-drop`), never a bare file field, and a choice in a `k-select`, never a bare `<select>`. A table or a long list that needs the room takes `k-page k-wide`.

- **Start from the layout that fits the job.** Each is the scaffold's column with other parts in it; none needs a rule of its own.

| The app | Its screen, top to bottom |
|---|---|
| Turns one input into one result (count, convert, transcribe, summarise) | `k-lead`; a card with the input and the main button; a card with the result and its Copy or Download. The scaffold as it comes |
| Shows where things stand (usage, sales, a queue) | `k-page k-wide`; `k-figures` with three or four figures at most; under it one card for each table or list. No main button unless the user can act |
| Lists things to find and open (leads, tickets, files) | `k-page k-wide`; a card with a search field and filters in a `k-row`; a card with the `k-table` or `k-list`, each row ending in its action as a `k-link` or a small quiet button; `k-empty` when nothing matches |
| Shows one thing in detail (a contact, an order) | A card with `k-pairs` for its details; under it a card for each related list. Two cards of like weight go in `k-columns` |
| Takes many fields (a form, settings) | One card per group of fields with a `k-title`, fields in `k-stack`; one main button under the last card, with the status line beside it |
| Has two or three views of the same thing (a transcript and its summary) | `k-tabs` at the top of the result's card, one `role="tabpanel"` shown under it. Views of different things are different cards, not tabs |

- **One main button to a screen.** The others are `k-quiet`. A screen with three filled buttons has no main action.
- **One thing stands out, and only one.** Before the user acts it is the main button; after, it is the result. Do not add weight, size or colour to anything else to make the screen look finished. [design]
- **Every line, box, number and tag says something.** A card groups things that belong together; a line parts things that do not. Steps are numbered only when their order matters, and a tag is shown only when rows differ by it. The test: take the thing away, and if the user has lost nothing, leave it out. [design]
- Light and dark are dsh's to switch. A user may choose light in dsh on a dark system, so anything that reads the system's setting is wrong here: write no `prefers-color-scheme` rule, no `light-dark()`, no `color-scheme`. Tokens already follow the user's choice. (This is where dsh overrides [web: dark-mode].)
- Inherit the font, and size text in `em`: `0.93em` for quiet text, `0.86em` for a caption, nothing larger than the heading the Apps page drew, but for the value of a `k-figure`. The kit's root takes its size from dsh's `--dsh-content-font-size` (14 px unless the user changed it, 10 to 22), and a size in px ignores it.

### Words on the screen [design] [interface]

The words are part of the look: a screen in the Harness's style with a stranger's wording still reads as foreign.

- **Each word has a job.** No welcome line, no tagline, no heading that repeats the app's title, no label above a thing that names itself.
- **Name an action by what it does,** and use that name everywhere: "Count words" on the button, "Counting words…" while it works, "Counted" when done. Not "Submit", "OK" or "Go".
- **Write to the user, in the active voice:** "Choose a file", not "A file must be chosen".
- **Sentence case** for buttons, titles and labels, as the Harness's own pages have it ("Automation tasks"). No words in capitals, and no exclamation marks.
- **An error says what happened and what to do next,** in the user's terms: "The key was refused. Check it under Plugins, then try again." No apology, no blame, and never a code alone.
- **An empty state says how to fill it:** "Nothing counted yet. Type some text above, then press Count."
- **Counts are numerals** ("3 files", not "three files"). A number and its unit are parted by a space that does not break (`10\u00a0MB`), and something under way ends in the ellipsis character (`…`), not three full stops.
- **Dates, times, numbers and money are written for the reader,** with `Intl.DateTimeFormat` and `Intl.NumberFormat` in the language the screen's words are in. Never put one together by hand: "12/09/2026" is two different days to two readers.
- **No emoji in place of an icon or a state.** An icon is `Icon(name)`; a state is a word, with a `k-tag` when rows differ by it.

### One operation, two callers [dsh]

- Write each operation once, in the host half. The screen calls it through its route; the agent's tool calls the same function with the same parameters. The scaffold is already built this way.
- The operation returns a result or a failure with its reason, and the screen shows that reason in words.
- An action that grants authority (approving, confirming for the agent) stays the user's: no tool for it.

### Forms [web: forms, validate-input-after-interaction, accessible-error-announcement]

- Use the real elements: `<form>` with a submit `<button>`, `<label for>` on every control, a `name` on each. A `<div>` is never a button.
- The label is visible text. A placeholder is not a label, and format hints stay visible beside the field.
- Say what is wrong in words beside the field, and how to fix it. Never by colour alone.
- Show an error only after the user has touched the field or tried to submit: style `:user-invalid`, not `:invalid`. Keep `aria-invalid="false"` from the start and set it with the error; point `aria-describedby` at the error only while it shows.
- Keep the submit button enabled so the user can find out what is missing. Disable it only while the host call is running, so one click is one request.
- After a failed submit, move focus to the first field that is wrong. Announce errors through one polite live region for the whole panel, not one per message.
- Do not block paste, and do not use `type="number"` for an id, a code or a phone number.
- Give every field an `autocomplete`: the browser's word for what it holds when it is the user's own (`name`, `email`, `tel`, `organization`), and `off` for what is not (a search, a text to work on, a service's key), so no saved address or password is offered there. Pick the `type` and `inputmode` that bring the right keyboard, and turn spelling off (`spellCheck: false`) for an email, a code, an id or a key. [interface]
- Do not submit on Enter while text is being composed (`event.isComposing`): Chinese, Japanese and Korean input confirms a word with Enter.
- Check the input again in the host half. The screen's checks are for the user's comfort; the tool reaches the same operation with no screen in front of it. [apps-agent]

### What the user sees while it works [web: progress, spinner, accessibility] [apps-agent]

- Every action has four states, and each is shown: nothing yet (say what to do), working, done (the result, in text), failed (the reason, in text).
- While working, show a `<progress aria-label="…">` with no `value`; when a count is known, give it `value` and `max`. Say the result in an element with `role="status"`.
- A button keeps its words while it works; the working state is beside it, not in place of it. A wait under a fifth of a second shows no working state at all, and one that is shown stays for a third of a second at least, so that nothing flashes. [interface]
- Put the result on the screen as text a trial can read (an id, a count, a name). A screen step waits 10 seconds for its `expect`, or as long as its `within` says (up to 180) when a model or a service takes time. In an app that calls the Harness's model it waits 120 seconds when none is given. Whatever takes more than a second shows a "working" state meanwhile.
- A file is chosen in a real `<input type="file">` inside the kit's drop zone, a `<label>` with visible text and the field's name in `aria-label`, and sent to the host half as the body of one request (a `file` control in the plan's screen is scaffolded this way, and so is `input: "file"` for an app with no screen in the plan). Say beside the field which kinds and what size are taken, and refuse the rest in the host half with the reason in words. Do not style the field away to nothing: a trial's `upload` step, and a user's keyboard, find it by its label.

### Dialogs, menus and messages [web: dialog, persistent-toast-notifications]

- For a question that must be answered first, use a native `<dialog>` opened with `showModal()`, named with `aria-labelledby`, with `autofocus` on the safe choice. It brings its own focus handling and Escape: add no focus trap, no `role="dialog"`, no key handler.
- Do not lock the page's scroll, and do not style or measure `html` or `body`: they are dsh's.
- Prefer a message inside the panel to a toast. A plugin cannot use dsh's own toast component, and a second toast system looks foreign.
- Keep a destructive action behind a confirmation whose focus starts on Cancel.

### Layout [web: responsive-design, form-factor-adaptation]

- The screen is as wide as its slot, not as the window. Size to the container: container queries, `%`, `fr`, `min()`. Viewport units and viewport media queries measure the wrong thing here.
- **An app's panel is wide, so lay the screen out for reading.** Keep the screen to a readable measure (the kit's column is 720 px at most; `k-wide` lifts that for a table) and give the result its own card: a long text in a block that wraps and can be selected, a table at the panel's width, an image at its own size up to the panel's. The panel scrolls; do not add a scroller of your own around the whole screen. [apps]
- **A result the user will take elsewhere gets a button for it:** "Copy" for text, "Download" for a file, beside the result and named in words. Say in the screen's own text that it was copied; a plugin has no toast. [apps]
- **What the screen shows lasts while the Apps page is open.** Closing the panel and opening it again shows the same state; leaving the Apps page for a chat does not keep it. A result that took the user minutes or money to get must not live only there: keep it on the host half and show it again when the screen opens. [apps]
- It must hold at 320 CSS px wide without sideways scrolling: the main column is that narrow in a small window.
- Every control is at least 24 by 24 CSS px, and 44 by 44 under `@media (pointer: coarse)`.
- Give an image its `width` and `height`, and video an `aspect-ratio`, so the panel does not jump when they load. [interface]
- Numbers that are read down a column, or that change in place, keep their width: `k-num` in a table, `font-variant-numeric: tabular-nums` elsewhere. A `k-figure` already has it. [interface]

### Meaning, not only looks [web: accessibility, color]

- Use the native element before ARIA, and no ARIA that repeats what the element says.
- The page already has one `<main>`, which is dsh's, and one `<h1>` ("Apps"), which the Apps page draws; an app's panel has its title as an `<h2>`, also drawn by the Apps page. Start the screen's headings at `<h3>` and keep them in order, and do not repeat the app's title at the top of the screen.
- An icon-only button has a name (`aria-label`); a decorative icon has `aria-hidden="true"`; an image that says something has an `alt`.
- A state is shown by a word, an icon or a shape as well as by colour.
- For artwork in literal colours: 4.5 to 1 against its background for text, 3 to 1 for icons and the edges of controls.

### Motion [web: motion] [design] [interface]

- Move something only to show what changed in answer to the user: a row that was added, a part that opened. Nothing moves when the screen opens, and nothing moves under the pointer but the kit's own change of fill.
- Animate `opacity` and `transform`, nothing that moves the layout.
- One length and one curve for everything that changes: `var(--k-time)` (0.2 s) on `var(--k-ease)`, the Harness's own, set on the kit's root. Name the properties that change (`transition: opacity var(--k-time) var(--k-ease)`); never `transition: all`. [kit]
- While a result loads, a card whose shape is known shows `k-skeleton` bars where its lines will be (give each a width, such as `60%`), and the `<progress>` or the status line still says in words that it is working. A bar is `aria-hidden="true"`: it says nothing to a screen reader. [kit]
- Put motion inside `@media (prefers-reduced-motion: no-preference)`, and leave the element in its final state when the animation does not run.
- Nothing flashes more than three times a second, and anything that moves by itself for more than five seconds has a visible pause.

## Don't

- **An iframe, or an HTML page served by the host half.** It gets no theme tokens, no light and dark, no locale. [dsh]
- **Importing a dsh client package** (`@deepseek-ai/dsh-client-ui-primitives` or any other). They change without notice, and a component that throws blanks the slot (console: `slot entry crashed in '<slot>'`). Write the control yourself and keep the behaviour users rely on: focus and Escape in a modal, `role="switch"` with `aria-checked` on a switch. [dsh]
- **Registering in a slot that holds one occupant.** `sidebar` is filled by dsh, and a second registration breaks the whole page; the trial's result names the slot when it sees this. [apps-agent]
- **Appending to `document.body`, replacing the app root, or reading another plugin's DOM or styles** to place something. [dsh]
- **A second copy of the operation in the screen.** The screen and the tool then drift apart, and the trial proves only one of them. [dsh]
- **A feature newer than the browser target, used as if it were always there.** See *Fallback*.

## Fallback

The entry's `target` (the playbook's *Browser target*) decides what may be used without a check. From those guides:

| Use freely in every target | Only with `target: desktop`, or behind a check with a plain version beside it |
|---|---|
| `<dialog>` with `showModal()`, `<progress>`, `:user-invalid` (Baseline widely available since 2023-11), `:focus-visible`, `aspect-ratio`, `prefers-reduced-motion`, `pointer: coarse` | `popover` (Baseline newly available 2025-01), button `command` and `commandfor` (2025-12), `closedby`, `focusgroup`, anchor positioning, `ariaNotify()`, `hidden="until-found"`, `text-wrap: pretty` |

- Check with `CSS.supports()` or a property test, never by reading the browser's name.
- For a guide's full rules, its current Baseline dates and its fallback code, read the guide itself: `https://raw.githubusercontent.com/GoogleChrome/modern-web-guidance/main/skills/modern-web-guidance/guides/<category>/<id>.md`. Guides this file does not cover include `ui-components/menu`, `ui-atoms/responsive-table`, `ui-behaviors/sortable-table` and `performance/break-up-long-tasks`. Apply what they say inside the dsh rules above.
- When the network is out of reach, build with the left column only.

## Prove it

- A kind `app` trial whose `screen` steps come from an acceptance example: fill, click, then `expect` the result text. For a step that only takes something away (Cancel, Delete), `gone` names what went, and an `expect` after it what is still shown. Where the request says the app shows something on open, those steps are `expect` alone: the trial opens the app, and a click put in front to make the result appear is the fault being hidden, not a step. [apps] The trial opens the Apps page and the app's tile itself, and says so in its first two steps: start `screen` with the first thing the user does in the app. A trial that finds no tile says so; the fix is the registration, never a step that goes round it. [apps] One example is a failure the user will meet (an empty field, a wrong key), with `expect` set to the message in words.
- The same example run as a `task`, so the tool reaches the same operation.
- The trial's own lines must be clean: no `the page threw`, and no slot crash.
- When a step passes and nothing happens, read what the trial says the service received first: nothing received shows the step never reached the service, before any look at the request code. [apps-agent]
- `apps_check` reads every screen against *Look* and *Don't*, and names what it refuses and what it warns of. A warning is a fault to fix, not a note to pass over: the check reads source line by line, so where one is wrong, say in the report why it stands. Before reporting, read the screen once more for what it cannot see: one main button, the kit's classes where they fit, no brand of the app's own. Then check the four things dsh asks of a screen review: can the user find it, does the main flow work in order, does every action answer, does it look like the page beside it. Say what you could not check.

### Look at it [pictures]

A trial that drives a screen shows that it works, not how it looks. So a kind `app` trial also takes pictures of the screen as its steps left it, and names their files in its answer: `wide-light` and `wide-dark` (the window a user has, 1280 px wide, in each of dsh's two looks) and `narrow-light` (480 px wide). Each picture shows the app in its panel with the Harness round it, which is what to compare it with.

Look in two passes, and keep them apart: a fault is easier to see before you have started fixing.

1. **Find what is wrong.** Open each picture with `read_image` and write down every fault, with the picture it is in. Change nothing yet. Ask of each picture:
   - **Does it belong?** Beside the Harness's own sidebar and the panel's bar, is the text the same size, are the corners and the greys the same, is anything louder than the page round it?
   - **Where does the eye land first?** It should be the main action before the user has acted and the result after. If two things compete, one of them is too strong.
   - **Is it in order?** Edges line up with the column, gaps between like things are equal, nothing is cut off, overlaps or wraps in the middle of a word or a number.
   - **Does it hold when narrow?** In `narrow-light`: no part runs off the side, no button is squeezed, a row that does not fit has wrapped.
   - **Does it hold in dark?** In `wide-dark`: every text can be read, no box stayed white, every border and icon can still be seen.
   - **Is each thing needed?** A box, a line, an icon or a word that tells the user nothing goes.
2. **Fix, then look again.** Take the faults one at a time, with the smallest change that removes each, and a kit class before a rule of your own. Trial again and read the new pictures. Two rounds are enough: report what is still not right instead of a third.

- The pictures show one state, the one the steps ended in. The trial of the failure example shows the error state; look at its pictures too.
- A trial names no `wide-dark` picture when the page did not turn dark, and says so. Say in the report that dark was not looked at.
- When the trial's answer says no model here reads pictures, there is no look to do: say so in the report. A model that cannot read images has `apps_look` do this review: a model that reads them names the faults, and you fix them as above. Only when that refuses too, say in the report that the look was not checked; do not describe a picture you did not open.
