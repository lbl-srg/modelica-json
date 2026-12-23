'use strict'
/**
 * Reads CXF documents in any form of JSON-LD, see 'readDocument', and adds to
 * the CXF of a class where its source is, see 'addSource'. The source itself is
 * not in the CXF. See docs/cxf-namespaces.md for the LBL: properties.
 */

const { readClass } = require('./cdlFormat.js')
const jsonld = require('./jsonld.js')
const { asArray } = jsonld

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

const CONNECTION_PROPERTIES = new Set(['S231:isConnectedTo', 'S231:hasInstance'])
const COMPONENT_PROPERTIES = ['S231:hasInput', 'S231:hasOutput', 'S231:containsBlock', 'S231:hasParameter', 'S231:hasConstant']

const EX = 'ex:'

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

/** Whether a node has the type of a class. */
function isClassNode (node) {
  const isClass = (type) => /^S231:(Package|Block|CompositeBlock|ElementaryBlock|ExtensionBlock|EnumerationDatatype)$/.test(type) ||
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
 * Add to the CXF of a class where it comes from, and what its declarations and connect clauses have
 * besides their S231 data: their order and their comments. No source code is added.
 *
 * - LBL:sourceFile, LBL:version, LBL:uses and LBL:packageOrder on the class node;
 * - S231:cdlLineNumStart and S231:cdlLineNumEnd on the class node and on the node of each component,
 *   which also give the order of the declarations;
 * - LBL:comment on the node of each component or nested class that has `//` or `/*` comments, or on the class node if
 *   the class has no declaration, equation or algorithm. Those of a connect clause are in its LBL:connectionDetail, see 'cxfExtractor.getCxfGraph'.
 *
 * @param {Object} cxf CXF of the class, as written by 'cxfExtractor.getCxfGraph', which is changed
 * @param {Object} source
 * @param {string} source.text Modelica source of the class
 * @param {string} source.file path of the Modelica file relative to the root of its library
 * @param {string} [source.version] version of the library of the class
 * @param {string[]} [source.uses] other libraries that the class uses, as in the Modelica annotation `uses`
 * @param {string} [source.packageOrder] content of the file package.order of a package
 * @returns {{error?: string, lost: string[]}} `error` tells why the lines of the source are not known, such as for a
 *     file that stores several classes. `lost` describes the parts of the source that CXF does not record.
 */
function addSource (cxf, { text, file, version, uses = [], packageOrder }) {
  const nodes = Array.isArray(cxf['@graph']) ? cxf['@graph'] : [cxf]
  const normalizedNodes = normalizeCxf(cxf)['@graph']
  const normalizedClass = findClassNode(normalizedNodes)
  if (normalizedClass === undefined) return { error: 'The CXF has no class', lost: [] }
  const classNode = nodes[normalizedNodes.indexOf(normalizedClass)]
  // The prefix LBL is bound, whether the graph already uses it or not.
  cxf['@context'] = Object.assign({}, cxf['@context'], { LBL: NAMESPACES.LBL })
  classNode['LBL:sourceFile'] = file
  if (version !== undefined) classNode['LBL:version'] = version
  if (uses.length > 0) classNode['LBL:uses'] = uses.length === 1 ? uses[0] : uses
  if (packageOrder !== undefined) classNode['LBL:packageOrder'] = packageOrder

  let source
  try {
    source = readClass(text)
  } catch (err) {
    return { error: err.message, lost: [] }
  }
  const nodeOfName = new Map(normalizedNodes.map((node, i) => [node['@id'], nodes[i]]))
  const setLines = (node, { line, endLine }) => {
    node['S231:cdlLineNumStart'] = line
    node['S231:cdlLineNumEnd'] = endLine
  }
  setLines(classNode, source)
  if (source.classComments.length > 0) classNode['LBL:comment'] = source.classComments.join('\n')
  const lost = []
  const containedClasses = new Set(asArray(normalizedClass['LBL:containsClass']).map((ref) => ref['@id']))
  for (const statement of source.statements) {
    const classId = `${normalizedClass['@id']}.${statement.className}`
    if (containedClasses.has(classId)) {
      const node = nodeOfName.get(classId)
      setLines(node, statement)
      if (statement.section === 'protected') node['S231:accessSpecifier'] = 'protected'
      if (statement.comments.length > 0) node['LBL:comment'] = statement.comments.join('\n')
      continue
    }
    if (statement.kind === 'other') {
      const code = statement.node.start.getInputStream().getText(statement.node.start.start, statement.node.stop.stop)
      lost.push(`line ${statement.line}: ${code.split('\n')[0]}`)
    }
    if (statement.kind !== 'component') continue
    statement.names.forEach((name, i) => {
      const node = nodeOfName.get(`${normalizedClass['@id']}.${name}`)
      // The declaration of a component without a type, such as a `discrete` variable of a Modelica model, is not in the CXF.
      if (node?.['@type'] === undefined) lost.push(`line ${statement.line}: the declaration of ${name}`)
      if (node === undefined) return
      setLines(node, statement)
      if (i === 0 && statement.comments.length > 0) node['LBL:comment'] = statement.comments.join('\n')
    })
  }
  const connects = source.statements.filter(({ kind }) => kind === 'connect')
  if (classNode['LBL:connectionDetail'] !== undefined) {
    const details = asArray(classNode['LBL:connectionDetail']).map((detail) => JSON.parse(literalValue(detail)))
    for (const detail of details) {
      const comments = connects[detail.order - 1]?.comments ?? []
      if (comments.length > 0) detail.comment = comments.join('\n')
    }
    const texts = details.sort((a, b) => a.order - b.order).map((detail) => JSON.stringify(detail))
    classNode['LBL:connectionDetail'] = texts.length === 1 ? texts[0] : texts
  }
  return { lost }
}

module.exports.NAMESPACES = NAMESPACES
module.exports.readDocument = readDocument
module.exports.normalizeCxf = normalizeCxf
module.exports.literalValue = literalValue
module.exports.findClassNode = findClassNode
module.exports.isClassNode = isClassNode
module.exports.addSource = addSource
