'use strict'
const as = require('assert')
const mo = require('mocha')
const os = require('os')
const path = require('path')
const pa = require('../lib/parser')
const ut = require('../lib/util')
const Promise = require('bluebird')
const fs = Promise.promisifyAll(require('fs'))
const glob = require('glob-promise')
const logger = require('winston')
const se = require('../lib/semanticExtractor.js')
const ce = require('../lib/cxfExtractor.js')
const rdflib = require('rdflib')

logger.configure({
  transports: [
    new logger.transports.Console(),
    new logger.transports.File({ filename: 'tests.log' })
  ],
  handleExceptions: true,
  humanReadableUnhandledException: true
})
logger.cli()

logger.level = 'error'

/** Function to get all the Modelica files to be tested
  */
const getIntFiles = function (mode = 'cdl') {
  let pattern
  if (mode === 'cdl') {
    pattern = path.join(__dirname, 'FromModelica', '*.mo')
    const filesToExclude = [
      path.join(__dirname, 'FromModelica', 'ExtendsClause_2.mo'),
      path.join(__dirname, 'FromModelica', 'ExtendsClause_3.mo')
    ]
    const allFiles = glob.sync(pattern)
    // Top-level class without within clause
    allFiles.push(path.join(__dirname, 'TopLevel', 'NoWithin.mo'))
    return allFiles.filter(f => !filesToExclude.includes(f))
  } else if (mode === 'modelica') {
    // CDL control blocks instantiated within (non-CDL) Modelica models. These
    // live in the ModelicaMode package and are parsed in 'modelica' mode so the
    // generic recursion does not descend into heavy non-CDL dependency trees.
    return [
      path.join(__dirname, 'ModelicaMode', 'ModelWithControlsBlock.mo'),
      path.join(__dirname, 'ModelicaMode', 'ModelWithControlsBlock2.mo')
    ]
  }
}

/**
 * Parse a JSON-LD string into a sorted array of canonical triple strings.
 *
 * rdflib fully expands every IRI using the document's own @context, so the
 * result is independent of which prefixes were used in the serialization
 * (e.g. `S231:Block` and `http://data.ashrae.org/S231#Block`, or an
 * abbreviated `exa:Foo` vs a full `http://example.org#Foo`, all collapse to
 * the same triples). CXF documents contain no blank nodes (every node has an
 * explicit @id), so two graphs are equal iff their triple sets are equal.
 *
 * rdflib's JSON-LD parsing is asynchronous (the statements are only available
 * once the callback fires), so this returns a Promise.
 *
 * @param {string} jsonldString - The raw JSON-LD document content.
 * @returns {Promise<string[]>} Sorted canonical triples.
 */
function cxfTriples (jsonldString) {
  return new Promise((resolve, reject) => {
    const graph = rdflib.graph()
    rdflib.parse(jsonldString, graph, 'http://example.org/cxf-comparison', 'application/ld+json', (err) => {
      if (err) {
        reject(err)
        return
      }
      resolve(graph.statements.map(st => {
        const o = st.object
        const datatype = (o.termType === 'Literal' && o.datatype) ? o.datatype.value : ''
        const language = (o.termType === 'Literal' && o.language) ? o.language : ''
        return [st.subject.value, st.predicate.value, o.termType, o.value, datatype, language].join(' | ')
      }).sort())
    })
  })
}

/**
 * Assert that two CXF JSON-LD documents describe the same RDF graph, ignoring
 * prefix/serialization differences. On failure it reports the diverging
 * triples instead of an opaque string mismatch.
 *
 * @param {string} actualString - Generated JSON-LD content.
 * @param {string} expectedString - Reference JSON-LD content.
 * @param {string} message - Assertion message prefix.
 */
async function assertCxfGraphsEqual (actualString, expectedString, message) {
  const actual = await cxfTriples(actualString)
  const expected = await cxfTriples(expectedString)
  // A valid CXF document always yields at least one triple (the block's type).
  // Guard against a silent parse failure making two empty graphs trivially equal.
  as.ok(expected.length > 0, message + '\n  reference graph parsed to 0 triples (parse failure?)')
  const actualSet = new Set(actual)
  const expectedSet = new Set(expected)
  const onlyInActual = actual.filter(t => !expectedSet.has(t))
  const onlyInExpected = expected.filter(t => !actualSet.has(t))
  as.deepEqual(
    { onlyInActual, onlyInExpected },
    { onlyInActual: [], onlyInExpected: [] },
    message +
      '\n  ' + onlyInActual.length + ' triple(s) only in actual, ' + onlyInExpected.length + ' only in expected.' +
      (onlyInActual.length ? '\n  e.g. only in actual:   ' + onlyInActual[0] : '') +
      (onlyInExpected.length ? '\n  e.g. only in expected: ' + onlyInExpected[0] : '')
  )
}

/** Function that checks parsing from Modelica to JSON, in 'cdl' parsing mode
  */
const checkCdlJSON = function (outFormat, extension, message) {
  const mode = 'cdl'
  // process.env.MODELICAPATH = __dirname
  mo.it(message, () => {
    // mo files array to be tested.
    const testMoFilesTemp = getIntFiles(mode)
    const testMoFiles = testMoFilesTemp.filter(function (obj) {
      return !obj.includes('Extends')
    })
    // Name of subpackage to store json output files
    const subPackName = (outFormat === 'raw-json' ? 'raw-json' : 'json')
    // When parsing mode is 'cdl', the moFiles should feed into parser one-by-one
    const testOutputDir = path.join(process.cwd(), subPackName)
    // If the test output folder exists, it should be deleted so each test will generate new outputs.
    if (fs.existsSync(testOutputDir)) {
      ut.removeDir(testOutputDir)
    }
    const expectedOutputPath = path.join(process.cwd(), 'test', 'reference')

    testMoFiles.forEach(fil => {
      // 'fil.split()' changes string 'fil' to be string array with single element
      // 'fil' is like '<repo>/test/FromModelica/***.mo'
      // const jsonNewCDL = pa.getJSON(fil.split(), mode, outFormat)
      pa.getJsons([fil], { outputFormat: outFormat })
      // Path of the output file relative to the output directory, such as 'FromModelica/***.json'
      const relOutputFile = ut.getRelativePath(fil).replace(/\.mo$/, extension)
      const jsonNewCDLFile = path.join(testOutputDir, relOutputFile)

      // Read the stored json representation from disk
      // It's like '<repo>/test/reference/json/FromModelica/***.json'
      const oldFilCDL = path.join(expectedOutputPath, subPackName, relOutputFile)

      // Read the old json
      const neCDL = JSON.parse(fs.readFileSync(jsonNewCDLFile, 'utf8'))
      const oldCDL = JSON.parse(fs.readFileSync(oldFilCDL, 'utf8'))

      // Update the path to be relative to the project home.
      // This is needed for the regression tests to be portable.
      if (oldCDL.modelicaFile) {
        oldCDL.fullMoFilePath = oldCDL.modelicaFile.split('modelica-json/')[1]
      }
      if (neCDL.modelicaFile) {
        neCDL.fullMoFilePath = neCDL.modelicaFile.split('modelica-json/')[1]
      }
      const tempOld = JSON.stringify(oldCDL)
      const tempNew = JSON.stringify(neCDL)

      as.notEqual(tempOld, undefined, 'JSON is undefined')
      as.deepEqual(tempNew, tempOld, 'JSON result differs for ' + oldFilCDL)
    })
    ut.removeDir(testOutputDir)
  })
}

/** Function that checks parsing from Modelica to JSON, in 'modelica' parsing mode
  */
const checkModJSON = function (outFormat, extension, message) {
  const mode = 'modelica'
  // process.env.MODELICAPATH = __dirname
  mo.it(message, () => {
    // mo files package to be tested
    // const testMoFilesTemp = getIntFiles(mode)
    const testMoFiles = getIntFiles(mode)

    // Name of subpackage to store json output files
    const subPackName = (outFormat === 'raw-json' ? 'raw-json' : 'json')
    // When parsing mode is 'modelica', the moFiles should feed into parser in package
    const testOutputDir = path.join(process.cwd(), subPackName)
    // If the test output folder exists, it should be deleted so each test will generate new outputs.
    if (fs.existsSync(testOutputDir)) {
      ut.removeDir(testOutputDir)
    }
    // const jsonNewMOD = pa.getJSON(testMoFiles, mode, outFormat)
    pa.getJsons(testMoFiles, { outputFormat: outFormat })
    // const pattern = path.join('test', 'ModelicaMode', 'ModelWithControlsBlock*.mo')
    const files = getIntFiles(mode)
    const expectedOutputPath = path.join(process.cwd(), 'test', 'reference')

    for (let i = 0; i < files.length; i++) {
      const idx2 = files[i].lastIndexOf(path.sep)
      const fileNameMOD = files[i].slice(idx2 + 1, -3) + extension
      const oldFileMOD = path.join(expectedOutputPath, subPackName, 'ModelicaMode', fileNameMOD)
      // Read the old json
      const jsonOldMOD = JSON.parse(fs.readFileSync(oldFileMOD, 'utf8'))

      if (jsonOldMOD.modelicaFile) {
        jsonOldMOD.fullMoFilePath = jsonOldMOD.modelicaFile.split('modelica-json/')[1]
      }
      const jsonNewMOD = path.join(process.cwd(), subPackName, 'ModelicaMode', fileNameMOD)
      const neMOD = JSON.parse(fs.readFileSync(jsonNewMOD, 'utf8'))
      if (neMOD.modelicaFile) {
        neMOD.fullMoFilePath = neMOD.modelicaFile.split('modelica-json/')[1]
      }

      const tempOld = JSON.stringify(jsonOldMOD)
      const tempNew = JSON.stringify(neMOD)
      as.notEqual(tempOld, undefined, 'JSON is undefined')
      as.deepEqual(tempNew, tempOld, 'JSON result differs for ' + oldFileMOD)
    }
    ut.removeDir(testOutputDir)
  })
}

/** Function that checks parsing from Modelica to Objects Json, in 'modelica' parsing mode
  */
const checkObjectsJSON = function (outFormat, extension, message) {
  // process.env.MODELICAPATH = __dirname
  mo.it(message, () => {
    // mo files package to be tested
    // const testMoFilesTemp = getIntFiles(mode)
    // const testMoFiles = ut.getMoFiles(testMoFilesTemp)
    const testMoFiles = ut.getMoFiles(path.join(__dirname, 'FromModelica'))
    // Top-level class without within clause
    testMoFiles.push(path.join(__dirname, 'TopLevel', 'NoWithin.mo'))

    // Name of subpackage to store json output files
    const subPackName = 'objects'
    const testOutputDir = path.join(process.cwd(), subPackName)
    // When parsing mode is 'modelica', the moFiles should feed into parser in package
    // const jsonNewMOD = pa.getJSON(testMoFiles, mode, outFormat)
    if (fs.existsSync(testOutputDir)) {
      ut.removeDir(testOutputDir)
    }
    pa.getJsons(testMoFiles, { outputFormat: 'objects' })
    const pattern = path.join('test', 'FromModelica', '*.mo')
    const files = glob.sync(pattern).concat(path.join('test', 'TopLevel', 'NoWithin.mo'))
    const expectedOutputPath = path.join(process.cwd(), 'test', 'reference', subPackName)
    const actualOutputPath = testOutputDir

    for (let i = 0; i < files.length; i++) {
      if (outFormat === 'semantic') {
        se.getSemanticInformation(files[i], process.cwd(), path.join(process.cwd(), 'semantic'))
      }

      // Path of the output file relative to the output directory, such as 'FromModelica/***.json'
      const fileNameMOD = ut.getRelativePath(files[i]).replace(/\.mo$/, extension)
      const oldFileMOD = path.join(expectedOutputPath, fileNameMOD)
      // Read the old json
      const jsonOldMOD = JSON.parse(fs.readFileSync(oldFileMOD, 'utf8'))
      const oldInstances = jsonOldMOD.instances
      for (const oldInstanceId in oldInstances) {
        if ('fullMoFilePath' in oldInstances[oldInstanceId] && oldInstances[oldInstanceId].fullMoFilePath !== undefined) {
          oldInstances[oldInstanceId].fullMoFilePath = 'samMoFile'
        }
      }
      jsonOldMOD.instances = oldInstances

      const jsonNewMOD = path.join(actualOutputPath, fileNameMOD)
      const neMOD = JSON.parse(fs.readFileSync(jsonNewMOD, 'utf8'))
      const newInstances = neMOD.instances
      for (const newInstanceId in newInstances) {
        if ('fullMoFilePath' in newInstances[newInstanceId] && newInstances[newInstanceId].fullMoFilePath !== undefined) {
          newInstances[newInstanceId].fullMoFilePath = 'samMoFile'
        }
      }
      neMOD.instances = newInstances

      const tempOld = JSON.stringify(jsonOldMOD)
      const tempNew = JSON.stringify(neMOD)
      as.notEqual(tempOld, undefined, 'JSON is undefined')
      as.deepEqual(tempNew, tempOld, 'JSON result differs for ' + oldFileMOD)
    }

    // This has been hardcoded
    const expectedSemanticOutputPath = path.join(process.cwd(), 'test', 'reference', 'semantic')
    const expectedBrickPath = path.join(expectedSemanticOutputPath, 'Brick', '1.3', 'FromModelica')
    const expectedEnPath = path.join(expectedSemanticOutputPath, 'en', 'FromModelica')

    const actualSemanticOutputPath = path.join(process.cwd(), 'semantic')
    const actualBrickPath = path.join(actualSemanticOutputPath, 'Brick', '1.3', 'FromModelica')
    const actualEnPath = path.join(actualSemanticOutputPath, 'en', 'FromModelica')

    const semanticFiles = {}
    // semanticFiles[path.join(expectedBrickPath, 'MyControllerWithSemantics.ttl')] = path.join(actualBrickPath, 'MyControllerWithSemantics.ttl')
    semanticFiles[path.join(expectedBrickPath, 'SubControllerWithSemantics.ttl')] = path.join(actualBrickPath, 'SubControllerWithSemantics.ttl')
    semanticFiles[path.join(expectedEnPath, 'MyControllerWithSemantics.txt')] = path.join(actualEnPath, 'MyControllerWithSemantics.txt')

    for (const expectedFileName in semanticFiles) {
      const actualFileName = semanticFiles[expectedFileName]
      const expectedFile = fs.readFileSync(expectedFileName, 'utf8')
      const actualFile = fs.readFileSync(actualFileName, 'utf8')
      as.deepEqual(actualFile, expectedFile, 'Semantic File result differs for ' + actualFileName)
    }
    ut.removeDir(testOutputDir)
    ut.removeDir(actualSemanticOutputPath)
    // delete new json output files
    const jsonOutputDir = path.join(process.cwd(), 'json')
    if (fs.existsSync(jsonOutputDir)) {
      ut.removeDir(jsonOutputDir)
    }
  })
}

/** Function that checks parsing from Modelica to Objects Json, in 'modelica' parsing mode
  */
const checkCxfJson = function (outFormat, extension, message) {
  const mode = 'cdl'
  // process.env.MODELICAPATH = __dirname
  mo.it(message, async () => {
    // mo files package to be tested
    // const testMoFilesTemp = getIntFiles(mode)
    // const testMoFiles = ut.getMoFiles(testMoFilesTemp)
    const testMoFiles = getIntFiles(mode)

    // Name of subpackage to store json output files
    const subPackName = 'cxf'
    // When parsing mode is 'modelica', the moFiles should feed into parser in package
    // const jsonNewMOD = pa.getJSON(testMoFiles, mode, outFormat)
    const testOutputDir = path.join(process.cwd(), subPackName)
    if (fs.existsSync(testOutputDir)) {
      ut.removeDir(testOutputDir)
    }
    pa.getJsons(testMoFiles, { outputFormat: 'cxf' })
    const files = getIntFiles(mode)
    const filesToExclude = [
      path.join('test', 'FromModelica', 'ExtendsClause_2.mo'),
      path.join('test', 'FromModelica', 'ExtendsClause_3.mo')
    ]
    const expectedOutputPath = path.join(process.cwd(), 'test', 'reference', subPackName)
    const actualOutputPath = path.join(process.cwd(), subPackName)

    for (let i = 0; i < files.length; i++) {
      // Path of the output file relative to the output directory, such as 'FromModelica/***.jsonld'
      const fileNameMOD = ut.getRelativePath(files[i]).replace(/\.mo$/, extension)
      if (!filesToExclude.includes(files[i])) {
        const oldFileMOD = path.join(expectedOutputPath, fileNameMOD)
        const jsonNewMOD = path.join(actualOutputPath, fileNameMOD)
        // Compare the generated and reference CXF as RDF graphs so that
        // differences in how IRIs are abbreviated (prefixes / @context) are
        // ignored and only the actual triples are compared.
        const expectedString = fs.readFileSync(oldFileMOD, 'utf8')
        const actualString = fs.readFileSync(jsonNewMOD, 'utf8')
        as.notEqual(expectedString, undefined, 'JSON is undefined')
        await assertCxfGraphsEqual(actualString, expectedString, 'CXF graph differs for ' + oldFileMOD)
      } else {
        const jsonLdPath = path.join(actualOutputPath, fileNameMOD)
        as.throws(function () { fs.readFileSync(jsonLdPath, 'utf8') }, Error, 'Error should be thrown for CXF generation of' + jsonLdPath)
      }
    }
    ut.removeDir(testOutputDir)
    // delete new json output files
    const jsonOutputDir = path.join(process.cwd(), 'json')
    if (fs.existsSync(jsonOutputDir)) {
      ut.removeDir(jsonOutputDir)
    }
    // delete new objects output files
    const objectsOutputDir = path.join(process.cwd(), 'objects')
    if (fs.existsSync(objectsOutputDir)) {
      ut.removeDir(objectsOutputDir)
    }
  })
}

async function checkCxfCoreGeneration () {
  const cdlPath = path.join('Buildings', 'Controls', 'OBC', 'CDL')
  // The validation models are not included, as with the output 'cxf-core'.
  const isValidation = ut.getExcludeFilter(['**.Validation'])
  const testMoFiles = ut.getMoFiles(cdlPath).filter(moFile => !isValidation(ut.getClassName(moFile)))

  const cxfTestOutputDir = path.join(process.cwd(), 'cxf')
  // If the test output folder exists, it should be deleted so each test will generate new outputs.
  if (fs.existsSync(cxfTestOutputDir)) {
    ut.removeDir(cxfTestOutputDir)
  }
  pa.getJsons(testMoFiles, { outputFormat: 'cxf', prettyPrint: true })
  const cxfFiles = testMoFiles.map(moFile => ut.getOutputFile(moFile, 'cxf', process.cwd())).filter(file => fs.existsSync(file))
  ce.getCxfCore(cxfFiles, path.join(process.cwd(), 'cxf', 'CXF-Core.jsonld'), true)

  const actualOutputCxfCorePath = path.join(process.cwd(), 'cxf', 'CXF-Core.jsonld')
  const actualOutputCxfCore = fs.readFileSync(actualOutputCxfCorePath, 'utf8')

  const refOutputCxfCorePath = path.join(process.cwd(), 'test', 'reference', 'cxf-core', 'CXF-Core.jsonld')
  const refOutputCxfCore = fs.readFileSync(refOutputCxfCorePath, 'utf8')

  // Compare as RDF graphs so prefix/serialization differences are ignored.
  await assertCxfGraphsEqual(actualOutputCxfCore, refOutputCxfCore, 'CXF-Core.jsonld different for generated file=' + actualOutputCxfCorePath + ' and reference file=' + refOutputCxfCorePath)
  ut.removeDir(cxfTestOutputDir)
  // delete new json output files
  const jsonOutputDir = path.join(process.cwd(), 'json')
  if (fs.existsSync(jsonOutputDir)) {
    ut.removeDir(jsonOutputDir)
  }
  // delete new objects output files
  const objectsOutputDir = path.join(process.cwd(), 'objects')
  if (fs.existsSync(objectsOutputDir)) {
    ut.removeDir(objectsOutputDir)
  }
}

/** Function that checks CXF export from a Modelica file in 'modelica' parsing
  * mode (i.e. a CDL control block instantiated within a non-CDL Modelica model
  * and marked with __cdl(isControls=true)). The export produces CXF for the
  * enclosing model and for the control block class. The control block may be a
  * direct component instance or one redeclared in an extends clause (template).
  *
  * @param message test description
  * @param moFilePath path to the top-level Modelica file
  * @param outputFiles list of generated CXF files (relative to the cxf output
  *   directory) to compare against the committed references
  */
function checkCxfFromModelica (message, moFilePath, outputFiles) {
  mo.it(message, () => {
    const moFiles = ut.getMoFiles(moFilePath)
    pa.getJsons(moFiles, { outputFormat: 'objects', prettyPrint: true, isFollowed: pa.isFollowedForControlsExport })
    ce.getCxfFromModelica(moFiles[0], 'current', true)

    for (let i = 0; i < outputFiles.length; i++) {
      const actualPath = path.join(process.cwd(), 'cxf', outputFiles[i])
      const refPath = path.join(process.cwd(), 'test', 'reference', 'cxf', outputFiles[i])
      const actual = JSON.stringify(JSON.parse(fs.readFileSync(actualPath, 'utf8')))
      const ref = JSON.stringify(JSON.parse(fs.readFileSync(refPath, 'utf8')))
      as.notEqual(ref, undefined, 'Reference CXF is undefined')
      as.deepEqual(actual, ref, 'CXF result differs for ' + refPath)
    }
  })
}

mo.describe('parser.js', function () {
  mo.describe('Testing Modelica to raw-json using CDL files', function () {
    checkCdlJSON('raw-json', '.json', 'Testing unmodified json for equality, "cdl" mode')
  })
  mo.describe('Testing Modelica to raw-json using modelica files', function () {
    checkModJSON('raw-json', '.json', 'Testing unmodified json for equality, "modelica" mode')
  })
  mo.describe('Testing Modelica to JSON using CDL files', function () {
    checkCdlJSON('json', '.json', 'Testing json for equality, "cdl" mode')
  })
  mo.describe('Testing Modelica to JSON using modelica files', function () {
    checkModJSON('json', '.json', 'Testing json for equality, "modelica" mode')
  })
  mo.describe('Testing parse from Modelica to Objects Json', function () {
    checkObjectsJSON('semantic', '.json', 'Testing json for equality, "cdl" mode')
  })
  mo.describe('Testing parse from Modelica to CXF JsonLD', function () {
    checkCxfJson('cxf', '.jsonld', 'Testing json for equality, "cdl" mode')
  })
  mo.describe('Testing CXF-Core.jsonld generation', function () {
    mo.it('check CXF-Core.jsonld generation and comparison', async () => {
      await checkCxfCoreGeneration()
    })
  })
  mo.describe('Testing CXF export from Modelica models ("modelica" mode)', function () {
    // Each entry is a valid model in the ModelicaMode package together with the
    // CXF files its export produces (the enclosing model and the CDL control
    // block class). Covers controllers redeclared in an extends clause
    // (templates), a direct control instance, and a control instance nested in
    // a sub-model.
    const cases = [
      {
        message: 'template redeclaring its control block to G36 in an extends clause',
        moFile: 'VAVBoxCoolingOnly.mo',
        outputs: ['VAVBoxCoolingOnly.jsonld', 'G36VAVBoxCoolingOnly.jsonld']
      },
      {
        message: 'template redeclaring its control block to an open loop controller',
        moFile: 'VAVBoxCoolingOnlyOpenLoop.mo',
        outputs: ['VAVBoxCoolingOnlyOpenLoop.jsonld', 'OpenLoopVAVBoxCoolingOnly.jsonld']
      },
      {
        message: 'a control block instance within a Modelica model',
        moFile: 'ModelWithControlsBlock.mo',
        outputs: ['ModelWithControlsBlock.jsonld', 'SubControllerForControlsExport.jsonld']
      },
      {
        message: 'a control block instance nested within a sub-model',
        moFile: 'ModelWithControlsBlock2.mo',
        outputs: ['ModelWithControlsBlock2.jsonld', 'SubControllerForControlsExport.jsonld']
      }
    ]
    cases.forEach(({ message, moFile, outputs }) => {
      checkCxfFromModelica(
        'Testing CXF from ' + message,
        path.join('test', 'ModelicaMode', moFile),
        outputs.map(o => path.join('ModelicaMode', o))
      )
    })
  })
  mo.describe('Testing the arguments of getJsons', function () {
    const moFile = path.join(__dirname, 'FromModelica', 'Enable.mo')
    const fails = (call, message) => as.throws(call, error => error instanceof TypeError && message.test(error.message))

    mo.it('rejects the former positional signature', function () {
      // getJsons(moFiles, outputFormat, directory, prettyPrint) used to write the default output, JSON,
      // to the current directory, whatever the output format.
      fails(() => pa.getJsons([moFile], 'cxf', 'current', true), /takes the options as an object.*not the string 'cxf'/)
      fails(() => pa.getJsons([moFile], 'cxf'), /not the string 'cxf'/)
      fails(() => pa.getJsons([moFile], { outputFormat: 'cxf' }, 'current'), /no more arguments, not 1 more/)
    })

    mo.it('rejects options that are not an object', function () {
      fails(() => pa.getJsons([moFile], null), /not null/)
      fails(() => pa.getJsons([moFile], ['cxf']), /not an array/)
      fails(() => pa.getJsons([moFile], true), /not a value of type boolean/)
    })

    mo.it('rejects unknown and misspelled options', function () {
      fails(() => pa.getJsons([moFile], { outputformat: 'cxf' }), /Unknown option\(s\) outputformat of getJsons/)
      fails(() => pa.getJsons([moFile], { mode: 'cdl', generateElementary: true }), /Unknown option\(s\) mode, generateElementary/)
    })

    mo.it('rejects Modelica files that are not an array', function () {
      fails(() => pa.getJsons(moFile, { outputFormat: 'cxf' }), /Modelica files as an array, not the string/)
    })

    mo.it('accepts no options, undefined options and an empty object', function () {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'getJsons-'))
      const cwd = process.cwd()
      try {
        process.chdir(directory)
        for (const options of [[], [undefined], [{}]]) {
          as.ok(pa.getJsons([moFile], ...options).some(json => json.fullMoFilePath === moFile))
        }
      } finally {
        process.chdir(cwd)
        fs.rmSync(directory, { recursive: true, force: true })
      }
    })
  })
  mo.describe('Testing call to getJsons', function () {
    const moFile = path.join(path.join(__dirname, 'FromModelica', 'Enable.mo'))
    const jsons = pa.getJsons([moFile])
    mo.it('Checking the Modelica class names in the returned array', function () {
      // full class names are generated by string replacement in the modelica file path
      const classNames = jsons.map(({ modelicaFile }) => modelicaFile).map(
        (el) => el.replace(/\//g, '.').replace(/\.mo/, '').replace(/^.*\.Buildings\./, 'Buildings.'))
      const classNamesRef = [
        'FromModelica.Enable',
        'Buildings.Controls.OBC.CDL.Interfaces.RealInput',
        'Buildings.Controls.OBC.CDL.Interfaces.BooleanInput',
        'Buildings.Controls.OBC.CDL.Interfaces.IntegerInput',
        'Buildings.Controls.OBC.CDL.Interfaces.RealOutput',
        'Buildings.Controls.OBC.CDL.Logical.TrueFalseHold',
        'Buildings.Controls.OBC.CDL.Interfaces.BooleanOutput',
        'Buildings.Controls.OBC.CDL.Logical.And',
        'Buildings.Controls.OBC.CDL.Reals.Subtract',
        'Buildings.Controls.OBC.CDL.Reals.Hysteresis',
        'Buildings.Controls.OBC.CDL.Reals.Switch',
        'Buildings.Controls.OBC.CDL.Logical.Not',
        'Buildings.Controls.OBC.CDL.Integers.Equal',
        'Buildings.Controls.OBC.CDL.Logical.TrueDelay',
        'Buildings.Controls.OBC.CDL.Integers.Sources.Constant',
        'Buildings.Controls.OBC.CDL.Interfaces.IntegerOutput',
        'Buildings.Controls.OBC.CDL.Logical.Sources.Constant',
        'Buildings.Controls.OBC.CDL.Logical.Or'
      ]
      as.deepStrictEqual(
        JSON.stringify(classNames.sort()),
        JSON.stringify(classNamesRef.sort()),
        `Processing ${moFile} with getJsons returned the wrong class names`)
    })
  })
  mo.describe('Testing library root of the input files', function () {
    mo.it('Checking that the library root is derived from the within clause of the input file', function () {
      // The library is not on MODELICAPATH: its root must be derived from the input file.
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'getJsons-'))
      try {
        const libDir = path.join(tmpDir, 'lib', 'MyLib')
        const outDir = path.join(tmpDir, 'out')
        fs.mkdirSync(libDir, { recursive: true })
        fs.writeFileSync(path.join(libDir, 'package.mo'), 'within ;\npackage MyLib\nend MyLib;\n')
        fs.writeFileSync(path.join(libDir, 'A.mo'),
          '// Comment\n/* within Wrong; */\nwithin MyLib;\nblock A\n  MyLib.B b;\nend A;\n')
        fs.writeFileSync(path.join(libDir, 'B.mo'), 'within MyLib;\nblock B\nend B;\n')
        as.deepEqual(ut.getMoFiles('MyLib.B'), [], 'MyLib must not be on MODELICAPATH')
        pa.getJsons([path.join(libDir, 'A.mo')], { directory: outDir })
        // The outputs of the input file and of the class it uses are stored relative to the library root.
        as.ok(fs.existsSync(path.join(outDir, 'json', 'MyLib', 'A.json')), 'Output of MyLib.A not found')
        as.ok(fs.existsSync(path.join(outDir, 'json', 'MyLib', 'B.json')), 'Output of MyLib.B not found')
        // The call does not change how the classes are looked up outside of it.
        as.deepEqual(ut.getMoFiles('MyLib.B'), [], 'MyLib must not be looked up outside of its lookup')
        // The classes of the library are looked up by name with the lookup of the input file.
        as.deepEqual(ut.createLookup([path.join(libDir, 'A.mo')]).getMoFiles('MyLib.B'), [path.join(libDir, 'B.mo')])
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
    mo.it('Checking that a call does not depend on the previous calls', function () {
      // The same library in two locations, neither of which is on MODELICAPATH. The class 'B' used by
      // 'MyLib.A' is a top-level class next to the first library, and a class of the second library.
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'getJsons-'))
      try {
        const cases = [['first', '', 'B'], ['second', 'MyLib', 'MyLib.B']].map(([dir, within, typeName]) => {
          const libDir = path.join(tmpDir, dir, 'MyLib')
          fs.mkdirSync(libDir, { recursive: true })
          fs.writeFileSync(path.join(libDir, 'package.mo'), 'within ;\npackage MyLib\nend MyLib;\n')
          fs.writeFileSync(path.join(libDir, 'A.mo'), 'within MyLib;\nblock A\n  B b;\nend A;\n')
          fs.writeFileSync(path.join(tmpDir, dir, within, 'B.mo'), `within ${within};\nblock B\nend B;\n`)
          return { moFile: path.join(libDir, 'A.mo'), usedFile: path.join(tmpDir, dir, within, 'B.mo'), typeName }
        })
        cases.forEach(({ moFile, usedFile, typeName }, i) => {
          const outDir = path.join(tmpDir, `out${i}`)
          // The class used is parsed from the location of the input file...
          const jsons = pa.getJsons([moFile], { outputFormat: 'objects', directory: outDir })
          as.deepEqual(jsons.map(json => json.fullMoFilePath).sort(), [moFile, usedFile].sort())
          // ... and its name is the one that is resolved in this location.
          const objects = JSON.parse(fs.readFileSync(path.join(outDir, 'objects', 'MyLib', 'A.json'), 'utf8'))
          as.strictEqual(objects.instances.b.type_specifier, typeName)
        })
        // Both locations in the same call is an error.
        as.throws(() => pa.getJsons(cases.map(({ moFile }) => moFile), { directory: path.join(tmpDir, 'out') }),
          /can only be loaded from one location/)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
    mo.it('Checking that a JSON file of the cache directories is read once', function () {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'getJsons-'))
      const readFileSync = fs.readFileSync
      try {
        const moFile = path.join(tmpDir, 'A.mo')
        fs.writeFileSync(moFile, 'within ;\nblock A\nend A;\n')
        const cacheDir = path.join(tmpDir, 'cache')
        const [parsed] = pa.getJsons([moFile], { directory: cacheDir })
        // The content whose checksum is checked must be the content that is used: the file may be
        // written by another process between two reads.
        const cacheFile = path.join(cacheDir, 'json', 'A.json')
        let reads = 0
        fs.readFileSync = (file, ...args) => {
          reads += file === cacheFile ? 1 : 0
          return readFileSync(file, ...args)
        }
        const [cached] = pa.getJsons([moFile], { directory: path.join(tmpDir, 'out'), cacheDirectories: [cacheDir] })
        as.strictEqual(reads, 1)
        as.strictEqual(JSON.stringify(cached), JSON.stringify(parsed))
      } finally {
        fs.readFileSync = readFileSync
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
    mo.it('Checking that the classes are looked up with the lookup that is given', function () {
      // The library of the input file is not on MODELICAPATH: without its root, the class it uses is not found.
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'getJsons-'))
      try {
        const libDir = path.join(tmpDir, 'lib', 'MyLib')
        fs.mkdirSync(path.join(libDir, 'Sub'), { recursive: true })
        fs.mkdirSync(path.join(tmpDir, 'other', 'MyLib'), { recursive: true })
        fs.writeFileSync(path.join(libDir, 'package.mo'), 'within ;\npackage MyLib\nend MyLib;\n')
        fs.writeFileSync(path.join(libDir, 'A.mo'), 'within MyLib;\nblock A\n  MyLib.B b;\nend A;\n')
        fs.writeFileSync(path.join(libDir, 'B.mo'), 'within MyLib;\nblock B\nend B;\n')
        // Another copy of the library, in which the class used is another one.
        fs.writeFileSync(path.join(tmpDir, 'other', 'MyLib', 'package.mo'), 'within ;\npackage MyLib\nend MyLib;\n')
        fs.writeFileSync(path.join(tmpDir, 'other', 'MyLib', 'B.mo'), 'within MyLib;\nblock B "Other"\nend B;\n')
        const moFile = path.join(libDir, 'A.mo')
        const usedFiles = lookup => pa.getJsons([moFile], { directory: fs.mkdtempSync(path.join(tmpDir, 'out')), lookup })
          .map(json => json.fullMoFilePath).filter(file => file !== moFile)
        as.deepEqual(usedFiles(undefined), [path.join(libDir, 'B.mo')])
        as.deepEqual(usedFiles(ut.createLookup([moFile])), [path.join(libDir, 'B.mo')])
        as.deepEqual(usedFiles(ut.createLookup([path.join(tmpDir, 'other', 'MyLib', 'package.mo')])),
          [path.join(tmpDir, 'other', 'MyLib', 'B.mo')])
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
    mo.it('Checking that an error is thrown if the within clause cannot be read without parsing', function () {
      // The parser accepts a comment between the names of the within clause, the scan of the file does not.
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'getJsons-'))
      // Record the temporary directories created by getJsons
      const createTempDir = ut.createTempDir
      const tempDirs = []
      ut.createTempDir = (outputFormat) => {
        const dir = createTempDir(outputFormat)
        tempDirs.push(dir)
        return dir
      }
      try {
        const moFile = path.join(tmpDir, 'A', 'B', 'C.mo')
        fs.mkdirSync(path.dirname(moFile), { recursive: true })
        fs.writeFileSync(moFile, 'within A /* comment */ .B;\nblock C\nend C;\n')
        as.throws(
          () => pa.getJsons([moFile], { directory: path.join(tmpDir, 'out') }),
          /The 'within' clause of .* is 'A\.B', but the file scan returned ''/)
        // The temporary directory is removed, and no output is written
        as.strictEqual(tempDirs.length, 1)
        as.ok(!fs.existsSync(tempDirs[0]), `Temporary directory ${tempDirs[0]} not removed`)
        as.ok(!fs.existsSync(path.join(tmpDir, 'out')), 'No output must be written')
      } finally {
        ut.createTempDir = createTempDir
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })
  mo.describe('Testing the classes aliased by short class definitions', function () {
    mo.it('converts the aliased classes wherever the grammar allows a short class definition', function () {
      // Class definitions, with the classes converted in addition to the class itself
      const cases = {
        'record C = MyLib.R1(redeclare MyLib.R2 r)': ['R1', 'R2'],
        'type C = enumeration(a, b)': [],
        'record C record R = MyLib.R1; end C': ['R1'],
        'record C MyLib.R1 r(redeclare record R = MyLib.R2); end C': ['R1', 'R2'],
        'record C MyLib.R1 r(redeclare replaceable record R = MyLib.R2 constrainedby MyLib.R3); end C': ['R1', 'R2', 'R3'],
        'record C MyLib.R1 r(s(redeclare record R = MyLib.R2)); end C': ['R1', 'R2'],
        'record C MyLib.R1 r(redeclare MyLib.R2 s(redeclare record R = MyLib.R3)); end C': ['R1', 'R2', 'R3']
      }
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'getJsons-'))
      try {
        const libDir = path.join(tmpDir, 'MyLib')
        fs.mkdirSync(libDir)
        fs.writeFileSync(path.join(libDir, 'package.mo'), 'within ;\npackage MyLib\nend MyLib;\n')
        ;['R1', 'R2', 'R3'].forEach(name =>
          fs.writeFileSync(path.join(libDir, `${name}.mo`), `within MyLib;\nrecord ${name}\nend ${name};\n`))
        const moFile = path.join(libDir, 'C.mo')
        Object.entries(cases).forEach(([definition, expected], i) => {
          fs.writeFileSync(moFile, `within MyLib;\n${definition};\n`)
          const files = pa.getJsons([moFile], { directory: path.join(tmpDir, `out${i}`) }).map(json => json.fullMoFilePath)
          as.deepEqual(files.filter(file => file !== moFile).map(file => path.basename(file, '.mo')).sort(), expected, definition)
        })
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })
  mo.describe('Testing isModelicaStandardLibraryFile', function () {
    mo.it('only finds the classes of the top-level package Modelica', function () {
      const top = name => `within ;\npackage ${name}\nend ${name};\n`
      const block = within => `within ${within};\nblock C\nend C;\n`
      // Paths relative to a temporary directory, with the file contents and the expected results
      const cases = {
        // Directory, directory with version, and single file
        'a/Modelica/package.mo': [top('Modelica'), true],
        'a/Modelica/Any/C.mo': [block('Modelica.Any'), true],
        'b/Modelica 4.1.0/C.mo': [block('Modelica'), true],
        'b/Modelica 4.1.0/package.mo': [top('Modelica'), true],
        'c/Modelica.mo': [top('Modelica'), true],
        // Not the package Modelica, or not stored as 'Modelica' or 'Modelica <version>'
        'd/Modelica/package.mo': ['within ;\nmodel Modelica\nend Modelica;\n', false],
        'e/Modelica_Other/package.mo': [top('Modelica'), false],
        // Other library, in directories named as the ones of the library
        'Modelica/Blocks/Lib/package.mo': [top('Lib'), false],
        'Modelica/Blocks/Lib/Modelica/package.mo': ['within Lib;\npackage Modelica\nend Modelica;\n', false],
        'Modelica/Blocks/Lib/Modelica/C.mo': [block('Lib.Modelica'), false]
      }
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'standardLibrary-'))
      try {
        for (const [relPath, [content]] of Object.entries(cases)) {
          fs.mkdirSync(path.dirname(path.join(tmpDir, relPath)), { recursive: true })
          fs.writeFileSync(path.join(tmpDir, relPath), content)
        }
        const topLevelClasses = new Map()
        for (const [relPath, [, expected]] of Object.entries(cases)) {
          as.strictEqual(pa.isModelicaStandardLibraryFile(path.join(tmpDir, relPath), topLevelClasses), expected,
            `Wrong result for ${relPath}`)
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })
})
