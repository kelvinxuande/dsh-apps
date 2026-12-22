/**
 * The look kit: the stylesheet every scaffolded app's screen starts with, so an app looks like a
 * page of the Harness it is in. It is written into the app's own bundle (a bundle is
 * self-contained and imports nothing of dsh's client): client.kit.js beside client.js, a
 * package-local chunk the screen fetches, or on a dsh before 0.2.2-rc.5 client.js itself. It is scoped to that app by its id, so two
 * apps with different copies do not restyle each other.
 *
 * Its measures are the Harness's own, read from the stylesheet of its Plugins and Settings pages:
 * text of 14 px on a line of 22 (13 for quiet text, 12 for a caption), controls 36 px high with
 * corners of 12, small ones 28 high with corners of 8, cards with corners of 16 on the card fill,
 * a section title of 14 px at weight 500. What moves takes 0.2 s on the Harness's own curve
 * (`--k-time`, `--k-ease`), and a placeholder is filled with its skeleton token. Tabs, figures and
 * the list of pairs have no one model there: they are drawn from the same tokens and measures.
 * The text size is dsh's `--dsh-content-font-size`, which
 * is what the user's text-size setting changes; everything else is in em.
 *
 * Every colour is one of dsh's theme tokens, which follow the user's light or dark choice and a
 * theme plugin's palette; the literal after each is only what shows where a token is missing.
 * The Harness's look, which this copies: neutral surfaces, hairline borders, a primary button in
 * the text colour (not blue), blue only for links and information.
 *
 * The look guide (playbook/apps-playbook/guides/look.md) lists these classes;
 * test/kit.test.mjs keeps the two the same.
 */

/** The class on a screen's root element. The kit's rules apply only inside it. */
export const KIT_ROOT = 'apps-kit'

/** Each class of the kit, and what it is for. The order is the order of the guide's table. */
export const KIT_CLASSES: Record<string, string> = {
  'k-page': 'the screen: one centred column, parts one under the other',
  'k-lead': 'one line at the top saying what the screen is for',
  'k-card': 'a group of related things on the card fill: the input, or a result',
  'k-head': 'the top row of a card: its `k-title` on the left, its buttons on the right',
  'k-title': 'the heading of a card or a section (`<h3>`)',
  'k-stack': 'parts one under the other inside a card or a form',
  'k-field': 'a `<label>` with its control under it',
  'k-hint': 'a format hint or a note under a field, or any quiet text',
  'k-error': 'what is wrong with a field or an action, in words',
  'k-input': 'an `<input>` or `<textarea>`',
  'k-select': 'a `<span>` round a `<select class="k-input">`: it draws the arrow',
  'k-check': 'a `<label>` with a checkbox and its words side by side, so a click on the words ticks it',
  'k-drop': 'a `<label>` that is a drop zone for a file: an icon, a line of text and the `<input type="file">` inside it',
  'k-row': 'buttons or tags side by side',
  'k-columns': 'two or three parts side by side that fall one under the other when the screen is narrow',
  'k-button': 'the main action. With `k-quiet` a secondary one, with `k-danger` one that deletes, with `k-small` one in a card\'s head',
  'k-link': 'a link, or a button that reads as one',
  'k-status': 'one line saying what is happening or what happened (`role="status"`)',
  'k-result': 'result text the user can select and copy',
  'k-list': 'a `<ul>` of rows; each `<li>` is a row with a line under it',
  'k-table': 'a `<table>` as wide as its card. A cell of numbers takes `k-num`',
  'k-pairs': 'a `<dl>` of names and their values (`<dt>`, `<dd>`): the details of one thing',
  'k-figures': 'a row of figures: the few numbers the screen is about',
  'k-figure': 'one figure in `k-figures`: its name, its value in a `<strong>`, and a `k-hint` under it when it needs one',
  'k-tabs': 'a `<div role="tablist">` of views of the same thing',
  'k-tab': 'a `<button role="tab">` in `k-tabs`; `aria-selected="true"` marks the one shown',
  'k-tag': 'a small label for a state or a kind',
  'k-empty': 'what a card shows before there is anything to show: an icon and a line or two',
  'k-skeleton': 'a grey bar where a line of the result will be, while it loads (`aria-hidden="true"`)',
  'k-icon': 'an inline line icon (`Icon(name)` in the scaffold draws one)',
}

/** Classes that only change another: they are styled, and are not rows of the guide's table. */
export const KIT_MODIFIERS = ['k-quiet', 'k-danger', 'k-small', 'k-wide', 'k-over', 'k-num']

/** How long a change of state takes, and on which curve: the Harness's own. A rule of an app's own uses the two properties. */
export const KIT_MOTION = { time: '0.2s', ease: 'cubic-bezier(0.4, 0, 0.2, 1)' }

const ring = 'outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight); outline-offset: 2px;'
const line = '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.24))'
const hairline = '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14))'
const primary = 'var(--dsw-alias-label-primary, inherit)'
const secondary = 'var(--dsw-alias-label-secondary, inherit)'
const tertiary = 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, inherit))'
const hover = 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1))'
const error = 'var(--dsw-alias-state-error-primary, #d92d20)'
const info = 'var(--dsw-alias-state-business-primary, #4176e6)'
const field = 'var(--dsw-specific-input-major, transparent)'
const small = 'font-size: 0.93em; line-height: 1.54;' // 13 on 20
const caption = 'font-size: 0.86em; line-height: 1.5;' // 12 on 18
const move = 'var(--k-time, 0.2s) var(--k-ease, ease)'

/** The kit's stylesheet for the app with this id (the bundle's row id). */
export function kitCss(id: string): string {
  const rules: [string, string][] = [
    ['', `font-size: var(--dsh-content-font-size, 14px); line-height: 1.57; color: ${primary}; container-type: inline-size; --k-time: ${KIT_MOTION.time}; --k-ease: ${KIT_MOTION.ease};`],
    [' *', `box-sizing: border-box;`],
    [' .k-page', `display: grid; gap: 16px; width: 100%; max-width: 720px; min-width: 0; margin: 0 auto; padding: 8px 0 24px;`],
    [' .k-page.k-wide', `max-width: none;`],
    [' .k-lead', `margin: 0 0 4px; ${small} color: ${secondary};`],
    [' .k-card', `display: grid; gap: 14px; min-width: 0; padding: 16px; background: var(--dsw-alias-card-fill, transparent); border: ${hairline}; border-radius: var(--dsw-radius-lg, 16px);`],
    [' .k-head', `display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px;`],
    [' .k-title', `margin: 0; font-size: 1em; font-weight: 500; line-height: 1.43;`],
    [' .k-stack', `display: grid; gap: 14px; min-width: 0;`],
    [' .k-field', `display: grid; gap: 6px; min-width: 0; ${small} font-weight: 500;`],
    [' .k-hint', `margin: 0; ${caption} font-weight: 400; color: ${tertiary};`],
    [' .k-error', `margin: 0; ${caption} font-weight: 400; color: ${error};`],
    [' .k-input', `width: 100%; min-width: 0; height: 36px; padding: 0 12px; font: inherit; font-size: 1.077em; font-weight: 400; color: ${primary}; background: ${field}; border: ${line}; border-radius: var(--dsw-radius-md, 12px); transition: border-color ${move};`],
    [' .k-input::placeholder', `color: ${tertiary};`],
    [' .k-input:hover', `border-color: var(--dsw-alias-border-l3, rgba(128,128,128,0.4));`],
    [' .k-input:user-invalid', `border-color: ${error};`],
    [' textarea.k-input', `height: auto; min-height: 96px; padding: 8px 12px; line-height: 1.57; resize: vertical;`],
    [' .k-select', `position: relative; display: block;`],
    [' .k-select > select', `appearance: none; padding-right: 34px; cursor: pointer;`],
    [' .k-select::after', `content: ""; position: absolute; top: 50%; right: 14px; width: 7px; height: 7px; margin-top: -6px; border: solid ${secondary}; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); pointer-events: none;`],
    [' .k-check', `display: flex; align-items: center; gap: 8px; min-width: 0; ${small} font-weight: 400; color: ${primary}; cursor: pointer;`],
    [' .k-check > input', `width: 16px; height: 16px; margin: 0; flex: none; accent-color: var(--dsw-alias-label-primary, #111); cursor: pointer;`],
    [' .k-drop', `position: relative; display: grid; justify-items: center; gap: 4px; padding: 24px 16px; text-align: center; ${small} font-weight: 400; color: ${secondary}; cursor: pointer; background: ${field}; border: 1px dashed var(--dsw-alias-border-l3, rgba(128,128,128,0.4)); border-radius: var(--dsw-radius-lg, 16px); transition: background-color ${move}, border-color ${move};`],
    [' .k-drop:hover, .k-drop.k-over', `background: ${hover}; border-color: ${secondary};`],
    [' .k-drop strong', `font-size: 1.077em; font-weight: 500; color: ${primary}; overflow-wrap: anywhere;`],
    [' .k-drop > .k-icon', `width: 22px; height: 22px; margin-bottom: 4px; color: ${tertiary};`],
    [' .k-drop input[type="file"]', `position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer;`],
    [' .k-drop:focus-within', ring],
    [' .k-row', `display: flex; flex-wrap: wrap; align-items: center; gap: 8px;`],
    [' .k-columns', `display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); align-items: start; gap: 16px; min-width: 0;`],
    [' .k-button', `display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 16px; font: inherit; font-weight: 500; white-space: nowrap; cursor: pointer; color: var(--dsw-alias-bg-base, #fff); background: var(--dsw-alias-label-primary, #111); border: 1px solid transparent; border-radius: var(--dsw-radius-md, 12px); transition: opacity ${move}, background-color ${move};`],
    [' .k-button:hover', `opacity: 0.86;`],
    [' .k-button:disabled', `cursor: default; opacity: 0.45;`],
    [' .k-button.k-quiet', `padding: 0 14px; font-weight: 400; color: ${primary}; background: transparent; border: ${line};`],
    [' .k-button.k-quiet:hover', `opacity: 1; background: ${hover};`],
    [' .k-button.k-danger', `color: ${error}; background: transparent; border: ${line};`],
    [' .k-button.k-danger:hover', `opacity: 1; background: ${hover};`],
    [' .k-button.k-small', `height: 28px; padding: 0 10px; ${caption} border-radius: var(--dsw-radius-sm, 8px);`],
    [' .k-icon', `flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round;`],
    [' .k-small .k-icon', `width: 14px; height: 14px;`],
    [' .k-link', `padding: 0; font: inherit; color: ${info}; text-decoration: none; cursor: pointer; background: none; border: 0;`],
    [' .k-link:hover', `text-decoration: underline;`],
    [' .k-status', `display: flex; align-items: center; gap: 8px; margin: 0; min-height: 20px; ${small} color: ${secondary};`],
    [' .k-result', `display: block; margin: 0; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text;`],
    [' .k-list', `display: grid; margin: 0; padding: 0; list-style: none;`],
    [' .k-list > li', `display: flex; align-items: center; gap: 12px; min-width: 0; padding: 10px 0; border-bottom: ${hairline};`],
    [' .k-list > li:first-child', `padding-top: 0;`],
    [' .k-list > li:last-child', `padding-bottom: 0; border-bottom: 0;`],
    [' .k-table', `width: 100%; font: inherit; color: inherit; border-collapse: collapse; text-align: left;`],
    [' .k-table th', `padding: 0 10px 8px 0; ${caption} font-weight: 500; color: ${tertiary}; border-bottom: ${line};`],
    [' .k-table td', `padding: 9px 10px 9px 0; vertical-align: top; overflow-wrap: anywhere; border-bottom: ${hairline};`],
    [' .k-table tr:last-child td', `border-bottom: 0;`],
    [' .k-num', `font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap;`],
    [' .k-pairs', `display: grid; grid-template-columns: minmax(96px, max-content) minmax(0, 1fr); gap: 8px 16px; margin: 0;`],
    [' .k-pairs dt', `${small} color: ${secondary};`],
    [' .k-pairs dd', `margin: 0; min-width: 0; overflow-wrap: anywhere; user-select: text;`],
    [' .k-figures', `display: grid; grid-template-columns: repeat(auto-fit, minmax(min(140px, 100%), 1fr)); gap: 12px; min-width: 0;`],
    [' .k-figure', `display: grid; align-content: start; gap: 2px; min-width: 0; padding: 12px 16px; ${small} color: ${secondary}; background: var(--dsw-alias-card-fill, transparent); border: ${hairline}; border-radius: var(--dsw-radius-lg, 16px);`],
    [' .k-figure strong', `font-size: 1.54em; font-weight: 500; line-height: 1.4; font-variant-numeric: tabular-nums; color: ${primary}; overflow-wrap: anywhere;`],
    [' .k-tabs', `display: flex; flex-wrap: wrap; gap: 4px 20px; border-bottom: ${hairline};`],
    [' .k-tab', `margin: 0 0 -1px; padding: 6px 0 8px; font: inherit; color: ${secondary}; cursor: pointer; background: none; border: 0; border-bottom: 2px solid transparent; transition: color ${move}, border-color ${move};`],
    [' .k-tab:hover', `color: ${primary};`],
    [' .k-tab[aria-selected="true"]', `font-weight: 500; color: ${primary}; border-bottom-color: ${primary};`],
    [' .k-tag', `display: inline-flex; align-items: center; height: 20px; padding: 0 8px; ${caption} font-weight: 500; white-space: nowrap; color: ${secondary}; background: ${hover}; border-radius: 999px;`],
    [' .k-empty', `display: grid; justify-items: center; gap: 2px; padding: 20px 16px; text-align: center; ${small} color: ${tertiary};`],
    [' .k-empty > .k-icon', `width: 22px; height: 22px; margin-bottom: 6px;`],
    [' .k-empty strong', `font-weight: 500; color: ${secondary};`],
    [' .k-skeleton', `display: block; height: 0.86em; margin: 0; background: var(--dsw-alias-bg-skeleton, rgba(128,128,128,0.12)); border-radius: 4px;`],
    [' progress', `appearance: none; width: 120px; height: 4px; overflow: hidden; background: ${hover}; border: 0; border-radius: 2px;`],
    [' progress::-webkit-progress-bar', `background: transparent;`],
    [' progress::-webkit-progress-value', `background: ${info}; border-radius: 2px;`],
    [' progress:indeterminate', `background: linear-gradient(90deg, transparent 0%, ${info} 50%, transparent 100%) 0 0 / 50% 100% no-repeat, ${hover};`],
    [' :is(.k-input, .k-button, .k-link, .k-tab):focus-visible', ring],
  ]
  const root = `.${KIT_ROOT}[data-app="${id}"]`
  const extra = [
    `@keyframes apps-kit-slide { from { background-position: -100% 0, 0 0; } to { background-position: 200% 0, 0 0; } }`,
    `@keyframes apps-kit-pulse { 50% { opacity: 0.45; } }`,
    `@media (prefers-reduced-motion: no-preference) { ${root} progress:indeterminate { animation: apps-kit-slide 1.2s linear infinite; } ${root} .k-skeleton { animation: apps-kit-pulse 1.6s ease-in-out infinite; } }`,
    `@media (prefers-reduced-motion: reduce) { ${root}, ${root} * { transition-duration: 0s; } }`,
    `@media (pointer: coarse) { ${root} :is(.k-button, .k-input, .k-tab) { min-height: 44px; } }`,
  ]
  return [...rules.map(([selector, body]) => `${root}${selector.includes(':is(') ? selector : selector.replace(/, /g, `, ${root} `)} { ${body} }`), ...extra].join('\n')
}

/** The interface glyphs a scaffolded screen carries, by their names in icons/glyphs.json. */
export const SCREEN_GLYPHS = ['upload', 'download', 'copy', 'check', 'x', 'plus', 'search', 'refresh-cw', 'trash-2', 'file', 'info', 'circle-alert', 'external-link', 'sparkles']
