'use strict'
/**
 * The normal form of CDL (lib/cdlFormat.js): formatting a class must not change what it means, and must give the
 * same text for all the ways to write the same class. That CDL in this form comes back
 * from CXF with the same bytes is tested in test_cxfToModelica.js.
 */
const antlr4 = require('antlr4/index')
const as = require('assert')
const fs = require('fs')
const glob = require('glob')
const mo = require('mocha')
const path = require('path')
const eq = require('./roundtrip/cdlEquivalence.js')
const { normalizeCdl, formatCdl, formatCdlFile } = require('../lib/cdlFormat.js')
const ModelicaLexer = require('../jsParser/antlrFiles/modelicaLexer').modelicaLexer

const fixtures = glob.sync('{FromModelica,TopLevel}/*.mo', { cwd: __dirname }).sort()
const block = (body) => `within P;\nblock B "b"\n${body}\nend B;\n`

mo.describe('lib/cdlFormat.js', function () {
  mo.describe('keeps the meaning of a class, and doesn\'t change a formatted class', function () {
    fixtures.forEach((file) => {
      mo.it(file, function () {
        const source = path.join(__dirname, file)
        const text = fs.readFileSync(source, 'utf8')
        const formatted = formatCdlFile(source)
        const { equivalent, diffs } = eq.compareModelica(text, formatted, {
          classExists: eq.classExistsBelow([__dirname, ...process.env.MODELICAPATH.split(path.delimiter)])
        })
        as.ok(equivalent, eq.formatDiffs(diffs))
        as.deepStrictEqual(eq.commentsOf(formatted), eq.commentsOf(text))
        as.strictEqual(formatCdl(formatted), formatted)
      })
    })
  })

  mo.describe('writes the same class in one way', function () {
    const cases = {
      'white space': ['  Real   x\n\n= 1 ;', '  Real x = 1;'],
      'one declaration for each component': ['  Real[2] a, b[3] "b";', '  Real a[2];\n  Real b[3, 2] "b";'],
      'the order of modifications': ['  Real x(unit="K", final min=0);', '  Real x(final min=0, unit="K");'],
      'the order of named arguments': ['  Real x = f(1, b=2, a=3);', '  Real x = f(1, a=3, b=2);'],
      numbers: ['  Real x = +1.50e0 - 2.0*1E-9;', '  Real x = 1.5 - 2 * 1e-9;'],
      'an attribute of an array': ['  Real x[2, n](unit=fill("K", 2, n), min=fill(-1.0, 2,n));', '  Real x[2, n](each min=-1, each unit="K");'],
      'a repeated annotation': ['  annotation(__cdl(ValueInReference=false), __cdl(ValueInReference=false));', '  annotation(__cdl(ValueInReference=false));'],
      'public elements before protected ones': ['protected\n  Real x;\npublic\n  Real y;', '  Real y;\nprotected\n  Real x;'],
      'comments before their declaration': ['  Real /* a */ x; // b\n  Real y;\n  // c', '  /* a */\n  // b\n  Real x;\n  // c\n  Real y;']
    }
    for (const [name, [a, b]] of Object.entries(cases)) {
      mo.it(name, function () {
        as.strictEqual(formatCdl(block(a)), formatCdl(block(b)))
      })
    }
  })

  mo.describe('does not change', function () {
    const cases = {
      'the order of declarations and connect clauses': ['  Real b;\n  Real a;\nequation\n  connect(b, a);\n  connect(a, c);', /Real b;\s+Real a;[\s\S]*connect\(b, a\);\s+connect\(a, c\);/],
      'the order of positional arguments and of vectors': ['  Real x[3] = f({3, 1, 2}, 2, 1);', /f\(\{3,\s*1,\s*2\},\s*2,\s*1\)/],
      'fill with another size than that of the array': ['  Real x[3](unit=fill("K", n));', /unit=fill\("K", n\)/],
      'fill of an expression': ['  Real x[n](min=fill(2*k, n));', /min=fill\(2 \* k, n\)/],
      'fill in a modification of a block': ['  C x[2](k=fill(1, 2));', /k=fill\(1, 2\)/],
      strings: ['  String s = "a  \\"1.0\\" // b";', /"a {2}\\"1\.0\\" \/\/ b"/],
      'the HTML of the documentation': ['  annotation(Documentation(info="<html><P>a   b<br></html>"));', /info="<html><P>a {3}b<br><\/html>"/]
    }
    for (const [name, [text, pattern]] of Object.entries(cases)) {
      mo.it(name, function () {
        as.match(formatCdl(block(text)), pattern)
      })
    }
  })

  mo.describe('lib/cdlLayout.js', function () {
    /** The tokens and comments of a class, without its white space. */
    const tokensOf = (text) => new ModelicaLexer(new antlr4.InputStream(text)).getAllTokens()
      .filter(({ text }) => text.trim() !== '').map(({ text }) => text.trimEnd())

    fixtures.forEach((file) => {
      mo.it(`only changes the white space of ${file}`, function () {
        const text = normalizeCdl(fs.readFileSync(path.join(__dirname, file), 'utf8'))
        as.deepStrictEqual(tokensOf(formatCdl(text)), tokensOf(text))
      })
    })

    const layouts = {
      'code that fits on a line': '  parameter Real k(min=0, unit="K") = 1 "Gain";',
      operators: '  Real x = -a + 2 .^ b .* c - (-1)^2 / d[1, :] "x";\n  Boolean y = not (a and b) or c <> 1;',
      'arguments that do not fit on a line': '  C c(\n    aVeryVeryLongParameter=aLongFunction(1, 2),\n    anotherLongParameter={1,2,3},\n    k=1) "Description";',
      'a vector that does not fit on a line': '  Real x[2, 2] = {{1000000,2000000},{1000000,2000000},{1000000,2000000},\n    {1000000,2000000}};',
      'an expression that does not fit on a line': '  Real x = if aLongCondition and anotherLongCondition then aLongValue + 1\n    else anotherLongValue;',
      'a description that does not fit on a line': '  parameter Real aLongParameterName = 1\n    "A description that is too long to be on the line of its parameter";',
      'nested equations': '  Real x;\nequation\n  if a then\n    x = 1;\n  elseif b then\n    when c then\n      x = 2;\n    end when;\n  else\n    x = 3;\n  end if;',
      'a function that is named constructor': '  function constructor\n    input Real a;\n  algorithm\n    b := a;\n  end constructor;',
      'documentation of several lines': '  annotation(Documentation(info="<html>\n<p>  a</p>\n</html>"));'
    }
    for (const [name, body] of Object.entries(layouts)) {
      mo.it(`lays out ${name}`, function () {
        const oneLine = body.replace(/\n *(?![^"]*<\/)/g, ' ')
        as.strictEqual(formatCdl(block(name.startsWith('documentation') ? body : oneLine)), block(body))
      })
    }
  })

  mo.it('writes class names with all their packages, if the class is found', function () {
    const resolveClass = (name) => (name === 'C' ? 'P.Q.C' : name)
    const formatted = formatCdl(block('  extends C(redeclare C c);\n  C x;\n  Unknown y;\n  Real C;'), { resolveClass })
    for (const expected of ['extends P.Q.C(', 'redeclare P.Q.C c', 'P.Q.C x;', 'Unknown y;', 'Real C;']) as.ok(formatted.includes(expected), formatted)
  })

  mo.describe('keeps every comment', function () {
    const cases = {
      'before a class that has no declaration': [
        'within P;\ntype E = enumeration(a, /* first */ b); // end\n',
        'within P;\n/* first */\n// end\ntype E = enumeration(a, b);\n'],
      'before a class that only has a base class': [
        block('  // a\n  extends A;\n  annotation(Icon()); // b'),
        'within P;\n// a\n// b\nblock B "b"\n  extends A;\n  annotation(Icon());\nend B;\n'],
      'in an equation': [
        block('  Real x;\nequation\n  // a\n  if x > 0 then // b\n    y = 1; // c\n    // d\n  else\n    // e\n    y = 2 + /* f */ 3;\n    /* g */\n  end if; // h\n  z = 1;'),
        block('  Real x;\nequation\n  // a\n  // h\n  if x > 0 then\n    // b\n    // c\n    y = 1;\n  // d\n  else\n    // e\n    /* f */\n    y = 2 + 3;\n  /* g */\n  end if;\n  z = 1;')],
      'in an algorithm': [
        block('  Real x;\n// a\nalgorithm\n  // b\n  x := 1; // c\n  x := f(\n    1, // d\n    2);\n  x := 3; // e'),
        block('  Real x;\n// a\nalgorithm\n  // b\n  // c\n  x := 1;\n  // d\n  x := f(1, 2);\n  // e\n  x := 3;')],
      'in a function': [
        block('  function f\n    input Real a; // a\n    // b\n    output P.C c;\n  algorithm\n    c := a; // c\n  end f;\n  Real x;'),
        block('  function f\n    // a\n    input Real a;\n    // b\n    output P.C c;\n  algorithm\n    // c\n    c := a;\n  end f;\n  Real x;')]
    }
    for (const [name, [text, expected]] of Object.entries(cases)) {
      mo.it(name, function () {
        const formatted = formatCdl(text)
        as.strictEqual(formatted, expected)
        as.strictEqual(formatCdl(formatted), formatted)
      })
    }
  })

  mo.it('rejects a file that it can\'t read as a whole', function () {
    as.throws(() => formatCdl(block('  Real x = ;')), /syntax error on line 3/)
    as.throws(() => formatCdl(block('') + 'garbage'), /syntax error on line 5/)
    as.throws(() => formatCdl(block('') + block('')), /stores 2 classes|syntax error/)
  })
})
