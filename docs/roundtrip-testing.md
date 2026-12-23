# Round-Trip Testing

The round trip is tested in two ways:

- **Formatted CDL → CXF → CDL** must give the same bytes. The CXF has no copy of the source, so this tests that all of the CDL is recorded as data. Formatting must not change what the CDL means.
- **Without any `LBL:` property**, as for CXF that was not exported from a `.mo` file, CDL → CXF → CDL must give CDL that is equivalent to the original, and CXF → CDL → CXF must give the same S231 data.

## Byte-identical round trip (`test/test_cxfToModelica.js`)

EQ-1 of [lbl-srg/obc#174](https://github.com/lbl-srg/obc/issues/174) requires that CDL → CXF → CDL gives the same bytes. `test/test_cxfToModelica.js` checks this for every fixture after it is formatted with `lib/cdlFormat.js`, and tests the other requirements of the issue. `LOSSES` in the test lists the fixture with something that CXF doesn't record. `test/test_cdlFormat.js` checks that formatting keeps the meaning and the comments of each fixture, that it doesn't change a file that is formatted, and that the layout (`lib/cdlLayout.js`) only changes white space.

### On the library (`test/roundtrip/byteIdentical.js`)

`npm test` only tests the fixtures, so the round trip of library code is a script that is run by hand. It formats a package (without the `Validation` packages) and checks that each formatted file is equivalent to its source and has all of its comments, exports it with `app.js -o cxf`, translates the CXF back with `app.js`, and compares the files with the formatted ones:

- each class file, byte for byte;
- `package.mo` of each exported package, byte for byte. The packages that contain the exported package aren't exported, and the `package.mo` that the translator writes for them isn't compared;
- `package.order` of each exported package, with the file of the library without the classes that weren't exported (the `Validation` packages, the classes that the export rejects). The translator leaves them out, as Modelica tools reject a `package.order` with a class that doesn't exist.

It reports each class as identical, differs (with the start of the diff), not translated (the elementary CDL blocks, and the CDL connectors, whose CXF is empty), not exported (with the reason the export gives) or translation failed, and exits with 1 if a file differs, a translation fails, or a formatted file is not equivalent to its source or lacks a comment.

```bash
node test/roundtrip/byteIdentical.js                 # Buildings.Controls.OBC, about 45 s
node test/roundtrip/byteIdentical.js --g36           # Buildings.Controls.OBC.ASHRAE.G36
node test/roundtrip/byteIdentical.js --package Buildings.Controls.OBC.CDL --json report.json --verbose
```

#### Recorded results (2026-12-23, Buildings 12.1.0)

`Buildings.Controls.OBC` (391 CXF files): **byte-identical**.

| Files | Identical | Differ |
|---|---|---|
| class files | 164 | 0 |
| `package.mo` | 70 | 0 |
| `package.order` | 70 | 0 |

The 245 formatted files are equivalent to their sources.

- 157 classes aren't translated: the elementary CDL blocks, and the 6 connectors of `CDL.Interfaces`, which the export writes as `{"@graph":[]}`.
- 10 classes can't be exported, as they aren't CDL-compliant:
  - connect input connectors of instances together (CDL spec 7.10): `G36.AHUs.SingleZone.VAV.Controller`, `G36.AHUs.SingleZone.VAV.Economizers.Subsequences.Modulation`, `Utilities.PIDWithAutotuning.AutoTuner.AMIGO.PI` and `.PID`, `Utilities.PIDWithAutotuning.SystemIdentification.FirstOrderTimeDelay.BaseClasses.TimeConstantDelay`;
  - have a constant of type `Modelica.Units.SI.Time` (7.4.3): `Utilities.PIDWithAutotuning.Relay.BaseClasses.TuningMonitor`;
  - use one of these: `G36.AHUs.SingleZone.VAV.Economizers.Controller`, `Utilities.PIDWithAutotuning.FirstOrderAMIGO`, `.Relay.ResponseProcess`, `.SystemIdentification.FirstOrderTimeDelay.ControlProcessModel`.

The 10 classes were fixed in [modelica-buildings#4947](https://github.com/lbl-srg/modelica-buildings/pull/4947), which is not in a release yet.

### Without any `LBL:` property (`test/roundtrip/withoutLbl.js`)

The CXF of another tool has no `LBL:` property. This script removes them all from the CXF that `byteIdentical.js` exported, translates it, and compares each class with the library using `test/roundtrip/cdlEquivalence.js`:

```bash
node test/roundtrip/byteIdentical.js --g36 --work DIR
node test/roundtrip/withoutLbl.js DIR/cxf            # about 20 s
```

Recorded results (2026-12-23, Buildings 12.1.0, `G36`, 166 CXF files): 160 are equivalent, graphics included. The other 6 are enumerations in `G36.Types` (`ControlEconomizer`, `CoolingCoil`, `FreezeStat`, `HeatingCoil`, `PressureControl`, `Title24ClimateZone`) whose literals are in another order, which S231 doesn't record. The export has it as `LBL:literalIndex`, which this script removes with the other `LBL:` properties. `npm test` does the same comparison for the fixtures, in `test/test_cxfOtherTools.js`. Run it on G36 only: the elementary blocks of `CDL` have equations, which CXF doesn't record.

## The fixtures without any `LBL:` property (`test/test_cxfOtherTools.js`)

For every fixture, the `LBL:` properties are removed from the CXF, which is translated to CDL. The CDL must be equivalent to the fixture, and is exported again. The nodes and their `S231:`, `S231_SSPC:` and `qudt:` properties must be the same. Only `S231:cdlLineNumStart` and `S231:cdlLineNumEnd` are not compared, as they are the lines of the CDL file.

## Equivalence check (`test/roundtrip/cdlEquivalence.js`)

`test/roundtrip/cdlEquivalence.js` parses two `.mo` files into simplified JSON ASTs and normalizes syntactic differences (declaration order, grouped declarations, numeric literal formatting, dotted vs. nested modifications, canonical QUDT units, and qualified type names).

By default, it ignores nothing else. This checks that the formatter doesn't change what a class means. With the option `s231Only`, it also ignores what CXF doesn't record without its `LBL:` properties, which are the rules of `CXF_LOSSES`, see [test/roundtrip/README.md](../test/roundtrip/README.md#what-cxf-doesnt-record). `test/test_roundtrip.js` tests the check itself.

`FromModelica/MisplacedInfoWithEquation` is left out: it has an equation, which is not valid CDL (7.9) and which CXF doesn't record.

### Commands

```bash
# Test the equivalence check (~1 s, MODELICAPATH not needed)
npx mocha --timeout 120000 test/test_roundtrip.js

# Compare two Modelica files from the CLI
node test/roundtrip/compare.js A.mo B.mo [--s231-only] [--canonical]
```
