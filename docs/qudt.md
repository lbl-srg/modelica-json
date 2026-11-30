# QUDT Unit and Quantity Mapping

When exporting Control Description Language (CDL) or Modelica models to CXF (`.jsonld` via `-o cxf`), `modelica-json` maps Modelica `unit` and `quantity` attributes to [QUDT](https://qudt.org/) terms.

## How QUDT Is Used

During CXF extraction in [`lib/cxfExtractor.js`](../lib/cxfExtractor.js):

- **`unit`** is converted via `unitToQudt()` in [`lib/qudt.js`](../lib/qudt.js) and emitted as `qudt:hasUnit` (`http://qudt.org/schema/qudt/hasUnit`) with a `unit:` IRI (`http://qudt.org/vocab/unit/<NAME>`).
- **`quantity`** is converted via `quantityToQudt()` in [`lib/qudt.js`](../lib/qudt.js) and emitted as `qudt:hasQuantityKind` (`http://qudt.org/schema/qudt/hasQuantityKind`) with a `q:` / `quantitykind:` IRI (`http://qudt.org/vocab/quantitykind/<NAME>`). For quantities in `DELTA_QUANTITIES` (such as `PressureDifference`, which maps to `quantitykind:Pressure`), `qudt:isDeltaQuantity` is also emitted as `true` so the difference semantics are preserved.
- **`displayUnit`** is emitted as `S231:displayUnit` (`http://data.ashrae.org/S231#displayUnit`) with its literal string value.

### Fallback and Suggestions

If a `unit` or `quantity` cannot be mapped to a QUDT term:

1. `lib/cxfExtractor.js` logs a warning formatted by [`lib/qudtSuggest.js`](../lib/qudtSuggest.js), which suggests close QUDT matches based on dimension vector, syntax normalization, and lexical similarity.
2. The attribute falls back to `S231:unit` or `S231:quantity` with the original literal string value.

### Reverse Mapping

[`lib/qudt.js`](../lib/qudt.js) also supports converting QUDT terms back to Modelica attributes:

- `qudtToUnit(name)` resolves a QUDT unit name (or alias) to a Modelica unit expression.
- `qudtToQuantity(kind)` resolves a QUDT quantity kind name to a Modelica quantity.
- `fromCxf(node, { context })` reads `unit`, `quantity`, and `displayUnit` from a CXF JSON-LD node, preferring QUDT terms over `S231:unit` and `S231:quantity` literals.

## Architecture and Files

- [`lib/modelicaUnit.js`](../lib/modelicaUnit.js): Parses and formats Modelica unit expressions (Modelica Language Specification section 19.1) into canonical factor keys (`unitKey`) so equivalent expressions (such as `J/(kg.K)` and `J/(K.kg)`) resolve to the same QUDT unit.
- [`lib/qudtVocab.js`](../lib/qudtVocab.js): Hand-maintained mappings for everything that cannot be derived from QUDT alone:
  - Namespaces (`QUDT_SCHEMA_NS`, `QUDT_UNIT_NS`, `QUDT_QK_NS`, `S231_NS`)
  - `UNIT_PREFIXES`, `PREFIXABLE_UNITS`, `UNPREFIXED_UNITS`, `SYMBOL_ALIASES`, and `COMPOUND_SYMBOLS`
  - `UCUM_SYMBOLS` for UCUM atoms spelled differently from Modelica symbols
  - `PREFERRED_QUDT_UNITS` for choosing a primary QUDT unit when multiple QUDT units share the same factors
  - `MODELICA_SPELLINGS` for specifying preferred Modelica factor ordering
  - `QUANTITY_RENAMES` (bidirectional 1:1 renames), `BROADER_QUANTITIES` (one-way fallbacks), `DELTA_QUANTITIES` (difference quantities recorded with `qudt:isDeltaQuantity true`), and `QUANTITY_PREFIXES` (prefix-based mappings such as `Voltage.*`)
- [`lib/qudtUnits.json`](../lib/qudtUnits.json): Generated index containing the pinned `qudtVersion`, `symbolDimensions`, `units`, `aliases`, and `quantityKinds`.
- [`lib/qudt.js`](../lib/qudt.js): Runtime conversion functions using `lib/qudtVocab.js`, `lib/modelicaUnit.js`, and `lib/qudtUnits.json`.
- [`lib/qudtSuggest.js`](../lib/qudtSuggest.js): Suggestion and warning formatter for unmapped units and quantities.
- [`scripts/generateQudtUnits.js`](../scripts/generateQudtUnits.js): Script that fetches the pinned QUDT Turtle vocabularies and regenerates `lib/qudtUnits.json`.

## Updating the QUDT Mappings

### Regenerating `lib/qudtUnits.json`

[`scripts/generateQudtUnits.js`](../scripts/generateQudtUnits.js) downloads `VOCAB_QUDT-UNITS-ALL.ttl` and `VOCAB_QUDT-QUANTITY-KINDS-ALL.ttl` from the `qudt/qudt-public-repo` tag pinned by `QUDT_VERSION` (currently `v3.1.11`) and writes [`lib/qudtUnits.json`](../lib/qudtUnits.json).

For each non-deprecated QUDT unit, the script derives a Modelica unit expression by trying in order:

1. Direct symbol lookup from `lib/qudtVocab.js`
2. The unit's `qudt:ucumCode`
3. Factors parsed from the QUDT unit name

A translation is accepted only if its computed dimension vector matches QUDT's `qudt:hasDimensionVector`.

Run the generator from the repository root using either:

```bash
make generate-qudt-units
```

or directly:

```bash
node scripts/generateQudtUnits.js
```

### Common Maintenance Tasks

- **Add or update unit symbols, prefixes, compound symbols, UCUM mappings, preferred QUDT units, or Modelica spellings**:
  1. Edit the corresponding table in [`lib/qudtVocab.js`](../lib/qudtVocab.js).
  2. Regenerate [`lib/qudtUnits.json`](../lib/qudtUnits.json) with `make generate-qudt-units`.
- **Upgrade to a newer QUDT release**:
  1. Update `QUDT_VERSION` in [`scripts/generateQudtUnits.js`](../scripts/generateQudtUnits.js).
  2. Run `make generate-qudt-units` and review the console output for any skipped units or UCUM/name conflicts.
- **Add or update quantity kind mappings**:
  1. Edit `QUANTITY_RENAMES`, `BROADER_QUANTITIES`, or `QUANTITY_PREFIXES` in [`lib/qudtVocab.js`](../lib/qudtVocab.js).
  2. No regeneration of `lib/qudtUnits.json` is required unless you also want to pull new quantity kinds from a newer QUDT version.

### Verifying Changes

Run the test suite and linter:

```bash
npm test
```

If your changes affect the CXF output of CDL elementary blocks or test reference files, regenerate them as needed with `make generate-cxfCore` or `make generate-reference-output`.
