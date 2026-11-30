const jq = require('../lib/jsonquery.js')
const mj = require('../lib/modelicaToJSON.js')
const ut = require('../lib/util.js')
const logger = require('winston')
const fs = require('bluebird').promisifyAll(require('fs'))
const oe = require('./objectExtractor.js')
const cxfExt = require('./cxfExtractor.js')
const path = require('path')
const storedDefinition = require('../json2mo/storedDefinition')

let warnCounter = 0

/**
 * Parses moFiles and returns their JSON representations.
 *
 * @param {Array<string>} moFiles - The list of Modelica files.
 * @param {string} outputFormat - The output format.
 * @param {string} directory - The output directory.
 * @param {boolean} prettyPrint - The flag indicating whether to pretty print the JSON output.
 * @param {boolean} [generateElementary=false] - The flag indicating whether to generate elementary JSON.
 * @param {boolean} [generateCxfCore=false] - The flag indicating whether to generate CXF core JSON.
 * @param {string} mode - Indicates whether to parse a 'cdl' (default) or 'modelica' file with outputFormat='cxf'.
 * @returns {Array<Object>} - An array of JSON objects representing the Modelica files and all used classes.
 */
function getJsons (moFiles, outputFormat, directory, prettyPrint, generateElementary = false, generateCxfCore = false, mode = 'cdl') {
  logger.debug('Entered parser.getJsons.')
  const outDir = (directory === 'current') ? process.cwd() : directory

  // Register the library roots of the input files, derived from their 'within' clause, so that
  // the classes of these libraries are looked up below these roots, and not in the entries of MODELICAPATH.
  // This must be done before parsing, as the input files are parsed together with the classes they use.
  moFiles.forEach((moFile) => ut.addLibraryRoot(moFile))

  const jsons = [] // JSON representations of the Modelica files and all used classes
  if (outputFormat === 'raw-json') {
    moFiles.forEach((moFile) => {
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
      const parsedFiles = []
      moFiles.forEach((moFile) => {
        if ((outputFormat === 'cxf' && generateCxfCore && !moFile.split(path.sep).includes('Validation')) ||
          (outputFormat === 'cxf' && !generateCxfCore) ||
          (outputFormat !== 'cxf')) {
          // get JSON representation of the Modelica file and all used classes and write to file
          const simJson = getSimpleJson(moFile, tempJsonDir, parsedFiles, outDir, prettyPrint, outputFormat, generateElementary, generateCxfCore, mode)
          if (simJson !== null) {
            (
              jsons.push(...simJson)
            )
          }
        }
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
 * Heuristic used in 'modelica' mode to decide whether an instantiated class
 * should be skipped during recursive parsing.
 *
 * CXF export in 'modelica' mode only needs the model under test and the CDL
 * control blocks it instantiates (directly or via an extends clause). Skipping
 * non-control library classes avoids parsing deep, irrelevant dependency trees
 * (e.g. Buildings.Fluid for a fan). A class is skipped when it belongs to the
 * Buildings library or the Modelica Standard Library but not to a Templates,
 * Examples or Controls package. User-defined classes are never skipped.
 *
 * @param {string} filePath - path of an instantiated class's Modelica file.
 * @returns {boolean} - true if the class should NOT be recursively parsed.
 */
function skipInstantiationInModelicaMode (filePath) {
  const tokens = filePath.split(path.sep)
  const inLibrary = tokens.includes('Buildings') || tokens.includes('Modelica')
  if (!inLibrary) {
    return false
  }
  const isControlRelated = tokens.includes('Templates') || tokens.includes('Examples') || tokens.includes('Controls')
  return !isControlRelated
}

/**
 * Generates simplified JSON representation of a Modelica file
 * and write it to file if it does not exist.
 * - This is done recursively for all used classes.
 * - The returned array contains the simplified JSON of *all* instantiated classes,
 *   even the ones that are not parsed in this call.
 * - During this process, all parsed files are stored in the parsedFiles array.
 *
 * @param {string} moFile - The path to the Modelica file.
 * @param {string} tempDir - The temporary directory to store intermediate JSON files.
 * @param {Array<string>} parsedFiles - An array of paths to the parsed files.
 * @param {string} outDir - The output directory for the JSON files.
 * @param {boolean} prettyPrint - Indicates whether the JSON output should be pretty-printed.
 * @param {string} outputFormat - The output format for the generated files.
 * @param {boolean} generateElementary - Indicates whether to generate elementary JSON files.
 * @param {boolean} generateCxfCore - Indicates whether to generate CXF core files.
 * @param {string} mode - Indicates whether to parse a 'cdl' (default) or 'modelica' file with outputFormat='cxf'.
 * @returns {Array<Object>} - An array of JSON objects representing the Modelica file and all used classes.
 */
function getSimpleJson (moFile, tempDir, parsedFiles, outDir, prettyPrint, outputFormat, generateElementary, generateCxfCore, mode) {
  // check if it is in the cdl model, output simplified json, and the file is a cdl elementary block.
  const isElementaryBlockCDL = ut.checkIfCdlElementaryBlockOrPackage(moFile, true)
  if ((isElementaryBlockCDL || moFile.includes('UsersGuide')) && outputFormat === 'json' && mode === 'cdl') {
    return null
  }

  // find the modelica file checksum
  const moChecksum = ut.getMoChecksum(moFile)
  // check if the file should be parsed
  const needParsed = ut.checkIfParse(ut.getOutputFile(moFile, 'json', outDir), moChecksum, moFile)
  // if the file does not need to be parsed, the JSON file can be found in outDir, otherwise create or find it in tempDir
  const outputFileName = (needParsed) ? ut.getOutputFile(moFile, 'json', tempDir) : ut.getOutputFile(moFile, 'json', outDir)

  const jsons = []
  // if the original moFile has no change or the moFile has already been parsed
  if (!needParsed || parsedFiles.includes(moFile)) {
    const jsonOp = JSON.parse(fs.readFileSync(outputFileName, 'utf8'))
    jsons.push(jsonOp)
    parsedFiles.push(jsonOp.fullMoFilePath)
  } else {
    // if the moFile is a package.mo file, retrieve content in the package.order file
    const packageOrder = ut.getPackageOrder(moFile)
    // get the raw-json output: this process will add relative and full modelica file path to the json output
    const rawJson = getRawJson(moFile, 'json')
    Object.assign(rawJson, { checksum: moChecksum })
    const curSimJson = jq.simplifyModelicaJSON(rawJson)
    // Check if the 'defaultComponentName' or 'Documentation' is missing.
    if (outputFormat === 'json' && mode === 'cdl') {
      checkCDLSequence(curSimJson, moFile)
    }
    jsons.push(curSimJson)
    // write names of the class in the package, if it is a package.mo file
    if (packageOrder !== undefined) {
      jsons[0].order = packageOrder
    }
    // write the simplified json output to file
    const out = prettyPrint ? JSON.stringify(jsons[0], null, 2) : JSON.stringify(jsons[0])
    ut.writeFile(outputFileName, out)
    // store the path of the parsed file
    parsedFiles.push(jsons[0].fullMoFilePath)
  }

  // recursively process all instantiated files
  const instantiatedClasses = getInstantiatedFile(jsons[0], moFile)
  let newInstantiatedClasses = instantiatedClasses.filter(function (val) {
    return parsedFiles.indexOf(val) === -1
  })
  // In 'modelica' mode, CXF is exported only for CDL control blocks (found via
  // the __cdl(isControls=true) annotation) and the model instantiating them, so
  // the dependency tree of non-control library components (e.g. a fan from
  // Buildings.Fluid) does not need to be parsed. Skip recursing into Buildings
  // or Modelica Standard Library classes unless they belong to a Templates,
  // Examples or Controls package (which may contain control sequences).
  if (mode === 'modelica') {
    newInstantiatedClasses = newInstantiatedClasses.filter(function (val) {
      return !skipInstantiationInModelicaMode(val)
    })
  }
  if (newInstantiatedClasses !== undefined && newInstantiatedClasses !== null && newInstantiatedClasses.length > 0) {
    newInstantiatedClasses.forEach((element) => {
      const simJson = getSimpleJson(element, tempDir, parsedFiles, outDir, prettyPrint, outputFormat, generateElementary, generateCxfCore, mode)
      if (simJson !== null) {
        jsons.push(...simJson)
      }
    })
  }

  // generate cxf output
  if (outputFormat === 'semantic' || outputFormat === 'cxf') {
    const allObjectsJson = generateAllObjectsJson(jsons[0], moFile, tempDir, prettyPrint, mode)
    if (outputFormat === 'cxf' && mode === 'cdl') {
      generateCxf(allObjectsJson, moFile, tempDir, prettyPrint, generateElementary, generateCxfCore, mode, jsons[0])
    }
  }

  // return array of JSON objects without duplicates
  return ut.getUniqueObjectsFromArray(jsons)
}

function generateAllObjectsJson (jsonOutput, moFile, tempDir, prettyPrint, mode) {
  // instances and connections extraction
  const allObjectsJson = oe.extractAllObjects(jsonOutput, null, mode)
  const allObjectsJsonPath = ut.getOutputFile(moFile, 'objects', tempDir)
  const allObjectsJsonOut = prettyPrint ? JSON.stringify(allObjectsJson, null, 2) : JSON.stringify(allObjectsJson)
  ut.writeFile(allObjectsJsonPath, allObjectsJsonOut)
  return allObjectsJson
}

// Top-level packages of the Modelica Standard Library (MSL), per the official
// repository: https://github.com/modelica/ModelicaStandardLibrary/tree/master/Modelica
// `SIunits` is kept for older MSL versions where it predates `Units`.
const MODELICA_STANDARD_LIBRARY_PACKAGES = new Set([
  'Blocks', 'Clocked', 'ComplexBlocks', 'ComplexMath', 'Constants',
  'Electrical', 'Fluid', 'Icons', 'Magnetic', 'Math', 'Mechanics',
  'Media', 'Resources', 'SIunits', 'StateGraph', 'Thermal', 'Units',
  'UsersGuide', 'Utilities'
])

/**
 * Heuristic check for whether a Modelica file belongs to the Modelica Standard
 * Library (MSL). The MSL root package directory is always named `Modelica`, so
 * we look for a `Modelica` path segment immediately followed by a known
 * top-level MSL package (or the root `package.mo`). Requiring the next segment
 * to be a known package avoids false positives from unrelated directories that
 * merely happen to be named `Modelica`. This inspects the absolute file path
 * and so is independent of where MODELICAPATH points.
 *
 * @param {string} moFile - The path of the Modelica file.
 * @returns {boolean} - True if the file is part of the Modelica Standard Library.
 */
function isModelicaStandardLibraryFile (moFile) {
  const tokens = moFile.split(path.sep)
  const idx = tokens.indexOf('Modelica')
  if (idx === -1) {
    return false
  }
  const next = (tokens[idx + 1] ?? '').replace(/\.mo$/, '')
  // `package` matches the Modelica root package itself (Modelica/package.mo).
  return next === 'package' || MODELICA_STANDARD_LIBRARY_PACKAGES.has(next)
}

function generateCxf (jsonOutput, moFile, tempDir, prettyPrint, generateElementary, generateCxfCore, mode, simplifiedJson) {
  const fileNameTokens = moFile.split('.mo')[0].split(path.sep)
  let outputFilePath

  // CXF is only generated for CDL-compliant files. Modelica Standard Library
  // classes are pulled in only to resolve types; they are not valid CDL and
  // cannot be serialized to CXF, so skip them.
  if (isModelicaStandardLibraryFile(moFile)) {
    return outputFilePath
  }
  const isElementaryBlock = ut.checkIfCdlElementaryBlockOrPackage(moFile, true)

  if (fileNameTokens.includes('CDL')) {
    let cxfGraphJsonLd
    if ((isElementaryBlock && (generateCxfCore || generateElementary)) || (!isElementaryBlock)) {
      const instances = jsonOutput.instances
      const requiredReferences = jsonOutput.requiredReferences
      const blockName = moFile.split(path.sep)[moFile.split(path.sep).length - 1].split('.mo')[0]
      cxfGraphJsonLd = Object.assign({}, cxfGraphJsonLd, cxfExt.getCxfGraph(instances, requiredReferences, blockName, generateElementary, generateCxfCore, simplifiedJson))
    }
    if (cxfGraphJsonLd !== undefined && cxfGraphJsonLd !== null) {
      const cxfCoreGraphJsonLdOut = prettyPrint ? JSON.stringify(cxfGraphJsonLd, null, 2) : JSON.stringify(cxfGraphJsonLd)
      const cxfCorePath = ut.getOutputFile(moFile, 'cxf', tempDir)
      ut.writeFile(cxfCorePath, cxfCoreGraphJsonLdOut)
    }
  } else {
    const instances = jsonOutput.instances
    const requiredReferences = jsonOutput.requiredReferences
    const blockName = moFile.split(path.sep)[moFile.split(path.sep).length - 1].split('.mo')[0]
    const cxfGraphJsonLd = cxfExt.getCxfGraph(instances, requiredReferences, blockName, generateElementary, generateCxfCore, simplifiedJson)
    if (cxfGraphJsonLd !== undefined && cxfGraphJsonLd !== null && Object.keys(cxfGraphJsonLd).length > 0) {
      const cxfGraphJsonLdOut = prettyPrint ? JSON.stringify(cxfGraphJsonLd, null, 2) : JSON.stringify(cxfGraphJsonLd)
      const cxfPath = ut.getOutputFile(moFile, 'cxf', tempDir)
      ut.writeFile(cxfPath, cxfGraphJsonLdOut)
      return cxfPath
    } else {
      // TODO: only extract CDL instances
      // console.log(`${moFile} not a valid CDL file. Not generating CXF`)
    }
  }
}

/**
 * Get array of instantiated classes
 *
 * @param data simplied json output
 */
function getInstantiatedFile (data, moFile) {
  const within = data.within
  const claDef = data.stored_class_definitions
  let insCla = []
  claDef.forEach(function (obj) {
    const claLis = instantiatedClass(within, obj, moFile)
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
 */
function instantiatedClass (within, claDef, moFile) {
  const claSpe = claDef.class_specifier
  const longCla = claSpe.long_class_specifier
  if (longCla) {
    const comp = longCla.composition
    if (!comp) {
      return null
    }
    const iniEleLis = comp.element_list
    const eleSec = comp.element_sections
    // Find public and protected element
    const pubEleLis = []
    const proEleLis = []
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
    Array.prototype.push.apply(pubEleLis, iniEleLis)
    // Find all instantiated classes
    const pubInstances = (pubEleLis.length > 0) ? searchInstances(pubEleLis) : null
    const proInstances = (proEleLis.length > 0) ? searchInstances(proEleLis) : null
    // Find all instantiated classes file path
    const pubInstancesFile = pubInstances ? instanceFilePath(pubInstances, within, moFile) : []
    const proInstancesFile = proInstances ? instanceFilePath(proInstances, within, moFile) : []
    let instantitatedFiles = pubInstancesFile.concat(proInstancesFile)
    // iteratively remove duplicate elements
    if (instantitatedFiles.length > 0) {
      instantitatedFiles = instantitatedFiles.filter(function (item, pos) { return instantitatedFiles.indexOf(item) === pos })
      return instantitatedFiles
    } else {
      return null
    }
  } else {
    return null
  }
}

/**
 * Return list of the path of the instantiated classes
 *
 * @param claObj object of instantiated classes
 * @param within value of within object
 * @returns list of the file paths of the instantiated classes
 */
function instanceFilePath (claObj, within, moFile) {
  let fullList = []
  const impCla = claObj.import_instance
  const extCla = claObj.extends_instance
  const conCla = claObj.constrained_instance
  const comCla = claObj.component_instance
  const insInMod = claObj.instance_in_modification
  Array.prototype.push.apply(fullList, impCla)
  Array.prototype.push.apply(fullList, extCla)
  Array.prototype.push.apply(fullList, conCla)
  Array.prototype.push.apply(fullList, comCla)
  Array.prototype.push.apply(fullList, insInMod)
  // iteratively remove duplicate elements
  fullList = fullList.filter(function (item, pos) { return fullList.indexOf(item) === pos })
  // search file full path
  const filePath = ut.searchPath(fullList, within, moFile)
  return filePath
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
  eleLis.forEach(function (ele) {
    const importCla = ele.import_clause
    if (importCla) { impEle.push(importCla.name) }
    const extendsCla = ele.extends_clause
    if (extendsCla) {
      Array.prototype.push.apply(extEle, extenedConstrainedClause(extendsCla))
    }
    const constrainingCla = ele.constraining_clause
    if (constrainingCla) {
      Array.prototype.push.apply(conEle, extenedConstrainedClause(constrainingCla))
    }
    const componentCla = ele.component_clause
    if (componentCla) {
      comEle.push(componentCla.type_specifier)
      const comList = componentCla.component_list
      comList.forEach(function (obj) {
        if (obj.declaration.modification && obj.declaration.modification.class_modification) {
          Array.prototype.push.apply(claModEle, classInModification(obj.declaration.modification.class_modification))
        }
      })
    }
  })
  return Object.assign(
    { import_instance: impEle },
    { extends_instance: extEle },
    { constrained_instance: conEle },
    { component_instance: comEle },
    { instance_in_modification: claModEle }
  )
}

/**
 * Return the array of instantiated class by extends and constrained_clause
 *
 * @param extConCla extends or constrained_clause object
 */
function extenedConstrainedClause (extConCla) {
  const eleLis = []
  eleLis.push(extConCla.name)
  if (extConCla.class_modification) {
    Array.prototype.push.apply(eleLis, classInModification(extConCla.class_modification))
  }
  return eleLis
}

/**
 * Return the array of instantiated class by the class_modification
 *
 * @param claMod class_modification object
 */
function classInModification (claMod) {
  const claModEle = []
  if (claMod !== '()') {
    claMod.forEach(function (ele) {
      const eleModRep = ele.element_modification_or_replaceable
      if (eleModRep && eleModRep.element_replaceable) {
        Array.prototype.push.apply(claModEle, elementReplaceable(eleModRep.element_replaceable))
      }
      const eleRed = ele.element_redeclaration
      if (eleRed) {
        const eleComCla1 = eleRed.component_clause1
        if (eleComCla1) {
          claModEle.push(eleComCla1.type_specifier)
        }
        const eleRep = eleRed.element_replaceable
        if (eleRep) {
          Array.prototype.push.apply(claModEle, elementReplaceable(eleRep))
        }
      }
    })
  }
  return claModEle
}

/**
 * Return the array of instantiated class by the element_replaceable
 *
 * @param eleRep element_replaceable object
 */
function elementReplaceable (eleRep) {
  const eleLis = []
  const comCla1 = eleRep.component_clause1
  const conCla = eleRep.constraining_clause
  if (comCla1) { eleLis.push(comCla1.type_specifier) }
  if (conCla) { eleLis.push(conCla.name) }
  return eleLis
}

/**
 * Converts json file to modelica output
 * @param jsonFile path to json file to be converted
 * @param rawJson if true, json file is a raw-json output; else simplified json output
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
  const outputFileName = ut.getOutputFile(jsonFile, 'modelica', outDir)
  ut.writeFile(outputFileName, moOutput)
  return moOutput
}

/**
 * Check in the CDL sequence if there is missing defaultComponentName or Documentation.
 * @param {object} jsonOutput Simplified json output
 * @param {String} moFile The path to the Modelica file
 */
function checkCDLSequence (jsonOutput, moFile) {
  const pathArray = moFile.split(path.sep)
  if (pathArray.includes('package.mo') || pathArray.includes('Modelica')) {
    return
  }
  const longClassAnnotation = jq.getProperty(['stored_class_definitions', 0, 'class_specifier', 'long_class_specifier', 'composition', 'annotation'], jsonOutput)
  if (longClassAnnotation !== null) {
    const eleModNam = []
    longClassAnnotation.forEach((element) => {
      const eleNam = jq.getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], element)
      if (eleNam !== null) {
        eleModNam.push(eleNam)
      }
    })
    const missDefNam = !eleModNam.includes('defaultComponentName')
    if (missDefNam && !(pathArray.includes('Validation') || pathArray.includes('Examples'))) {
      console.warn(moFile, 'does not have "defaultComponentName".')
      warnCounter = warnCounter + 1
    }
    const missDoc = !eleModNam.includes('Documentation')
    if (missDoc) {
      console.warn(moFile, 'does not have "Documentation" section.')
      warnCounter = warnCounter + 1
    }
  }
}

module.exports.getJsons = getJsons
module.exports.convertToModelica = convertToModelica
Object.defineProperty(module.exports, 'warnCounter', { get: () => warnCounter })
