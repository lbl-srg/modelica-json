'use strict'

// Reading the component references of connect statements, such as 'con[1, :].y', and expanding
// those that denote several array elements into one connection per element.

const logger = require('winston') // This retrieves the default logger which is configured in app.js

// A connect statement is written as one connection per array element, such as 'con[1:2].y' to 'y'
// as 'con[1].y' to 'y[1]' and 'con[2].y' to 'y[2]'. If a side denotes more elements than this, the
// connection is instead written as in the source, 'con[1:20000].y' to 'y', with a warning.
const MAX_EXPANDED_ELEMENTS = 10000

/**
 * A component reference of a connect statement, such as 'con[1, 2].y'.
 *
 * @typedef {Object} Reference
 * @property {string} instance name of the instance of the class, such as 'con'
 * @property {Array<number|string>|null} instanceSubscripts subscripts of the instance: an index
 *     once evaluated, the text as written otherwise; null if the instance has none
 * @property {string} port the rest of the reference, such as 'y', or '' for a connector of the class
 * @property {Array<number|string>|null} portSubscripts subscripts at the end of the port, or null
 */

/**
 * What this module needs to know of an instance of the class.
 *
 * @typedef {Object} SizedInstance
 * @property {string[]} dimensions declared dimensions, see getDeclaredDimensions
 * @property {string|null} integerBinding binding of an Integer constant or final parameter,
 *     see getIntegerBinding
 */

/**
 * Walk a text and give each character its nesting depth in brackets, braces and parentheses.
 * A bracket has the depth of the text around it. The characters of a quoted identifier, such as
 * 'a.b', are marked as quoted, as their dots and brackets belong to the name.
 *
 * @param {string} text text to walk
 * @param {function(string, number, number, boolean)} visit called with each character, its index,
 *     its depth and whether it is quoted
 * @returns {string|null} the first error in the brackets or quotes, or null
 */
function scanNesting (text, visit) {
  const open = []
  let quoted = false
  let error = null
  for (let i = 0; i < text.length; i++) {
    const character = text[i]
    if (quoted) {
      visit(character, i, open.length, true)
      if (character === '\\' && i + 1 < text.length) {
        i++
        visit(text[i], i, open.length, true)
      } else if (character === "'") {
        quoted = false
      }
    } else if (character === "'") {
      quoted = true
      visit(character, i, open.length, true)
    } else if ('[{('.includes(character)) {
      visit(character, i, open.length, false)
      open.push({ '[': ']', '{': '}', '(': ')' }[character])
    } else if (']})'.includes(character)) {
      const expected = open.pop()
      if (expected !== character && error === null) {
        error = expected === undefined ? `unexpected '${character}'` : `'${character}' where '${expected}' is expected`
      }
      visit(character, i, open.length, false)
    } else {
      visit(character, i, open.length, false)
    }
  }
  if (error === null && quoted) {
    error = 'unterminated quoted identifier'
  }
  if (error === null && open.length > 0) {
    error = `missing '${open[open.length - 1]}'`
  }
  return error
}

/**
 * Split a text at a separator that is not nested in brackets, braces or parentheses, or quoted.
 *
 * @param {string} text text to split
 * @param {string} separator one character
 * @returns {string[]} the parts, as written
 */
function splitTopLevel (text, separator) {
  const cuts = []
  scanNesting(text, (character, i, depth, quoted) => {
    if (character === separator && depth === 0 && !quoted) {
      cuts.push(i)
    }
  })
  return cuts.concat(text.length).map((end, k) => text.slice(k === 0 ? 0 : cuts[k - 1] + 1, end))
}

/**
 * Split a component reference such as 'con[idx[1]].y' at its dots, but not at dots in subscripts or
 * quoted identifiers. Blanks around each part are removed.
 *
 * @param {string} text component reference
 * @returns {string[]} its parts
 * @throws {Error} if the reference is empty, a part is empty, or its brackets or quotes do not match
 */
function splitComponentReference (text) {
  const error = scanNesting(text, () => {})
  if (error !== null) {
    throw new Error(`Invalid component reference ${text}: ${error}.`)
  }
  const parts = splitTopLevel(text, '.').map(part => part.trim())
  if (parts.includes('')) {
    throw new Error(`Invalid component reference '${text}': a name is empty.`)
  }
  return parts
}

/**
 * Remove the subscripts of a component reference, such as 'con[idx[1]].y' to 'con.y'.
 *
 * @param {string} text component reference
 * @returns {string} the reference without subscripts
 */
function stripSubscripts (text) {
  let result = ''
  scanNesting(text, (character, i, depth, quoted) => {
    if (depth === 0 && (quoted || !'[]'.includes(character))) {
      result += character
    }
  })
  return result
}

/**
 * Split the subscripts at the end of a reference from it, such as 'u[1, :]' into 'u' and '1, :'.
 *
 * @param {string} text component reference
 * @returns {{head: string, subscripts: string|null}} the reference without its last subscripts,
 *     and the text of those subscripts, or null if it does not end with subscripts
 */
function splitTrailingSubscripts (text) {
  let start = null
  let end = null
  scanNesting(text, (character, i, depth, quoted) => {
    if (depth === 0 && !quoted && character === '[') {
      start = i
    } else if (depth === 0 && !quoted && character === ']') {
      end = i
    }
  })
  if (start === null || end !== text.length - 1) {
    return { head: text, subscripts: null }
  }
  return { head: text.slice(0, start), subscripts: text.slice(start + 1, -1) }
}

/**
 * Parse a component reference of a connect statement, such as 'con[1, :].y' or 'sum.u[:]'.
 * The instance is the longest leading part that names an instance of the class.
 *
 * @param {string} text component reference
 * @param {Object<string, SizedInstance>} instances instances of the class
 * @returns {Reference} the reference, with its subscripts as written
 * @throws {Error} if the reference is not valid or names no instance of the class
 */
function parseReference (text, instances) {
  const parts = splitComponentReference(text)
  for (let i = parts.length; i > 0; i--) {
    const instance = parts.slice(0, i).map(part => stripSubscripts(part).trim()).join('.')
    if (instance in instances) {
      const instancePart = splitTrailingSubscripts(parts[i - 1])
      const portPart = splitTrailingSubscripts(parts.slice(i).join('.'))
      return {
        instance,
        instanceSubscripts: instancePart.subscripts === null ? null : splitTopLevel(instancePart.subscripts, ','),
        port: portPart.head.trim(),
        portSubscripts: portPart.subscripts === null ? null : splitTopLevel(portPart.subscripts, ',')
      }
    }
  }
  throw new Error(`Cannot find instance ${text}. Please check your code and instance names used in connect statements.`)
}

/**
 * Write subscripts, such as [1, ' :'] as '[1,:]'. Blanks are removed.
 *
 * @param {Array<number|string>|null} subscripts the subscripts, or null for none
 * @returns {string} the subscripts with their brackets, or ''
 */
function formatSubscripts (subscripts) {
  return subscripts === null ? '' : `[${subscripts.map(subscript => String(subscript).replace(/\s+/g, '')).join(',')}]`
}

/**
 * Write a reference, such as 'con[1,2].y'.
 *
 * @param {Reference} reference the reference
 * @returns {string} its text
 */
function formatReference (reference) {
  const head = reference.instance + formatSubscripts(reference.instanceSubscripts)
  return reference.port === '' ? head : `${head}.${reference.port}${formatSubscripts(reference.portSubscripts)}`
}

/**
 * Whether a reference denotes one element of an instance array, such as 'con[1,2]' or 'con[1,2].y'.
 *
 * @param {Reference} reference the reference
 * @returns {boolean} true if the instance has subscripts and all of them are indices
 */
function isArrayElement (reference) {
  return reference.instanceSubscripts !== null && reference.instanceSubscripts.every(Number.isInteger)
}

/**
 * Get the declared dimensions of an instance, such as ['2', 'n'] for 'con[2, n]'.
 * A component declared with a type-level array, such as 'RealInput[3] u', uses those dimensions.
 *
 * @param {Object} instanceDict instance from the objects extractor
 * @returns {string[]} dimension expressions, empty for a scalar
 */
function getDeclaredDimensions (instanceDict) {
  const arraySubscripts = instanceDict.arraySubscripts
  if (typeof arraySubscripts === 'string' && arraySubscripts.startsWith('[') && arraySubscripts.endsWith(']')) {
    return splitTopLevel(arraySubscripts.slice(1, -1), ',').map(dimension => dimension.trim())
  }
  if (Array.isArray(instanceDict.array_subscripts)) {
    return instanceDict.array_subscripts.map(subscript => subscript?.expression?.simple_expression ?? ':')
  }
  return []
}

/**
 * Get the binding of an Integer constant or final parameter, such as '3' for
 * 'final parameter Integer n=3'. A parameter that is not final can be changed where the class is
 * used, so its default value does not fix the size of an array, and it is not evaluated.
 *
 * @param {Object} instanceDict instance from the objects extractor
 * @returns {string|null} the bound expression, or null
 */
function getIntegerBinding (instanceDict) {
  const prefix = instanceDict.type_prefix ?? ''
  const isFixed = /\bconstant\b/.test(prefix) || (/\bparameter\b/.test(prefix) && instanceDict.final === true)
  if (instanceDict.type_specifier !== 'Integer' || !isFixed) {
    return null
  }
  const modification = instanceDict.single_component_list?.declaration?.modification
  const expression = modification?.equal === true ? modification.expression?.simple_expression : undefined
  return typeof expression === 'string' ? expression : null
}

/**
 * Evaluate an integer expression of a subscript or dimension: literals, and Integer constants
 * and final parameters of the class, combined with '+', '-' and '*'.
 *
 * @param {string|number} text the expression
 * @param {Object<string, SizedInstance>} instances instances of the class
 * @param {number} [depth=0] depth of the bindings followed so far, to stop on a cycle
 * @returns {number|null} the value, or null if it cannot be evaluated here
 */
function evaluateInteger (text, instances, depth = 0) {
  const expression = String(text).replace(/\s+/g, '')
  const operand = '(\\d+|[A-Za-z_]\\w*)'
  if (depth > 10 || !new RegExp(`^[-+]?${operand}([-+*]${operand})*$`).test(expression)) {
    return null
  }
  let total = 0
  for (const [, sign, term] of expression.matchAll(/([-+]?)([^-+]+)/g)) {
    let product = 1
    for (const factor of term.split('*')) {
      let value = null
      if (/^\d+$/.test(factor)) {
        value = Number(factor)
      } else if (factor in instances && typeof instances[factor].integerBinding === 'string') {
        value = evaluateInteger(instances[factor].integerBinding, instances, depth + 1)
      }
      if (value === null) {
        return null
      }
      product *= value
    }
    total += sign === '-' ? -product : product
  }
  return Number.isSafeInteger(total) ? total : null
}

/**
 * Resolve one subscript against the dimension it indexes, if that dimension is known.
 * A scalar subscript gives one index; ':', a range 'a:b' or 'a:step:b' and a vector '{a, b}' give
 * several, and are 'varying'. 'end' stands for the size of the dimension.
 *
 * @param {string} subscript the subscript as written
 * @param {string|undefined} dimension the declared size of the dimension, if known
 * @param {Object<string, SizedInstance>} instances instances of the class
 * @returns {{indices: number[]|null, count: number|undefined, varying: boolean}|null} null if an
 *     index cannot be evaluated or lies outside the dimension; if there are more indices than
 *     MAX_EXPANDED_ELEMENTS, indices is null and count is their number
 */
function resolveSubscript (subscript, dimension, instances) {
  const text = subscript.trim()
  const size = dimension === undefined ? null : evaluateInteger(dimension, instances)
  const value = expression => {
    if (/\bend\b/.test(expression)) {
      return size === null ? null : evaluateInteger(expression.replace(/\bend\b/g, String(size)), instances)
    }
    return evaluateInteger(expression, instances)
  }
  let result = null
  if (text === ':') {
    if (size !== null && size >= 0) {
      result = size <= MAX_EXPANDED_ELEMENTS ? { indices: Array.from({ length: size }, (_, i) => i + 1), varying: true } : { indices: null, count: size, varying: true }
    }
  } else if (text.startsWith('{') && text.endsWith('}')) {
    const indices = splitTopLevel(text.slice(1, -1), ',').map(value)
    result = indices.includes(null) ? null : { indices, varying: true }
  } else if (splitTopLevel(text, ':').length > 1) {
    const range = splitTopLevel(text, ':')
    const [first, step, last] = range.length === 2 ? [value(range[0]), 1, value(range[1])] : range.length === 3 ? range.map(value) : [null, null, null]
    if (first !== null && step !== null && last !== null && step !== 0) {
      const count = Math.max(0, Math.floor((last - first) / step) + 1)
      if (count <= MAX_EXPANDED_ELEMENTS) {
        result = { indices: Array.from({ length: count }, (_, i) => first + i * step), varying: true }
      } else if ([first, first + (count - 1) * step].every(index => index >= 1 && (size === null || index <= size))) {
        result = { indices: null, count, varying: true }
      }
    }
  } else {
    const index = value(text)
    result = index === null ? null : { indices: [index], varying: false }
  }
  if (result !== null && result.indices !== null && result.indices.some(index => index < 1 || (size !== null && index > size))) {
    return null
  }
  return result
}

/**
 * Expand a reference of a connect statement into the array elements it denotes.
 *
 * The subscripts of the instance are evaluated. Missing trailing subscripts, and a port of an
 * instance array without subscripts such as 'gai.y', stand for ':'. Each element keeps its
 * position along the varying dimensions, so that 'con[2:3]' pairs with positions 1 and 2 of the
 * other side. The subscripts of a port are kept as slots: a ':' is filled with the position, a
 * range or vector with its value at that position, as the size of a port is not known here.
 *
 * @param {Reference} reference the reference, as parsed
 * @param {Object<string, SizedInstance>} instances instances of the class
 * @returns {Object} elements with their positions, whether the reference denotes several
 *     elements, its port slots, and why it must be written as in the source (with a warning), if it must
 */
function expandReference (reference, instances) {
  const dimensions = instances[reference.instance].dimensions ?? []
  const implicit = reference.instanceSubscripts === null && reference.port !== '' && dimensions.length > 0
  let instanceSubscripts = reference.instanceSubscripts
  if (implicit) {
    instanceSubscripts = dimensions.map(() => ':')
  } else if (instanceSubscripts !== null && instanceSubscripts.length < dimensions.length) {
    instanceSubscripts = instanceSubscripts.concat(dimensions.slice(instanceSubscripts.length).map(() => ':'))
  }
  const portSlots = reference.portSubscripts?.map(subscript => {
    if (subscript.trim() === ':') {
      return { kind: 'slot', text: ':' }
    }
    const value = resolveSubscript(subscript, undefined, instances)
    if (value === null) {
      return { kind: 'fixed', text: subscript, unresolved: true }
    }
    return value.varying ? { kind: 'values', values: value.indices, text: subscript } : { kind: 'fixed', text: String(value.indices[0]) }
  }) ?? null
  const writtenAsIs = (reason, wholeArray = false) => ({
    elements: [{ reference, positions: [] }],
    varying: false,
    portSlots,
    reference,
    dimensions,
    reason,
    wholeArray
  })

  const resolved = (instanceSubscripts ?? []).map((subscript, i) => resolveSubscript(subscript, dimensions[i], instances))
  if (resolved.includes(null)) {
    // A whole array whose size cannot be evaluated stays one reference.
    return implicit ? writtenAsIs(null, true) : writtenAsIs('its subscripts or array sizes cannot be evaluated')
  }
  const count = resolved.reduce((product, subscript) => product * (subscript.indices?.length ?? subscript.count), 1)
  const varying = resolved.some(subscript => subscript.varying)
  if (varying && (count === 0 || count > MAX_EXPANDED_ELEMENTS)) {
    return writtenAsIs(`it has ${count} elements`)
  }
  let combinations = [{ values: [], positions: [] }]
  resolved.forEach(subscript => {
    combinations = combinations.flatMap(combination => subscript.indices.map((index, k) => ({
      values: combination.values.concat(index),
      positions: subscript.varying ? combination.positions.concat(k + 1) : combination.positions
    })))
  })
  const portSubscripts = portSlots === null ? null : portSlots.map(slot => slot.text)
  return {
    elements: combinations.map(({ values, positions }) => ({
      reference: {
        instance: reference.instance,
        instanceSubscripts: instanceSubscripts === null ? null : values,
        port: reference.port,
        portSubscripts
      },
      positions
    })),
    varying,
    portSlots,
    reference,
    dimensions,
    reason: (portSlots ?? []).some(slot => slot.unresolved) ? 'the subscripts of its port cannot be evaluated' : null,
    wholeArray: false
  }
}

/**
 * Index a reference that denotes one element by the positions of an element of the other side:
 * they fill its port slots in turn, or are added to the subscripts at its end, such as 'y' to
 * 'y[2]', 'y[1]' to 'y[1,2]' or 'sum.u' to 'sum.u[2]'.
 *
 * @param {Object} side the expanded reference, see expandReference
 * @param {number[]} positions positions of the element of the other side
 * @returns {Reference|null} the indexed reference, or null if the slots do not match the positions
 */
function addPositions (side, positions) {
  const reference = side.elements[0].reference
  const slots = side.portSlots ?? []
  if (slots.some(slot => slot.kind !== 'fixed')) {
    let k = 0
    const filled = slots.map(slot => {
      if (slot.kind === 'fixed') {
        return slot.text
      }
      const position = positions[k++]
      if (position === undefined || (slot.kind === 'values' && position > slot.values.length)) {
        return null
      }
      return slot.kind === 'slot' ? position : slot.values[position - 1]
    })
    if (filled.includes(null) || k !== positions.length) {
      return null
    }
    return { ...reference, portSubscripts: filled }
  }
  if (reference.port !== '') {
    return { ...reference, portSubscripts: (reference.portSubscripts ?? []).concat(positions) }
  }
  return { ...reference, instanceSubscripts: (reference.instanceSubscripts ?? []).concat(positions) }
}

/**
 * A reference as it is written, with the subscripts that are integer literals read as indices,
 * so that 'con[1,2].y' is an element of 'con' even when its connection is not understood.
 *
 * @param {Reference} reference the reference, as parsed
 * @returns {Reference} the reference to write
 */
function asWrittenReference (reference) {
  const read = subscripts => subscripts === null ? null : subscripts.map(subscript => /^\s*\d+\s*$/.test(subscript) ? Number(subscript) : subscript)
  return { ...reference, instanceSubscripts: read(reference.instanceSubscripts) }
}

/**
 * Pair the elements of the two sides of a connect statement.
 * If one side denotes several elements, the other side is indexed by their positions:
 * 'con[2:3].y' to 'y' gives 'con[2].y' to 'y[1]' and 'con[3].y' to 'y[2]'. A connection that
 * cannot be expanded, or whose sides do not match, is written as in the source, with a warning.
 *
 * @param {string} from first component reference of the connect statement
 * @param {string} to second component reference of the connect statement
 * @param {Object<string, SizedInstance>} instances instances of the class
 * @returns {Array<[Reference, Reference]>} pairs of references
 * @throws {Error} if a reference is not valid or names no instance of the class
 */
function getConnectionPairs (from, to, instances, warn = message => logger.warn(message)) {
  const fromReference = parseReference(from, instances)
  const toReference = parseReference(to, instances)
  const asWritten = (reason) => {
    warn(`The connection from ${from} to ${to} is written as in the source, without one connection per array element, as ${reason}.`)
    return [[asWrittenReference(fromReference), asWrittenReference(toReference)]]
  }
  // A whole array connector facing a port slot, such as 'u' to 'sum.u[:]', is expanded.
  const expandWhole = side => {
    const reference = side.reference
    return (reference.port === '' && reference.instanceSubscripts === null && side.dimensions.length > 0)
      ? expandReference({ ...reference, instanceSubscripts: side.dimensions.map(() => ':') }, instances)
      : side
  }
  const hasSlots = side => (side.portSlots ?? []).some(slot => slot.kind !== 'fixed')
  let fromSide = expandReference(fromReference, instances)
  let toSide = expandReference(toReference, instances)
  if (!fromSide.varying && !toSide.varying) {
    if (hasSlots(toSide) && !hasSlots(fromSide)) {
      fromSide = expandWhole(fromSide)
    } else if (hasSlots(fromSide) && !hasSlots(toSide)) {
      toSide = expandWhole(toSide)
    }
  }
  const reason = fromSide.reason ?? toSide.reason
  if (reason !== null) {
    return asWritten(reason)
  }
  let pairs
  if (!fromSide.varying && !toSide.varying) {
    pairs = [[fromSide.elements[0].reference, toSide.elements[0].reference]]
  } else if (fromSide.varying && toSide.varying) {
    if (fromSide.elements.length !== toSide.elements.length) {
      return asWritten(`its sides have ${fromSide.elements.length} and ${toSide.elements.length} elements`)
    }
    pairs = fromSide.elements.map((element, i) => [element.reference, toSide.elements[i].reference])
  } else {
    const [many, one] = fromSide.varying ? [fromSide, toSide] : [toSide, fromSide]
    if (one.wholeArray) {
      return asWritten(`the size of the array ${one.reference.instance} cannot be evaluated`)
    }
    // An array connector on the other side must have as many elements, in as many dimensions.
    if (one.reference.port === '' && one.reference.instanceSubscripts === null) {
      const sizes = one.dimensions.map(dimension => evaluateInteger(dimension, instances))
      const size = sizes.includes(null) ? null : sizes.reduce((product, value) => product * value, 1)
      if (one.dimensions.length !== many.elements[0].positions.length || (size !== null && size !== many.elements.length)) {
        return asWritten(`${formatReference(one.reference)} does not match the ${many.elements.length} elements of the other side`)
      }
    }
    pairs = []
    for (const element of many.elements) {
      const indexed = addPositions(one, element.positions)
      if (indexed === null) {
        return asWritten('the subscripts of its sides do not match')
      }
      pairs.push(fromSide.varying ? [element.reference, indexed] : [indexed, element.reference])
    }
  }
  if (pairs.some(pair => pair.some(reference => /[:{]/.test(formatSubscripts(reference.portSubscripts))))) {
    warn(`The connection from ${from} to ${to} keeps slices of ports as they are written, as the sizes of the ports are not known.`)
  }
  return pairs
}

/** Identifies a connection by its connectors, whatever the white space in their subscripts. */
const connectionKey = (from, to) => `${from}\n${to}`.replace(/[^\S\n]+/g, '')

module.exports.connectionKey = connectionKey
module.exports.MAX_EXPANDED_ELEMENTS = MAX_EXPANDED_ELEMENTS
module.exports.scanNesting = scanNesting
module.exports.splitTopLevel = splitTopLevel
module.exports.splitComponentReference = splitComponentReference
module.exports.stripSubscripts = stripSubscripts
module.exports.splitTrailingSubscripts = splitTrailingSubscripts
module.exports.parseReference = parseReference
module.exports.formatSubscripts = formatSubscripts
module.exports.formatReference = formatReference
module.exports.isArrayElement = isArrayElement
module.exports.getDeclaredDimensions = getDeclaredDimensions
module.exports.getIntegerBinding = getIntegerBinding
module.exports.evaluateInteger = evaluateInteger
module.exports.resolveSubscript = resolveSubscript
module.exports.expandReference = expandReference
module.exports.addPositions = addPositions
module.exports.getConnectionPairs = getConnectionPairs
