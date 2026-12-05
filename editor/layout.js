// The markup of both views. The PDF view is the preview pane alone; the Editor | PDF view puts the
// source pane and a divider in front of it. Class names say what a part is, so style.css can
// restyle it without touching this file.
const icon = (path, kind = '') => `<svg class="${kind}" viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`
const MINUS = icon('<path d="M5 12h14" />')
const PLUS = icon('<path d="M12 5v14M5 12h14" />')
const MORE = icon('<circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" />', 'filled')
const UP = icon('<path d="M6 15l6-6 6 6" />')
const DOWN = icon('<path d="M6 9l6 6 6-6" />')
const CLOSE = icon('<path d="M6 6l12 12M18 6L6 18" />')
const FIND = icon('<circle cx="11" cy="11" r="6" /><path d="M20 20l-4.5-4.5" />')
const OUTLINE = icon('<path d="M4 6h16M8 12h12M12 18h8" />')
const SAVE = icon('<path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14" />')
const REBUILD = icon('<path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />')

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'

const item = (action, svg, label, shortcut = '') =>
  `<button class="menu-item" type="button" role="menuitem" data-action="${action}">${svg}<span class="menu-label">${label}</span>${shortcut ? `<kbd class="menu-shortcut">${shortcut}</kbd>` : ''}</button>`

const preview = `
  <section class="preview-pane" aria-label="PDF preview">
    <header class="toolbar">
      <button id="status" class="toolbar-button build-status" type="button" aria-controls="problems" aria-expanded="false"></button>
      <button id="mainToggle" class="toolbar-button main-toggle" type="button" commandfor="mainMenu" command="toggle-popover" aria-haspopup="menu" hidden><span id="mainName"></span>${DOWN}</button>
      <span class="toolbar-spacer"></span>
      <span id="page" class="page-nav" hidden><input id="pageInput" class="page-input" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" aria-label="Page number" /><span id="pageCount" class="page-count"></span></span>
      <div id="zoomGroup" class="zoom-group" role="group" aria-label="Zoom">
        <button id="zoomOut" class="icon-button" type="button" title="Zoom out (${mod}-)" aria-label="Zoom out">${MINUS}</button>
        <button id="zoomLabel" class="zoom-value" type="button" title="Fit to width (${mod}0)">Fit</button>
        <button id="zoomIn" class="icon-button" type="button" title="Zoom in (${mod}=)" aria-label="Zoom in">${PLUS}</button>
      </div>
      <button id="recompile" class="toolbar-button is-primary" type="button" title="Recompile (${mod}Enter)" hidden>Recompile</button>
      <button id="more" class="icon-button more-button" type="button" commandfor="moreMenu" command="toggle-popover" aria-label="More actions" title="More actions">${MORE}</button>
    </header>
    <div id="moreMenu" class="menu" popover role="menu" aria-label="More actions">
      ${item('find', FIND, 'Find in PDF', `${mod}F`)}
      ${item('outline', OUTLINE, 'Outline', `${mod}Shift+O`)}
      <div class="menu-separator" role="separator"></div>
      ${item('save', SAVE, 'Save PDF as…')}
      ${item('recompile', REBUILD, 'Recompile', `${mod}Enter`)}
    </div>
    <div id="mainMenu" class="menu main-menu" popover role="menu" aria-label="Compile as"></div>
    <div id="outline" class="menu outline-menu" popover role="menu" aria-label="Outline"></div>
    <section id="problems" class="problems-panel" aria-label="Problems" hidden></section>
    <div id="findBar" class="find-bar" role="search" hidden>
      <input id="findInput" class="find-input" type="search" placeholder="Find in PDF" aria-label="Find in PDF" spellcheck="false" autocomplete="off" />
      <span id="findCount" class="find-count" aria-live="polite"></span>
      <button id="findPrev" class="icon-button" type="button" title="Previous match (Shift+Enter)" aria-label="Previous match">${UP}</button>
      <button id="findNext" class="icon-button" type="button" title="Next match (Enter)" aria-label="Next match">${DOWN}</button>
      <button id="findClose" class="icon-button" type="button" title="Close (Esc)" aria-label="Close find">${CLOSE}</button>
    </div>
    <div class="viewer-frame">
      <div id="buildEdge" class="build-edge" aria-hidden="true"></div>
      <main id="viewer" class="viewer" tabindex="0">
        <div id="empty" class="empty-state" hidden><p class="empty-title"></p><p class="empty-text"></p><code class="empty-command"></code><button id="emptyRecompile" class="toolbar-button is-primary" type="button" hidden>Recompile</button><div class="empty-choices"></div></div>
      </main>
    </div>
  </section>`

const source = `
  <section id="source" class="source-pane" aria-label="Typst source"></section>
  <div id="divider" class="divider" role="separator" aria-orientation="vertical" tabindex="0" title="Drag to resize"></div>`

/** Fills `root` with the markup of `mode` ('pdf' | 'split'). */
export function renderLayout(root, mode) {
  root.innerHTML = (mode === 'split' ? source : '') + preview
}
