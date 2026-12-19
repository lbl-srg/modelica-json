'use strict'
/**
 * CDL -> CXF -> CDL round trip, "Level A": the CDL that is translated back
 * from the CXF reference of a fixture must be equivalent to the fixture, as
 * decided by lib/cdlEquivalence.js. See test/roundtrip/README.md.
 *
 * The first part tests the equivalence check itself. The second part runs the
 * round trip from the S231 data, and is skipped until the CXF-to-CDL translator
 * exists. That the round trip with the source layout is byte-identical, as
 * EQ-1 of lbl-srg/obc#174 requires, is tested in test_cxfToModelica.js.
 */
const as = require('assert')
const mo = require('mocha')
const fs = require('fs')
const path = require('path')
const glob = require('glob')
const eq = require('../lib/cdlEquivalence.js')

const testDir = __dirname
const read = (relPath) => fs.readFileSync(path.join(testDir, relPath), 'utf8')

/**
 * Fixtures of the round trip, as paths relative to test/reference/cxf/ without .jsonld.
 * A fixture is in test/ at the same path with .mo, except the top-level classes, which are in test/TopLevel/.
 */
const topLevelFixtures = glob.sync('*.mo', { cwd: path.join(testDir, 'TopLevel') })
  .map((f) => f.replace(/\.mo$/, ''))
const fixtures = glob.sync('FromModelica/*.mo', { cwd: testDir })
  .map((f) => f.replace(/\.mo$/, ''))
  .concat(topLevelFixtures)
  .sort()

/** Returns the Modelica source of a fixture. */
const readFixture = (fixture) => read(topLevelFixtures.includes(fixture) ? `TopLevel/${fixture}.mo` : `${fixture}.mo`)

/** Returns `text` with `pattern` replaced, and fails if it does not occur. */
function mutate (text, pattern, replacement) {
  const out = text.replace(pattern, replacement)
  as.notStrictEqual(out, text, `the pattern ${pattern} does not occur`)
  return out
}

function assertEquivalent (expectedText, actualText, profile) {
  const result = eq.compareModelica(expectedText, actualText, profile)
  as.ok(result.equivalent, eq.formatDiffs(result.diffs))
}

/**
 * Asserts that the sources differ, with a difference whose path, or whose
 * value if it is missing on one side, matches `pattern`.
 */
function assertDifferent (expectedText, actualText, pattern, profile) {
  const result = eq.compareModelica(expectedText, actualText, profile)
  as.ok(!result.equivalent, 'the sources were found equivalent')
  as.ok(result.diffs.some((d) => pattern.test(d.path) ||
    (d.expected === undefined && pattern.test(eq.stableStringify(d.actual))) ||
    (d.actual === undefined && pattern.test(eq.stableStringify(d.expected)))),
  `no difference matching ${pattern}; ` + eq.formatDiffs(result.diffs))
}

const block = (body) => `within P;\nblock B\n${body}\nend B;\n`

mo.describe('lib/cdlEquivalence.js', function () {
  mo.describe('every fixture', function () {
    for (const fixture of fixtures) {
      mo.it(`${fixture} parses strictly and is equivalent to itself`, function () {
        const text = readFixture(fixture)
        for (const profile of Object.values(eq.PROFILES)) {
          assertEquivalent(text, text, profile)
        }
        const canonical = eq.stableStringify(eq.normalize(eq.parseModelica(text)))
        as.ok(!canonical.includes('unprintedExpression'), 'an expression could not be printed by json2mo')
      })
    }
  })

  mo.describe('ignores what does not change a class', function () {
    const original = read('FromModelica/MyController.mo')
    const rewritten = read('roundtrip/cases/MyControllerRewritten.mo')

    mo.it('graphics, order, connection direction and qualified names (behavior)', function () {
      assertEquivalent(original, rewritten, eq.PROFILES.behavior)
    })
    mo.it('graphics, order, connection direction and qualified names (fidelity)', function () {
      assertEquivalent(original, rewritten, eq.PROFILES.fidelity)
    })
    mo.it('descriptions and non-graphical annotations, under behavior only', function () {
      const stripped = mutate(mutate(rewritten, /"Real input 1"/, '"Input"'), /__cdl\(controlledDevice="My Device", /, '__cdl(')
      assertEquivalent(original, stripped, eq.PROFILES.behavior)
      assertDifferent(original, stripped, /description_string|controlledDevice/, eq.PROFILES.fidelity)
    })
    mo.it('dotted modifications', function () {
      const text = read('FromModelica/VariableModification.mo')
      const dotted = mutate(text, /u\(final unit="K", displayUnit="degC"\),/, 'u.displayUnit="degC", final u.unit="K",')
      assertEquivalent(text, dotted)
    })
    mo.it('unit spellings that map to the same QUDT unit', function () {
      const text = read('FromModelica/ParameterWithValidUnits.mo')
      assertEquivalent(text, mutate(text, /unit="1\/s"/, 'unit="s-1"'))
    })
    mo.it('grouped declarations', function () {
      assertEquivalent(
        block('  parameter Real a = 1;\n  parameter Real b = 2;'),
        block('  parameter Real b = 2, a = 1;'))
    })
    mo.it('the order of arguments of a repeated name', function () {
      const text = block('  parameter Real k = 1;\n  annotation(__cdl(propagate(instance="a", generatePointlist=true), propagate(instance="b", generatePointlist=false)));')
      assertEquivalent(text, mutate(text, /\(propagate\((.*)\), propagate\((.*)\)\)\)/, '(propagate($2), propagate($1)))'), { ...eq.PROFILES.fidelity, cxfLosses: [] })
    })
    mo.it('whitespace and the spelling of numeric literals', function () {
      assertEquivalent(
        block('  parameter Real k = 1e3*(x +1);\n  parameter Real x = 0.50;'),
        block('  parameter Real k=1000.0 * ( x+1 );\n  parameter Real x=5e-1;'))
      assertEquivalent(block('  parameter Real k = +0.25;'), block('  parameter Real k = 0.25;'))
      assertDifferent(block('  parameter Real k = -0.25;'), block('  parameter Real k = 0.25;'), /k\//)
    })
  })

  mo.describe('detects what changes a class', function () {
    const myController = read('FromModelica/MyController.mo')
    const conditional = read('FromModelica/ConditionalBlock.mo')
    const variableModification = read('FromModelica/VariableModification.mo')
    const extendsClause = read('FromModelica/ExtendsClause_1.mo')

    mo.it('a missing connection', function () {
      assertDifferent(myController, mutate(myController, /connect\(u2, subCon2\.u\)[^;]*;/, ''), /equations/)
    })
    mo.it('a connection to another connector', function () {
      assertDifferent(myController, mutate(myController, /connect\(u2, subCon1\.u\)/, 'connect(u1, subCon1.u)'), /equations/)
    })
    mo.it('an instance of another class', function () {
      assertDifferent(myController, mutate(myController, /Reals\.Add add2/, 'Reals.Subtract add2'), /add2\/component_clause\/type_specifier/)
    })
    mo.it('a missing condition of a conditional instance', function () {
      assertDifferent(conditional, mutate(conditional, / if not enaBlo/, ''), /abs\/component_clause\/component\/condition_attribute/)
    })
    mo.it('another parameter value', function () {
      assertDifferent(conditional, mutate(conditional, /enaBlo = true/, 'enaBlo = false'), /enaBlo\/.*expression/)
    })
    mo.it('a missing final prefix of a modification, which CXF records', function () {
      assertDifferent(extendsClause, mutate(extendsClause, /gain\(final k=k\)/, 'gain(k=k)'), /gain\/.*\/k\/final/)
    })
    mo.it('another unit', function () {
      assertDifferent(variableModification, mutate(variableModification, /u\(final unit="K"/, 'u(final unit="degC"'), /\/unit\/modification\/expression/)
    })
    mo.it('another modification of an extends clause', function () {
      assertDifferent(extendsClause, mutate(extendsClause, /k=2,/, 'k=3,'), /extends Buildings\.Controls\.OBC\.CDL\.Reals\.PID\/.*\/k\//)
    })
    mo.it('a protected element made public', function () {
      assertDifferent(extendsClause, mutate(extendsClause, /\nprotected\n/, '\n'), /(public|protected)\/ARound/)
    })
    mo.it('another numeric literal', function () {
      assertDifferent(block('  parameter Integer n = 2;'), block('  parameter Integer n = 20;'), /n\/.*expression/)
    })
    mo.it('another argument of a repeated name', function () {
      const text = block('  parameter Real k = 1;\n  annotation(__cdl(propagate(instance="a", generatePointlist=true), propagate(instance="b", generatePointlist=true)));')
      assertDifferent(text, mutate(text, /instance="a"/, 'instance="c"'), /propagate/, { ...eq.PROFILES.fidelity, cxfLosses: [] })
    })
    mo.it('a pressure difference made an absolute pressure, under every built-in profile', function () {
      // CXF records PressureDifference with qudt:isDeltaQuantity true. CDL
      // needs it: a removed input with unit="Pa" defaults to 0 Pa for a
      // PressureDifference and 101325 Pa otherwise (CDL specification, 7.7.4).
      const text = block('  Buildings.Controls.OBC.CDL.Interfaces.RealInput dp(final unit="Pa", final quantity="PressureDifference") if have_dp;\n  parameter Boolean have_dp = true;')
      for (const profile of Object.values(eq.PROFILES)) {
        assertDifferent(text, mutate(text, /"PressureDifference"/, '"Pressure"'), /dp\/.*\/quantity\//, profile)
      }
    })
    mo.it('an unknown annotation, under every built-in profile', function () {
      for (const profile of Object.values(eq.PROFILES)) {
        assertDifferent(block('  parameter Real k = 1 annotation(__vendor(x=1));'), block('  parameter Real k = 1;'), /__vendor/, profile)
      }
    })
  })

  // Connections of array elements, as in IndexedArrayConnections.mo of
  // lbl-srg/modelica-json#357, which the export writes one per element.
  const arrays = block(
    '  parameter Integer n = 2;\n' +
    '  Buildings.Controls.OBC.CDL.Reals.Sources.Constant con[2, 3](each k=1);\n' +
    '  Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter gai[n](each k=2);\n' +
    '  Buildings.Controls.OBC.CDL.Interfaces.RealInput u[n];\n' +
    '  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y[3];\n' +
    '  Buildings.Controls.OBC.CDL.Interfaces.RealOutput yGai[n];\n' +
    'equation\n' +
    '  connect(con[1, :].y, y);\n' +
    '  connect(u, gai.u);\n' +
    '  connect(gai.y, yGai);')

  mo.describe('ignores what CXF does not record, unless the profile says otherwise', function () {
    const noLosses = { ...eq.PROFILES.graphics, cxfLosses: [] }
    const cases = {
      finalOnAttributes: [
        read('FromModelica/VariableModification.mo'),
        (t) => mutate(t, /u\(final unit="K"/, 'u(unit="K"'),
        /abs\/.*\/u\/.*\/unit\/final/],
      finalOnDeclarations: [
        read('FromModelica/Enable.mo'),
        (t) => mutate(t, /final parameter Real TOutHigLimCutHig/, 'parameter Real TOutHigLimCutHig'),
        /TOutHigLimCutHig\/final/],
      siTypes: [
        read('FromModelica/Parameter3.mo'),
        (t) => mutate(t, /Modelica\.SIunits\.Temperature myParUnit/, 'Real myParUnit(unit="K", displayUnit="degC", quantity="Temperature")'),
        /myParUnit\/component_clause\/type_specifier/],
      arrayAttributes: [
        block('  parameter Integer n = 2;\n  Buildings.Controls.OBC.CDL.Interfaces.RealInput u[n](unit=fill("K", n), each min=0);'),
        (t) => mutate(t, /unit=fill\("K", n\), /, ''),
        /\/u\/.*\/unit/],
      enumerationDocumentation: [
        'within P;\ntype E = enumeration(a, b) "E" annotation (Documentation(info="<html></html>"));\n',
        (t) => mutate(t, / annotation \(.*\)\)/, ''),
        /value\/description\/annotation/],
      classDescriptions: [
        read('FromModelica/Block1.mo'),
        (t) => mutate(t, / "A block that instantiates nothing"/, ''),
        /Block1\/.*description_string/],
      constrainedComments: [
        read('FromModelica/ReplaceableBlock.mo'),
        (t) => mutate(t, /\n\s*"Replaceable block[^"]*"/, ''),
        /con\/description/],
      quantityKinds: [
        mutate(read('FromModelica/ParameterWithAttributes.mo'), /quantity="PressureDifference"/, 'quantity="AbsolutePressure"'),
        (t) => mutate(t, /quantity="AbsolutePressure"/, 'quantity="Pressure"'),
        /kP\/.*\/quantity\//],
      unrecordedAnnotations: [
        read('FromModelica/Parameter2.mo'),
        (t) => mutate(t, / annotation\(Dialog\(group="Gains"\)\)/, ''),
        /myParInGroup\/.*annotation/],
      componentDocumentation: [
        read('FromModelica/MisplacedInfoWithComponent.mo'),
        (t) => mutate(t, /\n\n {2}annotation \(Documentation\(info="[^"]*"\)\);/, ';'),
        /bloPub\/.*annotation/],
      cdlEntries: [
        read('FromModelica/MyController.mo'),
        (t) => mutate(t, /,\n\s*__cdl\(connection\(hardwired=true\), trend\(interval=60, enable=true\)\)/, ''),
        /u1\/.*annotation/],
      propagatedPointlists: [
        read('FromModelica/MyControllerWithPropagate.mo'),
        // subCon1 has its own generatePointlist=true, as propagated.
        (t) => mutate(t, /propagate\(instance="subCon1", generatePointlist=true\),/, ''),
        /propagate/],
      connectionComments: [
        read('FromModelica/MyController.mo'),
        (t) => mutate(t, /connect\(add2\.y, y\)\s*annotation \(Line\(points=\{\{12,0\},\{120,0\}\}, color=\{0,0,127\}\)\)/, 'connect(add2.y, y)'),
        /equations/],
      arrayConnections: [
        arrays,
        (t) => mutate(t, /connect\(con\[1, :\]\.y, y\);/,
          'connect(con[1,1].y, y[1]);\n  connect(con[1,2].y, y[2]);\n  connect(con[1,3].y, y[3]);'),
        /equations/]
    }
    as.deepStrictEqual(Object.keys(cases).sort(), Object.keys(eq.CXF_LOSSES).sort(), 'every CXF loss has a test')
    for (const [loss, [text, change, pattern]] of Object.entries(cases)) {
      mo.it(loss, function () {
        assertEquivalent(text, change(text), eq.PROFILES.behavior)
        assertEquivalent(text, change(text), eq.PROFILES.fidelity)
        assertDifferent(text, change(text), pattern, noLosses)
      })
    }
    mo.it('arrayConnections expands the connections as the export does', function () {
      const elements = (t) => mutate(t, /connect\(con\[1, :\]\.y, y\);/,
        'connect(con[1,1].y, y[1]);\n  connect(con[1,2].y, y[2]);\n  connect(con[1,3].y, y[3]);')
      // Elements paired differently are a different class.
      assertDifferent(arrays, mutate(elements(arrays), /con\[1,2\]\.y, y\[2\]/, 'con[1,2].y, y[3]'), /equations/, eq.PROFILES.behavior)
      assertDifferent(arrays, mutate(elements(arrays), /\n {2}connect\(con\[1,3\]\.y, y\[3\]\);/, ''), /equations/, eq.PROFILES.behavior)
      // The size n is a parameter that is not final, so the export keeps
      // connect(u, gai.u) as written, and so does the comparison.
      const uElements = mutate(arrays, /connect\(u, gai\.u\);/, 'connect(u[1], gai[1].u);\n  connect(u[2], gai[2].u);')
      assertDifferent(arrays, uElements, /equations/, eq.PROFILES.behavior)
      // With n final, the export writes one connection per element.
      const final = (t) => mutate(t, /parameter Integer n = 2;/, 'final parameter Integer n = 2;')
      assertEquivalent(final(arrays), final(uElements), eq.PROFILES.behavior)
    })
    mo.it('only the losses that exist', function () {
      as.throws(() => eq.compareModelica(block(''), block(''), { cxfLosses: ['siType'] }), /Unknown CXF loss siType/)
    })
  })

  mo.describe('profiles', function () {
    mo.it('graphics compares the graphics, which the others do not', function () {
      const original = read('FromModelica/MyController.mo')
      const rewritten = read('roundtrip/cases/MyControllerRewritten.mo')
      assertDifferent(original, rewritten, /Placement/, eq.PROFILES.graphics)
      // The lines of the connections are a CXF loss, see connectionComments.
      assertDifferent(original, rewritten, /Line/, { ...eq.PROFILES.graphics, cxfLosses: [] })
      const moved = mutate(original, /extent=\{\{-10,-10\},\{10,10\}\}/, 'extent={{-10,-12},{10,8}}')
      assertDifferent(original, moved, /add2\/.*Placement/, eq.PROFILES.graphics)
      assertEquivalent(original, moved, eq.PROFILES.fidelity)
      assertDifferent(original, mutate(original, /Text\(\n\s*lineColor=\{0,0,255\}/, 'Text(\n lineColor={0,0,254}'), /Icon/, eq.PROFILES.graphics)
    })
    mo.it('are built from annotation categories, which must exist', function () {
      as.deepStrictEqual(eq.annotationsIn('graphics'), ['Placement', 'Line', 'Icon', 'Diagram'])
      as.throws(() => eq.annotationsIn('graphic'), /Unknown annotation category 'graphic'/)
    })
  })

  mo.describe('parsing', function () {
    mo.it('throws on a syntax error instead of recovering from it', function () {
      as.throws(() => eq.parseModelica(block('  parameter Real k = 1\n  parameter Real j = 2;')), /syntax errors/)
    })
  })
})

// ---------------------------------------------------------------------------
// The round trip
// ---------------------------------------------------------------------------

/** The CXF-to-CDL translator; see test/roundtrip/README.md for its interface. */
const TRANSLATOR = path.join(__dirname, '..', 'lib', 'cxfToModelica.js')
const translator = fs.existsSync(TRANSLATOR) ? require(TRANSLATOR) : null
const knownGaps = JSON.parse(read('roundtrip/known-gaps.json'))

mo.describe('CDL -> CXF -> CDL round trip', function () {
  for (const [profileName, profile] of Object.entries(eq.PROFILES)) {
    mo.describe(`is equivalent under the '${profileName}' profile`, function () {
      const gaps = knownGaps[profileName] || {}
      mo.it('lists only existing fixtures as known gaps', function () {
        const unknown = Object.keys(gaps).filter((f) => !fixtures.includes(f))
        as.deepStrictEqual(unknown, [], 'test/roundtrip/known-gaps.json lists fixtures that do not exist')
      })
      for (const fixture of fixtures) {
        const cxfFile = path.join(testDir, 'reference', 'cxf', `${fixture}.jsonld`)
        if (!fs.existsSync(cxfFile)) {
          mo.it.skip(`${fixture} (no CXF reference)`)
          continue
        }
        const gap = gaps[fixture]
        mo.it(gap ? `${fixture} (known gap)` : fixture, function () {
          if (translator === null) {
            this.skip()
          }
          const cxf = JSON.parse(fs.readFileSync(cxfFile, 'utf8'))
          // The source layout would give the original file, whatever the translator does with the S231 data.
          const roundTrip = translator.cxfToModelica(cxf, { sourceLayout: false, autoLayout: false, connectionLines: false, onWarning: () => {} })
          const result = eq.compareModelica(readFixture(fixture), roundTrip, profile)
          if (gap) {
            as.ok(!result.equivalent,
              `${fixture} is now equivalent: remove it from '${profileName}' in test/roundtrip/known-gaps.json`)
          } else {
            as.ok(result.equivalent, eq.formatDiffs(result.diffs) +
              '\nround trip:\n' + roundTrip)
          }
        })
      }
    })
  }
})

mo.describe('lib/cxfToModelica.js', function () {
  // CXF stores a string value without its quotes, and doesn't record the type
  // of a parameter that is set in a modification of a component. The CXF of
  // the component's class, here CXF-Core.jsonld, gives that type.
  const cxf = {
    '@graph': [
      { '@id': 'ex:P.B', '@type': 'S231:Block', 'S231:label': 'B', 'S231:containsBlock': { '@id': 'ex:P.B.assMes' } },
      {
        '@id': 'ex:P.B.assMes',
        '@type': 'ex:Buildings.Controls.OBC.CDL.Utilities.Assert',
        'S231:label': 'assMes',
        'S231:hasInstance': [{ '@id': 'ex:P.B.assMes.message' }, { '@id': 'ex:P.B.assMes.u' }]
      },
      { '@id': 'ex:P.B.assMes.message', 'S231:isFinal': true, 'S231:value': 'Above 10%, the fan is on!' }
    ]
  }
  const original = 'within P;\nblock B\n  Buildings.Controls.OBC.CDL.Utilities.Assert assMes(final message="Above 10%, the fan is on!");\nend B;\n'

  mo.it('quotes a String set in a modification of a component, given the CXF of its class', function () {
    const library = [JSON.parse(read('reference/cxf-core/CXF-Core.jsonld'))]
    assertEquivalent(original, translator.cxfToModelica(cxf, { library }), eq.PROFILES.fidelity)
  })
  mo.it('does not know that it is a String without the CXF of its class', function () {
    as.ok(translator.cxfToModelica(cxf).includes('final message = Above 10%, the fan is on!'))
  })

  // CXF records no type for an enumeration parameter without a value.
  const enumType = 'Buildings.Controls.OBC.ASHRAE.G36.Types.VentilationStandard'
  mo.it('takes the type of an enumeration parameter without a value from a comparison', function () {
    const original = `within P;\nblock B\n  parameter ${enumType} venStd "Standard";\n` +
      `  Buildings.Controls.OBC.CDL.Interfaces.RealInput u if venStd == ${enumType}.California_Title_24 "Input";\nend B;\n`
    const enumCxf = {
      '@graph': [
        { '@id': 'ex:P.B', '@type': 'S231:Block', 'S231:label': 'B', 'S231:hasParameter': { '@id': 'ex:P.B.venStd' }, 'S231:hasInput': { '@id': 'ex:P.B.u' } },
        { '@id': 'ex:P.B.venStd', 'S231:label': 'venStd', 'S231:description': 'Standard' },
        { '@id': 'ex:P.B.u', '@type': 'S231:RealInput', 'S231:label': 'u', 'S231:description': 'Input', 'S231:conditionalExpression': `venStd == ${enumType}.California_Title_24` }
      ]
    }
    assertEquivalent(original, translator.cxfToModelica(enumCxf), eq.PROFILES.fidelity)
  })
  mo.it('takes the type of an enumeration parameter without a value from a binding to a component', function () {
    const original = `within P;\nblock B\n  parameter ${enumType} venStd "Standard";\n` +
      '  Q.C c(final std=venStd) "Component";\nend B;\n'
    const library = [{
      '@graph': [
        { '@id': 'ex:Q.C', '@type': 'S231:Block', 'S231:label': 'C', 'S231:hasParameter': { '@id': 'ex:Q.C.std' } },
        { '@id': 'ex:Q.C.std', 'S231:label': 'std', 'S231:value': `${enumType}.ASHRAE62_1` }
      ]
    }]
    const enumCxf = {
      '@graph': [
        { '@id': 'ex:P.B', '@type': 'S231:Block', 'S231:label': 'B', 'S231:hasParameter': { '@id': 'ex:P.B.venStd' }, 'S231:containsBlock': { '@id': 'ex:P.B.c' } },
        { '@id': 'ex:P.B.venStd', 'S231:label': 'venStd', 'S231:description': 'Standard' },
        { '@id': 'ex:P.B.c', '@type': 'ex:Q.C', 'S231:label': 'c', 'S231:description': 'Component', 'S231:hasInstance': { '@id': 'ex:P.B.c.std' } },
        { '@id': 'ex:P.B.c.std', 'S231:isFinal': true, 'S231:value': 'venStd' }
      ]
    }
    assertEquivalent(original, translator.cxfToModelica(enumCxf, { library }), eq.PROFILES.fidelity)
    as.ok(translator.cxfToModelica(enumCxf).includes('parameter Real venStd'), 'without the library, the type is unknown')
  })

  // A connection of one element of an array, as exported by
  // lbl-srg/modelica-json#357, refers to the element by a full IRI with
  // percent escapes, as JSON-LD serializers do not compact it.
  mo.it('reads the ids of array elements that are full IRIs with percent escapes', function () {
    const mul = 'Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter'
    const original = 'within P;\nblock B\n  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y[2];\n' +
      `  ${mul} mul[2](k={2, 3});\nequation\n  connect(mul[1].y, y[1]);\nend B;\n`
    const ex = 'http://example.org#'
    const arrayCxf = {
      '@context': { S231: 'http://data.ashrae.org/S231#', ex },
      '@graph': [
        { '@id': 'ex:P.B', '@type': 'S231:Block', 'S231:label': 'B', 'S231:hasOutput': { '@id': 'ex:P.B.y' }, 'S231:containsBlock': { '@id': 'ex:P.B.mul' } },
        {
          '@id': 'ex:P.B.y',
          '@type': 'S231:RealOutput',
          'S231:label': 'y[2]',
          'S231:isArray': true,
          'S231:numberDimensions': 1,
          'S231:sizeOfDimensions': '(2)',
          'S231:hasInstance': { '@id': `${ex}P.B.y%5B1%5D` }
        },
        { '@id': `${ex}P.B.y%5B1%5D`, '@type': 'S231:RealOutput', 'S231:label': 'y[1]' },
        {
          '@id': 'ex:P.B.mul',
          '@type': `ex:${mul}`,
          'S231:label': 'mul[2]',
          'S231:isArray': true,
          'S231:numberDimensions': 1,
          'S231:sizeOfDimensions': '(2)',
          'S231:hasInstance': [{ '@id': 'ex:P.B.mul.k' }, { '@id': `${ex}P.B.mul%5B1%5D` }]
        },
        { '@id': 'ex:P.B.mul.k', 'S231:value': '{2,3}' },
        { '@id': `${ex}P.B.mul%5B1%5D`, '@type': `ex:${mul}`, 'S231:label': 'mul[1]', 'S231:hasInstance': { '@id': `${ex}P.B.mul%5B1%5D.y` } },
        { '@id': `${ex}P.B.mul%5B1%5D.y`, '@type': 'S231:RealOutput', 'S231:isConnectedTo': { '@id': `${ex}P.B.y%5B1%5D` } }
      ]
    }
    assertEquivalent(original, translator.cxfToModelica(arrayCxf), eq.PROFILES.fidelity)
  })

  // CXF doesn't record `each`, which a scalar modification of an array of
  // components needs.
  mo.it('writes each in a scalar modification of an array of components', function () {
    const mul = 'Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter'
    const original = 'within P;\nblock B\n  parameter Real k = 2;\n  parameter Real ks[2] = {2, 3};\n' +
      `  ${mul} gai[2](each k=k);\n  ${mul} gaiLit[2](each final k=1.5);\n  ${mul} gaiVec[2](k={2, 3});\n  ${mul} gaiArr[2](k=ks);\nend B;\n`
    const component = (name, value, isFinal) => [
      {
        '@id': `ex:P.B.${name}`,
        '@type': `ex:${mul}`,
        'S231:label': `${name}[2]`,
        'S231:isArray': true,
        'S231:numberDimensions': 1,
        'S231:sizeOfDimensions': '(2)',
        'S231:hasInstance': { '@id': `ex:P.B.${name}.k` }
      },
      { '@id': `ex:P.B.${name}.k`, 'S231:value': value, ...(isFinal ? { 'S231:isFinal': true } : {}) }
    ]
    const eachCxf = {
      '@graph': [
        {
          '@id': 'ex:P.B',
          '@type': 'S231:Block',
          'S231:label': 'B',
          'S231:hasParameter': [{ '@id': 'ex:P.B.k' }, { '@id': 'ex:P.B.ks' }],
          'S231:containsBlock': ['gai', 'gaiLit', 'gaiVec', 'gaiArr'].map((name) => ({ '@id': `ex:P.B.${name}` }))
        },
        { '@id': 'ex:P.B.k', '@type': 'S231:Parameter', 'S231:label': 'k', 'S231:isOfDataType': { '@id': 'S231:Real' }, 'S231:value': 2 },
        {
          '@id': 'ex:P.B.ks',
          '@type': 'S231:Parameter',
          'S231:label': 'ks[2]',
          'S231:isArray': true,
          'S231:isOfDataType': { '@id': 'S231:Real' },
          'S231:value': '{2, 3}'
        },
        ...component('gai', 'k'),
        ...component('gaiLit', 1.5, true),
        ...component('gaiVec', '{2, 3}'),
        ...component('gaiArr', 'ks')
      ]
    }
    assertEquivalent(original, translator.cxfToModelica(eachCxf), eq.PROFILES.fidelity)
  })

  mo.describe('S231 schema validation', function () {
    mo.it('rejects non-object or missing @graph', function () {
      as.throws(() => translator.cxfToModelica(null), /Invalid CXF input/)
      as.throws(() => translator.cxfToModelica({}), /non-empty "@graph"/)
      as.throws(() => translator.cxfToModelica({ '@graph': [{ 'S231:label': 'B' }] }), /missing "@id"/)
    })
    mo.it('rejects unknown S231 types and predicates with the node id', function () {
      as.throws(() => translator.cxfToModelica({
        '@graph': [{ '@id': 'ex:P.B', '@type': 'S231:BogusBlock', 'S231:label': 'B' }]
      }), /Unknown S231 type "S231:BogusBlock" on node ex:P\.B/)
      as.throws(() => translator.cxfToModelica({
        '@graph': [{ '@id': 'ex:P.B', '@type': 'S231:Block', 'S231:label': 'B', 'S231:bogusProp': 1 }]
      }), /Unknown S231 predicate "S231:bogusProp" on node ex:P\.B/)
    })
  })

  mo.describe('lossy translation warnings', function () {
    mo.it('warns on unquoted modification and unresolved reference without library, and clears them with library', function () {
      const library = [JSON.parse(read('reference/cxf-core/CXF-Core.jsonld'))]
      const withoutLib = translator.cxfToModelicaWithWarnings(cxf)
      const codesWithout = withoutLib.warnings.map((w) => w.code)
      as.ok(codesWithout.includes('unquoted-modification'))
      as.ok(codesWithout.includes('unresolved-reference'))
      as.ok(codesWithout.includes('missing-graphics'))

      const withLib = translator.cxfToModelicaWithWarnings(cxf, { library })
      const codesWith = withLib.warnings.map((w) => w.code)
      as.ok(!codesWith.includes('unquoted-modification'))
      as.ok(!codesWith.includes('unresolved-reference'))
    })
    mo.it('warns on extension blocks and inferred parameter types', function () {
      const extCxf = {
        '@graph': [
          {
            '@id': 'ex:P.B',
            '@type': 'S231:Block',
            'S231:label': 'B',
            'S231:hasParameter': { '@id': 'ex:P.B.p' },
            'S231:containsBlock': { '@id': 'ex:P.B.ext' }
          },
          { '@id': 'ex:P.B.p', 'S231:label': 'p' },
          { '@id': 'ex:P.B.ext', '@type': ['ex:P.Ext', 'S231:ExtensionBlock'], 'S231:label': 'ext' }
        ]
      }
      const { warnings } = translator.cxfToModelicaWithWarnings(extCxf)
      const codes = warnings.map((w) => w.code)
      as.ok(codes.includes('extension-block'))
      as.ok(codes.includes('inferred-type'))
    })
  })
})
