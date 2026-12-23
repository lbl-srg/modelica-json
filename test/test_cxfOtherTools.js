'use strict'
/**
 * CXF as another tool writes it: the translator must read any form of JSON-LD,
 * and any S231 data that conforms to the standard, not only what this package
 * exports. See "CXF of other tools" in docs/cxf-to-cdl-translation.md.
 *
 * The forms of JSON-LD are written by the `jsonld` library, which is the
 * reference implementation, so that they don't depend on how this package
 * understands JSON-LD. Several other tests are cases that were found with the
 * CXF of https://github.com/jscott3201/open-control-engine, which is not
 * based on Modelica.
 */
const as = require('assert')
const fs = require('fs')
const glob = require('glob')
const jsonld = require('jsonld')
const mo = require('mocha')
const os = require('os')
const path = require('path')
const eq = require('./roundtrip/cdlEquivalence.js')
const pa = require('../lib/parser.js')
const { cxfToModelica, cxfToModelicaWithWarnings } = require('../lib/cxfToModelica.js')

const referenceDir = path.join(__dirname, 'reference', 'cxf')
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const core = readJson(path.join(__dirname, '..', 'CXF-Core.jsonld'))
const fixtures = glob.sync('{FromModelica,TopLevel}/*.mo', { cwd: __dirname }).sort()
  .map((file) => ({ file, cxfFile: path.join(referenceDir, file.replace('TopLevel/', '').replace(/\.mo$/, '.jsonld')) }))
  .filter(({ cxfFile }) => fs.existsSync(cxfFile))
  .map(({ file, cxfFile }) => ({ file, cxfFile, source: fs.readFileSync(path.join(__dirname, file), 'utf8'), cxf: readJson(cxfFile) }))

const S231 = 'http://data.ashrae.org/S231#'
const NODE_PROPERTIES = ['hasInput', 'hasOutput', 'hasParameter', 'hasConstant', 'containsBlock', 'hasInstance', 'isConnectedTo']

/** The document without the properties of this package, which another tool doesn't have. */
function withoutLbl (value) {
  if (Array.isArray(value)) return value.map(withoutLbl)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('LBL')).map(([key, v]) => [key, withoutLbl(v)]))
}

/** The S231 data of a document, in an order that can be compared. The lines are those of the CDL file, so they are left out. */
function s231Data (cxf) {
  const data = {}
  for (const node of withoutLbl(cxf['@graph'] ?? [cxf])) {
    data[node['@id']] = Object.fromEntries(Object.entries(node).filter(([key]) => !key.startsWith('S231:cdlLineNum'))
      .map(([key, value]) => [key, [value].flat().map((v) => JSON.stringify(v)).sort()]))
  }
  return data
}

/** A context with terms, type coercion and aliases of the keywords, as a web application would use. */
const TERMS = {
  '@vocab': S231,
  id: '@id',
  type: '@type',
  site: 'http://example.org#',
  unit: 'http://qudt.org/vocab/unit/',
  ...Object.fromEntries(NODE_PROPERTIES.map((name) => [name, { '@id': S231 + name, '@type': '@id', '@container': '@set' }])),
  isOfDataType: { '@id': `${S231}isOfDataType`, '@type': '@vocab' },
  name: `${S231}label`
}

/** Writes a document in each form of JSON-LD. */
const FORMS = {
  'expanded, without any @context': (cxf) => jsonld.expand(cxf),
  'flattened, with full IRIs': (cxf) => jsonld.flatten(cxf),
  'compacted with @vocab, terms, coerced types and aliases of @id and @type': (cxf) => jsonld.compact(cxf, TERMS),
  'compacted with ids that are relative to @base': (cxf) => jsonld.compact(cxf, { S231, '@base': 'http://example.org' }),
  'with the nodes embedded in each other': (cxf) => jsonld.frame(cxf, { '@context': { S231 }, '@type': 'S231:Block' }, { embed: '@once', omitGraph: false }),
  'from RDF, with the type of each literal': async (cxf) => jsonld.fromRDF(await jsonld.toRDF(cxf, { format: 'application/n-quads' }), { format: 'application/n-quads' })
}

/**
 * Whether a fixture can't be framed: the frame only selects blocks, and the
 * library drops `false` from the values `[false, true]` of S231:generatePointlist.
 */
const isNotFramed = (form, file, cxf) => form.includes('embedded') &&
  (!JSON.stringify(cxf).includes('"S231:Block"') || file.endsWith('MyControllerWithExportAnnotation1.mo'))

const quiet = { onWarning: () => {} }
const codes = ({ warnings }) => warnings.map(({ code }) => code)
const MUL = 'Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter'

/** The CXF of a block `P.B` with a gain, where a test can change the document or a node. */
function gainBlock (change = () => {}) {
  const nodes = {
    class: { '@id': 'ex:P.B', '@type': 'S231:Block', 'S231:label': 'B', 'S231:hasInput': { '@id': 'ex:P.B.u' }, 'S231:hasOutput': { '@id': 'ex:P.B.y' }, 'S231:containsBlock': { '@id': 'ex:P.B.gai' } },
    u: { '@id': 'ex:P.B.u', '@type': 'S231:RealInput', 'S231:label': 'u', 'S231:isConnectedTo': { '@id': 'ex:P.B.gai.u' } },
    y: { '@id': 'ex:P.B.y', '@type': 'S231:RealOutput', 'S231:label': 'y' },
    gai: { '@id': 'ex:P.B.gai', '@type': `ex:${MUL}`, 'S231:label': 'gai' },
    k: { '@id': 'ex:P.B.gai.k', 'S231:value': 2 },
    gaiY: { '@id': 'ex:P.B.gai.y', 'S231:isConnectedTo': { '@id': 'ex:P.B.y' } }
  }
  const cxf = { '@context': { S231, ex: 'http://example.org#' } }
  change(nodes, cxf)
  return { ...cxf, '@graph': Object.values(nodes) }
}
const translate = (cxf) => cxfToModelicaWithWarnings(cxf, { library: [core] })
const expected = translate(gainBlock()).modelica

mo.describe('CXF of other tools', function () {
  mo.describe('forms of JSON-LD', function () {
    for (const [name, write] of Object.entries(FORMS)) {
      // The text of the source is only used if the S231 data is the exported one, so this also tests that all of it is read.
      mo.it(`${name}: CDL -> CXF -> CDL is still byte-identical`, async function () {
        for (const { file, source, cxf } of fixtures) {
          if (isNotFramed(name, file, cxf)) continue
          as.strictEqual(cxfToModelica(await write(cxf), quiet), source, file)
        }
      })
    }

    mo.it('components in the class, as blank nodes', function () {
      const cxf = {
        '@context': { '@vocab': S231, ex: 'http://example.org#' },
        '@id': 'ex:P.B',
        '@type': 'Block',
        label: 'B',
        hasInput: { '@type': 'RealInput', label: 'u', isConnectedTo: { '@id': '_:gaiU' } },
        hasOutput: { '@id': '_:y', '@type': 'RealOutput', label: 'y' },
        containsBlock: {
          '@type': `ex:${MUL}`,
          label: 'gai',
          hasInput: { '@id': '_:gaiU', label: 'u' },
          hasParameter: { label: 'k', value: 2 },
          hasOutput: { label: 'y', isConnectedTo: { '@id': '_:y' } }
        }
      }
      as.strictEqual(translate(cxf).modelica, expected)
    })

    mo.it('components whose ids are UUIDs', function () {
      const ids = new Map()
      const text = JSON.stringify(gainBlock((nodes) => {
        Object.assign(nodes.class, { 'S231:hasInput': { '@id': 'ex:P.B.u' } })
        nodes.gai['S231:hasInstance'] = ['u', 'k', 'y'].map((name) => ({ '@id': `ex:P.B.gai.${name}` }))
        nodes.k['S231:label'] = 'k'
        nodes.gaiY['S231:label'] = 'y'
        nodes.gaiU = { '@id': 'ex:P.B.gai.u', 'S231:label': 'u' }
      })).replace(/"ex:P\.B\.([\w.]+)"/g, (_, name) => {
        if (!ids.has(name)) ids.set(name, `"urn:uuid:00000000-0000-4000-8000-00000000000${ids.size}"`)
        return ids.get(name)
      })
      as.strictEqual(translate(JSON.parse(text)).modelica, expected)
    })

    mo.it('a node without an id or a name is an error', function () {
      as.throws(() => translate(gainBlock(({ u }) => { delete u['@id'] })), /missing "@id"/)
    })

    mo.it('nested graphs, @reverse, @included and a node in several parts', function () {
      const cxf = gainBlock((nodes) => {
        delete nodes.class['S231:containsBlock']
        nodes.gai['@reverse'] = { 'S231:containsBlock': { '@id': 'ex:P.B' } }
        nodes.gai['@included'] = [nodes.k]
        nodes.u['@graph'] = [{ ...nodes.y, 'S231:label': undefined }, { '@id': 'ex:P.B.y', 'S231:label': 'y' }]
        delete nodes.k
        delete nodes.y
      })
      as.strictEqual(translate(JSON.parse(JSON.stringify(cxf))).modelica, expected)
    })

    mo.it('a @list of components, and a context of a node', function () {
      const cxf = gainBlock((nodes) => {
        nodes.class['S231:containsBlock'] = { '@list': [{ '@id': 'ex:P.B.gai' }] }
        nodes.y = { '@context': { x: 'http://example.org#P.' }, '@id': 'x:B.y', '@type': 'S231:RealOutput', 'S231:label': 'y' }
      })
      as.strictEqual(translate(cxf).modelica, expected)
    })

    mo.it('a vector as a @list, as several values with a warning, and as text', function () {
      const translateSum = (value) => translate(gainBlock(({ gai, k }) => {
        gai['@type'] = 'ex:Buildings.Controls.OBC.CDL.Reals.MultiSum'
        k['S231:value'] = value
      }))
      const one = { '@value': '1.0', '@type': 'http://www.w3.org/2001/XMLSchema#double' }
      const list = translateSum({ '@list': [one, 1, 2.5] })
      as.ok(list.modelica.includes('gai(k = {1, 1, 2.5})'), list.modelica)
      as.ok(!codes(list).includes('unordered-values'))
      const several = translateSum([one, 1, 2.5])
      as.strictEqual(several.modelica, list.modelica)
      as.ok(codes(several).includes('unordered-values'))
      as.strictEqual(translateSum('{1, 1, 2.5}').modelica, list.modelica)
    })

    mo.it('what is not read is an error: a remote context, and a container that changes the meaning', function () {
      as.throws(() => translate(gainBlock((_, cxf) => { cxf['@context'] = 'https://vendor.example/cxf.jsonld' })), /remote contexts are not read/)
      as.throws(() => translate(gainBlock(({ y }) => { y['@context'] = 'https://vendor.example/cxf.jsonld' })), /remote contexts are not read/)
      as.throws(() => translate(gainBlock(({ y }, cxf) => {
        cxf['@context'].text = { '@id': 'S231:description', '@container': '@language' }
        y.text = { en: 'Output' }
      })), /"@language" in the "@context" is not supported/)
    })

    mo.it('an error has the line of the node, whatever the name of @id', function () {
      const source = JSON.stringify(gainBlock(({ y }) => { y['@type'] = 'S231:Bogus' }), null, 2).replaceAll('"@id"', '"id"')
        .replace('"@context": {', '"@context": { "id": "@id",')
      const line = source.split('\n').findIndex((l) => /^ {6}"id": "ex:P.B.y"/.test(l)) + 1
      as.ok(line > 0)
      as.throws(() => cxfToModelica(JSON.parse(source), { source, fileName: 'a.jsonld' }), new RegExp(`on node ex:P\\.B\\.y \\(a\\.jsonld:${line}\\)`))
    })
  })

  mo.describe('S231 data that this package does not export', function () {
    mo.it('no labels: the names are those of the ids', function () {
      const cxf = gainBlock((nodes) => Object.values(nodes).forEach((node) => delete node['S231:label']))
      as.strictEqual(translate(cxf).modelica, expected)
    })

    mo.it('labels that are not names', function () {
      const { modelica, warnings } = translate(gainBlock((nodes) => {
        nodes.class['S231:label'] = 'AHU-1 supply'
        nodes.u['S231:label'] = 'Zone temperature'
      }))
      as.strictEqual(modelica, expected)
      as.ok(warnings.some(({ code, nodeId }) => code === 'label-not-name' && nodeId === 'ex:P.B.u'))
    })

    mo.it('a name that Modelica does not have is an error, not CDL that does not parse', function () {
      const rename = (name) => JSON.parse(JSON.stringify(gainBlock()).replaceAll('P.B.gai', `P.B.${name}`).replace('"S231:label":"gai"', '"S231:description":""'))
      as.throws(() => translate(rename('outer')), /ex:P\.B\.outer can't be written, as 'outer' is a reserved word/)
      as.throws(() => translate(rename('ahu.gai')), /'ahu\.gai' is not a name in Modelica/)
    })

    mo.it('connectors that only have a data type', function () {
      const cxf = gainBlock(({ u, y }) => [u, y].forEach((node) => {
        delete node['@type']
        node['S231:isOfDataType'] = { '@id': 'S231:Real' }
      }))
      as.strictEqual(translate(cxf).modelica, expected)
    })

    mo.it('a class that has the type of the block that it is an instance of', function () {
      as.strictEqual(translate(gainBlock((nodes) => { nodes.class['@type'] = 'ex:Vendor.Gain' })).modelica, expected)
    })

    mo.it('the content of a composite block at its instance is not written', function () {
      const { modelica, warnings } = translate(gainBlock((nodes) => {
        nodes.gai['@type'] = 'ex:P.Sub'
        nodes.gai['S231:containsBlock'] = { '@id': 'ex:P.B.gai.inn' }
        nodes.inn = { '@id': 'ex:P.B.gai.inn', '@type': `ex:${MUL}` }
        nodes.innK = { '@id': 'ex:P.B.gai.inn.k', 'S231:value': 'k' }
        nodes.gaiU = { '@id': 'ex:P.B.gai.u', 'S231:isConnectedTo': { '@id': 'ex:P.B.gai.inn.u' } }
        nodes.innY = { '@id': 'ex:P.B.gai.inn.y', 'S231:isConnectedTo': { '@id': 'ex:P.B.gai.y' } }
      }))
      as.ok(/ P\.Sub gai\(k = 2\)/.test(modelica) && !modelica.includes('inn'), modelica)
      as.strictEqual(modelica.match(/connect\(/g).length, 2)
      as.ok(warnings.some(({ code, nodeId }) => code === 'inner-block' && nodeId === 'ex:P.B.gai'))
    })

    mo.it('a node for each element of the input of a block that is a vector', function () {
      for (const name of ['u2', 'u_2']) {
        const { modelica, warnings } = translate(gainBlock(({ u, gai, k }) => {
          gai['@type'] = 'ex:Buildings.Controls.OBC.CDL.Reals.MultiMax'
          k['@id'] = 'ex:P.B.gai.nin'
          u['S231:isConnectedTo'] = { '@id': `ex:P.B.gai.${name}` }
        }))
        as.ok(modelica.includes('connect(u, gai.u[2])'), modelica)
        as.ok(!codes({ warnings }).includes('unknown-member'))
      }
      // u1 and u2 are the inputs of this block, not elements of an input u.
      as.ok(translate(gainBlock(({ u, gai }) => {
        gai['@type'] = 'ex:Buildings.Controls.OBC.CDL.Reals.Add'
        u['S231:isConnectedTo'] = { '@id': 'ex:P.B.gai.u2' }
      })).modelica.includes('connect(u, gai.u2)'))
    })

    mo.it('an enumeration: warns that the order of its literals is not recorded', function () {
      const { modelica, warnings } = translate({
        '@context': { S231, ex: 'http://example.org#' },
        '@graph': [
          { '@id': 'ex:P.E', '@type': 'S231:EnumerationDatatype' },
          { '@id': 'ex:P.E.b', '@type': 'ex:P.E' },
          { '@id': 'ex:P.E.a', '@type': 'ex:P.E', 'S231:description': 'A' }
        ]
      })
      as.strictEqual(modelica, 'within P;\ntype E = enumeration(\n    b,\n    a "A");\n')
      as.deepStrictEqual(codes({ warnings }), ['literal-order'])
    })

    mo.it('an enumeration: LBL:literalIndex gives the order of its literals', function () {
      const enumeration = (...indices) => translate({
        '@context': { S231, LBL: 'urn:lbl#', ex: 'http://example.org#' },
        '@graph': [
          { '@id': 'ex:P.E', '@type': 'S231:EnumerationDatatype' },
          ...indices.map((index, i) => ({
            '@id': `ex:P.E.${'abc'[i]}`, '@type': 'ex:P.E', ...(index === undefined ? {} : { 'LBL:literalIndex': index })
          }))
        ]
      })
      const integer = (value) => ({ '@value': value, '@type': 'http://www.w3.org/2001/XMLSchema#integer' })
      const cases = [
        { indices: [3, 1, 2], order: 'bca' },
        { indices: [integer('10'), integer('9'), integer('1')], order: 'cba' },
        // A literal was removed
        { indices: [5, 1, 3], order: 'bca' },
        // The index of a literal is missing, not valid, or that of another one
        { indices: [undefined, 2, 1], order: 'cba', isReported: true },
        { indices: [0, 2, 1], order: 'cba', isReported: true },
        { indices: ['x', 2, 1], order: 'cba', isReported: true },
        { indices: [2, 2, 1], order: 'cab', isReported: true }
      ]
      for (const { indices, order, isReported = false } of cases) {
        const { modelica, warnings } = enumeration(...indices)
        as.strictEqual(modelica, `within P;\ntype E = enumeration(\n    ${[...order].join(',\n    ')});\n`, JSON.stringify(indices))
        as.deepStrictEqual(codes({ warnings }), isReported ? ['literal-order'] : [], JSON.stringify(indices))
      }
    })

    mo.it('a final attribute whose value is missing is reported', function () {
      const { warnings } = translate(gainBlock(({ u }) => { u['S231_SSPC:finalAttribute'] = ['unit', 'min'] }))
      as.ok(warnings.some(({ code, message }) => code === 'lost-attribute' && message.includes('min, unit of ex:P.B.u')))
    })
  })

  mo.describe('order of the literals of an enumeration', function () {
    const source = 'within P;\ntype E = enumeration(\n    winter "W",\n    autumn,\n    summer "S",\n    fall) "Seasons";\n'
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'literal-order-'))
    mo.after(() => fs.rmSync(dir, { recursive: true }))

    /** CDL -> CXF */
    const toCxf = (text) => {
      fs.mkdirSync(path.join(dir, 'P'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'P', 'E.mo'), text)
      pa.getJsons([path.join(dir, 'P', 'E.mo')], { outputFormat: 'cxf', directory: dir })
      return readJson(path.join(dir, 'cxf', 'P', 'E.jsonld'))
    }
    const indices = (cxf) => Object.fromEntries(cxf['@graph'].filter((node) => 'LBL:literalIndex' in node)
      .map((node) => [node['S231:label'], node['LBL:literalIndex']]))

    mo.it('is kept by several round trips without the source layout, whatever the order of the nodes', function () {
      let text = source
      for (let i = 0; i < 3; i++) {
        const cxf = toCxf(text)
        as.deepStrictEqual(indices(cxf), { winter: 1, autumn: 2, summer: 3, fall: 4 })
        for (const node of cxf['@graph']) delete node['LBL:sourceLayout']
        const results = [cxf['@graph'], [...cxf['@graph']].reverse()].map((nodes) => translate({ ...cxf, '@graph': nodes }))
        for (const { modelica, warnings } of results) {
          as.strictEqual(modelica, source)
          as.deepStrictEqual(codes({ warnings }), [])
        }
        text = results[1].modelica
      }
    })

    mo.it('is that of the index if it was changed after the export', function () {
      const cxf = toCxf(source)
      for (const node of cxf['@graph']) {
        if ('LBL:literalIndex' in node) node['LBL:literalIndex'] = 5 - node['LBL:literalIndex']
      }
      const { modelica, warnings } = translate(cxf)
      as.deepStrictEqual(modelica.match(/winter|autumn|summer|fall/g), ['fall', 'summer', 'autumn', 'winter'])
      as.deepStrictEqual(codes({ warnings }), ['source-changed'])
    })
  })

  mo.describe('the fixtures without any LBL: property', function () {
    const library = [core, ...fixtures.map(({ cxf }) => withoutLbl(cxf))]
    const translateFixture = ({ cxf }) => cxfToModelica(withoutLbl(cxf), { ...quiet, library, autoLayout: false, connectionLines: false })
    // MisplacedInfoWithEquation has an equation, which is not CDL (7.9).
    const cdlFixtures = fixtures.filter(({ file }) => !file.endsWith('MisplacedInfoWithEquation.mo'))

    mo.describe('CXF -> CDL is equivalent to the source', function () {
      for (const fixture of cdlFixtures) {
        mo.it(fixture.file, function () {
          const result = eq.compareModelica(fixture.source, translateFixture(fixture))
          as.ok(result.equivalent, eq.formatDiffs(result.diffs))
        })
      }
    })

    mo.describe('CXF -> CDL -> CXF gives the same S231 data', function () {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxf2cdl2cxf-'))
      const moFileOf = ({ cxfFile }) => path.join(dir, path.relative(referenceDir, cxfFile).replace(/\.jsonld$/, '.mo'))

      mo.before(function () {
        // All files are written first, as the fixtures use each other
        for (const fixture of cdlFixtures) {
          fs.mkdirSync(path.dirname(moFileOf(fixture)), { recursive: true })
          fs.writeFileSync(moFileOf(fixture), translateFixture(fixture))
        }
      })
      mo.after(() => fs.rmSync(dir, { recursive: true }))

      for (const fixture of cdlFixtures) {
        mo.it(fixture.file, function () {
          pa.getJsons([moFileOf(fixture)], { outputFormat: 'cxf', directory: dir })
          const result = readJson(path.join(dir, 'cxf', path.relative(referenceDir, fixture.cxfFile)))
          as.deepStrictEqual(s231Data(result), s231Data(fixture.cxf))
        })
      }
    })
  })
})
