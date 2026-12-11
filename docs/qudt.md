# QUDT Unit and Quantity Mapping

When exporting Control Description Language (CDL) or Modelica models to CXF (`.jsonld` via `-o cxf`), `modelica-json` maps Modelica `unit` and `quantity` attributes to [QUDT](https://qudt.org/) terms.

## How QUDT Is Used

During CXF extraction in [`lib/cxfExtractor.js`](../lib/cxfExtractor.js), the `unit`, `quantity` and `displayUnit` attributes of parameters, constants and connectors are written as follows:

| Modelica attribute | Mapped to QUDT | Not mapped to QUDT |
|---|---|---|
| `unit` | `qudt:hasUnit` with a QUDT unit IRI, e.g. `unit:J-PER-KiloGM-K` | `S231:hasUnit` with the unit as written, e.g. `"customUnit"` |
| `quantity` | `qudt:hasQuantityKind` with a QUDT quantity kind IRI, e.g. `q:SpecificHeatCapacity` | `S231:hasQuantityKind` with the quantity as written, e.g. `"CustomQuantity"` |
| `displayUnit` | never | always `S231:displayUnit` with the unit as written |

The prefixes are `qudt:` for `http://qudt.org/schema/qudt/`, `unit:` for `http://qudt.org/vocab/unit/`, `q:` for `http://qudt.org/vocab/quantitykind/` and `S231:` for `http://data.ashrae.org/S231#`.

- **`unit`** is converted with `unitToQudt()` in [`lib/qudt.js`](../lib/qudt.js). The unit expression is parsed, so equivalent expressions, such as `J/(kg.K)` and `J/(K.kg)`, map to the same QUDT unit.
- **`quantity`** is converted with `quantityToQudt()` in [`lib/qudt.js`](../lib/qudt.js). A quantity that is spelled like a QUDT quantity kind maps to it directly, and the others are looked up in the tables of [`lib/qudtVocab.js`](../lib/qudtVocab.js) (see below). For a difference quantity in `DELTA_QUANTITIES`, such as `PressureDifference`, which maps to `q:Pressure`, `qudt:isDeltaQuantity true` is also written, so that the quantity can be restored.
- **`displayUnit`** is not mapped to QUDT.

A unit and a quantity are mapped independently: a parameter can have `S231:hasUnit` with an unmapped unit and `qudt:hasQuantityKind` with a mapped quantity.

The S231 predicates `S231:hasUnit` and `S231:hasQuantityKind` have literal (`xsd:string`) values, while the QUDT predicates `qudt:hasUnit` and `qudt:hasQuantityKind` have QUDT IRIs as values. The SHACL shapes in [`lib/s231ClassesProperties.ttl`](../lib/s231ClassesProperties.ttl) declare all of them for `S231:InputConnector`, `S231:OutputConnector`, `S231:Parameter` and `S231:Constant`.

### Unmapped Units and Quantities

If a `unit` or `quantity` cannot be mapped to a QUDT term, a warning is logged, for example `Unit kpa could not be mapped to QUDT. Using S231:hasUnit with literal value kpa.`, and the attribute is written with `S231:hasUnit` or `S231:hasQuantityKind` as described above. No other unit or quantity is suggested.

### Reverse Mapping

[`lib/qudt.js`](../lib/qudt.js) also converts QUDT terms back to Modelica attributes:

- `qudtToUnit(name)` returns the Modelica unit expression of a QUDT unit name or alias, or `null`.
- `qudtToQuantity(kind, { isDelta })` returns the Modelica quantity of a QUDT quantity kind, or `null`. With `isDelta: true`, it returns the difference quantity of `DELTA_QUANTITIES`, e.g. `PressureDifference` for `Pressure`. The quantities in `BROADER_QUANTITIES` do not convert back: the result is the name of the quantity kind.
- `fromCxf(node, { context })` reads `unit`, `quantity` and `displayUnit` from a CXF JSON-LD node. The QUDT terms take precedence over the `S231:hasUnit` and `S231:hasQuantityKind` literals.

## Architecture and Files

- [`lib/modelicaUnit.js`](../lib/modelicaUnit.js): Parses and formats Modelica unit expressions (Modelica Language Specification section 19.1) into canonical factor keys (`unitKey`) so equivalent expressions (such as `J/(kg.K)` and `J/(K.kg)`) resolve to the same QUDT unit.
- [`lib/qudtVocab.js`](../lib/qudtVocab.js): Hand-maintained mappings for everything that cannot be derived from QUDT alone:
  - Namespaces (`QUDT_SCHEMA_NS`, `QUDT_UNIT_NS`, `QUDT_QK_NS`, `S231_NS`)
  - `UNIT_PREFIXES`, `PREFIXABLE_UNITS`, `UNPREFIXED_UNITS`, `SYMBOL_ALIASES`, and `COMPOUND_SYMBOLS`
  - `UCUM_SYMBOLS` for UCUM atoms spelled differently from Modelica symbols
  - `PREFERRED_QUDT_UNITS` for choosing a primary QUDT unit when multiple QUDT units share the same factors
  - `MODELICA_SPELLINGS` for specifying preferred Modelica factor ordering
  - `QUANTITY_RENAMES` (bidirectional 1:1 renames), `BROADER_QUANTITIES` (one-way fallbacks), `DELTA_QUANTITIES` (difference quantities recorded with `qudt:isDeltaQuantity true`), and `QUANTITY_PREFIXES` (prefix-based mappings such as `Voltage.*`)
- [`lib/qudtUnits.json`](../lib/qudtUnits.json): Generated index containing the pinned `qudtVersion`, the Modelica unit expression of each QUDT unit (`units`), the other QUDT names of the same unit (`aliases`), and the names of the QUDT quantity kinds (`quantityKinds`).
- [`lib/qudt.js`](../lib/qudt.js): Runtime conversion functions using `lib/qudtVocab.js`, `lib/modelicaUnit.js`, and `lib/qudtUnits.json`.
- [`scripts/generateQudtUnits.js`](../scripts/generateQudtUnits.js): Script that fetches the pinned QUDT Turtle vocabularies and regenerates `lib/qudtUnits.json`.

## Updating the QUDT Mappings

### Regenerating `lib/qudtUnits.json`

[`scripts/generateQudtUnits.js`](../scripts/generateQudtUnits.js) downloads `VOCAB_QUDT-UNITS-ALL.ttl` and `VOCAB_QUDT-QUANTITY-KINDS-ALL.ttl` from the `qudt/qudt-public-repo` tag pinned by `QUDT_VERSION` (currently `v3.1.11`) and writes [`lib/qudtUnits.json`](../lib/qudtUnits.json).

For each non-deprecated QUDT unit, the script derives a Modelica unit expression by trying in order:

1. Direct symbol lookup from `lib/qudtVocab.js`
2. The unit's `qudt:ucumCode`
3. Factors parsed from the QUDT unit name

A translation is accepted only if its computed dimension vector matches QUDT's `qudt:hasDimensionVector`. The dimension vectors are not written to `lib/qudtUnits.json`. QUDT units that use symbols unknown to `lib/qudtVocab.js` are left out.

Run the generator from the repository root using either:

```bash
make generate-qudt-units
```

or directly:

```bash
node scripts/generateQudtUnits.js
```

### Maintenance Tasks

- **Add or update unit symbols, prefixes, compound symbols, UCUM mappings, preferred QUDT units, or Modelica spellings**:
  1. Edit the corresponding table in [`lib/qudtVocab.js`](../lib/qudtVocab.js).
  2. Regenerate [`lib/qudtUnits.json`](../lib/qudtUnits.json) with `make generate-qudt-units`.
- **Upgrade to a newer QUDT release**:
  1. Update `QUDT_VERSION` in [`scripts/generateQudtUnits.js`](../scripts/generateQudtUnits.js).
  2. Run `make generate-qudt-units` and review the console output for any skipped units or UCUM/name conflicts.
- **Add or update quantity kind mappings**:
  1. Edit `QUANTITY_RENAMES`, `BROADER_QUANTITIES`, `DELTA_QUANTITIES`, or `QUANTITY_PREFIXES` in [`lib/qudtVocab.js`](../lib/qudtVocab.js).
  2. No regeneration of `lib/qudtUnits.json` is required unless you also want to pull new quantity kinds from a newer QUDT version.

### Verifying Changes

Run the test suite and linter:

```bash
npm test
```

If your changes affect the CXF output of CDL elementary blocks or test reference files, regenerate them as needed with `make generate-cxfCore` or `make generate-reference-output`.
