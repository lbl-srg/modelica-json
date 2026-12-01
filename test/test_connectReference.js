'use strict'
const as = require('assert')
const mo = require('mocha')
const logger = require('winston')
const cr = require('../lib/connectReference.js')

// Instances as getCxfGraph keeps them: declared dimensions and Integer bindings.
function sized (dimensions = [], integerBinding = null) {
  return { dimensions, integerBinding }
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

mo.describe('connectReference.js', function () {
  mo.describe('scanNesting()', function () {
    mo.it('gives each character its depth, with brackets at the depth around them', function () {
      const depths = []
      as.equal(cr.scanNesting('a[b(c)]', (character, i, depth) => depths.push(`${character}${depth}`)), null)
      as.deepEqual(depths, ['a0', '[0', 'b1', '(1', 'c2', ')1', ']0'])
    })

    mo.it('marks quoted identifiers, with escaped quotes', function () {
      const quoted = []
      cr.scanNesting("x.'a\\'.b'.y", (character, i, depth, isQuoted) => { if (isQuoted) quoted.push(character) })
      as.equal(quoted.join(''), "'a\\'.b'")
    })

    mo.it('reports the first error in the brackets or quotes', function () {
      const errors = {
        'a]': "unexpected ']'",
        'a[1}': "'}' where ']' is expected",
        'a[{1]': "']' where '}' is expected",
        'a[1': "missing ']'",
        "'a": 'unterminated quoted identifier',
        'a[(1)]': null
      }
      for (const [text, error] of Object.entries(errors)) {
        as.equal(cr.scanNesting(text, () => {}), error, text)
      }
    })
  })

  mo.describe('splitting and stripping', function () {
    mo.it('splits only at separators outside subscripts and quotes', function () {
      as.deepEqual(cr.splitTopLevel('1, {2, 3}, f(4, 5)', ','), ['1', ' {2, 3}', ' f(4, 5)'])
      as.deepEqual(cr.splitTopLevel('', ','), [''])
      as.deepEqual(cr.splitComponentReference("con[idx[1]].'a.b'. y"), ['con[idx[1]]', "'a.b'", 'y'])
    })

    mo.it('rejects malformed component references', function () {
      const malformed = {
        'con..y': 'a name is empty',
        'con.': 'a name is empty',
        '.con': 'a name is empty',
        '': 'a name is empty',
        'con[1.y': "missing ']'",
        'con[1}.y': "'}' where ']' is expected",
        "'a.y": 'unterminated quoted identifier'
      }
      for (const [text, message] of Object.entries(malformed)) {
        as.throws(() => cr.splitComponentReference(text),
          error => error.message.startsWith('Invalid component reference') && error.message.includes(message), text)
      }
    })

    mo.it('strips subscripts by depth and finds the subscripts at the end', function () {
      as.equal(cr.stripSubscripts('con[idx[1]].y[2]'), 'con.y')
      as.equal(cr.stripSubscripts("'x[1]'[2]"), "'x[1]'")
      as.deepEqual(cr.splitTrailingSubscripts('u[1, :]'), { head: 'u', subscripts: '1, :' })
      as.deepEqual(cr.splitTrailingSubscripts("'x[1]'"), { head: "'x[1]'", subscripts: null })
      as.deepEqual(cr.splitTrailingSubscripts('b[1].c'), { head: 'b[1].c', subscripts: null })
      as.deepEqual(cr.splitTrailingSubscripts('a[1].b[2]'), { head: 'a[1].b', subscripts: '2' })
    })
  })

  mo.describe('parseReference() and formatReference()', function () {
    const instances = { con: sized(['2', '3']), sum: sized(), "'a.b'": sized() }

    mo.it('parses the instance, the port and their subscripts as written', function () {
      as.deepEqual(cr.parseReference('con[1, :].y', instances),
        { instance: 'con', instanceSubscripts: ['1', ' :'], port: 'y', portSubscripts: null })
      as.deepEqual(cr.parseReference('sum.u[:]', instances),
        { instance: 'sum', instanceSubscripts: null, port: 'u', portSubscripts: [':'] })
      as.deepEqual(cr.parseReference("'a.b'.y", instances),
        { instance: "'a.b'", instanceSubscripts: null, port: 'y', portSubscripts: null })
      as.deepEqual(cr.parseReference('con [2] . y', instances),
        { instance: 'con', instanceSubscripts: ['2'], port: 'y', portSubscripts: null })
    })

    mo.it('throws for a reference to no instance of the class', function () {
      as.throws(() => cr.parseReference('gai[1].y', instances), /Cannot find instance gai\[1\]\.y/)
    })

    mo.it('writes a reference without blanks, and recognises elements', function () {
      const reference = { instance: 'con', instanceSubscripts: [1, 2], port: 'u', portSubscripts: [' :'] }
      as.equal(cr.formatReference(reference), 'con[1,2].u[:]')
      as.equal(cr.formatReference({ instance: 'u', instanceSubscripts: null, port: '', portSubscripts: null }), 'u')
      as.ok(cr.isArrayElement(reference))
      as.ok(!cr.isArrayElement({ ...reference, instanceSubscripts: [1, 'i'] }))
      as.ok(!cr.isArrayElement({ ...reference, instanceSubscripts: null }))
    })
  })

  mo.describe('reading the class', function () {
    mo.it('reads declared dimensions', function () {
      as.deepEqual(cr.getDeclaredDimensions({ arraySubscripts: '[2, size(t, 2)]' }), ['2', 'size(t, 2)'])
      as.deepEqual(cr.getDeclaredDimensions({ array_subscripts: [{ expression: { simple_expression: '3' } }, { colon_op: true }] }), ['3', ':'])
      as.deepEqual(cr.getDeclaredDimensions({}), [])
    })

    mo.it('reads the binding of Integer constants and final parameters only', function () {
      const declaration = binding => ({ declaration: { modification: { equal: true, expression: { simple_expression: binding } } } })
      as.equal(cr.getIntegerBinding({ type_prefix: 'constant', type_specifier: 'Integer', single_component_list: declaration('3') }), '3')
      as.equal(cr.getIntegerBinding({ type_prefix: 'parameter', final: true, type_specifier: 'Integer', single_component_list: declaration('n+1') }), 'n+1')
      as.equal(cr.getIntegerBinding({ type_prefix: 'parameter', type_specifier: 'Integer', single_component_list: declaration('3') }), null)
      as.equal(cr.getIntegerBinding({ type_prefix: 'constant', type_specifier: 'Real', single_component_list: declaration('3') }), null)
    })
  })

  mo.describe('evaluateInteger()', function () {
    const instances = { n: sized([], '3'), m: sized([], 'n*2'), free: sized(), p: sized([], 'q'), q: sized([], 'p') }

    mo.it('evaluates literals, + - * with precedence, and bindings', function () {
      const values = { 7: 7, ' 2 + 3 * 4 ': 14, '-2+5': 3, 'n-1': 2, 'm*n': 18, 'n * m - 1': 17 }
      for (const [text, value] of Object.entries(values)) {
        as.equal(cr.evaluateInteger(text, instances), value, text)
      }
    })

    mo.it('returns null for anything it cannot evaluate, never a guess', function () {
      for (const text of ['free', 'div(n, 2)', '(n)', 'n/2', 'n^2', '2*-1', 'x', '', '1.5', 'p']) {
        as.equal(cr.evaluateInteger(text, instances), null, text)
      }
    })
  })

  mo.describe('resolveSubscript()', function () {
    const instances = { n: sized([], '3') }
    const indices = (subscript, dimension) => cr.resolveSubscript(subscript, dimension, instances)

    mo.it('resolves scalars, end, colons, ranges and vectors', function () {
      as.deepEqual(indices('2', '3'), { indices: [2], varying: false })
      as.deepEqual(indices('end-1', 'n'), { indices: [2], varying: false })
      as.deepEqual(indices(':', 'n'), { indices: [1, 2, 3], varying: true })
      as.deepEqual(indices('2:3', '3'), { indices: [2, 3], varying: true })
      as.deepEqual(indices('1:2:end', '5'), { indices: [1, 3, 5], varying: true })
      as.deepEqual(indices('3:-1:1', '3'), { indices: [3, 2, 1], varying: true })
      as.deepEqual(indices('3:1', '3'), { indices: [], varying: true })
      as.deepEqual(indices('{1, n}', '3'), { indices: [1, 3], varying: true })
    })

    mo.it('returns null when the size is needed and unknown, or out of bounds', function () {
      as.equal(indices(':', undefined), null)
      as.equal(indices('end', undefined), null)
      as.equal(indices('0', '3'), null)
      as.equal(indices('4', '3'), null)
      as.equal(indices('{1, 4}', '3'), null)
      as.equal(indices('1:0:3', '3'), null)
      as.deepEqual(indices('7', undefined), { indices: [7], varying: false })
      as.equal(indices('{1, x}', '3'), null)
      as.equal(indices('1:2:3:4', '9'), null)
      as.equal(cr.evaluateInteger('99999999999*99999999999', {}), null)
    })

    mo.it('gives only the number of indices when there are more than MAX_EXPANDED_ELEMENTS', function () {
      const max = cr.MAX_EXPANDED_ELEMENTS
      as.equal(indices(':', String(max)).indices.length, max)
      as.deepEqual(indices(':', String(max + 1)), { indices: null, count: max + 1, varying: true })
      as.deepEqual(indices(`1:${max + 1}`, undefined), { indices: null, count: max + 1, varying: true })
      as.deepEqual(indices(`2:${max + 2}`, undefined), { indices: null, count: max + 1, varying: true })
      as.equal(indices(`1:${max + 1}`, String(max)), null)
    })
  })

  mo.describe('getConnectionPairs()', function () {
    const instances = {
      n: sized([], '3'),
      con: sized(['n']),
      grid: sized(['2', '3']),
      free: sized(),
      dyn: sized(['free']),
      y: sized(['3']),
      z: sized(['2']),
      sum: sized()
    }
    const pairs = (from, to) => cr.getConnectionPairs(from, to, instances).map(pair => pair.map(cr.formatReference).join(' -> '))

    mo.it('returns structured references, elements as indices', function () {
      const [[from, to]] = cr.getConnectionPairs('grid[2, 3].y', 'sum.u', instances)
      as.deepEqual(from, { instance: 'grid', instanceSubscripts: [2, 3], port: 'y', portSubscripts: null })
      as.deepEqual(to, { instance: 'sum', instanceSubscripts: null, port: 'u', portSubscripts: null })
    })

    mo.it('pairs elements by position', function () {
      as.deepEqual(pairs('con[2:3].y', 'z'), ['con[2].y -> z[1]', 'con[3].y -> z[2]'])
      as.deepEqual(pairs('grid[2].y', 'y'), ['grid[2,1].y -> y[1]', 'grid[2,2].y -> y[2]', 'grid[2,3].y -> y[3]'])
      as.deepEqual(pairs('y', 'sum.u[:]'), ['y[1] -> sum.u[1]', 'y[2] -> sum.u[2]', 'y[3] -> sum.u[3]'])
      as.deepEqual(pairs('con.y', 'y'), ['con[1].y -> y[1]', 'con[2].y -> y[2]', 'con[3].y -> y[3]'])
    })

    mo.it('pairs the same way whatever the order of the arguments', function () {
      const reversed = (from, to) => pairs(to, from).map(pair => pair.split(' -> ').reverse().join(' -> '))
      for (const [from, to] of [['con[2:3].y', 'z'], ['y', 'sum.u[:]'], ['con.y', 'y'], ['grid[2].y', 'y'], ['con[{1,3}].y', 'sum.u[{2,4}]']]) {
        as.deepEqual(reversed(from, to), pairs(from, to), `${from}, ${to}`)
      }
    })

    mo.it('fills mixed port subscripts, and adds positions after fixed ones', function () {
      as.deepEqual(pairs('con[:].y', 'sum.u[1, :]'), ['con[1].y -> sum.u[1,1]', 'con[2].y -> sum.u[1,2]', 'con[3].y -> sum.u[1,3]'])
      as.deepEqual(pairs('con[:].y', 'sum.u[2]'), ['con[1].y -> sum.u[2,1]', 'con[2].y -> sum.u[2,2]', 'con[3].y -> sum.u[2,3]'])
      as.deepEqual(pairs('con[:].y', 'dyn'), ['con[1].y -> dyn[1]', 'con[2].y -> dyn[2]', 'con[3].y -> dyn[3]'])
    })

    mo.it('writes a connection as in the source, with one warning, when its sides cannot be paired', function () {
      const cases = {
        'its sides have 2 and 3 elements': ['con[2:3].y', 'grid[1, :].y'],
        'the size of the array dyn cannot be evaluated': ['con[:].y', 'dyn.y'],
        'the subscripts of its sides do not match': ['grid.y', 'sum.u[:]'],
        'the subscripts of its port cannot be evaluated': ['con[1].y', 'sum.u[free]'],
        'z does not match the 3 elements of the other side': ['con[:].y', 'z']
      }
      for (const [reason, [from, to]] of Object.entries(cases)) {
        const { result, warnings } = withWarnings(() => pairs(from, to))
        as.deepEqual(result, [`${from.replace(/\s+/g, '')} -> ${to.replace(/\s+/g, '')}`], reason)
        as.equal(warnings.length, 1, reason)
        as.ok(warnings[0].includes(reason), `${reason}: ${warnings[0]}`)
      }
      const { result, warnings } = withWarnings(() => pairs('con[:].y', 'sum.u[{1, 2}]'))
      as.deepEqual(result, ['con[:].y -> sum.u[{1,2}]'])
      as.equal(warnings.length, 1)
    })

    mo.it('writes a connection as in the source, with one warning, when a side has more than MAX_EXPANDED_ELEMENTS elements', function () {
      const max = cr.MAX_EXPANDED_ELEMENTS
      const large = { ...instances, big: sized([String(max + 1)]), bigY: sized([String(max + 1)]), wide: sized(['101', '100']), wideY: sized(['101', '100']) }
      const cases = [
        ['big.y', 'bigY', max + 1],
        ['big[:].y', 'bigY', max + 1],
        [`big[1:${max + 1}].y`, 'bigY', max + 1],
        ['bigY', 'sum.u[:]', max + 1],
        ['wide.y', 'wideY', 10100],
        ['wide[1:101,:].y', 'wideY', 10100]
      ]
      for (const [from, to, count] of cases) {
        const { result, warnings } = withWarnings(() => cr.getConnectionPairs(from, to, large).map(pair => pair.map(cr.formatReference).join(' -> ')))
        as.deepEqual(result, [`${from} -> ${to}`], from)
        as.deepEqual(warnings, [`The connection from ${from} to ${to} is written as in the source, without one connection per array element, as it has ${count} elements.`], from)
      }
    })

    mo.it('expands a connection whose sides have MAX_EXPANDED_ELEMENTS elements', function () {
      const max = cr.MAX_EXPANDED_ELEMENTS
      const large = { ...instances, full: sized([String(max)]), fullY: sized([String(max)]) }
      const { result, warnings } = withWarnings(() => cr.getConnectionPairs('full.y', 'fullY', large))
      as.equal(result.length, max)
      as.deepEqual(result[max - 1].map(cr.formatReference), [`full[${max}].y`, `fullY[${max}]`])
      as.equal(warnings.length, 0)
    })

    mo.it('keeps a whole array of unknown size as one connection, without a warning', function () {
      const { result, warnings } = withWarnings(() => pairs('dyn.y', 'sum.u'))
      as.deepEqual(result, ['dyn.y -> sum.u'])
      as.equal(warnings.length, 0)
    })

    mo.it('writes a connection it cannot expand as in the source, with a warning, and integer literals as indices', function () {
      const { result, warnings } = withWarnings(() => cr.getConnectionPairs('con[:].y', 'z', instances))
      as.deepEqual(result.map(pair => pair.map(cr.formatReference)), [['con[:].y', 'z']])
      as.equal(warnings.length, 1)
      const { result: written, warnings: mismatch } = withWarnings(() => cr.getConnectionPairs('grid[1, :].y', 'z', instances))
      as.deepEqual(written[0][0].instanceSubscripts, [1, ' :'])
      as.equal(written[0][1].instanceSubscripts, null)
      as.equal(mismatch.length, 1)
    })
  })
})
