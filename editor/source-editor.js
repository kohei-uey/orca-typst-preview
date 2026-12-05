// The Typst source pane of the Editor | PDF view: CodeMirror 6 with a Typst StreamLanguage mode,
// themed from Orca's frame colors.
import {
  basicSetup,
  Compartment,
  Decoration,
  EditorState,
  EditorView,
  HighlightStyle,
  indentUnit,
  indentWithTab,
  keymap,
  GutterMarker,
  lineNumberMarkers,
  RangeSet,
  setDiagnostics,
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

// Colors live in style.css (tokens); the theme only tells CodeMirror whether the page is dark.
const chrome = (dark) =>
  EditorView.theme(
    {
      '&': { backgroundColor: 'var(--tp-bg)', color: 'var(--tp-fg)' },
      '.cm-content': { caretColor: 'var(--tp-fg)' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--tp-selection)' },
      '.cm-panels': { backgroundColor: 'var(--tp-surface-card)', color: 'var(--tp-fg)' },
      '.cm-searchMatch': { backgroundColor: 'var(--tp-find-hit)' }
    },
    { dark }
  )

// Typst syntax colors come from CSS variables (style.css), so they follow the theme by themselves.
const syntax = (name) => `var(--syntax-${name})`
const typstStyle = HighlightStyle.define([
  { tag: tags.heading, color: syntax('heading'), fontWeight: '600' },
  { tag: tags.tagName, color: syntax('tag') },
  { tag: tags.keyword, color: syntax('keyword') },
  { tag: [tags.atom, tags.escape], color: syntax('atom') },
  { tag: [tags.string, tags.monospace], color: syntax('string') },
  { tag: tags.number, color: syntax('number') },
  { tag: tags.labelName, color: syntax('label') },
  { tag: tags.link, color: syntax('link'), textDecoration: 'underline', textUnderlineOffset: '2px' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.bracket, color: syntax('bracket') },
  { tag: tags.comment, color: syntax('comment'), fontStyle: 'italic' }
])

/** The source position of a 1-based line and column, and the end of the word that starts there. */
function rangeAt(doc, line, column) {
  const target = doc.line(Math.min(Math.max(1, line), doc.lines))
  const from = target.from + Math.min(Math.max(0, (Number(column) || 1) - 1), target.length)
  const word = /^[#@]?[\p{L}\p{N}_.:-]+/u.exec(doc.sliceString(from, target.to))
  return { from, to: Math.min(target.to, from + (word ? word[0].length : 1)) }
}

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

// Line numbers of lines with a compile error or warning take that color (style.css).
class SeverityMarker extends GutterMarker {
  constructor(severity) {
    super()
    this.elementClass = `cm-line-number-${severity}`
  }
}
const markers = { error: new SeverityMarker('error'), warning: new SeverityMarker('warning') }
const setLineMarks = StateEffect.define()
const lineMarkField = StateField.define({
  create: () => RangeSet.empty,
  update(value, transaction) {
    value = value.map(transaction.changes)
    for (const effect of transaction.effects) if (effect.is(setLineMarks)) value = effect.value
    return value
  },
  provide: (field) => lineNumberMarkers.from(field)
})

/**
 * @param {HTMLElement} parent
 * @param {{ text: string, readOnly: boolean, onChange: (text: string) => void, getProject: () => any }} options
 */
export function createSourceEditor(parent, { text, readOnly, onChange, getProject }) {
  const themeSlot = new Compartment()
  let applyingOutside = false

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
        typstTools(getProject),
        lineMarkField,
        syntaxHighlighting(typstStyle),
        themeSlot.of(chrome(isDark())),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingOutside) onChange(update.state.doc.toString())
        })
      ]
    })
  })

  orca.on('theme', () => {
    view.dispatch({ effects: themeSlot.reconfigure(chrome(isDark())) })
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
    /** Shows compile diagnostics ({ line, column, severity, message, hints }) of this file inline. */
    showDiagnostics(issues) {
      const diagnostics = issues.map((issue) => ({
        ...rangeAt(view.state.doc, issue.line, issue.column),
        severity: issue.severity === 'warning' ? 'warning' : 'error',
        message: [issue.message, ...(issue.hints ?? []).map((hint) => `Hint: ${hint}`)].join('\n')
      }))
      // One marker per line; an error outranks a warning on the same line.
      const lines = new Map()
      for (const diagnostic of diagnostics) {
        const from = view.state.doc.lineAt(diagnostic.from).from
        if (lines.get(from) !== 'error') lines.set(from, diagnostic.severity)
      }
      const marks = RangeSet.of([...lines].map(([from, severity]) => markers[severity].range(from)), true)
      const spec = setDiagnostics(view.state, diagnostics)
      view.dispatch({ ...spec, effects: [spec.effects, setLineMarks.of(marks)].flat() })
    }
  }
}
