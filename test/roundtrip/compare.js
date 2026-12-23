#!/usr/bin/env node
'use strict'
/**
 * Compares two Modelica files with cdlEquivalence.js.
 *
 *   node test/roundtrip/compare.js ORIGINAL.mo OTHER.mo [--s231-only] [--canonical]
 *
 * --s231-only ignores what CXF doesn't record without its LBL: properties.
 * --canonical prints the canonical form of both files instead of their differences.
 * The exit status is 0 if the files are equivalent, 1 if not, 2 on an error.
 */
const fs = require('fs')
const eq = require('./cdlEquivalence.js')

const args = process.argv.slice(2)
const files = args.filter((a) => !a.startsWith('--'))
const isKnown = args.every((a) => files.includes(a) || ['--s231-only', '--canonical'].includes(a))

if (files.length !== 2 || !isKnown) {
  console.error('usage: compare.js ORIGINAL.mo OTHER.mo [--s231-only] [--canonical]')
  process.exit(2)
}

try {
  const result = eq.compareModelica(fs.readFileSync(files[0], 'utf8'), fs.readFileSync(files[1], 'utf8'), { s231Only: args.includes('--s231-only') })
  if (args.includes('--canonical')) {
    console.log(JSON.stringify({ [files[0]]: result.expected, [files[1]]: result.actual }, null, 2))
  } else if (result.equivalent) {
    console.log('Equivalent.')
  } else {
    console.log(eq.formatDiffs(result.diffs, { labels: files, max: Infinity }))
  }
  process.exit(result.equivalent ? 0 : 1)
} catch (e) {
  console.error(e.message)
  process.exit(2)
}
