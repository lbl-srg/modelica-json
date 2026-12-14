# Round-Trip & Simulation Testing

CDL → CXF → CDL round-trip verification has two complementary layers: fast AST-based equivalence tests run in `npm test`, and an optional OpenModelica Docker simulation harness for behavioral verification on ASHRAE G36 sequences.

## Byte-identical round trip (`test/test_cxfToModelica.js`)

EQ-1 of [lbl-srg/obc#174](https://github.com/lbl-srg/obc/issues/174) requires that CDL → CXF → CDL gives the same bytes. `test/test_cxfToModelica.js` checks this for every fixture, also after `rdflib` has parsed and serialized the CXF, and tests the other requirements of the issue. On 2026-12-14, the 166 classes of `Buildings.Controls.OBC.ASHRAE.G36` that can be exported (without the `Validation` packages) were byte-identical too.

The tests below check the translation of the S231 data itself. They don't use the source layout, which would give the original text whatever the translator does.

## 1. AST Equivalence Testing (`test/test_roundtrip.js`, `lib/cdlEquivalence.js`)

`lib/cdlEquivalence.js` parses both the original `.mo` file and the round-tripped `.mo` output into simplified JSON ASTs and normalizes syntactic differences (declaration order, grouped declarations, numeric literal formatting, dotted vs. nested modifications, canonical QUDT units, and qualified type names).

### Comparison Profiles (`PROFILES`)

| Profile | Annotations Stripped | Descriptions Stripped | `CXF_LOSSES` Ignored | Purpose |
|---|---|---|---|---|
| `behavior` | `graphics`, `documentation`, `dialog`, `toolHints`, `cdl` | Yes | All | Verifies control logic and computation only |
| `fidelity` | `graphics` | No | All | Verifies non-graphical CDL content carried by `S231:` |
| `graphics` | None | No | All | Verifies `Placement`, `Icon`, `Diagram` in addition to `fidelity` |
| `lossless` | None | No | None (`[]`) | Verifies full lossless round-trip using `S231:`, `S231_SSPC:`, and `LBL:` |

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

- **Top-level sequences:** 115 of 119 validation models matched. The other 4 were not simulated, as the check of CDL compliance rejects the export of 3 sequences: `AHUs.SingleZone.VAV.Controller`, `AHUs.SingleZone.VAV.Economizers.Controller` and `AHUs.SingleZone.VAV.Economizers.Subsequences.Modulation`, where input connectors of instances are connected together (7.10).
- **`--deep`:** not run.

### Recorded G36 Results (2026-11-23, OpenModelica 1.27.1)

- **Top-level sequences:** 119 / 119 validation models matched (45,621 variables; 113 identical, 6 within `6e-11`).
- **`--deep`:** 119 / 119 validation models matched (45,621 variables; 115 identical, 4 within `6e-11`).
