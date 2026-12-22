'use strict'
/**
 * Requirements of the translation from CXF to CDL, see
 * https://github.com/lbl-srg/obc/issues/174. The names of the tests start with
 * the number of the requirement. test_roundtrip.js tests the translation of the
 * S231 data without the source layout.
 */
const as = require('assert')
const cp = require('child_process')
const fs = require('fs')
const glob = require('glob')
const mo = require('mocha')
const os = require('os')
const path = require('path')
const rdflib = require('rdflib')
const eq = require('../lib/cdlEquivalence.js')
const layout = require('../lib/sourceLayout.js')
const ut = require('../lib/util.js')
const { cxfToModelica, cxfToModelicaWithWarnings } = require('../lib/cxfToModelica.js')
const { translateCxfFiles } = require('../lib/cxfPackage.js')

const root = path.join(__dirname, '..')
const referenceDir = path.join(__dirname, 'reference', 'cxf')
const core = JSON.parse(fs.readFileSync(path.join(root, 'CXF-Core.jsonld'), 'utf8'))

const fixtures = glob.sync('{FromModelica,TopLevel}/*.mo', { cwd: __dirname }).sort()
  .map((file) => ({ file, cxfFile: path.join(referenceDir, file.replace('TopLevel/', '').replace(/\.mo$/, '.jsonld')) }))
  .filter(({ cxfFile }) => fs.existsSync(cxfFile))
const readSource = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8')
const readCxf = (name) => JSON.parse(fs.readFileSync(path.join(referenceDir, `${name}.jsonld`), 'utf8'))
const makeTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cxf2cdl-'))

/** Writes files, given by their path relative to a new directory, and returns this directory. */
function writeFiles (files) {
  const dir = makeTempDir()
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  }
  return dir
}

const MUL = 'S231:Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter'

/** The CXF of a composite block `name` with an instance of each class of `uses`, without any LBL: property. */
function composite (name, uses = [], extra = {}) {
  const id = `ex:${name}`
  return {
    '@context': { S231: 'http://data.ashrae.org/S231#', ex: 'http://example.org#' },
    '@graph': [
      {
        '@id': id,
        '@type': 'S231:Block',
        'S231:label': name.split('.').pop(),
        'S231:hasInput': { '@id': `${id}.u` },
        'S231:hasOutput': { '@id': `${id}.y` },
        'S231:containsBlock': [{ '@id': `${id}.gai` }, ...uses.map((_, i) => ({ '@id': `${id}.sub${i}` }))],
        ...extra
      },
      { '@id': `${id}.u`, '@type': 'S231:RealInput', 'S231:label': 'u', 'S231:isConnectedTo': { '@id': `${id}.gai.u` } },
      { '@id': `${id}.y`, '@type': 'S231:RealOutput', 'S231:label': 'y' },
      { '@id': `${id}.gai`, '@type': MUL, 'S231:label': 'gai' },
      { '@id': `${id}.gai.k`, 'S231:value': 2 },
      { '@id': `${id}.gai.y`, 'S231:isConnectedTo': { '@id': `${id}.y` } },
      ...uses.map((type, i) => ({ '@id': `${id}.sub${i}`, '@type': `ex:${type}`, 'S231:label': `sub${i}` }))
    ]
  }
}

mo.describe('CXF to CDL requirements (lbl-srg/obc#174)', function () {
  mo.describe('EQ-1: CDL -> CXF -> CDL is byte-identical', function () {
    fixtures.forEach(({ file, cxfFile }) => {
      mo.it(file, function () {
        const { modelica } = cxfToModelicaWithWarnings(JSON.parse(fs.readFileSync(cxfFile, 'utf8')))
        as.strictEqual(modelica, readSource(file))
      })
    })

    mo.it('after another tool has parsed and serialized the CXF', async function () {
      for (const { file, cxfFile } of fixtures) {
        const store = rdflib.graph()
        await new Promise((resolve, reject) => rdflib.parse(fs.readFileSync(cxfFile, 'utf8'), store, 'http://example.org/doc',
          'application/ld+json', (err) => (err ? reject(err) : resolve())))
        const cxf = JSON.parse(rdflib.serialize(null, store, 'http://example.org/doc', 'application/ld+json'))
        as.strictEqual(cxfToModelicaWithWarnings(cxf).modelica, readSource(file))
      }
    })

    mo.it('with the nodes and arrays of the CXF in another order (D-2, D-3)', function () {
      const cxf = readCxf('FromModelica/MyController')
      cxf['@graph'].reverse()
      for (const node of cxf['@graph']) {
        for (const value of Object.values(node)) if (Array.isArray(value)) value.reverse()
      }
      as.strictEqual(cxfToModelica(cxf, { onWarning: () => {} }), readSource('FromModelica/MyController.mo'))
    })

    mo.it('keeps comments, blank lines, line ends and the direction of connections (D-4)', function () {
      const text = '// license\r\nwithin P;\r\nblock B /* a */ "b" // c\r\n\r\n  /* u */ Buildings.Controls.OBC.CDL.Interfaces.RealInput u;\r\n' +
        '\tBuildings.Controls.OBC.CDL.Interfaces.RealOutput y ; // y\r\nequation // e\r\n  connect ( y,u ); // reversed\r\nend B;\r\n// end'
      const cxf = {
        '@context': { S231: 'http://data.ashrae.org/S231#', ex: 'http://example.org#' },
        '@graph': [
          { '@id': 'ex:P.B', '@type': 'S231:Block', 'S231:label': 'B', 'S231:description': 'b', 'S231:hasInput': { '@id': 'ex:P.B.u' }, 'S231:hasOutput': { '@id': 'ex:P.B.y' } },
          { '@id': 'ex:P.B.u', '@type': 'S231:RealInput', 'S231:label': 'u', 'S231:isConnectedTo': { '@id': 'ex:P.B.y' } },
          { '@id': 'ex:P.B.y', '@type': 'S231:RealOutput', 'S231:label': 'y' }
        ]
      }
      as.ok(layout.addSource(cxf, { text, file: 'P/B.mo' }))
      as.strictEqual(cxfToModelica(cxf, { onWarning: () => {} }), text)
      as.deepStrictEqual(cxf['@graph'].map((node) => [node['S231:cdlLineNumStart'], node['S231:cdlLineNumEnd']]), [[3, 9], [5, 5], [6, 6]])
    })

    mo.it('warns about code that has no S231 equivalent', function () {
      const { warnings } = cxfToModelicaWithWarnings(readCxf('FromModelica/MisplacedInfoWithEquation'))
      as.ok(warnings.some(({ code, message }) => code === 'not-in-s231' && message.includes('An equation of')))
    })

    mo.it('keeps a declaration whose component is in the CXF without an S231 type', function () {
      // As the `discrete` variables of Buildings.Utilities.Time.CalendarTime, which a CDL block uses
      const text = 'within P;\nmodel M\n  discrete Integer n "Count";\n  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y;\nend M;\n'
      const cxf = {
        '@context': { S231: 'http://data.ashrae.org/S231#', ex: 'http://example.org#' },
        '@graph': [
          { '@id': 'ex:P.M', '@type': 'S231:Block', 'S231:label': 'M', 'S231:hasOutput': { '@id': 'ex:P.M.y' } },
          { '@id': 'ex:P.M.n', 'S231:label': 'n', 'S231:description': 'Count' },
          { '@id': 'ex:P.M.y', '@type': 'S231:RealOutput', 'S231:label': 'y' }
        ]
      }
      as.ok(layout.addSource(cxf, { text, file: 'P/M.mo' }))
      const { modelica, warnings } = cxfToModelicaWithWarnings(cxf)
      as.strictEqual(modelica, text)
      as.ok(warnings.some(({ code, message }) => code === 'not-in-s231' && message.startsWith('A component declaration of ex:P.M (line 3')), JSON.stringify(warnings))
      cxf['@graph'].splice(1, 1)
      as.ok(!cxfToModelica(cxf, { onWarning: () => {} }).includes('discrete'), 'a component that was removed is not written')
    })
  })

  mo.describe('the S231 data is used where it was changed after the export', function () {
    const original = readSource('FromModelica/MyController.mo')
    /** Translates MyController after a change, and returns the lines that differ from the original file. */
    const translateChanged = (change) => {
      const cxf = readCxf('FromModelica/MyController')
      const get = (name) => cxf['@graph'].find((node) => node['@id'] === `ex:FromModelica.MyController${name === '' ? '' : `.${name}`}`)
      change(get, cxf['@graph'])
      const { modelica, warnings } = cxfToModelicaWithWarnings(cxf, { library: [core] })
      const [a, b] = [original.split('\n'), modelica.split('\n')]
      return { modelica, warnings, removed: a.filter((line) => !b.includes(line)), added: b.filter((line) => !a.includes(line)) }
    }

    mo.it('a description', function () {
      const { added, modelica, warnings } = translateChanged((get) => { get('u1')['S231:description'] = 'Changed' })
      const restOf = (text) => text.slice(text.indexOf('  Buildings.Controls.OBC.CDL.Interfaces.RealInput u2'))
      as.strictEqual(restOf(modelica), restOf(original))
      as.ok(added[0].includes('RealInput u1 "Changed"'))
      as.ok(added.join('\n').includes('interval=60'), 'the trend, which only LBL:annotation has, is kept')
      const warning = warnings.find(({ code }) => code === 'source-changed')
      as.strictEqual(warning.sourceLine, 4)
    })

    mo.it('a placement, although LBL:annotation still has the old one', function () {
      const { modelica, warnings } = translateChanged((get) => { get('add2')['S231:graphics'] = 'Placement(transformation(extent={{0,0},{20,20}}))' })
      as.ok(/add2 "Add two real inputs" annotation \(Placement\(transformation\(extent=\{\{0,0\},\{20,20\}\}\)\)\);/.test(modelica))
      as.ok(warnings.some(({ code }) => code === 'stale-annotation'))
    })

    mo.it('a removed component and its connections', function () {
      const { added, modelica } = translateChanged((get, graph) => {
        get('')['S231:containsBlock'] = get('')['S231:containsBlock'].filter((ref) => !ref['@id'].endsWith('subCon2'))
        graph.splice(graph.indexOf(get('subCon2')), 1)
        get('u2')['S231:isConnectedTo'] = get('u2')['S231:isConnectedTo'].filter((ref) => !ref['@id'].includes('subCon2'))
      })
      as.deepStrictEqual(added, [])
      as.ok(!modelica.includes('subCon2') && modelica.includes('connect(u2, subCon1.u)'))
    })

    mo.it('one of the connections that a connect clause between arrays stands for', function () {
      const source = readSource('FromModelica/IndexedArrayConnections.mo')
      const translateWithout = (...targets) => {
        const cxf = readCxf('FromModelica/IndexedArrayConnections')
        for (const node of cxf['@graph']) {
          const isRemoved = (ref) => targets.some((target) => decodeURIComponent(ref['@id']).endsWith(`IndexedArrayConnections.${target}`))
          if (isRemoved([].concat(node['S231:isConnectedTo'] ?? { '@id': '' })[0])) delete node['S231:isConnectedTo']
        }
        return cxfToModelica(cxf, { connectionLines: false, onWarning: () => {} })
      }
      as.strictEqual(translateWithout(), source)
      as.strictEqual(translateWithout('y[2]'), source.replace('connect(con[1, :].y, y);', 'connect(con[1,1].y, y[1]);\n  connect(con[1,3].y, y[3]);'))
      as.strictEqual(translateWithout('y[1]', 'y[2]', 'y[3]'), source.replace('  connect(con[1, :].y, y);\n', ''))
    })

    mo.it('an added component and connection, next to the others of their section', function () {
      const { added, removed } = translateChanged((get, graph) => {
        const id = 'ex:FromModelica.MyController.gai'
        get('')['S231:containsBlock'].push({ '@id': id })
        graph.push({ '@id': id, '@type': `ex:${MUL.slice(5)}`, 'S231:label': 'gai' }, { '@id': `${id}.k`, 'S231:value': 3 })
        get('u1')['S231:isConnectedTo'] = [get('u1')['S231:isConnectedTo'], { '@id': `${id}.u` }]
      })
      as.deepStrictEqual(removed, [])
      as.strictEqual(added.length, 2)
      as.ok(/^ {2}Buildings\.\S+ gai\(k = 3\) annotation \(Placement\(.*\)\);$/.test(added[0]), added[0])
      as.ok(/^ {2}connect\(u1, gai\.u\) annotation \(Line\(.*\)\);$/.test(added[1]), added[1])
    })

    mo.it('a component made protected', function () {
      const { modelica } = translateChanged((get) => { get('add2')['S231:accessSpecifier'] = 'protected' })
      as.ok(/protected\n {2}Buildings\.Controls\.OBC\.CDL\.Reals\.Add add2[\s\S]*\nequation/.test(modelica))
    })

    mo.it('the name of the class', function () {
      const { modelica } = translateChanged((get) => { get('')['S231:label'] = 'Other' })
      as.ok(modelica.startsWith('within FromModelica;\nblock Other "My controller"\n') && modelica.endsWith('end Other;\n'))
    })

    mo.it('a layout that cannot be read is ignored, with a warning', function () {
      const { modelica, warnings } = translateChanged((get) => { get('')['LBL:sourceLayout'] = '[{"part":"header"}]' })
      as.ok(warnings.some(({ code }) => code === 'invalid-layout'))
      as.ok(eq.compareModelica(original, modelica, eq.PROFILES.fidelity).equivalent)
    })
  })

  mo.describe('CXF of other tools', function () {
    const namespace = 'https://vendor.example/site#'

    mo.it('FR-1, FR-4: any prefix and namespace gives the same class', function () {
      const expected = cxfToModelica(composite('P.B'), { onWarning: () => {} })
      const text = JSON.stringify(composite('P.B')).replaceAll('S231:', 's:').replaceAll('"S231"', '"s"').replaceAll('ex:', 'v:')
        .replace('"ex":"http://example.org#"', `"v":"${namespace}"`)
      as.strictEqual(cxfToModelica(JSON.parse(text), { onWarning: () => {} }), expected)
      const expandedIris = text.replaceAll('"v:', `"${namespace}`).replaceAll('"s:', '"http://data.ashrae.org/S231#')
      as.strictEqual(cxfToModelica(JSON.parse(expandedIris), { onWarning: () => {} }), expected)
    })

    mo.it('an enumeration typed with a spelling of an earlier export', function () {
      // Without LBL:sourceLayout, which is not used once the S231 data has changed.
      const cxf = readCxf('FromModelica/Enumeration1')
      cxf['@graph'].forEach((node) => delete node['LBL:sourceLayout'])
      const expected = cxfToModelica(cxf, { onWarning: () => {} })
      as.match(expected, /type Enumeration1 = enumeration\(/)
      for (const old of ['S231:EnumerationDatatype', 'S231:EnumerationType']) {
        const text = JSON.stringify(cxf).replaceAll('S231:EnumerationDataType', old)
        as.ok(text.includes(old))
        as.strictEqual(cxfToModelica(JSON.parse(text), { onWarning: () => {} }), expected)
      }
    })

    mo.it('units and quantities with the property names of an earlier export', function () {
      const translate = (unit, quantity, displayUnit) => {
        const cxf = composite('P.B')
        Object.assign(cxf['@graph'][2], { [unit]: 'customUnit', [quantity]: 'CustomQuantity' }, displayUnit)
        return cxfToModelicaWithWarnings(cxf)
      }
      const { modelica, warnings } = translate('S231:hasUnit', 'S231:hasQuantityKind', { 'S231:displayUnit': 'degC' })
      as.ok(modelica.includes('quantity = "CustomQuantity", unit = "customUnit", displayUnit = "degC"'), modelica)
      as.ok(!warnings.some(({ code }) => code === 'lost-property'), JSON.stringify(warnings))
      as.strictEqual(translate('S231:unit', 'S231:quantity', { 'S231:hasDisplayUnit': { '@id': 'http://qudt.org/vocab/unit/DEG_C' } }).modelica, modelica)
    })

    mo.it('FR-5: array dimensions from S231:sizeOfDimensions', function () {
      const cxf = composite('P.B')
      Object.assign(cxf['@graph'][2], { 'S231:isArray': true, 'S231:numberDimensions': 2, 'S231:sizeOfDimensions': '(2,3)' })
      as.ok(cxfToModelica(cxf, { onWarning: () => {} }).includes('RealOutput y[2,3]'))
    })

    mo.it('FR-7: a relative class name is written with all its packages, if the library has the class', function () {
      const cxf = composite('Buildings.Controls.OBC.X.B')
      cxf['@graph'][3]['@type'] = 'ex:CDL.Reals.MultiplyByParameter'
      as.ok(cxfToModelica(cxf, { library: [core], onWarning: () => {} }).includes('  Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter gai'))
    })

    mo.it('FR-8: a connection that is recorded in both directions is written once', function () {
      const cxf = composite('P.B')
      cxf['@graph'][2]['S231:isConnectedTo'] = { '@id': 'ex:P.B.gai.y' }
      as.strictEqual(cxfToModelica(cxf, { onWarning: () => {} }).match(/connect\(/g).length, 2)
    })

    mo.it('FR-9: places the components and draws the connections', function () {
      const { modelica, warnings } = cxfToModelicaWithWarnings(composite('P.B'), { library: [core] })
      as.strictEqual(modelica.match(/Placement\(/g).length, 3)
      as.ok(modelica.includes('connect(u, gai.u) annotation (Line(points={{-120,60},{-12,60}}, color={0,0,127}));'), modelica)
      as.strictEqual(warnings.filter(({ code }) => code === 'missing-graphics').length, 3)
      as.ok(eq.compareModelica(modelica, modelica, eq.PROFILES.graphics).equivalent)
    })

    mo.it('FR-9: does not draw the connections with connectionLines=false', function () {
      as.ok(!cxfToModelica(composite('P.B'), { library: [core], connectionLines: false, onWarning: () => {} }).includes('Line('))
    })

    mo.it('FR-9: places the blocks of a feedback loop', function () {
      const cxf = composite('P.B', ['P.C', 'P.C'])
      cxf['@graph'].push({ '@id': 'ex:P.B.sub0.y', 'S231:isConnectedTo': { '@id': 'ex:P.B.sub1.u' } },
        { '@id': 'ex:P.B.sub1.y', 'S231:isConnectedTo': { '@id': 'ex:P.B.sub0.u' } })
      as.strictEqual(new Set(cxfToModelica(cxf, { onWarning: () => {} }).match(/Placement\(.*?\}\}/g)).size, 5)
    })

    mo.it('FR-13: an extension block keeps the reference to its FMU, and a missing one is reported', function () {
      const cxf = composite('P.B', ['P.Ext'])
      const node = cxf['@graph'].find((n) => n['@id'] === 'ex:P.B.sub0')
      node['@type'] = ['ex:P.Ext', 'S231:ExtensionBlock']
      as.ok(cxfToModelicaWithWarnings(cxf).warnings.some(({ message }) => message.includes('has no S231:hasFmuPath')))
      node['S231:hasFmuPath'] = 'a/b.fmu'
      const { modelica, warnings } = cxfToModelicaWithWarnings(cxf)
      as.ok(modelica.includes('__cdl(extensionBlock=true, hasFmuPath="a/b.fmu")'))
      as.ok(warnings.some(({ code, message }) => code === 'extension-block' && message.includes('a/b.fmu')))
    })
  })

  mo.describe('validation and errors', function () {
    const getWarnings = (cxf, options) => cxfToModelicaWithWarnings(cxf, { library: [core], ...options }).warnings

    mo.it('FR-3: reports what CXF-Core.jsonld does not have', function () {
      const cxf = composite('P.B')
      cxf['@graph'][4]['@id'] = 'ex:P.B.gai.gain'
      as.ok(getWarnings(cxf).some(({ code, nodeId }) => code === 'unknown-member' && nodeId === 'ex:P.B.gai.gain'))
      cxf['@graph'][3]['@type'] = 'S231:Buildings.Controls.OBC.CDL.Reals.Multipli'
      as.ok(getWarnings(cxf).some(({ code }) => code === 'unknown-elementary-block'))
    })

    mo.it('ER-1: an error names the node, and the lines in the CXF and in the CDL source', function () {
      const source = fs.readFileSync(path.join(referenceDir, 'FromModelica', 'MyController.jsonld'), 'utf8')
        .replace('"@type": "S231:RealOutput"', '"@type": "S231:RealOutpt"')
      const line = source.split('\n').findIndex((l) => /^ {6}"@id": "ex:FromModelica.MyController.y"/.test(l)) + 1
      as.ok(line > 0)
      as.throws(() => cxfToModelica(JSON.parse(source), { source, fileName: 'a.jsonld' }), new RegExp(
        `Unknown S231 type "S231:RealOutpt" on node ex:FromModelica\\.MyController\\.y \\(a\\.jsonld:${line}, from FromModelica/MyController\\.mo:16\\)`))
      // An export before 2026-12-21 has LBL:sourceLine instead of S231:cdlLineNumStart
      const earlier = source.replace(/"S231:cdlLineNumStart": (\d+),\s*"S231:cdlLineNumEnd": \d+/g, '"LBL:sourceLine": $1')
      as.notStrictEqual(earlier, source)
      as.throws(() => cxfToModelica(JSON.parse(earlier), { source: earlier }), /from FromModelica\/MyController\.mo:16\)/)
    })

    mo.it('ER-1: an error uses the ids of the file', function () {
      const source = JSON.stringify(composite('P.B')).replaceAll('ex:', 'v:').replace('"ex"', '"v"').replace('S231:RealInput', 'S231:Bogus')
      as.throws(() => cxfToModelica(JSON.parse(source), { source }), /on node v:P\.B\.u/)
    })

    mo.it('ER-2: reports the properties that have no CDL equivalent', function () {
      const cxf = composite('P.B')
      cxf['@graph'][1]['brick:hasTag'] = 'x'
      as.ok(getWarnings(cxf).some(({ code, message }) => code === 'lost-property' && message.startsWith('brick:hasTag')))
    })

    mo.it('ER-3: reports references to nodes that do not exist', function () {
      as.throws(() => cxfToModelica(composite('P.B', [], { 'S231:hasParameter': { '@id': 'ex:P.B.p' } })), /Node ex:P\.B\.p.*is not defined/)
      const cxf = composite('P.B')
      cxf['@graph'][1]['S231:isConnectedTo'] = { '@id': 'ex:P.B.nope.u' }
      as.ok(getWarnings(cxf).some(({ code }) => code === 'undefined-component'))
    })
  })

  mo.describe('D-1: files and directories', function () {
    const dir = writeFiles({
      'in/one.jsonld': composite('P.Q.A', ['P.Q.B', 'P.R.C']),
      'in/sub/two.jsonld': composite('P.Q.B'),
      'lib/three.jsonld': composite('P.R.C', ['P.R.D']),
      'lib/four.jsonld': composite('P.R.D', ['P.R.None'])
    })
    const translate = (files, options = {}) => translateCxfFiles({
      files: files.map((file) => path.join(dir, file)), modelicaDirectory: path.join(dir, 'out'), searchPath: [path.join(dir, 'lib')], ...options
    })
    const blocks = ({ files }) => [...files.keys()].filter((file) => file.endsWith('.mo') && !file.endsWith('package.mo')).sort()
    const statuses = ({ references }) => Object.fromEntries(references.map(({ name, status }) => [name, status]))

    mo.it('A: a single file', function () {
      const result = translate(['in/one.jsonld'])
      as.deepStrictEqual(blocks(result), [path.join('P', 'Q', 'A.mo')])
      as.deepStrictEqual(statuses(result), { 'P.Q.B': 'unresolved', 'P.R.C': 'unresolved' })
    })
    mo.it('B: a single file with recursive resolution, whatever the names of the files', function () {
      const result = translate(['in/one.jsonld'], { recursive: true })
      as.deepStrictEqual(blocks(result), ['Q/A.mo', 'R/C.mo', 'R/D.mo'].map((file) => path.join('P', file)))
      as.deepStrictEqual(statuses(result), { 'P.Q.B': 'unresolved', 'P.R.C': 'generated', 'P.R.D': 'generated', 'P.R.None': 'unresolved' })
    })
    mo.it('C: a package', function () {
      const result = translate(['in/one.jsonld', 'in/sub/two.jsonld'])
      as.deepStrictEqual(blocks(result), ['Q/A.mo', 'Q/B.mo'].map((file) => path.join('P', file)))
      as.deepStrictEqual(statuses(result), { 'P.Q.B': 'generated', 'P.R.C': 'unresolved' })
    })
    mo.it('D: a package with recursive resolution', function () {
      const result = translate(['in/one.jsonld', 'in/sub/two.jsonld'], { recursive: true, findModelicaFile: (name) => (name === 'P.R.None' ? 'None.mo' : undefined) })
      as.deepStrictEqual(blocks(result), ['Q/A.mo', 'Q/B.mo', 'R/C.mo', 'R/D.mo'].map((file) => path.join('P', file)))
      as.strictEqual(statuses(result)['P.R.None'], 'resolved')
    })
    mo.it('FR-4: writes package.mo and package.order', function () {
      const { files } = translate(['in/one.jsonld', 'in/sub/two.jsonld'], { recursive: true })
      as.strictEqual(files.get(path.join('P', 'package.mo')), 'within ;\npackage P\nend P;\n')
      as.strictEqual(files.get(path.join('P', 'Q', 'package.mo')), 'within P;\npackage Q\nend Q;\n')
      as.strictEqual(files.get(path.join('P', 'package.order')), 'Q\nR\n')
      as.strictEqual(files.get(path.join('P', 'Q', 'package.order')), 'A\nB\n')
    })
    mo.it('FR-4: a package is identified by its name, and the id <within>.package of an earlier export is still read', function () {
      const cxf = readCxf('FromModelica/package')
      as.deepStrictEqual([cxf['@graph'][0]['@id'], cxf['@graph'][0]['@type']], ['ex:FromModelica', ['S231:Block', 'S231:Package']])
      const strip = (c) => ({ ...c, '@graph': c['@graph'].map((n) => Object.fromEntries(Object.entries(n).filter(([k]) => !k.startsWith('LBL:')))) })
      const earlier = JSON.parse(JSON.stringify(strip(cxf)).replaceAll('"ex:FromModelica', '"ex:package').replace('["S231:Block","S231:Package"]', '"S231:Block"'))
      const files = (c) => translateCxfFiles({ files: [path.join(writeFiles({ 'p.jsonld': c }), 'p.jsonld')], modelicaDirectory: makeTempDir() }).files
      const written = files(strip(cxf))
      as.deepStrictEqual([...written.keys()].filter((f) => f.endsWith('.mo')), [path.join('FromModelica', 'package.mo')])
      as.deepStrictEqual(files(earlier), written)
      as.strictEqual(files(cxf).get(path.join('FromModelica', 'package.mo')), readSource('FromModelica/package.mo'))
    })
    mo.it('FR-4: a package of CDL, such as CDL.Reals.Sources, is an S231 ElementaryBlock and Package', function () {
      const cxf = { '@context': { S231: 'http://data.ashrae.org/S231#' }, '@graph': [{ '@id': 'S231:P.Sources', '@type': ['S231:ElementaryBlock', 'S231:Package'], 'S231:label': 'Sources' }] }
      as.strictEqual(cxfToModelica(cxf), 'within P;\npackage Sources\nend Sources;\n')
    })
    mo.it('FR-4: keeps a package.mo of the output, and completes its package.order', function () {
      const out = writeFiles({ 'P/package.mo': 'within ;\npackage P "mine"\nend P;\n', 'P/Q/package.mo': '', 'P/Q/package.order': 'Z\n', 'P/Q/Z.mo': '' })
      const { files } = translate(['in/one.jsonld'], { modelicaDirectory: out })
      as.ok(!files.has(path.join('P', 'package.mo')))
      as.strictEqual(files.get(path.join('P', 'Q', 'package.order')), 'Z\nA\n')
    })
    mo.it('FR-4: one file for each class of a CXF file with several classes', function () {
      const both = composite('P.A')
      both['@graph'].push(...composite('P.B')['@graph'])
      const out = writeFiles({ 'both.jsonld': both })
      as.deepStrictEqual(blocks(translateCxfFiles({ files: [path.join(out, 'both.jsonld')], modelicaDirectory: out })), ['A.mo', 'B.mo'].map((f) => path.join('P', f)))
    })
    mo.it('skips a file with an empty graph, as the export writes for the CDL connectors', function () {
      const out = writeFiles({ 'P/A.jsonld': composite('P.A'), 'P/RealInput.jsonld': { '@graph': [] } })
      const files = ['A', 'RealInput'].map((name) => path.join(out, 'P', `${name}.jsonld`))
      as.deepStrictEqual(blocks(translateCxfFiles({ files, modelicaDirectory: out })), [path.join('P', 'A.mo')])
      as.throws(() => translateCxfFiles({ files: files.slice(1), modelicaDirectory: out }), /only has elementary CDL blocks/)
    })
    mo.it('FR-12: does not translate elementary blocks', function () {
      as.throws(() => translate([path.relative(dir, path.join(referenceDir, 'Buildings/Controls/OBC/CDL/Reals/Add.jsonld'))]), /only has elementary CDL blocks/)
    })
    mo.it('rejects a class that is defined twice, a cycle, and a name that is not a class name', function () {
      const bad = writeFiles({
        'a.jsonld': composite('P.A', ['P.B']),
        'b.jsonld': composite('P.B', ['P.A']),
        'twice/b.jsonld': composite('P.B'),
        'name.jsonld': JSON.stringify(composite('P.A')).replaceAll('ex:P.A', 'ex:../../evil.A')
      })
      const run = (...files) => translateCxfFiles({ files: files.map((f) => path.join(bad, f)), modelicaDirectory: bad })
      as.throws(() => run('a.jsonld', 'b.jsonld'), /can't contain itself: P\.A -> P\.B -> P\.A/)
      as.throws(() => run('b.jsonld', 'twice/b.jsonld'), /P\.B is defined in several CXF files/)
      as.throws(() => run('name.jsonld'), /is not the name of a Modelica class/)
    })
  })

  mo.describe('command line', function () {
    const run = (args) => {
      const modelicaPath = (process.env.MODELICAPATH ?? '').split(path.delimiter).filter(Boolean).map((p) => path.resolve(p)).join(path.delimiter)
      const result = cp.spawnSync('node', [path.join(root, 'app.js'), ...args], { cwd: makeTempDir(), encoding: 'utf8', env: { ...process.env, MODELICAPATH: modelicaPath } })
      return { ...result, output: result.stdout + result.stderr }
    }

    mo.it('EQ-1: exports a package to CXF and back, with its package.mo and package.order', function () {
      const lib = writeFiles({
        'Lib/package.mo': 'within ;\npackage Lib "Library" // comment\n  annotation (version="1.2.3", uses(Buildings(version="12.1.0")));\nend Lib;\n',
        'Lib/package.order': 'Zed\nAlpha\n',
        'Lib/Zed.mo': 'within Lib;\nblock Zed "Z"\n  Alpha alp; // one\nend Zed;\n',
        'Lib/Alpha.mo': 'within Lib;\nblock Alpha "A"\n  parameter Real k = 1.50;\nend Alpha;\n'
      })
      const out = makeTempDir()
      const forward = run(['-i', path.join(lib, 'Lib'), '-o', 'cxf', '-d', out])
      as.strictEqual(forward.status, 0, forward.output)
      const zed = JSON.parse(fs.readFileSync(path.join(out, 'cxf', 'Lib', 'Zed.jsonld'), 'utf8'))
      as.strictEqual((zed['@graph'] ?? [zed]).find((node) => node['@id'] === 'ex:Lib.Zed')['LBL:version'], '1.2.3')
      const back = run(['-i', path.join(out, 'cxf'), '-d', out])
      as.strictEqual(back.status, 0, back.output)
      for (const file of ['package.mo', 'package.order', 'Zed.mo', 'Alpha.mo']) {
        as.strictEqual(fs.readFileSync(path.join(out, 'modelica', 'Lib', file), 'utf8'), fs.readFileSync(path.join(lib, 'Lib', file), 'utf8'), file)
      }
    })

    mo.it('ER-4: writes nothing and exits 1 if one of the files is not valid', function () {
      const bad = composite('P.B')
      bad['@graph'][1]['@type'] = 'S231:Bogus'
      const dir = writeFiles({ 'in/a.jsonld': composite('P.A'), 'in/b.jsonld': bad })
      const { status, output } = run(['-i', path.join(dir, 'in'), '-d', path.join(dir, 'out')])
      as.strictEqual(status, 1, output)
      as.ok(/Unknown S231 type "S231:Bogus" on node ex:P\.B\.u \(.*b\.jsonld:\d+\)/.test(output), output)
      as.ok(!fs.existsSync(path.join(dir, 'out')))
    })

    mo.it('rejects the options of CXF with another input', function () {
      as.notStrictEqual(run(['-i', path.join(__dirname, 'FromModelica', 'Block1.mo'), '--recursive']).status, 0)
    })
  })

  mo.describe('LBL:version', function () {
    mo.it('is the version of the library, not one of its annotations uses or conversion', function () {
      const dir = writeFiles({
        'A/package.mo': 'within ;\npackage A "version=\\"0\\""\n  annotation (uses(B(version="2")), conversion(from(version={"1"})), version = "3.4" , x=1);\nend A;\n',
        'A/C.mo': 'within A;\nblock C\nend C;\n',
        'N/package.mo': 'within ;\npackage N\n  annotation (uses(B(version="2")));\nend N;\n'
      })
      as.strictEqual(ut.getLibraryVersion(path.join(dir, 'A', 'C.mo')), '3.4')
      as.strictEqual(ut.getLibraryVersion(path.join(dir, 'N', 'package.mo')), undefined)
    })
  })
})
