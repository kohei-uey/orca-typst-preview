// CodeMirror 6 source pane for the Editor | PDF view, themed from Orca's frame colors.
import {
  basicSetup, Compartment, Decoration, EditorState, EditorView, HighlightStyle, indentUnit,
  indentWithTab, keymap, GutterMarker, lineNumberMarkers, RangeSet, setDiagnostics,
  StateEffect, StateField, StreamLanguage, syntaxHighlighting, tags
} from './vendor/codemirror.mjs'
import { typstMode } from './typst-mode.js'
import { typstTools } from './typst-tools.js'

const isDark = () => document.documentElement.classList.contains('dark')
const chrome = (dark) =>
  EditorView.theme(
    {
      '&': { backgroundColor: 'var(--tp-bg)', color: 'var(--tp-fg)' },
      '.cm-content': { caretColor: 'var(--tp-fg)' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: 'var(--tp-selection)'
      },
      '.cm-panels': { backgroundColor: 'var(--tp-surface-card)', color: 'var(--tp-fg)' },
      '.cm-searchMatch': { backgroundColor: 'var(--tp-find-hit)' }
    },
    { dark }
  )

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

function rangeAt(doc, line, column) {
  const target = doc.line(Math.min(Math.max(1, line), doc.lines))
  const from = target.from + Math.min(Math.max(0, (Number(column) || 1) - 1), target.length)
  const word = /^[#@]?[\p{L}\p{N}_.:-]+/u.exec(doc.sliceString(from, target.to))
  return { from, to: Math.min(target.to, from + (word ? word[0].length : 1)) }
}

const setFlash = StateEffect.define()
const flashField = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes)
    for (const e of tr.effects) {
      if (e.is(setFlash)) {
        value = e.value === null
          ? Decoration.none
          : Decoration.set([Decoration.line({ class: 'cm-flash-line' }).range(e.value)])
      }
    }
    return value
  },
  provide: (f) => EditorView.decorations.from(f)
})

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
  update(value, tr) {
    value = value.map(tr.changes)
    for (const e of tr.effects) if (e.is(setLineMarks)) value = e.value
    return value
  },
  provide: (f) => lineNumberMarkers.from(f)
})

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
        flashField,
        typstTools(getProject),
        lineMarkField,
        syntaxHighlighting(typstStyle),
        themeSlot.of(chrome(isDark())),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !applyingOutside) onChange(u.state.doc.toString())
        })
      ]
    })
  })
  // CodeMirror measures wrapped line heights in requestAnimationFrame, which never fires
  // while Orca's window is hidden; until then the gutter follows estimated heights.
  view.measure()
  orca.on('theme', () => view.dispatch({ effects: themeSlot.reconfigure(chrome(isDark())) }))

  function jump(line, column = 1, flash = false) {
    const target = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines))
    const anchor = target.from + Math.min(Math.max(0, (Number(column) || 1) - 1), target.length)
    const effects = [EditorView.scrollIntoView(anchor, { y: 'center' })]
    if (flash) effects.push(setFlash.of(target.from))
    view.dispatch({ selection: { anchor }, effects })
    view.focus()
    if (flash) setTimeout(() => view.dispatch({ effects: setFlash.of(null) }), 1400)
  }

  return {
    focus: () => view.focus(),
    hasFocus: () => view.hasFocus,
    replace(next) {
      const cur = view.state.doc.toString()
      if (cur === next) return
      let start = 0
      let endCur = cur.length
      let endNext = next.length
      while (start < endCur && start < endNext && cur[start] === next[start]) start += 1
      while (endCur > start && endNext > start && cur[endCur - 1] === next[endNext - 1]) {
        endCur -= 1
        endNext -= 1
      }
      applyingOutside = true
      try {
        view.dispatch({ changes: { from: start, to: endCur, insert: next.slice(start, endNext) } })
      } finally {
        applyingOutside = false
      }
    },
    goToLine: (line, column = 1) => jump(line, column, false),
    flashLine: (line) => jump(line, 1, true),
    showDiagnostics(issues) {
      const diagnostics = issues.map((issue) => ({
        ...rangeAt(view.state.doc, issue.line, issue.column),
        severity: issue.severity === 'warning' ? 'warning' : 'error',
        message: [issue.message, ...(issue.hints ?? []).map((h) => `Hint: ${h}`)].join('\n')
      }))
      const lines = new Map()
      for (const d of diagnostics) {
        const from = view.state.doc.lineAt(d.from).from
        if (lines.get(from) !== 'error') lines.set(from, d.severity)
      }
      const marks = RangeSet.of([...lines].map(([from, s]) => markers[s].range(from)), true)
      const spec = setDiagnostics(view.state, diagnostics)
      view.dispatch({ ...spec, effects: [spec.effects, setLineMarks.of(marks)].flat() })
    }
  }
}
