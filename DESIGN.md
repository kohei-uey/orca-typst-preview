---
version: alpha
name: Typst Preview
description: >-
  Design system for the Orca Typst Preview plugin. A calm, Orca-native writing
  companion with one unified corner radius scale, a single-row 32px toolbar,
  and a 2px progress/stale edge above the PDF well. Every color and the base
  radius come from Orca's --orca-* variables; the values below are the light
  and dark fallbacks when Orca does not supply them.
colors:
  primary: "#0969da"
  on-primary: "#ffffff"
  error: "#cf222e"
  warning: "#b26b00"
  success: "#1a7f37"
  surface: "#ffffff"
  on-surface: "#1f2328"
  on-surface-muted: "#6e7781"
  surface-raised: "#f6f8fa"
  surface-hover: "color-mix(in srgb, #1f2328 7%, transparent)"
  outline: "#d0d7de"
  canvas: "color-mix(in srgb, #ffffff 92%, #1f2328 8%)"
  page: "#ffffff"
  find-hit: "color-mix(in srgb, #b26b00 28%, transparent)"
  find-hit-current: "color-mix(in srgb, #b26b00 55%, transparent)"
  dark:
    primary: "#4daafc"
    on-primary: "#0b1929"
    error: "#f85149"
    warning: "#d29922"
    success: "#3fb950"
    surface: "#1e1e1e"
    on-surface: "#cccccc"
    on-surface-muted: "#8b949e"
    surface-raised: "#252526"
    surface-hover: "color-mix(in srgb, #cccccc 7%, transparent)"
    outline: "#333333"
    canvas: "color-mix(in srgb, #1e1e1e 92%, #cccccc 8%)"
typography:
  body:
    fontFamily: system-ui
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.45
  body-strong:
    fontFamily: system-ui
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.45
  title:
    fontFamily: system-ui
    fontSize: 13px
    fontWeight: 600
    lineHeight: 1.4
  code:
    fontFamily: ui-monospace
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.55
rounded:
  sm: 4px
  md: 6px
  full: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  toolbar-height: 32px
  control-height: 24px
  progress-height: 2px
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
  surface-enter:
    duration: 160ms
    delay: 0ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
  surface-exit:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  progress-appear:
    duration: 160ms
    delay: 300ms
    timingFunction: ease-out
  line-flash:
    duration: 600ms
    delay: 0ms
    timingFunction: ease-out
components:
  toolbar:
    backgroundColor: "{colors.surface}"
    height: 32px
    padding: 4px
  button-ghost:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.sm}"
    height: 24px
    padding: 8px
  button-ghost-hover:
    backgroundColor: "{colors.surface-hover}"
  button-icon:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface-muted}"
    size: 24px
    rounded: "{rounded.sm}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.sm}"
    height: 24px
    padding: 8px
  zoom-group:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.sm}"
    height: 24px
  menu:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: 4px
  menu-item:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.sm}"
    padding: 4px
  hover-card:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: 8px
  find-bar:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: 4px
  problems-panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: 8px
  problem-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: 8px
  progress-line:
    backgroundColor: "{colors.primary}"
    height: 2px
  stale-edge:
    backgroundColor: "{colors.error}"
    height: 2px
  page:
    backgroundColor: "{colors.page}"
  canvas:
    backgroundColor: "{colors.canvas}"
---

# Design System: Typst Preview

## Overview

A calm, Orca-native writing companion for `.typ` documents. While the user is writing, the source and the PDF page lead; all plugin chrome recedes into a single 32px toolbar row.

Three principles govern the system:

1. **Orca owns the look.** Every surface, text, border, accent, and corner radius comes from Orca's `--orca-*` variables (`tokens.css` provides light and dark fallbacks). Extra semantic colors (warning, success, find highlights) are derived via `color-mix()` so they adapt automatically.
2. **One radius scale everywhere.** Containers (menus, hover cards, find bar, problems panel) use `md` (`6px`, anchored to `--orca-radius`); interactive items and inputs inside them (buttons, inputs, menu rows, problem rows, zoom group, find highlights) use `sm` (`4px`). No pill/capsule chips and no square `0px` menu rows.
3. **Calm by default, loud only on failure.** A fast build shows no progress spinner or overlay. Only what helps while writing stays visible in the toolbar: build state (plus problem count when problems exist), page number, and zoom. Everything else lives in the overflow menu (`⋯`) or disappears.

## Colors

- **Surface (`--tp-bg` → `--orca-background`):** toolbar, source editor, problems panel, find bar.
- **Raised surface (`--tp-surface-raised` → `--orca-popover`, fallback `--orca-card`):** overflow menu, outline menu, main-file menu, and citation/label hover cards.
- **Hover (`--tp-hover`, 7% foreground over transparent):** all ghost buttons, icon buttons, menu items, and problem rows.
- **Canvas (`--tp-canvas`, 8% foreground mixed into background):** the well behind PDF pages.
- **Page (`--tp-page`, `#ffffff`):** PDF pages remain white in both light and dark themes because Typst output is print-faithful.
- **Primary (`--tp-primary` → `--orca-primary`):** focus rings, the 2px build progress line, and the `Recompile` button when visible (manual mode or after failure).
- **Functional:** `--tp-error` (`--orca-destructive`) for failed status, stale-page 2px edge, and error squiggles; `--tp-warning` (`#b26b00` light / `#d29922` dark) for warning counts and find highlights; `--tp-success` (`#1a7f37` light / `#3fb950` dark) is reserved and not shown on normal builds.
- **Find highlights:** `color-mix(in srgb, var(--tp-warning) 28%, transparent)` (55% for the active hit with a `1px solid var(--tp-warning)` outline). Never use `mix-blend-mode: multiply`, which disappears on dark canvases.

## Typography

System sans-serif (`system-ui`) for chrome and system monospace (`ui-monospace`) for source code and command snippets. At most three sizes:

- **Body (`12px` / `1.45`, weights `400` and `600`):** all toolbar controls, menus, problem messages, muted file locations, hover cards, and find bar. No `11px` micro-text.
- **Title (`13px` / `1.4`, weight `600`):** empty-state and `Typst not found` headings.
- **Code (`13px` / `1.55`, weight `400`, monospace):** CodeMirror source pane and inline command/code snippets.
- **Numeric alignment:** `font-variant-numeric: tabular-nums` on build times, page numbers, zoom percentages, and find counts so the toolbar never shifts as values change.

## Layout

- **Split view:** CSS grid `var(--split, 50%) 5px minmax(0, 1fr)` with a draggable divider (clamped 20%–80%, double-click resets). Visible divider line is `1px`; interactive hit target is `8px`.
- **PDF-only view:** single preview column using the exact same toolbar markup.
- **Single-row toolbar (`32px` height):** never wraps at any width down to `360px`.
  - Left: Status button (`0.4 s`, `2 warnings`, `Error on line 15`), optional Main-file switcher (`main.typ ▾`, shown only for subfiles).
  - Spacer (`flex: 1`).
  - Right: Page box (`1 / 12`), Zoom group (`−` | `Fit` | `+`), optional `Recompile` button (shown only in manual mode or after a build failure), and Overflow menu button (`⋯`).
  - At container width `≤ 420px`, the page box moves into the overflow menu.
- **Below the toolbar:** at most one panel is open at a time (either Problems panel or Find bar), keeping the PDF well maximally visible.
- **Spacing:** `4px` base grid (`4, 8, 12, 16, 24`). Toolbar padding `4px 8px`, control gap `4px`, group gap `8px`, panel padding `8px 12px`, page gap `12px`.

## Elevation & Depth

Flat surfaces separated by `1px solid var(--tp-border)`. Only two shadows exist:

- **PDF page:** `0 1px 2px rgba(0, 0, 0, 0.20)`
- **Menus & hover cards:** `0 6px 20px rgba(0, 0, 0, 0.24)`

## Shapes

One unified corner radius scale anchored to `--orca-radius` (`6px` fallback):

- **`md` (`6px`):** popovers (overflow menu, outline menu, main-file menu), citation/label hover cards, find bar, problems panel, empty-state action cards.
- **`sm` (`4px`, `calc(var(--tp-radius-md) - 2px)`):** all buttons, icon buttons, inputs, segmented zoom group, menu items, problem rows, fold placeholders, and find highlights.
- **`full` (`9999px`):** exclusively for the `6px` status dot inside the problems list. Capsule chips (`10px` radius) are removed from the toolbar.

## Motion & Micro-interaction

Fast, understated, and `prefers-reduced-motion` safe. Only `transform` and `opacity` (plus `background-color` on hover) are animated; never `transition: all` and never `ease-in` on entering surfaces.

- **Buttons & hover states:** `120ms` `cubic-bezier(0.23, 1, 0.32, 1)` on `background-color`.
- **Menus & panels:** `160ms` `cubic-bezier(0.23, 1, 0.32, 1)` enter (`opacity: 0 → 1`, `translateY(-4px → 0)`); `120ms` `ease-out` exit. Implemented with native `popover` and `@starting-style`.
- **Build progress line:** `2px` primary-colored bar at the top edge of the page well. Appears only after a `300ms` delay (`--tp-duration-progress-delay`) so fast incremental builds show zero motion, and disappears immediately on completion.
- **Line jump flash:** `600ms` `ease-out` background fade on the target source line.
- **Reduced motion (`prefers-reduced-motion: reduce`):** progress line is static (no sweep), menus fade without `translateY` motion, and line flash uses a static tint.

## Voice & Content Strategy

- **Tone:** factual, calm, concise. State what happened and the next action; never explain plugin internals.
- **Status copy:** `0.4 s` (or `12 ms` under 1 s) on success, `2 warnings`, `Error on line 15`, `3 errors`, `Compiling…` (only if > 300ms).
- **Stale state:** when a build fails over an existing PDF, show the `2px` `--tp-error` stale edge above the page well and `Showing the last good build` in the problems panel header and status tooltip.
- **Missing Typst:** `Typst not found`, one primary `Set path…` button, and a copyable platform install command (`winget install Typst.Typst` / `brew install typst`).

## Components

- **Toolbar:** `32px` single-row header with ghost controls (`24px` height).
- **Status control:** ghost button displaying build time or problem summary in semantic color; clicking toggles the Problems panel.
- **Zoom group:** three joined ghost controls (`−`, `Fit` / `125%`, `+`) inside a single `1px` bordered container (`--tp-radius-sm`).
- **Overflow menu (`⋯`):** native `popover` anchored to the `⋯` button, containing `Find in PDF` (`Ctrl+F`), `Outline` (`Ctrl+Shift+O`), `Save PDF as…`, `Recompile` (`Ctrl+Enter`), and `Main file…` (when applicable). Shortcuts are right-aligned in muted text.
- **Outline menu:** native `popover` listing document headings indented by level, with the active section in `body-strong` (`600`).
- **Problems panel:** collapsible region below the toolbar (`--tp-radius-md` inset or bordered strip). Header shows `Showing the last good build` when stale; each row (`--tp-radius-sm` on hover) shows a `6px` status dot, message first, and `file:line` in muted text, plus a final `Show compiler output` `<details>` row.
- **Find bar:** compact single-row search bar below the toolbar with input, `1 of 5` tabular count, previous/next buttons, and close button.
- **Hover card:** lean `4px`-padded (`8px` inner) raised surface (`--tp-radius-md`) for `@label` and citation previews: title in `body-strong`, one-line snippet or bibliography entry, and muted `file:line` reference.

## Do's and Don'ts

- **Do** derive every color and corner radius from `--orca-*` variables via `tokens.css`.
- **Do** keep the toolbar on a single `32px` row; move secondary actions to the overflow menu rather than wrapping.
- **Do** use one radius scale (`6px` containers, `4px` nested controls) across every surface, including menu items and hover cards.
- **Don't** show word count, the `Log` chip, toast notifications, or a permanent blue `Recompile` button during normal writing.
- **Don't** show "Compiling…" over the page well or flash a spinner for fast (< 300ms) builds.
- **Don't** use `mix-blend-mode: multiply` on find highlights.
