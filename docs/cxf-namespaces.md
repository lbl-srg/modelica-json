# CXF Namespaces & Schema Extensions

The CXF export (`lib/cxfExtractor.js`) emits JSON-LD using four primary namespaces to separate the frozen ASHRAE Standard 231 vocabulary from proposed standard extensions and lossless round-trip metadata.

## Namespace Overview

| Prefix | Base URI | Purpose | Schema |
|---|---|---|---|
| `S231` | `http://data.ashrae.org/S231#` | Frozen ASHRAE Standard 231 vocabulary | `lib/s231ClassesProperties.ttl` |
| `S231_SSPC` | `urn:231_SSPC#` | Proposed additions to the S231 standard | `lib/s231ClassesProperties-ext.ttl` |
| `LBL` | `urn:lbl#` | Lossless CDL ↔ CXF round-trip metadata | `lib/s231ClassesProperties-ext.ttl` |
| `qudt` / `unit` / `q` | `http://qudt.org/schema/qudt/`, `/vocab/unit/`, `/vocab/quantitykind/` | Units, QuantityKinds, and `qudt:isDeltaQuantity` | QUDT 3.x |

`S231_SSPC` and `LBL` are emitted by default in `app.js -o cxf` so that `lib/cxfToModelica.js` can reconstruct CDL losslessly without altering `lib/s231ClassesProperties.ttl`.

---

## `S231_SSPC:` (`urn:231_SSPC#`) — Proposed Standard Additions

Properties that capture CDL semantics missing from `S231:` and are candidates for standardization:

| Property | Range / Datatype | Used On | Meaning |
|---|---|---|---|
| `S231_SSPC:finalAttribute` | `xsd:string` | `S231:Parameter`, `S231:Constant`, `S231:Connector`, sub-instance nodes | Name of a modified attribute carrying `final` (e.g., `unit`, `min`) |
| `S231_SSPC:valueInReference` | `xsd:boolean` | `S231:Block`, `S231:Parameter`, `S231:Constant`, `S231:Connector` | Value of `__cdl(ValueInReference=...)` |
| `S231_SSPC:instanceInReference` | `xsd:boolean` | `S231:Block`, `S231:Parameter`, `S231:Connector` | Value of `__cdl(InstanceInReference=...)` |

---

## `LBL:` (`urn:lbl#`) — Lossless Round-Trip Metadata

Properties that preserve Modelica/CDL syntax, annotations, and graphics needed for a lossless round trip (`PROFILES.lossless`):

| Property | Range / Datatype | Used On | Meaning |
|---|---|---|---|
| `LBL:annotation` | `xsd:string` | `S231:Block`, `S231:Connector`, `S231:Parameter`, `S231:Constant`, sub-block instances | Serialized Modelica `annotation (...)` clause (`Placement`, `Icon`, `Diagram`, `Dialog`, `Documentation`, `Evaluate`, `defaultComponentName`, `uses`, `__cdl(...)`, `__Buildings(...)`) |
| `LBL:hasSIType` | `xsd:string` | `S231:Parameter`, `S231:Constant` | Qualified name of the Modelica SI type (`Modelica.SIunits.*` / `Modelica.Units.SI.*`), see the note below |
| `LBL:connectionDetail` | `xsd:string` | `S231:Block` | JSON-serialized `{ from, to, description, annotation }` for `connect(...)` descriptions and `Line(...)` annotations |

`LBL:hasSIType` is written for the round trip only. A parameter or constant of
a Modelica SI type, such as `parameter Modelica.Units.SI.Length len`, is
already recorded as `S231:isOfDataType S231:Real` with `qudt:hasUnit` and
`qudt:hasQuantityKind`, which is all that the type means for what a controller
computes. Several SI types share a quantity kind and a unit (`Length`,
`Distance`, `Position` are all `q:Length` in `m`), so the exact type cannot be
retrieved from them. `LBL:hasSIType` keeps its name so that the translator
writes the original declaration back. It is not needed if the exact path of the
Modelica type does not have to be retrieved: without it, the declaration
becomes `parameter Real len(quantity="Length", unit="m")`, which is equivalent
(the `siTypes` rule of `CXF_LOSSES` in `lib/cdlEquivalence.js`).

---

## QUDT Quantities & `qudt:isDeltaQuantity`

Modelica/CDL `quantity="..."` attributes are translated to standardized QUDT `qudt:hasQuantityKind` IRIs (with unmapped custom strings falling back to `S231:quantity`). Because quantities are canonicalized through QUDT, round-tripping back to CDL may replace non-canonical alias spellings (for example, `"AbsolutePressure"` → `"Pressure"`, `"Duration"` → `"Time"`) with the standardized QUDT quantity name.

When a variable or connector has `quantity="PressureDifference"`, `lib/qudt.js` and `lib/cxfExtractor.js` emit `qudt:isDeltaQuantity true` alongside `qudt:hasQuantityKind q:Pressure`. This preserves the distinction between `PressureDifference` and `AbsolutePressure`, which is required by CDL §7.7.4 (removed `RealInput` defaults: `0 Pa` vs. `101325 Pa`) and §7.17.1.
