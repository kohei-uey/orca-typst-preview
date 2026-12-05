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
- Errors are underlined in the editor and listed under the build status; the last good PDF stays on screen.
- Typst syntax highlighting, completion, citation and label cards on hover, find in PDF, and a document outline.

## Settings

| Key | Default | Purpose |
| --- | --- | --- |
| `compileMode` | `onSave` | `onSave`: on save and disk changes (like `typst watch`). `onType`: also while typing. Recompile (Ctrl+Enter) always builds. |
| `typstPath` | | Path to `typst` |

The look follows [DESIGN.md](DESIGN.md).

## License

MIT. Based on [shakedm100/orca-latex-preview](https://github.com/shakedm100/orca-latex-preview) with AI assistance. Bundles pdf.js (Apache-2.0) and CodeMirror 6 (MIT).
