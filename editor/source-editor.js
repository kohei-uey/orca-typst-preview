// The Typst source pane of the Editor | PDF view: CodeMirror 6 with a Typst StreamLanguage mode,
// themed from Orca's frame colors.
import {
  basicSetup,
  Compartment,
  Decoration,
  defaultHighlightStyle,
  EditorState,
  EditorView,
  HighlightStyle,
  indentUnit,
  indentWithTab,
  keymap,
  oneDarkHighlightStyle,
  StateEffect,
  StateField,
  StreamLanguage,
  syntaxHighlighting,
  tags
} from './vendor/codemirror.mjs'
import { typstCompletions } from './completions.js'
import { typstMode } from './typst-mode.js'
import { typstTools } from './typst-tools.js'

// Orca sets the `dark` class on <html> before it fires `theme`.
const isDark = () => document.documentElement.classList.contains('dark')

function chrome(dark) {
  return EditorView.theme(
    {
      '&': { backgroundColor: 'var(--bg)', color: 'var(--fg)' },
      '.cm-content': { caretColor: 'var(--fg)' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--fg)' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: dark ? 'rgba(120, 160, 255, 0.28)' : 'rgba(9, 105, 218, 0.18)'
      },
      '.cm-panels': { backgroundColor: 'var(--card)', color: 'var(--fg)' },
      '.cm-searchMatch': { backgroundColor: 'rgba(255, 200, 0, 0.25)' },
      '.cm-tooltip': { backgroundColor: 'var(--card)', border: '1px solid var(--border)' }
    },
    { dark }
  )
}

// Typst syntax palette for dark and light Orca themes.
const typstStyle = (dark) =>
  HighlightStyle.define(
    dark
      ? [
          { tag: tags.heading, color: '#e5c07b', fontWeight: '600' },
          { tag: tags.tagName, color: '#61afef' },
          { tag: tags.keyword, color: '#c678dd' },
          { tag: tags.atom, color: '#56b6c2' },
          { tag: tags.string, color: '#98c379' },
          { tag: tags.number, color: '#d19a66' },
          { tag: tags.labelName, color: '#e06c75' },
          { tag: tags.link, color: '#61afef' },
          { tag: tags.monospace, color: '#98c379' },
          { tag: tags.strong, fontWeight: '600' },
          { tag: tags.emphasis, fontStyle: 'italic' },
          { tag: tags.bracket, color: '#abb2bf' },
          { tag: tags.comment, color: '#7f848e', fontStyle: 'italic' },
          { tag: tags.escape, color: '#56b6c2' }
        ]
      : [
          { tag: tags.heading, color: '#0550ae', fontWeight: '600' },
          { tag: tags.tagName, color: '#0b4fa8' },
          { tag: tags.keyword, color: '#8a1fa8' },
          { tag: tags.atom, color: '#0b7a55' },
          { tag: tags.string, color: '#116329' },
          { tag: tags.number, color: '#a35200' },
          { tag: tags.labelName, color: '#953800' },
          { tag: tags.link, color: '#0969da' },
          { tag: tags.monospace, color: '#116329' },
          { tag: tags.strong, fontWeight: '600' },
          { tag: tags.emphasis, fontStyle: 'italic' },
          { tag: tags.bracket, color: '#57606a' },
          { tag: tags.comment, color: '#6a737d', fontStyle: 'italic' },
          { tag: tags.escape, color: '#0b7a55' }
        ]
  )

const highlight = (dark) => [
  syntaxHighlighting(typstStyle(dark)),
  syntaxHighlighting(dark ? oneDarkHighlightStyle : defaultHighlightStyle)
]

// Lines with compile errors, shaded until the next build.
const setErrorLines = StateEffect.define()
const errorLines = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    value = value.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (effect.is(setErrorLines)) {
        const lines = [...new Set(effect.value)].filter((line) => line >= 1 && line <= transaction.state.doc.lines).sort((a, b) => a - b)
        value = Decoration.set(
          lines.map((line) => Decoration.line({ class: 'cm-error-line' }).range(transaction.state.doc.line(line).from))
        )
      }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field)
})

// One line highlighted briefly after jumping from an issue or outline entry.
const setFlash = StateEffect.define()
const flashField = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    value = value.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (effect.is(setFlash)) {
        value = effect.value === null ? Decoration.none : Decoration.set([Decoration.line({ class: 'cm-flash-line' }).range(effect.value)])
      }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field)
})

/**
 * @param {HTMLElement} parent
 * @param {{ text: string, readOnly: boolean, onChange: (text: string) => void, getProject: () => any }} options
 */
export function createSourceEditor(parent, { text, readOnly, onChange, getProject }) {
  const themeSlot = new Compartment()
  let applyingOutside = false
  const tools = typstTools(getProject)

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        keymap.of([indentWithTab]),
        indentUnit.of('  '),
        StreamLanguage.define(typstMode),
        EditorView.lineWrapping,
        EditorState.languageData.of(() => [{ autocomplete: typstCompletions(getProject) }]),
        flashField,
        tools.extensions,
        errorLines,
        themeSlot.of([chrome(isDark()), highlight(isDark())]),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingOutside) onChange(update.state.doc.toString())
        })
      ]
    })
  })

  orca.on('theme', () => {
    view.dispatch({ effects: themeSlot.reconfigure([chrome(isDark()), highlight(isDark())]) })
  })

  return {
    focus: () => view.focus(),
    hasFocus: () => view.hasFocus,
    replace(next) {
      const current = view.state.doc.toString()
      if (current === next) return
      let start = 0
      while (start < current.length && start < next.length && current[start] === next[start]) start += 1
      let endCurrent = current.length
      let endNext = next.length
      while (endCurrent > start && endNext > start && current[endCurrent - 1] === next[endNext - 1]) {
        endCurrent -= 1
        endNext -= 1
      }
      applyingOutside = true
      try {
        view.dispatch({ changes: { from: start, to: endCurrent, insert: next.slice(start, endNext) } })
      } finally {
        applyingOutside = false
      }
    },
    goToLine(line, column = 1) {
      const target = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines))
      const colOffset = Math.min(Math.max(0, (Number(column) || 1) - 1), target.length)
      const anchor = target.from + colOffset
      view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
      view.focus()
    },
    getPlace() {
      const { anchor, head } = view.state.selection.main
      return { anchor, head, top: view.lineBlockAtHeight(view.scrollDOM.scrollTop).from }
    },
    setPlace(place) {
      const length = view.state.doc.length
      const clamp = (n) => Math.min(Math.max(0, Number(n) || 0), length)
      view.dispatch({
        selection: { anchor: clamp(place.anchor), head: clamp(place.head) },
        effects: EditorView.scrollIntoView(clamp(place.top), { y: 'start' })
      })
    },
    flashLine(line) {
      const target = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines))
      view.dispatch({
        selection: { anchor: target.from },
        effects: [EditorView.scrollIntoView(target.from, { y: 'center' }), setFlash.of(target.from)]
      })
      view.focus()
      setTimeout(() => view.dispatch({ effects: setFlash.of(null) }), 1400)
    },
    projectChanged() {
      view.dispatch({ effects: tools.projectChanged() })
    },
    markErrors(lines) {
      view.dispatch({ effects: setErrorLines.of(lines) })
    }
  }
}
