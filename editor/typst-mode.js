// Lightweight CodeMirror 6 StreamLanguage parser for Typst markup, code, and math.
const KEYWORDS = new Set([
  'let', 'set', 'show', 'import', 'include', 'if', 'else', 'for', 'while', 'in',
  'not', 'and', 'or', 'as', 'return', 'break', 'continue', 'context', 'none', 'auto', 'true', 'false'
])

export const typstMode = {
  name: 'typst',
  startState() {
    return {
      commentDepth: 0,
      rawFence: 0,
      inMath: false,
      inString: false
    }
  },
  token(stream, state) {
    // Nested block comments /* ... */
    if (state.commentDepth > 0) {
      while (!stream.eol()) {
        if (stream.match('/*')) state.commentDepth += 1
        else if (stream.match('*/')) {
          state.commentDepth -= 1
          if (state.commentDepth === 0) break
        } else {
          stream.next()
        }
      }
      return 'comment'
    }

    // Fenced raw blocks ```...```
    if (state.rawFence > 0) {
      const fence = '`'.repeat(state.rawFence)
      if (stream.match(fence)) {
        state.rawFence = 0
        return 'monospace'
      }
      while (!stream.eol()) {
        if (stream.peek() === '`' && stream.match(fence, false)) break
        stream.next()
      }
      return 'monospace'
    }

    // Multi-line double-quoted string
    if (state.inString) {
      while (!stream.eol()) {
        const ch = stream.next()
        if (ch === '\\') {
          stream.next()
        } else if (ch === '"') {
          state.inString = false
          break
        }
      }
      return 'string'
    }

    // Math mode $...$
    if (state.inMath) {
      if (stream.eat('$')) {
        state.inMath = false
        return 'atom'
      }
      if (stream.eat('\\')) {
        stream.next()
        return 'escape'
      }
      while (!stream.eol()) {
        const ch = stream.peek()
        if (ch === '$' || ch === '\\') break
        stream.next()
      }
      return 'atom'
    }

    // Start of line headings: `= Title`, `== Sub`
    if (stream.sol()) {
      stream.eatSpace()
      if (stream.match(/^=+(?=\s|$)/)) {
        stream.skipToEnd()
        return 'heading'
      }
    }

    if (stream.eatSpace()) return null

    // Comments
    if (stream.match('//')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.match('/*')) {
      state.commentDepth = 1
      return 'comment'
    }

    // Escape sequence
    if (stream.eat('\\')) {
      stream.next()
      return 'escape'
    }

    // Raw fenced or inline code
    if (stream.peek() === '`') {
      const m = stream.match(/^`+/)
      const ticks = m[0].length
      if (ticks >= 3) {
        state.rawFence = ticks
        stream.skipToEnd()
        return 'monospace'
      }
      while (!stream.eol()) {
        if (stream.eat('`')) break
        stream.next()
      }
      return 'monospace'
    }

    // Math delimiter
    if (stream.eat('$')) {
      state.inMath = true
      return 'atom'
    }

    // String literal
    if (stream.eat('"')) {
      state.inString = true
      while (!stream.eol()) {
        const ch = stream.next()
        if (ch === '\\') {
          stream.next()
        } else if (ch === '"') {
          state.inString = false
          break
        }
      }
      return 'string'
    }

    // Hash expressions: `#set`, `#let`, `#figure`, `#std.rect`
    if (stream.eat('#')) {
      const id = stream.match(/^[A-Za-z_][A-Za-z0-9_-]*/)
      if (id) {
        return KEYWORDS.has(id[0]) ? 'keyword' : 'tagName'
      }
      return 'keyword'
    }

    // Labels `<sec:intro>` and references/citations `@sec:intro`
    if (stream.match(/^<[A-Za-z_][A-Za-z0-9_.:-]*>/)) return 'labelName'
    if (stream.match(/^@[A-Za-z_](?:[A-Za-z0-9_.:-]*[A-Za-z0-9_-])?/)) return 'link'

    // Numbers & Typst units (`12pt`, `1.5em`, `50%`, `2.5cm`, `1fr`, `90deg`)
    if (stream.match(/^\d+(?:\.\d+)?(?:pt|mm|cm|in|em|fr|%|deg|rad)?\b/)) return 'number'

    // Strong `*...*` and emphasis `_..._`
    if (stream.match(/^\*[^*\n]+\*/)) return 'strong'
    if (stream.match(/^_[^_\n]+_/)) return 'emphasis'

    // Brackets
    if (stream.match(/^[[\]{}()]/)) return 'bracket'

    // Bare keywords inside code blocks
    const word = stream.match(/^[A-Za-z_][A-Za-z0-9_-]*/)
    if (word) {
      if (KEYWORDS.has(word[0])) return 'keyword'
      return null
    }

    stream.next()
    return null
  },
  languageData: {
    commentTokens: { line: '//', block: { open: '/*', close: '*/' } }
  }
}
