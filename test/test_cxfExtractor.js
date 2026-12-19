'use strict'
const as = require('assert')
const mo = require('mocha')
const path = require('path')
const fs = require('fs')
const pa = require('../lib/parser')
const ut = require('../lib/util')
const rewire = require('rewire')
const ce = rewire('../lib/cxfExtractor.js')
const rdflib = require('rdflib')
const logger = require('winston')

mo.describe('cxfExtractor.js', function () {
  // The ModelicaMode package lives under test/. Its classes are referenced by
  // fully-qualified name (e.g. ModelicaMode.VAVBox): they are looked up in the
  // test directory, which is the library root of the parsed files, based on their
  // 'within' clause, with the lookup of these files.
  // The objects JSON used by the validation helpers is generated below in
  // the same way as for the export of controls instances.
  const templatesDir = path.join(__dirname, 'ModelicaMode')
  const baseClass = 'ModelicaMode.VAVBox'
  const instanceName = 'ctl'
  const directory = process.cwd()
  const files = [
    path.join(templatesDir, 'VAVBoxCoolingOnly.mo'),
    path.join(templatesDir, 'VAVBoxCoolingOnlyOpenLoop.mo'),
    path.join(templatesDir, 'VAVBoxCoolingOnlyInvalid.mo'),
    path.join(templatesDir, 'BadController.mo')
  ]
  const lookup = ut.createLookup(files)

  mo.before(function () {
    pa.getJsons(files, { outputFormat: 'objects', prettyPrint: true, isFollowed: pa.isFollowedForControlsExport })
  })

  mo.after(function () {
    for (const d of ['objects', 'json', 'cxf']) {
      const p = path.join(process.cwd(), d)
      if (fs.existsSync(p)) {
        ut.removeDir(p)
      }
    }
  })

  mo.describe('getConstrainingType(baseClass, instanceName, directory)', function () {
    mo.it('returns the constrainedby type of a replaceable component', function () {
      const constrainingType = ce.getConstrainingType(baseClass, instanceName, directory, lookup)
      as.equal(constrainingType, 'ModelicaMode.PartialController')
    })
  })

  mo.describe('isSubtype(redeclaredType, constrainingType, directory)', function () {
    mo.it('returns true for a structural subtype', function () {
      as.ok(ce.isSubtype('ModelicaMode.G36VAVBoxCoolingOnly', 'ModelicaMode.PartialController', directory, lookup))
    })
    mo.it('returns true for an identical type', function () {
      as.ok(ce.isSubtype('ModelicaMode.PartialController', 'ModelicaMode.PartialController', directory, lookup))
    })
    mo.it('returns false when a required component is missing', function () {
      as.ok(!ce.isSubtype('ModelicaMode.BadController', 'ModelicaMode.PartialController', directory, lookup))
    })
  })

  mo.describe('validateRedeclareConstrainedBy(redeclaredType, instanceName, baseClass, directory)', function () {
    mo.it('passes when the redeclared type is a subtype of the constraining type (G36)', function () {
      const result = ce.validateRedeclareConstrainedBy('ModelicaMode.G36VAVBoxCoolingOnly', instanceName, baseClass, directory, lookup)
      as.equal(result.constrainingType, 'ModelicaMode.PartialController')
      as.ok(result.valid, result.message || 'expected G36VAVBoxCoolingOnly to satisfy constrainedby')
    })

    mo.it('passes when the redeclared type is a subtype of the constraining type (OpenLoop)', function () {
      const result = ce.validateRedeclareConstrainedBy('ModelicaMode.OpenLoopVAVBoxCoolingOnly', instanceName, baseClass, directory, lookup)
      as.ok(result.valid, result.message || 'expected OpenLoopVAVBoxCoolingOnly to satisfy constrainedby')
    })

    mo.it('fails when the redeclared type is not a subtype of the constraining type (BadController)', function () {
      const result = ce.validateRedeclareConstrainedBy('ModelicaMode.BadController', instanceName, baseClass, directory, lookup)
      as.equal(result.constrainingType, 'ModelicaMode.PartialController')
      as.ok(!result.valid, 'expected BadController to fail constrainedby validation')
      as.ok(result.message && result.message.includes('not a subtype'),
        'expected an explanatory failure message')
    })
  })

  mo.describe('validateExtendsRedeclarations(moFile, directory)', function () {
    mo.it('does not throw for a template with a valid redeclared controller', function () {
      const moFile = path.join(templatesDir, 'VAVBoxCoolingOnly.mo')
      as.doesNotThrow(function () { ce.validateExtendsRedeclarations(moFile, directory) })
    })

    mo.it('throws when a template redeclares ctl to a type violating constrainedby (BadController)', function () {
      const moFile = path.join(templatesDir, 'VAVBoxCoolingOnlyInvalid.mo')
      as.throws(
        function () { ce.validateExtendsRedeclarations(moFile, directory) },
        /ModelicaMode\.BadController.*not a subtype.*ModelicaMode\.PartialController/
      )
    })
  })

  mo.describe('getCxfFromModelica(moFile, directory) — export CXF from a template (issue 280)', function () {
    const cxfDir = path.join(process.cwd(), 'cxf', 'ModelicaMode')

    mo.it('exports CXF for a controller redeclared in an extends clause', function () {
      ce.getCxfFromModelica(path.join(templatesDir, 'VAVBoxCoolingOnly.mo'), directory, true)
      const modelCxf = fs.readFileSync(path.join(cxfDir, 'VAVBoxCoolingOnly.jsonld'), 'utf8')
      const controllerCxf = fs.readFileSync(path.join(cxfDir, 'G36VAVBoxCoolingOnly.jsonld'), 'utf8')
      // The template model contains the control block redeclared as 'ctl',
      // typed by the redeclared controller.
      as.ok(modelCxf.includes('containsBlock'), 'model should contain the control block')
      as.ok(modelCxf.includes('VAVBoxCoolingOnly.ctl'), 'model should reference the ctl instance')
      as.ok(modelCxf.includes('ModelicaMode.G36VAVBoxCoolingOnly'), 'ctl should be typed by the redeclared controller')
      // The control block class CXF exposes its connectors.
      as.ok(controllerCxf.includes('hasInput') && controllerCxf.includes('hasOutput'),
        'control block CXF should expose input and output connectors')
    })

    mo.it('throws when the redeclared controller violates constrainedby', function () {
      as.throws(
        function () { ce.getCxfFromModelica(path.join(templatesDir, 'VAVBoxCoolingOnlyInvalid.mo'), directory, true) },
        /ModelicaMode\.BadController.*not a subtype.*ModelicaMode\.PartialController/
      )
    })
  })

  mo.describe('findControlInstance() — class of an enumeration (issue 355)', function () {
    const findControlInstance = ce.__get__('findControlInstance')
    const enumerationClass = { type: 'enumeration_class', type_specifier: null, within: 'Example.Types' }

    mo.it('skips the class of an enumeration, whose type_specifier is null', function () {
      const objects = { instances: { ChillersAndStages: enumerationClass } }
      as.equal(findControlInstance(objects, directory), null)
    })

    mo.it('finds an instance annotated isControls after the class of an enumeration', function () {
      const ctl = { type: 'element', type_specifier: 'Example.Controller', cdl_annotations: { isControls: 'True' } }
      const objects = { instances: { ChillersAndStages: enumerationClass, ctl } }
      as.deepEqual(findControlInstance(objects, directory), ['ctl', ctl])
    })
  })

  mo.describe('QUDT unit and quantity kind mapping (issue 340)', function () {
    const s231Ns = rdflib.Namespace('http://data.ashrae.org/S231#')
    const qudtNs = rdflib.Namespace('http://qudt.org/schema/qudt/')
    const unitNs = rdflib.Namespace('http://qudt.org/vocab/unit/')
    const qudtQkNs = rdflib.Namespace('http://qudt.org/vocab/quantitykind/')
    const getQudtUnit = ce.__get__('getQudtUnit')
    const getQudtQuantityKind = ce.__get__('getQudtQuantityKind')
    const addAttributesToNode = ce.__get__('addAttributesToNode')
    const qudt = require('../lib/qudt.js')
    const qudtVocab = require('../lib/qudtVocab.js')
    const pinned = JSON.parse(fs.readFileSync(path.join(__dirname, 'qudt', 'qudt-vocab.json'), 'utf8'))

    mo.it('checks every minted unit mapping against the pinned QUDT release', function () {
      const vocab = pinned.units
      const out = []
      const modelicaUnits = new Set([
        ...Object.keys(qudtVocab.ATOMIC_UNITS),
        ...qudtVocab.MINTED_COMPOUND_UNITS.map(([, , moStr]) => moStr),
        ...Array.from(qudtVocab.MINTED_PREFIXED_ATOMS).map(ql => qudt.qudtToUnit(ql))
      ])
      for (const modelica of modelicaUnits) {
        const node = getQudtUnit(modelica)
        if (!node) {
          out.push(`${modelica} -> null`)
          continue
        }
        const target = node.value
        const entry = vocab[target]
        if (entry === undefined) out.push(`${modelica} -> ${target}: not in QUDT ${pinned.qudtVersion}`)
        else if (entry.deprecated) out.push(`${modelica} -> ${target}: deprecated, use ${entry.replacedBy}`)
      }
      as.deepStrictEqual(out, [], `${out.length} mapping(s) are wrong:\n  ${out.join('\n  ')}`)
    })

    mo.it('checks every quantityKind mapping against the pinned QUDT release', function () {
      const vocab = pinned.quantityKinds
      const out = []
      const quantities = new Set([
        ...qudtVocab.EXACT_QUANTITY_KINDS,
        ...Object.keys(qudtVocab.MODELICA_TO_QUDT_QK)
      ])
      for (const modelica of quantities) {
        const node = getQudtQuantityKind(modelica)
        if (!node) {
          out.push(`${modelica} -> null`)
          continue
        }
        const target = node.value
        const entry = vocab[target]
        if (entry === undefined) out.push(`${modelica} -> ${target}: not in QUDT ${pinned.qudtVersion}`)
        else if (entry.deprecated) out.push(`${modelica} -> ${target}: deprecated, use ${entry.replacedBy}`)
      }
      as.deepStrictEqual(out, [], `${out.length} mapping(s) are wrong:\n  ${out.join('\n  ')}`)
    })

    mo.it('maps CDL and MBL units to QUDT unit vocabulary', function () {
      as.equal(getQudtUnit('1/s', unitNs).value, unitNs('PER-SEC').value)
      as.equal(getQudtUnit('1/K', unitNs).value, unitNs('PER-K').value)
      as.equal(getQudtUnit('J/(kg.K)', unitNs).value, unitNs('J-PER-KiloGM-K').value)
      as.equal(getQudtUnit('Pa', unitNs).value, unitNs('PA').value)
      as.equal(getQudtUnit('1', unitNs).value, unitNs('UNITLESS').value)
      as.equal(getQudtUnit('cfm', unitNs).value, unitNs('FT3-PER-MIN').value)
      as.equal(getQudtUnit('kg/kg', unitNs).value, unitNs('KiloGM-PER-KiloGM').value)
      as.equal(getQudtUnit('m3/(s.m2)', unitNs).value, unitNs('M3-PER-SEC-M2').value)
      as.equal(getQudtUnit('BtuPerHour', unitNs).value, unitNs('BTU_IT-PER-HR').value)
      as.equal(getQudtUnit('', unitNs), null)
    })

    mo.it('maps CDL and MBL quantity kinds to QUDT quantitykind vocabulary', function () {
      as.equal(getQudtQuantityKind('PressureDifference', qudtQkNs).value, qudtQkNs('Pressure').value)
      as.equal(getQudtQuantityKind('HeatFlowRate', qudtQkNs).value, qudtQkNs('HeatFlowRate').value)
      as.equal(getQudtQuantityKind('SpecificHeatCapacity', qudtQkNs).value, qudtQkNs('SpecificHeatCapacity').value)
      as.equal(getQudtQuantityKind('TemperatureSlope', qudtQkNs).value, qudtQkNs('TemperatureRateOfChange').value)
      as.equal(getQudtQuantityKind('LinearTemperatureCoefficient', qudtQkNs).value, qudtQkNs('LinearThermalExpansion').value)
      as.equal(getQudtQuantityKind('Density', qudtQkNs).value, qudtQkNs('Density').value)
      as.equal(getQudtQuantityKind('', qudtQkNs), null)
    })

    mo.it('adds qudt:hasUnit, S231:displayUnit literal, and qudt:hasQuantityKind for mapped values', function () {
      const graph = rdflib.graph()
      const node = s231Ns('TestParam')
      const modDict = {
        unit: { value: '1/K' },
        displayUnit: { value: 'degC' },
        quantity: { value: 'SpecificHeatCapacity' }
      }
      addAttributesToNode(graph, s231Ns, 'unit', modDict, node)
      addAttributesToNode(graph, s231Ns, 'displayUnit', modDict, node)
      addAttributesToNode(graph, s231Ns, 'quantity', modDict, node)

      as.equal(graph.any(node, qudtNs('hasUnit')).value, unitNs('PER-K').value)
      as.equal(graph.any(node, s231Ns('hasDisplayUnit')), undefined)
      as.equal(graph.any(node, s231Ns('displayUnit')).value, 'degC')
      as.equal(graph.any(node, qudtNs('hasQuantityKind')).value, qudtQkNs('SpecificHeatCapacity').value)
    })

    mo.it('falls back to S231:unit, S231:displayUnit, and S231:quantity literals and warns with suggestions on unmapped values', function () {
      const warnings = []
      const origWarn = logger.warn
      logger.warn = function (msg) { warnings.push(msg) }
      try {
        const graph = rdflib.graph()
        const node = s231Ns('TestUnmappedParam')
        const modDict = {
          unit: { value: 'kpa' },
          displayUnit: { value: 'customDisplayUnit' },
          quantity: { value: 'PresureDifference' }
        }
        addAttributesToNode(graph, s231Ns, 'unit', modDict, node)
        addAttributesToNode(graph, s231Ns, 'displayUnit', modDict, node)
        addAttributesToNode(graph, s231Ns, 'quantity', modDict, node)

        as.equal(graph.any(node, qudtNs('hasUnit')), undefined)
        as.equal(graph.any(node, s231Ns('hasDisplayUnit')), undefined)
        as.equal(graph.any(node, qudtNs('hasQuantityKind')), undefined)

        as.equal(graph.any(node, s231Ns('unit')).value, 'kpa')
        as.equal(graph.any(node, s231Ns('displayUnit')).value, 'customDisplayUnit')
        as.equal(graph.any(node, s231Ns('quantity')).value, 'PresureDifference')
        as.equal(warnings.length, 2)
        as.ok(warnings[0].includes('kPa (unit:KiloPA)'), `expected kPa suggestion in: ${warnings[0]}`)
        as.ok(warnings[1].includes('Pressure (q:Pressure)'), `expected Pressure suggestion in: ${warnings[1]}`)
      } finally {
        logger.warn = origWarn
      }
    })
  })

  mo.describe('CDL to CXF integration tests for valid and invalid units and quantity kinds (issue 340)', function () {
    const fromModelicaDir = path.join(__dirname, 'FromModelica')
    const cxfFromModelicaDir = path.join(process.cwd(), 'cxf', 'FromModelica')

    function findByLabel (graph, label) {
      return graph.find(node => node['S231:label'] === label)
    }

    mo.it('exports valid CDL and QUDT units, displayUnits, and quantity kinds from CDL to CXF', function () {
      const warnings = []
      const origWarn = logger.warn
      logger.warn = function (msg) { warnings.push(msg) }
      try {
        const validMo = path.join(fromModelicaDir, 'ParameterWithValidUnits.mo')
        pa.getJsons([validMo], { outputFormat: 'cxf', prettyPrint: true })
        const cxfDoc = JSON.parse(fs.readFileSync(path.join(cxfFromModelicaDir, 'ParameterWithValidUnits.jsonld'), 'utf8'))
        const graph = cxfDoc['@graph']

        const kCooCoi = findByLabel(graph, 'kCooCoi')
        as.deepEqual(kCooCoi['qudt:hasUnit'], { '@id': 'unit:PER-K' })
        as.deepEqual(kCooCoi['qudt:hasQuantityKind'], { '@id': 'q:LinearThermalExpansion' })
        as.equal(kCooCoi['S231:unit'], undefined)
        as.equal(kCooCoi['S231:quantity'], undefined)

        const slewRate = findByLabel(graph, 'slewRate')
        as.deepEqual(slewRate['qudt:hasUnit'], { '@id': 'unit:PER-SEC' })
        as.deepEqual(slewRate['qudt:hasQuantityKind'], { '@id': 'q:TemperatureRateOfChange' })

        const cp = findByLabel(graph, 'cp')
        as.deepEqual(cp['qudt:hasUnit'], { '@id': 'unit:J-PER-KiloGM-K' })
        as.deepEqual(cp['qudt:hasQuantityKind'], { '@id': 'q:SpecificHeatCapacity' })

        const TSet = findByLabel(graph, 'TSet')
        as.deepEqual(TSet['qudt:hasUnit'], { '@id': 'unit:K' })
        as.equal(TSet['S231:hasDisplayUnit'], undefined)
        as.equal(TSet['S231:displayUnit'], 'degC')
        as.deepEqual(TSet['qudt:hasQuantityKind'], { '@id': 'q:ThermodynamicTemperature' })

        const VFlow = findByLabel(graph, 'VFlow')
        as.deepEqual(VFlow['qudt:hasUnit'], { '@id': 'unit:M3-PER-SEC' })
        as.equal(VFlow['S231:hasDisplayUnit'], undefined)
        as.equal(VFlow['S231:displayUnit'], 'cfm')
        as.deepEqual(VFlow['qudt:hasQuantityKind'], { '@id': 'q:VolumeFlowRate' })

        as.equal(warnings.length, 0)
      } finally {
        logger.warn = origWarn
      }
    })

    mo.it('falls back to S231 literal properties and logs warnings when exporting invalid units and quantity kinds from CDL to CXF', function () {
      const warnings = []
      const origWarn = logger.warn
      logger.warn = function (msg) { warnings.push(msg) }
      try {
        const invalidMo = path.join(fromModelicaDir, 'ParameterWithInvalidUnits.mo')
        pa.getJsons([invalidMo], { outputFormat: 'cxf', prettyPrint: true })
        const cxfDoc = JSON.parse(fs.readFileSync(path.join(cxfFromModelicaDir, 'ParameterWithInvalidUnits.jsonld'), 'utf8'))
        const graph = cxfDoc['@graph']

        const dpDes = findByLabel(graph, 'dpDes')
        as.deepEqual(dpDes['qudt:hasUnit'], { '@id': 'unit:PA' })
        as.equal(dpDes['qudt:hasQuantityKind'], undefined)
        as.equal(dpDes['S231:quantity'], 'PresureDifference')

        const customPar = findByLabel(graph, 'customPar')
        as.equal(customPar['qudt:hasUnit'], undefined)
        as.equal(customPar['S231:hasDisplayUnit'], undefined)
        as.equal(customPar['qudt:hasQuantityKind'], undefined)
        as.equal(customPar['S231:unit'], 'customUnit')
        as.equal(customPar['S231:displayUnit'], 'customDisplayUnit')
        as.equal(customPar['S231:quantity'], 'CustomQuantity')

        const unmappedUnitValidQuantity = findByLabel(graph, 'unmappedUnitValidQuantity')
        as.equal(unmappedUnitValidQuantity['qudt:hasUnit'], undefined)
        as.equal(unmappedUnitValidQuantity['S231:unit'], 'invalidUnit')
        as.deepEqual(unmappedUnitValidQuantity['qudt:hasQuantityKind'], { '@id': 'q:Time' })

        as.equal(warnings.length, 4)
        as.ok(warnings.some(w => w.includes('PresureDifference') && w.includes('Pressure (q:Pressure)')))
      } finally {
        logger.warn = origWarn
      }
    })

    mo.it('only generates S231 classes and properties defined in s231ClassesProperties.ttl across all CXF files', function () {
      const ttlBody = fs.readFileSync(path.join(__dirname, '..', 'lib', 's231ClassesProperties.ttl'), 'utf8')
      const schemaGraph = rdflib.graph()
      rdflib.parse(ttlBody, schemaGraph, 'https://data.ashrae.org/s231.ttl', 'text/turtle')
      const s231Base = 'http://data.ashrae.org/S231#'
      const definedTerms = new Set(
        schemaGraph.statements
          .filter(st => st.subject.termType === 'NamedNode' && st.subject.value.startsWith(s231Base))
          .map(st => st.subject.value)
      )

      const moFiles = [
        path.join(fromModelicaDir, 'ParameterWithValidUnits.mo'),
        path.join(fromModelicaDir, 'ParameterWithInvalidUnits.mo')
      ]

      const warnings = []
      const origWarn = logger.warn
      logger.warn = function (msg) { warnings.push(msg) }
      try {
        pa.getJsons(moFiles, 'cxf', 'current', true)
      } finally {
        logger.warn = origWarn
      }

      function collectJsonldFiles (dir) {
        let results = []
        if (!fs.existsSync(dir)) return results
        for (const entry of fs.readdirSync(dir)) {
          const full = path.join(dir, entry)
          if (fs.statSync(full).isDirectory()) {
            results = results.concat(collectJsonldFiles(full))
          } else if (entry.endsWith('.jsonld') && entry !== 'CXF-Core.jsonld') {
            results.push(full)
          }
        }
        return results
      }

      const cxfFiles = collectJsonldFiles(cxfFromModelicaDir)
        .concat(collectJsonldFiles(path.join(__dirname, 'reference', 'cxf')))

      const expandS231 = (term, s231Prefix) => {
        if (typeof term !== 'string') return null
        if (term.startsWith('S231:')) return s231Prefix + term.slice('S231:'.length)
        if (term.startsWith(s231Prefix)) return term
        return null
      }

      const isCdlInstanceUri = uri => uri.startsWith(s231Base + 'Buildings.')

      const undefinedTerms = []
      for (const file of cxfFiles) {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
        const s231Prefix = (doc['@context'] && doc['@context'].S231) || s231Base
        const relFile = path.relative(process.cwd(), file)
        for (const node of doc['@graph'] || []) {
          const types = Array.isArray(node['@type']) ? node['@type'] : (node['@type'] ? [node['@type']] : [])
          for (const t of types) {
            const uri = expandS231(t, s231Prefix)
            if (uri && !isCdlInstanceUri(uri) && !definedTerms.has(uri)) {
              undefinedTerms.push(`${relFile} @type ${t} (${uri})`)
            }
          }
          for (const [pred, val] of Object.entries(node)) {
            const predUri = expandS231(pred, s231Prefix)
            if (predUri && !definedTerms.has(predUri)) {
              undefinedTerms.push(`${relFile} predicate ${pred} (${predUri})`)
            }
            const items = Array.isArray(val) ? val : [val]
            for (const item of items) {
              const objUri = item && typeof item === 'object' && item['@id'] ? expandS231(item['@id'], s231Prefix) : null
              if (objUri && !isCdlInstanceUri(objUri) && !definedTerms.has(objUri)) {
                undefinedTerms.push(`${relFile} object ${item['@id']} (${objUri})`)
              }
            }
          }
        }
      }
      as.deepStrictEqual(undefinedTerms, [], `Undefined S231 term(s) generated:\n  ${undefinedTerms.join('\n  ')}`)
    })
  })

  mo.describe('Enumerations in the CXF files (obc#175)', function () {
    // The IRI of a node, with its compact prefix expanded through the @context.
    const expand = (id, context) => {
      const i = id.indexOf(':')
      const prefix = i > 0 ? id.slice(0, i) : undefined
      return typeof context[prefix] === 'string' ? context[prefix] + id.slice(i + 1) : id
    }
    const cxfFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      return e.isDirectory() ? cxfFiles(p) : (e.name.endsWith('.jsonld') ? [p] : [])
    })

    mo.it('references each element by its enumeration type, a period and its name', function () {
      const files = [...cxfFiles(path.join(__dirname, 'reference', 'cxf')), path.join(__dirname, '..', 'CXF-Core.jsonld')]
      const misnamed = []
      let elements = 0
      for (const file of files) {
        const cxf = JSON.parse(fs.readFileSync(file, 'utf8'))
        const context = cxf['@context'] || {}
        const nodes = cxf['@graph'] || []
        const typesOf = (n) => [].concat(n['@type'] || []).map((t) => expand(t, context))
        const enumerations = new Set(nodes
          .filter((n) => typesOf(n).includes('http://data.ashrae.org/S231#EnumerationDataType'))
          .map((n) => expand(n['@id'], context)))
        for (const n of nodes) {
          const enumeration = typesOf(n).find((t) => enumerations.has(t))
          if (enumeration !== undefined) {
            elements++
            if (expand(n['@id'], context) !== `${enumeration}.${n['S231:label']}`) {
              misnamed.push(`${path.relative(__dirname, file)}: ${n['@id']}`)
            }
          }
        }
      }
      as.ok(elements > 0, 'No enumeration element found in the reference CXF files')
      as.deepStrictEqual(misnamed, [], `Element(s) not referenced as <enumeration type>.<name>:\n  ${misnamed.join('\n  ')}`)
    })
  })

  mo.describe('Modelica text in the CXF files', function () {
    // Returns the position of the first bracket that is not matched, or -1 if they all match.
    // Brackets in Modelica string literals, e.g. in a Documentation annotation, are not counted.
    function firstUnmatchedBracket (text) {
      const opening = { ')': '(', '}': '{', ']': '[' }
      const stack = []
      let inString = false
      for (let i = 0; i < text.length; i++) {
        const c = text[i]
        if (inString) {
          if (c === '\\') i++
          else if (c === '"') inString = false
        } else if (c === '"') {
          inString = true
        } else if ('({['.includes(c)) {
          stack.push(i)
        } else if (c in opening) {
          if (stack.length === 0 || text[stack.pop()] !== opening[c]) return i
        }
      }
      return stack.length > 0 ? stack.pop() : (inString ? text.length : -1)
    }

    mo.it('finds unmatched brackets, outside string literals only', function () {
      as.equal(firstUnmatchedBracket('Placement(transformation(extent={{-10,-10},{10,10}}))'), -1)
      as.equal(firstUnmatchedBracket('Placement(transformation(extent={{-10,-10},{10,10}})))'), 53)
      as.equal(firstUnmatchedBracket('Placement(transformation(extent={{-10,-10},{10,10}})'), 9)
      as.equal(firstUnmatchedBracket('f({1,2)}'), 6)
      as.equal(firstUnmatchedBracket('Documentation(info="<p>(x</p>", revisions="a \\"(\\" b")'), -1)
    })

    mo.it('has balanced brackets in the graphics and annotations of the reference CXF files and CXF-Core.jsonld', function () {
      // json2mo/graphic.js once closed each transformation of a Placement twice, and the references were
      // regenerated with the extra parenthesis. The comparison with the references cannot find such an error.
      function collectJsonldFiles (dir) {
        return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) return collectJsonldFiles(full)
          return entry.name.endsWith('.jsonld') ? [full] : []
        })
      }
      const cxfFiles = collectJsonldFiles(path.join(__dirname, 'reference', 'cxf'))
        .concat([path.join(__dirname, '..', 'CXF-Core.jsonld')])

      let checked = 0
      const unbalanced = []
      function check (value, key, file) {
        if (Array.isArray(value)) {
          value.forEach(item => check(item, key, file))
        } else if (value !== null && typeof value === 'object') {
          if (typeof value['@value'] === 'string') return check(value['@value'], key, file)
          Object.entries(value).forEach(([childKey, child]) => check(child, childKey, file))
        } else if (typeof value === 'string' && /(^|:)(graphics|annotation)$/.test(key)) {
          checked++
          const position = firstUnmatchedBracket(value)
          if (position !== -1) {
            unbalanced.push(`${path.relative(path.join(__dirname, '..'), file)} ${key}: ` +
              `${value.slice(Math.max(0, position - 60), position)} >>>${value.slice(position, position + 20)}`)
          }
        }
      }
      cxfFiles.forEach(file => check(JSON.parse(fs.readFileSync(file, 'utf8')), null, file))

      as.ok(checked > 0, 'No graphics or annotations were found in the CXF files.')
      as.deepStrictEqual(unbalanced, [],
        `${unbalanced.length} graphics or annotation string(s) with unmatched brackets:\n  ${unbalanced.slice(0, 20).join('\n  ')}`)
    })
  })
})
