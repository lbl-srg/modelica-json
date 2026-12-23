'use strict'

const as = require('assert')
const mo = require('mocha')
const path = require('path')
const ut = require('../lib/util.js')
const fs = require('fs')
const os = require('os')

const env = Object.assign({}, process.env)

mo.describe('util', function () {
  // These tests mutate process.env.MODELICAPATH; restore it after each test.
  // Scoped to this describe (not a root hook) so it does not reset the
  // environment for other test files in the suite.
  mo.afterEach(() => {
    process.env = Object.assign({}, env)
  })

  mo.describe('testing getMODELICAPATH()', function () {
    mo.it('must contain current directory and modelica-buildings', function () {
      const modelicapaths = ut.getMODELICAPATH()
      const m2jDir = __dirname.split(path.sep + 'test')[0]
      let found = false
      modelicapaths.forEach(moPath => {
        fs.readdirSync(moPath).forEach(file => {
          if (file.includes('Buildings')) {
            found = true
          }
        })
      })
      as.ok(ut.getMODELICAPATH().includes(m2jDir), 'MODELICAPATH must contain modelica-json directory')
      as.ok(found, 'MODELICAPATH must contain Buildings library directory')
    })
  })
  mo.describe('test getMoFiles()', function () {
    mo.it('testing with package', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      const moFiles = ut.getMoFiles('FromModelica')
      const expectedFilesInTestFolder = [
        'ArrayElementConnections.mo',
        'Block1.mo',
        'BlockInputOutput.mo',
        'BlockWithArray1.mo',
        'BlockWithArray2.mo',
        'BlockWithBlock1.mo',
        'CdlConstructs.mo',
        'ConditionalBlock.mo',
        'ConditionalBlockWithCompoundGuard.mo',
        'ConditionalBlockWithDefaultValue.mo',
        'CoolingCoil.mo',
        'CustomPWithLimiter.mo',
        'CustomPWithLimiterExtensionBlock.mo',
        'CustomPWithLimiterNoDescription.mo',
        'DynamicTextColor.mo',
        'EmptyEquation.mo',
        'Enable.mo',
        'Enumeration1.mo',
        'ExtendsClause_1.mo',
        'ExtendsClause_2.mo',
        'ExtendsClause_3.mo',
        'ExtendsClause_4.mo',
        'ExtendsClause_5.mo',
        'GainOutputsTwo.mo',
        'IndexedArrayConnections.mo',
        'MisplacedInfoWithComponent.mo',
        'MisplacedInfoWithEquation.mo',
        'MisplacedInfoWithParameter.mo',
        'MyController.mo',
        'MyControllerWithExportAnnotation1.mo',
        'MyControllerWithPropagate.mo',
        'MyControllerWithSemantics.mo',
        'NoClassComment.mo',
        'Parameter1.mo',
        'Parameter1WithVendorAnnotation.mo',
        'Parameter2.mo',
        'Parameter3.mo',
        'ParameterWithAttributes.mo',
        'ParameterWithDefaultName.mo',
        'ParameterWithEnumeration.mo',
        'ParameterWithInfo.mo',
        'ParameterWithInvalidUnits.mo',
        'ParameterWithValidUnits.mo',
        'ParameterWithVendorAnnotationInInfo.mo',
        'PointList.mo',
        'RedeclaredBlock.mo',
        'RemovableInputs.mo',
        'ReplaceableBlock.mo',
        'ReplaceableCDL.mo',
        'StringParameters.mo',
        'SubController.mo',
        'SubControllerWithSemantics.mo',
        'TestEvaluation_1.mo',
        'TestEvaluation_2.mo',
        'TestEvaluation_3.mo',
        'TestEvaluation_4.mo',
        'VariableModification.mo',
        'WithCDLElementary.mo',
        'package.mo'
      ]
      // Each file must be found once, even if the package is also found below the current directory
      as.deepEqual(moFiles.map(moFile => path.basename(moFile)).sort(), expectedFilesInTestFolder.toSorted())
    })
    mo.it('testing with a bare class name that is not a top-level class', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      as.deepEqual(ut.getMoFiles('Enable.mo'), [])
    })
    mo.it('testing with single file, packages with "."', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      const moFiles = ut.getMoFiles('FromModelica.Enable.mo')
      const expectedResult = [path.join(__dirname, 'FromModelica', 'Enable.mo')]
      as.deepEqual(moFiles, expectedResult)
    })
    mo.it('testing with single file, packages with path.sep', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      const moFiles = ut.getMoFiles(path.join('FromModelica', 'Enable.mo'))
      const expectedResult = [path.join(__dirname, 'FromModelica', 'Enable.mo')]
      as.deepEqual(moFiles, expectedResult)
    })
    mo.it('testing with a bare class name that is not a top-level class, without ending with .mo', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      as.deepEqual(ut.getMoFiles('Enable'), [])
    })
    mo.it('testing with single file, with package name without ending with .mo', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      const moFiles = ut.getMoFiles('FromModelica.Enable')
      const expectedResult = [path.join(__dirname, 'FromModelica', 'Enable.mo')]
      as.deepEqual(moFiles, expectedResult)
    })
    mo.it('testing with a class that does not exist', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      as.deepEqual(ut.getMoFiles('FromModelica.NoSuchClass'), [])
    })
    mo.it('testing with a relative path starting with ../', function () {
      const moFiles = ut.getMoFiles(path.join('..', path.basename(process.cwd()), 'test', 'FromModelica', 'Enable.mo'))
      const expectedResult = [path.join(__dirname, 'FromModelica', 'Enable.mo')]
      as.deepEqual(moFiles, expectedResult)
    })
    mo.it('testing that a relative path starting with ./ is not looked up in MODELICAPATH', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      as.deepEqual(ut.getMoFiles('.' + path.sep + path.join('FromModelica', 'Enable.mo')), [])
    })
    mo.it('testing with paths containing a directory with a dot in its name', function () {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'getMoFiles-'))
      try {
        const pkgDir = path.join(tmpDir, 'my.lib', 'Pkg')
        fs.mkdirSync(pkgDir, { recursive: true })
        const moFile = path.join(pkgDir, 'Enable.mo')
        fs.copyFileSync(path.join(__dirname, 'FromModelica', 'Enable.mo'), moFile)
        as.deepEqual(ut.getMoFiles(moFile), [moFile])
        as.deepEqual(ut.getMoFiles(pkgDir), [moFile])
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
    mo.it('testing with a class name, from a directory outside the repository', function () {
      process.env.MODELICAPATH = path.join(__dirname)
      const cwd = process.cwd()
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'getMoFiles-'))
      try {
        process.chdir(tmpDir)
        const moFiles = ut.getMoFiles('FromModelica.Enable')
        const expectedResult = [path.join(__dirname, 'FromModelica', 'Enable.mo')]
        as.deepEqual(moFiles, expectedResult)
      } finally {
        process.chdir(cwd)
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })
  mo.describe('testing searchPath()', function () {
    mo.it('testing location of Enable.mo', function () {
      // console.log(ut.getMoFiles('Templates.Plants.Controls.HeatRecoveryChillers'))
      let sourceFile = ut.getMoFiles('Buildings.Templates.Plants.Controls.HeatRecoveryChillers.Controller.mo')
      as.equal(sourceFile.length, 1, 'Either Buildings.Templates.Plants.Controls.HeatRecoveryChillers.Controller.mo not found or multiple files found. Check MODELICAPATH')
      sourceFile = sourceFile[0]
      const actualOutput = ut.createLookup().searchPath(['Enable'], 'Buildings.Templates.Plants.Controls.HeatRecoveryChillers', sourceFile)
      const expectedOutput = ut.getMoFiles('Buildings/Templates/Plants/Controls/HeatRecoveryChillers/Enable.mo')
      as.deepEqual(actualOutput, expectedOutput)
    })
  })
  mo.describe('testing resolveTypeSpecifier()', function () {
    // A declaration may name its type relative to any enclosing package:
    // TrimAndRespond declares `CDL.Reals.Sources.Constant resAmoCon`, and `CDL`
    // is found in `Buildings.Controls.OBC`.
    const sourceFile = ut.getMoFiles('Buildings.Controls.OBC.ASHRAE.G36.Generic.TrimAndRespond.mo')[0]
    const within = 'Buildings.Controls.OBC.ASHRAE.G36.Generic'
    const lookup = ut.createLookup()

    mo.it('qualifies a type named relative to an enclosing package', function () {
      as.equal(lookup.resolveTypeSpecifier('CDL.Reals.Sources.Constant', within, sourceFile),
        'Buildings.Controls.OBC.CDL.Reals.Sources.Constant')
    })
    mo.it('qualifies a type in a sub-package of the enclosing package', function () {
      const controller = ut.getMoFiles('Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.SeriesFanVVF.Controller.mo')[0]
      as.equal(lookup.resolveTypeSpecifier('Subsequences.Alarms', 'Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.SeriesFanVVF', controller),
        'Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.SeriesFanVVF.Subsequences.Alarms')
    })
    mo.it('returns a fully qualified type unchanged', function () {
      as.equal(lookup.resolveTypeSpecifier('Buildings.Controls.OBC.CDL.Logical.Not', within, sourceFile),
        'Buildings.Controls.OBC.CDL.Logical.Not')
    })
    mo.it('qualifies a type named without a package', function () {
      as.equal(lookup.resolveTypeSpecifier('TrimAndRespond', within, sourceFile),
        'Buildings.Controls.OBC.ASHRAE.G36.Generic.TrimAndRespond')
    })
    mo.it('returns unchanged a type declared in the file of a package', function () {
      // Buildings/Templates/Components/Types.mo declares several classes, so
      // the file name is not the name of the class.
      as.equal(lookup.resolveTypeSpecifier('Buildings.Templates.Components.Types.Damper', within, sourceFile),
        'Buildings.Templates.Components.Types.Damper')
    })
    mo.it('qualifies the same type name according to the enclosing package', function () {
      for (const pkg of ['Reals', 'Integers']) {
        const scope = `Buildings.Controls.OBC.CDL.${pkg}`
        as.equal(lookup.resolveTypeSpecifier('Sources.Constant', scope, ut.getMoFiles(`${scope}.Add.mo`)[0]),
          `${scope}.Sources.Constant`)
      }
    })
  })
  mo.describe('testing resolveEnumerationType()', function () {
    // A declaration writes its type as the source does, so the same enumeration
    // reaches this function fully qualified, partially qualified or relative to
    // an enclosing package. All three must resolve to the same qualified name.
    const sourceFile = ut.getMoFiles('Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.SeriesFanVVF.Controller.mo')[0]
    const within = 'Buildings.Controls.OBC.ASHRAE.G36.TerminalUnits.SeriesFanVVF'
    const lookup = ut.createLookup()

    mo.it('resolves a fully qualified enumeration', function () {
      const actualOutput = lookup.resolveEnumerationType('Buildings.Controls.OBC.ASHRAE.G36.Types.VentilationStandard', within, sourceFile)
      as.deepEqual(actualOutput, {
        name: 'Buildings.Controls.OBC.ASHRAE.G36.Types.VentilationStandard',
        within: 'Buildings.Controls.OBC.ASHRAE.G36.Types'
      })
    })
    mo.it('resolves a partially qualified enumeration', function () {
      const actualOutput = lookup.resolveEnumerationType('CDL.Types.SimpleController', within, sourceFile)
      as.deepEqual(actualOutput, {
        name: 'Buildings.Controls.OBC.CDL.Types.SimpleController',
        within: 'Buildings.Controls.OBC.CDL.Types'
      })
    })
    mo.it('resolves an enumeration named relative to the enclosing package', function () {
      const actualOutput = lookup.resolveEnumerationType('Types.VentilationStandard', within, sourceFile)
      as.deepEqual(actualOutput, {
        name: 'Buildings.Controls.OBC.ASHRAE.G36.Types.VentilationStandard',
        within: 'Buildings.Controls.OBC.ASHRAE.G36.Types'
      })
    })
    mo.it('resolves an enumeration declared alongside others in one file', function () {
      // Buildings/Templates/Components/Types.mo declares `package Types`
      // containing several enumerations, so the file name is not the name of
      // the enumeration.
      const actualOutput = lookup.resolveEnumerationType('Buildings.Templates.Components.Types.Damper', within, sourceFile)
      as.deepEqual(actualOutput, {
        name: 'Buildings.Templates.Components.Types.Damper',
        within: 'Buildings.Templates.Components.Types'
      })
    })
    mo.it('resolves through the directories of the declaring file when MODELICAPATH does not find the library', function () {
      // MODELICAPATH holds the library directory itself, not the directory that
      // contains it, so the class is not found below a MODELICAPATH entry, but
      // in the directories of the declaring file, which belongs to the library.
      const marker = path.sep + 'Buildings' + path.sep
      const buildingsDir = sourceFile.slice(0, sourceFile.indexOf(marker)) + path.sep + 'Buildings'
      const previous = process.env.MODELICAPATH
      process.env.MODELICAPATH = buildingsDir
      try {
        const actualOutput = ut.createLookup().resolveEnumerationType(
          'Buildings.Controls.OBC.ASHRAE.G36.Types.VentilationStandard', within, sourceFile)
        as.deepEqual(actualOutput, {
          name: 'Buildings.Controls.OBC.ASHRAE.G36.Types.VentilationStandard',
          within: 'Buildings.Controls.OBC.ASHRAE.G36.Types'
        })
      } finally {
        if (previous === undefined) delete process.env.MODELICAPATH
        else process.env.MODELICAPATH = previous
      }
    })
    mo.it('returns null for a built-in type', function () {
      as.equal(lookup.resolveEnumerationType('Boolean', within, sourceFile), null)
    })
    mo.it('returns null for an enumeration named only in documentation', function () {
      // ModelicaReference/package.mo documents enumeration syntax inside an
      // info string; a match there must not be mistaken for a declaration.
      as.equal(lookup.resolveEnumerationType('ModelicaReference.E', within, sourceFile), null)
    })
    mo.it('returns null rather than a wrong name for a deeply nested declaration', function () {
      // searchPath resolves this to the monolithic Modelica/Media/package.mo,
      // where the enumeration sits two packages below the class the file
      // declares, so the qualified name cannot be reconstructed from the file
      // alone.
      as.equal(lookup.resolveEnumerationType('Modelica.Media.Interfaces.Choices.ReferenceEnthalpy', within, sourceFile), null)
    })
    mo.it('returns null for a type that is not an enumeration', function () {
      as.equal(lookup.resolveEnumerationType('Buildings.Controls.OBC.CDL.Reals.PID', within, sourceFile), null)
    })
  })
  mo.describe('testing readWithin(), getLibrary(), createLookup() and getRelativePath()', function () {
    let tmpDir
    // Write files in tmpDir, 'files' maps the paths relative to tmpDir to the file contents
    function writeFiles (files) {
      for (const [relPath, content] of Object.entries(files)) {
        const filePath = path.join(tmpDir, relPath)
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        fs.writeFileSync(filePath, content)
      }
    }
    mo.beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'libraryRoot-'))
    })
    mo.afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })
    mo.it('testing readWithin()', function () {
      const cases = {
        'Named.mo': ['within A.B;\nblock C\nend C;\n', 'A.B'],
        'Spaces.mo': ['within A . B ;\nblock C\nend C;\n', 'A.B'],
        'Empty.mo': ['within ;\npackage P\nend P;\n', ''],
        'EmptyNoSpace.mo': ['within;\npackage P\nend P;\n', ''],
        'None.mo': ['block C\nend C;\n', null],
        'Comments.mo': ['﻿// within X;\n/* within Y;\n*/\n  within A.B;\nblock C\nend C;\n', 'A.B'],
        'InComment.mo': ['/*\nwithin A.B;\n*/\nblock C\nend C;\n', null],
        'AfterClass.mo': ['block C\nend C;\nwithin A.B;\n', null]
      }
      writeFiles(Object.fromEntries(Object.entries(cases).map(([f, [content]]) => [f, content])))
      for (const [f, [, expected]] of Object.entries(cases)) {
        as.strictEqual(ut.readWithin(path.join(tmpDir, f)), expected, `Wrong within clause for ${f}`)
      }
      as.strictEqual(ut.readWithin(path.join(tmpDir, 'DoesNotExist.mo')), null)
    })
    mo.it('testing getLibrary()', function () {
      const fromModelica = { name: 'FromModelica', root: __dirname }
      as.deepStrictEqual(ut.getLibrary(path.join(__dirname, 'FromModelica', 'Enable.mo')), fromModelica)
      as.deepStrictEqual(ut.getLibrary(path.join(__dirname, 'FromModelica', 'package.mo')), fromModelica)
      // A file without within clause contains a top-level class
      as.deepStrictEqual(ut.getLibrary(path.join(__dirname, 'TopLevel', 'NoWithin.mo')), { name: 'NoWithin', root: path.join(__dirname, 'TopLevel') })
      writeFiles({
        'Lib/Sub/C.mo': 'within Lib.Sub;\nblock C\nend C;\n',
        'Lib/Sub/package.mo': 'within Lib;\npackage Sub\nend Sub;\n',
        'Lib/Other/C.mo': 'within Lib.Sub;\nblock C\nend C;\n',
        'C.mo': 'within Lib;\nblock C\nend C;\n',
        'Top.mo': 'block Top\nend Top;\n',
        'Top2/package.mo': 'within ;\npackage Top2\nend Top2;\n'
      })
      const lib = { name: 'Lib', root: tmpDir }
      as.deepStrictEqual(ut.getLibrary(path.join(tmpDir, 'Lib', 'Sub', 'C.mo')), lib)
      as.deepStrictEqual(ut.getLibrary(path.join(tmpDir, 'Lib', 'Sub', 'package.mo')), lib)
      as.deepStrictEqual(ut.getLibrary(path.join(tmpDir, 'Top.mo')), { name: 'Top', root: tmpDir })
      as.deepStrictEqual(ut.getLibrary(path.join(tmpDir, 'Top2', 'package.mo')), { name: 'Top2', root: tmpDir })
      // The within clause does not match the directories
      as.strictEqual(ut.getLibrary(path.join(tmpDir, 'Lib', 'Other', 'C.mo')), null)
      as.strictEqual(ut.getLibrary(path.join(tmpDir, 'C.mo')), null)
      as.strictEqual(ut.getLibrary(path.join(tmpDir, 'DoesNotExist.mo')), null)
    })
    mo.it('testing getTopLevelClassFile()', function () {
      writeFiles({
        'Lib 1.2.3/package.mo': 'within ;\npackage Lib\nend Lib;\n',
        'Lib 1.2.3/Sub/C.mo': 'within Lib.Sub;\nblock C\nend C;\n',
        'Lib 1.2.3/Other/C.mo': 'within Lib.Sub;\nblock C\nend C;\n',
        'Top.mo': 'block Top\nend Top;\n'
      })
      // The directory of the top-level class may be named after the class and its version
      const topLevel = path.join(tmpDir, 'Lib 1.2.3', 'package.mo')
      as.strictEqual(ut.getTopLevelClassFile(topLevel), topLevel)
      as.strictEqual(ut.getTopLevelClassFile(path.join(tmpDir, 'Lib 1.2.3', 'Sub', 'C.mo')), topLevel)
      // A file without within clause contains a top-level class
      as.strictEqual(ut.getTopLevelClassFile(path.join(tmpDir, 'Top.mo')), path.join(tmpDir, 'Top.mo'))
      // The within clause does not match the directories
      as.strictEqual(ut.getTopLevelClassFile(path.join(tmpDir, 'Lib 1.2.3', 'Other', 'C.mo')), null)
    })
    mo.it('testing getLibraryPath()', function () {
      writeFiles({
        'a/MyLib 1.0/package.mo': '',
        'a/Lib/C.mo': '',
        'a/Lib\t1.0/package.mo': '',
        'a/Lib 2.1 Beta 1/package.mo': '',
        'b/Lib 1.0.mo': ''
      })
      process.env.MODELICAPATH = [path.join(tmpDir, 'a'), path.join(tmpDir, 'b')].join(path.delimiter)
      // Only a directory with package.mo or a .mo file, named after the library and its version after one space
      as.deepStrictEqual(ut.createLookup().getLibraryPath('Lib'), { nameOnDisk: 'Lib 2.1 Beta 1', path: path.join(tmpDir, 'a') })
      process.env.MODELICAPATH = path.join(tmpDir, 'b')
      as.deepStrictEqual(ut.createLookup().getLibraryPath('Lib'), { nameOnDisk: 'Lib 1.0', path: path.join(tmpDir, 'b') })
    })
    mo.it('testing that the library of a file given to createLookup() takes precedence over MODELICAPATH', function () {
      // Two copies of the library Lib: A (input file) and B (on MODELICAPATH)
      writeFiles({
        'A/Lib/package.mo': 'within ;\npackage Lib\nend Lib;\n',
        'A/Lib/C.mo': 'within Lib;\nblock C\nend C;\n',
        'A/Other.mo': 'block Other\nend Other;\n',
        'B/Lib/package.mo': 'within ;\npackage Lib\nend Lib;\n',
        'B/Lib/C.mo': 'within Lib;\nblock C\nend C;\n',
        'B/Lib/OnlyInB.mo': 'within Lib;\nblock OnlyInB\nend OnlyInB;\n',
        'B/Other.mo': 'block Other\nend Other;\n'
      })
      const dirA = path.join(tmpDir, 'A')
      const dirB = path.join(tmpDir, 'B')
      process.env.MODELICAPATH = dirB
      // Without any file, the classes are only looked up in MODELICAPATH
      as.deepEqual(ut.createLookup().getMoFiles('Lib.C'), [path.join(dirB, 'Lib', 'C.mo')])
      as.deepEqual(ut.getMoFiles('Lib.C'), [path.join(dirB, 'Lib', 'C.mo')])
      // Several files of the same library can be given
      const lookup = ut.createLookup([path.join(dirA, 'Lib', 'C.mo'), path.join(dirA, 'Lib', 'package.mo')])
      // The classes of Lib are only looked up in A
      as.deepEqual(lookup.getMoFiles('Lib.C'), [path.join(dirA, 'Lib', 'C.mo')])
      as.deepEqual(lookup.getMoFiles('Lib.OnlyInB'), [])
      as.deepEqual(lookup.searchPath(['Lib.C'], null), [path.join(dirA, 'Lib', 'C.mo')])
      as.deepEqual(lookup.searchPath(['C'], 'Lib', path.join(dirA, 'Lib', 'package.mo')), [path.join(dirA, 'Lib', 'C.mo')])
      as.strictEqual(lookup.isLookedUpIn(dirA, path.join('Lib', 'C.mo')), true)
      as.strictEqual(lookup.isLookedUpIn(dirB, path.join('Lib', 'C.mo')), false)
      // The other classes are only looked up in MODELICAPATH, even if they are in A
      as.deepEqual(lookup.getMoFiles('Other'), [path.join(dirB, 'Other.mo')])
      as.strictEqual(lookup.isLookedUpIn(dirA, 'Other.mo'), false)
      as.deepEqual(ut.getMODELICAPATH(), [process.cwd(), dirB])
      as.deepEqual(lookup.lookupPath, [process.cwd(), dirB, dirA])
      // A library cannot be loaded from two locations
      as.throws(() => ut.createLookup([path.join(dirA, 'Lib', 'C.mo'), path.join(dirB, 'Lib', 'C.mo')]),
        /can only be loaded from one location/)
      // A file whose library cannot be derived does not add any root
      as.deepEqual(ut.createLookup([path.join(tmpDir, 'DoesNotExist.mo')]).lookupPath, [process.cwd(), dirB])
      // A lookup does not affect the other lookups, nor the lookups without any file
      as.deepEqual(ut.createLookup([path.join(dirB, 'Lib', 'C.mo')]).getMoFiles('Lib.C'), [path.join(dirB, 'Lib', 'C.mo')])
      as.deepEqual(ut.getMoFiles('Lib.C'), [path.join(dirB, 'Lib', 'C.mo')])
      // MODELICAPATH is read when the lookup is created
      process.env.MODELICAPATH = dirA
      as.deepEqual(lookup.getMoFiles('Other'), [path.join(dirB, 'Other.mo')])
      as.deepEqual(ut.getMoFiles('Other'), [path.join(dirA, 'Other.mo')])
    })
    mo.it('testing that resolveTypeSpecifier() only depends on its lookup', function () {
      // The same library in two locations, in which the class 'B' used by 'Lib.A' is not the same one:
      // a top-level class next to the first library, and a class of the second library.
      writeFiles({
        'first/Lib/A.mo': 'within Lib;\nblock A\n  B b;\nend A;\n',
        'first/B.mo': 'within ;\nblock B\nend B;\n',
        'second/Lib/A.mo': 'within Lib;\nblock A\n  B b;\nend A;\n',
        'second/Lib/B.mo': 'within Lib;\nblock B\nend B;\n'
      })
      const first = path.join(tmpDir, 'first', 'Lib', 'A.mo')
      const second = path.join(tmpDir, 'second', 'Lib', 'A.mo')
      as.strictEqual(ut.createLookup([first]).resolveTypeSpecifier('B', 'Lib', first), 'B')
      const lookup = ut.createLookup([second])
      as.strictEqual(lookup.resolveTypeSpecifier('B', 'Lib', second), 'Lib.B')
      // A qualified name resolves to itself
      as.strictEqual(lookup.resolveTypeSpecifier('Lib.B', 'Lib', second), 'Lib.B')
      // The name is stored in the lookup, which does not look up the file again, and in this lookup only
      fs.rmSync(path.join(tmpDir, 'second', 'Lib', 'B.mo'))
      as.strictEqual(lookup.resolveTypeSpecifier('B', 'Lib', second), 'Lib.B')
      as.strictEqual(ut.createLookup([second]).resolveTypeSpecifier('B', 'Lib', second), 'B')
    })
    mo.it('testing that resolveTypeSpecifier() only uses a file whose name has the case of the class name', function () {
      writeFiles({
        'Lib/package.mo': 'within ;\npackage Lib\nend Lib;\n',
        'Lib/A.mo': 'within Lib;\nblock A\n  F.foo f;\nend A;\n',
        'Lib/F/package.mo': 'within Lib;\npackage F\nend F;\n',
        'Lib/F/foo.mo': 'within Lib.F;\nfunction foo\nend foo;\n'
      })
      const a = path.join(tmpDir, 'Lib', 'A.mo')
      const lookup = ut.createLookup([a])
      as.strictEqual(lookup.resolveTypeSpecifier('F.foo', 'Lib', a), 'Lib.F.foo')
      // On a case-insensitive file system, 'F/Foo.mo' is found as 'F/foo.mo'
      as.strictEqual(lookup.resolveTypeSpecifier('F.Foo', 'Lib', a), 'F.Foo')
    })
    mo.it('testing that getRelativePath() derives the path of Modelica files from their within clause', function () {
      const enable = path.join(__dirname, 'FromModelica', 'Enable.mo')
      as.strictEqual(ut.getRelativePath(enable), path.join('FromModelica', 'Enable.mo'))
      as.strictEqual(ut.getRelativePath(path.join(__dirname, 'FromModelica', 'package.mo')), path.join('FromModelica', 'package.mo'))
      as.strictEqual(ut.getRelativePath(path.join(__dirname, 'TopLevel', 'NoWithin.mo')), 'NoWithin.mo')
      // The path does not depend on the current directory
      const cwd = process.cwd()
      try {
        process.chdir(path.join(__dirname, 'FromModelica'))
        as.strictEqual(ut.getRelativePath(enable), path.join('FromModelica', 'Enable.mo'))
        as.strictEqual(ut.getRelativePath('Enable.mo'), path.join('FromModelica', 'Enable.mo'))
      } finally {
        process.chdir(cwd)
      }
    })
    mo.it('testing that getRelativePath() returns the shortest path for a directory', function () {
      // From tmpDir, with MODELICAPATH=tmpDir/Aux, the candidates are 'Aux/Lib' and 'Lib'
      writeFiles({ 'Aux/Lib/package.mo': 'within ;\npackage Lib\nend Lib;\n' })
      const cwd = process.cwd()
      try {
        process.chdir(tmpDir)
        process.env.MODELICAPATH = path.join(tmpDir, 'Aux')
        as.strictEqual(ut.getRelativePath(path.join(tmpDir, 'Aux', 'Lib')), 'Lib')
      } finally {
        process.chdir(cwd)
      }
    })
  })
  mo.describe('testing joinWithinPath()', function () {
    mo.it('testing with current directory modelicapath', function () {
      const moPath = __dirname
      const within = ['FromModelica']
      const actuatOutput = ut.joinWithinPath(moPath, within)
      const expectedOutput = [path.join(__dirname, 'FromModelica'), __dirname]
      as.deepEqual(actuatOutput, expectedOutput)
    })
    mo.it('testing with empty within', function () {
      const moPath = __dirname
      const within = null
      const actuatOutput = ut.joinWithinPath(moPath, within)
      const expectedOutput = [__dirname]
      as.deepEqual(actuatOutput, expectedOutput)
    })
  })
  mo.describe('testing checkIfCdlElementaryBlockOrPackage()', function () {
    mo.it('testing set of files all true', function () {
      const filesToCheck1 = ['CDL/Reals/Add.mo', 'OBC/CDL/Reals/Add.mo', 'Controls/OBC/CDL/Reals/Add.mo', 'Buildings/Controls/OBC/CDL/Reals/Add.mo']
      const expectedOutput1 = true
      const filesToCheck2 = ['CDL.Reals.Add', 'OBC.CDL.Reals.Add', 'Controls.OBC.CDL.Reals.Add', 'Buildings.Controls.OBC.CDL.Reals.Add']
      const expectedOutput2 = true
      const filesToCheck3 = ['Reals/Sources/Constant.mo', 'CDL/Reals/Sources/Constant.mo', 'OBC/CDL/Reals/Sources/Constant.mo', 'Controls/OBC/CDL/Reals/Sources/Constant.mo', 'Buildings/Controls/OBC/CDL/Reals/Sources/Constant.mo']
      const expectedOutput3 = true
      const filesToCheck4 = ['Reals.Sources.Constant', 'CDL.Reals.Sources.Constant', 'OBC.CDL.Reals.Sources.Constant', 'Controls.OBC.CDL.Reals.Sources.Constant', 'Buildings.Controls.OBC.CDL.Reals.Sources.Constant']
      const expectedOutput4 = true

      filesToCheck1.forEach(file => {
        const actualOutput1 = ut.checkIfCdlElementaryBlockOrPackage(file, true)
        as.equal(actualOutput1, expectedOutput1, `File ${file} should return ${expectedOutput1}`)
      })
      filesToCheck2.forEach(file => {
        const actualOutput2 = ut.checkIfCdlElementaryBlockOrPackage(file, true)
        as.equal(actualOutput2, expectedOutput2, `File ${file} should return ${expectedOutput2}`)
      })
      filesToCheck3.forEach(file => {
        const actualOutput3 = ut.checkIfCdlElementaryBlockOrPackage(file, true)
        as.equal(actualOutput3, expectedOutput3, `File ${file} should return ${expectedOutput3}`)
      })
      filesToCheck4.forEach(file => {
        const actualOutput4 = ut.checkIfCdlElementaryBlockOrPackage(file, true)
        as.equal(actualOutput4, expectedOutput4, `File ${file} should return ${expectedOutput4}`)
      })
    })
    mo.it('testing with empty within', function () {
      const moPath = __dirname
      const within = null
      const actuatOutput = ut.joinWithinPath(moPath, within)
      const expectedOutput = [__dirname]
      as.deepEqual(actuatOutput, expectedOutput)
    })
  })

  mo.describe('testing writeFile(), copyFolderSync() and readJsonIfCurrent()', function () {
    let tmpDir
    mo.beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'util-')) })
    mo.afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const writers = {
      writeFile: (target) => ut.writeFile(target, 'new'),
      copyFolderSync: (target) => {
        const from = path.join(tmpDir, 'from')
        fs.mkdirSync(from)
        fs.writeFileSync(path.join(from, path.basename(target)), 'new')
        ut.copyFolderSync(from, path.dirname(target))
      }
    }
    Object.entries(writers).forEach(([name, write]) => {
      mo.it(`testing that ${name}() replaces a file atomically`, function () {
        const target = path.join(tmpDir, 'out', 'a.json')
        fs.mkdirSync(path.dirname(target))
        fs.writeFileSync(target, 'old')
        // A reader that has opened the file before it is written again.
        const fd = fs.openSync(target, 'r')
        try {
          write(target)
          // The file is replaced and not modified in place: the reader still gets the complete previous content.
          as.strictEqual(fs.readFileSync(fd, 'utf8'), 'old')
        } finally {
          fs.closeSync(fd)
        }
        as.strictEqual(fs.readFileSync(target, 'utf8'), 'new')
        as.deepStrictEqual(fs.readdirSync(path.dirname(target)), ['a.json'], 'No temporary file must be left')
      })
    })

    mo.it('testing that writeFile() accepts a directory that another process creates at the same time', function () {
      const mkdirSync = fs.mkdirSync
      // The directory is created by another process right before this process creates it.
      fs.mkdirSync = (dir, options) => {
        mkdirSync(dir, { recursive: true })
        return mkdirSync(dir, options)
      }
      try {
        ut.writeFile(path.join(tmpDir, 'a', 'b', 'c.json'), 'new')
      } finally {
        fs.mkdirSync = mkdirSync
      }
      as.strictEqual(fs.readFileSync(path.join(tmpDir, 'a', 'b', 'c.json'), 'utf8'), 'new')
    })

    mo.it('testing that readJsonIfCurrent() rejects another checksum and throws on invalid JSON', function () {
      const file = path.join(tmpDir, 'a.json')
      fs.writeFileSync(file, '{"checksum": "abc"}')
      as.strictEqual(ut.readJsonIfCurrent(file, 'other', 'a.mo'), undefined)
      // A file that is not valid is an error, and not a reason to parse the Modelica file again.
      fs.writeFileSync(file, '{"checksum": "abc", ')
      as.throws(() => ut.readJsonIfCurrent(file, 'abc', 'a.mo'), SyntaxError)
    })
  })
})
