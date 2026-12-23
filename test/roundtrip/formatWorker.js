'use strict'
/**
 * Child process of byteIdentical.js. Formats Modelica files, and checks that each formatted file
 * is equivalent to its source and has its comments, which only the formatter could have broken.
 *
 * It gets `{ files, libraryRoot, outputRoot }`, with `files` relative to `libraryRoot`, and answers with the list of
 * `{ file, error }`, where `error` is undefined for a file that is formatted, equivalent and has all of its comments.
 */
const fs = require('fs')
const path = require('path')
const { isDeepStrictEqual } = require('util')
const eq = require('./cdlEquivalence.js')
const { formatCdlFile } = require('../../lib/cdlFormat.js')
const ut = require('../../lib/util.js')

process.once('message', ({ files, libraryRoot, outputRoot }) => {
  const lookup = ut.createLookup(files.slice(0, 1).map((file) => path.join(libraryRoot, file)))
  // Nothing is ignored: neither the losses of the CXF, nor anything else that the check can see.
  const options = { classExists: eq.classExistsBelow(lookup.lookupPath) }
  const results = []
  for (const file of files) {
    const source = path.join(libraryRoot, file)
    let error
    try {
      const formatted = formatCdlFile(source, { lookup })
      const output = path.join(outputRoot, file)
      fs.mkdirSync(path.dirname(output), { recursive: true })
      fs.writeFileSync(output, formatted)
      const text = fs.readFileSync(source, 'utf8')
      const { equivalent, diffs } = eq.compareModelica(text, formatted, options)
      if (!equivalent) error = `The formatted file is not equivalent to its source: ${eq.formatDiffs(diffs, { max: 3 })}`
      else if (!isDeepStrictEqual(eq.commentsOf(formatted), eq.commentsOf(text))) error = 'The formatted file does not have the comments of its source'
    } catch (err) {
      error = err.message
    }
    results.push({ file, error })
  }
  process.send(results, () => process.disconnect())
})
