'use strict'
/**
 * The normal form of CDL, in which CDL -> CXF -> CDL is byte-identical.
 *
 * CXF is a graph. It records what a class means, and not how its source is
 * written. So 'formatCdl' first gives each class one way to be written, in two steps:
 *
 * 1. 'normalizeCdl' rewrites the code where Modelica allows several ways to
 *    write the same class, see the list there.
 * 2. 'layOut' of cdlLayout.js lays out the result: white space, line breaks and indentation.
 *
 * The translator from CXF to CDL writes its output in the same form. It gets
 * nothing but the CXF, which has no copy of the source. If the output is
 * byte-identical to the formatted source, each token of the source was
 * therefore found in the data of the CXF.
 */

const fs = require('fs')
const antlr4 = require('antlr4/index')
const { layOut, linesOf } = require('./cdlLayout.js')
const ut = require('./util.js')
const ModelicaParser = require('../jsParser/antlrFiles/modelicaParser').modelicaParser
const ModelicaLexer = require('../jsParser/antlrFiles/modelicaLexer').modelicaLexer

const RULE_NAMES = new ModelicaParser(null).ruleNames
/** The attributes of the predefined types. */
const ATTRIBUTES = new Set(['quantity', 'unit', 'displayUnit', 'min', 'max', 'start', 'fixed', 'nominal', 'unbounded', 'stateSelect'])
const BUILT_IN_TYPES = new Set(['Real', 'Integer', 'Boolean', 'String'])
const ruleOf = (node) => (node.symbol === undefined ? RULE_NAMES[node.ruleIndex] : null)
const childrenOf = (node) => node.children ?? []
const find = (node, rule) => childrenOf(node).find((child) => ruleOf(child) === rule)

// ---------------------------------------------------------------------------
// Reading a class
// ---------------------------------------------------------------------------

/**
 * A statement of a class: an element, an equation or an algorithm section.
 *
 * @typedef {Object} Statement
 * @property {'component'|'extends'|'connect'|'other'} kind
 * @property {string} section `public`, `protected`, `equation`, `initial equation` or `algorithm`
 * @property {Object} node node of the parse tree
 * @property {number} line first line in the source
 * @property {number} endLine last line in the source
 * @property {string} [className] name of the class that is defined
 * @property {string[]} [names] names of the components that are declared
 * @property {string} [from] first connector of a connect clause, without white space
 * @property {string} [to] second connector of a connect clause, without white space
 * @property {string[]} comments the `//` and `/*` comments of the statement, see 'attachComments'
 * @property {Map<number, string[]>} innerComments the comments inside of the statement, by the index of the token that they are before
 */

/**
 * Reads the class of a Modelica file.
 *
 * @param {string} text Modelica source
 * @returns {{tree: Object, tokens: Object[], specifier: Object|null, statements: Statement[], annotation: Object|null, classComments: string[],
 *     line: number, endLine: number}} `specifier` is null for a class without a body, such as an enumeration.
 *     `classComments` are the comments of a class that has no statement to which they can belong.
 * @throws {Error} if the file has a syntax error or an external function, or does not store exactly one class
 */
function readClass (text) {
  const lexer = new ModelicaLexer(new antlr4.InputStream(text))
  const stream = new antlr4.CommonTokenStream(lexer)
  const parser = new ModelicaParser(stream)
  const fail = (reason) => { throw new Error(`The file can't be formatted: ${reason}`) }
  for (const recognizer of [lexer, parser]) {
    recognizer.removeErrorListeners()
    recognizer.addErrorListener(Object.assign(new antlr4.error.ErrorListener(), {
      syntaxError: (_recognizer, _symbol, line, column, message) => fail(`syntax error on line ${line}, column ${column + 1}: ${message}`)
    }))
  }
  const tree = parser.stored_definition()
  stream.fill()
  const definitions = tree.class_definition()
  // The grammar doesn't ask for the end of the file, so the parser stops at the first text that it can't read.
  if (stream.LA(1) !== antlr4.Token.EOF) fail(`syntax error on line ${stream.LT(1).line}: unexpected ${stream.LT(1).text}`)
  if (definitions.length !== 1) fail(`it stores ${definitions.length} classes instead of one`)
  const definition = definitions[0]
  const long = definition.class_specifier().long_class_specifier()
  const specifier = long !== null && long.EXTENDS() === null ? long : null
  const statements = []
  let annotation = null
  const add = (node, section) => {
    const statement = { kind: 'other', section, node, line: node.start.line, endLine: endLineOf(node.stop) }
    const component = find(node, 'component_clause')
    const connect = find(node, 'connect_clause')
    const definition = find(node, 'class_definition')
    if (definition !== undefined) statement.className = definition.class_specifier().long_class_specifier()?.IDENT(0).getText()
    if (component !== undefined) {
      statement.kind = 'component'
      statement.names = component.component_list().component_declaration().map((d) => d.declaration().IDENT().getText())
    } else if (find(node, 'extends_clause') !== undefined) {
      statement.kind = 'extends'
    } else if (connect !== undefined && section === 'equation') {
      statement.kind = 'connect'
      statement.from = connect.component_reference(0).getText()
      statement.to = connect.component_reference(1).getText()
    }
    statements.push(statement)
  }
  if (specifier !== null) {
    let section = 'public'
    for (const child of childrenOf(specifier.composition())) {
      const rule = ruleOf(child)
      if (rule === null && ['public', 'protected'].includes(child.getText())) section = child.getText()
      else if (rule === 'element_list') childrenOf(child).filter((c) => ruleOf(c) === 'element').forEach((c) => add(c, section))
      else if (rule === 'equation_section') {
        const name = child.INITIAL() === null ? 'equation' : 'initial equation'
        childrenOf(child).filter((c) => ruleOf(c) === 'equation').forEach((c) => add(c, name))
      } else if (rule === 'algorithm_section') add(child, 'algorithm')
      else if (rule === 'annotation') annotation = child
      else if (rule === null && child.getText() === 'external') fail(`it has an external function on line ${child.symbol.line}`)
    }
  }
  const classComments = attachComments(tree, stream.tokens, statements)
  return { tree, tokens: stream.tokens, specifier, statements, annotation, classComments, line: definition.start.line, endLine: endLineOf(definition.stop) }
}

const endLineOf = (token) => token.line + (token.text.match(/\n/g) ?? []).length

/** Whether a class in a class has nothing but base classes and annotations, so that CXF records it, see 'cxfExtractor.addNestedClass'. */
function isDocumentationClass (definition) {
  const specifier = definition.class_specifier().long_class_specifier()
  return specifier !== null && specifier.EXTENDS() === null && childrenOf(specifier.composition()).every((child) =>
    ruleOf(child) === 'element_list'
      ? childrenOf(child).every((element) => ruleOf(element) !== 'element' || find(element, 'extends_clause') !== undefined)
      : ruleOf(child) === 'annotation' || child.getText() === ';')
}

/**
 * Gives each comment to a statement: to the one that ends on its line, otherwise to the next one that ends after
 * it, otherwise to the last one. An extends clause gets none, as CXF has no node for it.
 *
 * A comment inside of an equation, an algorithm or a class stays there: it belongs to the line of the
 * code (see 'linesOf') that ends before it on its line of the source, otherwise to the line that it is in or before.
 *
 * @returns {string[]} the comments of a class that has no such statement, such as an enumeration
 */
function attachComments (tree, tokens, statements) {
  statements.forEach((statement) => Object.assign(statement, { comments: [], innerComments: new Map() }))
  const owners = statements.filter(({ kind }) => kind !== 'extends')
  const isCode = (token) => token.channel === antlr4.Token.DEFAULT_CHANNEL
  const classComments = []
  let lines
  for (const token of tokens.filter(({ type }) => type === ModelicaLexer.COMMENT || type === ModelicaLexer.LINE_COMMENT)) {
    const text = token.text.trimEnd()
    if (owners.length === 0) {
      classComments.push(text)
      continue
    }
    const isBefore = ({ node }) => node.stop.stop < token.start
    const owner = owners.findLast((s) => s.endLine === token.line && isBefore(s)) ?? owners.find((s) => !isBefore(s)) ?? owners[owners.length - 1]
    const definition = find(owner.node, 'class_definition')
    const isInside = owner.node.start.start < token.start && (!isBefore(owner) || (owner.section === 'algorithm' && owner.endLine === token.line))
    if (owner.kind !== 'other' || !isInside || (definition !== undefined && isDocumentationClass(definition))) {
      owner.comments.push(text)
      continue
    }
    lines ??= linesOf(tree)
    const previous = tokens.slice(0, token.tokenIndex).findLast(isCode)
    const index = previous.text === ';' && previous.line === token.line
      ? previous.tokenIndex
      : tokens.slice(token.tokenIndex).find(isCode).tokenIndex
    const { start } = lines.find((line) => line.start <= index && index <= line.end)
    owner.innerComments.set(start, [...(owner.innerComments.get(start) ?? []), text])
  }
  return classComments
}

// ---------------------------------------------------------------------------
// Writing a class in its normal form
// ---------------------------------------------------------------------------

/**
 * Canonical spelling of an unsigned number: `1.0` and `1e0` are `1`. The JSON
 * and the CXF of this package store numbers, and not their spelling.
 */
const canonicalNumber = (text) => String(Number(text)).replace('e+', 'e')

/** Names whose parts are not separated by blanks. */
const COMPACT_RULES = new Set(['name', 'component_reference'])

class Writer {
  /**
   * @param {function(string): string} resolveClass see 'normalizeCdl'
   * @param {Map<number, string[]>} innerComments the comments to write before a token, by its index
   */
  constructor (resolveClass, innerComments) {
    this.resolveClass = resolveClass
    this.innerComments = innerComments
  }

  /** The text of a node of the parse tree, after the comments that belong before it. */
  text (node) {
    const { tokenIndex } = node.symbol ?? node.start
    const comments = this.innerComments.get(tokenIndex)
    if (comments === undefined) return this.code(node)
    this.innerComments.delete(tokenIndex)
    return `\n${comments.join('\n')}\n${this.code(node)}`
  }

  /** The code of a node of the parse tree, with its tokens separated by blanks. */
  code (node) {
    if (node.symbol !== undefined) {
      return node.symbol.type === ModelicaLexer.UNSIGNED_NUMBER ? canonicalNumber(node.getText()) : node.getText()
    }
    switch (ruleOf(node)) {
      case 'argument_list':
        return this.argumentList(node)
      case 'arithmetic_expression': {
        // `+0.25` is `0.25`
        const [sign, ...rest] = childrenOf(node)
        const parts = ruleOf(sign) === 'add_op' && sign.getText() === '+' ? rest : [sign, ...rest]
        return parts.map((child) => this.text(child)).join(' ')
      }
      case 'named_arguments':
        return this.namedArguments(node)
      case 'element_modification_or_replaceable': {
        const { dimensions } = this
        const modification = find(node, 'element_modification')
        const isAttribute = dimensions !== undefined && ATTRIBUTES.has(modification?.name().getText()) && node.EACH() === null
        this.dimensions = undefined // Only the modifications of the component itself are of an attribute.
        const expression = isAttribute ? find(modification.modification() ?? {}, 'expression') : undefined
        const value = expression === undefined || find(modification.modification(), 'class_modification') !== undefined
          ? undefined
          : this.filledValue(expression, dimensions)
        const text = value === undefined
          ? childrenOf(node).map((child) => this.text(child)).join(' ')
          : `each ${node.FINAL() === null ? '' : 'final '}${modification.name().getText()} = ${value}`
        this.dimensions = dimensions
        return text
      }
      case 'type_specifier':
        return this.className(node.getText())
      case 'extends_clause':
      case 'constraining_clause':
        return childrenOf(node).map((child) => (ruleOf(child) === 'name' ? this.className(child.getText()) : this.text(child))).join(' ')
      default:
        return childrenOf(node).map((child) => this.text(child)).filter((text) => text !== '')
          .join(COMPACT_RULES.has(ruleOf(node)) ? '' : ' ')
    }
  }

  className (name) {
    return BUILT_IN_TYPES.has(name) ? name : this.resolveClass(name)
  }

  /**
   * The arguments of a modification or an annotation, sorted by name. Those of the same name keep their order,
   * and one that is repeated, such as the same `__cdl(...)`, is written once.
   */
  argumentList (node) {
    const nameOf = (argument) => {
      const modification = find(find(argument, 'element_modification_or_replaceable') ?? {}, 'element_modification')
      return modification === undefined ? '~' : modification.name().getText()
    }
    const texts = childrenOf(node).filter((child) => ruleOf(child) === 'argument')
      .map((argument) => ({ name: nameOf(argument), text: this.text(argument) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(({ text }) => text)
    return [...new Set(texts)].join(', ')
  }

  /** The named arguments of a function or a record, such as `Line(color={0,0,127}, points=...)`, sorted by name. */
  namedArguments (node) {
    const args = []
    for (let rest = node; rest !== undefined; rest = find(rest, 'named_arguments')) args.push(find(rest, 'named_argument'))
    return args.map((argument) => ({ name: argument.IDENT().getText(), text: this.text(argument) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(({ text }) => text).join(', ')
  }

  /**
   * The modification of a component. An attribute that has the same value for all elements of an array,
   * `unit=fill("K", n)` for `x[n]`, is written as `each unit="K"`.
   */
  declarationModification (node, dimensions) {
    if (dimensions === '') return this.text(node)
    this.dimensions = dimensions
    const text = this.text(node)
    this.dimensions = undefined
    return text
  }

  /** The value of `fill(value, dimensions)`, or undefined if the expression is not such a call. */
  filledValue (expression, dimensions) {
    const args = /^fill \( ([\s\S]*) \)$/.exec(this.text(expression))?.[1]
    const sizes = ` , ${dimensions.split(/\s*,\s*/).join(' , ')}`
    if (args === undefined || !args.endsWith(sizes)) return undefined
    const value = args.slice(0, -sizes.length)
    return /^(?:"(?:[^"\\]|\\[\s\S])*"|[-\w.]+(?: [\w.]+)?)$/.test(value) ? value : undefined
  }

  /** The declarations of a statement, one for each component. */
  declarations (element) {
    const clause = find(element, 'component_clause')
    const dimensions = clause.array_subscripts()
    return clause.component_list().component_declaration().map((component) =>
      childrenOf(element).map((child) => {
        if (child !== clause) return this.text(child)
        // `Real[2] a[3]` is `Real a[3, 2]`
        const declaration = component.declaration()
        const own = declaration.array_subscripts()
        const subscripts = [own, dimensions].filter((s) => s !== null).map((s) => this.text(s).slice(1, -1).trim())
        const modification = declaration.modification()
        return [this.text(clause.type_prefix()), this.text(clause.type_specifier()),
          declaration.IDENT().getText() + (subscripts.length > 0 ? `[${subscripts.join(', ')}]` : ''),
          modification === null ? '' : this.declarationModification(modification, subscripts.join(', ')),
          ...childrenOf(component).filter((c) => c !== declaration).map((c) => this.text(c))].filter((t) => t !== '').join(' ')
      }).filter((text) => text !== '').join(' '))
  }
}

/**
 * Rewrites a class in the one way that the translator from CXF writes it. The
 * meaning is the same:
 *
 * - the public elements are before the protected ones, and the base classes before the components. Otherwise,
 *   declarations and connect clauses keep their order;
 * - each component has its own declaration;
 * - class names have all their packages, if `resolveClass` finds the class;
 * - the arguments of modifications and annotations, and the named arguments of functions and records, are sorted by name;
 * - an attribute of an array, `unit=fill("K", n)`, is written as `each unit="K"`;
 * - numbers have one spelling: `1.0` and `+1` are `1`;
 * - a comment is before the declaration, equation or algorithm that it belongs to, or before the class if it has none.
 *   Inside of an equation, an algorithm or a class, it is before the line that it belongs to. No comment is left out.
 *
 * The white space of the result has no meaning, see 'formatCdl'.
 *
 * @param {string} text Modelica source of a file that stores one class
 * @param {Object} [options]
 * @param {function(string): string} [options.resolveClass] returns the full name of a class, or the name itself
 * @returns {string}
 * @throws {Error} see 'readClass'
 */
function normalizeCdl (text, { resolveClass = (name) => name } = {}) {
  const { tree, specifier, statements, annotation, classComments } = readClass(text)
  const innerComments = new Map(statements.flatMap((statement) => [...statement.innerComments]))
  const writer = new Writer(resolveClass, innerComments)
  const within = tree.WITHIN() === null ? 'within' : `within ${tree.name()?.getText() ?? ''}`
  const definition = tree.class_definition(0)
  const final = tree.FINAL().length > 0 ? 'final ' : ''
  if (specifier === null) return [`${within};`, ...classComments, `${final}${writer.text(definition)};\n`].join('\n')

  const write = (statement) => [...statement.comments, ...(statement.kind === 'component'
    ? writer.declarations(statement.node)
    : [writer.text(statement.node)]).map((code) => `${code};`)]
  const inSection = (section, isIncluded = () => true) => statements.filter((s) => s.section === section && isIncluded(s))
  const isExtends = ({ kind }) => kind === 'extends'
  const lines = [`${within};`, ...classComments, final + childrenOf(definition).filter((c) => ruleOf(c) !== 'class_specifier').map((c) => writer.text(c)).join(' ') +
    ` ${specifier.IDENT(0).getText()} ${writer.text(specifier.string_comment())}`]
  for (const section of ['public', 'protected']) {
    const elements = inSection(section, (s) => !isExtends(s)).flatMap(write)
    const bases = inSection(section, isExtends).flatMap(write).sort()
    if (section === 'protected' && elements.length + bases.length > 0) lines.push('protected')
    lines.push(...bases, ...elements)
  }
  for (const section of ['initial equation', 'equation']) {
    const equations = inSection(section)
    if (equations.length > 0) lines.push(section, ...equations.flatMap(write))
  }
  for (const { node, comments } of inSection('algorithm')) lines.push(...comments, writer.text(node))
  if (annotation !== null) lines.push(`${writer.text(annotation)};`)
  lines.push(`end ${specifier.IDENT(0).getText()};`)
  if (innerComments.size > 0) throw new Error(`The file can't be formatted: the comment ${[...innerComments.values()][0][0]} would be left out`)
  return lines.join('\n') + '\n'
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/** Writes a class in its normal form, see 'normalizeCdl', with the layout of cdlLayout.js. */
function formatCdl (text, options = {}) {
  const { tree, tokens } = readClass(normalizeCdl(text, options))
  return layOut(tree, tokens)
}

/**
 * Formats a Modelica file, see 'formatCdl'.
 *
 * @param {string} moFile path of the file
 * @param {Object} [options]
 * @param {ClassLookup} [options.lookup] lookup of the used classes, see 'ut.createLookup'
 * @returns {string}
 */
function formatCdlFile (moFile, { lookup = ut.createLookup([moFile]) } = {}) {
  const within = ut.readWithin(moFile) ?? ''
  const resolveClass = (name) => lookup.resolveEnumerationType(name, within, moFile)?.name ?? lookup.resolveTypeSpecifier(name, within, moFile)
  return formatCdl(fs.readFileSync(moFile, 'utf8'), { resolveClass })
}

module.exports = { readClass, normalizeCdl, formatCdl, formatCdlFile }
