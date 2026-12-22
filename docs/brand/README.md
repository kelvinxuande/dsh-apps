# Brand

How dsh-apps looks in its README, its docs and on GitHub. The app itself stays neutral: no brand colour or font goes into `plugins/apps/client/` or into an app scaffold, and `plugins/whitelabel/brand/` is for each user's own brand: it ships with this one's mark as the logo that replaces DeepSeek's, for a user to replace.

## Name and tagline

- **Product:** Apps Agent, a builder mode for DeepSeek Harness. **Repository and package:** dsh-apps. **Library:** dsh-apps-library.
- **Tagline:** Not everything should be AI, every time. There is no second line.
- **Chinese tagline:** 不是所有事，每次都该交给 AI。

## Status words

`proven`, `proposed`, `stale` and `retired` are defined in the [README](../../README.md#the-rule); use them with exactly that meaning.

## Colours

| Name | Hex | Use | Text-safe shade |
|---|---|---|---|
| Ink | `#0A0F18` | Text, dark backgrounds | |
| White | `#FFFFFF` | Light backgrounds, the mark on Ink | |
| Paper | `#F4F6F9` | Light panels | |
| Square / Dark | `#121826` | Dark panels | |
| Slate | `#6B7585` | Secondary text | `#5B6678` on Paper, `#8A94A3` on Ink |
| Coral | `#E23D28` | The twin, and fail | `#C8402F` for small text on White |
| Proven | `#0F9B6E` | Pass only | `#14855B` for small text on White |

An app's icon uses two of these: Ink on a light page and White on a dark one (`plugins/apps/src/icon.ts`).

## Type

| Face | For |
|---|---|
| Space Grotesk | Headings, the wordmark |
| Inter | Body text |
| JetBrains Mono | Code, statuses, fingerprints |
| Noto Sans SC | Chinese |

## Logo: the Pair

Two equal rounded squares on the diagonal, overlapping 75%, with the overlap cut out.

| File | Fill |
|---|---|
| `mark.svg` | `currentColor`, the surrounding text colour |
| `mark-white.svg` | White, for Ink and dark backgrounds |
| `mark-ink.svg` | Ink, for White and Paper |

- One colour only.
- Clear space is 16% of the mark's width on every side.
- No gradients, glows or shadows.
- Don't recolour it, fill the cut-out, stretch it or rotate it.

## Banner, diagram and social preview

- `readme-header.svg` and `readme-header@2x.png`: the README header on Ink, 1280 by 400 (the PNG at twice that).
- `readme-header-light.svg` and `readme-header-light@2x.png`: the same header on White.
- `components-ink-animated.svg` and `components-white-animated.svg`: the component diagram in the README, on Ink and on White. Dots move along the arrows and the step numbers light in turn; it holds still under `prefers-reduced-motion`.
- `components-white@2x.png`: a still copy of the diagram, the README's fallback where `<picture>` is not honoured.
- `demo.gif`: a sped-up recording of two builds in the Desktop app: a blind check catches a bug in the first before it installs, and the second extends and reuses the first's connector. It is shown in the README under the diagram. 1280 by 800.
- `social-preview.png` and `social-preview@2x.png`: the GitHub social preview, 1280 by 640 (the second at twice that). It is set in the repository's Settings, not in a file.
- Black and white only: on Ink, white type and the small mono line in #8A94A3; on White, Ink type and the small mono line in #5B6678. No Coral and no large background mark.
- The README's `<picture>` elements show the ink version in dark mode and the white one in light mode.
- dsh-apps-library keeps its own copy of the two header PNGs, in a brand folder under its `.github`: a change to the header is made there too.
- The diagram is drawn from [the architecture](../../plugins/apps/docs/architecture.md). A change there that the diagram shows (a stage, a tool, the gate) means redrawing it, in both versions and both formats.
