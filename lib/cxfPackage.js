'use strict'
/**
 * Translates CXF files and directories to a Modelica package directory.
 *
 * It implements the options of D-1 of https://github.com/lbl-srg/obc/issues/174:
 *
 * - A, a single file: the classes that it uses are referenced,
 * - B, a single file with `recursive`: the composite blocks that it uses are
 *   looked up in the search path, and translated too,
 * - C, a directory: all its files are translated,
 * - D, a directory with `recursive`: as B, for the classes that are not in the directory.
 *
 * Classes are found by their identifier in the CXF, so neither the names nor
 * the directories of the CXF files matter.
 */

const fs = require('fs')
const path = require('path')
const ut = require('./util.js')
const sourceLayout = require('./sourceLayout.js')
const { cxfToModelica, validateCxf, parseCxf, classNameOf, CxfError } = require('./cxfToModelica.js')

const CXF_CORE = path.join(__dirname, '..', 'CXF-Core.jsonld')
const IDENTIFIER = /^(?:[A-Za-z_]\w*|'[^'/\\]+')$/
const asArray = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value])
const literal = (node, property) => sourceLayout.literalValue(asArray(node[property])[0])

/** Whether a class is part of the CDL package, which is referenced and never translated. */
const isCdlClass = (className) => className === 'Buildings.Controls.OBC.CDL' || ut.isCdlElementaryClass(className)

/**
 * A class that is defined in a CXF file.
 *
 * @typedef {Object} CxfClass
 * @property {string} name full name
 * @property {string} file path of the CXF file
 * @property {string} source content of the CXF file
 * @property {Object} cxf the CXF of the class only
 * @property {Object} node the normalized class node
 * @property {Map<string, string>} libraries versions of the libraries that the CXF was generated against
 * @property {boolean} isElementary
 */

/**
 * Read the classes that a CXF file defines. Each class has the nodes whose id
 * starts with its own one, so a file can define several classes.
 *
 * @param {string} file path of the CXF file
 * @returns {CxfClass[]}
 * @throws {CxfError} if the file is not valid
 */
function readClasses (file) {
  const source = fs.readFileSync(file, 'utf8')
  let cxf
  try {
    cxf = parseCxf(source)
  } catch (err) {
    err.message += ` (${file}${err.line === undefined ? '' : `:${err.line}`})`
    throw err
  }
  // An empty graph is valid JSON-LD that defines nothing: the export writes one for the connectors of CDL,
  // such as Buildings.Controls.OBC.CDL.Interfaces.RealInput, which are part of the CDL specification.
  if (Array.isArray(cxf?.['@graph']) && cxf['@graph'].length === 0) return []
  let normalized
  try {
    normalized = sourceLayout.normalizeCxf(cxf)
  } catch (err) {
    err.message += ` (${file})`
    throw err
  }
  const nodes = asArray(normalized?.['@graph'])
  const instances = new Set(nodes.flatMap((node) => asArray(node?.['S231:containsBlock']).map((ref) => ref?.['@id'] ?? ref)))
  let classNodes = nodes.filter((node) => !instances.has(node['@id']) && sourceLayout.isClassNode(node))
  if (classNodes.length === 0) classNodes = asArray(sourceLayout.findClassNode(nodes))
  if (classNodes.length <= 1) {
    if (classNodes.length === 0) {
      // Gives the errors of the structure of the document, if there are any.
      try {
        validateCxf(cxf)
      } catch (err) {
        err.message += ` (${file})`
        throw err
      }
      throw new CxfError(`The CXF has no class node (S231:Block, S231:EnumerationDataType, ...) (${file})`)
    }
    return [toClass(classNodes[0], cxf, file, source)]
  }
  const ids = classNodes.map((node) => node['@id']).sort((a, b) => b.length - a.length)
  const nodesOf = new Map(ids.map((id) => [id, []]))
  for (const node of nodes) {
    const owner = ids.find((id) => node['@id'] === id || String(node['@id']).startsWith(`${id}.`))
    if (owner !== undefined) nodesOf.get(owner).push(node)
  }
  return classNodes.map((node) =>
    toClass(node, { '@context': normalized['@context'], '@graph': nodesOf.get(node['@id']) }, file, source))
}

/** The CxfClass of a class node, where `cxf` is the document with the nodes of this class only. */
function toClass (node, cxf, file, source) {
  const name = classNameOf(node)
  // The versions of the libraries that the CXF was generated against, as in `uses(Buildings(version="12.1.0"))`
  const libraries = new Map(asArray(node['LBL:uses']).map(sourceLayout.literalValue)
    .map((entry) => /^([^(]*)\(\s*version\s*=\s*"([^"]*)"/.exec(entry)).filter((match) => match !== null).map((match) => [match[1].trim(), match[2]]))
  const version = literal(node, 'LBL:version')
  if (version !== undefined) libraries.set(name.split('.')[0], version)
  return {
    name,
    file,
    source,
    cxf,
    node,
    libraries,
    isElementary: asArray(node['@type']).includes('S231:ElementaryBlock') || isCdlClass(name)
  }
}

/** The CXF files of a directory and its subdirectories, sorted. */
function findCxfFiles (directory) {
  return fs.readdirSync(directory, { recursive: true }).map(String).filter((file) => file.endsWith('.jsonld'))
    .map((file) => path.join(directory, file)).filter((file) => fs.statSync(file).isFile()).sort()
}

/**
 * Read the composite classes of CXF files.
 *
 * @param {string[]} files
 * @returns {Map<string, CxfClass[]>} the definitions of each class, as a class can be defined in two files by mistake
 */
function indexClasses (files) {
  const index = new Map()
  for (const file of new Set(files.map((f) => fs.realpathSync(f)))) {
    for (const definition of readClasses(file)) {
      if (definition.isElementary) continue
      if (!index.has(definition.name)) index.set(definition.name, [])
      index.get(definition.name).push(definition)
    }
  }
  return index
}

/** The only definition of a class in an index. Throws if there are several. */
function getDefinition (index, name) {
  const definitions = index.get(name) ?? []
  if (definitions.length > 1) {
    throw new CxfError(`${name} is defined in several CXF files: ${definitions.map((d) => d.file).join(', ')}`)
  }
  return definitions[0]
}

/**
 * The path of the Modelica file of a class, relative to the root of its
 * library: `A/B/C.mo` for a class `A.B.C`, and `A/B/C/package.mo` for a package
 * that is stored in a directory.
 */
function getModelicaPath ({ name, node, file }) {
  const id = node['@id'].replace(/^[^:]*:/, '')
  // A package is stored in a directory, unless its source was a file of its own. An export before 2026-12-21
  // gave a package.mo the id <within>.package, and the type S231:Block.
  const sourceFile = literal(node, 'LBL:sourceFile')
  const isDirectory = sourceFile !== undefined && asArray(node['@type']).includes('S231:Package')
    ? path.basename(String(sourceFile)) === 'package.mo'
    : /(^|\.)package$/.test(id) || asArray(node['@type']).includes('S231:Package')
  // The file is named after the id, which need not be the name of the class.
  const segments = (isDirectory ? name : id).split('.')
  const invalid = segments.find((segment) => !IDENTIFIER.test(segment))
  if (invalid !== undefined) {
    throw new CxfError(`${node['@id']} is not the name of a Modelica class, because of '${invalid}' (${file})`)
  }
  return isDirectory ? path.join(...segments, 'package.mo') : `${path.join(...segments)}.mo`
}

/** The cycle of classes that contain each other, as a list of names, or null. */
function findCycle (uses) {
  const done = new Set()
  const visit = (name, trail) => {
    if (trail.includes(name)) return [...trail.slice(trail.indexOf(name)), name]
    if (done.has(name)) return null
    for (const used of uses.get(name) ?? []) {
      const cycle = visit(used, [...trail, name])
      if (cycle !== null) return cycle
    }
    done.add(name)
    return null
  }
  for (const name of uses.keys()) {
    const cycle = visit(name, [])
    if (cycle !== null) return cycle
  }
  return null
}

/**
 * The content of the file package.order of a package.
 *
 * @param {Object} options
 * @param {string|undefined} options.recorded content of the file of the original package
 * @param {string[]} options.existing names in the file of the output directory, if there is one
 * @param {string[]} options.classes classes of the package that are in the output directory
 * @param {string[]} options.packages those of `classes` that are directories
 * @param {function(string): boolean} options.isInPackageFile whether package.mo defines a constant or a class of this name
 */
function getPackageOrder ({ recorded, existing, classes, packages, isInPackageFile }) {
  const recordedNames = (recorded ?? '').split(/\r?\n/).map((name) => name.trim()).filter((name) => name !== '')
  // A recorded class that is not in the output, such as one that was excluded from the export, would be an error in Modelica tools.
  const names = recordedNames.filter((name) => classes.includes(name) || existing.includes(name) || isInPackageFile(name))
  names.push(...existing.filter((name) => !names.includes(name)))
  const isPackage = (name) => packages.includes(name)
  // As in the Modelica Buildings Library: the user's guide, the classes, and the packages, each in alphabetical order
  const added = classes.filter((name) => !names.includes(name)).sort((a, b) =>
    (b === 'UsersGuide') - (a === 'UsersGuide') || isPackage(a) - isPackage(b) || (a < b ? -1 : 1))
  if (recorded !== undefined && added.length === 0 && names.length === recordedNames.length) return recorded
  return names.concat(added).map((name) => `${name}\n`).join('')
}

/**
 * Translate CXF files to Modelica files. Nothing is written: the files are returned.
 *
 * @param {Object} options
 * @param {string[]} options.files CXF files to translate
 * @param {boolean} [options.recursive=false] whether to translate the composite blocks that the classes
 *     use and that are in the search path, and not in `files`
 * @param {string[]} [options.searchPath=[]] directories in which CXF files are looked up
 * @param {string} options.modelicaDirectory directory of the output, as files that exist are completed or kept
 * @param {boolean} [options.connectionLines=true] see 'cxfToModelica'
 * @param {function(string): (string|undefined)} [options.findModelicaFile] returns the file of a class that is
 *     in a Modelica library, for the classes that are not translated
 * @param {function(Object)} [options.onWarning] called with each warning of 'cxfToModelica'
 * @returns {{files: Map<string, string>, references: Object[], classes: CxfClass[]}}
 *     the content of each file, by its path relative to `modelicaDirectory`, and the composite blocks that the translated
 *     classes use, as `{ name, status, file, usedBy, isExtensionBlock }`, with the status 'generated', 'resolved' (it exists)
 *     or 'unresolved', and the translated classes
 * @throws {CxfError} if a file can't be translated. With several files, the message has the errors of all of them.
 */
function translateCxfFiles ({
  files,
  recursive = false,
  searchPath = [],
  modelicaDirectory,
  connectionLines = true,
  findModelicaFile = () => undefined,
  onWarning = () => {}
}) {
  const inputs = indexClasses(files)
  if (inputs.size === 0) {
    throw new CxfError('The CXF only has elementary CDL blocks, which are not translated: they are part of the Modelica Buildings Library')
  }
  // The search path is also read without `recursive`: it gives the types of the parameters of the classes that are used.
  const available = indexClasses(searchPath.flatMap(findCxfFiles))
  const core = parseCxf(fs.readFileSync(CXF_CORE, 'utf8'))
  const library = [core, ...[...inputs, ...available].flatMap(([, definitions]) => definitions.map((d) => d.cxf))]

  const output = new Map()
  const translated = new Map()
  const uses = new Map()
  const references = new Map()
  const errors = []
  const attempt = (action) => {
    try {
      action()
    } catch (err) {
      if (!(err instanceof CxfError)) throw err
      errors.push(err)
    }
  }
  const queue = [...inputs.keys()]
  const queued = new Set(queue)
  for (let i = 0; i < queue.length; i++) {
    const name = queue[i]
    attempt(() => {
      const definition = getDefinition(inputs, name) ?? getDefinition(available, name)
      const modelicaPath = getModelicaPath(definition)
      if (output.has(modelicaPath)) {
        throw new CxfError(`${name} and another class are both written to ${modelicaPath} (${definition.file})`)
      }
      uses.set(name, [])
      const text = cxfToModelica(definition.cxf, {
        library,
        connectionLines,
        fileName: definition.file,
        source: definition.source,
        // Whether the class of a component is found is reported for the whole package.
        onWarning: (warning) => { if (warning.code !== 'unresolved-reference') onWarning(warning) },
        onReference: (type, reference) => {
          if (isCdlClass(type) || /^(Real|Integer|Boolean|String)$/.test(type) || type.startsWith('Modelica.')) return
          uses.get(name).push(type)
          if (!references.has(type)) references.set(type, { name: type, usedBy: [], isExtensionBlock: false })
          references.get(type).usedBy.push(name)
          references.get(type).isExtensionBlock ||= reference.isExtensionBlock
          if (recursive && !queued.has(type) && available.has(type)) {
            queued.add(type)
            queue.push(type)
          }
        }
      })
      output.set(modelicaPath, text)
      translated.set(name, { ...definition, modelicaPath })
    })
  }
  const cycle = findCycle(uses)
  if (cycle !== null) {
    errors.push(new CxfError(`A class can't contain itself: ${cycle.join(' -> ')}`))
  }
  if (errors.length > 0) {
    const error = new CxfError(errors.map((err) => err.message).join('\n'))
    error.errors = errors
    throw error
  }

  for (const reference of references.values()) {
    if (translated.has(reference.name)) {
      Object.assign(reference, { status: 'generated', file: path.join(modelicaDirectory, translated.get(reference.name).modelicaPath) })
      continue
    }
    const inOutput = [`${path.join(...reference.name.split('.'))}.mo`, path.join(...reference.name.split('.'), 'package.mo')]
      .map((file) => path.join(modelicaDirectory, file)).find((file) => fs.existsSync(file))
    const file = inOutput ?? findModelicaFile(reference.name)
    Object.assign(reference, file === undefined ? { status: 'unresolved' } : { status: 'resolved', file })
  }

  addPackageFiles(output, translated, modelicaDirectory)
  return { files: output, references: [...references.values()].sort((a, b) => (a.name < b.name ? -1 : 1)), classes: [...translated.values()] }
}

/**
 * Add the files package.mo and package.order that the translated classes need.
 * A file package.mo of the output directory is kept, and a package.order is completed.
 */
function addPackageFiles (output, translated, modelicaDirectory) {
  const directories = new Set()
  for (const file of output.keys()) {
    for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) directories.add(dir)
  }
  const exists = (file) => fs.existsSync(path.join(modelicaDirectory, file))
  const isInDirectory = (dir) => (className) => className.startsWith(`${dir.split(path.sep).join('.')}.`)
  for (const dir of [...directories].sort()) {
    const packageFile = path.join(dir, 'package.mo')
    if (output.has(packageFile) || exists(packageFile)) continue
    const names = dir.split(path.sep)
    const name = names.pop()
    let annotation = ''
    if (names.length === 0) {
      // The versions that the CXF was generated against, with the annotations of Modelica
      const nodes = [...translated.values()].filter((c) => isInDirectory(dir)(c.name)).map((c) => c.node)
      const version = nodes.map((node) => literal(node, 'LBL:version')).find((v) => v !== undefined)
      const usedLibraries = new Set(nodes.flatMap((node) => asArray(node['LBL:uses']).map(sourceLayout.literalValue)))
      const entries = version === undefined ? [] : [`version="${version}"`]
      if (usedLibraries.size > 0) entries.push(`uses(${[...usedLibraries].sort().join(', ')})`)
      if (entries.length > 0) annotation = `annotation (${entries.join(', ')});\n`
    }
    output.set(packageFile, `within ${names.join('.')};\npackage ${name}\n${annotation}end ${name};\n`)
  }
  for (const dir of directories) {
    const entries = new Map()
    const isClassFile = (entry) => entry.endsWith('.mo') && entry !== 'package.mo'
    for (const file of output.keys()) {
      const relative = path.relative(dir, file)
      if (relative.startsWith('..')) continue
      const [entry, ...rest] = relative.split(path.sep)
      if (rest.length > 0) entries.set(entry, true)
      else if (isClassFile(entry)) entries.set(entry.slice(0, -'.mo'.length), false)
    }
    if (exists(dir)) {
      for (const entry of fs.readdirSync(path.join(modelicaDirectory, dir))) {
        if (exists(path.join(dir, entry, 'package.mo'))) entries.set(entry, true)
        else if (isClassFile(entry)) entries.set(entry.slice(0, -'.mo'.length), false)
      }
    }
    const definition = [...translated.values()].find((c) => c.modelicaPath === path.join(dir, 'package.mo'))
    const orderFile = path.join(dir, 'package.order')
    output.set(orderFile, getPackageOrder({
      recorded: definition && literal(definition.node, 'LBL:packageOrder'),
      existing: exists(orderFile) ? fs.readFileSync(path.join(modelicaDirectory, orderFile), 'utf8').split(/\r?\n/).filter((n) => n !== '') : [],
      classes: [...entries.keys()],
      packages: [...entries].filter(([, isPackage]) => isPackage).map(([name]) => name),
      isInPackageFile: (name) => asArray(definition?.node['S231:hasConstant']).some((ref) => (ref['@id'] ?? ref).split('.').pop() === name) ||
        new RegExp(`\\b(?:package|block|class|model|record|type|connector|function)\\s+${name.replace(/[^\w]/g, '\\$&')}\\b`)
          .test(output.get(path.join(dir, 'package.mo')) ?? '')
    }))
  }
}

module.exports.findCxfFiles = findCxfFiles
module.exports.readClasses = readClasses
module.exports.translateCxfFiles = translateCxfFiles
