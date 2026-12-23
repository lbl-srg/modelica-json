'use strict'
/**
 * Child process of byteIdentical.js. Formats Modelica files, and checks that each formatted file
 * is equivalent to its source, which only the formatter could have broken.
 *
 * It gets `{ files, libraryRoot, outputRoot }`, with `files` relative to `libraryRoot`, and answers with the list of
 * `{ file, error, warnings }`, where `error` is undefined for a file that is formatted and equivalent.
 */
const fs = require('fs')
const path = require('path')
const eq = require('./cdlEquivalence.js')
const { formatCdlFile } = require('../../lib/cdlFormat.js')
const ut = require('../../lib/util.js')

process.once('message', ({ files, libraryRoot, outputRoot }) => {
  const lookup = ut.createLookup(files.slice(0, 1).map((file) => path.join(libraryRoot, file)))
  // Nothing is ignored: neither the losses of the CXF, nor anything else that the check can see.
  const options = { cxfLosses: [], classExists: eq.classExistsBelow(lookup.lookupPath) }
  const results = []
  for (const file of files) {
    const source = path.join(libraryRoot, file)
    const warnings = []
    let error
    try {
      const formatted = formatCdlFile(source, { lookup, onWarning: (message) => warnings.push(message) })
      const output = path.join(outputRoot, file)
      fs.mkdirSync(path.dirname(output), { recursive: true })
      fs.writeFileSync(output, formatted)
      const { equivalent, diffs } = eq.compareModelica(fs.readFileSync(source, 'utf8'), formatted, options)
      if (!equivalent) error = `The formatted file is not equivalent to its source: ${eq.formatDiffs(diffs, { max: 3 })}`
    } catch (err) {
      error = err.message
    }
    results.push({ file, error, warnings })
  }
  process.send(results, () => process.disconnect())
})
