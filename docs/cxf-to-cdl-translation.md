# CXF-to-CDL Translator

`lib/cxfToModelica.js` translates a CXF JSON-LD document back into Modelica/CDL source code, including its `within` clause.

## Usage

```js
const { cxfToModelica, cxfToModelicaWithWarnings } = require('./lib/cxfToModelica.js')

const modelicaSource = cxfToModelica(cxfJson, {
  library: [cxfCoreJson], // optional array of parsed CXF docs for instantiated classes
  validate: true          // default true: validates S231 types/predicates against s231ClassesProperties.ttl
})

const { modelica, warnings } = cxfToModelicaWithWarnings(cxfJson, { library: [cxfCoreJson] })
```

## How Translation Works

1. **S231 Schema Validation (`validate !== false`)**
   - Checks that the input has a non-empty `@graph` (or single node with `@id`) and that every `S231:` class, predicate, and reference IRI exists in `lib/s231ClassesProperties.ttl`.
   - `S231_SSPC:`, `LBL:`, `qudt:`, `modelica:`, and `ex:` terms are permitted alongside `S231:`.

2. **Type & Attribute Reconstruction**
   - **Data types:** Prefers `S231_SSPC:isOfDataType` (for `Modelica.SIunits.*` / `Modelica.Units.SI.*` types), then `S231:isOfDataType` (builtins and CDL enumerations), then enumeration literal inference from `S231:value`, comparisons (`==`, `<>`), or `options.library` bindings, falling back to `Real`.
   - **Units & quantities:** Uses `qudt.fromCxf()` (handling `qudt:hasUnit`, `qudt:isDeltaQuantity`, `qudt:hasQuantityKind`, `S231:unit`, `S231:displayUnit`, `S231:quantity`). Quantities are canonicalized through QUDT, so alias strings may be normalized to their standardized QUDT quantity name on round-trip. For `Modelica.SIunits.*` / `Modelica.Units.SI.*` types, attributes matching the SI type's built-in defaults are omitted unless marked `final`.
   - **Modifiers & values:** Restores `S231:isFinal` on top-level declarations and sub-instance modifications, and `S231_SSPC:finalAttribute` on attribute modifications. String literal values preserve Modelica escape sequences directly in `S231:value`.

3. **Annotations & Connections**
   - When `LBL:annotation` or `LBL:connectionDetail` is present, annotations (`Placement`, `Icon`, `Diagram`, `Dialog`, `Documentation`, `__cdl`, `__Buildings`) and `connect(...)` `Line(...)` / descriptions are reproduced losslessly.
   - When `LBL:` properties are absent (e.g., translating external `S231:`-only CXF), the translator falls back to `S231:graphics`, `S231:icon`, `S231:diagram`, `S231:documentation`, `S231:generatePointlist`, `S231:controlledDevice`, and `S231:isConnectedTo`.

4. **Warnings (`cxfToModelicaWithWarnings`)**
   - Emits structured warnings (`{ code, nodeId, message }`) for `missing-graphics`, `extension-block`, `unresolved-reference`, unquoted string modifications without `options.library`, and unrecorded parameter types.
