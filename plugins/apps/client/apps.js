// The Apps page: Apps Agent's browser half. A sidebar item below Plugins opens a page that lists the
// apps installed and turned on: a search field, then a row for each app (its icon in a box, its name
// and one line about it, and Open), two rows across when there is room. A row is the app's tile: it
// opens the app in a large panel over the page.
//
// An app joins by registering in the slot this page declares, and leaves when dsh removes that
// registration, which it does when the app is turned off or uninstalled. Nothing here keeps a
// list of apps or installs one. The page can uninstall an app, through dsh's own plugin manager
// (uninstallApp below). An app registers like this:
//
//   function App(props) { ... }
//   App.app = { description: 'One line under the title', icon: '<svg ...>...</svg>' }  // both optional
//   ctx.slots.inject('dsh-apps.apps', () => ctx.slots.register({ name: 'dsh-apps.apps', id: '<package name>', label: '<Title>' }, App))
//
// Plain JavaScript in the format dsh's web client loads (no build step); React comes from dsh.
window.__ModuleLoader__.load({
  id: 'dsh-apps',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const PANEL = 'dsh-apps.apps';
    const SLOT = 'dsh-apps.apps';
    const MODE = 'apps';
    const MAX_DESCRIPTION = 160;
    const MAX_ICON = 40000;

    const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
    const labelOf = label => { try { return text(typeof label === 'function' ? label() : label, 80); } catch { return ''; } };

    /** Two letters for an app that brings no icon. */
    function monogram(label) {
      const words = String(label).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2);
      return letters.toUpperCase();
    }

    /** A hue that stays the same for one app id. */
    function hueOf(id) {
      let sum = 0;
      for (const ch of String(id)) sum = (sum * 31 + ch.codePointAt(0)) % 360;
      return sum;
    }

    /** An app's own SVG as an image address. Shown as a mask, so nothing in it can run, and painted in the page's text colour. */
    function iconSrc(icon) {
      if (typeof icon !== 'string' || icon.length > MAX_ICON) return undefined;
      const svg = icon.trim();
      return /^<svg[\s>]/i.test(svg) ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) : undefined;
    }

    /** The apps whose name or description holds every word of what was typed. */
    function matching(apps, query) {
      const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      return words.length ? apps.filter(app => words.every(word => (app.label + ' ' + app.description).toLowerCase().includes(word))) : apps;
    }

    /** The slot's registrations as the tiles to show: one per id, by order, then by name. */
    function appsOf(entries) {
      const seen = new Set();
      const apps = [];
      for (const entry of entries ?? []) {
        const id = entry?.options?.id;
        if (typeof id !== 'string' || !id || seen.has(id)) continue;
        seen.add(id);
        const about = entry.component?.app ?? {};
        apps.push({
          id,
          label: labelOf(entry.options.label) || id,
          order: Number.isFinite(entry.options.order) ? entry.options.order : 0,
          description: text(about.description, MAX_DESCRIPTION),
          icon: iconSrc(about.icon),
        });
      }
      return apps.sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    }

    // dsh's own theme tokens, with a fallback for each: the page follows the light and the dark theme.
    const CSS = `
.appspage-page { position: relative; height: 100%; min-height: 0; overflow: hidden; color: var(--dsw-alias-label-primary, inherit); container-type: inline-size; }
.appspage-scroll { height: 100%; overflow: auto; box-sizing: border-box; padding: calc(var(--dsh-frame-top-clearance, 0px) + 28px) clamp(24px, 4cqi, 48px) 48px; }
.appspage-inner { max-width: 1040px; margin: 0 auto; }
.appspage-title { margin: 0; font-size: 20px; font-weight: 500; line-height: 28px; }
.appspage-lead { margin: 4px 0 20px; font-size: 14px; line-height: 20px; color: var(--dsw-alias-label-secondary, inherit); }
.appspage-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); gap: 4px 28px; list-style: none; margin: 0 -10px; padding: 0; }
.appspage-tile { flex: 1; display: flex; gap: 14px; align-items: center; min-width: 0; box-sizing: border-box; padding: 10px 48px 10px 10px; text-align: left; font: inherit; color: inherit; cursor: pointer; background: transparent; border: 0; border-radius: var(--dsw-radius-lg, 12px); transition: background-color 120ms; }
.appspage-grid li { position: relative; display: flex; align-items: center; min-width: 0; }
.appspage-remove { position: absolute; top: 50%; right: 10px; display: grid; place-items: center; width: 30px; height: 30px; margin-top: -15px; padding: 0; color: var(--dsw-alias-label-tertiary, #888); cursor: pointer; background: transparent; border: 0; border-radius: var(--dsw-radius-md, 8px); opacity: 0; transition: opacity 120ms; }
.appspage-remove:hover { color: #fff; background: var(--dsw-alias-state-error-primary, #d92d20); }
.appspage-inner > .appspage-confirm { margin-bottom: 12px; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); border-radius: var(--dsw-radius-lg, 12px); }
.appspage-grid li:hover .appspage-remove, .appspage-remove:focus-visible, .appspage-remove[aria-expanded="true"] { opacity: 1; }
@media (hover: none) { .appspage-remove { opacity: 1; } }
.appspage-tile:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1)); }
.appspage-tile:focus-visible, .appspage-button:focus-visible, .appspage-quiet:focus-visible, .appspage-close:focus-visible, .appspage-remove:focus-visible, .appspage-danger:focus-visible, .appspage-search input:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, Highlight); outline-offset: 2px; }
.appspage-icon { flex: none; display: grid; place-items: center; border-radius: 22%; overflow: hidden; font-weight: 600; letter-spacing: 0.02em; color: #fff; }
.appspage-box { flex: none; display: grid; place-items: center; width: 52px; height: 52px; background: var(--dsw-alias-bg-base, transparent); border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); border-radius: var(--dsw-radius-md, 12px); }
.appspage-text { flex: 1; min-width: 0; }
.appspage-open { flex: none; padding: 5px 12px; font-size: 13px; font-weight: 500; line-height: 20px; background: var(--dsw-alias-bg-base, transparent); border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); border-radius: var(--dsw-radius-md, 8px); }
.appspage-top { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 0 0 20px; }
.appspage-search { position: relative; flex: 1; min-width: min(100%, 220px); max-width: 520px; color: var(--dsw-alias-label-tertiary, #888); }
.appspage-search svg { position: absolute; top: 50%; left: 12px; margin-top: -7px; pointer-events: none; }
.appspage-search input { width: 100%; height: 36px; box-sizing: border-box; padding: 0 12px 0 34px; font: inherit; font-size: 14px; color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-specific-input-major, transparent); border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); border-radius: var(--dsw-radius-md, 12px); }
.appspage-search input::placeholder { color: var(--dsw-alias-label-tertiary, #888); }
.appspage-top .appspage-button { margin-left: auto; height: 36px; padding: 0 14px; }
.appspage-section { margin: 0 0 8px; padding: 0; font-size: 13px; font-weight: 500; line-height: 20px; color: var(--dsw-alias-label-secondary, inherit); }
.appspage-none { margin: 0; padding: 32px 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-secondary, inherit); }
.appspage-glyph { border-radius: 0; background: var(--dsw-alias-label-primary, currentColor); -webkit-mask: center / contain no-repeat; mask: center / contain no-repeat; }
.appspage-name { display: block; font-size: 14px; font-weight: 500; line-height: 20px; overflow-wrap: anywhere; }
.appspage-about { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; margin-top: 1px; font-size: 13px; line-height: 19px; color: var(--dsw-alias-label-secondary, inherit); overflow-wrap: anywhere; }
.appspage-empty { display: grid; justify-items: center; gap: 8px; padding: 72px 16px; text-align: center; border: 1px dashed var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); border-radius: var(--dsw-radius-xl, 16px); }
.appspage-empty strong { font-size: 15px; font-weight: 500; }
.appspage-empty p { margin: 0 0 8px; max-width: 46ch; font-size: 13px; line-height: 19px; color: var(--dsw-alias-label-secondary, inherit); }
.appspage-button { padding: 7px 14px; font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; border: 1px solid transparent; border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-label-primary, #111); color: var(--dsw-alias-bg-base, #fff); }
.appspage-backdrop { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.32)); }
.appspage-dialog { position: absolute; top: calc(var(--dsh-frame-top-clearance, 0px) + clamp(12px, 3cqi, 28px)); bottom: clamp(12px, 3cqi, 28px); left: 50%; transform: translateX(-50%); width: min(1120px, calc(100% - 2 * clamp(12px, 3cqi, 28px))); display: flex; flex-direction: column; min-height: 0; background: var(--dsw-alias-bg-base, Canvas); color: var(--dsw-alias-label-primary, CanvasText); border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); border-radius: var(--dsw-radius-xl, 16px); box-shadow: 0 24px 64px rgba(0,0,0,0.24); overflow: hidden; }
.appspage-dialog:focus { outline: none; }
.appspage-bar { flex: none; display: flex; align-items: center; gap: 10px; padding: 12px 12px 12px 16px; border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); }
.appspage-bar h2 { flex: 1; min-width: 0; margin: 0; font-size: 15px; font-weight: 500; line-height: 22px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.appspage-close { flex: none; display: grid; place-items: center; width: 30px; height: 30px; padding: 0; font: inherit; color: inherit; cursor: pointer; background: transparent; border: 0; border-radius: var(--dsw-radius-md, 8px); }
.appspage-quiet { flex: none; padding: 5px 10px; font: inherit; font-size: 13px; color: var(--dsw-alias-label-secondary, inherit); cursor: pointer; background: transparent; border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); border-radius: var(--dsw-radius-md, 8px); }
.appspage-quiet.appspage-uninstall { color: var(--dsw-alias-state-error-primary, #d92d20); border-color: transparent; }
.appspage-quiet:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.14)); }
.appspage-quiet:disabled, .appspage-button:disabled, .appspage-danger:disabled { opacity: 0.6; cursor: default; }
.appspage-confirm { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 16px; font-size: 13px; line-height: 20px; border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3)); background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.08)); }
.appspage-confirm p { flex: 1; min-width: 200px; margin: 0; }
.appspage-confirm p.appspage-danger-text { color: var(--dsw-alias-state-error-primary, #d92d20); }
.appspage-danger { flex: none; padding: 5px 12px; font: inherit; font-size: 13px; font-weight: 500; color: #fff; cursor: pointer; background: var(--dsw-alias-state-error-primary, #d92d20); border: 1px solid transparent; border-radius: var(--dsw-radius-md, 8px); }
.appspage-danger:hover { filter: brightness(0.92); }
.appspage-close:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.14)); }
.appspage-body { flex: 1; min-height: 0; overflow: auto; padding: 20px; overflow-wrap: anywhere; container-type: inline-size; }
@media (prefers-reduced-motion: reduce) { .appspage-tile, .appspage-remove { transition: none; } }
`;

    /** The sidebar item's glyph: four tiles, drawn in the row's own colour. */
    function ItemIcon({ size }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        [[2.25, 2.25], [9.25, 2.25], [2.25, 9.25], [9.25, 9.25]].map(([x, y]) =>
          h('rect', { key: x + ':' + y, x, y, width: 4.5, height: 4.5, rx: 1.25, stroke: 'currentColor', strokeWidth: 1.2 })));
    }

    function AppIcon({ app, size }) {
      const box = { width: size, height: size, fontSize: Math.round(size * 0.36) };
      // The drawing is a mask over the text colour: ink in the Harness's light theme, white in its dark one.
      if (app.icon) { const mask = `url("${app.icon}")`; return h('span', { className: 'appspage-icon appspage-glyph', style: { ...box, WebkitMaskImage: mask, maskImage: mask }, 'aria-hidden': true }); }
      return h('span', { className: 'appspage-icon', style: { ...box, background: `hsl(${hueOf(app.id)} 45% 42%)` }, 'aria-hidden': true }, monogram(app.label));
    }

    /**
     * Uninstalls one app with dsh's own plugin manager, the call the Plugins page makes. An app's id on the
     * page is its package name. Only that package goes: the connectors it uses stay installed.
     * Gives { done } when it is gone or goes at the next restart, and { message } in words when it is not.
     */
    async function uninstallApp(ctx, id) {
      let manager;
      try { manager = ctx?.remote?.pluginManager; } catch { manager = undefined; }
      if (typeof manager?.removeBundle !== 'function') return { done: false, message: 'This Harness does not let a page uninstall a plugin. Uninstall it under Plugins.' };
      let answer;
      try { answer = await manager.removeBundle(id); } catch (error) { return { done: false, message: 'Could not uninstall: ' + (error?.message || String(error)) }; }
      const change = answer?.value ?? answer;
      const failure = answer?.ok === false ? (answer.error?.message || answer.error?.code || 'the Harness refused') : change?.error ? (change.error.message || change.error.code) : (change?.application === 'failed' || change?.application === 'cancelled') ? change.application : '';
      if (failure) return { done: false, message: 'Could not uninstall: ' + failure + '. Try it under Plugins.' };
      return { done: true, restart: change?.application === 'restart-required' };
    }

    return {
      inject: ['slots', 'uiWorkspace'],
      helpers: { appsOf, matching, monogram, hueOf, iconSrc, uninstallApp, PANEL, SLOT },
      apply(ctx) {
        // One list object for as long as the registrations stay the same: React reads it on every render.
        let key = '';
        let apps = [];
        const read = () => {
          const next = appsOf(ctx.slots.entriesOfSlot(SLOT));
          const nextKey = JSON.stringify(next);
          if (nextKey !== key) { key = nextKey; apps = next; }
          return apps;
        };
        const subscribe = listener => ctx.slots.subscribe(SLOT, listener);
        // dsh gives a service only to a scope that asked for it by name, so the two the Uninstall button
        // uses are asked for apart: the page still loads in a Harness that has neither.
        let managing = null;
        let plugins = null;
        try { ctx.inject(['remote', 'remote.pluginManager'], scope => { managing = scope; return () => { managing = null; }; }); } catch { /* no plugin manager */ }
        try { ctx.inject(['pluginNavigation'], scope => { plugins = scope; return () => { plugins = null; }; }); } catch { /* no Plugins page */ }
        const build = () => {
          try { ctx.uiWorkspace.startSession(undefined, { agentPreset: MODE }); } catch { ctx.uiWorkspace.startSession(); }
        };

        function Page({ renderSlot }) {
          const list = React.useSyncExternalStore(subscribe, read);
          const [open, setOpen] = React.useState(null);
          const [query, setQuery] = React.useState('');
          const shown = matching(list, query);
          // An app stays mounted once opened, so closing its panel does not throw away what it shows.
          const [opened, setOpened] = React.useState([]);
          const dialog = React.useRef(null);
          const tiles = React.useRef(new Map());
          const returnTo = React.useRef(null);
          const ids = list.map(app => app.id).join('\n');
          const current = list.find(app => app.id === open) ?? null;

          // An app that was turned off or uninstalled closes and is forgotten.
          React.useEffect(() => {
            const live = new Set(ids ? ids.split('\n') : []);
            setOpened(was => (was.every(id => live.has(id)) ? was : was.filter(id => live.has(id))));
            setOpen(was => (was !== null && !live.has(was) ? null : was));
          }, [ids]);
          React.useEffect(() => {
            if (current) dialog.current?.focus();
            else if (returnTo.current) { tiles.current.get(returnTo.current)?.focus(); returnTo.current = null; }
          }, [current?.id]);

          const show = id => { setOpened(was => (was.includes(id) ? was : [...was, id])); setOpen(id); };
          const close = () => { returnTo.current = open; setOpen(null); };
          // Uninstalling asks first: { id, busy, message } while the question or its outcome is shown.
          const [asking, setAsking] = React.useState(null);
          React.useEffect(() => { setAsking(null); }, [open]);
          const asked = asking ? list.find(app => app.id === asking.id) ?? null : null;
          const uninstall = async () => {
            const id = asking.id;
            setAsking({ id, busy: true });
            const outcome = await uninstallApp(managing, id);
            // Gone: dsh removes the registration, and the effect above closes the panel and drops the tile.
            setAsking(was => (was?.id !== id ? was : outcome.done ? (outcome.restart ? { id, message: 'It will be gone when the Harness is restarted.' } : null) : { id, message: outcome.message }));
          };
          const toPlugins = () => { try { plugins?.pluginNavigation.openBundle(asking.id); } catch { /* the Plugins page is not there */ } };

          const confirmBar = () => h('div', { className: 'appspage-confirm', role: 'alertdialog', 'aria-label': 'Uninstall ' + asked.label },
            h('p', { className: 'appspage-danger-text' }, asking.message ?? ('Uninstall ' + asked.label + '? It leaves this page. The connectors it uses stay installed, and so do saved keys.')),
            asking.message
              ? [h('button', { key: 'p', type: 'button', className: 'appspage-quiet', onClick: toPlugins }, 'Open in Plugins'), h('button', { key: 'c', type: 'button', className: 'appspage-quiet', onClick: () => setAsking(null) }, 'Dismiss')]
              : [h('button', { key: 'c', type: 'button', className: 'appspage-quiet', disabled: asking.busy, onClick: () => setAsking(null) }, 'Cancel'), h('button', { key: 'u', type: 'button', className: 'appspage-danger', disabled: asking.busy, 'data-apps-uninstall-confirm': asked.id, onClick: uninstall }, asking.busy ? 'Uninstalling…' : 'Uninstall')]);

          return h('div', { className: 'appspage-page' },
            h('style', null, CSS),
            h('div', { className: 'appspage-scroll', inert: current ? '' : undefined, 'aria-hidden': current ? true : undefined },
              h('div', { className: 'appspage-inner' },
                h('h1', { className: 'appspage-title' }, 'Apps'),
                h('p', { className: 'appspage-lead' }, 'Apps built for this Harness. Turn one off under Plugins.'),
                list.length > 0 && h('div', { className: 'appspage-top' },
                  h('label', { className: 'appspage-search' },
                    h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                      h('circle', { cx: 7, cy: 7, r: 4.5, stroke: 'currentColor', strokeWidth: 1.3 }), h('path', { d: 'M10.5 10.5L14 14', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' })),
                    h('input', { type: 'search', name: 'apps-search', autoComplete: 'off', spellCheck: false, 'aria-label': 'Search apps', placeholder: 'Search apps', value: query, onChange: event => setQuery(event.target.value) })),
                  h('button', { type: 'button', className: 'appspage-button', onClick: build }, 'Build an app')),
                !current && asked && confirmBar(),
                list.length === 0
                  ? h('div', { className: 'appspage-empty' },
                    h('strong', null, 'No apps yet'),
                    h('p', null, 'Describe what you need to Apps Agent and it builds the app, tries it, and installs it. It then appears here.'),
                    h('button', { type: 'button', className: 'appspage-button', onClick: build }, 'Build an app'))
                  : shown.length === 0
                  ? h('p', { className: 'appspage-none', role: 'status' }, 'No app matches \u201c' + query.trim() + '\u201d.')
                  : h(React.Fragment, null, h('h2', { className: 'appspage-section' }, query.trim() ? shown.length + ' of ' + list.length + ' apps' : 'Installed'), h('ul', { className: 'appspage-grid' }, shown.map(app => h('li', { key: app.id },
                    h('button', {
                      type: 'button', className: 'appspage-tile', 'aria-label': app.label, 'aria-haspopup': 'dialog', 'data-apps-app': app.id,
                      'aria-describedby': app.description ? 'appspage-about-' + app.id : undefined,
                      ref: el => { if (el) tiles.current.set(app.id, el); else tiles.current.delete(app.id); },
                      onClick: () => show(app.id),
                    },
                    h('span', { className: 'appspage-box' }, h(AppIcon, { app, size: 32 })),
                    h('span', { className: 'appspage-text' },
                      h('span', { className: 'appspage-name' }, app.label),
                      app.description && h('span', { className: 'appspage-about', id: 'appspage-about-' + app.id }, app.description)),
                    h('span', { className: 'appspage-open', 'aria-hidden': true }, 'Open')),
                    h('button', {
                      type: 'button', className: 'appspage-remove', 'aria-label': 'Uninstall ' + app.label, title: 'Uninstall', 'data-apps-uninstall-tile': app.id,
                      'aria-expanded': asking?.id === app.id, onClick: () => setAsking({ id: app.id }),
                    },
                    h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                      h('path', { d: 'M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.6 8.1a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8.1M6.75 7v4M9.25 7v4', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }))))))))),
            current && h('div', { className: 'appspage-backdrop', onClick: close }),
            h('div', {
              className: 'appspage-dialog', role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'appspage-open-title', tabIndex: -1, ref: dialog,
              hidden: !current, style: current ? undefined : { display: 'none' },
              onKeyDown: event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } },
            },
            h('div', { className: 'appspage-bar' },
              current && h(AppIcon, { app: current, size: 26 }),
              h('h2', { id: 'appspage-open-title' }, current?.label ?? ''),
              current && !asking && h('button', { type: 'button', className: 'appspage-quiet appspage-uninstall', 'data-apps-uninstall': current.id, onClick: () => setAsking({ id: current.id }) }, 'Uninstall'),
              h('button', { type: 'button', className: 'appspage-close', 'aria-label': 'Close app', onClick: close },
                h('svg', { width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': true },
                  h('path', { d: 'M2 2l10 10M12 2L2 12', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' })))),
            current && asked && confirmBar(),
            h('div', { className: 'appspage-body' }, opened.map(id =>
              h('div', { key: id, hidden: id !== open, style: id !== open ? { display: 'none' } : undefined }, renderSlot(SLOT, {}, { only: id }))))));
        }

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL, order: 5, label: 'Apps' }, ItemIcon));
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL, children: { [SLOT]: { kind: 'list', scope: 'root' } } }, Page));
      },
    };
  },
});
