'use strict'
/**
 * Semantic equivalence of two CDL (Modelica) sources: the "Level A" check of
 * the CDL -> CXF -> CDL round trip.
 *
 * Both sources are parsed with the parser of this package into the simplified
 * `json` representation, which is then normalized into a canonical form, and
 * the two canonical forms are compared. Two sources are equivalent under a
 * profile if their canonical forms are deeply equal.
 *
 * The normalization only removes what a profile says to remove, and only
 * forgets what does not change the meaning of a CDL class:
 *
 * - the annotations listed in the profile (see ANNOTATION_CATEGORIES),
 * - the descriptions, if the profile says so,
 * - the file metadata that the parser adds (paths, checksum),
 * - the order of declarations, of modifications and of equations,
 * - the direction of connect clauses,
 * - the grouping of declarations (`Real a, b;` is `Real a; Real b;`),
 * - dotted modifications (`x(u.unit="K")` is `x(u(unit="K"))`),
 * - whitespace and the spelling of numeric literals within expressions
 *   (`k +1`, `k + 1`, `k+1.0` and `k+1e0` are the same, and so are `+1` and `1`),
 * - the spelling of units that map to the same QUDT unit (`1/s` and `s-1`),
 * - whether a class name is written relative to the enclosing package or
 *   fully qualified (`SubController` within `FromModelica` is
 *   `FromModelica.SubController`),
 * - what CXF does not record, if the profile says so (see CXF_LOSSES).
 *
 * Anything else is kept as it is, including content of unknown structure: an
 * unknown annotation, for instance, is kept, so that a difference in it is
 * reported rather than ignored. A false alarm is visible; a silently ignored
 * difference is not.
 *
 * Algorithm sections keep their statement order, which matters.
 *
 * Known limitations:
 * - redundant parentheses within an expression are a difference (a false alarm),
 * - type names are qualified with a heuristic, see qualifyTypeName(), which
 *   can only cause false alarms,
 * - the integer literal `2` and the real literal `2.0` are the same, as the
 *   parser of this package stores both as the number 2 (so neither the `json`
 *   output nor CXF can tell them apart): `Integer n = 2.0`, which is invalid,
 *   is not detected.
 */

const fs = require('fs')
const path = require('path')
const mj = require('./modelicaToJSON.js')
const jq = require('./jsonquery.js')
const expressionPrinter = require('../json2mo/expression.js')
const qudt = require('./qudt.js')
const logger = require('winston')
const cr = require('./connectReference.js')

/**
 * Annotations by category. A profile strips annotations by category, or by
 * name. An annotation that is in no category is kept by every built-in
 * profile; add it to a category to change that.
 */
const ANNOTATION_CATEGORIES = Object.freeze({
  // Graphical layout of the diagram and icon.
  graphics: ['Placement', 'Line', 'Icon', 'Diagram'],
  // Documentation and library management.
  documentation: ['Documentation', 'DocumentationClass', 'preferredView', 'uses',
    'version', 'versionDate', 'dateModified', 'revisionId', 'conversion'],
  // Presentation in a graphical user interface.
  dialog: ['Dialog', 'choices', 'choicesAllMatching', 'HideResult',
    'defaultComponentName', 'defaultComponentPrefixes'],
  // Hints to a Modelica translator, which do not change the results.
  toolHints: ['Evaluate', 'Inline', 'InlineAfterIndexReduction', 'derivative', 'absoluteValue'],
  // CDL metadata: point lists, semantic tags, export settings.
  cdl: ['__cdl']
})

/**
 * Returns the names of the annotations in the given categories.
 *
 * @param {...string} categories - keys of ANNOTATION_CATEGORIES
 * @returns {Array<string>} the annotation names
 */
function annotationsIn (...categories) {
  return categories.flatMap((category) => {
    const names = ANNOTATION_CATEGORIES[category]
    if (names === undefined) {
      throw new Error(`Unknown annotation category '${category}', expected one of: ${Object.keys(ANNOTATION_CATEGORIES).join(', ')}`)
    }
    return names
  })
}

/**
 * What the CDL-to-CXF translation of this package does not record, and that a
 * CXF-to-CDL translator therefore cannot restore. These losses are given, as
 * neither CDL nor its translation to CXF can be changed, and none of them
 * changes what a controller computes. A profile ignores the losses that it
 * lists in `cxfLosses`; a loss that is not listed is a difference.
 */
const CXF_LOSSES = Object.freeze({
  // CXF records `final` on the value of a modification, as S231:isFinal on
  // `gain.k` for `gain(final k=k)`, but not on the attributes of a variable:
  // `u(final unit="K")` becomes qudt:hasUnit unit:K on `u`.
  finalOnAttributes: 'the final prefix of a modification of an attribute (unit, min, ...)',
  // `final parameter Real x = 1` becomes a parameter x with value 1.
  finalOnDeclarations: 'the final prefix of a declaration',
  // `parameter Modelica.SIunits.Area A` becomes a parameter A with no type.
  // These types are Real with a unit and a quantity, which CXF records, so
  // such a type is compared as Real with these attributes.
  siTypes: 'the type of a parameter of a Modelica SI type (Modelica.SIunits.X, Modelica.Units.SI.X)',
  // `u[n](unit=fill("K", n))` becomes an input u whose S231_SSPC:finalAttribute
  // has `unit`, if it is final, but with no value. These attributes don't
  // change what is computed, unlike start and fixed, which are compared.
  arrayAttributes: 'an attribute (unit, quantity, displayUnit, min, max, nominal) whose value is fill(...)',
  // The description of an enumeration type is recorded, its Documentation isn't.
  enumerationDocumentation: 'the annotation of an enumeration type',
  // `block B "My block"` becomes a node B with no S231:description. The
  // descriptions of enumeration types and of components are kept.
  classDescriptions: 'the description of a class, but for an enumeration type',
  // The description and annotation of `replaceable A a constrainedby C "Comment" annotation(...)`
  // follow the constraining clause, and are not recorded.
  constrainedComments: 'the description and annotation of a declaration with a constrainedby clause',
  // quantity="AbsolutePressure" becomes qudt:hasQuantityKind quantitykind:Pressure,
  // so it is compared by the QUDT quantity kind that it maps to.
  // quantity="PressureDifference" also gets qudt:isDeltaQuantity true, and
  // stays different from Pressure.
  quantityKinds: 'the quantity of a variable, of which only the QUDT quantity kind is recorded',
  // CXF has no property for the annotations listed in UNRECORDED_ANNOTATIONS.
  unrecordedAnnotations: 'the annotations of the categories documentation (but Documentation), dialog and toolHints',
  // CXF records Documentation of a class (S231:documentation), not of a component.
  componentDocumentation: 'the Documentation annotation of a component',
  // CXF records the __cdl entries listed in RECORDED_CDL_ENTRIES, and no other.
  cdlEntries: 'the entries of a __cdl annotation for which CXF has no property (connection, trend, semantic, export, ...)',
  // `__cdl(propagate(instance="a", generatePointlist=v))` of a class becomes
  // S231:generatePointlist v on the node of a, as does `a`'s own
  // `__cdl(generatePointlist=v)`, and the other entries of propagate are not
  // recorded. The flags of an instance are therefore compared as the set of
  // its own flag and the flags propagated to it.
  propagatedPointlists: 'whether S231:generatePointlist of an instance is its own __cdl(generatePointlist) or a propagate() of the class, and the other entries of propagate()',
  // `connect(a.y, b.u) annotation (Line(points=...))` becomes
  // S231:isConnectedTo from a.y to b.u: the route of the line, and any other
  // annotation or description of the connect clause, is not recorded.
  connectionComments: 'the description and annotation of a connect clause, such as its Line',
  // CXF records a connection between array elements as S231:isConnectedTo
  // from element to element (lbl-srg/modelica-json#357), so that
  // `connect(con[1, :].y, y)` becomes con[1,1].y to y[1], con[1,2].y to
  // y[2], ... Both sources are expanded as lib/connectReference.js expands
  // them for CXF, the same module as the export, so a connection that the
  // export keeps as written (whole arrays of unknown size) is kept here too.
  arrayConnections: 'whether a connection of several array elements is one connect clause or one per element'
})

/** Annotations that CXF has no property for, see CXF_LOSSES.unrecordedAnnotations. */
const UNRECORDED_ANNOTATIONS = Object.freeze([
  ...annotationsIn('documentation').filter((name) => name !== 'Documentation'),
  ...annotationsIn('dialog', 'toolHints')
])

/** Entries of __cdl that CXF records, of a class and of a component; see CXF_LOSSES.cdlEntries. */
const RECORDED_CDL_ENTRIES = Object.freeze({
  class: ['generatePointlist', 'controlledDevice', 'propagate'],
  component: ['default', 'generatePointlist', 'controlledDevice', 'extensionBlock', 'hasFmuPath']
})

/** The attributes that CXF_LOSSES.arrayAttributes is about. */
const DECLARATIVE_ATTRIBUTES = new Set(['quantity', 'unit', 'displayUnit', 'min', 'max', 'nominal'])

/** The attributes of the predefined types, as named in a modification. */
const ATTRIBUTES = new Set(['quantity', 'unit', 'displayUnit', 'min', 'max', 'start',
  'fixed', 'nominal', 'unbounded', 'stateSelect'])

const SI_TYPE = /^Modelica\.(?:SIunits|Units\.SI)\.[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Built-in comparison profiles. A profile is a plain object, so a variant is
 * made by spreading one: `{ ...PROFILES.behavior, stripAnnotations: annotationsIn('documentation') }`
 * compares graphics too.
 *
 * - `stripAnnotations`: names of the annotations to remove.
 * - `stripDescriptions`: remove description strings, of classes and of elements.
 * - `metadataKeys`: top-level keys added by the parser, removed.
 * - `canonicalUnits`: compare units by the QUDT unit they map to.
 * - `qualifyTypeNames`: compare class names fully qualified.
 * - `cxfLosses`: keys of CXF_LOSSES to ignore.
 */
const PROFILES = Object.freeze({
  // The control sequence: what the controller computes from its inputs.
  behavior: Object.freeze({
    stripAnnotations: annotationsIn('graphics', 'documentation', 'dialog', 'toolHints', 'cdl'),
    stripDescriptions: true,
    metadataKeys: ['modelicaFile', 'fullMoFilePath', 'checksum', 'order'],
    canonicalUnits: true,
    qualifyTypeNames: true,
    cxfLosses: Object.keys(CXF_LOSSES)
  }),
  // Everything CXF carries but the graphics, which is all but the CXF_LOSSES and the graphics.
  fidelity: Object.freeze({
    stripAnnotations: annotationsIn('graphics'),
    stripDescriptions: false,
    metadataKeys: ['modelicaFile', 'fullMoFilePath', 'checksum', 'order'],
    canonicalUnits: true,
    qualifyTypeNames: true,
    cxfLosses: Object.keys(CXF_LOSSES)
  }),
  // Everything CXF carries, graphics included: the placement of the
  // components, and the icon and diagram of the class.
  graphics: Object.freeze({
    stripAnnotations: [],
    stripDescriptions: false,
    metadataKeys: ['modelicaFile', 'fullMoFilePath', 'checksum', 'order'],
    canonicalUnits: true,
    qualifyTypeNames: true,
    cxfLosses: Object.keys(CXF_LOSSES)
  }),
  // Lossless round trip: all annotations, graphics, descriptions, and no CXF losses
  // (units and quantities are compared canonically via QUDT).
  lossless: Object.freeze({
    stripAnnotations: [],
    stripDescriptions: false,
    metadataKeys: ['modelicaFile', 'fullMoFilePath', 'checksum', 'order'],
    canonicalUnits: true,
    canonicalQuantities: true,
    qualifyTypeNames: true,
    cxfLosses: []
  })
})

const BUILTIN_TYPES = new Set(['Real', 'Integer', 'Boolean', 'String'])

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Parses Modelica source text into the simplified `json` representation.
 * A syntax error throws: ANTLR would otherwise recover, and the code it skips
 * would be missing from both the representation and the comparison.
 *
 * @param {string} text - Modelica source text
 * @returns {object} the simplified json representation
 */
function parseModelica (text) {
  return jq.simplifyModelicaJSON(mj.parseString(text, { strict: true }))
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/**
 * Serializes a value to JSON with the object keys sorted, so that equal
 * values give equal strings.
 */
function stableStringify (value) {
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify).join(',') + ']'
  }
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

function isPlainObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isEmpty (value) {
  return value === undefined ||
    (Array.isArray(value) && value.length === 0) ||
    (isPlainObject(value) && Object.keys(value).length === 0)
}

// Literals, identifiers (possibly dotted or quoted), multi-character operators, any other character.
const TOKEN = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*|\.[*/^+-]|<>|<=|>=|==|:=|\S/g

/**
 * Canonical spelling of an expression given as text: its tokens separated by
 * one space, with the numeric literals spelled canonically.
 *
 * @param {string} text - expression text
 * @returns {string} canonical text
 */
function canonicalExpressionText (text) {
  const tokens = (text.match(TOKEN) || [])
    // `+0.25` is 0.25
    .filter((token, i, all) => token !== '+' || (i > 0 && !['(', '{', '[', ','].includes(all[i - 1])))
  return tokens.map((token) =>
    /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token) ? String(Number(token)) : token
  ).join(' ')
}

/**
 * Canonical form of an `expression` value of the simplified json: its text,
 * as printed by json2mo, in canonical spelling. If json2mo cannot print it,
 * the expression is compared by its structure.
 */
function canonicalExpression (expression) {
  let text
  try {
    text = expressionPrinter.parse(expression)
  } catch (e) {
    text = undefined
  }
  if (typeof text !== 'string' || text.trim() === '') {
    return { unprintedExpression: stableStringify(expression) }
  }
  return canonicalExpressionText(text)
}

/**
 * The name of an annotation entry of the simplified json: graphical
 * annotations are keyed by their name, the others carry a `name`.
 */
function annotationName (entry) {
  const em = entry?.element_modification_or_replaceable?.element_modification
  if (!isPlainObject(em)) {
    return undefined
  }
  return em.name ?? Object.keys(em)[0]
}

/**
 * Fully qualified name of a class referenced in a class of package `within`.
 *
 * A name is kept if it is a built-in type, or if its first part is a top-level
 * library (Buildings, Modelica, or the library of `within`). A name whose
 * first part is a class defined in the source is qualified with the path of
 * that class. Any other name is looked up from the innermost package of
 * `within` outwards with `classExists` if it is given, and is otherwise
 * qualified with `within`, which is right for the classes of the same
 * package, as in the test libraries of this package.
 *
 * @param {string} name - class name as written
 * @param {object} ctx - normalization context
 * @returns {string} qualified name
 */
function qualifyTypeName (name, ctx) {
  if (typeof name !== 'string' || BUILTIN_TYPES.has(name) || name.startsWith('.')) {
    return name
  }
  const first = name.split('.')[0]
  if (ctx.localClasses.has(first)) {
    return ctx.localClasses.get(first) + name.slice(first.length)
  }
  const withinParts = ctx.within ? ctx.within.split('.') : []
  if (['Buildings', 'Modelica', withinParts[0]].includes(first)) {
    return name
  }
  if (typeof ctx.options.classExists === 'function') {
    for (let i = withinParts.length; i >= 0; i--) {
      const candidate = [...withinParts.slice(0, i), name].join('.')
      if (ctx.options.classExists(candidate)) {
        return candidate
      }
    }
  }
  return ctx.within ? `${ctx.within}.${name}` : name
}

/**
 * Returns a classExists() function for qualifyTypeName() that looks up a
 * class as a file or a package directory below the given library roots.
 * Classes defined within a file other than package.mo are not found.
 *
 * @param {Array<string>} roots - directories that contain top-level libraries
 */
function classExistsBelow (roots) {
  return (qualifiedName) => {
    const parts = qualifiedName.split('.')
    return roots.some((root) =>
      fs.existsSync(path.join(root, ...parts) + '.mo') ||
      fs.existsSync(path.join(root, ...parts, 'package.mo')))
  }
}

/**
 * Normalizes a value of unknown structure: recurses into it, and applies the
 * rules for the keys that it knows.
 */
function normalizeValue (value, ctx) {
  if (Array.isArray(value)) {
    return value.map((v) => normalizeValue(v, ctx)).filter((v) => v !== undefined)
  }
  if (!isPlainObject(value)) {
    return value
  }
  const out = {}
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined) {
      continue
    }
    const normalized = normalizeKey(key, v, ctx)
    if (!isEmpty(normalized)) {
      out[key] = normalized
    }
  }
  return out
}

function normalizeKey (key, value, ctx) {
  const options = ctx.options
  switch (key) {
    case 'annotation': {
      // An annotation is a class modification, so it is keyed the same way.
      const kept = (Array.isArray(value) ? value : [value])
        .filter((entry) => !options.stripAnnotations.includes(annotationName(entry)))
      return normalizeClassModification(kept, ctx)
    }
    case 'description_string':
      return options.stripDescriptions ? undefined : String(value).replace(/\s+/g, ' ').trim()
    case 'expression':
      return isPlainObject(value) ? canonicalExpression(value) : value
    case 'class_modification':
      return normalizeClassModification(value, ctx)
    case 'composition':
      return normalizeComposition(value, ctx)
    case 'class_definition':
      return normalizeClassDefinition(value, ctx)
    case 'type_specifier':
      if (options.cxfLosses.includes('siTypes') && SI_TYPE.test(value)) {
        return 'Real'
      }
      return options.qualifyTypeNames ? qualifyTypeName(value, ctx) : value
    case 'name':
      // The class name of an extends clause, of a constraining clause, and of
      // a short class definition; the name of a modification is handled by
      // normalizeClassModification().
      return options.qualifyTypeNames && ctx.nameIsType ? qualifyTypeName(value, ctx) : value
    case 'extends_clause':
    case 'constraining_clause':
      return normalizeValue(value, { ...ctx, nameIsType: true })
    default:
      return normalizeValue(value, { ...ctx, nameIsType: false })
  }
}

/**
 * Normalizes a class modification, which is an array of arguments, into an
 * object keyed by the modified element, as their order does not matter.
 * Dotted names are expanded: `u.unit="K"` becomes `u(unit="K")`.
 */
function normalizeClassModification (args, ctx) {
  const out = {}
  // The keys of the arguments that are, or were merged with, a dotted name.
  const dotted = new Set()
  const add = (key, value, isDotted = false) => {
    if (out[key] === undefined) {
      out[key] = value
      if (isDotted) dotted.add(key)
      return
    }
    // A modification `u.unit` next to `u(...)`: merge their arguments. Two
    // arguments of the same name that are not dotted, such as two
    // `propagate(...)` of a `__cdl` annotation, are kept apart.
    const existing = out[key]
    if ((isDotted || dotted.has(key)) &&
      isPlainObject(existing?.modification) && isPlainObject(value?.modification) &&
      isPlainObject(existing.modification.class_modification) && isPlainObject(value.modification.class_modification) &&
      Object.keys(value).length === 1 && Object.keys(value.modification).length === 1) {
      Object.assign(existing.modification.class_modification, value.modification.class_modification)
      dotted.add(key)
      return
    }
    let n = 2
    while (out[`${key}#${n}`] !== undefined) n++
    out[`${key}#${n}`] = value
  }
  for (const arg of (Array.isArray(args) ? args : [args])) {
    const emr = arg?.element_modification_or_replaceable
    const em = emr?.element_modification
    if (isPlainObject(em) && typeof em.name === 'string') {
      const { element_modification: _, ...flags } = emr
      const { name, ...rest } = em
      const [head, ...tail] = name.split('.')
      if (tail.length === 0 && ATTRIBUTES.has(head) && ctx.options.cxfLosses.includes('finalOnAttributes')) {
        delete flags.final
      }
      const value = normalizeValue({ ...flags, ...rest }, { ...ctx, nameIsType: false })
      if (tail.length === 0 && DECLARATIVE_ATTRIBUTES.has(head) && ctx.options.cxfLosses.includes('arrayAttributes') &&
        /^fill \(/.test(value?.modification?.expression)) continue
      if (tail.length === 0) {
        add(head, normalizeUnit(head, value, ctx))
      } else {
        // `head.tail=...` is `head(tail=...)`, with the flags kept on the inner modification.
        const inner = normalizeClassModification([{
          element_modification_or_replaceable: { ...emr, element_modification: { ...em, name: tail.join('.') } }
        }], ctx)
        add(head, { modification: { class_modification: inner } }, true)
      }
    } else if (isPlainObject(arg?.element_redeclaration)) {
      const red = arg.element_redeclaration
      const ident = red.component_clause1?.component_declaration1?.declaration?.identifier ??
        red.short_class_definition?.short_class_specifier?.identifier
      add(`redeclare ${ident ?? stableStringify(red)}`, normalizeValue(arg, ctx))
    } else {
      // A graphical annotation, or an argument of unknown structure.
      const value = normalizeValue(arg, ctx)
      if (!isEmpty(value)) {
        add(isPlainObject(em) ? Object.keys(em)[0] : stableStringify(value), value)
      }
    }
  }
  // Arguments of the same name are keyed `name`, `name#2`, ... in the order
  // of their content, as the order of the arguments does not matter.
  for (const key of Object.keys(out).filter((k) => out[`${k}#2`] !== undefined)) {
    const group = Object.keys(out).filter((k) => k === key || k.startsWith(`${key}#`))
    const values = group.map((k) => out[k]).sort((a, b) => (stableStringify(a) < stableStringify(b) ? -1 : 1))
    group.forEach((k) => delete out[k])
    values.forEach((v, i) => { out[i === 0 ? key : `${key}#${i + 1}`] = v })
  }
  return out
}

/**
 * Compares a `unit` or `displayUnit` modification by the QUDT unit that it
 * maps to, and, if the loss quantityKinds is ignored, a `quantity`
 * modification by the QUDT quantity kind that it maps to, if it maps to one.
 */
function normalizeUnit (name, value, ctx) {
  const isUnit = ctx.options.canonicalUnits && (name === 'unit' || name === 'displayUnit')
  const isQuantity = (ctx.options.canonicalQuantities || ctx.options.cxfLosses.includes('quantityKinds')) && name === 'quantity'
  if (!isUnit && !isQuantity) {
    return value
  }
  const expression = value?.modification?.expression
  const match = typeof expression === 'string' ? /^"(.*)"$/.exec(expression) : null
  if (match === null) {
    return value
  }
  let resolved = null
  try {
    resolved = isUnit ? qudt.unitToQudt(match[1])?.curie : qudt.quantityToQudt(match[1])
    if (!isUnit && resolved && qudt.isDeltaQuantity(match[1])) {
      resolved = `${resolved} (qudt:isDeltaQuantity)`
    }
  } catch (_) {}
  if (resolved === null || resolved === undefined) {
    return value
  }
  return { ...value, modification: { ...value.modification, expression: resolved } }
}

/**
 * Adds an element of an element list to the object of elements, keyed by
 * what the element declares. A component clause that declares several
 * components is split into one element per component.
 */
function addElement (elements, element, ctx) {
  const put = (key, value) => {
    let k = key
    let n = 2
    while (elements[k] !== undefined) k = `${key}#${n++}`
    elements[k] = value
  }
  if (isPlainObject(element.component_clause)) {
    const { component_list: components, ...clause } = element.component_clause
    const { final, ...unfinal } = element
    const kept = ctx.options.cxfLosses.includes('finalOnDeclarations') ? unfinal : element
    for (const component of (components || [])) {
      const value = normalizeValue({ ...kept, component_clause: { ...clause, component } }, ctx)
      put(component?.declaration?.identifier ?? stableStringify(value), value)
    }
  } else if (isPlainObject(element.extends_clause)) {
    const value = normalizeValue(element, ctx)
    put(`extends ${value.extends_clause.name}`, value)
  } else if (isPlainObject(element.class_definition)) {
    const value = normalizeValue(element, ctx)
    put(`class ${classIdentifier(element.class_definition)}`, value)
  } else if (element.import_clause !== undefined) {
    put(`import ${stableStringify(element.import_clause)}`, normalizeValue(element, ctx))
  } else {
    const value = normalizeValue(element, ctx)
    put(stableStringify(value), value)
  }
}

/**
 * Canonical form of an equation: a connect clause becomes its two connectors,
 * in sorted order.
 */
function normalizeEquation (equation, ctx) {
  if (!isPlainObject(equation?.connect_clause)) {
    return normalizeValue(equation, ctx)
  }
  const { connect_clause: cc, ...rest } = equation
  const ref = (parts) => canonicalExpressionText((Array.isArray(parts) ? parts : []).map((p) =>
    (p.dot_op ? '.' : '') + (p.identifier ?? '') +
    (p.array_subscripts ? stableStringify(normalizeValue(p.array_subscripts, ctx)) : '')).join(''))
  return normalizeValue({ ...rest, connect: [ref(cc.from), ref(cc.to)].sort() }, ctx)
}

/**
 * Normalizes a composition into its public and protected elements, keyed by
 * name, and its equations, as sorted lists, as the order of neither matters.
 * Algorithm sections, whose order matters, are kept in order.
 */
function normalizeComposition (composition, ctx) {
  const out = { public: {}, protected: {}, equations: [], initialEquations: [], algorithms: [] }
  for (const element of (composition.element_list || [])) {
    addElement(out.public, element, ctx)
  }
  const otherSections = []
  for (const section of (composition.element_sections || [])) {
    if (section.public_element_list) {
      section.public_element_list.forEach((e) => addElement(out.public, e, ctx))
    } else if (section.protected_element_list) {
      section.protected_element_list.forEach((e) => addElement(out.protected, e, ctx))
    } else if (section.equation_section) {
      const target = section.equation_section.initial ? out.initialEquations : out.equations
      for (const equation of (section.equation_section.equation || [])) {
        target.push(normalizeEquation(equation, ctx))
      }
    } else if (section.algorithm_section) {
      out.algorithms.push(normalizeValue(section.algorithm_section, ctx))
    } else {
      otherSections.push(normalizeValue(section, ctx))
    }
  }
  const byJson = (a, b) => (stableStringify(a) < stableStringify(b) ? -1 : 1)
  out.equations.sort(byJson)
  out.initialEquations.sort(byJson)
  if (otherSections.length > 0) {
    out.otherSections = otherSections
  }
  const { element_list: _, element_sections: __, ...rest } = composition
  Object.assign(out, normalizeValue(rest, ctx))
  for (const key of Object.keys(out)) {
    if (isEmpty(out[key])) delete out[key]
  }
  return out
}

function classSpecifierOf (classDefinition) {
  const cs = classDefinition?.class_specifier
  return cs?.long_class_specifier ?? cs?.short_class_specifier ?? cs?.der_class_specifier
}

function classIdentifier (classDefinition) {
  return classSpecifierOf(classDefinition)?.identifier
}

function normalizeClassDefinition (classDefinition, ctx) {
  return normalizeValue(classDefinition, { ...ctx, nameIsType: true })
}

/**
 * Records the classes defined in a source, with their qualified names, so
 * that a reference to one of them is qualified with its path.
 */
function collectLocalClasses (classDefinition, prefix, map) {
  const ident = classIdentifier(classDefinition)
  if (ident === undefined) {
    return
  }
  const qualified = prefix ? `${prefix}.${ident}` : ident
  if (!map.has(ident)) {
    map.set(ident, qualified)
  }
  const composition = classSpecifierOf(classDefinition)?.composition
  const elements = [
    ...(composition?.element_list || []),
    ...(composition?.element_sections || []).flatMap((s) => s.public_element_list || s.protected_element_list || [])
  ]
  for (const element of elements) {
    if (element?.class_definition) {
      collectLocalClasses(element.class_definition, qualified, map)
    }
  }
}

// ---------------------------------------------------------------------------
// What CXF does not record
// ---------------------------------------------------------------------------

/** The element modification of an annotation or modification argument, if it has a name. */
function namedModification (arg) {
  const em = arg?.element_modification_or_replaceable?.element_modification
  return isPlainObject(em) && typeof em.name === 'string' ? em : null
}

/** A modification argument `name = text`, as the parser writes it. */
function argument (name, text) {
  return {
    element_modification_or_replaceable: {
      element_modification: { name, modification: { equal: true, expression: { simple_expression: text } } }
    }
  }
}

/** The text of the value of a modification argument, or undefined. */
function argumentValue (em) {
  const expression = em?.modification?.expression
  if (!isPlainObject(expression)) {
    return undefined
  }
  return typeof expression.simple_expression === 'string' ? expression.simple_expression.trim() : canonicalExpression(expression)
}

/**
 * Removes from an annotation (an array of arguments) what CXF does not
 * record. `where` is 'class' or 'component'. Returns the annotation that is
 * left, and the generatePointlist flags taken out of it if the loss
 * propagatedPointlists is ignored: `{ own, propagated: [[instance, flag]] }`.
 */
function forgetAnnotationLosses (annotation, where, losses) {
  const flags = { own: [], propagated: [] }
  const kept = []
  for (const entry of (Array.isArray(annotation) ? annotation : [])) {
    const em = namedModification(entry)
    const name = em?.name
    if (losses.has('unrecordedAnnotations') && UNRECORDED_ANNOTATIONS.includes(name)) continue
    if (losses.has('componentDocumentation') && where === 'component' && name === 'Documentation') continue
    if (name !== '__cdl' || !Array.isArray(em.modification?.class_modification)) {
      kept.push(entry)
      continue
    }
    const args = []
    for (const arg of em.modification.class_modification) {
      const argEm = namedModification(arg)
      if (losses.has('cdlEntries') && !RECORDED_CDL_ENTRIES[where].includes(argEm?.name)) continue
      if (losses.has('propagatedPointlists') && where === 'class' && argEm?.name === 'propagate') {
        const entries = (argEm.modification?.class_modification || []).map(namedModification).filter((e) => e !== null)
        const instance = argumentValue(entries.find((e) => e.name === 'instance'))
        const flag = argumentValue(entries.find((e) => e.name === 'generatePointlist'))
        if (instance !== undefined && flag !== undefined) {
          flags.propagated.push([instance.replace(/^"|"$/g, ''), flag])
        }
        continue
      }
      if (losses.has('propagatedPointlists') && where === 'component' && argEm?.name === 'generatePointlist') {
        flags.own.push(argumentValue(argEm))
        continue
      }
      args.push(arg)
    }
    if (args.length > 0) {
      kept.push({
        ...entry,
        element_modification_or_replaceable: {
          ...entry.element_modification_or_replaceable,
          element_modification: { ...em, modification: { ...em.modification, class_modification: args } }
        }
      })
    }
  }
  return { annotation: kept, flags }
}

/** The text of a subscript of the parse tree, such as `:`, `2:3` or `n`. */
function subscriptText (subscript) {
  if (subscript?.colon_op) {
    return ':'
  }
  const expression = subscript?.expression
  return typeof expression?.simple_expression === 'string' ? expression.simple_expression : canonicalExpression(expression)
}

/**
 * The components declared in a list of elements, with what
 * lib/connectReference.js needs to expand a connection: the declared
 * dimensions, and the binding of an Integer constant or final parameter. As
 * getDeclaredDimensions and getIntegerBinding of that module read them from
 * the objects of the export.
 */
function sizedInstances (elements) {
  const instances = {}
  for (const element of elements) {
    const clause = element.component_clause
    if (!isPlainObject(clause)) continue
    const prefix = clause.type_prefix ?? ''
    const isFixed = /\bconstant\b/.test(prefix) || (/\bparameter\b/.test(prefix) && element.final === true)
    for (const component of (clause.component_list || [])) {
      const declaration = component?.declaration ?? {}
      const modification = declaration.modification
      const binding = modification?.equal === true ? modification.expression?.simple_expression : undefined
      let dimensions = []
      if (Array.isArray(declaration.array_subscripts) && declaration.array_subscripts.length > 0) {
        dimensions = declaration.array_subscripts.map(subscriptText)
      } else if (Array.isArray(clause.array_subscripts)) {
        dimensions = clause.array_subscripts.map((s) => s?.expression?.simple_expression ?? ':')
      }
      instances[declaration.identifier] = {
        dimensions,
        integerBinding: clause.type_specifier === 'Integer' && isFixed && typeof binding === 'string' ? binding : null
      }
    }
  }
  return instances
}

/** The text of a component reference of the parse tree, such as `con[1,:].y`. */
function referenceText (parts) {
  return (Array.isArray(parts) ? parts : []).map((p) => (p.dot_op ? '.' : '') + (p.identifier ?? '') +
    (Array.isArray(p.array_subscripts) ? `[${p.array_subscripts.map(subscriptText).join(',')}]` : '')).join('')
}

/** The parts of the parse tree of a reference of lib/connectReference.js. */
function referenceParts (reference) {
  return cr.splitComponentReference(cr.formatReference(reference)).flatMap((text, i) => {
    const { head, subscripts } = cr.splitTrailingSubscripts(text)
    const part = { dot_op: false, identifier: head.trim() }
    if (subscripts !== null) {
      part.array_subscripts = cr.splitTopLevel(subscripts, ',').map((s) =>
        s.trim() === ':' ? { colon_op: true } : { expression: { simple_expression: s.trim() } })
    }
    return i === 0 ? [part] : [{ dot_op: true }, part]
  })
}

/**
 * The connect clauses that an equation stands for, one per pair of array
 * elements, as the export writes them to CXF (see CXF_LOSSES.arrayConnections).
 * A component that is not declared in the class is inherited, and is taken
 * as a scalar, as the export does. An equation that is not a connect clause,
 * or that cannot be read, is kept as it is.
 */
function expandConnection (equation, instances) {
  const cc = equation?.connect_clause
  if (!isPlainObject(cc)) {
    return [equation]
  }
  const from = referenceText(cc.from)
  const to = referenceText(cc.to)
  const known = { ...instances }
  for (const text of [from, to]) {
    const name = text.split(/[.[]/)[0].trim()
    if (!(name in known)) known[name] = { dimensions: [], integerBinding: null }
  }
  // The export warns of a connection that it keeps as written; here, that
  // connection is simply compared as written.
  const warn = logger.warn
  logger.warn = () => {}
  try {
    return cr.getConnectionPairs(from, to, known).map(([f, t]) =>
      ({ ...equation, connect_clause: { ...cc, from: referenceParts(f), to: referenceParts(t) } }))
  } catch (err) {
    return [equation]
  } finally {
    logger.warn = warn
  }
}

/** Adds to a component the attributes of its Modelica SI type that it does not set itself, see CXF_LOSSES.siTypes. */
function addSiAttributes (component, type) {
  if (!isPlainObject(component.declaration)) return
  const { qudtUnit, qudtQuantityKind, displayUnit } = qudt.convertToQudt({ typeName: type })
  const attributes = {
    unit: qudtUnit?.uri ? qudt.qudtToUnit(qudtUnit.uri) : null,
    quantity: qudtQuantityKind ? qudt.qudtToQuantity(qudtQuantityKind, { isDelta: qudt.isDeltaQuantity(type) }) : null,
    displayUnit
  }
  const modification = component.declaration.modification ?? {}
  const args = [].concat(modification.class_modification ?? [])
  const names = args.map((arg) => arg?.element_modification_or_replaceable?.element_modification?.name)
  for (const [name, text] of Object.entries(attributes)) {
    if (text && !names.includes(name)) args.push(argument(name, `"${text}"`))
  }
  if (args.length > 0) component.declaration.modification = { ...modification, class_modification: args }
}

/**
 * Returns a copy of a class definition without what CXF does not record,
 * for the losses that are ignored (see CXF_LOSSES). The losses that the
 * normalization handles itself (finalOnAttributes, finalOnDeclarations,
 * siTypes, quantityKinds) are left to it.
 */
function forgetCxfLosses (classDefinition, losses) {
  const cd = JSON.parse(JSON.stringify(classDefinition))
  const enumeration = cd?.class_specifier?.short_class_specifier?.value
  if (losses.has('enumerationDocumentation') && enumeration?.enum_list !== undefined && isPlainObject(enumeration.description)) {
    delete enumeration.description.annotation
  }
  const ls = cd?.class_specifier?.long_class_specifier
  if (!isPlainObject(ls)) {
    return cd
  }
  if (losses.has('classDescriptions')) {
    delete ls.description_string
  }
  const composition = ls.composition
  if (!isPlainObject(composition)) {
    return cd
  }
  // generatePointlist flags by instance, if propagatedPointlists is ignored.
  const pointlists = new Map()
  const addFlag = (instance, flag) => {
    if (!pointlists.has(instance)) pointlists.set(instance, new Set())
    pointlists.get(instance).add(flag)
  }
  const elements = [
    ...(composition.element_list || []),
    ...(composition.element_sections || []).flatMap((s) => s.public_element_list || s.protected_element_list || [])
  ]
  for (const element of elements) {
    if (losses.has('constrainedComments') && element.constraining_clause !== undefined) {
      delete element.description
    }
    if (isPlainObject(element.class_definition)) {
      element.class_definition = forgetCxfLosses(element.class_definition, losses)
    }
    if (losses.has('siTypes') && SI_TYPE.test(element.component_clause?.type_specifier)) {
      (element.component_clause.component_list || []).forEach((component) => addSiAttributes(component, element.component_clause.type_specifier))
    }
    for (const component of (element.component_clause?.component_list || [])) {
      const description = component.description
      if (!isPlainObject(description) || description.annotation === undefined) continue
      const { annotation, flags } = forgetAnnotationLosses(description.annotation, 'component', losses)
      flags.own.forEach((flag) => addFlag(component.declaration?.identifier, flag))
      if (annotation.length > 0) {
        description.annotation = annotation
      } else {
        delete description.annotation
      }
    }
  }
  if (losses.has('connectionComments')) {
    for (const section of (composition.element_sections || [])) {
      for (const equation of (section.equation_section?.equation || [])) {
        if (equation.connect_clause !== undefined) {
          delete equation.description
        }
      }
    }
  }
  if (losses.has('arrayConnections')) {
    const instances = sizedInstances(elements)
    for (const section of (composition.element_sections || [])) {
      if (Array.isArray(section.equation_section?.equation)) {
        section.equation_section.equation = section.equation_section.equation.flatMap((e) => expandConnection(e, instances))
      }
    }
  }
  if (composition.annotation !== undefined) {
    const { annotation, flags } = forgetAnnotationLosses(composition.annotation, 'class', losses)
    flags.propagated.forEach(([instance, flag]) => addFlag(instance, flag))
    composition.annotation = annotation
  }
  if (pointlists.size > 0) {
    // One synthetic annotation entry per instance, with its flags as a set.
    composition.annotation = [...(composition.annotation || []),
      ...[...pointlists].map(([instance, set]) => argument(`generatePointlist of ${instance}`, `{${[...set].sort().join(', ')}}`))]
  }
  if (Array.isArray(composition.annotation) && composition.annotation.length === 0) {
    delete composition.annotation
  }
  return cd
}

/**
 * Canonical form of the simplified json representation of a source.
 *
 * @param {object} json - simplified json, as returned by parseModelica()
 * @param {object} [profile=PROFILES.behavior] - comparison profile; options
 *   missing from it are taken from PROFILES.behavior. It may also have a
 *   `classExists(qualifiedName)` function, see qualifyTypeName().
 * @returns {object} canonical form
 */
function normalize (json, profile = PROFILES.behavior) {
  const options = { ...PROFILES.behavior, ...profile }
  const unknownLosses = options.cxfLosses.filter((loss) => CXF_LOSSES[loss] === undefined)
  if (unknownLosses.length > 0) {
    throw new Error(`Unknown CXF loss ${unknownLosses.join(', ')}, expected one of: ${Object.keys(CXF_LOSSES).join(', ')}`)
  }
  const within = json.within || ''
  const losses = new Set(options.cxfLosses)
  const classDefinitions = (json.stored_class_definitions || []).map((cd) => forgetCxfLosses(cd, losses))
  const localClasses = new Map()
  for (const cd of classDefinitions) {
    collectLocalClasses(cd, within, localClasses)
  }
  const ctx = { options, within, localClasses, nameIsType: false }
  const out = { within, classes: {} }
  for (const cd of classDefinitions) {
    const ident = classIdentifier(cd) ?? stableStringify(cd)
    out.classes[ident] = normalizeClassDefinition(cd, ctx)
  }
  for (const [key, value] of Object.entries(json)) {
    if (key === 'within' || key === 'stored_class_definitions' || options.metadataKeys.includes(key)) {
      continue
    }
    const normalized = normalizeValue(value, ctx)
    if (!isEmpty(normalized)) {
      out[key] = normalized
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

/**
 * Lists the differences between two canonical forms.
 *
 * @returns {Array<{path: string, expected: *, actual: *}>} one entry per
 *   differing leaf; `expected` is the value in `a`, `actual` the one in `b`,
 *   and a value missing on one side is `undefined`.
 */
function diff (a, b, pathPrefix = '') {
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
    return keys.flatMap((k) => diff(a[k], b[k], pathPrefix ? `${pathPrefix}/${k}` : k))
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return [{ path: pathPrefix, expected: a, actual: b }]
    }
    return a.flatMap((v, i) => diff(v, b[i], `${pathPrefix}[${i}]`))
  }
  return stableStringify(a) === stableStringify(b) ? [] : [{ path: pathPrefix, expected: a, actual: b }]
}

function brief (value, max = 200) {
  if (value === undefined) {
    return '(missing)'
  }
  const s = stableStringify(value)
  return s.length > max ? s.slice(0, max) + '...' : s
}

/**
 * Formats differences for a test failure message.
 *
 * @param {Array} diffs - as returned by diff()
 * @param {object} [options]
 * @param {Array<string>} [options.labels] - names of the two sides
 * @param {number} [options.max=25] - number of differences to show
 */
function formatDiffs (diffs, { labels = ['original', 'round trip'], max = 25 } = {}) {
  const width = Math.max(...labels.map((l) => l.length))
  const lines = diffs.slice(0, max).map((d) =>
    `  at ${d.path || '(root)'}\n` +
    `    ${labels[0].padEnd(width)}: ${brief(d.expected)}\n` +
    `    ${labels[1].padEnd(width)}: ${brief(d.actual)}`)
  if (diffs.length > max) {
    lines.push(`  ... and ${diffs.length - max} more differences`)
  }
  return `${diffs.length} difference(s):\n` + lines.join('\n')
}

/**
 * Compares two Modelica sources.
 *
 * @param {string} expectedText - the original source
 * @param {string} actualText - the source to check against it
 * @param {object} [profile=PROFILES.behavior] - comparison profile
 * @returns {{equivalent: boolean, diffs: Array, expected: object, actual: object}}
 *   the result, with the two canonical forms
 */
function compareModelica (expectedText, actualText, profile = PROFILES.behavior) {
  const expected = normalize(parseModelica(expectedText), profile)
  const actual = normalize(parseModelica(actualText), profile)
  const diffs = diff(expected, actual)
  return { equivalent: diffs.length === 0, diffs, expected, actual }
}

module.exports = {
  ANNOTATION_CATEGORIES,
  CXF_LOSSES,
  PROFILES,
  annotationsIn,
  classExistsBelow,
  canonicalExpressionText,
  compareModelica,
  diff,
  formatDiffs,
  normalize,
  parseModelica,
  qualifyTypeName,
  stableStringify
}
