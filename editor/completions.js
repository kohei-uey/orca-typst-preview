// Typst completions: `#` functions/snippets, `@` labels/citations, and project file paths.
import { snippetCompletion } from './vendor/codemirror.mjs'

const FUNCTIONS = [
  ['set', 'set ${text}(${font: "New Computer Modern", size: 11pt})', 'set rule'],
  ['show', 'show ${heading}: ${it => it}', 'show rule'],
  ['let', 'let ${name} = ${value}', 'variable / function'],
  ['import', 'import "${file}": ${*}', 'import module'],
  ['include', 'include "${file}"', 'include .typ file'],
  ['figure', 'figure(\n  ${image("fig.png", width: 80%)},\n  caption: [${Caption}],\n) <fig:${label}>', 'figure'],
  ['table', 'table(\n  columns: (${auto}, ${auto}),\n  [${Header 1}], [${Header 2}],\n)', 'table'],
  ['image', 'image("${file}", width: ${80%})', 'insert image'],
  ['bibliography', 'bibliography("${refs.bib}")', 'bibliography'],
  ['outline', 'outline(indent: auto)', 'table of contents'],
  ['heading', 'heading(level: ${1})[${Title}]', 'heading'],
  ['align', 'align(${center})[${content}]', 'alignment'],
  ['grid', 'grid(\n  columns: (${1fr}, ${1fr}),\n  gutter: ${1em},\n  [${Left}], [${Right}],\n)', 'grid'],
  ['columns', 'columns(${2})[${content}]', 'columns'],
  ['block', 'block(${inset: 8pt})[${content}]', 'block'],
  ['box', 'box[${content}]', 'box'],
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
  ['lorem', 'lorem(${50})', 'placeholder'],
  ['page', 'page(paper: "${a4}", margin: ${2.5cm})', 'page setup'],
  ['par', 'par(justify: ${true})', 'paragraph setup'],
  ['math', 'math.equation(block: true)[${}]', 'equation']
]

const functionOptions = FUNCTIONS.map(([name, snippet, detail]) =>
  snippetCompletion(`#${snippet}`, { label: `#${name}`, detail, type: 'function' })
)
const FILE_CONTEXTS = [
  [/#image\s*\(\s*"[^"]*$/, 'images'],
  [/#(?:include|import)\s*(?:\(\s*)?"[^"]*$/, 'typ'],
  [/#bibliography\s*\([^)]*"[^"]*$/, 'bib']
]

export function typstCompletions(getProject) {
  return (context) => {
    const project = getProject() ?? {}
    for (const [re, key] of FILE_CONTEXTS) {
      const match = context.matchBefore(re)
      if (match) {
        return {
          from: match.from + match.text.lastIndexOf('"') + 1,
          options: (project.files?.[key] ?? []).map((file) => ({ label: file, type: 'text' })),
          validFor: /^[^"]*$/
        }
      }
    }
    let match = context.matchBefore(/@[A-Za-z0-9_.:-]*$/)
    if (match && (match.text.length > 1 || context.explicit)) {
      const seen = new Set()
      const options = []
      const push = (key, opt) => {
        if (!seen.has(key)) {
          seen.add(key)
          options.push({ label: `@${key}`, apply: `@${key}`, ...opt })
        }
      }
      for (const f of context.state.doc.toString().matchAll(/(?:^|[^A-Za-z0-9_:/])<([A-Za-z_][A-Za-z0-9_.:-]*)>/g)) {
        push(f[1], { detail: 'label (this file)', type: 'variable' })
      }
      for (const l of project.labels ?? []) {
        push(l.name, { detail: l.context || l.file.split(/[\\/]/).pop(), type: 'variable' })
      }
      for (const e of project.citations ?? []) {
        const surname = e.author.split(/\s+and\s+/)[0]?.split(',')[0]
        push(e.key, {
          detail: [surname, e.year].filter(Boolean).join(' ') || 'citation',
          info: [e.title, e.venue].filter(Boolean).join('\n') || undefined,
          type: 'text'
        })
      }
      return { from: match.from, options, validFor: /^@[A-Za-z0-9_.:-]*$/ }
    }
    match = context.matchBefore(/#[A-Za-z_][A-Za-z0-9_-]*$/) ?? (context.explicit ? context.matchBefore(/#$/) : null)
    return match ? { from: match.from, options: functionOptions, validFor: /^#[A-Za-z0-9_-]*$/ } : null
  }
}
