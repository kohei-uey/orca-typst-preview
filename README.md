# Typst Preview for Orca

Live **Editor | PDF** and **PDF** views for Typst `.typ` files in [Orca](https://github.com/stablyai/orca).

![Typst Preview in Orca](docs/preview.png)

## Requirements

- Orca 1.4.248+
- [`typst`](https://github.com/typst/typst) CLI 0.11+ on `PATH` (or set `typstPath`)

## Install

```sh
orca plugin install https://github.com/kohei-uey/orca-typst-preview --approve
```

## Features

- Rebuilds on save and on any project file change on disk, like `typst watch`; optionally as you type, from unsaved edits. Stale builds are cancelled.
- Multi-file projects: finds the main file via `#include`/`#import`, a `// typst-root: main.typ` comment, or the toolbar switcher.
- Diagnostics in the editor; the last valid PDF stays on screen.
- Typst syntax highlighting, completion, and a document outline.

## Settings

| Key | Default | Purpose |
| --- | --- | --- |
| `compileMode` | `onSave` | `onSave`: on save and disk changes (like `typst watch`). `onType`: also while typing. `manual`: only on Recompile (Ctrl+Enter) |
| `debounceMs` | `250` | Delay before compiling (ms) |
| `typstPath` | | Path to `typst` |
| `rootDir` | | `typst --root` |
| `fontPath` | | `typst --font-path` |
| `outDir` | | PDF output folder (default: Orca cache) |

## License

MIT. Based on [shakedm100/orca-latex-preview](https://github.com/shakedm100/orca-latex-preview) with AI assistance. Bundles pdf.js (Apache-2.0) and CodeMirror 6 (MIT).
