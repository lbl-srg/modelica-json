'use strict'
/**
 * Reads the JSON-LD forms that other tools write, without a JSON-LD library,
 * so that the translator of CXF can stay synchronous and needs no dependency.
 *
 * 'flatten' writes any of them (expanded, compacted with terms, `@vocab` or
 * aliases, nodes embedded in other nodes, nested graphs, `@reverse`, `@list`,
 * `@set`, blank nodes) as a list of nodes with full IRIs that refer to each
 * other by id. What it can't read is an error, rather than lost.
 */

/** The values of a property, which JSON-LD writes without an array if there is only one. */
const asArray = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value])
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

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

/** Containers that only say how the values are written, and not what they mean. */
const PLAIN_CONTAINERS = new Set(['@set', '@list'])
const EMPTY_CONTEXT = { terms: new Map(), vocab: null, base: null }

/** The context `parent` with the entries of a local `@context`. A remote one is not read: 'validateCxf' rejects it. */
function readContext (local, parent = EMPTY_CONTEXT) {
  let context = parent
  for (const entry of Array.isArray(local) ? local : [local]) {
    if (entry === null) context = EMPTY_CONTEXT
    if (!isObject(entry)) continue
    context = { terms: new Map(context.terms), vocab: context.vocab, base: context.base }
    if ('@vocab' in entry) context.vocab = entry['@vocab']
    if ('@base' in entry) context.base = entry['@base']
    for (const [term, definition] of Object.entries(entry)) {
      if (term.startsWith('@')) continue
      if (definition === null) {
        context.terms.delete(term)
      } else if (typeof definition === 'string') {
        context.terms.set(term, { iri: definition })
      } else if (isObject(definition)) {
        const containers = asArray(definition['@container'])
        const unread = ['@nest', '@context'].find((k) => k in definition) ?? containers.find((c) => !PLAIN_CONTAINERS.has(c))
        context.terms.set(term, {
          iri: definition['@reverse'] ?? definition['@id'],
          type: definition['@type'],
          isReverse: '@reverse' in definition,
          isList: containers.includes('@list'),
          unread
        })
      }
    }
  }
  return context
}

/** The full IRI of a term, a compact IRI or a relative IRI, or the keyword that a term is an alias of. */
function expandIri (context, value, isVocab = true, trail = []) {
  if (value.startsWith('@') || value.startsWith('_:')) return value
  const definition = isVocab ? context.terms.get(value) : undefined
  if (definition !== undefined && !trail.includes(value) && definition.iri !== undefined && definition.iri !== value) {
    return expandIri(context, definition.iri, true, [...trail, value])
  }
  const colon = value.indexOf(':')
  if (colon >= 0) {
    const [prefix, suffix] = [value.slice(0, colon), value.slice(colon + 1)]
    const namespace = context.terms.get(prefix)?.iri
    if (suffix.startsWith('//') || namespace === undefined || trail.includes(prefix)) return value
    return expandIri(context, namespace, true, [...trail, prefix]) + suffix
  }
  if (isVocab) return typeof context.vocab === 'string' ? expandIri(context, context.vocab, false) + value : value
  if (typeof context.base === 'string' && context.base !== '') {
    try {
      return new URL(value, context.base).href
    } catch (err) {
      // A base such as `urn:site:`, to which no IRI is relative
      return context.base + value
    }
  }
  return value
}

/**
 * Flatten a JSON-LD document.
 *
 * @param {Object|Object[]} document
 * @param {function(string): boolean} isReference whether the values of a property, given by its full IRI, are nodes,
 *     so that a string is the id of a node also if the context doesn't say so
 * @returns {{nodes: Object[], prefixes: Object<string, string>, expandId: function(string): string, idKeys: string[]}}
 *     the nodes, in the order in which the document has them, with full IRIs; the prefixes of the document;
 *     a function that gives the full IRI of an id as the document writes it; and the names of the property `@id`
 * @throws {CxfError} for a feature of JSON-LD that is not read
 */
function flatten (document, isReference = () => false) {
  const nodes = []
  const byId = new Map()
  let blankNodes = 0
  const rootContext = isObject(document) ? readContext(document['@context']) : EMPTY_CONTEXT

  const getNode = (id) => {
    if (!byId.has(id)) {
      byId.set(id, { '@id': id })
      nodes.push(byId.get(id))
    }
    return byId.get(id)
  }
  const addValues = (node, property, values) => {
    if (values.length === 0) return
    const known = asArray(node[property])
    const texts = new Set(known.map((v) => JSON.stringify(v)))
    const all = known.concat(values.filter((v) => !texts.has(JSON.stringify(v))))
    node[property] = all.length === 1 ? all[0] : all
  }
  /** The entries of an object, with the full IRI or keyword of each key. */
  const entriesOf = (object, context) => Object.entries(object).map(([key, value]) => [expandIri(context, key), value, context.terms.get(key)])

  const readValue = (value, property, definition, context) => {
    if (value === null || value === undefined) return []
    if (Array.isArray(value)) {
      return definition?.isList ? readList(value, property, definition, context) : value.flatMap((v) => readValue(v, property, definition, context))
    }
    if (typeof value !== 'object') {
      const type = definition?.type
      if (typeof value === 'string' && (type === '@id' || type === '@vocab' || (type === undefined && isReference(property)))) {
        return [{ '@id': expandIri(context, value, type === '@vocab') }]
      }
      return [type === undefined || type.startsWith('@') ? value : { '@type': expandIri(context, type), '@value': value }]
    }
    const inner = '@context' in value ? readContext(value['@context'], context) : context
    const entries = new Map(entriesOf(value, inner).map(([key, v]) => [key, v]))
    if (entries.has('@value')) {
      const literal = entries.get('@value')
      const type = entries.get('@type')
      return literal === null ? [] : [typeof type === 'string' ? { '@type': expandIri(inner, type), '@value': literal } : literal]
    }
    if (entries.has('@list')) return readList(asArray(entries.get('@list')), property, definition, inner)
    if (entries.has('@set')) return readValue(asArray(entries.get('@set')), property, { ...definition, isList: false }, inner)
    return [{ '@id': readNode(value, context) }]
  }
  /** A list of nodes is the same as these nodes. A list of literals is a vector, whose order matters. */
  const readList = (items, property, definition, context) => {
    const values = items.flatMap((item) => (Array.isArray(item)
      ? readList(item, property, definition, context)
      : readValue(item, property, { ...definition, isList: false }, context)))
    return values.length > 0 && values.every((v) => isObject(v) && '@id' in v) ? values : [{ '@list': values }]
  }
  /** Adds a node, and those that are embedded in it, and returns its id. */
  const readNode = (object, parentContext) => {
    const context = '@context' in object ? readContext(object['@context'], parentContext) : parentContext
    const entries = entriesOf(object, context)
    const written = entries.find(([key]) => key === '@id')?.[1]
    const id = typeof written === 'string' && written !== '' ? expandIri(context, written, false) : `_:anonymous${++blankNodes}`
    // An object with only an id refers to a node.
    if (entries.every(([key]) => key === '@id' || key === '@context') && written !== undefined) return id
    const node = getNode(id)
    for (const [key, value, definition] of entries) {
      if (definition?.unread !== undefined) {
        throw new CxfError(`Invalid CXF input: "${definition.unread}" in the "@context" is not supported`)
      }
      if (key === '@id' || key === '@context' || key === '@index') continue
      if (key === '@type') {
        addValues(node, key, asArray(value).map((t) => (typeof t === 'string' ? expandIri(context, t) : t)))
      } else if (key === '@graph' || key === '@included') {
        for (const item of asArray(value)) if (isObject(item)) readNode(item, context)
      } else if (key === '@reverse' || definition?.isReverse) {
        const reversed = key === '@reverse' ? entriesOf(value, context) : [[key, value]]
        for (const [property, subjects] of reversed) {
          for (const subject of readValue(subjects, property, { type: '@id' }, context)) addValues(getNode(subject['@id']), property, [{ '@id': id }])
        }
      } else if (key.startsWith('@')) {
        throw new CxfError(`Invalid CXF input: "${key}" is not supported, on node ${id}`)
      } else if (!key.includes(':')) {
        // A term that the context doesn't define has no meaning, so it is kept as it is, to be reported.
        node[key] = value
      } else {
        addValues(node, key, readValue(value, key, definition, context))
      }
    }
    return id
  }

  const entries = isObject(document) ? entriesOf(document, rootContext) : []
  const graph = entries.filter(([key]) => key === '@graph').flatMap(([, value]) => asArray(value))
  // The document is a node itself, unless it is only the container of a graph, which can have an id.
  const isContainer = entries.some(([key]) => key === '@graph') &&
    entries.every(([key]) => ['@graph', '@context', '@id'].includes(key) || !/[:@]/.test(key))
  const roots = Array.isArray(document) ? document : isContainer ? graph : [document]
  for (const root of roots) {
    if (!isObject(root) || Object.keys(root).length === 0) continue
    const id = readNode(root, rootContext)
    // A node of the graph that has only an id is a node too.
    if (!id.startsWith('_:')) getNode(id)
  }
  const prefixes = Object.fromEntries([...rootContext.terms].filter(([, { iri }]) => typeof iri === 'string')
    .map(([term]) => [term, expandIri(rootContext, term)]))
  const idKeys = ['@id', ...[...rootContext.terms].filter(([, { iri }]) => iri === '@id').map(([term]) => term)]
  return { nodes, prefixes, expandId: (id) => expandIri(rootContext, id, false), idKeys }
}

module.exports = { CxfError, asArray, flatten }
