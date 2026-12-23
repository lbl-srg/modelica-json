# Round-Trip Testing

The round trip is tested in three ways:

- **CDL → CXF → CDL with the source layout** must give the original, byte for byte. As the source layout holds the text of the source, this doesn't test the translation of the S231 data.
- **CDL → CXF → CDL without the source layout** must give CDL that is equivalent to the original.
- **CXF → CDL → CXF without any `LBL:` property** must give the same S231 data. This is the case of CXF that was not exported from a `.mo` file.

## Byte-identical round trip (`test/test_cxfToModelica.js`)

EQ-1 of [lbl-srg/obc#174](https://github.com/lbl-srg/obc/issues/174) requires that CDL → CXF → CDL gives the same bytes. `test/test_cxfToModelica.js` checks this for every fixture, also after `rdflib` has parsed and serialized the CXF, and tests the other requirements of the issue.

### On the library (`test/roundtrip/byteIdentical.js`)

`npm test` doesn't have the Modelica Buildings Library, so the round trip of library code is a script that is run by hand. It exports a package with `app.js -o cxf` (without the `Validation` packages), translates the CXF back with `app.js`, and compares the files with those of the library:

- each class file, byte for byte;
- `package.mo` of each exported package, byte for byte. The packages that contain the exported package aren't exported, and the `package.mo` that the translator writes for them isn't compared;
- `package.order` of each exported package, with the file of the library without the classes that weren't exported (the `Validation` packages, the classes that the export rejects). The translator leaves them out, as Modelica tools reject a `package.order` with a class that doesn't exist.

It reports each class as identical, differs (with the start of the diff), not translated (the elementary CDL blocks, and the CDL connectors, whose CXF is empty), not exported (with the reason the export gives) or translation failed, and exits with 1 if a file differs or a translation fails.

```bash
node test/roundtrip/byteIdentical.js                 # Buildings.Controls.OBC, about 40 s
node test/roundtrip/byteIdentical.js --g36           # Buildings.Controls.OBC.ASHRAE.G36
node test/roundtrip/byteIdentical.js --package Buildings.Controls.OBC.CDL --json report.json --verbose
```

#### Recorded results (2026-12-18, Buildings 12.1.0)

`Buildings.Controls.OBC` (393 CXF files): **byte-identical**.

| Files | Identical | Differ |
|---|---|---|
| class files (including the used classes of other packages, such as `Buildings.Utilities.Time.CalendarTime`) | 166 | 0 |
| `package.mo` | 70 | 0 |
| `package.order` | 70 | 0 |

- 157 classes aren't translated: the elementary CDL blocks, and the 6 connectors of `CDL.Interfaces`, which the export writes as `{"@graph":[]}`.
- No file is exported without a source layout: `Buildings.Controls.OBC` has no file that isn't UTF-8 or that stores several classes.
- 10 classes can't be exported, as they aren't CDL-compliant:
  - connect input connectors of instances together (CDL spec 7.10): `G36.AHUs.SingleZone.VAV.Controller`, `G36.AHUs.SingleZone.VAV.Economizers.Subsequences.Modulation`, `Utilities.PIDWithAutotuning.AutoTuner.AMIGO.PI` and `.PID`, `Utilities.PIDWithAutotuning.SystemIdentification.FirstOrderTimeDelay.BaseClasses.TimeConstantDelay`;
  - have a constant of type `Modelica.Units.SI.Time` (7.4.3): `Utilities.PIDWithAutotuning.Relay.BaseClasses.TuningMonitor`;
  - use one of these: `G36.AHUs.SingleZone.VAV.Economizers.Controller`, `Utilities.PIDWithAutotuning.FirstOrderAMIGO`, `.Relay.ResponseProcess`, `.SystemIdentification.FirstOrderTimeDelay.ControlProcessModel`.

`Buildings.Controls.OBC.ASHRAE.G36`: 117 class files, 49 `package.mo` and 49 `package.order` are identical (3 classes can't be exported, see above).

The 10 classes were fixed in [modelica-buildings#4947](https://github.com/lbl-srg/modelica-buildings/pull/4947), which is not in a release yet. With it, all 10 are exported and byte-identical.

### Without any `LBL:` property (`test/roundtrip/withoutLbl.js`)

The CXF of another tool has no `LBL:` property. This script removes them all from the CXF that `byteIdentical.js` exported, translates it, and compares each class with the library using `test/roundtrip/cdlEquivalence.js`:

```bash
node test/roundtrip/byteIdentical.js --g36 --work DIR
node test/roundtrip/withoutLbl.js DIR/cxf            # about 20 s
```

Recorded results (2026-12-18, Buildings 12.1.0, `G36`, 166 CXF files): 160 are equivalent, graphics included. The other 6 are enumerations in `G36.Types` (`ControlEconomizer`, `CoolingCoil`, `FreezeStat`, `HeatingCoil`, `PressureControl`, `Title24ClimateZone`) whose literals are in another order, which S231 doesn't record. The export has it as `LBL:literalIndex`, which this script removes with the other `LBL:` properties. `npm test` does the same comparison for the fixtures, in `test/test_cxfOtherTools.js`. Run it on G36 only: the elementary blocks of `CDL` have equations, which CXF doesn't record.

The tests below check the translation of the S231 data itself. They don't use the source layout, which would give the original text whatever the translator does.

## CXF → CDL → CXF (`test/test_cxfOtherTools.js`)

For every fixture, the `LBL:` properties are removed from the CXF, which is translated to CDL and exported again. The nodes and their `S231:`, `S231_SSPC:` and `qudt:` properties must be the same. Only `S231:cdlLineNumStart` and `S231:cdlLineNumEnd` are not compared, as they are the lines of the CDL file.

## AST Equivalence Testing (`test/test_roundtrip.js`, `test/roundtrip/cdlEquivalence.js`)

`test/roundtrip/cdlEquivalence.js` parses both the original `.mo` file and the round-tripped `.mo` output into simplified JSON ASTs and normalizes syntactic differences (declaration order, grouped declarations, numeric literal formatting, dotted vs. nested modifications, canonical QUDT units, and qualified type names).

### Comparison Profiles (`PROFILES`)

| Profile | `CXF_LOSSES` ignored | Purpose |
|---|---|---|
| `s231` | All | What `S231:` carries. Used for CXF without any `LBL:` property (`test/test_cxfOtherTools.js`, `withoutLbl.js`) |
| `lossless` | `arrayConnections`, `quantityKinds` | What `S231:`, `S231_SSPC:` and `LBL:` carry, without the source layout (`test/test_roundtrip.js`) |

`FromModelica/MisplacedInfoWithEquation` is left out: it has an equation, which is not valid CDL (7.9) and which CXF doesn't record.

### Commands

```bash
# Run all round-trip and equivalence tests (~1–4s, MODELICAPATH not needed)
npx mocha --timeout 120000 test/test_roundtrip.js

# Compare two Modelica files from the CLI
node test/roundtrip/compare.js A.mo B.mo [--profile s231|lossless] [--canonical]
```
