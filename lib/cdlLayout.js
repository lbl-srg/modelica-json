'use strict'
/**
 * The layout of CDL: line breaks, indentation and the blanks between tokens.
 *
 * 'layOut' only depends on the tokens of the code, and it writes them all in the
 * same order. So it can't change what a class means, and code that differs only
 * in its white space gets the same layout. The rules are:
 *
 * - each element, equation and statement starts on its own line, and is indented by
 *   two blanks more than what it is in;
 * - the annotation of a declaration or an equation is on a line of its own;
 * - what fits on a line of 80 characters stays on it. Otherwise, the arguments
 *   between parentheses get a line each, vectors are filled line by line, and other code
 *   continues on the next line before a description, a condition, `+`, `-`, `and`, `or`, `then` or `else`;
 * - strings and comments are written as they are.
 */

const ModelicaParser = require('../jsParser/antlrFiles/modelicaParser').modelicaParser
const ModelicaLexer = require('../jsParser/antlrFiles/modelicaLexer').modelicaLexer

const WIDTH = 80
const INDENT = 2
const RULE_NAMES = new ModelicaParser(null).ruleNames

const CLOSING = new Map([['(', ')'], ['[', ']'], ['{', '}'], ['.{', '}']])
/** Tokens without a blank before or after them. */
const NO_BLANK_BEFORE = new Set([',', ';', ')', ']', '}', '.', '.{', ':', '^', '.*'])
const NO_BLANK_AFTER = new Set(['(', '[', '{', '.', '.{', ':', '^'])
/** Keywords that are followed by their arguments, as the name of a function is. */
const CALLABLE = new Set(['annotation', 'connect', 'der', 'initial', 'enumeration'])
/** Keywords before which a line can be broken. */
const BREAK_BEFORE = new Set(['and', 'or', 'then', 'else', 'elseif', 'constrainedby', 'annotation'])

// ---------------------------------------------------------------------------
// The code of one statement
// ---------------------------------------------------------------------------

/**
 * A part of a statement: a token, or a pair of brackets with what is between them.
 *
 * @typedef {Object} Part
 * @property {string} flat the part on one line
 * @property {boolean} blank whether there is a blank before the part
 * @property {boolean} canBreak whether the line can be broken before the part
 * @property {boolean} mustBreak whether the line is always broken before the part
 * @property {string} [open] opening bracket
 * @property {Part[][]} [items] what is between the brackets, separated by `separators`
 * @property {string[]} [separators] the separator after each item but the last one
 */

const isAddOperator = (leaf) => RULE_NAMES[leaf.parentCtx.ruleIndex] === 'add_op'
const isMultiplyOperator = (leaf) => RULE_NAMES[leaf.parentCtx.ruleIndex] === 'mul_op'
const isSign = (leaf) => isAddOperator(leaf) && leaf.parentCtx.parentCtx.children[0] === leaf.parentCtx

/** Whether there is a blank between two tokens that are next to each other. */
function hasBlank (previous, leaf, depth) {
  const before = previous.getText()
  const text = leaf.getText()
  if (isMultiplyOperator(leaf) || isMultiplyOperator(previous)) return true
  if (NO_BLANK_BEFORE.has(text) || NO_BLANK_AFTER.has(before) || isSign(previous)) return false
  if (text === '=' || before === '=') return depth === 0
  if (text === '(') return previous.symbol.type !== ModelicaLexer.IDENT && before !== ']' && !CALLABLE.has(before)
  if (text === '[') return previous.symbol.type !== ModelicaLexer.IDENT
  return true
}

function canBreakBefore (previous, leaf) {
  const text = leaf.getText()
  if (BREAK_BEFORE.has(text)) return true
  if (isAddOperator(leaf)) return !isSign(leaf)
  const isOperand = isAddOperator(previous) || ['=', ':='].includes(previous.getText())
  // The description of a declaration, and its condition
  return !isOperand && (leaf.symbol.type === ModelicaLexer.STRING || (text === 'if' && previous.getText() !== 'end'))
}

const flatten = (parts) => parts.map((part, i) => (i > 0 && part.blank ? ' ' : '') + part.flat).join('')

/** Reads the tokens of a statement. */
function readParts (leaves) {
  let position = 0
  const read = (depth, closing) => {
    const items = [[]]
    const separators = []
    while (position < leaves.length && leaves[position].getText() !== closing) {
      const leaf = leaves[position]
      const previous = leaves[position - 1]
      const text = leaf.getText()
      position++
      if (depth > 0 && (text === ',' || text === ';')) {
        separators.push(text)
        items.push([])
        continue
      }
      const isFirst = previous === undefined
      const part = {
        flat: text,
        blank: !isFirst && hasBlank(previous, leaf, depth),
        canBreak: !isFirst && canBreakBefore(previous, leaf),
        mustBreak: depth === 0 && text === 'annotation'
      }
      if (CLOSING.has(text)) {
        part.open = text
        Object.assign(part, read(depth + 1, CLOSING.get(text)))
        position++
        const gap = text === '{' ? '' : ' '
        part.flat = text + part.items.map((item, i) => flatten(item) + (i < part.separators.length ? part.separators[i] + gap : '')).join('') + CLOSING.get(text)
      }
      items[items.length - 1].push(part)
    }
    return { items, separators }
  }
  return read(0).items[0]
}

const hasArguments = (parts) => parts.some((part) => part.items !== undefined && (part.open === '(' || part.items.some(hasArguments)))

/** Writes text, and knows how much of the line is left. */
class Output {
  constructor () {
    this.text = ''
    this.column = 0
  }

  write (text) {
    this.text += text
    const lineBreak = text.lastIndexOf('\n')
    this.column = lineBreak < 0 ? this.column + text.length : text.length - lineBreak - 1
  }

  startLine (indent) {
    this.write((this.text === '' ? '' : '\n') + ' '.repeat(indent))
  }

  /** Whether a text fits on the line, or on a new one, with `rest` more characters after it. */
  fits (text, rest, column = this.column) {
    return !text.includes('\n') && column + text.length + rest <= WIDTH
  }

  /** @param {number} rest number of characters that must follow on the same line */
  writeParts (parts, indent, rest) {
    const segments = []
    for (const part of parts) {
      if (segments.length === 0 || part.canBreak) segments.push([])
      segments[segments.length - 1].push(part)
    }
    let base = indent
    segments.forEach((segment, i) => {
      const flat = flatten(segment)
      const segmentRest = i === segments.length - 1 ? rest : 0
      if (i > 0) {
        const next = indent + INDENT
        const isBetterOnNewLine = !this.fits(` ${flat}`, segmentRest) &&
          (this.fits(flat, segmentRest, next) || !segment.some((part) => part.items !== undefined))
        if (segment[0].mustBreak || isBetterOnNewLine) {
          this.startLine(next)
          base = next
        } else if (segment[0].blank) this.write(' ')
      }
      if (this.fits(flat, segmentRest)) return this.write(flat)
      segment.forEach((part, j) => {
        if (j > 0 && part.blank) this.write(' ')
        if (part.items === undefined) return this.write(part.flat)
        // The line can be broken again after the next opening bracket.
        const following = segment.slice(j + 1)
        const next = following.findIndex(({ items }) => items !== undefined)
        const sameLine = next < 0 ? flatten(following) : flatten(following.slice(0, next)) + ` ${following[next].open}`
        this.writeBrackets(part, base, sameLine.split('\n')[0].length + (next < 0 ? segmentRest : 0))
      })
    })
  }

  writeBrackets (part, indent, rest) {
    if (this.fits(part.flat, rest)) return this.write(part.flat)
    const { items, separators, open } = part
    const isList = open === '(' || items.some(hasArguments)
    const next = indent + INDENT
    this.write(open)
    items.forEach((item, i) => {
      const itemRest = i < separators.length ? 1 : rest + 1
      if (items.length === 1) return this.writeParts(item, indent, itemRest)
      const gap = i > 0 && open !== '{' ? ' ' : ''
      if (isList || (i > 0 && !this.fits(gap + flatten(item), itemRest))) this.startLine(next)
      else this.write(gap)
      this.writeParts(item, next, itemRest)
      if (i < separators.length) this.write(separators[i])
    })
    this.write(CLOSING.get(open))
  }
}

// ---------------------------------------------------------------------------
// The statements of a class
// ---------------------------------------------------------------------------

const STATEMENTS = new Set(['element', 'equation', 'statement'])
const SECTIONS = new Set(['equation_section', 'algorithm_section'])

/**
 * Visits the tokens of a parse tree in the order of the code, and tells where the layout starts a new line.
 *
 * @param {Object} tree
 * @param {Object} handlers
 * @param {function(Object)} handlers.onToken called with each token but the semicolons that end a line
 * @param {function()} handlers.onLineEnd called when the next token starts a new line. It can be called several times for a line.
 * @param {function(Object)} handlers.onSemicolon called with a semicolon that ends a line
 * @param {function(number)} [handlers.onIndent] called with 1 and -1 when the indentation changes
 */
function visitLines (tree, { onToken, onLineEnd, onSemicolon, onIndent = () => {} }) {
  const visit = (node, parentRule) => {
    if (node.symbol !== undefined) {
      if (node.getText() === ';' && parentRule !== 'primary') onSemicolon(node)
      else onToken(node)
      return
    }
    const rule = RULE_NAMES[node.ruleIndex]
    const isStatement = STATEMENTS.has(rule) || (rule === 'annotation' && parentRule === 'composition')
    const isBlock = isStatement || SECTIONS.has(rule) || rule === 'composition'
    if (isBlock) onLineEnd()
    if (isStatement) onIndent(1)
    for (const child of node.children ?? []) {
      // `public` and `protected`
      if (rule === 'composition' && child.symbol !== undefined && child.getText() !== ';') onLineEnd()
      visit(child, rule)
    }
    if (isBlock) onLineEnd()
    if (isStatement) onIndent(-1)
  }
  visit(tree)
  onLineEnd()
}

/**
 * The lines of the code before those that are too long are broken, as the indices of their first and last token.
 *
 * @param {Object} tree
 * @returns {{start: number, end: number}[]}
 */
function linesOf (tree) {
  const lines = []
  let line
  const add = ({ symbol }) => {
    if (line === undefined) lines.push(line = { start: symbol.tokenIndex })
    line.end = symbol.tokenIndex
  }
  visitLines(tree, {
    onToken: add,
    onLineEnd: () => { line = undefined },
    onSemicolon: (node) => {
      // The semicolon after `end if` or `end when` is on their line, which has ended.
      if (line === undefined && lines.length > 0) line = lines[lines.length - 1]
      add(node)
      line = undefined
    }
  })
  return lines
}

/**
 * Lays out the code of a Modelica file.
 *
 * @param {Object} tree parse tree of the file (rule `stored_definition`)
 * @param {Object[]} tokens all tokens of the file, with its comments
 * @returns {string}
 */
function layOut (tree, tokens) {
  const output = new Output()
  let depth = 0
  let leaves = [] // the tokens of the statement that is being read
  let comments = [] // the comments before them
  let position = 0

  const flush = () => {
    for (const comment of comments) {
      output.startLine(depth * INDENT)
      output.write(comment)
    }
    if (leaves.length > 0) {
      output.startLine(depth * INDENT)
      output.writeParts(readParts(leaves), depth * INDENT, 1)
    }
    comments = []
    leaves = []
  }
  const addLeaf = (leaf) => {
    for (; position < leaf.symbol.tokenIndex; position++) {
      const { type, text } = tokens[position]
      if (type === ModelicaLexer.COMMENT || type === ModelicaLexer.LINE_COMMENT) comments.push(text.trimEnd())
    }
    position++
    leaves.push(leaf)
  }
  visitLines(tree, {
    onToken: addLeaf,
    onLineEnd: flush,
    onSemicolon: (node) => {
      flush()
      output.write(';')
      position = node.symbol.tokenIndex + 1
    },
    onIndent: (change) => { depth += change }
  })
  return output.text + '\n'
}

module.exports = { layOut, linesOf }
