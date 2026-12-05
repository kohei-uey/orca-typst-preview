// Lightweight CodeMirror 6 StreamLanguage parser for Typst markup, code, and math.
const KEYWORDS = new Set([
  'let', 'set', 'show', 'import', 'include', 'if', 'else', 'for', 'while', 'in',
  'not', 'and', 'or', 'as', 'return', 'break', 'continue', 'context', 'none', 'auto',
  'true', 'false'
])

function readString(stream, state) {
  while (!stream.eol()) {
    const ch = stream.next()
    if (ch === '\\') stream.next()
    else if (ch === '"') {
      state.inString = false
      break
    }
  }
  return 'string'
}

export const typstMode = {
  name: 'typst',
  startState: () => ({ commentDepth: 0, rawFence: 0, inMath: false, inString: false }),
  token(stream, state) {
    if (state.commentDepth > 0) {
      while (!stream.eol()) {
        if (stream.match('/*')) state.commentDepth += 1
        else if (stream.match('*/') && --state.commentDepth === 0) break
        else stream.next()
      }
      return 'comment'
    }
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
    if (state.inString) return readString(stream, state)
    if (state.inMath) {
      if (stream.eat('$')) { state.inMath = false; return 'atom' }
      if (stream.eat('\\')) { stream.next(); return 'escape' }
      while (!stream.eol() && stream.peek() !== '$' && stream.peek() !== '\\') stream.next()
      return 'atom'
    }
    if (stream.sol()) {
      stream.eatSpace()
      if (stream.match(/^=+(?=\s|$)/)) { stream.skipToEnd(); return 'heading' }
    }
    if (stream.eatSpace()) return null
    if (stream.match('//')) { stream.skipToEnd(); return 'comment' }
    if (stream.match('/*')) { state.commentDepth = 1; return 'comment' }
    if (stream.eat('\\')) { stream.next(); return 'escape' }
    if (stream.peek() === '`') {
      const ticks = stream.match(/^`+/)[0].length
      if (ticks >= 3) { state.rawFence = ticks; stream.skipToEnd(); return 'monospace' }
      while (!stream.eol()) if (stream.eat('`')) break; else stream.next()
      return 'monospace'
    }
    if (stream.eat('$')) { state.inMath = true; return 'atom' }
    if (stream.eat('"')) { state.inString = true; return readString(stream, state) }
    if (stream.eat('#')) {
      const id = stream.match(/^[A-Za-z_][A-Za-z0-9_-]*/)
      return id && !KEYWORDS.has(id[0]) ? 'tagName' : 'keyword'
    }
    if (stream.match(/^<[A-Za-z_][A-Za-z0-9_.:-]*>/)) return 'labelName'
    if (stream.match(/^@[A-Za-z_](?:[A-Za-z0-9_.:-]*[A-Za-z0-9_-])?/)) return 'link'
    if (stream.match(/^\d+(?:\.\d+)?(?:pt|mm|cm|in|em|fr|%|deg|rad)?\b/)) return 'number'
    if (stream.match(/^\*[^*\n]+\*/)) return 'strong'
    if (stream.match(/^_[^_\n]+_/)) return 'emphasis'
    if (stream.match(/^[[\]{}()]/)) return 'bracket'
    const word = stream.match(/^[A-Za-z_][A-Za-z0-9_-]*/)
    if (word) return KEYWORDS.has(word[0]) ? 'keyword' : null
    stream.next()
    return null
  },
  languageData: { commentTokens: { line: '//', block: { open: '/*', close: '*/' } } }
}
