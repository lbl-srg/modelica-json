'use strict'

const Promise = require('bluebird')
const fs = Promise.promisifyAll(require('fs'))
const os = require('os')
const fse = require('fs-extra')
const path = require('path')
const crypto = require('crypto')
const Ajv = require('ajv')

/**
 * Retrieves the MODELICAPATH environment variable and splits it into an array of paths.
 * The current directory is added as the first element, and all entries are resolved to absolute paths.
 *
 * @returns {string[]} An array of paths derived from the MODELICAPATH environment variable
 *     and the current working directory as the first element.
 */
function getMODELICAPATH () {
  const sep = process.platform === 'win32' ? ';' : ':'
  return ((process.env.MODELICAPATH)
    ? (process.cwd() + sep + process.env.MODELICAPATH).split(sep)
    : [process.cwd()]).filter(Boolean).map(p => path.resolve(p))
}

/**
 * Get the top-level class of the library of a Modelica file, and the root of the library,
 * that is the directory that contains this top-level class, as it would be listed in MODELICAPATH.
 *
 * These are derived from the directory of the file and its 'within' clause.
 * For instance, both '<root>/A/B/C.mo' and '<root>/A/B/C/package.mo' with 'within A.B;'
 * give the top-level class 'A' and the root '<root>'.
 * For 'package.mo', the directory is the package itself, so the 'within' clause
 * applies to its parent directory.
 * A file without 'within' clause, or with 'within ;', contains a top-level class:
 * '<root>/C.mo' and '<root>/C/package.mo' give the top-level class 'C' and the root '<root>'.
 *
 * @param moFile path of the Modelica file
 * @returns {{name: string, root: string}|null} name of the top-level class, and absolute
 *     path of the library root; null if the file does not exist, or if the 'within' clause
 *     does not match the names of the enclosing directories
 */
function getLibrary (moFile) {
  if (!fs.existsSync(moFile) || !fs.statSync(moFile).isFile()) {
    return null
  }
  const within = readWithin(moFile) ?? ''
  const fullPath = path.resolve(moFile)
  let dir = path.dirname(fullPath)
  let className = path.basename(fullPath, '.mo')
  if (path.basename(fullPath) === 'package.mo') {
    className = path.basename(dir)
    dir = path.dirname(dir)
  }
  const packages = within === '' ? [] : within.split('.')
  for (const name of packages.toReversed()) {
    if (path.basename(dir) !== name) {
      return null
    }
    dir = path.dirname(dir)
  }
  return { name: packages[0] ?? className, root: dir }
}

/**
 * Get the file that stores the top-level class of the library of a Modelica file.
 *
 * This follows the mapping of classes to the file system of the Modelica Language Specification 3.7,
 * in which a class is stored either as a directory that contains the file 'package.mo' (section
 * 13.4.1 "Directory Hierarchy Mapping"), or as a single file that contains the class and all the
 * classes within it (section 13.4.2 "Single File Mapping"). Both mappings are covered:
 * - A file without 'within' clause, or with 'within ;', stores a top-level class (section 13.4.3
 *   "The within Clause"): this is the file itself, whether it is the file 'package.mo' of the
 *   directory of the top-level class, or the single file in which the top-level class is stored.
 * - Any other file is stored in the directory of its enclosing class, whether it is the file
 *   'package.mo' of a sub-directory, or a single file in which a class is stored. The enclosing
 *   classes are then all stored as directories, and the 'within' clause gives their names, so the
 *   directory of the top-level class is found by walking up the directories that are named after
 *   them. The file 'package.mo' of this directory stores the top-level class. This directory is
 *   not necessarily named after the top-level class, as its name may be followed by the version
 *   of the class (section 18.11.3 "Versions in the File System"), so its name is not checked here.
 *
 * The classes that are defined within a file have no file of their own: they belong to the
 * library of the file that contains them.
 *
 * @param {string} moFile path of the Modelica file
 * @returns {string|null} absolute path of the file that stores the top-level class; null if the
 *     file does not exist, if its 'within' clause does not match the names of the enclosing
 *     directories, or if the directory of the top-level class does not contain 'package.mo'
 */
function getTopLevelClassFile (moFile) {
  if (!fs.existsSync(moFile) || !fs.statSync(moFile).isFile()) {
    return null
  }
  const within = readWithin(moFile) ?? ''
  const fullPath = path.resolve(moFile)
  if (within === '') {
    return fullPath
  }
  // Directory of the enclosing class: for 'package.mo', the directory of the file is the class itself.
  let dir = path.dirname(fullPath)
  if (path.basename(fullPath) === 'package.mo') {
    dir = path.dirname(dir)
  }
  for (const name of within.split('.').slice(1).toReversed()) {
    if (path.basename(dir) !== name) {
      return null
    }
    dir = path.dirname(dir)
  }
  const topLevelClassFile = path.join(dir, 'package.mo')
  return fs.existsSync(topLevelClassFile) ? topLevelClassFile : null
}

const libraryVersions = new Map()

/**
 * Get the version of the library of a Modelica file, that is the annotation `version` of its
 * top-level class, see section 18.11.1 "Version Numbering" of the Modelica Language Specification 3.7.
 *
 * @param {string} moFile path of the Modelica file
 * @returns {string|undefined} undefined if the library has no version
 */
function getLibraryVersion (moFile) {
  const file = getTopLevelClassFile(moFile)
  if (file === null) {
    return undefined
  }
  if (!libraryVersions.has(file)) {
    const content = fs.readFileSync(file, 'utf8')
    const code = blankLiteralsAndComments(content)
    // The annotation of the class is the last one, and the version is an entry of it, unlike
    // the versions of `uses(...)` and `conversion(...)`, which are in nested parentheses.
    const start = code.search(/\bannotation\s*\((?![\s\S]*\bannotation\s*\()/)
    let version
    let depth = 0
    for (let i = start < 0 ? code.length : start; i < code.length; i++) {
      if ('({'.includes(code[i])) {
        depth++
      } else if (')}'.includes(code[i])) {
        depth--
        if (depth === 0) break
      } else if (depth === 1 && /[(,\s]/.test(code[i - 1]) && /^version\s*=/.test(code.slice(i, i + 40))) {
        version = /^version\s*=\s*"([^"\\]*)"/.exec(content.slice(i))?.[1]
        break
      }
    }
    libraryVersions.set(file, version)
  }
  return libraryVersions.get(file)
}

/**
 * Get the name of the class stored by an entry of a directory, see sections 13.4.1
 * "Directory Hierarchy Mapping" and 13.4.2 "Single File Mapping" of the Modelica Language
 * Specification 3.7. This name may be followed by the version of the class, see section
 * 18.11.3 "Versions in the File System".
 *
 * @param {string} dir path of the directory
 * @param {string} entry name of the entry of the directory
 * @returns {string|null} the name of the entry without the extension '.mo' if it is a file
 *     with this extension, the name of the entry if it is a directory that contains 'package.mo',
 *     and null otherwise
 */
function getStoredClassName (dir, entry) {
  const entryPath = path.join(dir, entry)
  if (entry.endsWith('.mo') && fs.statSync(entryPath).isFile()) {
    return entry.slice(0, -'.mo'.length)
  }
  return fs.existsSync(path.join(entryPath, 'package.mo')) ? entry : null
}

/**
 * Lookup of classes by name, for a set of Modelica files.
 *
 * A class is looked up in the entries of MODELICAPATH, see 'getMODELICAPATH', unless it belongs
 * to the library of one of the Modelica files given to 'createLookup'. The root of this library
 * is derived from the 'within' clause of the file, see 'getLibrary', and the classes of the
 * library are then only looked up below this root, as some Modelica tools do when opening a file.
 * This root thus takes precedence over the entries of MODELICAPATH, see 'isLookedUpIn'.
 *
 * All class lookups are methods of this object, so that a class cannot be looked up without
 * stating for which files. The functions that are given Modelica files, such as 'parser.getJsons',
 * create the lookup of their files by default. To process the same files with several functions,
 * create the lookup once and pass it to each of them, as app.js does:
 *
 *   const lookup = ut.createLookup(moFiles)
 *   const jsons = pa.getJsons(moFiles, { directory: outDir, lookup })
 *   const compliant = cc.isCdlCompliant(moFiles, jsons, { lookup })
 *
 * The library roots and the entries of MODELICAPATH are read when the object is created and
 * do not change afterwards. What is stored to avoid repeated lookups, such as the resolved
 * type names and the library paths, is stored in the object, so nothing carries over from
 * one lookup object to another.
 */
class ClassLookup {
  /**
   * @param {string[]} [moFiles=[]] paths of the Modelica files. The files whose library root
   *     cannot be derived, see 'getLibrary', do not add any root.
   * @throws {Error} if two files belong to libraries with the same top-level class and different roots
   */
  constructor (moFiles = []) {
    // Entries of MODELICAPATH
    this.modelicaPath = Object.freeze(getMODELICAPATH())
    // Roots of the libraries of the Modelica files, by top-level class name
    this.roots = new Map()
    moFiles.forEach((moFile) => {
      const library = getLibrary(moFile)
      if (library === null) {
        return
      }
      const root = this.roots.get(library.name)
      if (root !== undefined && root !== library.root) {
        throw new Error(`The library ${library.name} of ${moFile} is located in ${library.root}, ` +
          `but another file of this library is located in ${root}: a library can only be loaded from one location.`)
      }
      this.roots.set(library.name, library.root)
    })
    // Directories in which classes are looked up: the entries of MODELICAPATH, followed by the library roots.
    // Use 'isLookedUpIn' to check in which of these directories a given class is looked up.
    this.lookupPath = Object.freeze(this.modelicaPath.concat(
      [...new Set(this.roots.values())].filter(root => !this.modelicaPath.includes(root))))
    // Fully qualified type names found by 'resolveTypeSpecifier', to avoid repeated file lookups
    this.typeNames = new Map()
    // Enumerations found by 'resolveEnumerationType', to avoid repeated file lookups
    this.enumerationTypes = new Map()
    // Library paths found by 'getLibraryPath', by library name, to avoid repeated searches
    this.libraryPaths = new Map()
    Object.freeze(this)
  }

  /**
   * Get the directory that contains a library, and the name of the library on disk,
   * which may be followed by its version, such as 'Buildings 5.0.1' for 'Buildings'.
   *
   * The library is searched in the directories in which its classes are looked up,
   * see 'isLookedUpIn'. Per section 18.11.3 "Versions in the File System" of the Modelica
   * Language Specification 3.7, the library 'lib' is stored as 'lib' or 'lib <version>',
   * with one space before the version, either as a directory that contains 'package.mo'
   * (section 13.4.1 "Directory Hierarchy Mapping") or as a file with the extension '.mo'
   * (section 13.4.2 "Single File Mapping"). Each path found is stored in the lookup.
   *
   * @param {string} lib name of the library
   * @returns {{nameOnDisk: string, path: string}|undefined} the name of the library on disk,
   *     without the extension '.mo', and the directory that contains it; undefined if the
   *     library is not found
   */
  getLibraryPath (lib) {
    if (!this.libraryPaths.has(lib)) {
      const isLibrary = name => name === lib || (name.startsWith(`${lib} `) && name.length > lib.length + 1)
      for (const p of this.lookupPath.filter(p => this.isLookedUpIn(p, lib))) {
        const nameOnDisk = fs.readdirSync(p).map(entry => getStoredClassName(p, entry)).find(name => name !== null && isLibrary(name))
        if (nameOnDisk !== undefined) {
          this.libraryPaths.set(lib, { nameOnDisk, path: p })
          break
        }
      }
    }
    return this.libraryPaths.get(lib)
  }

  /**
   * Check if a class is looked up in a directory of 'lookupPath'.
   *
   * A class whose top-level class is the one of a library of the Modelica files is only
   * looked up in the root of this library, which thus takes precedence over the
   * entries of MODELICAPATH, as when a Modelica tool opens a file.
   * Any other class is only looked up in the entries of MODELICAPATH.
   *
   * @param {string} dir directory of 'lookupPath'
   * @param {string} relPath path of the class file or directory relative to 'dir',
   *     such as 'A/B/C.mo' for class A.B.C
   * @returns {boolean} true if the class is looked up in 'dir'
   */
  isLookedUpIn (dir, relPath) {
    const topLevelName = relPath.split(/[\\/]/).find(Boolean)?.replace(/\.mo$/, '')
    return this.roots.has(topLevelName)
      ? this.roots.get(topLevelName) === dir
      : this.modelicaPath.includes(dir)
  }

  /**
   * Get input mo file array.
   *
   * 'files' is looked up as follows, and the first file or directory found is used.
   * - As a path, absolute or relative to the current directory.
   * - Unless it is absolute or starts with './' or '../', as a path relative to each
   *   entry of MODELICAPATH, such as 'Buildings/Controls/OBC/CDL', or relative to the
   *   library root of its top-level class, see 'isLookedUpIn'.
   *   If 'files' contains no path separator, it is a class name, such as
   *   'Buildings.Controls.OBC.CDL.Reals.Add' (optionally followed by '.mo'), and its dots
   *   are converted into path separators.
   * In each case, the '.mo' extension is appended if no file or directory is found without it.
   *
   * @param {string} files path of a Modelica file or package directory, or class name
   * @returns {string[]} array of the paths of the Modelica file, or of all Modelica files in the
   *     package directory and its sub-packages; empty array if 'files' is not found
   */
  getMoFiles (files) {
    const candidates = [files]
    if (!path.isAbsolute(files) && !/^\.\.?([\\/]|$)/.test(files)) {
      const relativePath = /[\\/]/.test(files)
        ? files
        : files.replace(/\.mo$/, '').replaceAll('.', path.sep)
      candidates.push(...this.lookupPath
        .filter(p => this.isLookedUpIn(p, relativePath))
        .map(p => path.join(p, relativePath)))
    }
    for (const candidate of candidates.flatMap(c => [c, c + '.mo'])) {
      if (!fs.existsSync(candidate)) continue
      const fullPath = path.resolve(candidate)
      if (fs.statSync(fullPath).isDirectory()) {
        return getFiles(fullPath).filter((obj) => obj.endsWith('.mo'))
      }
      if (fullPath.endsWith('.mo')) {
        return [fullPath]
      }
    }
    return []
  }

  /**
   * Get the full file paths of classes used in a Modelica file.
   *
   * @param {string[]} claLis names of the classes, as written in the file
   * @param {string} within 'within' clause of the file
   * @param {string} [sourceMoFile] path of the file, in the directories of which the classes
   *     that are not found otherwise are looked up
   * @returns {string[]} paths of the Modelica files of the classes that are found
   */
  searchPath (claLis, within, sourceMoFile) {
    const filePath = []
    for (let i = 0; i < claLis.length; i++) {
      const ithCla = claLis[i].replaceAll('.', path.sep)
      // const moFiles = getMoFiles(ithCla)
      // if (moFiles.length === 1 && moFiles[0] !== ithCla) {
      //   return moFiles
      // }
      const claRelPath = joinedPathes(ithCla.split(path.sep))
      const fulPat = searchFullPath(claRelPath.reverse(), this, within)
      if (fulPat) {
        filePath.push(fulPat)
      } else {
        // check if its in the same folders as original moFile
        if (sourceMoFile !== undefined && sourceMoFile !== null) {
          const folders = sourceMoFile.split('.mo')[0].split(path.sep)
          let j = folders.length - 1
          while (j > 0) {
            const possiblePath = path.join(folders.slice(0, j).join(path.sep), ithCla + '.mo')
            if (fs.existsSync(possiblePath)) {
              filePath.push(possiblePath)
            }
            j = j - 1
          }
        }
      }
    }
    return filePath
  }

  /**
   * Resolve a Modelica type specifier (as written in a component declaration)
   * to its fully-qualified name.
   *
   * Within a package a class may be referenced by a name relative to an
   * enclosing package: `Constant` for a sibling class, or
   * `CDL.Reals.Sources.Constant` from inside `Buildings.Controls.OBC.ASHRAE`,
   * where `CDL` is found in `Buildings.Controls.OBC`. Downstream consumers
   * (e.g. CXF, which builds a flat RDF graph keyed by fully-qualified IRIs)
   * need the qualified name so a component's type matches the class's own
   * identity. The name is the `within` scope of the class file that
   * `searchPath` finds, followed by the file name. `searchPath` may find the
   * file of an enclosing class instead, such as `Types.mo` for
   * `Types.Damper`: the name is only used if it ends with the type specifier,
   * and if the file name has the case of the class name. A class that is
   * not stored in a file of its own name (a `package.mo`, or a class in the
   * file of another class), and a name that is not found, are returned
   * unchanged.
   *
   * @param typeSpecifier type name as written in the declaration
   * @param within within scope of the declaring file
   * @param sourceMoFile absolute path of the declaring .mo file
   * @returns {string} fully-qualified name, or the original if unresolved
   */
  resolveTypeSpecifier (typeSpecifier, within, sourceMoFile) {
    if (typeSpecifier === undefined || typeSpecifier === null) {
      return typeSpecifier
    }
    const cacheKey = `${within}|${typeSpecifier}`
    if (this.typeNames.has(cacheKey)) {
      return this.typeNames.get(cacheKey)
    }
    let resolved = typeSpecifier
    const moFiles = this.searchPath([typeSpecifier], within, sourceMoFile)
    if (moFiles !== undefined && moFiles !== null && moFiles.length > 0 &&
        !moFiles[0].endsWith(`${path.sep}package.mo`)) {
      const classWithin = readWithin(moFiles[0])
      const fileName = path.basename(moFiles[0])
      if (classWithin !== null && classWithin.length > 0 &&
          // On a case-insensitive file system, the file may be found under a name of another case
          fs.readdirSync(path.dirname(moFiles[0])).includes(fileName)) {
        const name = `${classWithin}.${path.basename(fileName, '.mo')}`
        if (name === typeSpecifier || name.endsWith(`.${typeSpecifier}`)) {
          resolved = name
        }
      }
    }
    this.typeNames.set(cacheKey, resolved)
    return resolved
  }

  /**
   * Resolve the type specifier of a component declaration to the enumeration
   * class it names, if it names one.
   *
   * A declaration carries its type exactly as the source writes it, which may be
   * fully qualified (`Buildings.Controls.OBC.CDL.Types.SimpleController`),
   * partially qualified (`CDL.Types.SimpleController`) or relative to an
   * enclosing package (`Types.VentilationStandard`). A CXF node is keyed by the
   * fully-qualified name, so the declaration alone does not identify the type.
   * The class file located through `searchPath` answers both questions: whether
   * the type is an enumeration, and — via its own `within` clause — its qualified
   * name.
   *
   * `resolveTypeSpecifier` cannot be used here because it does not check that
   * the class is an enumeration, and returns an enumeration declared in the
   * file of a package unchanged.
   *
   * The located file may declare the enumeration as its own class, or as one of
   * several classes inside a package (`Types.mo`, `package.mo`), so the
   * enumeration is looked up by the last segment of the type specifier rather
   * than by the file name.
   *
   * @param typeSpecifier type name as written in the declaration
   * @param within within scope of the declaring file
   * @param sourceMoFile absolute path of the declaring .mo file
   * @returns {{name: string, within: string}|null} the enumeration's qualified
   *          name and within scope, or null if the type is not an enumeration or
   *          cannot be located
   */
  resolveEnumerationType (typeSpecifier, within, sourceMoFile) {
    if (typeSpecifier === undefined || typeSpecifier === null || typeSpecifier.length === 0) {
      return null
    }
    const cacheKey = `${within}|${typeSpecifier}`
    if (this.enumerationTypes.has(cacheKey)) {
      return this.enumerationTypes.get(cacheKey)
    }
    const resolved = firstEnumerationType(this.searchPath([typeSpecifier], within, sourceMoFile), typeSpecifier)
    this.enumerationTypes.set(cacheKey, resolved)
    return resolved
  }
}

/**
 * Create the lookup of classes for a set of Modelica files, see 'ClassLookup'.
 *
 * @param {string[]} [moFiles=[]] paths of the Modelica files. Without any file, the classes
 *     are only looked up in the entries of MODELICAPATH.
 * @returns {ClassLookup} the lookup
 * @throws {Error} if two files belong to libraries with the same top-level class and different roots
 */
function createLookup (moFiles = []) {
  return new ClassLookup(moFiles)
}

/**
 * Get the Modelica files of a path or of a class name that is looked up in the entries
 * of MODELICAPATH only, such as the input of app.js: see 'ClassLookup.getMoFiles'.
 * To look up a class of the library of a Modelica file, use the lookup of this file,
 * see 'createLookup'.
 *
 * @param {string} files path of a Modelica file or package directory, or class name
 * @returns {string[]} array of the paths of the Modelica files; empty array if 'files' is not found
 */
function getMoFiles (files) {
  return createLookup().getMoFiles(files)
}

/**
 * Create temp directory to host the simplified json output before adding svg contents
 *
 * @param outputFormat output format, 'json'
 */
function createTempDir (outputFormat) {
  let tmpDir
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), outputFormat))
  } catch (e) {
    console.error(`An error has occurred while creating the temp folder. Error: ${e}`)
  }
  return tmpDir
}

/**
 * Remove a directory
 *
 * @param directoryPath path of the folder to be removed
 */
function removeDir (directoryPath) {
  try {
    if (fs.existsSync(directoryPath)) {
      fs.readdirSync(directoryPath).forEach((file, index) => {
        const curPath = path.join(directoryPath, file)
        if (fs.lstatSync(curPath).isDirectory()) {
          // recurse
          removeDir(curPath)
        } else {
          // delete file
          fs.unlinkSync(curPath)
        }
      })
      fs.rmdirSync(directoryPath)
    }
  } catch (e) {
    console.error(`An error has occurred while removing the temp folder at ${directoryPath}. Please remove it manually. Error: ${e}`)
  }
}

/**
 * Get all files list in folder dir
 *
 * @param dir directory path
 * @param fileList already retrieved list of files
 */
function getFiles (dir, fileList) {
  fileList = fileList || []
  let files = []
  if (fs.existsSync(dir)) {
    files = fs.readdirSync(dir)
  }
  for (const i in files) {
    // if (!files.hasOwnProperty(i)) continue
    if (!Object.hasOwn(files, i)) continue
    const name = path.join(dir, files[i])
    if (fs.existsSync(name) && fs.statSync(name).isDirectory()) {
      getFiles(name, fileList)
    } else {
      fileList.push(name)
    }
  }
  return fileList
}

/**
 * Get the path of a Modelica file relative to the root of its library, derived from
 * its 'within' clause and its name, wherever the file is located.
 * For instance, 'A/B/C.mo' for 'C.mo' with 'within A.B;', 'A/B/C/package.mo' for
 * 'C/package.mo' with 'within A.B;', and 'C.mo' for 'C.mo' without 'within' clause.
 *
 * @param {string} moFile - The path of the Modelica file.
 * @returns {string} The relative path.
 */
function getClassPath (moFile) {
  const within = readWithin(moFile) ?? ''
  const packages = within === '' ? [] : within.split('.')
  const fullPath = path.resolve(moFile)
  if (path.basename(fullPath) === 'package.mo') {
    packages.push(path.basename(path.dirname(fullPath)))
  }
  return path.join(...packages, path.basename(fullPath))
}

/**
 * Computes the relative path of a given file path, which is used to store the output files.
 *
 * For an existing Modelica file, this is the path relative to the root of its library,
 * derived from its 'within' clause, see 'getClassPath'.
 * Otherwise, such as for a directory, this is the path relative to the Modelica paths.
 * Note that `getMODELICAPATH` prepends the environment variable MODELICAPATH with the current directory.
 * Complex example to solve, considering that MODELICAPATH contains "$(pwd)/modelica-buildings/Buildings":
 * ./
 * └── modelica-buildings/Buildings
 * getRelativePath("$(pwd)/modelica-buildings/Buildings") must return 'Buildings', not 'modelica-buildings/Buildings'
 *
 * @param {string} filePath - The absolute path of the file.
 * @returns {string} The relative path if the file is a Modelica file or is within any
 *     of the Modelica paths, otherwise the original file path.
 */
function getRelativePath (filePath) {
  if (filePath.endsWith('.mo') && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    return getClassPath(filePath)
  }
  const candidates = []
  for (const p of getMODELICAPATH()) {
    const rel = path.relative(p, filePath)
    if (!rel.startsWith('..')) {
      candidates.push(rel)
    }
  }
  // The shortest path is the best candidate, see complex example above.
  return candidates.toSorted((a, b) => a.length - b.length)[0] ?? filePath
}

/**
 * Get the output file path
 *
 * @param inputFile full path of the modelica file
 * @param outputFormat output format
 * @param dir directory that stores the output
 */
function getOutputFile (inputFile, outputFormat, dir) {
  // get the modelica file path from the Json output, it is relative path
  const relPat = getRelativePath(inputFile)
  let outFile
  if (outputFormat === 'json' || outputFormat === 'raw-json' || outputFormat === 'objects') {
    outFile = relPat.replace(/\.mo$/, '.json')
  } else if (outputFormat === 'html') {
    outFile = relPat.replace(/\.mo$/, '.html')
  } else if (outputFormat === 'docx') {
    outFile = relPat.replace(/\.mo$/, '.docx')
  } else if (outputFormat === 'cxf') {
    outFile = relPat.replace(/\.mo$/, '.jsonld')
  }
  return path.join(dir, outputFormat, outFile)
}

/**
 * Read the `within` clause of a Modelica file.
 *
 * The file is scanned as text, without being parsed. As the `within` clause can only be
 * preceded by white space and comments, a `within` clause inside a comment, or after
 * the first class definition, is ignored.
 *
 * @param moFile path to the .mo file
 * @returns {string|null} the name of the enclosing package, '' for `within ;`,
 *     or null if the file has no `within` clause or cannot be read
 */
function readWithin (moFile) {
  let content
  try {
    content = fs.readFileSync(moFile, 'utf-8')
  } catch (e) {
    return null
  }
  // Skip the byte order mark, white space and comments.
  const header = content.match(/^\uFEFF?(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/)[0]
  const match = content.slice(header.length).match(/^within(?:\s+([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*))?\s*;/)
  if (match === null) {
    return null
  }
  return match[1]?.replace(/\s+/g, '') ?? ''
}

/**
 * Blank out string literals and comments, preserving offsets and line breaks.
 *
 * A Modelica class carries its documentation in `info="<html>…</html>"`
 * strings, and reference material quotes declaration syntax verbatim — e.g.
 * `ModelicaReference/package.mo` contains `type E = enumeration(...)` inside an
 * info string. Matching a declaration against raw source would treat that as
 * real.
 *
 * @param content Modelica source
 * @returns {string} the source with literals and comments replaced by spaces
 */
function blankLiteralsAndComments (content) {
  return content.replace(/"(?:[^"\\]|\\[\s\S])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    match => match.replace(/[^\n]/g, ' '))
}

/**
 * Check whether Modelica source declares `className` as an enumeration type.
 *
 * @param content Modelica source, with literals and comments already blanked
 * @param className name of the class to look for
 * @returns {boolean} true if it declares `type <className> = enumeration(`
 */
function isEnumerationDeclaration (content, className) {
  if (!/^[A-Za-z_]\w*$/.test(className)) {
    return false
  }
  return new RegExp(`(^|\\n)\\s*type\\s+${className}\\s*=\\s*enumeration\\s*\\(`).test(content)
}

/**
 * First file in `moFiles` that declares the enumeration `typeSpecifier` names,
 * as its qualified name and within scope.
 *
 * A candidate is accepted only if it declares an enumeration of the right name
 * *and* the qualified name rebuilt from it ends with the specifier as written.
 * The rebuild assumes the enumeration sits directly in the class the file
 * declares, which does not hold for a monolithic package.mo holding nested
 * packages: `Modelica.Media.Interfaces.Choices.ReferenceEnthalpy` resolves to
 * `Modelica/Media/package.mo` and would come back as the wrong name
 * `Modelica.Media.ReferenceEnthalpy`. Rejecting those keeps a wrong IRI out of
 * the output, and lets the caller try a different lookup instead.
 *
 * @param moFiles candidate .mo paths, best first
 * @param typeSpecifier type name as written in the declaration
 * @returns {{name: string, within: string}|null}
 */
function firstEnumerationType (moFiles, typeSpecifier) {
  if (moFiles === undefined || moFiles === null) {
    return null
  }
  const enumerationName = typeSpecifier.split('.').slice(-1)[0]
  for (let i = 0; i < moFiles.length; i++) {
    const moFile = moFiles[i]
    const classWithin = readWithin(moFile)
    if (classWithin === null || classWithin.length === 0) {
      continue
    }
    let content = null
    try {
      content = blankLiteralsAndComments(fs.readFileSync(moFile, 'utf-8'))
    } catch (e) {
      continue
    }
    if (!isEnumerationDeclaration(content, enumerationName)) {
      continue
    }
    // The class the file itself declares: its name for a single-class file,
    // the enclosing directory for a package.mo.
    const fileClass = path.basename(moFile) === 'package.mo'
      ? path.basename(path.dirname(moFile))
      : path.basename(moFile, '.mo')
    const name = fileClass === enumerationName
      ? `${classWithin}.${enumerationName}`
      : `${classWithin}.${fileClass}.${enumerationName}`
    if (name === typeSpecifier || name.endsWith(`.${typeSpecifier}`)) {
      return { name, within: name.slice(0, name.lastIndexOf('.')) }
    }
  }
  return null
}

// Get array of potential paths
function joinedPathes (eleArr) {
  const pathes = []
  const joinedPat = []
  const pathSep = path.sep
  for (let i = 0; i < eleArr.length; i++) {
    pathes.push(eleArr[i])
    joinedPat.push(pathes.join(pathSep))
  }
  return joinedPat
}

// Search the full path
function searchFullPath (claRelPath, lookup, within) {
  const withEle = within ? within.split('.') : null
  let fullPath = pathSearch(claRelPath, lookup, withEle, false)
  if (!fullPath) {
    fullPath = pathSearch(claRelPath, lookup, withEle, true)
  }
  return fullPath
}

/**
 * Search full path of the modelica file that contains the instantiated class,
 * it could be in the package.mo file
 *
 * @param claRelPath potential paths formulated by the instantiated class path
 * @param {ClassLookup} lookup lookup of classes, see 'createLookup'
 * @param withEle array of the potential paths formulated by the within elements
 * @param checkPackage flag to check if should check package.mo file
 */
function pathSearch (claRelPath, lookup, withEle, checkPackage) {
  const MODELICAPATH = lookup.lookupPath
  let fullPath
  // Whether a candidate is looked up in a directory only depends on its top-level class:
  // the first 'within' element, except for the last entry of 'joinWithinPath', which has no
  // 'within' prefix, and for which this is the first component of the class name.
  // Check it once per directory and prefix, rather than for each candidate path, as this is costly.
  const withinTopLevel = withEle ? withEle[0] : undefined
  const classTopLevel = claRelPath.length > 0 ? claRelPath[0].split(/[\\/]/)[0] : undefined
  for (let i = 0; i < MODELICAPATH.length; i++) {
    const moPath = MODELICAPATH[i]
    const tempPathes = withEle ? joinWithinPath(moPath, withEle) : [moPath]
    const lookedUpWithWithin = withEle ? lookup.isLookedUpIn(moPath, withinTopLevel) : false
    const lookedUpWithoutWithin = classTopLevel !== undefined && lookup.isLookedUpIn(moPath, classTopLevel)
    let tempPath
    for (let j = 0; j < tempPathes.length; j++) {
      const hasWithinPrefix = withEle && j < tempPathes.length - 1
      if (!(hasWithinPrefix ? lookedUpWithWithin : lookedUpWithoutWithin)) {
        continue
      }
      for (let k = 0; k < claRelPath.length; k++) {
        const relPath = !checkPackage ? (claRelPath[k] + '.mo') : claRelPath[k]
        tempPath = path.join(tempPathes[j], relPath)
        if (!checkPackage) {
          if (fse.existsSync(tempPath)) {
            // check if the class has corresponed modelica file,
            // or if it is a subclass of class which has the corresponded modelica file.
            // except the package.mo file. For example, a class C might be subclass which
            // is defined in the A.B.package.mo file, but when instantiating class C, it will be A.B.C
            fullPath = tempPath
            break
          }
        } else {
          if (fse.existsSync(tempPath) && (tempPath !== process.cwd()) && (tempPath !== '.')) {
            // the instantiated class is subclass in the package.mo
            fullPath = path.join(tempPath, 'package.mo')
            break
          }
        }
      }
      if (fullPath) { break }
    }
    if (fullPath) { break }
  }
  return fullPath
}

// Find all possible pathes with within path
function joinWithinPath (moPath, withEle) {
  if (!withEle) {
    return [moPath]
  }
  const joiPat = ['']
  const withPathes = joinedPathes(withEle)
  Array.prototype.push.apply(joiPat, withPathes)
  const withMoPath = []
  joiPat.forEach(function (ele) {
    withMoPath.push(path.join(moPath, ele))
  })
  return withMoPath.reverse()
}

/**
 * Write a file atomically: the file is written to a temporary file, which is then renamed to the target.
 * A process that reads the target at the same time gets the previous content or the new one, and
 * never a partially written file.
 * - The temporary file is in the directory of the target, as a file cannot be renamed across file systems.
 * - Its name is unique, so that several processes can write the same target, and it does not end
 *   with the extension of the target, so that it is not taken for an output file.
 *
 * @param {string} target - The path of the file to write. Its directory must exist.
 * @param {function(string): void} write - The function that writes the file at the path it is given.
 */
function writeAtomic (target, write) {
  const suffix = `${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  const tempFile = path.join(path.dirname(target), `.${path.basename(target)}.${suffix}`)
  try {
    write(tempFile)
    fs.renameSync(tempFile, target)
  } catch (err) {
    fs.rmSync(tempFile, { force: true })
    throw err
  }
}

// Write content to file, see 'writeAtomic'. The directory of the file is created if it doesn't exist.
function writeFile (fileName, content) {
  fs.mkdirSync(path.dirname(fileName), { recursive: true })
  writeAtomic(fileName, tempFile => fs.writeFileSync(tempFile, content))
}

// Check if an object is empty
function isEmptyObject (obj) {
  if (obj) {
    return JSON.stringify(obj) === '{}'
  } else {
    return true
  }
}

// Copy contents in one folder to another. Each file is written atomically, see 'writeAtomic'.
function copyFolderSync (from, to) {
  fs.mkdirSync(to, { recursive: true })
  fs.readdirSync(from).forEach(element => {
    if (fs.lstatSync(path.join(from, element)).isFile()) {
      writeAtomic(path.join(to, element), tempFile => fs.copyFileSync(path.join(from, element), tempFile))
    } else {
      copyFolderSync(path.join(from, element), path.join(to, element))
    }
  })
}

/**
 * Read the JSON representation of a modelica file, if it is up to date.
 * The file is read once: the checksum that is checked is the one of the returned content,
 * even if another process writes the file at the same time.
 * @param {string} outputFile - The path to the output file.
 * @param {string} checksum - The checksum value to compare with the stored checksum.
 * @param {string} moFile - The path to the modelica file.
 * @returns {Object|undefined} - The content of the outputFile, undefined if the modelica file needs
 *     to be parsed: the outputFile does not exist, or its stored checksum does not match the provided checksum.
 * @throws if the outputFile cannot be read or is not valid JSON: this is not a reason to parse the modelica file
 */
function readJsonIfCurrent (outputFile, checksum, moFile) {
  if (!fs.existsSync(outputFile)) {
    return undefined
  }
  let jsonOutput
  try {
    jsonOutput = JSON.parse(fs.readFileSync(outputFile, 'utf8'))
  } catch (err) {
    console.log('Error parsing json file: ', err)
    throw err
  }
  const checksumInJson = jsonOutput.checksum
  if (checksumInJson && checksumInJson === checksum) {
    return jsonOutput
  }
  if (checksumInJson !== checksum) {
    console.log('There is change in: "' + moFile + '", regenerating the json output.')
  }
  if (!checksumInJson) {
    console.log('No checksum in json file: "' + outputFile + '", the checksum will be added now.')
  }
  return undefined
}

/**
 * Checks if the modelica file needs to be parsed, see 'readJsonIfCurrent'.
 * @param {string} outputFile - The path to the output file.
 * @param {string} checksum - The checksum value to compare with the stored checksum.
 * @param {string} moFile - The path to the modelica file.
 * @returns {boolean} - Returns true if the modelica file needs to be parsed, otherwise false.
 */
function checkIfParse (outputFile, checksum, moFile) {
  return readJsonIfCurrent(outputFile, checksum, moFile) === undefined
}

// Get the checksum of the Modelica file
function getMoChecksum (file) {
  if (fs.existsSync(file)) {
    const input = fs.readFileSync(file)
    const hash = crypto.createHash('md5')
    hash.update(input)
    return hash.digest('hex')
  } else {
    return 0
  }
}

// ajv instance reused across calls, only for formatting error messages.
const ajvErrorFormatter = new Ajv({ allErrors: true, schemaId: '$id', strict: false })

// Cache of compiled ajv validators, keyed by schema file path, so that
// repeated calls to jsonSchemaValidation (e.g. once per output json file)
// do not re-parse and re-compile the same schema every time.
const compiledSchemaValidators = new Map()

/**
 * Get the validation function of a schema, which is compiled once.
 *
 * @param {string} userSchema path of the schema, which must be self-contained
 * @returns {Function} validation function of ajv
 * @throws {Error} if the schema cannot be read or compiled
 */
function getCompiledSchemaValidator (userSchema) {
  let validate = compiledSchemaValidators.get(userSchema)
  if (!validate) {
    const ajv = new Ajv({ allErrors: true, schemaId: '$id', strict: false })
    const schema = JSON.parse(fs.readFileSync(userSchema, 'utf8'))
    validate = ajv.compile(schema)
    compiledSchemaValidators.set(userSchema, validate)
  }
  return validate
}

/**
 * Validate a JSON representation against a schema.
 *
 * @param {Object} json simplified JSON representation of a Modelica file
 * @param {string} userSchema path of the schema
 * @returns {string|null} text of the errors, or null if the JSON representation is valid
 */
function getSchemaErrors (json, userSchema) {
  const validate = getCompiledSchemaValidator(userSchema)
  // Validate the content of the JSON file: the properties that are undefined are not written to it.
  const content = JSON.parse(JSON.stringify(json))
  return validate(content) ? null : ajvErrorFormatter.errorsText(validate.errors)
}

/**
 * Find all files recursively in specific folder with specific extension, e.g:
 * findFilesInDir('./project/src', '.html') ==> ['./project/src/a.html','./project/src/build/index.html']
 * @param startPath    Path relative to this file or other file which requires this files
 * @param filter       Extension name, e.g: '.html'
 * @return             Result files with path string in an array
 */
function findFilesInDir (startPath, filter) {
  let results = []
  if (!fs.existsSync(startPath)) {
    console.log('no dir ', startPath)
    return
  }
  const files = fs.readdirSync(startPath)
  for (let i = 0; i < files.length; i++) {
    const filename = path.join(startPath, files[i])
    const stat = fs.lstatSync(filename)
    if (stat.isDirectory()) {
      results = results.concat(findFilesInDir(filename, filter)) // recurse
    } else if (filename.indexOf(filter) >= 0) {
      results.push(filename)
    }
  }
  return results
}

/**
 * Returns an array containing unique objects from the input array.
 * - Preserves order of objects.
 * - *But* uses JSON.stringify to compare objects, so objects with same properties
 *   but different order will be considered different.
 *
 * @param {Array} array - The input array.
 * @returns {Array} - An array containing unique objects from the input array.
 */
function getUniqueObjectsFromArray (array) {
  const uniqueArray = []
  const seen = new Set()
  array.forEach(function (item) {
    const key = JSON.stringify(item)
    if (!seen.has(key)) {
      seen.add(key)
      uniqueArray.push(item)
    }
  })
  return uniqueArray
}

/**
 * Get the full name of the class stored in a Modelica file, derived from its
 * 'within' clause and its name, without parsing the file.
 * For instance, 'A.B.C' for 'C.mo' or 'C/package.mo' with 'within A.B;'.
 *
 * @param {string} moFile path of the Modelica file
 * @returns {string} full class name
 */
function getClassName (moFile) {
  return getClassPath(moFile).replace(/([\\/]package)?\.mo$/, '').split(/[\\/]/).join('.')
}

/**
 * Get the full name of the class stored in a simplified JSON representation.
 *
 * @param {Object} json simplified JSON representation of a Modelica file
 * @returns {string} full class name
 */
function getClassNameFromJson (json) {
  const specifier = json.stored_class_definitions[0].class_specifier
  const identifier = (specifier.long_class_specifier ?? specifier.short_class_specifier).identifier
  return json.within ? `${json.within}.${identifier}` : identifier
}

/**
 * Check if a class is a CDL elementary block.
 * This is the definition used for the check of CDL compliance. The classes of
 * the 'CDL' package are elementary blocks, except for validation models.
 *
 * @param {string} className full class name
 * @returns {boolean} true if the class is an elementary block
 */
function isCdlElementaryClass (className) {
  return className.startsWith('Buildings.Controls.OBC.CDL.') &&
    !`${className}.`.includes('.Validation.')
}

/**
 * Check if a class is an extension block, that is annotated with
 * '__cdl(extensionBlock=true)' (see section 7.13 of the CDL specification).
 *
 * @param {Object} json simplified JSON representation of a Modelica file
 * @returns {boolean} true if the class is an extension block
 */
function isExtensionBlock (json) {
  return hasExtensionBlockAnnotation(json.stored_class_definitions[0].class_specifier
    .long_class_specifier?.composition?.annotation)
}

/**
 * Check if an annotation contains '__cdl(extensionBlock=true)'.
 *
 * @param {Array|string|undefined} annotation annotation of a class or of an instance
 * @returns {boolean} true if the annotation contains '__cdl(extensionBlock=true)'
 */
function hasExtensionBlockAnnotation (annotation) {
  const getModification = (list, name) => (Array.isArray(list) ? list : [])
    .map(obj => obj.element_modification_or_replaceable?.element_modification)
    .find(obj => obj?.name === name)?.modification
  const cdl = getModification(annotation, '__cdl')
  return getModification(cdl?.class_modification, 'extensionBlock')?.expression?.simple_expression === 'true'
}

/**
 * Get a function that checks if a class is excluded by class name patterns.
 *
 * In a pattern, '*' matches within one component of the class name, '**' matches across
 * components, and '|' separates alternatives, at the top level or in parentheses.
 * A pattern must match the whole name of a class, and a pattern that
 * matches a package also excludes all the classes in this package.
 *
 * @param {string[]} patterns class name patterns
 * @returns {function(string): boolean} function that returns true if a class name is excluded
 * @throws {Error} if a pattern is invalid
 */
function getExcludeFilter (patterns = []) {
  const expressions = patterns.map((pattern) => {
    const invalid = new Error(`Invalid class name pattern: '${pattern}'.`)
    if (!/^[\w.*|()]+$/.test(pattern)) {
      throw invalid
    }
    const source = pattern.replaceAll('.', '\\.').replace(/\*\*?/g, m => m === '**' ? '.*' : '[^.]*')
    try {
      return new RegExp(`^(?:${source})(?:\\..*)?$`)
    } catch (e) {
      throw invalid
    }
  })
  return className => expressions.some(expression => expression.test(className))
}

/**
 * check if name (could be a.b.c or a/b/c.mo) is an elementary block in CDL.
 * Currently it is elementary block if file is in:
 * Buildings.Controls.OBC.CDL.Sources or Buildings.Controls.OBC.CDL
 * @param {string} filePath
 * @param {boolean} singleFile
 * @returns {boolean} - true if it is an elementary block, false otherwise
 */
function checkIfCdlElementaryBlockOrPackage (filePath, singleFile = false) {
  if (filePath === undefined || filePath === null || filePath.length === 0) {
    return false
  }
  let isElementaryBlockOrPackage = false

  let name = filePath
  if (name.endsWith('.mo')) {
    name = name.split('.mo')[0]
  }
  let namePath = null
  name = name.toUpperCase()
  if (name.includes(path.sep)) {
    namePath = name
  } else {
    namePath = name.replaceAll('.', path.sep)
  }
  const nameTokens = namePath.split(path.sep)

  if (singleFile && nameTokens[nameTokens.length - 1] === 'CONSTANTS' && nameTokens[nameTokens.length - 2] === 'CDL') {
    return true
  } else {
    if ((singleFile && nameTokens.length < 3) || (!singleFile && nameTokens.length < 2)) {
      return false
    }
  }

  let blockName = null
  let blockName2 = null
  let blockName3 = null
  let blockName4 = null
  let blockName5 = null
  let blockName6 = null
  let blockName7 = null

  const cdlPackages = ['CONVERSIONS', 'DISCRETE', 'INTEGERS', 'INTERFACES', 'LOGICAL', 'PSYCHROMETRICS', 'REALS', 'ROUTING', 'TYPES', 'UTILITIES']
  const cdlPackagesWithSources = ['INTEGERS', 'LOGICAL', 'REALS']
  if (!singleFile && nameTokens.length === 2) {
    blockName = nameTokens.slice(-1)[0]
    blockName2 = nameTokens.slice(-2, -1)[0]
    if (blockName2 === 'CDL' && cdlPackages.includes(blockName2)) {
      isElementaryBlockOrPackage = true
    } else {
      return false
    }
  }
  if (nameTokens.length >= 3) {
    if (nameTokens.length === 3) {
      blockName = nameTokens.slice(-1)[0]
      blockName2 = nameTokens.slice(-2, -1)[0]
      blockName3 = nameTokens.slice(-3, -2)[0]
      if ((singleFile && blockName3 === 'CDL' && cdlPackages.includes(blockName2)) ||
        (!singleFile && blockName3 === 'OBC' && blockName2 === 'CDL' && cdlPackages.includes(blockName))) {
        isElementaryBlockOrPackage = true
      } else if ((cdlPackagesWithSources.includes(blockName3) && blockName2 === 'SOURCES') ||
        (!singleFile && blockName3 === 'CDL' && cdlPackagesWithSources.includes(blockName2) && blockName === 'SOURCES')) {
        isElementaryBlockOrPackage = true
      } else {
        return false
      }
    }
    if (nameTokens.length === 4) {
      blockName = nameTokens.slice(-1)[0]
      blockName2 = nameTokens.slice(-2, -1)[0]
      blockName3 = nameTokens.slice(-3, -2)[0]
      blockName4 = nameTokens.slice(-4, -3)[0]
      if ((singleFile && blockName4 === 'OBC' && blockName3 === 'CDL' && cdlPackages.includes(blockName2)) ||
        (!singleFile && blockName4 === 'CONTROLS' && blockName3 === 'OBC' && blockName2 === 'CDL' && cdlPackages.includes(blockName))) {
        isElementaryBlockOrPackage = true
      } else if ((singleFile && blockName4 === 'CDL' && cdlPackagesWithSources.includes(blockName3) && blockName2 === 'SOURCES') ||
        (!singleFile && blockName4 === 'OBC' && blockName3 === 'CDL' && cdlPackagesWithSources.includes(blockName2) && blockName === 'SOURCES')) {
        isElementaryBlockOrPackage = true
      } else {
        return false
      }
    }
    if (nameTokens.length === 5) {
      blockName = nameTokens.slice(-1)[0]
      blockName2 = nameTokens.slice(-2, -1)[0]
      blockName3 = nameTokens.slice(-3, -2)[0]
      blockName4 = nameTokens.slice(-4, -3)[0]
      blockName5 = nameTokens.slice(-5, -4)[0]
      if ((singleFile && blockName5 === 'CONTROLS' && blockName4 === 'OBC' && blockName3 === 'CDL' && cdlPackages.includes(blockName2)) ||
        (!singleFile && blockName5.includes('BUILDINGS') && blockName4 === 'CONTROLS' && blockName3 === 'OBC' && blockName2 === 'CDL' && cdlPackages.includes(blockName))) {
        isElementaryBlockOrPackage = true
      } else if ((singleFile && blockName5 === 'OBC' && blockName4 === 'CDL' && cdlPackagesWithSources.includes(blockName3) && blockName2 === 'SOURCES') ||
        (!singleFile && blockName5 === 'CONTROLS' && blockName4 === 'OBC' && blockName3 === 'CDL' && cdlPackagesWithSources.includes(blockName2) && blockName === 'SOURCES')) {
        isElementaryBlockOrPackage = true
      } else {
        return false
      }
    }
    if (nameTokens.length === 6) {
      blockName = nameTokens.slice(-1)[0]
      blockName2 = nameTokens.slice(-2, -1)[0]
      blockName3 = nameTokens.slice(-3, -2)[0]
      blockName4 = nameTokens.slice(-4, -3)[0]
      blockName5 = nameTokens.slice(-5, -4)[0]
      blockName6 = nameTokens.slice(-6, -5)[0]
      if ((singleFile && blockName6.includes('BUILDINGS') && blockName5 === 'CONTROLS' && blockName4 === 'OBC' && blockName3 === 'CDL' && cdlPackages.includes(blockName2)) ||
        (!singleFile && blockName5.includes('BUILDINGS') && blockName4 === 'CONTROLS' && blockName3 === 'OBC' && blockName2 === 'CDL' && cdlPackages.includes(blockName))) {
        isElementaryBlockOrPackage = true
      } else if ((singleFile && blockName6 === 'CONTROLS' && blockName5 === 'OBC' && blockName4 === 'CDL' && cdlPackagesWithSources.includes(blockName3) && blockName2 === 'SOURCES') ||
        (!singleFile && blockName6.includes('BUILDINGS') && blockName5 === 'CONTROLS' && blockName4 === 'OBC' && blockName3 === 'CDL' && cdlPackagesWithSources.includes(blockName2) && blockName === 'SOURCES')) {
        isElementaryBlockOrPackage = true
      } else {
        return false
      }
    }
    if (nameTokens.length >= 7) {
      blockName = nameTokens.slice(-1)[0]
      blockName2 = nameTokens.slice(-2, -1)[0]
      blockName3 = nameTokens.slice(-3, -2)[0]
      blockName4 = nameTokens.slice(-4, -3)[0]
      blockName5 = nameTokens.slice(-5, -4)[0]
      blockName6 = nameTokens.slice(-6, -5)[0]
      blockName7 = nameTokens.slice(-7, -6)[0]
      if ((singleFile && blockName6.includes('BUILDINGS') && blockName5 === 'CONTROLS' && blockName4 === 'OBC' && blockName3 === 'CDL' && cdlPackages.includes(blockName2)) ||
        (!singleFile && blockName5.includes('BUILDINGS') && blockName4 === 'CONTROLS' && blockName3 === 'OBC' && blockName2 === 'CDL' && cdlPackages.includes(blockName))) {
        isElementaryBlockOrPackage = true
      } else if ((singleFile && blockName7.includes('BUILDINGS') && blockName6 === 'CONTROLS' && blockName5 === 'OBC' && blockName4 === 'CDL' && cdlPackagesWithSources.includes(blockName3) && blockName2 === 'SOURCES') ||
        (!singleFile && blockName6.includes('BUILDINGS') && blockName5 === 'CONTROLS' && blockName4 === 'OBC' && blockName3 === 'CDL' && cdlPackagesWithSources.includes(blockName2) && blockName === 'SOURCES')) {
        isElementaryBlockOrPackage = true
      } else {
        return false
      }
    }
  }
  return isElementaryBlockOrPackage
}

/**
 * Get the content in package.order file
 * @param {String} moFile The path to the Modelica file pacakge.mo
 * @returns {Array} - An array of the class names in the package
 */
function getPackageOrder (moFile) {
  const sysSep = path.sep
  const pathSections = moFile.split(sysSep)
  const length = pathSections.length
  if (pathSections[length - 1] === 'package.mo') {
    pathSections[length - 1] = 'package.order'
    // package.order file path
    const orderPath = pathSections.join(sysSep)
    if (fs.existsSync(orderPath)) {
      const classNames = fs.readFileSync(orderPath, 'utf-8').split(/\r?\n/)
      const names = classNames.filter(name => name.trim().length !== 0)
      return names
    }
  }
}

module.exports.getMODELICAPATH = getMODELICAPATH
module.exports.getLibrary = getLibrary
module.exports.getTopLevelClassFile = getTopLevelClassFile
module.exports.getLibraryVersion = getLibraryVersion
module.exports.getClassPath = getClassPath
module.exports.createLookup = createLookup
module.exports.getMoFiles = getMoFiles
module.exports.getOutputFile = getOutputFile
module.exports.getUniqueObjectsFromArray = getUniqueObjectsFromArray
module.exports.createTempDir = createTempDir
module.exports.removeDir = removeDir
module.exports.readWithin = readWithin
module.exports.writeFile = writeFile
module.exports.isEmptyObject = isEmptyObject
module.exports.copyFolderSync = copyFolderSync
module.exports.getRelativePath = getRelativePath
module.exports.getMoChecksum = getMoChecksum
module.exports.checkIfParse = checkIfParse
module.exports.readJsonIfCurrent = readJsonIfCurrent
module.exports.getSchemaErrors = getSchemaErrors
module.exports.getCompiledSchemaValidator = getCompiledSchemaValidator
module.exports.getClassName = getClassName
module.exports.getClassNameFromJson = getClassNameFromJson
module.exports.isCdlElementaryClass = isCdlElementaryClass
module.exports.isExtensionBlock = isExtensionBlock
module.exports.hasExtensionBlockAnnotation = hasExtensionBlockAnnotation
module.exports.getExcludeFilter = getExcludeFilter
module.exports.findFilesInDir = findFilesInDir
module.exports.joinWithinPath = joinWithinPath
module.exports.checkIfCdlElementaryBlockOrPackage = checkIfCdlElementaryBlockOrPackage
module.exports.getPackageOrder = getPackageOrder
