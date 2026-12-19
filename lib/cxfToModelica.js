'use strict'
/**
 * Translates CXF (JSON-LD) back to CDL (Modelica source).
 *
 * The input is the CXF of one class, as written by lib/cxfExtractor.js and as
 * committed in test/reference/cxf/. The output is the Modelica source of that
 * class, including its `within` clause. It is equivalent to the original CDL
 * as decided by lib/cdlEquivalence.js, except for what CXF does not record
 * (see CXF_LOSSES there). If the CXF has the source layout that this package
 * exports (see lib/sourceLayout.js), the output is byte-identical to the
 * original. See docs/cxf-to-cdl-translation.md.
 */

const fs = require('fs')
const path = require('path')
const rdflib = require('rdflib')
const logger = require('winston')
const qudt = require('./qudt.js')
const { isSiType, siTypeToQudt } = require('./modelicaSiTypes.js')
const sourceLayout = require('./sourceLayout.js')
const diagramLayout = require('./diagramLayout.js')

const S231 = 'S231:'
const S231_BASE = sourceLayout.NAMESPACES.S231
const S231_SSPC = 'S231_SSPC:'
const LBL = 'LBL:'
const EX = 'ex:'
const CDL_INTERFACES = 'Buildings.Controls.OBC.CDL.Interfaces.'
const CONNECTOR_TYPES = new Set(['RealInput', 'RealOutput', 'IntegerInput', 'IntegerOutput',
  'BooleanInput', 'BooleanOutput'])
// An enumeration class is typed S231:EnumerationDataType, or, by an earlier export,
// S231:EnumerationDatatype or S231:EnumerationType.
const ENUMERATION_TYPES = [`${S231}EnumerationDataType`, `${S231}EnumerationDatatype`, `${S231}EnumerationType`]
// Terms of earlier exports that s231ClassesProperties.ttl has renamed, and that are still read.
const RENAMED_S231_TERMS = new Set([`${S231}EnumerationDatatype`, `${S231}EnumerationType`, `${S231}RealDatatype`, `${S231}StringDatatype`,
  `${S231}unit`, `${S231}quantity`, `${S231}hasDisplayUnit`])
const CLASS_TYPES = new Set([`${S231}Block`, `${S231}CompositeBlock`, `${S231}Package`, `${S231}ElementaryBlock`, ...ENUMERATION_TYPES])
/**
 * Properties of the class node that list its components, with the prefix of
 * their declaration. This is the order of the declarations, unless the CXF has
 * the layout of a source. Components of the same property keep their order.
 */
const COMPONENT_PROPERTIES = {
  [`${S231}hasConstant`]: 'constant',
  [`${S231}hasParameter`]: 'parameter',
  [`${S231}hasInput`]: '',
  [`${S231}hasOutput`]: '',
  [`${S231}containsBlock`]: ''
}
/** Attributes of a variable that CXF stores as plain S231 literals. */
const LITERAL_ATTRIBUTES = ['start', 'nominal', 'fixed', 'instantiate', 'min', 'max']
/** Properties that the translator reads, or that follow from others. Any other property is lost, with a warning. */
const READ_PROPERTIES = new Set([
  ...Object.keys(COMPONENT_PROPERTIES).map((p) => p.slice(S231.length)), ...LITERAL_ATTRIBUTES,
  'hasInstance', 'isConnectedTo', 'isOfDataType', 'label', 'description', 'documentation', 'icon', 'diagram', 'graphics',
  'value', 'defaultValue', 'hasUnit', 'hasQuantityKind', 'unit', 'quantity', 'displayUnit', 'hasDisplayUnit', 'isFinal', 'isArray', 'numberDimensions', 'sizeOfDimensions',
  'isConditionalComponent', 'conditionalExpression', 'isReplaceable', 'constrainedBy', 'redeclare', 'extends',
  'accessSpecifier', 'generatePointlist', 'controlledDevice', 'hasFmuPath', 'cdlLineNumStart', 'cdlLineNumEnd',
  'translationSoftware', 'translationSoftwareVersion'
].map((p) => S231 + p).concat(
  ['finalAttribute', 'valueInReference', 'instanceInReference'].map((p) => S231_SSPC + p),
  ['annotation', 'hasSIType', 'connectionDetail', 'sourceFile', 'sourceLine', 'sourceLayout', 'packageOrder', 'version', 'uses'].map((p) => LBL + p),
  ['qudt:hasUnit', 'qudt:hasQuantityKind', 'qudt:isDeltaQuantity', '@id', '@type', '@context']))

// ---------------------------------------------------------------------------
// Reading the graph
// ---------------------------------------------------------------------------

const asArray = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value])

/** The ids that a property of a node refers to. */
function refs (node, property) {
  return asArray(node[property]).map((v) => (typeof v === 'object' && v !== null ? v['@id'] : v))
    .filter((id) => typeof id === 'string')
}

/** The literal values of a property of a node, as JavaScript values. */
function literals (node, property) {
  return asArray(node[property])
    .map((value) => (value !== null && typeof value === 'object' ? ('@value' in value ? literalValue(value) : undefined) : value))
    .filter((value) => value !== undefined)
}

/** The first literal value of a property of a node, as a JavaScript value, or undefined. */
function literal (node, property) {
  return literals(node, property)[0]
}

const { literalValue } = sourceLayout

/** The `@type` values of a node, as an array. */
function types (node) {
  return asArray(node['@type'])
}

/**
 * An error in a CXF document. Its message names the node and, if they are known,
 * the line of the node in the CXF and the line of the CDL source.
 */
class CxfError extends Error {
  constructor (message, nodeId = null) {
    super(message)
    this.name = 'CxfError'
    this.nodeId = nodeId
  }
}

/**
 * The lines on which the nodes of a CXF file start, as a Map from id, see
 * 'sourceLayout.getCompactor', to line. An `@id` that is the only property of
 * its object refers to a node that is elsewhere in the file.
 *
 * @param {string} text content of the CXF file
 * @param {Object} cxf the parsed file
 * @returns {Map<string, number>}
 */
function getNodeLines (text, cxf) {
  const compact = sourceLayout.getCompactor(cxf)
  const lines = new Map()
  let line = 1
  let last = 0
  for (const match of text.matchAll(/"@id"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
    const isReference = /\{\s*$/.test(text.slice(Math.max(0, match.index - 200), match.index)) &&
      /^\s*\}/.test(text.slice(match.index + match[0].length, match.index + match[0].length + 200))
    if (isReference) continue
    line += text.slice(last, match.index).split('\n').length - 1
    last = match.index
    const id = compact(JSON.parse(match[1]))
    if (!lines.has(id)) lines.set(id, line)
  }
  return lines
}

/**
 * Parse the content of a CXF file.
 *
 * @param {string} text content of the file
 * @returns {Object}
 * @throws {CxfError} with the line of a syntax error
 */
function parseCxf (text) {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (err) {
    const position = /position (\d+)/.exec(err.message)
    const error = new CxfError(`Invalid CXF input: not valid JSON: ${err.message}`)
    if (position !== null) error.line = text.slice(0, Number(position[1])).split('\n').length
    throw error
  }
}

/** Where a node is in the CXF file and in the CDL source, such as ` (A.jsonld:12, from A.mo:5)`, or an empty string. */
function locationText ({ file, line, sourceFile, sourceLine }) {
  const cxf = file === undefined ? (line === undefined ? '' : `line ${line}`) : `${file}${line === undefined ? '' : `:${line}`}`
  const source = sourceLine === undefined ? '' : `from ${sourceFile ?? 'line '}${sourceFile === undefined ? '' : ':'}${sourceLine}`
  const text = [cxf, source].filter((t) => t !== '').join(', ')
  return text === '' ? '' : ` (${text})`
}

/**
 * The location of a node, or of the closest node that contains it.
 *
 * @param {string} nodeId
 * @param {Object[]} nodes nodes of the normalized document
 * @param {Object} file `fileName`, and `nodeLines` of 'getNodeLines', if they are known
 */
function locate (nodeId, nodes, { fileName, nodeLines }) {
  const location = { file: fileName }
  const byId = new Map(nodes.filter((n) => n !== null && typeof n === 'object').map((n) => [n['@id'], n]))
  const classNode = sourceLayout.findClassNode([...byId.values()])
  location.sourceFile = classNode && literal(classNode, `${LBL}sourceFile`)
  for (let id = nodeId; id !== null; id = /[.[]/.test(id) ? id.slice(0, Math.max(id.lastIndexOf('.'), id.lastIndexOf('['))) : null) {
    location.line ??= nodeLines?.get(id)
    const node = byId.get(id)
    location.sourceLine ??= node && (literal(node, `${LBL}sourceLine`) ?? literal(node, `${S231}cdlLineNumStart`))
  }
  return location
}

/** Local name of a CXF id: `ex:A.B` and `S231:A.B` are `A.B`. */
function localName (id) {
  const colon = id.indexOf(':')
  return colon < 0 ? id : id.slice(colon + 1)
}

// ---------------------------------------------------------------------------
// S231 validation and warnings
// ---------------------------------------------------------------------------

let cachedS231Terms = null

/** Returns the Set of S231 class and property URIs defined in s231ClassesProperties.ttl. */
function getS231DefinedTerms () {
  if (cachedS231Terms !== null) return cachedS231Terms
  const ttlPath = path.join(__dirname, 's231ClassesProperties.ttl')
  const ttlBody = fs.readFileSync(ttlPath, 'utf8')
  const schemaGraph = rdflib.graph()
  rdflib.parse(ttlBody, schemaGraph, 'https://data.ashrae.org/s231.ttl', 'text/turtle')
  cachedS231Terms = new Set(
    schemaGraph.statements
      .filter((st) => st.subject.termType === 'NamedNode' && st.subject.value.startsWith(S231_BASE))
      .map((st) => st.subject.value)
  )
  return cachedS231Terms
}

/**
 * Validates the JSON-LD structure of a CXF document and checks that all
 * S231 classes, predicates, and object references exist in s231ClassesProperties.ttl.
 * Throws an Error naming the offending node identifier on failure.
 */
function validateCxf (cxf) {
  if (cxf === null || typeof cxf !== 'object' || Array.isArray(cxf)) {
    throw new CxfError('Invalid CXF input: expected a JSON-LD object')
  }
  const graph = '@graph' in cxf ? cxf['@graph'] : (typeof cxf['@id'] === 'string' ? [cxf] : null)
  if (!Array.isArray(graph) || graph.length === 0) {
    throw new CxfError('Invalid CXF input: expected a non-empty "@graph" array or a JSON-LD node with "@id"')
  }
  const contexts = asArray(cxf['@context'])
  if (contexts.some((c) => c === null || typeof c !== 'object')) {
    throw new CxfError('Invalid CXF input: "@context" must be an object with the prefixes, as remote contexts are not read')
  }
  graph.forEach((node, i) => {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      throw new CxfError(`Invalid CXF node at @graph[${i}]: expected an object`)
    }
    if (typeof node['@id'] !== 'string' || node['@id'].length === 0) {
      throw new CxfError(`Invalid CXF node at @graph[${i}]: missing "@id"`)
    }
  })
  const definedTerms = getS231DefinedTerms()
  const isUnknown = (term) => typeof term === 'string' && term.startsWith(S231) && !term.startsWith(`${S231}Buildings.`) &&
    !RENAMED_S231_TERMS.has(term) && !definedTerms.has(S231_BASE + term.slice(S231.length))
  const normalized = sourceLayout.normalizeCxf(cxf)
  for (const node of asArray(normalized['@graph'] ?? normalized)) {
    const nodeId = node['@id']
    for (const t of types(node)) {
      if (typeof t !== 'string') throw new CxfError(`Invalid type ${JSON.stringify(t)} on node ${nodeId}`, nodeId)
      if (isUnknown(t)) throw new CxfError(`Unknown S231 type "${t}" on node ${nodeId}`, nodeId)
    }
    for (const [pred, val] of Object.entries(node)) {
      if (isUnknown(pred)) throw new CxfError(`Unknown S231 predicate "${pred}" on node ${nodeId}`, nodeId)
      for (const item of asArray(val)) {
        const objId = item !== null && typeof item === 'object' ? item['@id'] : null
        if (isUnknown(objId)) throw new CxfError(`Unknown S231 reference "${objId}" on node ${nodeId}`, nodeId)
      }
    }
  }
}

/**
 * The prefix of the ids of the class in a CXF document, such as `bldg:`, which
 * is `ex:` in the normalized document, see 'sourceLayout.normalizeCxf'.
 */
function getClassPrefix (cxf) {
  const compact = sourceLayout.getCompactor(cxf)
  const ids = asArray(cxf?.['@graph'] ?? cxf).map((node) => node?.['@id'])
  const id = ids.find((i) => typeof i === 'string' && compact(i).startsWith(EX))
  return id === undefined ? EX : id.slice(0, Math.max(id.lastIndexOf('#'), id.lastIndexOf('/'), id.lastIndexOf(':')) + 1)
}

/** Writes the ids in a message with the prefix of the file, instead of that of the normalized document. */
const withOriginalIds = (message, classPrefix) => message.replace(/(?<![\w:])ex:(?=\w)/g, () => classPrefix)

/**
 * Passes a warning to 'onWarning', or logs it.
 *
 * @param {Object} context
 * @param {string} code see the list of warnings in docs/cxf-to-cdl-translation.md
 * @param {string|null} nodeId node that the warning is about, whose lines in the CXF and in the CDL source are added
 * @param {string} message
 */
function emitWarning (context, code, nodeId, message) {
  const location = nodeId === null ? {} : locate(nodeId, context.nodes, context)
  const warning = { code, nodeId, message: withOriginalIds(message, context.classPrefix) + locationText(location) }
  if (location.line !== undefined) warning.line = location.line
  if (location.sourceLine !== undefined) warning.sourceLine = location.sourceLine
  if (typeof context.onWarning === 'function') {
    context.onWarning(warning)
  } else {
    logger.warn(warning.message)
  }
}

// ---------------------------------------------------------------------------
// Printing values
// ---------------------------------------------------------------------------

/**
 * A Modelica string literal of a description. CXF keeps descriptions as
 * written, escapes included.
 */
function quote (text) {
  return '"' + String(text) + '"'
}

/**
 * A Modelica string literal of a string value. Modern CXF strips only the
 * enclosing quotes of a Modelica string literal, keeping escapes (\", \n, \\)
 * intact. Legacy CXF stripped every `"`, leaving `\"` as a lone `\` before a
 * non-escape character; restore those legacy escapes while leaving valid
 * Modelica escapes untouched.
 */
function quoteValue (text) {
  return '"' + String(text)
    .replace(/\\(.)/g, (m, ch) => ('\\"\'?abfnrtv'.includes(ch) ? m : '\\"' + ch))
    .replace(/(?<!\\)(?:\\\\)*\\$/, (m) => m.slice(0, -1) + '\\"') + '"'
}

/**
 * Modelica text of a value of CXF. Strings are expressions, except for
 * the values of String variables, which CXF stores without their quotes.
 */
function valueText (value, dataType) {
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value)
  }
  if (dataType === 'String') {
    return quoteValue(value)
  }
  return String(value)
}

// ---------------------------------------------------------------------------
// Modifications
// ---------------------------------------------------------------------------

/**
 * A modification tree: `{ value, final, args: Map(name -> tree), extra: [text] }`,
 * printed as `(args, extra) = value`.
 */
function newModification () {
  return { value: undefined, each: false, final: false, args: new Map(), extra: [] }
}

/** The modification of `name` in a modification tree, which is added if there is none. */
function childModification (tree, name) {
  if (!tree.args.has(name)) {
    tree.args.set(name, newModification())
  }
  return tree.args.get(name)
}

/** Sets the value of an attribute, as Modelica text, in a modification tree. */
function setAttribute (tree, name, text) {
  childModification(tree, name).value = text
}

/**
 * The unit, quantity and display unit of a node. Earlier exports have S231:unit and S231:quantity
 * instead of S231:hasUnit and S231:hasQuantityKind, and a QUDT unit as S231:hasDisplayUnit.
 */
function unitAttributes (node, context) {
  const { unit, quantity, displayUnit } = qudt.fromCxf(node, { context })
  const [displayUnitId] = refs(node, `${S231}hasDisplayUnit`)
  return {
    unit: unit ?? literal(node, `${S231}unit`) ?? null,
    quantity: quantity ?? literal(node, `${S231}quantity`) ?? null,
    displayUnit: displayUnit ?? (displayUnitId === undefined ? null : qudt.qudtToUnit(displayUnitId.replace(/^unit:/, '')))
  }
}

/** Adds the attributes that a CXF node records to a modification tree. */
function addAttributes (tree, node, context, dataType) {
  const { unit, quantity, displayUnit } = unitAttributes(node, context)
  let siDefaults = null
  if (isSiType(dataType)) {
    const q = siTypeToQudt(dataType)
    siDefaults = {
      unit: q.unit === null ? null : qudt.qudtToUnit(q.unit),
      quantity: q.quantityKind === null ? null : qudt.qudtToQuantity(q.quantityKind, { isDelta: q.isDelta }),
      displayUnit: q.displayUnit
    }
  }
  const finalAttrs = new Set(literals(node, `${S231_SSPC}finalAttribute`).map(String))
  if (quantity && (!siDefaults || quantity !== siDefaults.quantity || finalAttrs.has('quantity'))) {
    setAttribute(tree, 'quantity', quote(quantity))
  }
  if (unit && (!siDefaults || unit !== siDefaults.unit || finalAttrs.has('unit'))) {
    setAttribute(tree, 'unit', quote(unit))
  }
  if (displayUnit && (!siDefaults || displayUnit !== siDefaults.displayUnit || finalAttrs.has('displayUnit'))) {
    setAttribute(tree, 'displayUnit', quote(displayUnit))
  }
  for (const attribute of LITERAL_ATTRIBUTES) {
    const value = literal(node, `${S231}${attribute}`)
    if (value !== undefined) {
      setAttribute(tree, attribute, valueText(value))
    }
  }
  for (const attrName of finalAttrs) {
    if (tree.args.has(attrName)) {
      tree.args.get(attrName).final = true
    }
  }
  const value = literal(node, `${S231}value`)
  if (value !== undefined) {
    tree.value = valueText(value, dataType)
  }
  if (literal(node, `${S231}isFinal`) === true) {
    tree.final = true
  }
}

/** Prints a modification tree as Modelica text. */
function modificationText (tree) {
  const args = []
  for (const [name, sub] of tree.args) {
    args.push((sub.each ? 'each ' : '') + (sub.final ? 'final ' : '') + name + modificationText(sub))
  }
  args.push(...tree.extra)
  let text = args.length > 0 ? `(${args.join(', ')})` : ''
  if (tree.value !== undefined) {
    text += ` = ${tree.value}`
  }
  return text
}

// ---------------------------------------------------------------------------
// Translation
// ---------------------------------------------------------------------------

/** The node of the class that the CXF describes. */
function findClassNode (nodes) {
  const classNode = sourceLayout.findClassNode(nodes)
  if (classNode === undefined) {
    throw new CxfError('The CXF has no class node (S231:Block, S231:EnumerationDataType, ...)')
  }
  return classNode
}

/** The enumeration type of a literal such as `A.B.Type.literal`, or undefined. */
function enumerationOfLiteral (text) {
  const match = /^([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+)\.[A-Za-z_][A-Za-z0-9_]*$/.exec(text.trim())
  return match !== null && /^[A-Z]/.test(match[1].split('.').pop()) ? match[1] : undefined
}

/**
 * The type of a parameter or constant that CXF records: a Modelica SI type,
 * a predefined type, or an enumeration, which follows from the value.
 * Undefined otherwise.
 */
function recordedType (node) {
  // A Modelica SI type is recorded only for the round trip, see LBL:hasSIType in docs/cxf-namespaces.md.
  const siType = literal(node, `${LBL}hasSIType`)
  if (siType !== undefined) {
    return String(siType)
  }
  const dataType = refs(node, `${S231}isOfDataType`)[0]
  if (dataType !== undefined) {
    return localName(dataType)
  }
  const value = literal(node, `${S231}value`)
  return typeof value === 'string' ? enumerationOfLiteral(value) : undefined
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The type of a parameter or constant. If CXF doesn't record it, as for an
 * enumeration parameter without a value, it follows from the use of the
 * parameter in the class: from the type of a parameter of a component that
 * it is bound to (`comp(p=venStd)`, with the types of the library), or from
 * an enumeration literal that it is compared with
 * (`venStd == Types.VentilationStandard.California_Title_24`). Any other type
 * (a Modelica SI type) is not recorded, so it is Real.
 */
function variableType (node, nodes, byId, context) {
  const recorded = recordedType(node)
  if (recorded !== undefined) return recorded
  const name = literal(node, `${S231}label`)
  const classId = node['@id'].slice(0, node['@id'].lastIndexOf('.'))
  if (name === undefined || nodes === undefined) {
    emitWarning(context, 'inferred-type', node['@id'], `Type of ${node['@id']} is not recorded in CXF; defaulting to Real`)
    return 'Real'
  }
  for (const other of nodes) {
    if (String(literal(other, `${S231}value`)).trim() !== name) continue
    const rest = other['@id'].slice(classId.length + 1).split('.')
    const component = byId.get(`${classId}.${rest[0]}`)
    if (!other['@id'].startsWith(classId + '.') || rest.length !== 2 || component === undefined) continue
    let componentType
    try { componentType = instanceType(component) } catch (err) { continue }
    const type = (context.variableTypes.get(componentType) || new Map()).get(rest[1])
    if (type !== undefined) return type
  }
  const qualified = '([A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)+)'
  const n = `(?<![\\w.])${escapeRegExp(name)}(?![\\w.])`
  const comparisons = [new RegExp(`${n}\\s*(?:==|<>)\\s*${qualified}`, 'g'), new RegExp(`${qualified}\\s*(?:==|<>)\\s*${n}`, 'g')]
  for (const other of nodes) {
    for (const value of Object.values(other).flat()) {
      const text = value !== null && typeof value === 'object' ? value['@value'] : value
      if (typeof text !== 'string') continue
      for (const re of comparisons) {
        for (const match of text.matchAll(re)) {
          const type = enumerationOfLiteral(match[1])
          if (type !== undefined) return type
        }
      }
    }
  }
  emitWarning(context, 'inferred-type', node['@id'], `Type of ${node['@id']} is not recorded in CXF; defaulting to Real`)
  return 'Real'
}

/** The class name of a component that is an instance of a block or a connector. */
function instanceType (node) {
  for (const type of types(node)) {
    const name = localName(type)
    if (type.startsWith(S231) && CONNECTOR_TYPES.has(name)) {
      return CDL_INTERFACES + name
    }
  }
  for (const type of types(node)) {
    if (type.startsWith(EX)) {
      return localName(type)
    }
  }
  for (const type of types(node)) {
    const name = localName(type)
    if (type.startsWith(S231) && !['Parameter', 'Constant', 'ExtensionBlock', 'Block', 'CompositeBlock', 'ElementaryBlock'].includes(name)) {
      return name
    }
  }
  throw new CxfError(`Cannot determine the type of node ${node['@id']}${types(node).length > 0 ? `, which is of type ${types(node).join(', ')}` : ''}`, node['@id'])
}

/** Text of the `__cdl` annotation of a component, or null. */
function componentCdlAnnotation (node, dataType) {
  const args = []
  const def = literal(node, `${S231}defaultValue`)
  if (def !== undefined) args.push(`default=${valueText(def, dataType)}`)
  const gpl = literal(node, `${S231}generatePointlist`)
  if (gpl !== undefined) args.push(`generatePointlist=${gpl}`)
  const dev = literal(node, `${S231}controlledDevice`)
  if (dev !== undefined) args.push(`controlledDevice=${quoteValue(dev)}`)
  if (types(node).includes(`${S231}ExtensionBlock`)) args.push('extensionBlock=true')
  const fmu = literal(node, `${S231}hasFmuPath`)
  if (fmu !== undefined) args.push(`hasFmuPath=${quoteValue(fmu)}`)
  const valInRef = literal(node, `${S231_SSPC}valueInReference`)
  if (valInRef !== undefined) args.push(`ValueInReference=${valInRef}`)
  const instInRef = literal(node, `${S231_SSPC}instanceInReference`)
  if (instInRef !== undefined) args.push(`InstanceInReference=${instInRef}`)
  return args.length > 0 ? `__cdl(${args.join(', ')})` : null
}

/**
 * What the CXF documents in `library` tell about the classes that they describe:
 *
 * - `variableTypes`: a Map from class name to a Map from the name of each
 *   parameter and constant to its type (`Real`, `String`, ...),
 * - `classes`: a Map from class name to `{ members, isElementary, hasBase }`, with
 *   `members` a Map from the name of each component to its node.
 */
function readLibrary (library) {
  const variables = new Map()
  const classes = new Map()
  for (const cxf of library) {
    const nodes = asArray(cxf['@graph'] || cxf)
    const byId = new Map(nodes.map((n) => [n['@id'], n]))
    for (const node of nodes) {
      if (!types(node).some((t) => CLASS_TYPES.has(t) || t.startsWith('modelica:'))) continue
      const className = classNameOf(node)
      const members = new Map()
      classes.set(className, {
        members,
        isElementary: types(node).includes(`${S231}ElementaryBlock`),
        hasBase: node[`${S231}extends`] !== undefined
      })
      for (const property of Object.keys(COMPONENT_PROPERTIES)) {
        for (const id of refs(node, property)) {
          const member = byId.get(id) ?? { '@id': id }
          const name = String(literal(member, `${S231}label`) ?? id.slice(id.lastIndexOf('.') + 1)).split('[')[0]
          members.set(name, member)
          const isVariable = COMPONENT_PROPERTIES[property] !== ''
          const dataType = isVariable ? recordedType(member) : undefined
          if (dataType === undefined) continue
          if (!variables.has(className)) variables.set(className, new Map())
          variables.get(className).set(name, dataType)
        }
      }
    }
  }
  return { variableTypes: variables, classes }
}

/** The normalized documents of earlier calls, as a library is given to many calls. */
const normalizedDocuments = new WeakMap()

/** The documents of a library with the canonical prefixes, see 'sourceLayout.normalizeCxf'. */
function normalizeLibrary (library) {
  return library.map((cxf) => {
    if (!normalizedDocuments.has(cxf)) normalizedDocuments.set(cxf, sourceLayout.normalizeCxf(cxf))
    return normalizedDocuments.get(cxf)
  })
}

/**
 * The full name of the class of a node. The id of a class is `<within>.<file name>`,
 * so every package of `A.B` that is stored in a file package.mo has the id `A.B.package`,
 * and its name is its label.
 */
function classNameOf (node) {
  const qualified = localName(node['@id'])
  if (!/(^|\.)package$/.test(qualified)) return qualified
  return qualified.slice(0, -'package'.length) + String(literal(node, `${S231}label`) ?? 'package')
}

/**
 * The name of a class with all its packages. The export keeps a type that is
 * relative to the packages of the class as it is written, such as
 * `CDL.Reals.Add`, which is found by looking in these packages, from the
 * innermost to the top-level one.
 */
function resolveClassName (name, context) {
  if (context.classes.has(name)) return name
  const packages = context.within === '' ? [] : context.within.split('.')
  for (let n = packages.length; n > 0; n--) {
    const candidate = [...packages.slice(0, n), name].join('.')
    if (context.classes.has(candidate)) return candidate
  }
  return name
}

/** Functions whose value is an array, so that a modification with one is not `each`. */
const ARRAY_FUNCTIONS = new Set(['fill', 'cat', 'zeros', 'ones', 'linspace', 'identity', 'diagonal', 'vector', 'matrix', 'array'])

/**
 * Whether the value of a modification is a scalar: a literal, or an
 * expression of the scalar parameters and constants of the class, of
 * enumeration literals and of functions that are not ARRAY_FUNCTIONS.
 */
function isScalarValue (value, dataType, scalarVariables) {
  if (typeof value === 'number' || typeof value === 'boolean' || dataType === 'String') {
    return true
  }
  const text = String(value).replace(/"(?:[^"\\]|\\.)*"/g, '""')
  if (/[{[]/.test(text)) {
    return false
  }
  for (const match of text.matchAll(/([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)(\s*\()?/g)) {
    const [, name, call] = match
    if (call !== undefined) {
      if (ARRAY_FUNCTIONS.has(name)) return false
    } else if (!['true', 'false', 'and', 'or', 'not'].includes(name) && !scalarVariables.has(name) &&
      enumerationOfLiteral(name) === undefined) {
      return false
    }
  }
  return true
}

/**
 * Adds to a modification tree the modifications of the sub-components of a
 * component, which CXF records on nodes `<component>.<sub>` (and deeper).
 * CXF stores a string value without its quotes, and doesn't record the type
 * of a sub-component, so `className` and the types of the library tell
 * whether `<component>.<sub>` is a String.
 */
function addSubModifications (tree, componentId, byId, context, className, isArray = false) {
  const prefix = componentId + '.'
  const classTypes = context.variableTypes.get(className)
  for (const [id, node] of byId) {
    if (!id.startsWith(prefix)) continue
    const parts = id.slice(prefix.length).split('.')
    let target = tree
    for (const part of parts) {
      target = childModification(target, part)
    }
    const dataType = parts.length === 1 && classTypes ? classTypes.get(parts[0]) : undefined
    const subValue = literal(node, `${S231}value`)
    if (typeof subValue === 'string' && dataType === undefined) {
      emitWarning(context, 'unquoted-modification', id,
        `Type of modified parameter ${id} on ${className} is unknown without library CXF; value may lack quotes`)
    }
    addAttributes(target, node, context.jsonld, dataType)
    // CXF doesn't record `each`. The modification of a parameter of every
    // element of an array of components by one scalar, as in
    // `con[2](each k=1)`, needs it, while `con[2](k={1, 2})` must not have it.
    if (isArray && parts.length === 1 && subValue !== undefined && isScalarValue(subValue, dataType, context.scalarVariables)) {
      target.each = true
    }
  }
  prune(tree)
}

/** Removes the modifications that carry nothing, such as connectors only used in connections. */
function prune (tree) {
  for (const [name, sub] of tree.args) {
    prune(sub)
    if (sub.value === undefined && !sub.final && sub.args.size === 0 && sub.extra.length === 0) {
      tree.args.delete(name)
    }
  }
}

/** The name of a component as it is declared, with its array dimensions. */
function declaredName (node) {
  const label = String(literal(node, `${S231}label`) ?? node['@id'].slice(node['@id'].lastIndexOf('.') + 1))
  if (label.includes('[') || literal(node, `${S231}isArray`) !== true) return label
  const size = literal(node, `${S231}sizeOfDimensions`)
  const dimensions = literal(node, `${S231}numberDimensions`)
  return `${label}[${size === undefined ? Array(Number(dimensions ?? 1)).fill(':').join(',') : String(size).replace(/^\(([\s\S]*)\)$/, '$1')}]`
}

/** The parts of `text` between the commas that are not in a string or in brackets. */
function splitArguments (text) {
  const parts = ['']
  let depth = 0
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[\s\S]/g)) {
    if ('([{'.includes(token)) depth++
    else if (')]}'.includes(token)) depth--
    if (token === ',' && depth === 0) parts.push('')
    else parts[parts.length - 1] += token
  }
  return parts
}

/** The arguments of an annotation `(a, b(c), d=1)`, as pairs of the name and the text of each. */
function annotationArguments (text) {
  const inner = text.trim().replace(/^\(([\s\S]*)\)$/, '$1')
  return splitArguments(inner).map((arg) => arg.trim()).filter((arg) => arg !== '')
    .map((arg) => [/^(?:each\s+|final\s+)*([\w.]*)/.exec(arg)[1], arg])
}

/** The text in the parentheses of an annotation argument such as `__cdl(a=1)`, with the parentheses. */
const argumentText = (arg) => (arg === undefined || !arg.includes('(') ? '()' : arg.slice(arg.indexOf('(')))
/** An annotation without what can differ between two ways to write it: blanks, and the spelling of numbers. */
const simplifyAnnotation = (text) => String(text).replace(/\s+/g, '')
  .replace(/(?<![\w.])\d+(?:\.\d*)?(?:[eE][-+]?\d+)?/g, (number) => String(Number(number)))
/** The entries of `__cdl` that S231 and S231_SSPC record. */
const CDL_ENTRIES = new Set(['default', 'generatePointlist', 'controlledDevice', 'extensionBlock', 'hasFmuPath',
  'ValueInReference', 'InstanceInReference'])

/**
 * The annotations of a node. LBL:annotation has all of them, while S231 has
 * only some. A tool that changes the S231 data of a CXF doesn't know the LBL
 * property, so where the two differ, S231 is right. The annotations that have
 * no S231 property are taken from LBL:annotation.
 *
 * @param {Object} node
 * @param {string[]} fromS231 annotations that S231 records, such as `Placement(...)`
 * @param {string[]} names names of the annotations that S231 can record
 * @param {Object} context
 * @param {Object<string, boolean>} isEntryCurrent whether an entry of `__cdl` that can't be compared
 *     on its own is the one that S231 records
 * @returns {string[]}
 */
function mergeAnnotations (node, fromS231, names, context, isEntryCurrent) {
  const recorded = literal(node, `${LBL}annotation`)
  if (recorded === undefined) return fromS231
  const all = annotationArguments(String(recorded))
  const current = fromS231.flatMap((text) => annotationArguments(text))
  const isRecorded = (entry) => CDL_ENTRIES.has(entry) || entry in isEntryCurrent
  const entriesOf = (args) => args.filter(([name]) => name === '__cdl').flatMap(([, text]) => annotationArguments(argumentText(text)))
  const simplify = (args) => JSON.stringify(args.map(([, text]) => simplifyAnnotation(text)).sort())
  const isSame = Object.values(isEntryCurrent).every(Boolean) && names.every((name) => {
    const [a, b] = [all, current].map((args) => simplify(name === '__cdl'
      ? entriesOf(args).filter(([entry]) => CDL_ENTRIES.has(entry) && !(entry in isEntryCurrent))
      : args.filter(([n]) => n === name)))
    return a === b
  })
  if (isSame) return all.map(([, text]) => text)
  emitWarning(context, 'stale-annotation', node['@id'],
    `${LBL}annotation of ${node['@id']} differs from its S231 properties, which are used`)
  const cdl = [...entriesOf(current), ...entriesOf(all).filter(([entry]) => !isRecorded(entry))].map(([, text]) => text)
  return [
    ...current.filter(([name]) => name !== '__cdl').map(([, text]) => text),
    ...(cdl.length > 0 ? [`__cdl(${cdl.join(', ')})`] : []),
    ...all.filter(([name]) => !names.includes(name)).map(([, text]) => text)
  ]
}

/** Whether a component of the class has a place in the diagram, so that it is written with a Placement. */
function isPlaced (prefix) {
  return prefix === ''
}

/**
 * The declaration of a component, without indentation.
 *
 * @param {Object} node
 * @param {string} prefix `parameter`, `constant` or an empty string
 */
function translateComponent (node, prefix, byId, context) {
  const isVariable = prefix === 'parameter' || prefix === 'constant'
  const type = isVariable ? variableType(node, [...byId.values()], byId, context) : resolveClassName(instanceType(node), context)
  const tree = newModification()
  addAttributes(tree, node, context.jsonld, type)
  const isFinalDecl = tree.final
  tree.final = false
  const name = declaredName(node)
  addSubModifications(tree, node['@id'], byId, context, type, name.includes('['))
  for (const redeclaration of literals(node, `${S231}redeclare`)) {
    tree.extra.push(`redeclare ${redeclaration}`)
  }
  let text = ''
  if (literal(node, `${S231}isReplaceable`) === true) text += 'replaceable '
  if (isFinalDecl) text += 'final '
  if (prefix) text += prefix + ' '
  text += `${type} ${name}${modificationText(tree)}`
  const condition = literal(node, `${S231}conditionalExpression`)
  if (condition !== undefined) text += ` if ${condition}`
  const constrainedBy = literal(node, `${S231}constrainedBy`)
  if (constrainedBy !== undefined) text += ` constrainedby ${constrainedBy}`
  const description = literal(node, `${S231}description`)
  if (description !== undefined) {
    text += ` ${quote(description)}`
  }
  const graphics = literals(node, `${S231}graphics`).map(String)
  const placement = context.placements.get(node['@id'])
  if (placement !== undefined) graphics.push(placement)
  const cdl = componentCdlAnnotation(node, type)
  // The flags of an instance are its own one, and those that the class propagates to it.
  const own = annotationArguments(argumentText(annotationArguments(String(literal(node, `${LBL}annotation`) ?? ''))
    .find(([n]) => n === '__cdl')?.[1])).filter(([entry]) => entry === 'generatePointlist').map(([, t]) => simplifyAnnotation(t).split('=')[1])
  const flags = new Set(literals(node, `${S231}generatePointlist`).map(String))
  const expected = new Set(own.concat(context.propagates.filter((p) => node['@id'].endsWith(`.${p.instance}`)).map((p) => p.flag)))
  const areFlagsCurrent = flags.size === expected.size && [...flags].every((flag) => expected.has(flag))
  const annotations = mergeAnnotations(node, graphics.concat(cdl === null ? [] : [cdl]), ['Placement', '__cdl'], context,
    { generatePointlist: areFlagsCurrent })
  if (annotations.length > 0) text += ` annotation (${annotations.join(', ')})`
  return text + ';'
}

/** Reports what is lost or not known for a component, whether its declaration is taken from the source or not. */
function checkComponent (node, prefix, context) {
  const id = node['@id']
  if (literal(node, `${S231}isConditionalComponent`) === true && literal(node, `${S231}conditionalExpression`) === undefined) {
    emitWarning(context, 'missing-condition', id, `${id} is a conditional component without S231:conditionalExpression, so it is written without condition`)
  }
  if (!isPlaced(prefix)) return
  const type = resolveClassName(instanceType(node), context)
  if (context.placements.has(id)) {
    emitWarning(context, 'missing-graphics', id, `Missing S231:graphics (Placement) for component ${id}, which is placed automatically`)
  } else if (literal(node, `${S231}graphics`) === undefined && !/\bPlacement\s*\(/.test(String(literal(node, `${LBL}annotation`) ?? ''))) {
    emitWarning(context, 'missing-graphics', id, `Missing S231:graphics (Placement) for component ${id}`)
  }
  if (types(node).includes(`${S231}ExtensionBlock`) || literal(node, `${S231}hasFmuPath`) !== undefined) {
    const fmu = literal(node, `${S231}hasFmuPath`)
    if (fmu === undefined) {
      emitWarning(context, 'extension-block', id, `Extension block ${id} (${type}) has no S231:hasFmuPath, so its FMU is not known`)
    } else {
      emitWarning(context, 'extension-block', id, `Extension block ${id} (${type}) is written as a reference to the FMU ${fmu}, which holds its logic`)
    }
  }
  const isConnector = types(node).some((t) => CONNECTOR_TYPES.has(localName(t)) && t.startsWith(S231))
  if (isConnector) return
  const known = context.classes.get(type)
  context.references.set(type, { nodeId: id, isExtensionBlock: types(node).includes(`${S231}ExtensionBlock`) })
  if (known === undefined) {
    if (type.startsWith('Buildings.Controls.OBC.CDL.') && context.hasElementaryBlocks) {
      emitWarning(context, 'unknown-elementary-block', id, `${type}, the class of ${id}, is not an elementary block of CXF-Core.jsonld`)
    } else {
      emitWarning(context, 'unresolved-reference', id, `Unresolved block class ${type} for component ${id}`)
    }
  } else if (!known.hasBase) {
    for (const other of context.nodes) {
      if (!other['@id'].startsWith(id + '.')) continue
      const member = other['@id'].slice(id.length + 1).split(/[.[]/)[0]
      if (!known.members.has(member)) {
        emitWarning(context, 'unknown-member', other['@id'], `${type}, the class of ${id}, has no input, output or parameter ${member}`)
      }
    }
  }
}

/** Documentation(info=..., revisions=...) from the S231:documentation string. */
function documentationAnnotation (text) {
  const parts = []
  const re = /(?:^|,)(info|revisions)=/g
  const starts = []
  let m
  while ((m = re.exec(text)) !== null) {
    starts.push({ name: m[1], start: m.index, valueStart: re.lastIndex })
  }
  for (let i = 0; i < starts.length; i++) {
    const end = i + 1 < starts.length ? starts[i + 1].start : text.length
    parts.push(`${starts[i].name}=${quoteValue(text.slice(starts[i].valueStart, end))}`)
  }
  return parts.length > 0 ? `Documentation(${parts.join(', ')})` : null
}

/** The instance and the flag of each `propagate` entry of the `__cdl` annotation of the class that LBL:annotation records. */
function recordedPropagates (classNode) {
  const recorded = literal(classNode, `${LBL}annotation`)
  if (recorded === undefined) return []
  const cdl = annotationArguments(String(recorded)).find(([name]) => name === '__cdl')
  return annotationArguments(argumentText(cdl?.[1])).filter(([name]) => name === 'propagate').map(([, text]) => ({
    instance: /\binstance\s*=\s*"([^"]*)"/.exec(text)?.[1],
    flag: /\bgeneratePointlist\s*=\s*(true|false)/.exec(text)?.[1]
  })).filter(({ instance, flag }) => instance !== undefined && flag !== undefined)
}

/**
 * The `propagate` entries of the `__cdl` annotation of the class. CXF records
 * `propagate(instance="a", generatePointlist=v)` as S231:generatePointlist v
 * on the node of `a`, as it records the own `__cdl(generatePointlist=v)` of a
 * component. A flag on a node below a component, and any flag of a component
 * after its first, which is its own, is therefore a propagate.
 */
function propagateEntries (classId, componentIds, nodes) {
  const entries = []
  for (const node of nodes) {
    const id = node['@id']
    if (id === classId || !id.startsWith(classId + '.')) continue
    const flags = literals(node, `${S231}generatePointlist`).slice(componentIds.has(id) ? 1 : 0)
    for (const flag of flags) {
      entries.push(`propagate(instance=${quote(id.slice(classId.length + 1))}, generatePointlist=${flag})`)
    }
  }
  return entries
}

/**
 * The annotations of the class.
 *
 * @param {Object} node class node
 * @param {Set<string>} componentIds
 * @param {string|null} diagramExtent the argument of the annotation `Diagram` that the placed components need
 */
function classAnnotations (node, componentIds, diagramExtent, context) {
  const annotations = []
  const cdl = []
  const gpl = literal(node, `${S231}generatePointlist`)
  if (gpl !== undefined) cdl.push(`generatePointlist=${gpl}`)
  const dev = literal(node, `${S231}controlledDevice`)
  if (dev !== undefined) cdl.push(`controlledDevice=${quoteValue(dev)}`)
  if (types(node).includes(`${S231}ExtensionBlock`)) cdl.push('extensionBlock=true')
  const fmu = literal(node, `${S231}hasFmuPath`)
  if (fmu !== undefined) cdl.push(`hasFmuPath=${quoteValue(fmu)}`)
  const valInRef = literal(node, `${S231_SSPC}valueInReference`)
  if (valInRef !== undefined) cdl.push(`ValueInReference=${valInRef}`)
  const instInRef = literal(node, `${S231_SSPC}instanceInReference`)
  if (instInRef !== undefined) cdl.push(`InstanceInReference=${instInRef}`)
  cdl.push(...propagateEntries(node['@id'], componentIds, context.nodes))
  if (cdl.length > 0) annotations.push(`__cdl(${cdl.join(', ')})`)
  const icon = literal(node, `${S231}icon`)
  if (icon !== undefined) annotations.push(`Icon(${icon})`)
  const diagram = literal(node, `${S231}diagram`)
  if (diagram !== undefined) annotations.push(`Diagram(${diagram})`)
  else if (diagramExtent !== null) annotations.push(`Diagram(${diagramExtent})`)
  const doc = literal(node, `${S231}documentation`)
  if (doc !== undefined) {
    const documentation = documentationAnnotation(doc)
    if (documentation !== null) annotations.push(documentation)
  }
  // The flags that the class propagates are on the nodes of the instances.
  const flagsOf = new Map(context.nodes.map((n) => [n['@id'], literals(n, `${S231}generatePointlist`).map(String)]))
  const isPropagated = (id, flag) => context.propagates.some((p) => `${node['@id']}.${p.instance}` === id && p.flag === flag)
  const areFlagsCurrent = context.propagates.every((p) => (flagsOf.get(`${node['@id']}.${p.instance}`) ?? []).includes(p.flag)) &&
    [...flagsOf].every(([id, flags]) => id === node['@id'] || componentIds.has(id) || flags.every((flag) => isPropagated(id, flag)))
  return mergeAnnotations(node, annotations, ['__cdl', 'Icon', 'Diagram', 'Documentation'], context, { propagate: areFlagsCurrent })
}

/** The name of a connector in a connect clause, relative to the class. */
function connectorName (id, classId) {
  if (!id.startsWith(classId + '.')) {
    throw new CxfError(`The connector ${id} is not in the class ${classId}`, id)
  }
  return id.slice(classId.length + 1)
}

/** The CDL source of an enumeration type. */
function translateEnumeration (classNode, nodes, within) {
  const name = literal(classNode, `${S231}label`)
  const literalNodes = nodes.filter((n) => types(n).includes(classNode['@id']))
  const items = literalNodes.map((n) => {
    const description = literal(n, `${S231}description`)
    return '    ' + literal(n, `${S231}label`) + (description !== undefined ? ` ${quote(description)}` : '')
  })
  const description = literal(classNode, `${S231}description`)
  return `within ${within};\ntype ${name} = enumeration(\n${items.join(',\n')})` +
    (description !== undefined ? ` ${quote(description)}` : '') + ';\n'
}

/**
 * The kind of a class. CXF types a CDL block, package, connector, type or
 * record as S231:Block, and any other kind of class as `modelica:<kind>`.
 * A package is recognized by the id `ex:<within>.package` of a package.mo, or
 * by its content: a package has constants (and classes) only, which is no use
 * for a block, as a block without inputs, outputs, parameters or blocks
 * computes nothing.
 */
function classKind (classNode) {
  const modelicaKind = types(classNode).map((t) => /^modelica:(.*)$/.exec(t)).find((m) => m)
  if (modelicaKind) {
    return modelicaKind[1]
  }
  const hasOnly = (property) => Object.keys(COMPONENT_PROPERTIES)
    .every((p) => (p === property) === (refs(classNode, p).length > 0))
  if (types(classNode).includes(`${S231}Package`) || /(^|\.)package$/.test(localName(classNode['@id'])) ||
    (hasOnly(`${S231}hasConstant`) && classNode[`${S231}extends`] === undefined)) {
    return 'package'
  }
  return 'block'
}

/**
 * The connections of the class, each once: `a` connected to `b` and `b`
 * connected to `a` is the same connection.
 *
 * @returns {Array<{from: string, to: string, fromId: string, toId: string}>}
 */
function readConnections (nodes, classId) {
  const connections = new Map()
  for (const node of nodes) {
    for (const to of refs(node, `${S231}isConnectedTo`)) {
      const names = [connectorName(node['@id'], classId), connectorName(to, classId)]
      const key = [...names].sort().join('\n')
      if (!connections.has(key)) connections.set(key, { from: names[0], to: names[1], fromId: node['@id'], toId: to })
    }
  }
  return [...connections.values()]
}

/** The `Line` annotation of a connection that has none, or null if the position of a connector is not known. */
function drawLine (connection, classId, byId, context) {
  const end = (name, isSource) => {
    const [component, member] = name.split('.').map((part) => part.split('[')[0])
    const node = byId.get(`${classId}.${component}`)
    if (node === undefined) return null
    const graphics = context.placements.get(node['@id']) ?? literal(node, `${S231}graphics`)
    const own = member === undefined
      ? node
      : context.classes.get(resolveClassName(instanceType(node), context))?.members.get(member) ?? byId.get(`${classId}.${name}`) ?? {}
    const [, type, direction] = types(own).map((t) => /^S231:(Real|Integer|Boolean)(Input|Output)$/.exec(t)).find((m) => m) ?? []
    const position = diagramLayout.connectorPosition(graphics, member === undefined
      ? null
      : { graphics: literal(own, `${S231}graphics`), isOutput: direction === undefined ? isSource : direction === 'Output' })
    return position === null ? null : { position, type }
  }
  const from = end(connection.from, true)
  const to = end(connection.to, false)
  return from === null || to === null ? null : diagramLayout.lineAnnotation(from.position, to.position, from.type ?? to.type)
}

/** Reports the properties that have no CDL equivalent, once for each property. */
function reportUnreadProperties (nodes, context) {
  const unread = new Map()
  for (const node of nodes) {
    for (const property of Object.keys(node)) {
      if (READ_PROPERTIES.has(property)) continue
      if (!unread.has(property)) unread.set(property, [])
      unread.get(property).push(node['@id'])
    }
  }
  for (const [property, ids] of unread) {
    emitWarning(context, 'lost-property', ids[0], `${property} has no CDL equivalent, so it is lost: ` +
      `${ids.length === 1 ? '' : `${ids.length} nodes, the first one is `}${ids[0]}`)
  }
}

/**
 * Translates the CXF of a class to Modelica.
 *
 * If the CXF has the layout of its CDL source, see lib/sourceLayout.js, the
 * order, comments and format of the source are kept for all that the CXF has
 * not changed since it was exported.
 *
 * @param {object} cxf - parsed JSON-LD of one CXF file, as in test/reference/cxf/
 * @param {object} [options]
 * @param {object[]} [options.library] - parsed CXF of the classes that the class
 *   instantiates, such as test/reference/cxf-core/CXF-Core.jsonld for the elementary
 *   blocks. It gives the types of the parameters set in a modification of a
 *   component. Without it, a String set there, as in `Assert(message="...")`,
 *   is written without its quotes. Components are also validated against it.
 * @param {boolean} [options.validate=true] - whether to reject S231 terms that don't exist
 * @param {boolean} [options.sourceLayout=true] - whether to use the source layout, if the CXF has one
 * @param {boolean} [options.autoLayout=true] - whether to place the components that have no graphics
 * @param {boolean} [options.connectionLines=true] - whether to draw the connections that have no line
 * @param {string} [options.fileName] - name of the CXF file, for the messages
 * @param {string} [options.source] - content of the CXF file, for the line numbers in the messages
 * @param {function(object)} [options.onWarning] - called with each warning `{ code, nodeId, message, line, sourceLine }`,
 *   which is logged otherwise
 * @param {function(string, object)} [options.onReference] - called with the name of each class that the class
 *   instantiates or extends, but the CDL connectors, and with `{ nodeId, isExtensionBlock }`
 * @returns {string} Modelica source of the class, including its 'within' clause
 * @throws {CxfError} if the CXF is not valid
 */
function cxfToModelica (cxf, options = {}) {
  const file = { fileName: options.fileName }
  try {
    if (cxf !== null && typeof cxf === 'object' && !Array.isArray(cxf)) {
      file.classPrefix = options.source === undefined ? getClassPrefix(cxf) : getClassPrefix(parseCxf(options.source))
    }
    if (options.source !== undefined && cxf !== null && typeof cxf === 'object') {
      file.nodeLines = getNodeLines(options.source, parseCxf(options.source))
    }
    if (options.validate !== false) {
      validateCxf(cxf)
    }
    return translate(sourceLayout.normalizeCxf(cxf), options, file)
  } catch (err) {
    if (err instanceof CxfError && err.location === undefined) {
      err.message = withOriginalIds(err.message, file.classPrefix ?? EX)
      err.location = { file: options.fileName }
      if (err.nodeId !== null) {
        const normalized = sourceLayout.normalizeCxf(cxf)
        err.location = locate(err.nodeId, asArray(normalized['@graph'] ?? normalized), file)
      }
      err.message += locationText(err.location)
    }
    throw err
  }
}

/** See 'cxfToModelica'. The document is normalized, and `file` is the second argument of 'locate'. */
function translate (cxf, options, file) {
  const nodes = asArray(cxf['@graph'] || cxf)
  const classNode = findClassNode(nodes)
  const classId = classNode['@id']
  const name = literal(classNode, `${S231}label`)
  if (typeof name !== 'string' || name.length === 0) {
    throw new CxfError(`Class node ${classId} is missing S231:label`, classId)
  }
  const qualified = localName(classId)
  // The id is `<within>.<file name>`, and the file name need not be the class
  // name, which is the label. The package node of a package.mo has the id
  // `ex:<within>.package`.
  const within = qualified.includes('.') ? qualified.slice(0, qualified.lastIndexOf('.')) : ''
  const shortName = name.split('.').pop()

  const library = readLibrary([cxf, ...normalizeLibrary(asArray(options.library))])
  const context = {
    ...file,
    ...library,
    nodes,
    within,
    jsonld: cxf['@context'],
    hasElementaryBlocks: [...library.classes.values()].some((c) => c.isElementary),
    onWarning: options.onWarning,
    scalarVariables: new Set(),
    placements: new Map(),
    references: new Map(),
    propagates: recordedPropagates(classNode)
  }
  const byId = new Map(nodes.map((n) => [n['@id'], n]))
  for (const id of [...refs(classNode, `${S231}hasParameter`), ...refs(classNode, `${S231}hasConstant`)]) {
    const variable = byId.get(id)
    const label = variable && literal(variable, `${S231}label`)
    if (typeof label === 'string' && !label.includes('[') && literal(variable, `${S231}isArray`) !== true) {
      context.scalarVariables.add(label)
    }
  }
  reportUnreadProperties(nodes, context)

  const layoutText = options.sourceLayout === false ? undefined : literal(classNode, `${LBL}sourceLayout`)
  const layout = layoutText === undefined ? null : sourceLayout.parseLayout(layoutText)
  if (layoutText !== undefined && layout === null) {
    emitWarning(context, 'invalid-layout', classId, `${LBL}sourceLayout of ${classId} cannot be read, so the format of the source is lost`)
  }
  const digests = new sourceLayout.Digests(nodes, classNode)

  const definition = layout?.find((part) => part.part === 'definition')
  if (definition !== undefined && definition.digest === digests.definition()) {
    return layout.map((part) => part.text).join('')
  }
  if (types(classNode).some((t) => ENUMERATION_TYPES.includes(t))) {
    if (definition !== undefined) {
      emitWarning(context, 'source-changed', classId, `${classId} was changed after it was exported, so the format and comments of its source are lost`)
    }
    return translateEnumeration(classNode, nodes, within)
  }

  const components = []
  for (const [property, prefix] of Object.entries(COMPONENT_PROPERTIES)) {
    for (const id of refs(classNode, property)) {
      if (components.some((c) => c.id === id)) continue
      const node = byId.get(id)
      if (node === undefined) {
        throw new CxfError(`Node ${id}, which ${classId} refers to with ${property}, is not defined in @graph`, classId)
      }
      components.push({ id, name: id.slice(id.lastIndexOf('.') + 1), prefix, property, node })
    }
  }
  const componentIds = new Set(components.map((c) => c.id))
  const connections = readConnections(nodes, classId)

  let diagramExtent = null
  if (options.autoLayout !== false) {
    // A component of an export of this package that has no placement has none in its source.
    const isFromSource = (node) => node[`${LBL}sourceLine`] !== undefined || node[`${LBL}annotation`] !== undefined
    const { placements, extent } = diagramLayout.placeComponents(components.filter((c) => isPlaced(c.prefix))
      .filter((c) => c.node[`${S231}graphics`] !== undefined || !isFromSource(c.node))
      .map((c) => ({
        name: c.name,
        kind: c.property === `${S231}hasInput` ? 'input' : c.property === `${S231}hasOutput` ? 'output' : 'block',
        graphics: literal(c.node, `${S231}graphics`)
      })), connections)
    for (const [component, placement] of placements) context.placements.set(`${classId}.${component}`, placement)
    if (extent !== null) diagramExtent = `coordinateSystem(extent={{${extent[0]},${extent[1]}},{${extent[2]},${extent[3]}}})`
  }

  for (const { node, prefix } of components) checkComponent(node, prefix, context)
  const hasBase = classNode[`${S231}extends`] !== undefined
  for (const connection of connections) {
    for (const [connector, id] of [[connection.from, connection.fromId], [connection.to, connection.toId]]) {
      // A component that is not in the CXF can only be inherited.
      if (!componentIds.has(`${classId}.${connector.split(/[.[]/)[0]}`) && !hasBase) {
        emitWarning(context, 'undefined-component', id, `Connector ${id} is connected, but ${classId} has no component ${connector.split(/[.[]/)[0]}`)
      }
    }
  }
  const extendsClauses = literals(classNode, `${S231}extends`)
  for (const clause of extendsClauses) {
    context.references.set(resolveClassName(String(clause).split('(')[0].trim(), context), { nodeId: classId, isExtensionBlock: false })
  }
  for (const { node } of components) {
    // The enumeration type of a parameter is a class too, unless it is an elementary one.
    for (const type of refs(node, `${S231}isOfDataType`).filter((t) => t.startsWith(EX))) {
      context.references.set(localName(type), { nodeId: node['@id'], isExtensionBlock: false })
    }
  }
  if (typeof options.onReference === 'function') {
    for (const [type, reference] of context.references) options.onReference(type, reference)
  }

  const connectionDetails = new Map()
  for (const raw of literals(classNode, `${LBL}connectionDetail`)) {
    try {
      const detail = JSON.parse(String(raw))
      connectionDetails.set(`${detail.from}\n${detail.to}`, detail)
    } catch (err) {
      emitWarning(context, 'invalid-layout', classId, `${LBL}connectionDetail of ${classId} cannot be read: ${raw}`)
    }
  }
  const translateConnection = (connection) => {
    const { from, to } = connection
    const detail = connectionDetails.get(`${from}\n${to}`) ?? connectionDetails.get(`${to}\n${from}`)
    let text = `connect(${from}, ${to})`
    if (detail !== undefined) {
      if (detail.description) text += ` ${quote(detail.description)}`
      if (detail.annotation) text += ` annotation ${detail.annotation}`
    } else if (options.connectionLines !== false) {
      const line = drawLine(connection, classId, byId, context)
      if (line !== null) text += ` annotation (${line})`
    }
    return text + ';'
  }

  const description = literal(classNode, `${S231}description`)
  const getAnnotation = () => {
    const annotations = classAnnotations(classNode, componentIds, diagramExtent, context)
    return annotations.length > 0 ? `annotation (${annotations.join(', ')});` : null
  }
  const generated = {
    within: `within ${within};`,
    header: `${classKind(classNode)} ${shortName}${description !== undefined ? ` ${quote(description)}` : ''}`,
    extendsClauses: extendsClauses.map((clause) => `extends ${clause};`),
    elements: components.map(({ name, node, prefix }) => ({
      name,
      access: literal(node, `${S231}accessSpecifier`) === 'protected' ? 'protected' : 'public',
      text: () => translateComponent(node, prefix, byId, context)
    })),
    connections: connections.map((connection) => ({ ...connection, text: () => translateConnection(connection) })),
    // Components that are in the graph, but without an S231 type, such as the `discrete` variables of a Modelica model
    // that a CDL class uses: their declaration has no S231 equivalent, and is not one that was removed.
    isUntyped: (name) => {
      const node = byId.get(`${classId}.${name}`)
      return node !== undefined && !componentIds.has(node['@id']) && types(node).length === 0
    },
    annotation: null,
    end: `end ${shortName};`
  }

  if (layout !== null && definition === undefined) {
    const annotationPart = layout.find((part) => part.part === 'annotation')
    if (annotationPart?.digest !== digests.annotation()) generated.annotation = getAnnotation()
    return sourceLayout.applyLayout(layout, digests, generated, {
      onOther: (part) => emitWarning(context, 'not-in-s231', classId,
        `${/^[aeiou]/.test(part.kind) ? 'An' : 'A'} ${part.kind} of ${classId} (line ${part.line} of its source) has no S231 equivalent. It is copied from ${LBL}sourceLayout: ${part.text.split('\n')[0]}`),
      onChanged: (names) => emitWarning(context, 'source-changed', names.length > 0 ? `${classId}.${names[0]}` : classId,
        `${names.length > 0 ? names.join(', ') : 'The annotation or header'} of ${classId} was changed after it was exported, so it is written from its S231 data`)
    })
  }
  const lines = [generated.within, generated.header, ...generated.extendsClauses.map((text) => `  ${text}`)]
  const textsOf = (access) => generated.elements.filter((e) => e.access === access).map((e) => `  ${e.text()}`)
  lines.push(...textsOf('public'))
  const protectedElements = textsOf('protected')
  if (protectedElements.length > 0) lines.push('protected', ...protectedElements)
  if (generated.connections.length > 0) lines.push('equation', ...generated.connections.map((c) => `  ${c.text()}`))
  const annotation = getAnnotation()
  if (annotation !== null) lines.push(`  ${annotation}`)
  lines.push(generated.end)
  return lines.join('\n') + '\n'
}

/**
 * Translates CXF as 'cxfToModelica', and also returns the warnings.
 *
 * @param {Object} cxf parsed CXF
 * @param {Object} [options] see 'cxfToModelica'
 * @returns {{modelica: string, warnings: {code: string, nodeId: string|null, message: string, line?: number, sourceLine?: number}[]}}
 *   `line` is the line of the node in the CXF, and `sourceLine` the line of the CDL source
 * @throws {CxfError}
 */
function cxfToModelicaWithWarnings (cxf, options = {}) {
  const warnings = []
  const modelica = cxfToModelica(cxf, {
    ...options,
    onWarning: (w) => {
      warnings.push(w)
      if (typeof options.onWarning === 'function') options.onWarning(w)
    }
  })
  return { modelica, warnings }
}

module.exports = { cxfToModelica, cxfToModelicaWithWarnings, validateCxf, parseCxf, classNameOf, CxfError }
