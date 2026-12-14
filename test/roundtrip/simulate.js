#!/usr/bin/env node
'use strict'
/**
 * Round trip by simulation ("Level C"): do the control sequences still
 * compute the same after CDL -> CXF -> CDL?
 *
 * For a package of sequences (by default all of G36), this script
 *
 *  1. exports each sequence to CXF with app.js, and translates the CXF back to
 *     CDL with lib/cxfToModelica.js;
 *  2. writes the translated sequences into a package `RoundTrip` that mirrors
 *     the package tree, so `Buildings.A.B` becomes `RoundTrip.A.B`;
 *  3. copies each validation model of the package into `RoundTrip`, with the
 *     sequences it instantiates replaced by their round-tripped versions;
 *  4. simulates the original and the copied validation model with
 *     OpenModelica, run from its Docker image, and compares every variable
 *     of the two results.
 *
 * Without --deep, a round-tripped sequence still instantiates the original
 * sub-sequences, so a failure points at the sequence that the validation
 * model instantiates. With --deep, the sub-sequences are round-tripped too.
 *
 * OpenModelica is not a dependency of this package: this script is not run by
 * `npm test`, and needs Docker only when it is run. See README.md here.
 *
 * Usage (MODELICAPATH must hold Buildings and the Modelica Standard Library):
 *
 *   node test/roundtrip/simulate.js [--package Buildings.Controls.OBC.ASHRAE.G36]
 *     [--filter REGEX] [--jobs 3] [--work DIR] [--image IMAGE] [--deep]
 *     [--tol 1e-6] [--force] [--dry]
 *
 * --dry writes the RoundTrip package and stops, without simulating.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const glob = require('glob')
// CXF_TRANSLATOR selects another translator, for example a copy with a
// planted bug, to check that the comparison finds it.
const { cxfToModelica } = require(process.env.CXF_TRANSLATOR
  ? path.resolve(process.env.CXF_TRANSLATOR)
  : '../../lib/cxfToModelica.js')

const REPO = path.join(__dirname, '..', '..')
const DEFAULT_IMAGE = 'openmodelica/openmodelica:v1.27.1-minimal'
const ROUND_TRIP = 'RoundTrip'
/**
 * Options of omc's simulate(). The start and stop time, and the tolerance,
 * are those of the experiment annotation of the validation model.
 * -emit_protected also writes the protected variables, so that the inside of
 * each sequence is compared, not only its outputs.
 */
const SIMULATE_OPTIONS = 'outputFormat="csv", fileNamePrefix="result", simflags="-emit_protected"'
const CXF_CORE = path.join(REPO, 'test', 'reference', 'cxf-core', 'CXF-Core.jsonld')

function parseArgs (argv) {
  const opts = {
    package: 'Buildings.Controls.OBC.ASHRAE.G36',
    filter: null,
    jobs: 3,
    work: path.join(os.tmpdir(), 'cdl-roundtrip-simulation'),
    image: DEFAULT_IMAGE,
    deep: false,
    dry: false,
    // The round trips of G36 differ by at most 6e-11 (the solver), and a 1%
    // error in a parameter can show as 1e-4, so the tolerance is in between.
    tol: 1e-6,
    force: false,
    timeout: 1800
  }
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '')
    if (key === 'deep' || key === 'force' || key === 'dry') {
      opts[key] = true
    } else if (key in opts) {
      const value = argv[++i]
      opts[key] = ['jobs', 'tol', 'timeout'].includes(key) ? Number(value) : value
    } else {
      throw new Error(`Unknown option ${argv[i]}`)
    }
  }
  opts.work = path.resolve(opts.work)
  if (opts.filter) opts.filter = new RegExp(opts.filter)
  return opts
}

/** The version annotation of a library file, ignoring the versions in `uses(...)`. */
function libraryVersion (file) {
  const text = fs.readFileSync(file, 'utf8')
  const re = /([(,\s])version\s*=\s*"([^"]*)"/g
  let match
  while ((match = re.exec(text)) !== null) {
    if (match[1] !== '(') return match[2]
  }
  return null
}

/**
 * The libraries of MODELICAPATH, and the directory that holds `topPackage`.
 * Each library is mounted in the container as `<name> <version>`, so that
 * omc can load it by version, as with `loadModel(Modelica, {"4.0.0"})`. omc
 * finds a library directory named only `<name>`, as in a clone of its
 * repository, but does not load it by version.
 */
function libraryDirs (topPackage) {
  const dirs = (process.env.MODELICAPATH || '').split(path.delimiter).filter(Boolean).map((d) => path.resolve(d))
  const home = dirs.find((d) => fs.existsSync(path.join(d, topPackage, 'package.mo')))
  if (!home) throw new Error(`MODELICAPATH has no ${topPackage}/package.mo`)
  const mounts = []
  const seen = new Set()
  for (const dir of dirs) {
    for (const entry of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, entry)
      const isPackage = fs.statSync(full).isDirectory() && fs.existsSync(path.join(full, 'package.mo'))
      const isFile = entry.endsWith('.mo') && fs.statSync(full).isFile()
      if (!isPackage && !isFile) continue
      const name = entry.replace(/\.mo$/, '').split(' ')[0]
      if (seen.has(name)) continue
      seen.add(name)
      const version = libraryVersion(isPackage ? path.join(full, 'package.mo') : full)
      const target = version ? `${name} ${version}` : name
      mounts.push({ name, source: full, target: isFile ? target + '.mo' : target, version })
    }
  }
  return { dirs, home, mounts }
}

/** Runs a command, and resolves with its exit code and output. */
function run (command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, options)
    let output = ''
    child.stdout.on('data', (d) => { output += d })
    child.stderr.on('data', (d) => { output += d })
    let timer
    if (options.timeoutSeconds) {
      timer = setTimeout(() => { child.kill('SIGKILL'); output += '\nKilled: timeout' }, options.timeoutSeconds * 1000)
    }
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output }) })
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: -1, output: output + err.message }) })
  })
}

/** Runs `worker` on each item, at most `jobs` at a time. */
async function pool (items, jobs, worker) {
  const results = new Array(items.length)
  let next = 0
  async function lane () {
    while (next < items.length) {
      const i = next++
      results[i] = await worker(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, lane))
  return results
}

const toRoundTrip = (name) => name.replace(/^[^.]+\./, `${ROUND_TRIP}.`)

/** Replaces each name of `names` (a Map from name to new name) in `text`. */
function replaceNames (text, names) {
  return text.replace(/(\/\/)?\b[A-Za-z_]\w*(\.[A-Za-z_]\w*)+/g, (match, url) => {
    if (url) return match
    return names.has(match) ? names.get(match) : match
  })
}

/**
 * Makes the relative class names of a class in package `within` fully
 * qualified, as Modelica looks them up: `CDL.Reals.Add` in
 * `Buildings.Controls.OBC.ASHRAE.G36` is `Buildings.Controls.OBC.CDL.Reals.Add`,
 * found in the innermost enclosing package that has `CDL`. CXF keeps a
 * relative name as written (`@type ex:CDL.Reals.Add`), which resolves only
 * where the class is, and RoundTrip moves the class.
 */
function resolveRelativeNames (text, within, home) {
  const scopes = within.split('.').map((_, i, parts) => parts.slice(0, parts.length - i).join('.'))
  return text.replace(/(\/\/|\.)?\b([A-Z]\w*)((?:\.[A-Za-z_]\w*)+)/g, (match, before, first, rest) => {
    if (before) return match
    for (const scope of scopes) {
      const base = path.join(home, ...scope.split('.'), first)
      if (fs.existsSync(path.join(base, 'package.mo')) || fs.existsSync(base + '.mo')) {
        return `${scope}.${first}${rest}`
      }
    }
    return match
  })
}

/** Qualified class name of a .mo file below the directory of the top package. */
function qualifiedName (file, home) {
  return path.relative(home, file).replace(/\.mo$/, '').split(path.sep).join('.')
}

/** Step 1 and 2: the round-tripped sequences, as files below <work>/RoundTrip. */
async function roundTripSequences (opts, home) {
  const root = path.join(home, ...opts.package.split('.'))
  const files = glob.sync('**/*.mo', { cwd: root, absolute: true })
    .filter((f) => !f.split(path.sep).includes('Validation') && path.basename(f) !== 'package.mo')
    .sort()
  const exportDir = path.join(opts.work, 'export')
  fs.rmSync(exportDir, { recursive: true, force: true })
  console.log(`Exporting ${files.length} classes of ${opts.package} to CXF`)
  // Each export has its own directory: app.js also writes the JSON of the
  // classes that a class uses, and reads it back, so exports that share a
  // directory can read each other's partly written files.
  const exported = await pool(files, os.cpus().length, async (file) => {
    const name = qualifiedName(file, home)
    const dir = path.join(exportDir, name)
    fs.mkdirSync(dir, { recursive: true })
    const { code, output } = await run(process.execPath, [path.join(REPO, 'app.js'), '-f', file, '-o', 'cxf', '-d', dir],
      { cwd: opts.work, env: process.env })
    return { name, file, code, output, cxfFile: path.join(dir, 'cxf', ...name.split('.')) + '.jsonld' }
  })
  // The CXF of the elementary blocks, and of the exported sequences, give the
  // translator the types of the parameters that a sequence sets in its components.
  const library = [JSON.parse(fs.readFileSync(CXF_CORE, 'utf8'))]
  for (const e of exported) {
    if (e.code === 0 && fs.existsSync(e.cxfFile)) library.push(JSON.parse(fs.readFileSync(e.cxfFile, 'utf8')))
  }
  const sequences = exported.map(({ name, file, code, output, cxfFile }) => {
    const result = { name, file }
    if (code !== 0 || !fs.existsSync(cxfFile)) {
      result.error = 'CXF export failed: ' + (output.match(/Error: .*/) || [output.trim().split('\n').pop()])[0]
      return result
    }
    try {
      result.text = cxfToModelica(JSON.parse(fs.readFileSync(cxfFile, 'utf8')), {
        library,
        // With the source layout, the original text would be simulated, and not what the S231 data says.
        sourceLayout: false,
        onWarning: () => {}
      })
    } catch (err) {
      result.error = 'Translation failed: ' + err.message
      return result
    }
    result.kind = result.text.split('\n')[1].split(' ')[0]
    return result
  })
  // Only blocks are replaced. A type, such as an enumeration, stays the
  // original, so that the validation models can still use its values.
  for (const s of sequences) s.isBlock = s.kind === 'block' || (s.error && /^\s*block\s/m.test(fs.readFileSync(s.file, 'utf8')))
  return sequences
}

/**
 * Writes the package RoundTrip: the round-tripped blocks of `sequences` that
 * have no error, and the validation models that use them (step 3).
 */
function writeRoundTrip (opts, home, sequences) {
  const rtDir = path.join(opts.work, ROUND_TRIP)
  fs.rmSync(rtDir, { recursive: true, force: true })
  const blocks = sequences.filter((s) => s.isBlock && !s.error)
  const names = new Map(blocks.map((s) => [s.name, toRoundTrip(s.name)]))
  for (const s of blocks) {
    const within = s.name.slice(0, s.name.lastIndexOf('.'))
    let text = resolveRelativeNames(s.text, within, home)
      .replace(/^within [^;]*;/, `within ${toRoundTrip(within)};`)
    if (opts.deep) text = replaceNames(text, names)
    writeClass(rtDir, toRoundTrip(s.name), text)
  }
  const failed = new Map(sequences.filter((s) => s.isBlock && s.error).map((s) => [s.name, s.error]))
  return { names, models: validationModels(opts, home, names, failed) }
}

/** Writes the class `name` (RoundTrip.A.B) to <rtDir>/A/B.mo, with a package.mo in each directory. */
function writeClass (rtDir, name, text) {
  const parts = name.split('.')
  let dir = path.dirname(rtDir)
  for (let i = 0; i < parts.length - 1; i++) {
    dir = path.join(dir, parts[i])
    const pkg = path.join(dir, 'package.mo')
    if (!fs.existsSync(pkg)) {
      fs.mkdirSync(dir, { recursive: true })
      const within = parts.slice(0, i).join('.')
      fs.writeFileSync(pkg, (within ? `within ${within};\n` : '') + `package ${parts[i]}\nend ${parts[i]};\n`)
    }
  }
  fs.writeFileSync(path.join(dir, parts[parts.length - 1] + '.mo'), text)
}

/**
 * Step 3: the validation models that instantiate a sequence. A model that
 * uses a sequence that failed (in `failed`, from name to error) is not
 * written, and has that error.
 */
function validationModels (opts, home, names, failed) {
  const root = path.join(home, ...opts.package.split('.'))
  const models = []
  for (const file of glob.sync('**/Validation/**/*.mo', { cwd: root, absolute: true }).sort()) {
    if (path.basename(file) === 'package.mo') continue
    const text = fs.readFileSync(file, 'utf8')
    if (!/^\s*model\s/m.test(text) || !/experiment\s*\(/.test(text)) continue
    const name = qualifiedName(file, home)
    if (opts.filter && !opts.filter.test(name)) continue
    const used = [...new Set((text.match(/\b[A-Za-z_]\w*(\.[A-Za-z_]\w*)+/g) || []).filter((n) => names.has(n) || failed.has(n)))]
    if (used.length === 0) continue
    const broken = used.filter((n) => failed.has(n))
    if (broken.length > 0) {
      models.push({ name, roundTrip: toRoundTrip(name), sequences: used, error: broken.map((n) => `${n}: ${failed.get(n)}`).join('; ') })
      continue
    }
    const copy = replaceNames(resolveRelativeNames(text, name.slice(0, name.lastIndexOf('.')), home), names)
      .replace(/^within ([^;]*);/m, (m, w) => `within ${toRoundTrip(w)};`)
    writeClass(path.join(opts.work, ROUND_TRIP), toRoundTrip(name), copy)
    models.push({ name, roundTrip: toRoundTrip(name), sequences: used, source: text })
  }
  return models
}

/**
 * Runs the omc script `script` in the directory `dir` (below <work>), in a
 * container, after loading the Modelica Standard Library, Buildings and, if
 * `withRoundTrip`, the package RoundTrip. Writes run.mos and log.txt to `dir`.
 */
async function omc (opts, libs, dir, script, withRoundTrip) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const version = (name) => (libs.mounts.find((m) => m.name === name) || {}).version
  const loads = [
    `loadModel(Modelica, {"${version('Modelica')}"}); getErrorString();`,
    `loadModel(Buildings, {"${version('Buildings')}"}); getErrorString();`
  ]
  if (withRoundTrip) loads.push(`loadFile("/work/${ROUND_TRIP}/package.mo"); getErrorString();`)
  fs.writeFileSync(path.join(dir, 'run.mos'), loads.join('\n') + '\n' + script)
  const docker = process.env.DOCKER || 'docker'
  const result = await run(docker, ['run', '--rm',
    '--user', `${process.getuid()}:${process.getgid()}`,
    '-e', 'HOME=/tmp',
    '-e', 'OPENMODELICALIBRARY=/modelica',
    ...libs.mounts.map((m) => ['-v', `${m.source}:/modelica/${m.target}:ro`]).flat(),
    '-v', `${opts.work}:/work`,
    '-w', '/work/' + path.relative(opts.work, dir).split(path.sep).join('/'),
    opts.image, 'omc', 'run.mos'], { timeoutSeconds: opts.timeout })
  fs.writeFileSync(path.join(dir, 'log.txt'), result.output)
  return result
}

/**
 * The classes of RoundTrip that omc cannot parse, as a Map from class name
 * to error. One such file would keep omc from loading all of RoundTrip.
 */
async function parseErrors (opts, libs) {
  const { output } = await omc(opts, libs, path.join(opts.work, 'check'), '', true)
  const errors = new Map()
  const re = new RegExp(`\\[/work/${ROUND_TRIP}/([^:\\]]+)\\.mo:[^\\]]*\\] (Error: [^\\n]*)`, 'g')
  let match
  while ((match = re.exec(output)) !== null) {
    const name = [ROUND_TRIP, ...match[1].split('/')].join('.').replace(/\.package$/, '')
    if (!errors.has(name)) errors.set(name, match[2])
  }
  return errors
}

/** Step 4: simulates `model` in <work>/sim/<kind>/<model>, and returns the result file or an error. */
async function simulate (opts, libs, model, kind, cacheKey) {
  const dir = path.join(opts.work, 'sim', kind, model)
  const csv = path.join(dir, 'result_res.csv')
  const keyFile = path.join(dir, 'key')
  if (!opts.force && cacheKey && fs.existsSync(csv) && fs.existsSync(keyFile) &&
    fs.readFileSync(keyFile, 'utf8') === cacheKey) {
    return { csv, cached: true }
  }
  const script = `res := simulate(${model}, ${SIMULATE_OPTIONS}); getErrorString();\n` +
    'res.messages;\n'
  const { code, output } = await omc(opts, libs, dir, script, kind === 'roundtrip')
  if (code !== 0 || !fs.existsSync(csv) || !/simulation finished successfully/i.test(output)) {
    return { error: summarizeLog(output), log: path.join(dir, 'log.txt') }
  }
  if (cacheKey) fs.writeFileSync(keyFile, cacheKey)
  return { csv }
}

/** The first error message of an omc log. */
function summarizeLog (output) {
  const lines = output.split('\n')
  const i = lines.findIndex((l) => /Error:|error:|LOG_ASSERT|assert|Killed: timeout|failed/i.test(l))
  return (i < 0 ? lines.slice(-3) : lines.slice(i, i + 3)).join(' ').replace(/\s+/g, ' ').trim().slice(0, 400)
}

/** Reads an OpenModelica CSV result into { names, columns }. */
function readCsv (file) {
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
  // The names are quoted, and may contain commas, as in "x[1,2]".
  const names = [...lines[0].matchAll(/"((?:[^"]|"")*)"|([^,]+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2].trim()))
  const columns = names.map(() => [])
  for (let r = 1; r < lines.length; r++) {
    const cells = lines[r].split(',')
    for (let c = 0; c < names.length; c++) columns[c].push(Number(cells[c]))
  }
  return { names, columns }
}

/** Value of (times, values) at time t, by linear interpolation, using the last point at an event. */
function interpolate (times, values, t, hint) {
  let i = hint.i
  while (i < times.length - 1 && times[i + 1] <= t) i++
  hint.i = i
  if (times[i] === t || i === times.length - 1) return values[i]
  const w = (t - times[i]) / (times[i + 1] - times[i])
  return values[i] + w * (values[i + 1] - values[i])
}

/**
 * Compares two results. The error of a variable is its largest difference,
 * divided by the largest magnitude of the original (at least 1e-6). Points
 * at an event, where the time repeats, are skipped, since a variable has
 * two values there. Variables whose name starts with `$`, such as
 * `$whenCondition12`, are made by OpenModelica, and numbered in the order of
 * the equations, so they are not compared.
 */
function compareResults (originalCsv, roundTripCsv, tol) {
  const a = readCsv(originalCsv)
  const b = readCsv(roundTripCsv)
  const bIndex = new Map(b.names.map((n, i) => [n, i]))
  const aSet = new Set(a.names)
  const isModelVariable = (n) => !n.startsWith('$')
  const onlyOriginal = a.names.filter((n) => isModelVariable(n) && !bIndex.has(n))
  const onlyRoundTrip = b.names.filter((n) => isModelVariable(n) && !aSet.has(n))
  const ta = a.columns[0]
  const tb = b.columns[bIndex.get('time')]
  const events = new Set()
  for (const t of [ta, tb]) for (let i = 1; i < t.length; i++) if (t[i] === t[i - 1]) events.add(t[i])
  const differing = []
  let compared = 0
  const largest = { name: null, error: 0, time: null }
  for (let c = 1; c < a.names.length; c++) {
    const name = a.names[c]
    if (!isModelVariable(name) || !bIndex.has(name)) continue
    compared++
    const va = a.columns[c]
    const vb = b.columns[bIndex.get(name)]
    const scale = Math.max(1e-6, ...va.map(Math.abs).filter(Number.isFinite))
    let worst = 0
    let worstTime = null
    const hint = { i: 0 }
    for (let i = 0; i < ta.length; i++) {
      if (events.has(ta[i])) continue
      const d = Math.abs(va[i] - interpolate(tb, vb, ta[i], hint)) / scale
      if (!(d <= worst)) { worst = Number.isNaN(d) ? Infinity : d; worstTime = ta[i] }
    }
    if (worst > tol) differing.push({ name, error: worst, time: worstTime })
    if (worst > largest.error) Object.assign(largest, { name, error: worst, time: worstTime })
  }
  differing.sort((x, y) => y.error - x.error)
  return { compared, largest, differing, onlyOriginal, onlyRoundTrip }
}

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex')

async function main () {
  const opts = parseArgs(process.argv.slice(2))
  fs.mkdirSync(opts.work, { recursive: true })
  const libs = libraryDirs(opts.package.split('.')[0])
  const sequences = await roundTripSequences(opts, libs.home)
  let { names, models } = writeRoundTrip(opts, libs.home, sequences)
  const modelErrors = new Map()
  if (!opts.dry) {
    // A sequence that doesn't parse is a failure of the translator. Its
    // validation models fail without being simulated.
    for (let errors = await parseErrors(opts, libs); errors.size > 0; errors = await parseErrors(opts, libs)) {
      for (const [name, error] of errors) {
        const sequence = sequences.find((s) => toRoundTrip(s.name) === name)
        if (sequence) {
          sequence.error = 'The round trip does not parse: ' + error
        } else if (models.some((m) => m.roundTrip === name)) {
          modelErrors.set(name, 'The copied validation model does not parse: ' + error)
        } else {
          throw new Error(`${name} does not parse: ${error}`)
        }
      }
      ({ names, models } = writeRoundTrip(opts, libs.home, sequences))
      for (const m of models) {
        if (modelErrors.has(m.roundTrip)) {
          m.error = modelErrors.get(m.roundTrip)
          fs.rmSync(path.join(opts.work, ...m.roundTrip.split('.')) + '.mo')
        }
      }
    }
  }
  const failedSequences = sequences.filter((s) => s.error)
  console.log(`${names.size} blocks round-tripped, ${failedSequences.length} classes failed`)
  for (const s of failedSequences) console.log(`  ${s.name}: ${s.error}`)

  if (opts.dry) {
    console.log(`${models.length} validation models written to ${path.join(opts.work, ROUND_TRIP)}`)
    return
  }
  console.log(`Simulating ${models.length} validation models, original and round trip, with ${opts.image}`)
  // The round trips are always simulated again; only the originals are kept.
  fs.rmSync(path.join(opts.work, 'sim', 'roundtrip'), { recursive: true, force: true })
  const cacheBase = [opts.image, SIMULATE_OPTIONS, libs.mounts.map((m) => m.target).join(':')].join('\n')
  let done = 0
  const results = await pool(models, opts.jobs, async (m) => {
    if (m.error) {
      done++
      console.log(`[${done}/${models.length}] ${'roundtrip-fails'.padEnd(15)} ${m.name}\n      ${m.error}`)
      return { model: m.name, sequences: m.sequences, status: 'roundtrip-fails', error: m.error }
    }
    const original = await simulate(opts, libs, m.name, 'original', hash(cacheBase + '\n' + m.source))
    const roundTrip = await simulate(opts, libs, m.roundTrip, 'roundtrip')
    const result = { model: m.name, sequences: m.sequences }
    if (original.error) {
      result.status = 'original-fails'
      result.error = original.error
    } else if (roundTrip.error) {
      result.status = 'roundtrip-fails'
      result.error = roundTrip.error
      result.log = roundTrip.log
    } else {
      const cmp = compareResults(original.csv, roundTrip.csv, opts.tol)
      Object.assign(result, cmp)
      result.status = cmp.differing.length > 0 || cmp.onlyOriginal.length > 0 || cmp.onlyRoundTrip.length > 0
        ? 'differs'
        : 'same'
    }
    done++
    console.log(`[${done}/${models.length}] ${result.status.padEnd(15)} ${m.name}` +
      (result.largest ? ` (${result.compared} variables, largest deviation ${result.largest.error.toExponential(1)})` : '') +
      (result.error ? `\n      ${result.error}` : '') +
      (result.differing && result.differing.length > 0
        ? `\n      ${result.differing.length} variables differ, worst ${result.differing[0].name} by ${result.differing[0].error.toExponential(2)} at t=${result.differing[0].time}`
        : '') +
      (result.onlyOriginal && result.onlyOriginal.length > 0 ? `\n      only in the original: ${result.onlyOriginal.slice(0, 5).join(', ')}` : '') +
      (result.onlyRoundTrip && result.onlyRoundTrip.length > 0 ? `\n      only in the round trip: ${result.onlyRoundTrip.slice(0, 5).join(', ')}` : ''))
    return result
  })

  const counts = {}
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1
  const report = {
    date: new Date().toISOString(),
    options: { ...opts, filter: opts.filter && opts.filter.source },
    counts,
    failedSequences: failedSequences.map(({ name, error }) => ({ name, error })),
    results
  }
  const reportFile = path.join(opts.work, opts.deep ? 'report-deep.json' : 'report.json')
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2))
  console.log('\n' + Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', '))
  console.log(`Report: ${reportFile}`)
  process.exitCode = (counts.differs || 0) + (counts['roundtrip-fails'] || 0) > 0 ? 1 : 0
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exitCode = 2 })
}

module.exports = { compareResults, readCsv, replaceNames }
