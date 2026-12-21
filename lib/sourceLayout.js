'use strict'
/**
 * The source layout of a class: what CXF needs, besides its S231 data, so that
 * CDL -> CXF -> CDL gives byte-identical Modelica files (EQ-1 of
 * https://github.com/lbl-srg/obc/issues/174).
 *
 * The export calls 'addSource' to record, in LBL: properties only, the order,
 * line numbers, comments and text of the declarations and connect clauses. See
 * docs/cxf-namespaces.md for these properties.
 *
 * The S231 data stays authoritative. Each text is stored with a digest of the
 * S231 data that was exported with it. 'applyLayout' uses the text only while
 * the digest still matches, so if a tool changes the CXF, what it changed is
 * written from the S231 data, and the rest of the file is kept as it was.
 */

const crypto = require('crypto')
const antlr4 = require('antlr4/index')
const logger = require('winston')
const cr = require('./connectReference.js')
const ModelicaParser = require('../jsParser/antlrFiles/modelicaParser').modelicaParser
const ModelicaLexer = require('../jsParser/antlrFiles/modelicaLexer').modelicaLexer
const jsonld = require('./jsonld.js')

/** Prefixes of the terms that the translator reads, and their namespaces. */
const NAMESPACES = {
  S231: 'http://data.ashrae.org/S231#',
  S231_SSPC: 'urn:231_SSPC#',
  LBL: 'urn:lbl#',
  qudt: 'http://qudt.org/schema/qudt/',
  unit: 'http://qudt.org/vocab/unit/',
  q: 'http://qudt.org/vocab/quantitykind/',
  modelica: 'https://modelica.org/',
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  ex: 'http://example.org#'
}

/** Properties of this module, which are not part of the digests. */
const SOURCE_PROPERTIES = new Set(['LBL:sourceFile', 'LBL:sourceLine', 'LBL:sourceLayout', 'LBL:packageOrder',
  'LBL:version', 'LBL:uses', 'LBL:connectionDetail', 'S231:cdlLineNumStart', 'S231:cdlLineNumEnd'])
/** Properties that depend on the connections, which are compared one by one. */
const CONNECTION_PROPERTIES = new Set(['S231:isConnectedTo', 'S231:hasInstance'])
const COMPONENT_PROPERTIES = ['S231:hasInput', 'S231:hasOutput', 'S231:containsBlock', 'S231:hasParameter', 'S231:hasConstant']
/** Properties of the class node that are written in the header of the class, or in an extends clause. */
const HEADER_PROPERTIES = new Set(['S231:label', 'S231:description', 'S231:extends'])

const EX = 'ex:'

const asArray = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value])

// ---------------------------------------------------------------------------
// Normalizing a CXF document
// ---------------------------------------------------------------------------

/** Properties whose values are nodes, whether the CXF writes them as `{"@id": ...}` or as strings. */
const NODE_PROPERTIES = new Set([...COMPONENT_PROPERTIES, ...CONNECTION_PROPERTIES, 'S231:isOfDataType'])
const CONTAINMENT_PROPERTIES = [...COMPONENT_PROPERTIES, 'S231:hasInstance']
const NODE_PROPERTY_IRIS = new Set([...NODE_PROPERTIES].map((p) => NAMESPACES.S231 + p.slice('S231:'.length)).concat(...NODE_PROPERTIES))
const isBlank = (id) => id.startsWith('_:')

/**
 * Reads a CXF document in any form of JSON-LD, whatever prefixes the tool that wrote it uses.
 *
 * - The terms have the prefixes of NAMESPACES. The namespace of the class of
 *   the document becomes `ex`, whatever it is.
 * - Percent escapes are decoded, as `mul[1].y` is `mul%5B1%5D.y` in an IRI.
 * - A component has the id `<class>.<name>`, see 'getNames'.
 *
 * @param {Object|Object[]} cxf CXF document
 * @returns {{nodes: Object[], toId: function(string): string, idKeys: string[]}} the nodes, a function that gives the
 *     id of a node from the one in the document, and the names of the property `@id` in the document
 */
function readDocument (cxf) {
  const { nodes, prefixes: written, expandId, idKeys } = jsonld.flatten(cxf, (property) => NODE_PROPERTY_IRIS.has(property))
  const isNamespace = (iri) => typeof iri === 'string' && /[#/:]$/.test(iri)
  const prefixes = new Map(Object.entries(NAMESPACES).map(([prefix, iri]) => [iri, prefix]))
  for (const [prefix, iri] of Object.entries(written)) {
    // A prefix of this package that is bound to another namespace, such as https://data.ashrae.org/S231#.
    if (isNamespace(iri) && !prefixes.has(iri)) prefixes.set(iri, prefix)
  }
  const getCompact = () => {
    const byLength = [...prefixes].sort((a, b) => b[0].length - a[0].length)
    return (iri) => {
      const entry = byLength.find(([ns]) => iri.startsWith(ns))
      const compact = entry ? `${entry[1]}:${iri.slice(entry[0].length)}` : iri
      try {
        return compact.includes('%') ? decodeURIComponent(compact) : compact
      } catch (err) {
        return compact
      }
    }
  }
  let compact = getCompact()
  // The id of a node without any namespace is the name of a class or component.
  const compactId = (id) => (id.includes(':') ? compact(id) : EX + id)
  const compactValue = (value) => {
    if (value === null || typeof value !== 'object') return value
    if ('@id' in value) return { '@id': compactId(value['@id']) }
    return '@list' in value ? { '@list': value['@list'].map(compactValue) } : value
  }
  const compactNodes = () => nodes.map((node) => Object.fromEntries(Object.entries(node).map(([key, value]) => {
    if (key === '@id') return [key, compactId(value)]
    const convert = key === '@type' ? (t) => (typeof t === 'string' ? compact(t) : t) : key.includes(':') ? compactValue : (v) => v
    return [key.startsWith('@') ? key : compact(key), Array.isArray(value) ? value.map(convert) : convert(value)]
  })))
  let compacted = compactNodes()
  // The classes of another tool can be in any namespace, which is that of the class of the document.
  const classIndex = compacted.indexOf(findClassNode(compacted))
  if (classIndex >= 0 && !/^(ex|S231|_):/.test(compacted[classIndex]['@id'])) {
    const namespace = /^.*[#/:]/.exec(nodes[classIndex]['@id'])
    if (namespace !== null) {
      prefixes.set(namespace[0], 'ex')
      compact = getCompact()
      compacted = compactNodes()
    }
  }
  const names = getNames(compacted)
  const rename = (id) => names.get(id) ?? id
  if (names.size > 0) {
    const renameIn = (value) => (value !== null && typeof value === 'object' && '@id' in value ? { '@id': rename(value['@id']) } : value)
    compacted = compacted.map((node) => Object.fromEntries(Object.entries(node).map(([key, value]) =>
      [key, key === '@id' ? rename(value) : key === '@type' ? value : Array.isArray(value) ? value.map(renameIn) : renameIn(value)])))
  }
  return { nodes: embedBlankNodes(compacted), toId: (id) => rename(compactId(expandId(id))), idKeys }
}

/**
 * The ids `<class>.<name>` of the components that have another one: a blank
 * node, or an id that doesn't tell the class, such as a UUID. The name is the
 * label, and the class is the node that has the component.
 */
function getNames (nodes) {
  const names = new Map()
  const byId = new Map(nodes.map((node) => [node['@id'], node]))
  const classNode = findClassNode(nodes)
  const labelOf = (node) => asArray(node['S231:label']).map(literalValue).find((label) => typeof label === 'string')?.split('[')[0].trim()
  const isName = (label) => label !== undefined && /^[A-Za-z_]\w*$/.test(label)
  const localName = (id) => id.slice(id.indexOf(':') + 1)
  const visited = new Set()
  const visit = (node, id) => {
    visited.add(node)
    for (const child of CONTAINMENT_PROPERTIES.flatMap((property) => asArray(node[property]))) {
      const childId = child?.['@id'] ?? child
      const childNode = byId.get(childId)
      if (childNode === undefined || visited.has(childNode)) continue
      const [local, parent] = [localName(childId), localName(id)]
      const isNamed = !isBlank(childId) && local.startsWith(parent) && /^[.[]/.test(local.slice(parent.length))
      const label = labelOf(childNode)
      if (!isNamed && isName(label) && !byId.has(`${id}.${label}`)) names.set(childId, `${id}.${label}`)
      visit(childNode, names.get(childId) ?? childId)
    }
  }
  if (classNode === undefined) return names
  const id = classNode['@id']
  if (isBlank(id) && isName(labelOf(classNode))) names.set(id, EX + labelOf(classNode))
  visit(classNode, names.get(id) ?? id)
  return names
}

/**
 * Writes the blank nodes that are only the value of another node, such as a
 * qudt:hasFactorUnit, into this node, and leaves out those that say nothing.
 */
function embedBlankNodes (nodes) {
  const blanks = new Map(nodes.filter((node) => isBlank(node['@id'])).map((node) => [node['@id'], node]))
  if (blanks.size === 0) return nodes
  const embed = (value, trail) => {
    const blank = value !== null && typeof value === 'object' ? blanks.get(value['@id']) : undefined
    if (blank === undefined || trail.includes(blank)) return value
    return Object.fromEntries(Object.entries(blank).filter(([key]) => key !== '@id').sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, v]) => [key, embedAll(key, v, [...trail, blank])]))
  }
  const embedAll = (key, value, trail) => (key.startsWith('@') || NODE_PROPERTIES.has(key)
    ? value
    : Array.isArray(value) ? value.map((v) => embed(v, trail)) : embed(value, trail))
  const isPartOfClass = (node) => asArray(node['@type']).concat(Object.keys(node)).some((term) => /^(S231|ex):/.test(term))
  return nodes.filter((node) => !isBlank(node['@id']) || isPartOfClass(node))
    .map((node) => Object.fromEntries(Object.entries(node).map(([key, value]) => [key, embedAll(key, value, [])])))
}

/**
 * A copy of a CXF document as a list of nodes with the prefixes of NAMESPACES
 * in its properties, types and ids, see 'readDocument'.
 *
 * @param {Object|Object[]} cxf CXF document
 * @returns {{'@context': Object, '@graph': Object[]}}
 * @throws {jsonld.CxfError} for a feature of JSON-LD that is not read
 */
function normalizeCxf (cxf) {
  if (cxf === null || typeof cxf !== 'object') return cxf
  return { '@context': NAMESPACES, '@graph': readDocument(cxf).nodes }
}

/** The value of a JSON-LD literal, as a JavaScript value. */
function literalValue (value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value['@list'])) return value['@list'].map(literalValue)
  const type = value['@type'] || ''
  const raw = value['@value']
  if (/[#:](decimal|double|float|integer|int|long|short|byte|(non)?(Negative|Positive|negative|positive)Integer|unsigned(Int|Long|Short|Byte))$/.test(type)) {
    return Number.isNaN(Number(raw)) ? raw : Number(raw)
  }
  if (/[#:]boolean$/.test(type)) return raw === true || raw === 'true' || raw === '1'
  return raw
}

// ---------------------------------------------------------------------------
// Digests of the S231 data
// ---------------------------------------------------------------------------

/** The statements of a node, in an order that does not depend on the serialization. */
function nodeStatements (node, isIncluded) {
  const statements = []
  for (const [property, value] of Object.entries(node)) {
    if (property !== '@type' && (!/^(S231|S231_SSPC|LBL|qudt):/.test(property) || SOURCE_PROPERTIES.has(property) ||
      CONNECTION_PROPERTIES.has(property) || !isIncluded(property))) continue
    for (const item of asArray(value)) {
      if (property === '@type') {
        if (/^(S231|ex|modelica):/.test(item)) statements.push(JSON.stringify([property, item]))
      } else if (item !== null && typeof item === 'object' && '@id' in item) {
        statements.push(JSON.stringify([property, { id: item['@id'] }]))
      } else {
        statements.push(JSON.stringify([property, literalValue(item)]))
      }
    }
  }
  return statements.sort()
}

/** The digest of any JSON data: the first 16 hexadecimal characters of its SHA-256. */
const hash = (data) => crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16)

/**
 * The digests of the parts of a class, which depend on its S231 data but
 * neither on the order nor on the prefixes of the CXF document.
 */
class Digests {
  /**
   * @param {Object[]} nodes nodes of the graph, see 'normalizeCxf'
   * @param {Object} classNode node of the class
   */
  constructor (nodes, classNode) {
    this.classNode = classNode
    this.nodes = nodes
    this.byName = new Map()
    const prefix = classNode['@id'] + '.'
    for (const node of nodes) {
      if (typeof node['@id'] !== 'string' || !node['@id'].startsWith(prefix)) continue
      const name = node['@id'].slice(prefix.length).split(/[.[]/)[0]
      if (!this.byName.has(name)) this.byName.set(name, [])
      this.byName.get(name).push(node)
    }
  }

  /** Digest of components that are declared together. */
  element (names) {
    return hash(names.map((name) => (this.byName.get(name) || [])
      .map((node) => [node['@id'], nodeStatements(node, () => true)])
      .filter(([, statements]) => statements.length > 0)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))))
  }

  /** Digest of the id, the name, the kind and the description of the class. */
  header () {
    return hash([this.classNode['@id'], nodeStatements(this.classNode, (p) => HEADER_PROPERTIES.has(p) && p !== 'S231:extends')])
  }

  extendsClause () {
    return hash(asArray(this.classNode['S231:extends']).map(literalValue).sort())
  }

  /** Digest of the annotation of the class, which includes the point list entries that it propagates. */
  annotation () {
    const flags = this.nodes.filter((node) => node !== this.classNode && 'S231:generatePointlist' in node)
      .map((node) => [node['@id'], nodeStatements(node, (p) => p === 'S231:generatePointlist')])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    return hash([nodeStatements(this.classNode, (p) => !HEADER_PROPERTIES.has(p) && !COMPONENT_PROPERTIES.includes(p)), flags])
  }

  /** Digest of a class that is written as a whole, such as an enumeration. */
  definition () {
    return hash(this.nodes.map((node) => [node['@id'], nodeStatements(node, () => true)])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1)))
  }
}

// ---------------------------------------------------------------------------
// Reading the layout of a Modelica file
// ---------------------------------------------------------------------------

/**
 * Split the text of a Modelica file into the parts that the translator can write.
 * The texts of the parts, joined, are the text of the file. Each part is one of
 *
 * - `{ text }`: white space and comments between the other parts,
 * - `{ part: 'within' | 'header' | 'annotation' | 'end' | 'definition', text }`,
 * - `{ part: 'section', name, text }`: `protected`, `equation`, ...,
 * - `{ part: 'element', names, text }`: the declaration of one or several components,
 * - `{ part: 'extends', name, text }`,
 * - `{ part: 'connect', from, to, text }`, to which 'addSource' adds `pairs` if CXF records it as other connections,
 * - `{ part: 'other', kind, text }`: code that has no S231 equivalent, such as an equation.
 *
 * All parts but white space have the `line` on which they start.
 *
 * @param {string} text Modelica source
 * @returns {Object[]|null} null if the file does not store exactly one class, or has a syntax error
 */
function readLayout (text) {
  const lexer = new ModelicaLexer(new antlr4.InputStream(text))
  const parser = new ModelicaParser(new antlr4.CommonTokenStream(lexer))
  lexer.removeErrorListeners()
  parser.removeErrorListeners()
  const tree = parser.stored_definition()
  const classes = tree.class_definition()
  if (parser._syntaxErrorsCount > 0 || classes.length !== 1) return null

  const parts = []
  let end = 0
  const add = (first, last, part) => {
    if (first.start > end) parts.push({ text: text.slice(end, first.start) })
    parts.push(Object.assign({}, part, { line: first.line, text: text.slice(first.start, last.stop + 1) }))
    end = last.stop + 1
  }
  const isToken = (node) => node.symbol !== undefined
  const startOf = (node) => (isToken(node) ? node.symbol : node.start)
  const stopOf = (node) => (isToken(node) ? node.symbol : node.stop)
  /** Calls `visit` with each child of `ctx` that is followed by a semicolon, and with the semicolon. */
  const eachStatement = (children, visit) => {
    children.forEach((child, i) => {
      const next = children[i + 1]
      if (!isToken(child) && next !== undefined && isToken(next) && next.getText() === ';') visit(child, next.symbol)
    })
  }

  const top = tree.children
  const classIndex = top.indexOf(classes[0])
  const semicolon = top[classIndex + 1].symbol
  if (tree.WITHIN() !== null) {
    add(top[0].symbol, top.slice(0, classIndex).filter((c) => c.getText() === ';')[0].symbol, { part: 'within' })
  }
  const first = classIndex > 0 && top[classIndex - 1].getText() === 'final' ? top[classIndex - 1].symbol : classes[0].start
  const specifier = classes[0].class_specifier().long_class_specifier()
  if (specifier === null || specifier.EXTENDS() !== null) {
    add(first, semicolon, { part: 'definition' })
  } else {
    const comment = specifier.string_comment()
    const hasComment = comment !== null && comment.children !== null && comment.children !== undefined && comment.children.length > 0
    add(first, hasComment ? comment.stop : specifier.IDENT(0).symbol, { part: 'header' })

    const readElements = (list) => eachStatement(list.children || [], (element, last) => {
      const clause = element.component_clause()
      const extendsClause = element.extends_clause()
      let part
      if (clause !== null) {
        part = { part: 'element', names: clause.component_list().component_declaration().map((d) => d.declaration().IDENT().getText()) }
      } else if (extendsClause !== null) {
        part = { part: 'extends', name: extendsClause.name().getText() }
      } else {
        part = { part: 'other', kind: element.import_clause() !== null ? 'import clause' : 'class definition' }
      }
      add(element.start, last, part)
    })
    const readEquations = (section) => {
      const isInitial = section.INITIAL() !== null
      add(section.start, section.EQUATION().symbol, { part: 'section', name: isInitial ? 'initial equation' : 'equation' })
      eachStatement(section.children, (equation, last) => {
        const connect = equation.connect_clause()
        add(equation.start, last, connect !== null && !isInitial
          ? { part: 'connect', from: connect.component_reference(0).getText(), to: connect.component_reference(1).getText() }
          : { part: 'other', kind: 'equation' })
      })
    }

    const composition = specifier.composition()
    const children = composition.children || []
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      if (isToken(child)) {
        const name = child.getText()
        if (name === 'public' || name === 'protected') {
          add(child.symbol, child.symbol, { part: 'section', name })
        } else if (name === 'external') {
          const last = children.findIndex((c, j) => j > i && c.getText() === ';')
          add(child.symbol, children[last].symbol, { part: 'other', kind: 'external function' })
          i = last
        }
      } else if (child.ruleIndex === ModelicaParser.RULE_element_list) {
        readElements(child)
      } else if (child.ruleIndex === ModelicaParser.RULE_equation_section) {
        readEquations(child)
      } else if (child.ruleIndex === ModelicaParser.RULE_algorithm_section) {
        add(startOf(child), stopOf(child), { part: 'other', kind: 'algorithm section' })
      } else if (child.ruleIndex === ModelicaParser.RULE_annotation) {
        add(child.start, children[i + 1].symbol, { part: 'annotation' })
      }
    }
    add(specifier.END().symbol, semicolon, { part: 'end' })
  }
  if (end < text.length) parts.push({ text: text.slice(end) })
  return parts
}

/** Whether a node has the type of a class. */
function isClassNode (node) {
  const isClass = (type) => /^S231:(Package|Block|CompositeBlock|ElementaryBlock|ExtensionBlock|EnumerationDataType|EnumerationDatatype|EnumerationType)$/.test(type) ||
    type.startsWith('modelica:')
  return typeof node['@id'] === 'string' && asArray(node['@type']).some((t) => typeof t === 'string' && isClass(t))
}

/**
 * The node of the class that a normalized CXF document describes: the class
 * node that no other node contains, of shortest id. If no node has the type of
 * a class, it is the only node that has components and is not one itself, as
 * another tool can give it the type of the block that it is an instance of.
 */
function findClassNode (nodes) {
  const contained = new Set(nodes.flatMap((node) => COMPONENT_PROPERTIES.flatMap((p) => asArray(node[p])).map((ref) => ref?.['@id'] ?? ref)))
  const classNodes = nodes.filter(isClassNode).sort((a, b) => a['@id'].length - b['@id'].length)
  if (classNodes.length > 0) return classNodes.find((node) => !contained.has(node['@id'])) ?? classNodes[0]
  const roots = nodes.filter((node) => !contained.has(node['@id']) && COMPONENT_PROPERTIES.some((p) => node[p] !== undefined))
  return roots.length === 1 ? roots[0] : undefined
}

/**
 * The connections that CXF has for a connect clause between arrays, one per pair of array
 * elements: `connect(con[1, :].y, y)` is con[1,1].y to y[1], con[1,2].y to y[2], ...
 * This is how 'cxfExtractor.getCxfGraph' expands it.
 *
 * @param {string} from first component reference of the connect clause
 * @param {string} to second component reference of the connect clause
 * @param {Object<string, {dimensions: string[], integerBinding: string|null}>} instances instances of the class
 * @returns {Array<[string, string]>|null} null if the connection is in the CXF as it is written
 */
function getConnectionPairs (from, to, instances) {
  const known = { ...instances }
  for (const reference of [from, to]) {
    // A component that the class inherits is a scalar for the export.
    const name = reference.split(/[.[]/)[0]
    known[name] = known[name] ?? { dimensions: [], integerBinding: null }
  }
  // The export has already warned of a connection that is not expanded.
  const warn = logger.warn
  logger.warn = () => {}
  let pairs
  try {
    pairs = cr.getConnectionPairs(from, to, known).map((pair) => pair.map(cr.formatReference))
  } finally {
    logger.warn = warn
  }
  return pairs.length === 1 && connectionKey(...pairs[0]) === connectionKey(from, to) ? null : pairs
}

/** Identifies a connection by its connectors, whatever the white space in their subscripts. */
const connectionKey = (from, to) => `${from}\n${to}`.replace(/[^\S\n]+/g, '')

/**
 * Add the source layout of a class to its CXF, as LBL: properties.
 *
 * @param {Object} cxf CXF of the class, as written by 'cxfExtractor.getCxfGraph', which is changed
 * @param {Object} source
 * @param {string} source.text Modelica source of the class
 * @param {string} source.file path of the Modelica file relative to the root of its library
 * @param {string} [source.version] version of the library of the class
 * @param {string[]} [source.uses] other libraries that the class uses, as in the Modelica annotation `uses`
 * @param {string} [source.packageOrder] content of the file package.order of a package
 * @param {Object} [source.instances] instances of the class, as in the objects JSON, to find the connections that CXF has
 *     for a connect clause between arrays
 * @returns {boolean} false if the file does not store exactly one class, so that it has no layout
 */
function addSource (cxf, { text, file, version, uses = [], packageOrder, instances = {} }) {
  const nodes = Array.isArray(cxf['@graph']) ? cxf['@graph'] : [cxf]
  const normalized = normalizeCxf(cxf)
  const normalizedNodes = Array.isArray(normalized['@graph']) ? normalized['@graph'] : [normalized]
  const normalizedClass = findClassNode(normalizedNodes)
  if (normalizedClass === undefined) return false
  const classNode = nodes[normalizedNodes.indexOf(normalizedClass)]
  // The prefix LBL is bound, whether the graph already uses it or not.
  cxf['@context'] = Object.assign({}, cxf['@context'], { LBL: NAMESPACES.LBL })
  classNode['LBL:sourceFile'] = file
  if (version !== undefined) classNode['LBL:version'] = version
  if (uses.length > 0) classNode['LBL:uses'] = uses.length === 1 ? uses[0] : uses
  if (packageOrder !== undefined) classNode['LBL:packageOrder'] = packageOrder

  const layout = readLayout(text)
  if (layout === null) return false
  const sizedInstances = Object.fromEntries(Object.entries(instances).map(([name, instance]) =>
    [name, { dimensions: cr.getDeclaredDimensions(instance), integerBinding: cr.getIntegerBinding(instance) }]))
  const digests = new Digests(normalizedNodes, normalizedClass)
  const nodeOfName = new Map(normalizedNodes.map((node, i) => [node['@id'], nodes[i]]))
  // The lines of a declaration, from its first to its last, as S231:cdlLineNumStart and S231:cdlLineNumEnd
  const lastLine = (part) => part.line + (part.text.match(/\n/g) ?? []).length
  const setLines = (node, start, end) => {
    node['S231:cdlLineNumStart'] = start
    node['S231:cdlLineNumEnd'] = end
  }
  for (const part of layout) {
    switch (part.part) {
      case 'header':
      case 'definition': {
        const end = part.part === 'header' ? layout.find((p) => p.part === 'end') : part
        setLines(classNode, part.line, end === undefined ? part.line : lastLine(end))
        part.digest = digests[part.part]()
        break
      }
      case 'annotation':
        part.digest = digests.annotation()
        break
      case 'extends':
        part.digest = digests.extendsClause()
        break
      case 'connect': {
        const pairs = getConnectionPairs(part.from, part.to, sizedInstances)
        if (pairs !== null) part.pairs = pairs
        break
      }
      case 'element':
        part.digest = digests.element(part.names)
        for (const name of part.names) {
          const node = nodeOfName.get(`${normalizedClass['@id']}.${name}`)
          if (node !== undefined) setLines(node, part.line, lastLine(part))
        }
    }
  }
  classNode['LBL:sourceLayout'] = JSON.stringify(layout)
  return true
}

// ---------------------------------------------------------------------------
// Writing a Modelica file with its layout
// ---------------------------------------------------------------------------

/** Parses the property LBL:sourceLayout. Returns null if it is not a layout. */
function parseLayout (json) {
  let layout
  try {
    layout = JSON.parse(String(json))
  } catch (err) {
    return null
  }
  const isPart = (part) => part !== null && typeof part === 'object' && typeof part.text === 'string' &&
    (part.part !== 'element' || (Array.isArray(part.names) && part.names.every((n) => typeof n === 'string'))) &&
    (part.part !== 'connect' || (typeof part.from === 'string' && typeof part.to === 'string' && (part.pairs === undefined ||
      (Array.isArray(part.pairs) && part.pairs.length > 0 && part.pairs.every((pair) => Array.isArray(pair) && pair.length === 2 &&
        pair.every((reference) => typeof reference === 'string'))))))
  return Array.isArray(layout) && layout.every(isPart) &&
    layout.some((part) => part.part === 'header' || part.part === 'definition')
    ? layout
    : null
}

/**
 * Write a class with the layout of its source.
 *
 * @param {Object[]} layout see 'readLayout'
 * @param {Digests} digests digests of the CXF that is translated
 * @param {Object} generated what the translator writes from the S231 data, without indentation:
 * @param {string} generated.within the `within` clause
 * @param {string} generated.header the class prefixes, name and description
 * @param {string[]} generated.extendsClauses
 * @param {Array<{name: string, access: string, text: function(): string}>} generated.elements components, in order
 * @param {Array<{from: string, to: string, text: function(): string}>} generated.connections
 * @param {function(string): boolean} [generated.isUntyped] whether a component that is not in `elements` is in the CXF,
 *     but without an S231 type, so that its declaration is written as it is
 * @param {string|null} generated.annotation annotation of the class
 * @param {string} generated.end
 * @param {Object} [callbacks]
 * @param {function(Object)} [callbacks.onOther] called with each part that has no S231 equivalent, which is written as it is
 * @param {function(string[])} [callbacks.onChanged] called with the names of the components of each declaration that differs
 *     from its source, and with an empty array if the header or the annotation of the class does
 * @returns {string} Modelica source
 */
function applyLayout (layout, digests, generated, { onOther = () => {}, onChanged = () => {} } = {}) {
  const out = []
  const elements = new Map(generated.elements.map((e) => [e.name, e]))
  const connections = new Map()
  for (const connection of generated.connections) connections.set(connectionKey(connection.from, connection.to), connection)
  const written = new Set()
  let section = 'public'
  /** Removes the indentation of a part that is dropped, with the line break before it, but not comments. */
  const drop = () => {
    const last = out[out.length - 1]
    if (last !== undefined && last.part === undefined) last.text = last.text.replace(/\r?\n?[ \t]*$/, '')
  }

  if (layout.some((part) => (part.part === 'header' && part.digest !== digests.header()) ||
    (part.part === 'annotation' && part.digest !== digests.annotation()))) {
    onChanged([])
  }
  const isHeaderCurrent = layout.some((part) => part.part === 'header' && part.digest === digests.header())
  const areExtendsCurrent = layout.every((part) => part.part !== 'extends' || part.digest === digests.extendsClause()) &&
    layout.filter((part) => part.part === 'extends').length === generated.extendsClauses.length
  for (const part of layout) {
    const keep = { part: part.part, section, text: part.text }
    switch (part.part) {
      case 'within':
      case 'header':
      case 'end':
        out.push(isHeaderCurrent ? keep : { ...keep, text: generated[part.part] })
        break
      case 'section':
        section = part.name
        out.push({ ...keep, section })
        break
      case 'extends':
        if (areExtendsCurrent) out.push(keep)
        else drop()
        break
      case 'element': {
        const present = part.names.filter((name) => elements.has(name) && elements.get(name).access === section && !written.has(name))
        present.forEach((name) => written.add(name))
        if (present.length === 0 && generated.isUntyped !== undefined && part.names.every(generated.isUntyped)) {
          onOther({ ...part, kind: 'component declaration' })
          out.push(keep)
        } else if (present.length === 0) {
          drop()
        } else if (present.length === part.names.length && part.digest === digests.element(part.names)) {
          out.push(keep)
        } else {
          onChanged(present)
          out.push({ ...keep, text: present.map((name) => elements.get(name).text()).join('\n  ') })
        }
        break
      }
      case 'connect': {
        const pairs = part.pairs ?? [[part.from, part.to]]
        const present = pairs.map(([from, to]) => connections.get(connectionKey(from, to)) ?? connections.get(connectionKey(to, from)))
          .filter((connection) => connection !== undefined)
        if (present.length === 0) {
          drop()
        } else {
          // If some of the connections of an array were removed, the others are written one by one.
          out.push(present.length === pairs.length ? keep : { ...keep, text: present.map((connection) => connection.text()).join('\n  ') })
          present.forEach((connection) => { connection.isWritten = true })
        }
        break
      }
      case 'annotation':
        if (part.digest === digests.annotation()) out.push(keep)
        else if (generated.annotation !== null) out.push({ ...keep, text: generated.annotation })
        else drop()
        break
      case 'other':
        onOther(part)
        out.push(keep)
        break
      default:
        out.push({ text: part.text })
    }
  }

  // What the CXF has and the layout doesn't is added at the end of its section.
  const insertAfter = (isBefore, texts) => {
    const index = out.findLastIndex(isBefore)
    out.splice(index + 1, 0, ...texts.map((text) => ({ part: 'added', text: `\n  ${text}` })))
  }
  const insertSection = (name, isAfter, texts) => {
    const index = out.findIndex(isAfter)
    out.splice(index, 0, { text: `${name}\n` }, ...texts.map((text) => ({ part: 'added', text: `  ${text}\n` })))
  }
  if (!areExtendsCurrent) insertAfter((p) => p.part === 'header', generated.extendsClauses)
  for (const access of ['public', 'protected']) {
    const texts = generated.elements.filter((e) => e.access === access && !written.has(e.name)).map((e) => e.text())
    if (texts.length === 0) continue
    const isInSection = (p) => p.section === access && (p.part === 'element' || p.part === 'section' || p.part === 'extends')
    if (out.some(isInSection)) insertAfter(isInSection, texts)
    else if (access === 'public') insertAfter((p) => p.part === 'header' || p.part === 'added', texts)
    else insertSection('protected', (p) => (p.part === 'section' && /equation$/.test(p.section)) || p.part === 'annotation' || p.part === 'end', texts)
  }
  const added = [...connections.values()].filter((c) => !c.isWritten).map((c) => c.text())
  if (added.length > 0) {
    if (out.some((p) => p.section === 'equation')) insertAfter((p) => p.section === 'equation' && ['section', 'connect', 'other'].includes(p.part), added)
    else insertSection('equation', (p) => p.part === 'annotation' || p.part === 'end', added)
  }
  if (generated.annotation !== null && !layout.some((part) => part.part === 'annotation')) {
    out.splice(out.findIndex((p) => p.part === 'end'), 0, { part: 'added', text: `  ${generated.annotation}\n` })
  }
  return out.map((p) => p.text).join('')
}

module.exports.NAMESPACES = NAMESPACES
module.exports.readDocument = readDocument
module.exports.normalizeCxf = normalizeCxf
module.exports.literalValue = literalValue
module.exports.findClassNode = findClassNode
module.exports.isClassNode = isClassNode
module.exports.Digests = Digests
module.exports.readLayout = readLayout
module.exports.addSource = addSource
module.exports.parseLayout = parseLayout
module.exports.applyLayout = applyLayout
