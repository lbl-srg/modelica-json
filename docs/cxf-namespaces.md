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
| `S231_SSPC:description` | `xsd:string` | `S231:Block` | Class-level description string when absent from `S231:description` |
| `S231_SSPC:isFinal` | `xsd:boolean` | `S231:Parameter`, `S231:Constant` | `final` prefix on a top-level parameter or constant declaration |
| `S231_SSPC:finalAttribute` | `xsd:string` | `S231:Parameter`, `S231:Constant`, `S231:Connector`, sub-instance nodes | Name of a modified attribute carrying `final` (e.g., `unit`, `min`) |
| `S231_SSPC:isOfDataType` | `xsd:string` | `S231:Parameter`, `S231:Constant` | Qualified Modelica type name for non-builtin types (e.g., valueless enumeration parameters) |
| `S231_SSPC:extensionBlock` | `xsd:boolean` | `S231:Block` | Value of `__cdl(extensionBlock=...)` on a class |
| `S231_SSPC:valueInReference` | `xsd:boolean` | `S231:Block`, `S231:Parameter`, `S231:Constant`, `S231:Connector` | Value of `__cdl(ValueInReference=...)` |
| `S231_SSPC:instanceInReference` | `xsd:boolean` | `S231:Block`, `S231:Parameter`, `S231:Connector` | Value of `__cdl(InstanceInReference=...)` |

---

## `LBL:` (`urn:lbl#`) — Lossless Round-Trip Metadata

Properties that preserve Modelica/CDL syntax, annotations, and graphics needed for a lossless round trip (`PROFILES.lossless`):

| Property | Range / Datatype | Used On | Meaning |
|---|---|---|---|
| `LBL:annotation` | `xsd:string` | `S231:Block`, `S231:Connector`, `S231:Parameter`, `S231:Constant`, sub-block instances | Serialized Modelica `annotation (...)` clause (`Placement`, `Icon`, `Diagram`, `Dialog`, `Documentation`, `Evaluate`, `defaultComponentName`, `uses`, `__cdl(...)`, `__Buildings(...)`) |
| `LBL:connectionDetail` | `xsd:string` | `S231:Block` | JSON-serialized `{ from, to, description, annotation }` for `connect(...)` descriptions and `Line(...)` annotations |
| `LBL:constrainedDescription` | `xsd:string` | Replaceable component nodes | Description string following `replaceable ... constrainedby ...` |
| `LBL:constrainedAnnotation` | `xsd:string` | Replaceable component nodes | Serialized `annotation (...)` following `replaceable ... constrainedby ...` |
| `LBL:siType` | `xsd:string` | `S231:Parameter`, `S231:Constant`, `S231:Connector` | Original `Modelica.SIunits.*` or `Modelica.Units.SI.*` type specifier |
| `LBL:quantity` | `xsd:string` | `S231:Parameter`, `S231:Constant`, `S231:Connector` | Exact Modelica `quantity="..."` string preserved alongside `qudt:hasQuantityKind` |
| `LBL:rawValue` | `xsd:string` | `S231:Parameter`, `S231:Constant`, sub-instance modification nodes | Original quoted Modelica string literal before CXF quote stripping |

---

## `qudt:isDeltaQuantity`

When a variable or connector has `quantity="PressureDifference"`, `lib/qudt.js` and `lib/cxfExtractor.js` emit `qudt:isDeltaQuantity true` alongside `qudt:hasQuantityKind q:Pressure`. This preserves the distinction between `PressureDifference` and `AbsolutePressure`, which is required by CDL §7.7.4 (removed `RealInput` defaults: `0 Pa` vs. `101325 Pa`) and §7.17.1.
