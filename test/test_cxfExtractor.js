'use strict'
const as = require('assert')
const mo = require('mocha')
const path = require('path')
const fs = require('fs')
const os = require('os')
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
    mo.it('maps CDL and MBL units to QUDT unit vocabulary', function () {
      as.equal(getQudtUnit('1/s').value, unitNs('PER-SEC').value)
      as.equal(getQudtUnit('1/K').value, unitNs('PER-K').value)
      as.equal(getQudtUnit('J/(kg.K)').value, unitNs('J-PER-KiloGM-K').value)
      as.equal(getQudtUnit('Pa').value, unitNs('PA').value)
      as.equal(getQudtUnit('1').value, unitNs('UNITLESS').value)
      as.equal(getQudtUnit('cfm').value, unitNs('FT3-PER-MIN').value)
      as.equal(getQudtUnit('kg/kg').value, unitNs('KiloGM-PER-KiloGM').value)
      as.equal(getQudtUnit('m3/(s.m2)').value, unitNs('M3-PER-SEC-M2').value)
      as.equal(getQudtUnit('BtuPerHour'), null)
      as.equal(getQudtUnit(''), null)
    })

    mo.it('maps CDL and MBL quantity kinds to QUDT quantitykind vocabulary', function () {
      as.equal(getQudtQuantityKind('PressureDifference').value, qudtQkNs('Pressure').value)
      as.equal(getQudtQuantityKind('HeatFlowRate').value, qudtQkNs('HeatFlowRate').value)
      as.equal(getQudtQuantityKind('SpecificHeatCapacity').value, qudtQkNs('SpecificHeatCapacity').value)
      as.equal(getQudtQuantityKind('TemperatureSlope').value, qudtQkNs('TemperatureRateOfChange').value)
      as.equal(getQudtQuantityKind('LinearTemperatureCoefficient').value, qudtQkNs('LinearThermalExpansion').value)
      as.equal(getQudtQuantityKind('Density').value, qudtQkNs('Density').value)
      as.equal(getQudtQuantityKind(''), null)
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

    mo.it('falls back to S231:hasUnit, S231:displayUnit, and S231:hasQuantityKind literals and warns on unmapped values', function () {
      const warnings = []
      const origWarn = logger.warn
      logger.warn = function (msg) { warnings.push(msg) }
      try {
        const graph = rdflib.graph()
        const node = s231Ns('TestUnmappedParam')
        const modDict = {
          // A string keeps its quotes, see 'parseModification'.
          unit: { value: '"kpa"' },
          displayUnit: { value: '"customDisplayUnit"' },
          quantity: { value: '"PresureDifference"' }
        }
        addAttributesToNode(graph, s231Ns, 'unit', modDict, node)
        addAttributesToNode(graph, s231Ns, 'displayUnit', modDict, node)
        addAttributesToNode(graph, s231Ns, 'quantity', modDict, node)

        as.equal(graph.any(node, qudtNs('hasUnit')), undefined)
        as.equal(graph.any(node, s231Ns('hasDisplayUnit')), undefined)
        as.equal(graph.any(node, qudtNs('hasQuantityKind')), undefined)

        as.equal(graph.any(node, s231Ns('hasUnit')).value, 'kpa')
        as.equal(graph.any(node, s231Ns('displayUnit')).value, 'customDisplayUnit')
        as.equal(graph.any(node, s231Ns('hasQuantityKind')).value, 'PresureDifference')
        as.equal(warnings.length, 2)
        as.equal(warnings[0], 'Unit kpa could not be mapped to QUDT. Using S231:hasUnit with literal value kpa.')
        as.equal(warnings[1], 'Quantity kind PresureDifference could not be mapped to QUDT. Using S231:hasQuantityKind with literal value PresureDifference.')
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
        as.equal(kCooCoi['S231:hasUnit'], undefined)
        as.equal(kCooCoi['S231:hasQuantityKind'], undefined)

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
        as.equal(dpDes['S231:hasQuantityKind'], 'PresureDifference')

        const customPar = findByLabel(graph, 'customPar')
        as.equal(customPar['qudt:hasUnit'], undefined)
        as.equal(customPar['S231:hasDisplayUnit'], undefined)
        as.equal(customPar['qudt:hasQuantityKind'], undefined)
        as.equal(customPar['S231:hasUnit'], 'customUnit')
        as.equal(customPar['S231:displayUnit'], 'customDisplayUnit')
        as.equal(customPar['S231:hasQuantityKind'], 'CustomQuantity')

        const unmappedUnitValidQuantity = findByLabel(graph, 'unmappedUnitValidQuantity')
        as.equal(unmappedUnitValidQuantity['qudt:hasUnit'], undefined)
        as.equal(unmappedUnitValidQuantity['S231:hasUnit'], 'invalidUnit')
        as.deepEqual(unmappedUnitValidQuantity['qudt:hasQuantityKind'], { '@id': 'q:Time' })

        as.equal(warnings.length, 4)
        as.ok(warnings.includes('Quantity kind PresureDifference could not be mapped to QUDT. Using S231:hasQuantityKind with literal value PresureDifference.'))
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
        pa.getJsons(moFiles, { outputFormat: 'cxf', prettyPrint: true })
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

    mo.it('only refers to S231 classes and properties that s231ClassesProperties.ttl declares', function () {
      // The test above checks the terms of the CXF against the subjects of the ttl. This test checks
      // the ttl itself: a misspelled term, such as S231:Datatype for S231:DataType, is a new IRI that
      // nothing declares, so the classes, shapes and properties that refer to it are silently wrong.
      const ttlBody = fs.readFileSync(path.join(__dirname, '..', 'lib', 's231ClassesProperties.ttl'), 'utf8')
      const schemaGraph = rdflib.graph()
      rdflib.parse(ttlBody, schemaGraph, 'https://data.ashrae.org/s231.ttl', 'text/turtle')
      const s231Base = 'http://data.ashrae.org/S231#'
      const rdfType = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type'
      const isS231 = term => term.termType === 'NamedNode' && term.value.startsWith(s231Base)
      const shorten = iri => `S231:${iri.slice(s231Base.length)}`

      // A term is declared if the ttl gives it a type, e.g. rdfs:Class, rdf:Property or S231:DataType.
      const declaredTerms = new Set(
        schemaGraph.statements
          .filter(st => isS231(st.subject) && st.predicate.value === rdfType)
          .map(st => st.subject.value)
      )

      const undeclaredReferences = new Set()
      for (const st of schemaGraph.statements) {
        for (const term of [st.predicate, st.object]) {
          if (isS231(term) && !declaredTerms.has(term.value)) {
            const subject = isS231(st.subject) ? shorten(st.subject.value) : 'a blank node'
            undeclaredReferences.add(`${shorten(term.value)}, in a statement about ${subject}`)
          }
        }
      }
      as.deepStrictEqual([...undeclaredReferences].sort(), [],
        `s231ClassesProperties.ttl refers to undeclared S231 term(s):\n  ${[...undeclaredReferences].sort().join('\n  ')}`)
    })
  })

  mo.describe('getCxfGraph() — indexed array instances in connect()', function () {
    function component (typeSpecifier, arraySubscripts = '') {
      return {
        type: 'element',
        type_prefix: '',
        type_specifier: typeSpecifier,
        compositionSpecifier: 'public',
        isVector: arraySubscripts !== '',
        arraySubscripts,
        within: 'FromModelica'
      }
    }

    function connectedTo (graph, id) {
      const node = graph['@graph'].find(entry => decodeURIComponent(entry['@id']) === id)
      const connections = node['S231:isConnectedTo'] || []
      return (Array.isArray(connections) ? connections : [connections]).map(connection => decodeURIComponent(connection['@id']))
    }

    function instanceIds (graph, id) {
      const node = graph['@graph'].find(entry => decodeURIComponent(entry['@id']) === id)
      const instances = node['S231:hasInstance'] || []
      return (Array.isArray(instances) ? instances : [instances]).map(instance => decodeURIComponent(instance['@id']))
    }

    function types (graph, id) {
      const node = graph['@graph'].find(entry => decodeURIComponent(entry['@id']) === id)
      const nodeTypes = node['@type'] || []
      return Array.isArray(nodeTypes) ? nodeTypes : [nodeTypes]
    }

    mo.it('preserves scalar indices and expands a known slice element-wise', function () {
      const instances = {
        IndexedArrayConnections: {
          type: 'long_class_specifier',
          class_prefixes: 'block',
          within: 'FromModelica'
        },
        sources: component('Example.Source', '[2,3]'),
        targets: component('Example.Target', '[2]'),
        receiver: component('Example.Receiver'),
        outputs: component('RealOutput', '[3]'),
        inputs: component('RealInput', '[3]')
      }
      const requiredReferences = {
        connections: {
          'sources[2,3].y': ['targets[2].u'],
          'sources[1,:].y': ['receiver.u'],
          'outputs[2]': ['inputs[1]'],
          'sources[config.index,3].y': ['receiver.u']
        }
      }

      const graph = ce.getCxfGraph(instances, requiredReferences, 'IndexedArrayConnections', false, false)
      const base = 'http://example.org#FromModelica.IndexedArrayConnections.'
      const compactBase = 'ex:FromModelica.IndexedArrayConnections.'

      as.deepEqual(connectedTo(graph, base + 'sources[2,3].y'), [base + 'targets[2].u'])
      as.deepEqual(connectedTo(graph, base + 'outputs[2]'), [base + 'inputs[1]'])
      as.deepEqual(connectedTo(graph, base + 'sources[config.index,3].y'), [compactBase + 'receiver.u'])
      as.ok(instanceIds(graph, compactBase + 'sources').includes(base + 'sources[2,3]'))
      as.ok(instanceIds(graph, base + 'sources[2,3]').includes(base + 'sources[2,3].y'))
      as.deepEqual(types(graph, base + 'outputs[2]'), ['S231:RealOutput'])
      as.deepEqual(types(graph, base + 'inputs[1]'), ['S231:RealInput'])
      for (let i = 1; i <= 3; i++) {
        as.deepEqual(connectedTo(graph, base + `sources[1,${i}].y`), [base + `receiver.u[${i}]`])
      }
    })

    const block = {
      type: 'long_class_specifier',
      class_prefixes: 'block',
      within: 'FromModelica'
    }
    const base = 'http://example.org#FromModelica.IndexedArrayConnections.'

    function integerParameter (binding, final = true) {
      const declaration = binding === undefined ? {} : { modification: { equal: true, expression: { simple_expression: binding } } }
      return Object.assign(component('Integer'), { type_prefix: 'parameter', final, single_component_list: { declaration } })
    }

    function withWarnings (run) {
      const warnings = []
      const origWarn = logger.warn
      logger.warn = function (msg) { warnings.push(msg) }
      try {
        return { result: run(), warnings }
      } finally {
        logger.warn = origWarn
      }
    }

    function edges (graph) {
      return graph['@graph'].flatMap(node => {
        const targets = node['S231:isConnectedTo'] || []
        return (Array.isArray(targets) ? targets : [targets]).map(target =>
          `${decodeURIComponent(node['@id']).split('IndexedArrayConnections.')[1]} -> ${decodeURIComponent(target['@id']).split('IndexedArrayConnections.')[1]}`)
      }).sort()
    }

    mo.it('expands slices over parameter-sized arrays, ranges and vector subscripts', function () {
      const instances = {
        IndexedArrayConnections: block,
        n: integerParameter('3'),
        con: component('Example.Source', '[n]'),
        y: component('RealOutput', '[n]'),
        z: component('RealOutput', '[2]'),
        w: component('RealOutput', '[2]')
      }
      const connections = { 'con[:].y': ['y'], 'con[1:2].y': ['z'], 'con[{1,3}].y': ['w'] }
      const graph = ce.getCxfGraph(instances, { connections }, 'IndexedArrayConnections', false, false)
      as.deepEqual(edges(graph), [
        'con[1].y -> w[1]', 'con[1].y -> y[1]', 'con[1].y -> z[1]', 'con[2].y -> y[2]',
        'con[2].y -> z[2]', 'con[3].y -> w[2]', 'con[3].y -> y[3]'
      ].sort())
    })

    mo.it('indexes the elements of an instance array, not its ports', function () {
      const instances = {
        IndexedArrayConnections: block,
        u: component('RealInput', '[2]'),
        gai: component('Example.Gain', '[2]'),
        y: component('RealOutput', '[2]')
      }
      const connections = { 'u[:]': ['gai.u'], 'gai.y': ['y[:]'] }
      const graph = ce.getCxfGraph(instances, { connections }, 'IndexedArrayConnections', false, false)
      as.deepEqual(edges(graph), ['gai[1].y -> y[1]', 'gai[2].y -> y[2]', 'u[1] -> gai[1].u', 'u[2] -> gai[2].u'])
      as.ok(instanceIds(graph, base + 'gai[1]').includes(base + 'gai[1].u'))
    })

    mo.it('fills a slice on a port from the other side', function () {
      const instances = {
        IndexedArrayConnections: block,
        u: component('RealInput', '[3]'),
        sum: component('Example.Sum')
      }
      const graph = ce.getCxfGraph(instances, { connections: { u: ['sum.u[:]'] } }, 'IndexedArrayConnections', false, false)
      as.deepEqual(edges(graph), ['u[1] -> sum.u[1]', 'u[2] -> sum.u[2]', 'u[3] -> sum.u[3]'])
    })

    mo.it('evaluates parameter, end and spaced subscripts to one element', function () {
      const instances = {
        IndexedArrayConnections: block,
        n: integerParameter('3'),
        con: component('Example.Source', '[3]'),
        a: component('RealOutput'),
        b: component('RealOutput'),
        c: component('RealOutput'),
        d: component('RealOutput')
      }
      const connections = { 'con[n].y': ['a'], 'con[ 3 ].y': ['b'], 'con[end].y': ['c'], 'con[n -1].y': ['d'] }
      const graph = ce.getCxfGraph(instances, { connections }, 'IndexedArrayConnections', false, false)
      as.deepEqual(edges(graph), ['con[2].y -> d', 'con[3].y -> a', 'con[3].y -> b', 'con[3].y -> c'])
      as.deepEqual(instanceIds(graph, 'ex:FromModelica.IndexedArrayConnections.con').filter(id => id.includes('[')).sort(),
        [base + 'con[2]', base + 'con[3]'])
    })

    mo.it('indexes the other side of a slice of length one', function () {
      const instances = {
        IndexedArrayConnections: block,
        con: component('Example.Source', '[1]'),
        y: component('RealOutput', '[1]')
      }
      const graph = ce.getCxfGraph(instances, { connections: { 'con[:].y': ['y'] } }, 'IndexedArrayConnections', false, false)
      as.deepEqual(edges(graph), ['con[1].y -> y[1]'])
    })

    mo.it('writes a connection as in the source, with a warning, if the sizes do not match or cannot be evaluated', function () {
      const instances = {
        IndexedArrayConnections: block,
        m: integerParameter(),
        con: component('Example.Source', '[3]'),
        dyn: component('Example.Source', '[m]'),
        y: component('RealOutput', '[2]'),
        y2: component('RealOutput', '[m]')
      }
      const connections = { 'con[:].y': ['y'], 'dyn[:].y': ['y2'], 'con[3:1].y': ['y2'], 'con[0].y': ['y2'] }
      const { result: graph, warnings } = withWarnings(() =>
        ce.getCxfGraph(instances, { connections }, 'IndexedArrayConnections', false, false))
      as.deepEqual(edges(graph), ['con[0].y -> y2', 'con[3:1].y -> y2', 'con[:].y -> y', 'dyn[:].y -> y2'])
      as.equal(warnings.length, 4)
    })

    mo.it('does not evaluate a parameter that is not final, as it can be changed where the class is used', function () {
      const instances = {
        IndexedArrayConnections: block,
        n: integerParameter('3', false),
        con: component('Example.Source', '[n]'),
        y: component('RealOutput', '[n]'),
        z: component('RealOutput', '[2]')
      }
      const connections = { 'con.y': ['y'], 'con[:].y': ['y'], 'con[1:2].y': ['z'] }
      const { result: graph, warnings } = withWarnings(() =>
        ce.getCxfGraph(instances, { connections }, 'IndexedArrayConnections', false, false))
      // The whole array stays one connection and the slice over all of it is reported;
      // elements named by literal indices exist whatever n is, and are expanded.
      as.deepEqual(edges(graph), ['con.y -> y', 'con[1].y -> z[1]', 'con[2].y -> z[2]', 'con[:].y -> y'])
      as.equal(warnings.length, 1)
    })

    mo.it('pairs the elements of a slice by position, not by index', function () {
      const instances = {
        IndexedArrayConnections: block,
        con: component('Example.Source', '[3]'),
        yA: component('RealOutput', '[2]'),
        yC: component('RealOutput', '[3]'),
        sum: component('Example.Sum'),
        sum2: component('Example.Sum')
      }
      const connections = { 'con[2:3].y': ['yA'], 'con[3:-1:1].y': ['yC'], 'con[{1,3}].y': ['sum.u[:]'], 'con[1:2].y': ['sum2.u[{2,4}]'] }
      const graph = ce.getCxfGraph(instances, { connections }, 'IndexedArrayConnections', false, false)
      as.deepEqual(edges(graph), [
        'con[1].y -> sum.u[1]', 'con[1].y -> sum2.u[2]', 'con[1].y -> yC[3]', 'con[2].y -> sum2.u[4]', 'con[2].y -> yA[1]',
        'con[2].y -> yC[2]', 'con[3].y -> sum.u[2]', 'con[3].y -> yA[2]', 'con[3].y -> yC[1]'
      ].sort())
    })

    mo.it('reads missing trailing subscripts and end in expressions', function () {
      const instances = {
        IndexedArrayConnections: block,
        con: component('Example.Source', '[2,3]'),
        y: component('RealOutput', '[3]'),
        a: component('RealOutput')
      }
      const graph = ce.getCxfGraph(instances, { connections: { 'con[2].y': ['y'], 'con[1,end-1].y': ['a'] } }, 'IndexedArrayConnections', false, false)
      as.deepEqual(edges(graph), ['con[1,2].y -> a', 'con[2,1].y -> y[1]', 'con[2,2].y -> y[2]', 'con[2,3].y -> y[3]'])
    })

    mo.it('warns when slices of ports are kept as written', function () {
      const instances = {
        IndexedArrayConnections: block,
        rep: component('Example.Replicator'),
        sum: component('Example.Sum')
      }
      const { result: graph, warnings } = withWarnings(() =>
        ce.getCxfGraph(instances, { connections: { 'rep.y[:]': ['sum.u[:]'] } }, 'IndexedArrayConnections', false, false))
      as.deepEqual(edges(graph), ['rep.y[:] -> sum.u[:]'])
      as.equal(warnings.length, 1)
    })

    mo.it('reads nested subscripts, blanks and quoted names, and rejects a malformed reference', function () {
      const instances = {
        IndexedArrayConnections: block,
        con: component('Example.Source', '[3]'),
        idx: component('Integer', '[2]'),
        "'a.b'": component('Example.Source'),
        "'x[1]'": component('Example.Source', '[2]'),
        y: component('RealOutput'),
        z: component('RealOutput'),
        w: component('RealOutput', '[2]')
      }
      const connections = { 'con[idx[1]].y': ['z'], 'con [2] . y': ['y'], "'a.b'.y": ['z'], "'x[1]'.y": ['w'] }
      const { result: graph, warnings } = withWarnings(() =>
        ce.getCxfGraph(instances, { connections }, 'IndexedArrayConnections', false, false))
      as.deepEqual(edges(graph), [
        "'a.b'.y -> z", "'x[1]'[1].y -> w[1]", "'x[1]'[2].y -> w[2]", 'con[2].y -> y', 'con[idx[1]].y -> z'
      ])
      as.equal(warnings.length, 1)
      as.throws(() => ce.getCxfGraph(instances, { connections: { 'con..y': ['z'] } }, 'IndexedArrayConnections', false, false),
        /Invalid component reference 'con\.\.y': a name is empty/)
    })

    mo.describe('ports of the elements of an array of a class of a library that is not on MODELICAPATH', function () {
      // The library is written to a temporary directory, so that its classes are only found
      // with the lookup of the input files.
      const files = {
        'package.mo': 'within ;\npackage ArrLib "Library of the tests"\nend ArrLib;\n',
        'Blk.mo': `within ArrLib;
block Blk "Block with an input and an output"
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u "Input";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y "Output";
equation
  connect(u, y);
end Blk;
`,
        'Top.mo': `within ArrLib;
block Top "Array of blocks of the library"
  ArrLib.Blk blk[2] "Blocks";
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u[2] "Inputs";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y "Output";
equation
  connect(u[1], blk[1].u);
  connect(u[2], blk[2].u);
  connect(blk[2].y, y);
end Top;
`,
        'PartialTop.mo': `within ArrLib;
partial block PartialTop "Interface of the controller"
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u[2] "Inputs";
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y "Output";
end PartialTop;
`,
        'Interface.mo': `within ArrLib;
partial model Interface "Model with a replaceable controller"
  replaceable ArrLib.Top ctl constrainedby ArrLib.PartialTop "Controller";
end Interface;
`,
        'Plant.mo': `within ArrLib;
model Plant "Model with a controller annotated as controls"
  extends ArrLib.Interface(
    redeclare replaceable ArrLib.Top ctl "Controller" annotation (__cdl(isControls=true)));
end Plant;
`
      }
      let tempDir
      let libraryDir

      mo.before(function () {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxfArrayPorts-'))
        libraryDir = path.join(tempDir, 'ArrLib')
        fs.mkdirSync(libraryDir)
        Object.entries(files).forEach(([name, content]) => fs.writeFileSync(path.join(libraryDir, name), content))
      })

      mo.after(function () {
        ut.removeDir(tempDir)
      })

      function assertPortTypes (cxfFile) {
        const graph = JSON.parse(fs.readFileSync(cxfFile, 'utf8'))
        const base = 'http://example.org#ArrLib.Top.'
        as.deepEqual(types(graph, base + 'blk[1].u'), ['S231:RealInput'])
        as.deepEqual(types(graph, base + 'blk[2].u'), ['S231:RealInput'])
        as.deepEqual(types(graph, base + 'blk[2].y'), ['S231:RealOutput'])
      }

      mo.it('types them when the class is exported', function () {
        const outDir = path.join(tempDir, 'class')
        const top = path.join(libraryDir, 'Top.mo')
        pa.getJsons([top], { outputFormat: 'cxf', directory: outDir })
        assertPortTypes(ut.getOutputFile(top, 'cxf', outDir))
      })

      mo.it('types them when the instance annotated with isControls is exported', function () {
        const outDir = path.join(tempDir, 'controls')
        const plant = path.join(libraryDir, 'Plant.mo')
        const lookup = ut.createLookup([plant])
        pa.getJsons([plant], { outputFormat: 'objects', directory: outDir, lookup, isFollowed: pa.isFollowedForControlsExport })
        ce.getCxfFromModelica(plant, outDir, false, lookup)
        assertPortTypes(ut.getOutputFile(path.join(libraryDir, 'Top.mo'), 'cxf', outDir))
      })

      mo.it('needs the lookup of the classes to read their objects', function () {
        as.throws(() => ce.getCxfGraph({}, {}, 'Top', false, false, new Set(), null, tempDir),
          /getCxfGraph needs the lookup of the classes to read the objects in/)
      })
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
          .filter((n) => typesOf(n).includes('http://data.ashrae.org/S231#EnumerationDatatype'))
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

  mo.it('CXF-Core.jsonld has a type for each node of an elementary block', function () {
    // The protected elements of an elementary block are not exported, not even in part.
    const core = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'CXF-Core.jsonld'), 'utf8'))
    const orphans = core['@graph'].filter((n) => n['@type'] === undefined && n['S231:isFinal'] !== undefined && Object.keys(n).length === 2)
    as.deepStrictEqual(orphans.map((n) => n['@id']), [])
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

  mo.describe('String parameter values (S231:value is Modelica expression text)', function () {
    const moFile = path.join(__dirname, 'FromModelica', 'StringParameters.mo')
    const cxfFile = path.join(process.cwd(), 'cxf', 'FromModelica', 'StringParameters.jsonld')
    let graph

    function nodeById (id) {
      const node = graph.find(n => n['@id'] === id)
      as.ok(node !== undefined, `node ${id} missing from the CXF graph`)
      return node
    }

    mo.before(function () {
      pa.getJsons([moFile], { outputFormat: 'cxf', prettyPrint: true })
      graph = JSON.parse(fs.readFileSync(cxfFile, 'utf8'))['@graph']
    })

    mo.it('keeps the quotes of a string literal', function () {
      as.strictEqual(nodeById('ex:FromModelica.StringParameters.quantityUnit')['S231:value'], '"W"')
      as.strictEqual(nodeById('ex:FromModelica.StringParameters.compoundUnit')['S231:value'], '"kg/s"')
    })

    mo.it('writes a parameter reference as the bare identifier', function () {
      as.strictEqual(nodeById('ex:FromModelica.StringParameters.unitAlias')['S231:value'], 'quantityUnit')
    })

    mo.it('keeps the quotes of a string literal in a class modification', function () {
      const message = nodeById('ex:FromModelica.StringParameters.assMes.message')
      as.strictEqual(message['S231:value'], '"Amount \'triAmo\' must not be \\"zero\\""')
      as.strictEqual(message['S231:isFinal'], true)
    })

    mo.it('writes the literal "true" as a string, and true as a Boolean', function () {
      as.strictEqual(nodeById('ex:FromModelica.StringParameters.notABoolean')['S231:value'], '"true"')
      as.strictEqual(nodeById('ex:FromModelica.StringParameters.isBoolean')['S231:value'], true)
    })

    mo.it('maps a literal unit to QUDT, and not a parameter reference', function () {
      const uLit = nodeById('ex:FromModelica.StringParameters.uLit')
      as.deepStrictEqual(uLit['qudt:hasUnit'], { '@id': 'unit:W' })
      const uRef = nodeById('ex:FromModelica.StringParameters.uRef')
      as.strictEqual(uRef['qudt:hasUnit'], undefined)
    })
  })
})
