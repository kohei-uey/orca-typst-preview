// Typst completions for the source pane: `#` functions/keywords, `@` labels and citations,
// and project file paths for `#image`, `#include`, `#import`, and `#bibliography`.
import { snippetCompletion } from './vendor/codemirror.mjs'

const FUNCTIONS = [
  ['set', 'set ${text}(${font: "New Computer Modern", size: 11pt})', 'set rule'],
  ['show', 'show ${heading}: ${it => it}', 'show rule'],
  ['let', 'let ${name} = ${value}', 'variable / function'],
  ['import', 'import "${file}": ${*}', 'import module'],
  ['include', 'include "${file}"', 'include .typ file'],
  ['figure', 'figure(\n  ${image("fig.png", width: 80%)},\n  caption: [${Caption}],\n) <fig:${label}>', 'figure with caption'],
  ['table', 'table(\n  columns: (${auto}, ${auto}),\n  [${Header 1}], [${Header 2}],\n  [${Cell 1}], [${Cell 2}],\n)', 'table'],
  ['image', 'image("${file}", width: ${80%})', 'insert image'],
  ['bibliography', 'bibliography("${refs.bib}")', 'bibliography'],
  ['outline', 'outline(indent: auto)', 'table of contents'],
  ['heading', 'heading(level: ${1})[${Title}]', 'heading function'],
  ['align', 'align(${center})[${content}]', 'alignment'],
  ['grid', 'grid(\n  columns: (${1fr}, ${1fr}),\n  gutter: ${1em},\n  [${Left}], [${Right}],\n)', 'grid layout'],
  ['columns', 'columns(${2})[${content}]', 'multi-column layout'],
  ['block', 'block(${inset: 8pt})[${content}]', 'block container'],
  ['box', 'box[${content}]', 'inline container'],
  ['rect', 'rect(${inset: 8pt})[${content}]', 'rectangle'],
  ['pagebreak', 'pagebreak()', 'new page'],
  ['colbreak', 'colbreak()', 'column break'],
  ['parbreak', 'parbreak()', 'paragraph break'],
  ['v', 'v(${1em})', 'vertical space'],
  ['h', 'h(${1em})', 'horizontal space'],
  ['link', 'link("${https://example.com}")[${text}]', 'hyperlink'],
  ['footnote', 'footnote[${note}]', 'footnote'],
  ['cite', 'cite(<${key}>)', 'citation'],
  ['ref', 'ref(<${label}>)', 'reference'],
  ['emph', 'emph[${text}]', 'italic'],
  ['strong', 'strong[${text}]', 'bold'],
  ['underline', 'underline[${text}]', 'underline'],
  ['strike', 'strike[${text}]', 'strikethrough'],
  ['text', 'text(${fill: blue})[${content}]', 'styled text'],
  ['raw', 'raw("${code}", lang: "${python}")', 'raw code'],
  ['lorem', 'lorem(${50})', 'placeholder text'],
  ['page', 'page(paper: "${a4}", margin: ${2.5cm})', 'page setup'],
  ['par', 'par(justify: ${true})', 'paragraph setup'],
  ['math', 'math.equation(block: true)[${}]', 'equation']
]

const functionOptions = FUNCTIONS.map(([name, snippet, detail]) =>
  snippetCompletion(`#${snippet}`, { label: `#${name}`, detail, type: 'function' })
)

/** @param {() => any} getProject  latest `typst.project` snapshot, or null */
export function typstCompletions(getProject) {
  return (context) => {
    const project = getProject() ?? {}
    const text = context.state.doc.toString()

    // File paths inside `#image("...")`, `#include "..."`, `#import "..."`, `#bibliography("...")`.
    let match = context.matchBefore(/#image\s*\(\s*"[^"]*$/)
    if (match) {
      const from = match.from + match.text.lastIndexOf('"') + 1
      return {
        from,
        options: (project.files?.images ?? []).map((file) => ({ label: file, type: 'text' })),
        validFor: /^[^"]*$/
      }
    }
    match = context.matchBefore(/#(?:include|import)\s*(?:\(\s*)?"[^"]*$/)
    if (match) {
      const from = match.from + match.text.lastIndexOf('"') + 1
      return {
        from,
        options: (project.files?.typ ?? []).map((file) => ({ label: file, type: 'text' })),
        validFor: /^[^"]*$/
      }
    }
    match = context.matchBefore(/#bibliography\s*\([^)]*"[^"]*$/)
    if (match) {
      const from = match.from + match.text.lastIndexOf('"') + 1
      return {
        from,
        options: (project.files?.bib ?? []).map((file) => ({ label: file, type: 'text' })),
        validFor: /^[^"]*$/
      }
    }

    // `@label` and `@citation` references.
    match = context.matchBefore(/@[A-Za-z0-9_.:-]*$/)
    if (match && (match.text.length > 1 || context.explicit)) {
      const seen = new Set()
      const options = []
      for (const found of text.matchAll(/(?:^|[^A-Za-z0-9_:/])<([A-Za-z_][A-Za-z0-9_.:-]*)>/g)) {
        if (!seen.has(found[1])) {
          seen.add(found[1])
          options.push({ label: `@${found[1]}`, apply: `@${found[1]}`, detail: 'label (this file)', type: 'variable' })
        }
      }
      for (const label of project.labels ?? []) {
        if (!seen.has(label.name)) {
          seen.add(label.name)
          options.push({
            label: `@${label.name}`,
            apply: `@${label.name}`,
            detail: label.context || label.file.split(/[\\/]/).pop(),
            type: 'variable'
          })
        }
      }
      for (const entry of project.citations ?? []) {
        if (!seen.has(entry.key)) {
          seen.add(entry.key)
          options.push({
            label: `@${entry.key}`,
            apply: `@${entry.key}`,
            detail: [entry.author.split(/\s+and\s+/)[0]?.split(',')[0], entry.year].filter(Boolean).join(' ') || 'citation',
            info: [entry.title, entry.venue].filter(Boolean).join('\n') || undefined,
            type: 'text'
          })
        }
      }
      return { from: match.from, options, validFor: /^@[A-Za-z0-9_.:-]*$/ }
    }

    // `#` functions and keywords.
    match = context.matchBefore(/#[A-Za-z_][A-Za-z0-9_-]*$/)
    if (!match && context.explicit) match = context.matchBefore(/#$/)
    if (match) {
      return { from: match.from, options: functionOptions, validFor: /^#[A-Za-z0-9_-]*$/ }
    }

    return null
  }
}
