'use strict'
const as = require('assert')
const fs = require('fs')
const mo = require('mocha')
const os = require('os')
const path = require('path')
const pa = require('../lib/parser.js')
const ut = require('../lib/util.js')

// The JSON returned by getJsons is the input of the CDL check, and of the outputs that app.js writes
// after the objects and the CXF are generated. These stages must not change it (issue 359).
const FIXTURE_DIRECTORIES = ['FromModelica', 'CdlCompliance', 'ModelicaMode', 'TopLevel']

// The CXF of these classes cannot be generated, so their JSON is checked after the objects only.
const NO_CXF = {
  Case02NonCdlLibraryClass: 'uses Buildings.Controls.SetPoints.Table, whose CXF fails with Cannot find instance',
  ExtensionBlockWithNonCdlClass: 'uses Buildings.Controls.SetPoints.Table, whose CXF fails with Cannot find instance'
}

function getJsons (moFile, options) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'parseTree-'))
  try {
    return pa.getJsons([moFile], { ...options, directory })
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

mo.describe('JSON of a class and of the classes it uses', function () {
  // Without the Buildings library, the classes used by the fixtures are not parsed, and the test checks little.
  mo.before(function () {
    as.equal(ut.createLookup().searchPath(['Buildings.Controls.OBC.CDL.Reals.Abs']).length, 1, 'Buildings is not on MODELICAPATH')
  })

  FIXTURE_DIRECTORIES.forEach(directory => {
    fs.readdirSync(path.join(__dirname, directory)).filter(file => file.endsWith('.mo') && file !== 'package.mo').forEach(file => {
      const name = path.basename(file, '.mo')
      const moFile = path.join(__dirname, directory, file)
      if (name in NO_CXF) {
        mo.it(`is unchanged by the objects of ${directory}/${file}, which ${NO_CXF[name]}`, function () {
          as.deepStrictEqual(getJsons(moFile, { outputFormat: 'objects' }), getJsons(moFile, { outputFormat: 'json' }))
        })
      } else {
        mo.it(`is unchanged by the CXF of ${directory}/${file}, with and without the elementary blocks`, function () {
          const jsons = getJsons(moFile, { outputFormat: 'json' })
          as.deepStrictEqual(getJsons(moFile, { outputFormat: 'cxf' }), jsons)
          as.deepStrictEqual(getJsons(moFile, { outputFormat: 'cxf', elementary: true }), jsons)
        })
      }
    })
  })
})
