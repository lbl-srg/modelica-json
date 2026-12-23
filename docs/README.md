# CDL ↔ CXF Documentation

Documentation for the bidirectional translation between Modelica/CDL and CXF (JSON-LD), the namespace extensions for lossless round-tripping, and the round-trip tests.

## Contents

- [CXF Namespaces & Schema Extensions](cxf-namespaces.md) — The `S231`, `S231_SSPC`, `LBL`, and `qudt` namespaces, `lib/s231ClassesProperties.ttl`, and `lib/s231ClassesProperties-ext.ttl`.
- [CXF-to-CDL Translator](cxf-to-cdl-translation.md) — How to translate CXF to CDL from the command line, packages and the classes they use, the byte-identical round trip, and validation, errors and warnings.
- [Round-Trip Testing](roundtrip-testing.md) — The byte-identical round trip, and the equivalence check (`test/roundtrip/cdlEquivalence.js`) of what is translated from the S231 data.

## Related Files

- `test/roundtrip/README.md` — Detailed design notes for the round-trip harness.
