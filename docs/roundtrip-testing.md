# Round-Trip & Simulation Testing

CDL → CXF → CDL round-trip verification has two complementary layers: fast AST-based equivalence tests run in `npm test`, and an optional OpenModelica Docker simulation harness for behavioral verification on ASHRAE G36 sequences.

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

`Buildings.Controls.OBC.ASHRAE.G36`: 117 class files, 49 `package.mo` and 49 `package.order` are identical (3 classes can't be exported, see above). The earlier count of 166 (2026-12-14) was these 117 classes and 49 packages.

#### Recorded results (2026-12-18, Buildings master at `8646cbec`)

The 10 classes above were reported in [modelica-buildings#4907](https://github.com/lbl-srg/modelica-buildings/issues/4907) and fixed in [modelica-buildings#4947](https://github.com/lbl-srg/modelica-buildings/pull/4947) (merged 2026-12-09 as `8646cbec`, not in a release yet). At that commit, **all 10 are exported and byte-identical**.

The script was run once for each subpackage of `Buildings.Controls.OBC` and of `ASHRAE.G36`, as the export of the whole package stops at `G36.Plants.Chillers` (below). Without `Plants`: 182 class files, 69 `package.mo` and 69 `package.order` are identical, none differ, and no class is rejected.

`G36.Plants.Chillers`, which 12.1.0 doesn't have, can't be exported on this branch: it connects single elements of arrays of blocks (`Cannot find instance halRes[1].y`), which needs [modelica-json#357](https://github.com/lbl-srg/modelica-json/pull/357). modelica-json master (`834ef25`), which has #357, exports its 103 files and rejects none. Their round trip has not been tested.

The first run on `Buildings.Controls.OBC` found two problems of the translator, which are fixed:

- It rejected the empty CXF of the CDL connectors, so that nothing could be translated. A file with an empty `@graph` now defines no class.
- It dropped the `discrete` variables of `Buildings.Utilities.Time.CalendarTime`, which the export writes as nodes without an S231 type, so the translator took them for removed components. Their declaration is now copied from the source layout, with a warning, as the equations that have no S231 equivalent.

### Without any `LBL:` property (`test/roundtrip/withoutLbl.js`)

The CXF of another tool has no `LBL:` property. This script removes them all from the CXF that `byteIdentical.js` exported, translates it, and compares each class with the library using `lib/cdlEquivalence.js`:

```bash
node test/roundtrip/byteIdentical.js --g36 --work DIR
node test/roundtrip/withoutLbl.js DIR/cxf            # --profile fidelity also compares descriptions and annotations; about 20 s
```

Recorded results (2026-12-18, Buildings 12.1.0, `G36`, 166 CXF files): 160 are equivalent, under `behavior` and under `fidelity`. The other 6 are enumerations in `G36.Types` (`ControlEconomizer`, `CoolingCoil`, `FreezeStat`, `HeatingCoil`, `PressureControl`, `Title24ClimateZone`) whose literals are in another order, which S231 doesn't record. `npm test` does the same comparison for the fixtures, in `test/test_cxfOtherTools.js`.

The tests below check the translation of the S231 data itself. They don't use the source layout, which would give the original text whatever the translator does.

## 1. AST Equivalence Testing (`test/test_roundtrip.js`, `lib/cdlEquivalence.js`)

`lib/cdlEquivalence.js` parses both the original `.mo` file and the round-tripped `.mo` output into simplified JSON ASTs and normalizes syntactic differences (declaration order, grouped declarations, numeric literal formatting, dotted vs. nested modifications, canonical QUDT units, and qualified type names).

### Comparison Profiles (`PROFILES`)

| Profile | Annotations Stripped | Descriptions Stripped | `CXF_LOSSES` Ignored | Purpose |
|---|---|---|---|---|
| `behavior` | `graphics`, `documentation`, `dialog`, `toolHints`, `cdl` | Yes | All | Verifies control logic and computation only |
| `fidelity` | `graphics` | No | All | Verifies non-graphical CDL content carried by `S231:` |
| `graphics` | None | No | All | Verifies `Placement`, `Icon`, `Diagram` in addition to `fidelity` |
| `lossless` | None | No | `arrayConnections` only | Verifies full lossless round-trip using `S231:`, `S231_SSPC:`, and `LBL:` |

Fixtures that are intentionally invalid CDL (such as `FromModelica/MisplacedInfoWithEquation`, which contains a non-connect equation) are listed in `test/roundtrip/known-gaps.json`.

### Commands

```bash
# Run all round-trip and equivalence tests (~1–4s, MODELICAPATH not needed)
npx mocha --timeout 120000 test/test_roundtrip.js

# Compare two Modelica files from the CLI
node test/roundtrip/compare.js A.mo B.mo [--profile lossless|graphics|fidelity|behavior] [--canonical]
```

---

## 2. Behavioral Simulation Testing (`test/roundtrip/simulate.js`)

`test/roundtrip/simulate.js` verifies dynamic simulation equivalence ("Level C") by exporting G36 control sequences to CXF, translating them back to CDL with `lib/cxfToModelica.js`, and simulating both the original and `RoundTrip` validation models in OpenModelica (`openmodelica/openmodelica:v1.27.1-minimal` via Docker).

- **Scope:** Not run by `npm test` (requires Docker and `MODELICAPATH` containing `Buildings` and the Modelica Standard Library).
- **Protected variables:** Uses `simflags="-emit_protected"` so internal sequence variables are compared in addition to outputs.
- **Tolerance:** Compares interpolated trajectories across all non-event time points against `--tol` (default `1e-6`), skipping solver-generated `$`-prefixed variables.

### Commands

```bash
# Simulate all G36 validation models (top-level sequences round-tripped)
node test/roundtrip/simulate.js

# Also round-trip nested sub-sequences
node test/roundtrip/simulate.js --deep

# Filter to matching validation models, or write RoundTrip package without simulating
node test/roundtrip/simulate.js --filter 'SetPoints.Validation.CoolingCoil$'
node test/roundtrip/simulate.js --dry
```

### Recorded G36 Results (2026-12-14, OpenModelica 1.27.1)

- **Top-level sequences:** 115 of 119 validation models matched. The other 4 were not simulated, as the check of CDL compliance rejects the export of 3 sequences: `AHUs.SingleZone.VAV.Controller`, `AHUs.SingleZone.VAV.Economizers.Controller` and `AHUs.SingleZone.VAV.Economizers.Subsequences.Modulation`, where input connectors of instances are connected together (7.10). Buildings master has fixed these sequences (modelica-buildings#4947, see above), but they have not been simulated with it.
- **`--deep`:** not run.

### Recorded G36 Results (2026-11-23, OpenModelica 1.27.1)

- **Top-level sequences:** 119 / 119 validation models matched (45,621 variables; 113 identical, 6 within `6e-11`).
- **`--deep`:** 119 / 119 validation models matched (45,621 variables; 115 identical, 4 within `6e-11`).
