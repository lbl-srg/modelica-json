'use strict'
/**
 * Translates CXF (JSON-LD) back to CDL (Modelica source).
 *
 * The input is the CXF of one class, as written by lib/cxfExtractor.js and as
 * committed in test/reference/cxf/. The output is the Modelica source of that
 * class, including its `within` clause. It is equivalent to the original CDL
 * as decided by lib/cdlEquivalence.js, except for what CXF does not record
 * (see CXF_LOSSES there). See test/roundtrip/README.md.
 */

const fs = require('fs')
const path = require('path')
const rdflib = require('rdflib')
const logger = require('winston')
const qudt = require('./qudt.js')

const S231 = 'S231:'
const S231_BASE = 'http://data.ashrae.org/S231#'
const S231_SSPC = 'S231_SSPC:'
const LBL = 'LBL:'
const EX = 'ex:'
const CDL_INTERFACES = 'Buildings.Controls.OBC.CDL.Interfaces.'
const CONNECTOR_TYPES = new Set(['RealInput', 'RealOutput', 'IntegerInput', 'IntegerOutput',
  'BooleanInput', 'BooleanOutput'])
// An enumeration class is typed S231:EnumerationDatatype, or S231:EnumerationType by an earlier export.
const ENUMERATION_TYPES = [`${S231}EnumerationDatatype`, `${S231}EnumerationType`]
const CLASS_TYPES = new Set([`${S231}Block`, `${S231}ElementaryBlock`, ...ENUMERATION_TYPES])
/** Properties of the class node that list its components, with the prefix of their declaration. */
const COMPONENT_PROPERTIES = {
  [`${S231}hasInput`]: '',
  [`${S231}hasOutput`]: '',
  [`${S231}containsBlock`]: '',
  [`${S231}hasParameter`]: 'parameter',
  [`${S231}hasConstant`]: 'constant'
}
/** Attributes of a variable that CXF stores as plain S231 literals. */
const LITERAL_ATTRIBUTES = ['start', 'nominal', 'fixed', 'instantiate', 'min', 'max']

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

function literalValue (value) {
  const type = value['@type'] || ''
  const raw = value['@value']
  if (/#(decimal|double|float|integer|int|long)$/.test(type)) {
    return Number(raw)
  }
  if (/#boolean$/.test(type)) {
    return raw === true || raw === 'true'
  }
  return raw
}

function types (node) {
  return asArray(node['@type'])
}

/**
 * A copy of a CXF document in which every `@id` is compacted with the
 * prefixes of its `@context` and has its percent escapes decoded. A JSON-LD
 * serializer leaves an id with an escape in its local name as a full IRI, so
 * the element `mul[1].y` of an array of blocks can arrive as
 * `http://example.org#P.B.mul%5B1%5D.y` while `mul.y` arrives as `ex:P.B.mul.y`.
 */
function normalizeIds (cxf) {
  const context = cxf !== null && typeof cxf === 'object' && typeof cxf['@context'] === 'object' && cxf['@context'] !== null
    ? cxf['@context']
    : {}
  const prefixes = Object.entries(context)
    .filter(([, iri]) => typeof iri === 'string' && /[#/]$/.test(iri))
    .sort((a, b) => b[1].length - a[1].length)
  const normalize = (id) => {
    const prefix = prefixes.find(([, iri]) => id.startsWith(iri))
    const compact = prefix ? `${prefix[0]}:${id.slice(prefix[1].length)}` : id
    try {
      return compact.includes('%') ? decodeURIComponent(compact) : compact
    } catch (err) {
      return compact
    }
  }
  const walk = (value) => {
    if (Array.isArray(value)) return value.map(walk)
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, v]) =>
      [key, key === '@context' ? v : key === '@id' && typeof v === 'string' ? normalize(v) : walk(v)]))
  }
  return walk(cxf)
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

function expandS231Term (term, s231Prefix) {
  if (typeof term !== 'string') return null
  if (term.startsWith(S231)) return s231Prefix + term.slice(S231.length)
  if (term.startsWith(s231Prefix)) return term
  return null
}

/**
 * Validates the JSON-LD structure of a CXF document and checks that all
 * S231 classes, predicates, and object references exist in s231ClassesProperties.ttl.
 * Throws an Error naming the offending node identifier on failure.
 */
function validateCxf (cxf) {
  if (cxf === null || typeof cxf !== 'object' || Array.isArray(cxf)) {
    throw new Error('Invalid CXF input: expected a JSON-LD object')
  }
  const graph = '@graph' in cxf ? cxf['@graph'] : (typeof cxf['@id'] === 'string' ? [cxf] : null)
  if (!Array.isArray(graph) || graph.length === 0) {
    throw new Error('Invalid CXF input: expected a non-empty "@graph" array or a JSON-LD node with "@id"')
  }
  const definedTerms = getS231DefinedTerms()
  const s231Prefix = (cxf['@context'] && typeof cxf['@context'] === 'object' && cxf['@context'].S231) || S231_BASE
  const isCdlInstanceUri = (uri) => uri.startsWith(s231Prefix + 'Buildings.')

  for (let i = 0; i < graph.length; i++) {
    const node = graph[i]
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      throw new Error(`Invalid CXF node at @graph[${i}]: expected an object`)
    }
    const nodeId = node['@id']
    if (typeof nodeId !== 'string' || nodeId.length === 0) {
      throw new Error(`Invalid CXF node at @graph[${i}]: missing "@id"`)
    }
    for (const t of types(node)) {
      const uri = expandS231Term(t, s231Prefix)
      if (uri && !isCdlInstanceUri(uri) && !definedTerms.has(uri)) {
        throw new Error(`Unknown S231 type "${t}" on node ${nodeId}`)
      }
    }
    for (const [pred, val] of Object.entries(node)) {
      const predUri = expandS231Term(pred, s231Prefix)
      if (predUri && !definedTerms.has(predUri)) {
        throw new Error(`Unknown S231 predicate "${pred}" on node ${nodeId}`)
      }
      for (const item of asArray(val)) {
        const objId = item !== null && typeof item === 'object' ? item['@id'] : null
        const objUri = expandS231Term(objId, s231Prefix)
        if (objUri && !isCdlInstanceUri(objUri) && !definedTerms.has(objUri)) {
          throw new Error(`Unknown S231 reference "${objId}" on node ${nodeId}`)
        }
      }
    }
  }
}

function emitWarning (context, code, nodeId, message) {
  const warning = { code, nodeId, message }
  if (typeof context.onWarning === 'function') {
    context.onWarning(warning)
  } else {
    logger.warn(message)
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

function childModification (tree, name) {
  if (!tree.args.has(name)) {
    tree.args.set(name, newModification())
  }
  return tree.args.get(name)
}

function setAttribute (tree, name, text) {
  childModification(tree, name).value = text
}

/** Adds the attributes that a CXF node records to a modification tree. */
function addAttributes (tree, node, context, dataType) {
  const { unit, quantity, displayUnit } = qudt.fromCxf(node, { context })
  let siDefaults = null
  if (typeof dataType === 'string' && /^Modelica\.(?:SIunits|Units\.SI)\./.test(dataType)) {
    const q = qudt.convertToQudt({ typeName: dataType })
    siDefaults = {
      unit: q.qudtUnit && q.qudtUnit.uri ? qudt.qudtToUnit(q.qudtUnit.uri) : null,
      quantity: q.qudtQuantityKind ? qudt.qudtToQuantity(q.qudtQuantityKind, { isDelta: qudt.isDeltaQuantity(dataType) }) : null,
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
  const candidates = nodes.filter((n) => types(n).some((t) => CLASS_TYPES.has(t) || t.startsWith('modelica:')))
  if (candidates.length === 0) {
    throw new Error('The CXF has no class node (S231:Block, S231:EnumerationDatatype, ...)')
  }
  // The class is the node of shortest id: its components are below it.
  return candidates.sort((a, b) => a['@id'].length - b['@id'].length)[0]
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
    if (type.startsWith(S231) && !['Parameter', 'Constant', 'ExtensionBlock'].includes(name)) {
      return name
    }
  }
  throw new Error(`Cannot determine the type of ${node['@id']}`)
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
 * The data types of the parameters and constants of the classes that the
 * CXF documents in `library` describe, as a Map from class name to a Map
 * from variable name to type (`Real`, `String`, ...), plus the Set of
 * defined class names in `library`.
 */
function variableTypes (library) {
  const classes = new Map()
  const libraryClasses = new Set()
  for (const cxf of library) {
    const nodes = asArray(cxf['@graph'] || cxf)
    const byId = new Map(nodes.map((n) => [n['@id'], n]))
    for (const node of nodes) {
      if (types(node).some((t) => CLASS_TYPES.has(t) || t.startsWith('modelica:'))) {
        libraryClasses.add(localName(node['@id']))
      }
      for (const property of [`${S231}hasParameter`, `${S231}hasConstant`]) {
        for (const id of refs(node, property)) {
          const variable = byId.get(id)
          const dataType = variable && recordedType(variable)
          if (dataType === undefined) continue
          const className = localName(node['@id'])
          if (!classes.has(className)) classes.set(className, new Map())
          classes.get(className).set(literal(variable, `${S231}label`), dataType)
        }
      }
    }
  }
  return { classes, libraryClasses }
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

function translateComponent (node, prefix, byId, context) {
  const isVariable = prefix === 'parameter' || prefix === 'constant'
  const type = isVariable ? variableType(node, [...byId.values()], byId, context) : instanceType(node)
  const tree = newModification()
  addAttributes(tree, node, context.jsonld, type)
  const isFinalDecl = tree.final
  tree.final = false
  const isArray = literal(node, `${S231}isArray`) === true || /\[/.test(String(literal(node, `${S231}label`)))
  addSubModifications(tree, node['@id'], byId, context, type, isArray)
  for (const redeclaration of asArray(node[`${S231}redeclare`])) {
    tree.extra.push(`redeclare ${redeclaration}`)
  }
  let text = '  '
  if (literal(node, `${S231}isReplaceable`) === true) text += 'replaceable '
  if (isFinalDecl) text += 'final '
  if (prefix) text += prefix + ' '
  text += `${type} ${literal(node, `${S231}label`)}${modificationText(tree)}`
  const condition = literal(node, `${S231}conditionalExpression`)
  if (condition !== undefined) text += ` if ${condition}`
  const constrainedBy = literal(node, `${S231}constrainedBy`)
  if (constrainedBy !== undefined) text += ` constrainedby ${constrainedBy}`
  const description = literal(node, `${S231}description`)
  if (description !== undefined) {
    text += ` ${quote(description)}`
  }
  const lblAnnotation = literal(node, `${LBL}annotation`)
  const annotations = literals(node, `${S231}graphics`).map(String)
  if (!isVariable && annotations.length === 0 && lblAnnotation === undefined) {
    emitWarning(context, 'missing-graphics', node['@id'],
      `Missing S231:graphics (Placement) for component ${node['@id']}`)
  }
  if (types(node).includes(`${S231}ExtensionBlock`) || literal(node, `${S231}hasFmuPath`) !== undefined) {
    emitWarning(context, 'extension-block', node['@id'],
      `Extension block ${node['@id']} (${type}): internal logic cannot be reconstructed from CXF`)
  }
  if (!isVariable && types(node).some((t) => t.startsWith(EX)) && !context.libraryClasses.has(type)) {
    emitWarning(context, 'unresolved-reference', node['@id'],
      `Unresolved block class ${type} for component ${node['@id']}`)
  }
  if (lblAnnotation !== undefined) {
    text += ` annotation ${lblAnnotation}`
  } else {
    const cdl = componentCdlAnnotation(node, type)
    if (cdl !== null) annotations.push(cdl)
    if (annotations.length > 0) text += ` annotation (${annotations.join(', ')})`
  }
  return text + ';'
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

function classAnnotations (node, propagates) {
  const annotations = []
  const cdl = []
  const gpl = literal(node, `${S231}generatePointlist`)
  if (gpl !== undefined) cdl.push(`generatePointlist=${gpl}`)
  const dev = literal(node, `${S231}controlledDevice`)
  if (dev !== undefined) cdl.push(`controlledDevice=${quoteValue(dev)}`)
  if (types(node).includes(`${S231}ExtensionBlock`)) cdl.push('extensionBlock=true')
  const valInRef = literal(node, `${S231_SSPC}valueInReference`)
  if (valInRef !== undefined) cdl.push(`ValueInReference=${valInRef}`)
  const instInRef = literal(node, `${S231_SSPC}instanceInReference`)
  if (instInRef !== undefined) cdl.push(`InstanceInReference=${instInRef}`)
  cdl.push(...propagates)
  if (cdl.length > 0) annotations.push(`__cdl(${cdl.join(', ')})`)
  const icon = literal(node, `${S231}icon`)
  if (icon !== undefined) annotations.push(`Icon(${icon})`)
  const diagram = literal(node, `${S231}diagram`)
  if (diagram !== undefined) annotations.push(`Diagram(${diagram})`)
  const doc = literal(node, `${S231}documentation`)
  if (doc !== undefined) {
    const documentation = documentationAnnotation(doc)
    if (documentation !== null) annotations.push(documentation)
  }
  return annotations
}

/** The name of a connector in a connect clause, relative to the class. */
function connectorName (id, classId) {
  if (!id.startsWith(classId + '.')) {
    throw new Error(`The connector ${id} is not in the class ${classId}`)
  }
  return id.slice(classId.length + 1)
}

function translateEnumeration (classNode, nodes, within) {
  const name = literal(classNode, `${S231}label`)
  const literals = nodes.filter((n) => types(n).includes(classNode['@id']))
  const items = literals.map((n) => {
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
 * A package is recognized by the id `ex:package` of a package.mo, or by its
 * content: a package has constants (and classes) only, which is no use for a
 * block, as a block without inputs, outputs, parameters or blocks computes
 * nothing.
 */
function classKind (classNode, qualified) {
  const modelicaKind = types(classNode).map((t) => /^modelica:(.*)$/.exec(t)).find((m) => m)
  if (modelicaKind) {
    return modelicaKind[1]
  }
  const hasOnly = (property) => Object.keys(COMPONENT_PROPERTIES)
    .every((p) => (p === property) === (refs(classNode, p).length > 0))
  if (qualified === 'package' || (hasOnly(`${S231}hasConstant`) && classNode[`${S231}extends`] === undefined)) {
    return 'package'
  }
  return 'block'
}

/**
 * Translates the CXF of a class to Modelica.
 *
 * @param {object} cxf - parsed JSON-LD of one CXF file, as in test/reference/cxf/
 * @param {object} [options]
 * @param {object[]} [options.library] - parsed CXF of the classes that the class
 *   instantiates, such as test/reference/cxf-core/CXF-Core.jsonld for the elementary
 *   blocks. It gives the types of the parameters set in a modification of a
 *   component. Without it, a String set there, as in `Assert(message="...")`,
 *   is written without its quotes.
 * @returns {string} Modelica source of the class, including its 'within' clause
 */
function cxfToModelica (cxf, options = {}) {
  if (options.validate !== false) {
    validateCxf(cxf)
  }
  cxf = normalizeIds(cxf)
  const { classes, libraryClasses } = variableTypes([cxf, ...asArray(options.library).map(normalizeIds)])
  const context = {
    jsonld: cxf['@context'],
    variableTypes: classes,
    libraryClasses,
    onWarning: options.onWarning,
    scalarVariables: new Set()
  }
  const nodes = asArray(cxf['@graph'] || cxf)
  const byId = new Map(nodes.map((n) => [n['@id'], n]))
  const classNode = findClassNode(nodes)
  const classId = classNode['@id']
  for (const id of [...refs(classNode, `${S231}hasParameter`), ...refs(classNode, `${S231}hasConstant`)]) {
    const variable = byId.get(id)
    const label = variable && literal(variable, `${S231}label`)
    if (typeof label === 'string' && !label.includes('[') && literal(variable, `${S231}isArray`) !== true) {
      context.scalarVariables.add(label)
    }
  }
  const name = literal(classNode, `${S231}label`)
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error(`Class node ${classId} is missing S231:label`)
  }
  const qualified = localName(classId)
  // The id is `<within>.<file name>`, and the file name need not be the class
  // name, which is the label. The package node of a package.mo has the id
  // `ex:package`, with no `within`.
  const within = qualified.includes('.') ? qualified.slice(0, qualified.lastIndexOf('.')) : ''
  const shortName = name.split('.').pop()

  if (types(classNode).some((t) => ENUMERATION_TYPES.includes(t))) {
    return translateEnumeration(classNode, nodes, within)
  }

  const kind = classKind(classNode, qualified)

  const publicElements = []
  const protectedElements = []
  for (const extendsClause of asArray(classNode[`${S231}extends`])) {
    publicElements.push(`  extends ${extendsClause};`)
  }
  const componentIds = new Set()
  for (const [property, prefix] of Object.entries(COMPONENT_PROPERTIES)) {
    for (const id of refs(classNode, property)) {
      if (componentIds.has(id)) continue
      componentIds.add(id)
      const existing = byId.get(id)
      if (!existing) {
        emitWarning(context, 'unresolved-reference', id, `Referenced node ${id} is not defined in @graph`)
      }
      const node = existing || { '@id': id }
      const text = translateComponent(node, prefix, byId, context)
      if (literal(node, `${S231}accessSpecifier`) === 'protected') {
        protectedElements.push(text)
      } else {
        publicElements.push(text)
      }
    }
  }

  const connectionDetails = new Map()
  for (const raw of literals(classNode, `${LBL}connectionDetail`)) {
    try {
      const detail = JSON.parse(String(raw))
      const key = `${detail.from}->${detail.to}`
      if (!connectionDetails.has(key)) connectionDetails.set(key, [])
      connectionDetails.get(key).push(detail)
    } catch (err) { /* ignore malformed LBL:connectionDetail */ }
  }
  const connections = []
  for (const node of nodes) {
    for (const to of refs(node, `${S231}isConnectedTo`)) {
      const fromName = connectorName(node['@id'], classId)
      const toName = connectorName(to, classId)
      const queue = connectionDetails.get(`${fromName}->${toName}`)
      const detail = queue && queue.length > 0 ? queue.shift() : null
      let connText = `  connect(${fromName}, ${toName})`
      if (detail && detail.description) connText += ` ${quote(detail.description)}`
      if (detail && detail.annotation) connText += ` annotation ${detail.annotation}`
      connections.push(connText + ';')
    }
  }

  const description = literal(classNode, `${S231}description`)
  let text = `within ${within};\n${kind} ${shortName}` +
    (description !== undefined ? ` ${quote(description)}` : '') + '\n'
  text += publicElements.map((e) => e + '\n').join('')
  if (protectedElements.length > 0) {
    text += 'protected\n' + protectedElements.map((e) => e + '\n').join('')
  }
  if (connections.length > 0) {
    text += 'equation\n' + connections.map((e) => e + '\n').join('')
  }
  const lblClassAnnotation = literal(classNode, `${LBL}annotation`)
  if (lblClassAnnotation !== undefined) {
    text += `  annotation ${lblClassAnnotation};\n`
  } else {
    const annotations = classAnnotations(classNode, propagateEntries(classId, componentIds, nodes))
    if (annotations.length > 0) {
      text += `  annotation (${annotations.join(', ')});\n`
    }
  }
  text += `end ${shortName};\n`
  return text
}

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

module.exports = { cxfToModelica, cxfToModelicaWithWarnings, validateCxf }
