#!/usr/bin/env node
'use strict'
/**
 * Compares two Modelica files with lib/cdlEquivalence.js.
 *
 *   node test/roundtrip/compare.js ORIGINAL.mo OTHER.mo [--profile fidelity|graphics|lossless] [--canonical]
 *
 * --canonical prints the canonical form of both files instead of their differences.
 * The exit status is 0 if the files are equivalent, 1 if not, 2 on an error.
 */
const fs = require('fs')
const path = require('path')
const eq = require(path.join(__dirname, '..', '..', 'lib', 'cdlEquivalence.js'))

const args = process.argv.slice(2)
const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--profile')
const profileName = args.includes('--profile') ? args[args.indexOf('--profile') + 1] : 'fidelity'
const profile = eq.PROFILES[profileName]

if (files.length !== 2 || profile === undefined) {
  console.error('usage: compare.js ORIGINAL.mo OTHER.mo [--profile ' + Object.keys(eq.PROFILES).join('|') + '] [--canonical]')
  process.exit(2)
}

try {
  const result = eq.compareModelica(fs.readFileSync(files[0], 'utf8'), fs.readFileSync(files[1], 'utf8'), profile)
  if (args.includes('--canonical')) {
    console.log(JSON.stringify({ [files[0]]: result.expected, [files[1]]: result.actual }, null, 2))
  } else if (result.equivalent) {
    console.log(`Equivalent under the '${profileName}' profile.`)
  } else {
    console.log(eq.formatDiffs(result.diffs, { labels: files, max: Infinity }))
  }
  process.exit(result.equivalent ? 0 : 1)
} catch (e) {
  console.error(e.message)
  process.exit(2)
}
