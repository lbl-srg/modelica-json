#!/usr/bin/env node
'use strict'
/**
 * Byte-identical round trip of library code (EQ-1 of lbl-srg/obc#174): does
 * CDL -> CXF -> CDL give the same files?
 *
 * For a package of a Modelica library (by default Buildings.Controls.OBC), this script
 *
 *  1. exports the package to CXF with app.js (`-o cxf`), without the
 *     Validation packages;
 *  2. translates the CXF back to Modelica with app.js;
 *  3. compares each file that is written with the file of the library, byte
 *     for byte, as follows:
 *     - a class file `A/B.mo`: always;
 *     - `package.mo` of a package that was exported (`package.jsonld` exists):
 *       always. The packages that contain the exported package aren't exported,
 *       and the translator writes a `package.mo` for them, which isn't compared;
 *     - `package.order` of a package that was exported: with the file of the
 *       library without the classes that weren't exported, such as the
 *       Validation packages, which the translator leaves out as Modelica tools
 *       reject a class in package.order that doesn't exist.
 *
 * Each class is reported as identical, differs (with the start of the diff),
 * not translated (an elementary CDL block, or a CDL connector, whose CXF is
 * empty: neither is ever translated), not exported (with the reason that the
 * export gives) or translation failed. The script exits with 1 if a file
 * differs or a translation fails.
 *
 * Unlike `npm test`, this needs the library, so it is run by hand. See
 * README.md here.
 *
 * Usage (MODELICAPATH must hold Buildings and the Modelica Standard Library):
 *
 *   node test/roundtrip/byteIdentical.js [--package Buildings.Controls.OBC] [--g36]
 *     [--work DIR] [--diff-lines 12] [--json FILE] [--verbose]
 *
 * --g36 is short for --package Buildings.Controls.OBC.ASHRAE.G36.
 * --work is an empty or new directory for the CXF and Modelica files, by
 *   default a new directory in the temporary directory, which is kept.
 * --json writes the report, with every class, to FILE.
 * --verbose lists the identical classes too.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const { readClasses } = require('../../lib/cxfPackage.js')

const REPO = path.join(__dirname, '..', '..')
const APP = path.join(REPO, 'app.js')

function parseArgs (argv) {
  const opts = { package: 'Buildings.Controls.OBC', work: null, diffLines: 12, json: null, verbose: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--g36') opts.package = 'Buildings.Controls.OBC.ASHRAE.G36'
    else if (arg === '--verbose') opts.verbose = true
    else if (arg === '--package') opts.package = argv[++i]
    else if (arg === '--work') opts.work = path.resolve(argv[++i])
    else if (arg === '--json') opts.json = path.resolve(argv[++i])
    else if (arg === '--diff-lines') opts.diffLines = Number(argv[++i])
    else {
      console.error(`Unknown option ${arg}. See the comment at the top of ${path.relative(process.cwd(), __filename)}.`)
      process.exit(2)
    }
  }
  if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(opts.package ?? '')) {
    console.error(`--package needs the name of a package, such as Buildings.Controls.OBC, not ${opts.package}.`)
    process.exit(2)
  }
  return opts
}

/** The directory of the library that contains `top`, from MODELICAPATH. */
function findLibrary (top) {
  const entries = (process.env.MODELICAPATH ?? '').split(path.delimiter).filter(Boolean).map((p) => path.resolve(p))
  const root = entries.find((dir) => fs.existsSync(path.join(dir, top, 'package.mo')))
  if (root === undefined) {
    console.error(`${top} is not in MODELICAPATH (${process.env.MODELICAPATH ?? 'not set'}). See CLAUDE.md.`)
    process.exit(2)
  }
  return root
}

/** A new or empty directory for the files of this run. Nothing that exists is deleted. */
function makeWorkDirectory (work) {
  if (work === null) return fs.mkdtempSync(path.join(os.tmpdir(), 'cdl-byte-identical-'))
  if (fs.existsSync(work) && fs.readdirSync(work).length > 0) {
    console.error(`${work} is not empty: give a new or empty directory with --work.`)
    process.exit(2)
  }
  fs.mkdirSync(work, { recursive: true })
  return work
}

function runApp (args, cwd) {
  const result = spawnSync(process.execPath, [APP, ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, FORCE_COLOR: '0' } })
  // eslint-disable-next-line no-control-regex
  const output = (result.stdout + result.stderr).replace(/\x1b\[[0-9;]*m/g, '')
  return { status: result.status, output }
}

/** The classes that the export rejects, with the reasons, from its messages. */
function readExportErrors (output) {
  const errors = new Map()
  const pattern = /Class (\S+) is not valid:\n([\s\S]*?)\n-{10,}/g
  for (const [, name, reason] of output.matchAll(pattern)) {
    if (!errors.has(name)) errors.set(name, [])
    for (const line of reason.split('\n').filter(Boolean)) {
      if (!errors.get(name).includes(line)) errors.get(name).push(line)
    }
  }
  return errors
}

/** The files of a directory and its subdirectories, relative to it, sorted. */
function listFiles (dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort()
}

/** The class files of a package of the library, without the Validation packages, as `A/B/C.mo`. */
function listLibraryClasses (libraryRoot, packagePath) {
  const dir = path.join(libraryRoot, packagePath)
  return listFiles(dir).filter((f) => f.endsWith('.mo') && !f.split(path.sep).includes('Validation'))
    .map((f) => path.join(packagePath, f))
}

function nameOf (file) {
  return file.replace(/\.(mo|jsonld)$/, '').replace(/[/\\]package$/, '').split(path.sep).join('.')
}

/** The first lines of a unified diff of two files. */
function shortDiff (expected, actual, maxLines) {
  const result = spawnSync('diff', ['-u', '--label', 'library', '--label', 'round trip', expected, actual], { encoding: 'utf8' })
  if (result.error === undefined && result.stdout) {
    const lines = result.stdout.split('\n')
    return lines.slice(0, maxLines).join('\n') + (lines.length > maxLines ? `\n... (${lines.length - maxLines} more lines)` : '')
  }
  // Without the program diff: the first line that differs
  const a = fs.readFileSync(expected, 'utf8').split('\n')
  const b = fs.readFileSync(actual, 'utf8').split('\n')
  const i = a.findIndex((line, k) => line !== b[k])
  const at = i === -1 ? a.length : i
  return `line ${at + 1}:\n- ${JSON.stringify(a[at])}\n+ ${JSON.stringify(b[at])}`
}

/**
 * The expected package.order: the one of the library without the names that
 * the translation doesn't have. A name that is neither a file nor a directory
 * of the library is a class or constant of package.mo, which is kept.
 */
function expectedPackageOrder (libraryDir, outputDir) {
  const original = fs.readFileSync(path.join(libraryDir, 'package.order'), 'utf8')
  const isStored = (name) => fs.existsSync(path.join(libraryDir, `${name}.mo`)) || fs.existsSync(path.join(libraryDir, name, 'package.mo'))
  const isWritten = (name) => fs.existsSync(path.join(outputDir, `${name}.mo`)) || fs.existsSync(path.join(outputDir, name, 'package.mo'))
  const names = original.split(/\r?\n/).map((n) => n.trim()).filter(Boolean)
  const kept = names.filter((name) => !isStored(name) || isWritten(name))
  if (kept.length === names.length) return { text: original, omitted: [] }
  return { text: kept.map((name) => `${name}\n`).join(''), omitted: names.filter((name) => !kept.includes(name)) }
}

function main () {
  const opts = parseArgs(process.argv.slice(2))
  const top = opts.package.split('.')[0]
  const libraryRoot = findLibrary(top)
  const packagePath = path.join(...opts.package.split('.'))
  if (!fs.existsSync(path.join(libraryRoot, packagePath, 'package.mo'))) {
    console.error(`${opts.package} is not a package stored in a directory of ${libraryRoot}.`)
    process.exit(2)
  }
  const work = makeWorkDirectory(opts.work)
  const cxfDir = path.join(work, 'cxf')
  const moDir = path.join(work, 'modelica')
  console.log(`Library:   ${path.join(libraryRoot, top)}`)
  console.log(`Package:   ${opts.package}`)
  console.log(`Directory: ${work}`)

  // 1. Export
  let start = Date.now()
  const exported = runApp(['-i', opts.package, '-o', 'cxf', '--exclude', '**.Validation', '-d', work], work)
  fs.writeFileSync(path.join(work, 'export.log'), exported.output)
  const exportErrors = readExportErrors(exported.output)
  const noLayout = [...exported.output.matchAll(/warn:\s+(\S+\.mo) (is not encoded in UTF-8|does not store exactly one class)/g)]
    .map(([, file, reason]) => ({ file: path.relative(libraryRoot, file), reason }))
  const cxfFiles = listFiles(cxfDir).filter((f) => f.endsWith('.jsonld'))
  console.log(`Export:    ${cxfFiles.length} CXF files, ${exportErrors.size} classes rejected, ${((Date.now() - start) / 1000).toFixed(0)} s (export.log)`)
  if (cxfFiles.length === 0) {
    console.error(`Nothing was exported:\n${exported.output.slice(-2000)}`)
    process.exit(1)
  }

  // 2. Translation. If a file can't be translated, app.js writes nothing, so the
  // files that the messages name are moved away, and the others translated again.
  start = Date.now()
  const failed = new Map()
  let translated
  for (;;) {
    translated = runApp(['-i', cxfDir, '-d', work], work)
    if (translated.status === 0) break
    const named = [...new Set([...translated.output.matchAll(/\((\/[^():]+\.jsonld)(?::\d+)?\)/g)].map(([, file]) => file))]
      .filter((file) => file.startsWith(cxfDir + path.sep) && fs.existsSync(file))
    if (named.length === 0) break
    for (const file of named) {
      const relative = path.relative(cxfDir, file)
      const lines = translated.output.split('\n').filter((line) => line.includes(file)).map((line) => line.replace(/^error:\s*/, '').trim())
      failed.set(relative, lines.length > 0 ? lines : ['(no message)'])
      const target = path.join(work, 'cxf-not-translated', relative)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.renameSync(file, target)
    }
  }
  fs.writeFileSync(path.join(work, 'translation.log'), translated.output)
  console.log(`Translate: status ${translated.status}, ${failed.size} CXF files that can't be translated, ${((Date.now() - start) / 1000).toFixed(1)} s (translation.log)`)

  // 3. Comparison
  const report = []
  const add = (entry) => report.push(entry)
  const compare = (relative, kind, expected = path.join(libraryRoot, relative), note) => {
    const actual = path.join(moDir, relative)
    const entry = { name: nameOf(relative), file: relative, kind }
    if (note !== undefined) entry.note = note
    if (!fs.existsSync(expected)) return add({ ...entry, status: 'differs', diff: 'The library has no such file.' })
    if (fs.readFileSync(expected).equals(fs.readFileSync(actual))) return add({ ...entry, status: 'identical' })
    add({ ...entry, status: 'differs', diff: shortDiff(expected, actual, opts.diffLines) })
  }
  const written = translated.status === 0 ? listFiles(moDir) : []
  const tmp = fs.mkdtempSync(path.join(work, 'expected-'))
  for (const relative of written) {
    const dir = path.dirname(relative)
    const isExportedPackage = fs.existsSync(path.join(cxfDir, dir, 'package.jsonld'))
    if (path.basename(relative) === 'package.mo') {
      if (isExportedPackage) compare(relative, 'package.mo')
    } else if (path.basename(relative) === 'package.order') {
      if (!isExportedPackage) continue
      if (!fs.existsSync(path.join(libraryRoot, relative))) {
        add({ name: nameOf(dir), file: relative, kind: 'package.order', status: 'differs', diff: 'The library has no such file.' })
        continue
      }
      const { text, omitted } = expectedPackageOrder(path.join(libraryRoot, dir), path.join(moDir, dir))
      const expected = path.join(tmp, relative)
      fs.mkdirSync(path.dirname(expected), { recursive: true })
      fs.writeFileSync(expected, text)
      compare(relative, 'package.order', expected, omitted.length > 0 ? `without ${omitted.join(', ')}` : undefined)
      report[report.length - 1].name = nameOf(dir)
    } else if (relative.endsWith('.mo')) {
      compare(relative, 'class')
    }
  }
  // The exported classes that aren't written, and the classes of the package that aren't exported
  const isWritten = (relative) => fs.existsSync(path.join(moDir, relative))
  for (const cxfFile of cxfFiles) {
    const relative = cxfFile.replace(/\.jsonld$/, '.mo')
    if (failed.has(cxfFile)) {
      add({ name: nameOf(cxfFile), file: relative, kind: 'class', status: 'translation failed', reason: failed.get(cxfFile) })
    } else if (translated.status !== 0) {
      add({ name: nameOf(cxfFile), file: relative, kind: 'class', status: 'translation failed', reason: ['app.js failed, see translation.log'] })
    } else if (!isWritten(relative)) {
      const classes = readClasses(path.join(cxfDir, cxfFile))
      const reason = classes.length === 0 ? 'empty CXF (a CDL connector)' : classes.every((c) => c.isElementary) ? 'elementary CDL block' : 'not written by the translator'
      add({ name: nameOf(cxfFile), file: relative, kind: 'class', status: classes.every((c) => c.isElementary) ? 'not translated' : 'translation failed', reason: [reason] })
    }
  }
  for (const relative of listLibraryClasses(libraryRoot, packagePath)) {
    const cxfFile = relative.replace(/\.mo$/, '.jsonld')
    if (cxfFiles.includes(cxfFile)) continue
    const name = nameOf(relative)
    add({ name, file: relative, kind: path.basename(relative) === 'package.mo' ? 'package.mo' : 'class', status: 'not exported', reason: exportErrors.get(name) ?? ['the export gives no reason'] })
  }
  fs.rmSync(tmp, { recursive: true })

  // 4. Report
  report.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const count = (status, kind) => report.filter((e) => e.status === status && (kind === undefined || e.kind === kind)).length
  const order = ['differs', 'translation failed', 'not exported', 'not translated', 'identical']
  for (const status of order) {
    const entries = report.filter((e) => e.status === status)
    if (entries.length === 0 || (status === 'identical' && !opts.verbose) || (status === 'not translated' && !opts.verbose)) continue
    console.log(`\n${status.toUpperCase()} (${entries.length})`)
    for (const e of entries) {
      const label = e.kind === 'class' ? e.name : `${e.name} (${e.kind})`
      console.log(`  ${label}${e.note ? `, ${e.note}` : ''}`)
      for (const line of e.reason ?? []) console.log(`      ${line}`)
      if (e.diff) console.log(e.diff.split('\n').map((line) => `      ${line}`).join('\n'))
    }
  }
  if (noLayout.length > 0) {
    console.log(`\nEXPORTED WITHOUT SOURCE LAYOUT (${noLayout.length})`)
    for (const { file, reason } of noLayout) console.log(`  ${file}: ${reason}`)
  }
  console.log('\nSummary')
  console.log(`  class files:   ${count('identical', 'class')} identical, ${count('differs', 'class')} differ`)
  console.log(`  package.mo:    ${count('identical', 'package.mo')} identical, ${count('differs', 'package.mo')} differ`)
  console.log(`  package.order: ${count('identical', 'package.order')} identical, ${count('differs', 'package.order')} differ`)
  console.log(`  not translated (elementary CDL blocks and connectors): ${count('not translated')}`)
  console.log(`  not exported: ${count('not exported')}`)
  console.log(`  translation failed: ${count('translation failed')}`)
  console.log(`  exported without source layout: ${noLayout.length}`)
  if (opts.json !== null) {
    fs.writeFileSync(opts.json, JSON.stringify({ package: opts.package, library: path.join(libraryRoot, top), date: new Date().toISOString(), noLayout, report }, null, 2) + '\n')
  }
  const ok = count('differs') === 0 && count('translation failed') === 0
  console.log(ok ? '\nCDL -> CXF -> CDL is byte-identical.' : '\nCDL -> CXF -> CDL is not byte-identical.')
  process.exit(ok ? 0 : 1)
}

main()
