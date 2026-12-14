# CDL ↔ CXF Documentation

Documentation for the bidirectional translation between Modelica/CDL and CXF (JSON-LD), the namespace extensions for lossless round-tripping, and the equivalence and simulation test suites.

## Contents

- [CXF Namespaces & Schema Extensions](cxf-namespaces.md) — The `S231`, `S231_SSPC`, `LBL`, and `qudt` namespaces, `lib/s231ClassesProperties.ttl`, and `lib/s231ClassesProperties-ext.ttl`.
- [CXF-to-CDL Translator](cxf-to-cdl-translation.md) — How to translate CXF to CDL from the command line, packages and the classes they use, the byte-identical round trip, and validation, errors and warnings.
- [Round-Trip & Simulation Testing](roundtrip-testing.md) — AST equivalence profiles (`behavior`, `fidelity`, `graphics`, `lossless`) in `lib/cdlEquivalence.js` and OpenModelica behavioral simulation in `test/roundtrip/simulate.js`.

## Related Files

- `test/roundtrip/README.md` — Detailed design notes for the round-trip harness.
- `test/roundtrip/NEXT_STEPS.md` — CDL specification audit, upstream PR coordination, and open items.
