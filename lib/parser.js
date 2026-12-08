'use strict'

const jq = require('../lib/jsonquery.js')
const mj = require('../lib/modelicaToJSON.js')
const ut = require('../lib/util.js')
const logger = require('winston')
const fs = require('bluebird').promisifyAll(require('fs'))
const oe = require('./objectExtractor.js')
const cxfExt = require('./cxfExtractor.js')
const path = require('path')
const storedDefinition = require('../json2mo/storedDefinition')

const PRIMITIVE_TYPES = ['Real', 'Integer', 'Boolean', 'String']

// The options of 'getJsons'.
const GET_JSONS_OPTIONS = ['outputFormat', 'directory', 'cacheDirectories', 'prettyPrint', 'elementary', 'isExcluded', 'isFollowed', 'lookup']

/**
 * Check the arguments of 'getJsons', so that a call with the former positional signature
 * getJsons(moFiles, outputFormat, directory, prettyPrint, ...) or with a misspelled option fails,
 * instead of silently writing the default output to the default directory.
 *
 * @param {*} moFiles - The first argument of 'getJsons'.
 * @param {*} options - The second argument of 'getJsons'.
 * @param {Array<*>} moreArguments - The other arguments of 'getJsons'.
 * @throws {TypeError} if the arguments are not those of 'getJsons'.
 */
function checkGetJsonsArguments (moFiles, options, moreArguments) {
  const usage = "getJsons(moFiles, options) takes the options as an object, e.g. getJsons(moFiles, { outputFormat: 'cxf' })"
  if (!Array.isArray(moFiles)) {
    throw new TypeError(`${usage}, and the Modelica files as an array, not ${describeArgument(moFiles)}.`)
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${usage}, not ${describeArgument(options)}.`)
  }
  if (moreArguments.length > 0) {
    throw new TypeError(`${usage}, with no more arguments, not ${moreArguments.length} more.`)
  }
  const unknown = Object.keys(options).filter(key => !GET_JSONS_OPTIONS.includes(key))
  if (unknown.length > 0) {
    throw new TypeError(`Unknown option(s) ${unknown.join(', ')} of getJsons. The options are ${GET_JSONS_OPTIONS.join(', ')}.`)
  }
}

/**
 * Describe a value for an error message.
 *
 * @param {*} value - The value.
 * @returns {string} - Its type, and the value itself if it is a string.
 */
function describeArgument (value) {
  if (typeof value === 'string') return `the string '${value}'`
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  return `a value of type ${typeof value}`
}

/**
 * Parses moFiles and returns their JSON representations.
 *
 * With the 'raw-json' output, only 'moFiles' are parsed. With any other output, 'moFiles'
 * and all the classes they use are parsed, recursively, including the CDL elementary blocks,
 * unless 'isFollowed' leaves them out.
 *
 * The output files are written to '<directory>/<format>/', at the path given by the 'within'
 * clause and the name of each Modelica file: 'raw-json', or 'json' with any other output.
 * With the 'objects' and 'cxf' outputs, the instances and connections of each class are also
 * written to '<directory>/objects/', and with the 'cxf' output, the CXF of each class
 * is written to '<directory>/cxf/'. The CXF is not written for the classes of the Modelica
 * Standard Library, and for the CDL elementary blocks that are not in 'moFiles', unless
 * 'elementary' is true.
 *
 * The simplified JSON representation of a class is not parsed again if a file with the same
 * checksum is found in 'directory' or in one of 'cacheDirectories'.
 *
 * @param {Array<string>} moFiles - The list of Modelica files.
 * @param {Object} [options]
 * @param {string} [options.outputFormat='json'] - 'raw-json', 'json', 'objects' or 'cxf'.
 * @param {string} [options.directory='current'] - The output directory, 'current' for the current directory.
 * @param {Array<string>} [options.cacheDirectories=[]] - Other directories in which the simplified JSON
 *     representations are looked up before parsing a file. They are not written.
 * @param {boolean} [options.prettyPrint=false] - The flag indicating whether to pretty print the JSON output.
 * @param {boolean} [options.elementary=false] - With the 'cxf' output, write the CXF of the CDL elementary
 *     blocks used by the classes, in addition to the classes of 'moFiles'.
 * @param {function(string): boolean} [options.isExcluded] - Function that returns true for the names of the classes
 *     of 'moFiles' to leave out, see 'ut.getExcludeFilter'. The classes used by the other classes are always parsed,
 *     whatever their name.
 * @param {function(string): boolean} [options.isFollowed] - Function that returns false for the paths of
 *     the Modelica files of the used classes that are not parsed, nor the classes they use.
 * @param {ClassLookup} [options.lookup] - The lookup of the used classes, by default the one of 'moFiles':
 *     the classes of the libraries of 'moFiles' are looked up below the roots of these libraries, derived
 *     from their 'within' clause, and not in the entries of MODELICAPATH, see 'ut.createLookup'.
 *     Pass the same lookup to the functions that process the returned JSON representations.
 * @returns {Array<Object>} - An array of JSON objects representing the Modelica files and all used classes.
 * @throws {Error} if 'moFiles' contains files of the same library in different locations, with the default lookup
 * @throws {TypeError} if 'moFiles' is not an array, if 'options' is not an object, or has a property that is not
 *     an option, or if there are more arguments, as with the former positional signature
 *     getJsons(moFiles, outputFormat, directory, prettyPrint, ...)
 */
function getJsons (moFiles, options = {}, ...moreArguments) {
  logger.debug('Entered parser.getJsons.')
  checkGetJsonsArguments(moFiles, options, moreArguments)
  const {
    outputFormat = 'json',
    directory = 'current',
    cacheDirectories = [],
    prettyPrint = false,
    elementary = false,
    isExcluded = () => false,
    isFollowed = () => true,
    lookup = ut.createLookup(moFiles)
  } = options
  if (!['raw-json', 'json', 'objects', 'cxf'].includes(outputFormat)) {
    throw new Error(`Unknown output format ${outputFormat}.`)
  }
  const outDir = (directory === 'current') ? process.cwd() : directory

  const inputFiles = moFiles.filter(moFile => !isExcluded(ut.getClassName(moFile)))

  const jsons = [] // JSON representations of the Modelica files and all used classes
  if (outputFormat === 'raw-json') {
    inputFiles.forEach((moFile) => {
      // find the output file path
      const outputFileName = ut.getOutputFile(moFile, 'raw-json', outDir)
      // find the modelica file checksum
      const resChecksum = ut.getMoChecksum(moFile)
      // check if the file needs to be parsed
      const needParsed = ut.checkIfParse(outputFileName, resChecksum, moFile)
      if (needParsed) {
        const rawJson = getRawJson(moFile, outputFormat)
        Object.assign(rawJson, { checksum: resChecksum })
        jsons.push(rawJson)
        // write to file
        const out = prettyPrint ? JSON.stringify(rawJson, null, 2) : JSON.stringify(rawJson)
        ut.writeFile(outputFileName, out)
      }
    })
  } else {
    const tempJsonDir = ut.createTempDir('json')
    // Remove the temporary directory even if an error is thrown, in which case
    // the outputs that have already been generated are not copied to outDir.
    try {
      const options = {
        tempDir: tempJsonDir,
        outDir,
        cacheDirectories,
        prettyPrint,
        objects: outputFormat !== 'json',
        cxf: outputFormat === 'cxf',
        elementary,
        isFollowed,
        lookup,
        // Top-level classes that have been checked, see 'isModelicaStandardLibraryFile'
        topLevelClasses: new Map()
      }
      const parsedFiles = []
      inputFiles.forEach((moFile) => {
        // get JSON representation of the Modelica file and all used classes and write to file
        jsons.push(...getSimpleJson(moFile, parsedFiles, options, true))
      })

      ut.copyFolderSync(tempJsonDir, outDir)
    } finally {
      ut.removeDir(tempJsonDir)
    }
  }

  // return array of JSON objects without duplicates
  if (moFiles.length > 1) {
    return ut.getUniqueObjectsFromArray(jsons)
  } else { // if only one file is processed, getSimpleJson already provides unique objects
    return jsons
  }
}

/**
 * Generates raw JSON representation of a Modelica file.
 *
 * @param {string} moFile - The path of the Modelica file.
 * @param {string} outputFormat - The desired output format.
 * @returns {object} - The raw JSON representation of the Modelica file.
 */
function getRawJson (moFile, outputFormat) {
  const rawJson = mj.toJSON(moFile)
  checkWithin(rawJson, moFile)
  if (outputFormat === 'raw-json') {
    delete rawJson.fullMoFilePath
  }
  return rawJson
}

/**
 * Check that the 'within' clause read by scanning the file, which is used to derive the library
 * root and the paths of the output files (see 'ut.getLibrary' and 'ut.getClassPath'), is the one
 * of the parsed file.
 *
 * @param {object} rawJson - The raw JSON representation of the Modelica file.
 * @param {string} moFile - The path of the Modelica file.
 * @throws {Error} if the 'within' clauses differ
 */
function checkWithin (rawJson, moFile) {
  // No 'within' clause and 'within ;' are both represented by '' or a missing property.
  const scanned = ut.readWithin(moFile) ?? ''
  const parsed = rawJson.within ?? ''
  if (scanned !== parsed) {
    throw new Error(`The 'within' clause of ${moFile} is '${parsed}', but the file scan returned '${scanned}': ` +
      'the library root of the file, and the paths of the output files, cannot be determined.')
  }
}

/**
 * Check if a used class is followed when the controls instances of a Modelica model are exported to CXF,
 * see 'cxfExtractor.getCxfFromModelica'.
 *
 * The export only needs the model and the CDL control blocks it instantiates (directly or via an
 * extends clause). Not following the other library classes avoids parsing deep, irrelevant dependency
 * trees (e.g. Buildings.Fluid for a fan). A class is not followed when it belongs to the
 * Buildings library or the Modelica Standard Library but not to a Templates,
 * Examples or Controls package. User-defined classes are always followed.
 *
 * @param {string} filePath - path of the Modelica file of a used class.
 * @returns {boolean} - true if the class is parsed.
 */
function isFollowedForControlsExport (filePath) {
  const tokens = filePath.split(path.sep)
  const inLibrary = tokens.includes('Buildings') || tokens.includes('Modelica')
  if (!inLibrary) {
    return true
  }
  return tokens.includes('Templates') || tokens.includes('Examples') || tokens.includes('Controls')
}

/**
 * Find the simplified JSON representation of a Modelica file that has already been written,
 * with the checksum of the file.
 *
 * @param {string} moFile - The path to the Modelica file.
 * @param {string} moChecksum - The checksum of the Modelica file.
 * @param {Array<string>} dirs - The directories in which the representation is looked up, in this order.
 * @returns {{dir: string, json: Object}|undefined} - The directory and the content of the representation,
 *     undefined if it is not found.
 */
function findJsonFile (moFile, moChecksum, dirs) {
  for (const dir of dirs) {
    const json = ut.readJsonIfCurrent(ut.getOutputFile(moFile, 'json', dir), moChecksum, moFile)
    if (json !== undefined) {
      return { dir, json }
    }
  }
  return undefined
}

/**
 * Generates simplified JSON representation of a Modelica file
 * and write it to file if it does not exist.
 * - This is done recursively for all used classes, see 'getJsons'.
 * - The returned array contains the simplified JSON of *all* instantiated classes,
 *   even the ones that are not parsed in this call.
 * - During this process, all parsed files are stored in the parsedFiles array.
 *
 * @param {string} moFile - The path to the Modelica file.
 * @param {Array<string>} parsedFiles - An array of paths to the parsed files.
 * @param {Object} options - The options of 'getJsons', with 'tempDir', the temporary directory
 *     to which the files are written, 'outDir', the output directory, 'objects' and 'cxf',
 *     which indicate whether to write the instances and connections, and the CXF, 'lookup',
 *     the lookup of the used classes, and 'topLevelClasses', the top-level classes that have
 *     been checked, see 'isModelicaStandardLibraryFile'.
 * @param {boolean} isInput - Indicates whether the file is one of the files given to 'getJsons'.
 * @returns {Array<Object>} - An array of JSON objects representing the Modelica file and all used classes.
 */
function getSimpleJson (moFile, parsedFiles, options, isInput) {
  const { tempDir, outDir, cacheDirectories, prettyPrint, isFollowed, lookup } = options
  // find the modelica file checksum
  const moChecksum = ut.getMoChecksum(moFile)
  // The JSON file may have been written in this run, in an earlier run, or in the cache directories.
  const found = findJsonFile(moFile, moChecksum, [tempDir, outDir, ...cacheDirectories])

  const jsons = []
  if (found !== undefined) {
    const jsonOp = found.json
    // The JSON file is found by class name and checksum, so it may have been written for another
    // file with the same content, such as in another copy of the library: use the paths of this file.
    Object.assign(jsonOp, { modelicaFile: ut.getRelativePath(moFile), fullMoFilePath: moFile })
    jsons.push(jsonOp)
    // A file of the cache directories is written to the output directory.
    if (found.dir !== tempDir && found.dir !== outDir) {
      const out = prettyPrint ? JSON.stringify(jsonOp, null, 2) : JSON.stringify(jsonOp)
      ut.writeFile(ut.getOutputFile(moFile, 'json', tempDir), out)
    }
  } else {
    // if the moFile is a package.mo file, retrieve content in the package.order file
    const packageOrder = ut.getPackageOrder(moFile)
    // get the raw-json output: this process will add relative and full modelica file path to the json output
    const rawJson = getRawJson(moFile, 'json')
    Object.assign(rawJson, { checksum: moChecksum })
    const curSimJson = jq.simplifyModelicaJSON(rawJson)
    jsons.push(curSimJson)
    // write names of the class in the package, if it is a package.mo file
    if (packageOrder !== undefined) {
      jsons[0].order = packageOrder
    }
    // write the simplified json output to file
    const out = prettyPrint ? JSON.stringify(jsons[0], null, 2) : JSON.stringify(jsons[0])
    ut.writeFile(ut.getOutputFile(moFile, 'json', tempDir), out)
  }
  // store the path of the parsed file
  parsedFiles.push(moFile)

  // recursively process all instantiated files
  getInstantiatedFile(jsons[0], moFile, lookup)
    .filter(val => !parsedFiles.includes(val) && isFollowed(val))
    .forEach((element) => {
      // The file may have been parsed by the previous elements.
      if (!parsedFiles.includes(element)) {
        jsons.push(...getSimpleJson(element, parsedFiles, options, false))
      }
    })

  // generate the instances and connections, and the cxf output
  if (options.objects || options.cxf) {
    const allObjectsJson = generateAllObjectsJson(jsons[0], moFile, tempDir, prettyPrint, lookup)
    if (options.cxf) {
      generateCxf(allObjectsJson, moFile, tempDir, prettyPrint, isInput || options.elementary, options.topLevelClasses, lookup, jsons[0])
    }
  }

  // return array of JSON objects without duplicates
  return ut.getUniqueObjectsFromArray(jsons)
}

function generateAllObjectsJson (jsonOutput, moFile, tempDir, prettyPrint, lookup) {
  // instances and connections extraction
  const allObjectsJson = oe.extractAllObjects(jsonOutput, lookup)
  const allObjectsJsonPath = ut.getOutputFile(moFile, 'objects', tempDir)
  const allObjectsJsonOut = prettyPrint ? JSON.stringify(allObjectsJson, null, 2) : JSON.stringify(allObjectsJson)
  ut.writeFile(allObjectsJsonPath, allObjectsJsonOut)
  return allObjectsJson
}

// Name of the Modelica Standard Library: "Modelica Standard Library called package Modelica", see
// chapter 20 "The Modelica Standard Library" of the Modelica Language Specification 3.7.
const MODELICA_STANDARD_LIBRARY = 'Modelica'

/**
 * Check if a Modelica file belongs to the Modelica Standard Library, that is if the top-level
 * class of its library is the package 'Modelica'.
 *
 * The file that stores the top-level class is found from the 'within' clause of the file,
 * see 'ut.getTopLevelClassFile'. This file is parsed, and it must define:
 * - a top-level class, that is without 'within' clause or with 'within ;' (section 13.4.3
 *   "The within Clause" of the Modelica Language Specification 3.7),
 * - which is the package 'Modelica' (chapter 20 "The Modelica Standard Library"),
 * - and which is stored as 'Modelica' or 'Modelica <version>', either a directory that contains
 *   'package.mo' or a file with the extension '.mo' (section 18.11.3 "Versions in the File System").
 *
 * @param {string} moFile - The path of the Modelica file.
 * @param {Map<string, boolean>} topLevelClasses - The results by file that stores a top-level
 *     class, to which the result for this file is added, so that this file is only parsed once.
 * @returns {boolean} - True if the file is part of the Modelica Standard Library.
 */
function isModelicaStandardLibraryFile (moFile, topLevelClasses) {
  const topLevelClassFile = ut.getTopLevelClassFile(moFile)
  if (topLevelClassFile === null) {
    return false
  }
  if (!topLevelClasses.has(topLevelClassFile)) {
    topLevelClasses.set(topLevelClassFile, storesModelicaStandardLibrary(topLevelClassFile))
  }
  return topLevelClasses.get(topLevelClassFile)
}

/**
 * Check if a file stores the top-level class of the Modelica Standard Library,
 * see 'isModelicaStandardLibraryFile'.
 *
 * @param {string} topLevelClassFile - The path of a file that stores a top-level class.
 * @returns {boolean} - True if the file stores the top-level package 'Modelica'.
 */
function storesModelicaStandardLibrary (topLevelClassFile) {
  const nameOnDisk = path.basename(topLevelClassFile) === 'package.mo'
    ? path.basename(path.dirname(topLevelClassFile))
    : path.basename(topLevelClassFile, '.mo')
  // The name on disk is the name of the class, which may be followed by a space and the version:
  // this is checked first, so that the top-level classes of the other libraries are not parsed.
  const prefix = `${MODELICA_STANDARD_LIBRARY} `
  if (nameOnDisk !== MODELICA_STANDARD_LIBRARY && !(nameOnDisk.startsWith(prefix) && nameOnDisk.length > prefix.length)) {
    return false
  }
  const json = jq.simplifyModelicaJSON(mj.toJSON(topLevelClassFile))
  return (json.within ?? '') === '' &&
    json.stored_class_definitions.some(({ class_prefixes: prefixes, class_specifier: specifier }) =>
      prefixes?.split(' ').includes('package') && MODELICA_STANDARD_LIBRARY ===
        (specifier.long_class_specifier ?? specifier.short_class_specifier ?? specifier.der_class_specifier).identifier)
}

/**
 * Write the CXF of a class.
 *
 * @param {Object} jsonOutput - The instances and connections of the class.
 * @param {string} moFile - The path to the Modelica file.
 * @param {string} tempDir - The directory to which the CXF is written.
 * @param {boolean} prettyPrint - Indicates whether the JSON output should be pretty-printed.
 * @param {boolean} elementary - Indicates whether the CXF is written if the class is a CDL elementary block.
 * @param {Map<string, boolean>} topLevelClasses - The top-level classes that have been checked,
 *     see 'isModelicaStandardLibraryFile'.
 * @param {ClassLookup} lookup - lookup of the used classes, see 'ut.createLookup'
 * @param {Object} [simplifiedJson] - The simplified JSON of the class, see 'cxfExt.getCxfGraph'.
 */
function generateCxf (jsonOutput, moFile, tempDir, prettyPrint, elementary, topLevelClasses, lookup, simplifiedJson = null) {
  // CXF is only generated for CDL-compliant files. Modelica Standard Library
  // classes are pulled in only to resolve types; they are not valid CDL and
  // cannot be serialized to CXF, so skip them.
  if (isModelicaStandardLibraryFile(moFile, topLevelClasses)) {
    return
  }
  const isElementaryBlock = ut.isCdlElementaryClass(ut.getClassName(moFile))
  if (isElementaryBlock && !elementary) {
    return
  }
  const blockName = path.basename(moFile, '.mo')
  // The instances and connections of the classes it extends are written before, as these classes are parsed first.
  const inheritedElements = cxfExt.getInheritedElements(moFile, jsonOutput, tempDir, lookup)
  const cxfGraphJsonLd = cxfExt.getCxfGraph(jsonOutput.instances, jsonOutput.requiredReferences, blockName, elementary, false, inheritedElements, lookup, tempDir, simplifiedJson)
  // The classes of the CDL package are written even if their graph is empty, as they are merged into CXF-Core.jsonld.
  if (moFile.split('.mo')[0].split(path.sep).includes('CDL') ||
    (cxfGraphJsonLd !== undefined && cxfGraphJsonLd !== null && Object.keys(cxfGraphJsonLd).length > 0)) {
    cxfExt.addSourceToCxf(cxfGraphJsonLd, moFile, lookup, jsonOutput.instances)
    const out = prettyPrint ? JSON.stringify(cxfGraphJsonLd ?? {}, null, 2) : JSON.stringify(cxfGraphJsonLd ?? {})
    ut.writeFile(ut.getOutputFile(moFile, 'cxf', tempDir), out)
  }
}

/**
 * Get array of instantiated classes
 *
 * @param data simplied json output
 * @param moFile path of the Modelica file
 * @param {ClassLookup} lookup lookup of the instantiated classes, see 'ut.createLookup'
 */
function getInstantiatedFile (data, moFile, lookup) {
  const within = data.within
  const claDef = data.stored_class_definitions
  let insCla = []
  claDef.forEach(function (obj) {
    const claLis = instantiatedClass(within, obj, moFile, lookup)
    if (claLis) {
      Array.prototype.push.apply(insCla, claLis)
    }
  })
  if (insCla.length > 0) {
    insCla = insCla.filter(function (item, pos) { return insCla.indexOf(item) === pos })
  }
  return insCla
}

/**
 * Get the array of instantiated classes in class_definition
 *
 * @param within value of within object
 * @param claDef class_definition object
 * @param moFile path of the Modelica file
 * @param {ClassLookup} lookup lookup of the instantiated classes, see 'ut.createLookup'
 */
function instantiatedClass (within, claDef, moFile, lookup) {
  return [...new Set(instanceFilePath(searchClassDefinition(claDef), within, moFile, lookup))]
}

/**
 * Check if a file is left out of the validation, see 'cdlCompliance.checkCdlCompliance':
 * CDL elementary blocks are exempt from the check of CDL compliance, and users guides only contain documentation.
 *
 * @param {string} moFile path of the Modelica file
 * @returns {boolean} true if the file is left out
 */
function isLeftOutOfCdlCheck (moFile) {
  return ut.isCdlElementaryClass(ut.getClassName(moFile)) || moFile.includes('UsersGuide')
}

/**
 * Get the public and protected elements of a composition
 *
 * @param comp composition object
 * @returns {{pubEleLis: Array, proEleLis: Array}} public and protected elements
 */
function getElementLists (comp) {
  const pubEleLis = []
  const proEleLis = []
  const eleSec = comp.element_sections
  if (eleSec) {
    eleSec.forEach(function (obj) {
      const temPub = obj.public_element_list
      const temPro = obj.protected_element_list
      if (temPub) {
        Array.prototype.push.apply(pubEleLis, temPub)
      }
      if (temPro) {
        Array.prototype.push.apply(proEleLis, temPro)
      }
    })
  }
  // All public element list
  Array.prototype.push.apply(pubEleLis, comp.element_list)
  return { pubEleLis, proEleLis }
}

/**
 * Get the names of the classes used by a class, as written in the class.
 * These include the classes it extends, but neither the primitive types, nor the classes
 * aliased by short class definitions, see 'getAliasedClassNames'.
 *
 * @param {Object} data simplified JSON representation of a Modelica file
 * @returns {string[]} class names, without duplicates
 */
function getUsedClassNames (data) {
  return getNames(data, ({ aliased_class: _, ...usedClasses }) => Object.values(usedClasses).flat())
}

/**
 * Get the names of the classes aliased by the short class definitions of a class, as written in
 * the class: 'B' for 'class A = B(...)', whether this is the class itself, one of its elements,
 * or a redeclaration in a modifier. These do not include the primitive types.
 *
 * @param {Object} data simplified JSON representation of a Modelica file
 * @returns {string[]} class names, without duplicates
 */
function getAliasedClassNames (data) {
  return getNames(data, usedClasses => usedClasses.aliased_class)
}

/**
 * Get names of classes used by a class, without duplicates and without the primitive types.
 *
 * @param {Object} data simplified JSON representation of a Modelica file
 * @param {function(Object): string[]} select function that returns the names to get, from the
 *     object returned by 'searchClassDefinition'
 * @returns {string[]} class names
 */
function getNames (data, select) {
  const names = data.stored_class_definitions.flatMap(claDef => select(searchClassDefinition(claDef)))
  return [...new Set(names)].filter(name => !PRIMITIVE_TYPES.includes(name))
}

/**
 * Return list of the path of the instantiated classes
 *
 * @param claObj object of instantiated classes
 * @param within value of within object
 * @param moFile path of the Modelica file
 * @param {ClassLookup} lookup lookup of the instantiated classes, see 'ut.createLookup'
 * @returns list of the file paths of the instantiated classes
 */
function instanceFilePath (claObj, within, moFile, lookup) {
  let fullList = []
  const impCla = claObj.import_instance
  const extCla = claObj.extends_instance
  const conCla = claObj.constrained_instance
  const comCla = claObj.component_instance
  const insInMod = claObj.instance_in_modification
  const aliCla = claObj.aliased_class
  Array.prototype.push.apply(fullList, impCla)
  Array.prototype.push.apply(fullList, extCla)
  Array.prototype.push.apply(fullList, conCla)
  Array.prototype.push.apply(fullList, comCla)
  Array.prototype.push.apply(fullList, insInMod)
  Array.prototype.push.apply(fullList, aliCla)
  // iteratively remove duplicate elements
  fullList = fullList.filter(function (item, pos) { return fullList.indexOf(item) === pos })
  // search file full path
  const filePath = lookup.searchPath(fullList, within, moFile)
  return filePath
}

/**
 * Return the classes used by a class_definition, by kind of use, see 'searchInstances'
 *
 * @param claDef class_definition object
 */
function searchClassDefinition (claDef) {
  const { long_class_specifier: longCla, short_class_specifier: shortCla } = claDef.class_specifier
  if (shortCla) {
    const aliEle = []
    const claModEle = shortClass(shortCla, aliEle)
    return Object.assign(searchInstances([]), { instance_in_modification: claModEle, aliased_class: aliEle })
  }
  const comp = longCla?.composition
  const { pubEleLis, proEleLis } = comp ? getElementLists(comp) : { pubEleLis: [], proEleLis: [] }
  return searchInstances(pubEleLis.concat(proEleLis))
}

/**
 * Return the array of instantiated classes
 *
 * @param eleLis element_list object
 */
function searchInstances (eleLis) {
  // imported instances
  const impEle = []
  // extends instances
  const extEle = []
  // constrained clause instances
  const conEle = []
  // component instances
  const comEle = []
  // replacable class in class modification
  const claModEle = []
  // classes aliased by short class definitions
  const aliEle = []
  eleLis.forEach(function (ele) {
    const importCla = ele.import_clause
    if (importCla) { impEle.push(importCla.name) }
    const extendsCla = ele.extends_clause
    if (extendsCla) {
      Array.prototype.push.apply(extEle, extenedConstrainedClause(extendsCla, aliEle))
    }
    const constrainingCla = ele.constraining_clause
    if (constrainingCla) {
      Array.prototype.push.apply(conEle, extenedConstrainedClause(constrainingCla, aliEle))
    }
    const shortCla = ele.class_definition?.class_specifier.short_class_specifier
    if (shortCla) {
      Array.prototype.push.apply(claModEle, shortClass(shortCla, aliEle))
    }
    const componentCla = ele.component_clause
    if (componentCla) {
      comEle.push(componentCla.type_specifier)
      const comList = componentCla.component_list
      comList.forEach(function (obj) {
        Array.prototype.push.apply(claModEle, classInModification(obj.declaration.modification?.class_modification, aliEle))
      })
    }
  })
  return Object.assign(
    { import_instance: impEle },
    { extends_instance: extEle },
    { constrained_instance: conEle },
    { component_instance: comEle },
    { instance_in_modification: claModEle },
    { aliased_class: aliEle }
  )
}

/**
 * Return the array of instantiated class by extends and constrained_clause
 *
 * @param extConCla extends or constrained_clause object
 * @param {string[]} aliEle array to which the classes aliased in the class_modification are added
 */
function extenedConstrainedClause (extConCla, aliEle) {
  return [extConCla.name, ...classInModification(extConCla.class_modification, aliEle)]
}

/**
 * Return the array of instantiated class by the class_modification of a short_class_specifier
 *
 * Per section 4.6.1 "Short Class Definitions" of the Modelica Language Specification 3.7,
 * 'class A = B(...)' is identical to 'class A extends B(...); end A;', except for the scope of
 * the modifiers and a replaceable base class: 'B' is used by the class, as if it was extended.
 * An enumeration, and 'A = der(B, ...)', are not defined by a base class.
 *
 * @param shoCla short_class_specifier object
 * @param {string[]} aliEle array to which the aliased classes are added
 */
function shortClass (shoCla, aliEle) {
  const { name, class_modification: claMod } = shoCla.value ?? {}
  if (name) { aliEle.push(name) }
  return classInModification(claMod, aliEle)
}

/**
 * Return the array of instantiated class by the class_modification
 *
 * A modifier redeclares an element, or modifies an element with a nested class_modification, see
 * section A.2.5 "Modification" of the Modelica Language Specification 3.7.
 *
 * @param claMod class_modification object, possibly undefined
 * @param {string[]} aliEle array to which the classes aliased by the redeclarations are added
 */
function classInModification (claMod, aliEle) {
  const claModEle = []
  if (claMod && claMod !== '()') {
    claMod.forEach(function (ele) {
      const eleModRep = ele.element_modification_or_replaceable
      if (eleModRep) {
        const nested = eleModRep.element_modification?.modification?.class_modification
        Array.prototype.push.apply(claModEle, classInModification(nested, aliEle))
        Array.prototype.push.apply(claModEle, elementReplaceable(eleModRep.element_replaceable, aliEle))
      }
      const eleRed = ele.element_redeclaration
      if (eleRed) {
        Array.prototype.push.apply(claModEle, elementReplaceable(eleRed, aliEle))
        Array.prototype.push.apply(claModEle, elementReplaceable(eleRed.element_replaceable, aliEle))
      }
    })
  }
  return claModEle
}

/**
 * Return the array of instantiated class by the element_replaceable
 *
 * @param eleRep element_replaceable or element_redeclaration object, possibly undefined
 * @param {string[]} aliEle array to which the aliased classes are added
 */
function elementReplaceable (eleRep, aliEle) {
  const eleLis = []
  const comCla1 = eleRep?.component_clause1
  const shoCla = eleRep?.short_class_definition?.short_class_specifier
  const conCla = eleRep?.constraining_clause
  if (comCla1) {
    const mod = comCla1.component_declaration1.declaration.modification
    eleLis.push(comCla1.type_specifier, ...classInModification(mod?.class_modification, aliEle))
  }
  if (shoCla) { eleLis.push(...shortClass(shoCla, aliEle)) }
  if (conCla) { eleLis.push(...extenedConstrainedClause(conCla, aliEle)) }
  return eleLis
}

/**
 * Get the path of the Modelica file of a class, relative to the root of its library,
 * from its simplified JSON representation: 'A/B/C.mo' for class 'A.B.C',
 * or 'A/B/C/package.mo' if the class was stored in a 'package.mo' file.
 *
 * @param {Object} json simplified JSON representation of a Modelica file
 * @returns {string} relative path
 */
function getClassPathFromJson (json) {
  const specifier = json.stored_class_definitions[0].class_specifier
  const identifier = (specifier.long_class_specifier ?? specifier.short_class_specifier ?? specifier.der_class_specifier).identifier
  const packages = json.within ? json.within.split('.') : []
  return (path.basename(json.modelicaFile ?? '') === 'package.mo')
    ? path.join(...packages, identifier, 'package.mo')
    : path.join(...packages, `${identifier}.mo`)
}

/**
 * Converts json file to modelica output, written to '<outDir>/modelica/<class path>',
 * see 'getClassPathFromJson'.
 *
 * @param jsonFile path to json file to be converted
 * @param outDir output directory, 'current' for the current directory
 * @param rawJson if true, json file is a raw-json output, written to '<outDir>/modelica/<name of jsonFile>.mo';
 *     else simplified json output
 * @returns string content of modelica file
 */
function convertToModelica (jsonFile, outDir, rawJson = false) {
  const fileContent = fs.readFileSync(jsonFile, 'utf8')

  let jsonOutput
  if (rawJson) {
    jsonOutput = JSON.parse(fileContent)[0]
  } else {
    jsonOutput = JSON.parse(fileContent)
  }
  const moOutput = storedDefinition.parse(jsonOutput, rawJson)

  // find the output file path
  const classPath = rawJson ? path.basename(jsonFile).replace(/\.json$/, '.mo') : getClassPathFromJson(jsonOutput)
  const outputFileName = path.join((outDir === 'current') ? process.cwd() : outDir, 'modelica', classPath)
  ut.writeFile(outputFileName, moOutput)
  return moOutput
}

module.exports.getJsons = getJsons
module.exports.convertToModelica = convertToModelica
module.exports.getElementLists = getElementLists
module.exports.isLeftOutOfCdlCheck = isLeftOutOfCdlCheck
module.exports.getUsedClassNames = getUsedClassNames
module.exports.getAliasedClassNames = getAliasedClassNames
module.exports.getUsedFiles = getInstantiatedFile
module.exports.isFollowedForControlsExport = isFollowedForControlsExport
module.exports.isModelicaStandardLibraryFile = isModelicaStandardLibraryFile
