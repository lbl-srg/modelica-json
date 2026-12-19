#!/usr/bin/env node
'use strict'
/**
 * Round trip from the S231 data alone: are the classes of a library still
 * equivalent if their CXF has no LBL: property, as that of another tool?
 *
 * The script reads the CXF that byteIdentical.js exported, removes every LBL:
 * property, translates it with lib/cxfToModelica.js, and compares the result
 * with the file of the library with lib/cdlEquivalence.js. It exits with 1 if
 * a class differs by more than the order of the literals of an enumeration,
 * which S231 doesn't record (see TODO.md, item 5).
 *
 * Usage (MODELICAPATH must hold Buildings and the Modelica Standard Library):
 *
 *   node test/roundtrip/byteIdentical.js --g36 --work DIR
 *   node test/roundtrip/withoutLbl.js DIR/cxf [--profile behavior]
 */
const fs = require('fs')
const path = require('path')
const eq = require('../../lib/cdlEquivalence.js')
const { cxfToModelicaWithWarnings } = require('../../lib/cxfToModelica.js')
const { findCxfFiles } = require('../../lib/cxfPackage.js')

const CXF_CORE = path.join(__dirname, '..', '..', 'CXF-Core.jsonld')

function parseArgs (argv) {
  const opts = { directory: null, profile: 'behavior' }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--profile') opts.profile = argv[++i]
    else if (!argv[i].startsWith('--') && opts.directory === null) opts.directory = argv[i]
    else throw new Error(`Unknown option ${argv[i]}`)
  }
  if (opts.directory === null || eq.PROFILES[opts.profile] === undefined) {
    throw new Error(`Usage: withoutLbl.js DIR [--profile ${Object.keys(eq.PROFILES).join('|')}]`)
  }
  return opts
}

function withoutLbl (value) {
  if (Array.isArray(value)) return value.map(withoutLbl)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('LBL')).map(([key, v]) => [key, withoutLbl(v)]))
}

/** The source with the literals of an enumeration in alphabetical order. */
function sortLiterals (json) {
  const sort = (value) => {
    if (Array.isArray(value)) return value.map(sort)
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, v]) =>
      [key, key === 'enum_list' ? [...v].sort((a, b) => (a.identifier < b.identifier ? -1 : 1)) : sort(v)]))
  }
  return sort(json)
}

function main () {
  const { directory, profile } = parseArgs(process.argv.slice(2))
  const roots = (process.env.MODELICAPATH ?? '').split(path.delimiter).filter(Boolean).map((p) => path.resolve(p))
  const options = { ...eq.PROFILES[profile], classExists: eq.classExistsBelow(roots) }
  const files = findCxfFiles(directory)
  const documents = files.map((file) => withoutLbl(JSON.parse(fs.readFileSync(file, 'utf8'))))
  const library = [JSON.parse(fs.readFileSync(CXF_CORE, 'utf8')), ...documents]
  const count = { equivalent: 0, order: 0, differs: 0, skipped: 0 }
  const warnings = new Map()
  files.forEach((file, i) => {
    const name = path.relative(directory, file).replace(/\.jsonld$/, '.mo')
    const source = roots.map((root) => path.join(root, name)).find((f) => fs.existsSync(f))
    if (source === undefined || documents[i]['@graph']?.length === 0) {
      count.skipped++
      return
    }
    try {
      const result = cxfToModelicaWithWarnings(documents[i], { library })
      for (const { code } of result.warnings) warnings.set(code, (warnings.get(code) ?? 0) + 1)
      const { equivalent, diffs, expected, actual } = eq.compareModelica(fs.readFileSync(source, 'utf8'), result.modelica, options)
      if (equivalent) {
        count.equivalent++
      } else if (eq.diff(sortLiterals(expected), sortLiterals(actual)).length === 0) {
        count.order++
        console.log(`ORDER OF LITERALS  ${name}`)
      } else {
        count.differs++
        console.log(`DIFFERS  ${name}: ${eq.formatDiffs(diffs, { max: 5 })}`)
      }
    } catch (err) {
      count.differs++
      console.log(`FAILED  ${name}: ${err.message}`)
    }
  })
  console.log(`\n${files.length} CXF files, profile ${profile}: ${count.equivalent} equivalent, ${count.order} differ only by the order ` +
    `of the literals of an enumeration, ${count.differs} differ or failed, ${count.skipped} skipped (no source)`)
  console.log(`Warnings: ${[...warnings].map(([code, n]) => `${code} ${n}`).join(', ') || 'none'}`)
  process.exitCode = count.differs > 0 || count.equivalent === 0 ? 1 : 0
}

main()
