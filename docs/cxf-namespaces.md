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
| `LBL:sourceFile` | `xsd:string` | class node | Path of the CDL source relative to the root of its library, such as `FromModelica/MyController.mo` |
| `LBL:sourceLine` | `xsd:integer` | class node and component nodes | Written by exports before 2026-12-21, which the translator still reads. Replaced with `S231:cdlLineNumStart` and `S231:cdlLineNumEnd`, see below |
| `LBL:sourceLayout` | `xsd:string` | class node | The order, comments and text of the CDL source, see below |
| `LBL:packageOrder` | `xsd:string` | package node | Content of `package.order` |
| `LBL:version` | `xsd:string` | class node | Version of the library of the class, as the Modelica annotation `version` |
| `LBL:uses` | `xsd:string` | class node | Each other library that the class uses, as the Modelica annotation `uses`, such as `Buildings(version="12.1.0")` |

### Source lines

The export writes the lines of the CDL source on which a declaration starts
and ends, `S231:cdlLineNumStart` and `S231:cdlLineNumEnd`, on the class node
(from its header to its `end`) and on each component node: connectors,
parameters, constants and block instances. A diagnostic about the CXF can
then point to the source. S231 defines them for connectors, parameters and
constants; the shape of `S231:Block` in `lib/s231ClassesProperties.ttl` adds
them for classes and, with `sh:targetObjectsOf S231:containsBlock`, for block
instances, which are typed with their class and not with `S231:Block`. The
lines are integers (`xsd:integer`). They are not part of the digests of the
source layout.

### The source layout

`LBL:sourceLayout` makes CDL → CXF → CDL byte-identical (EQ-1 of
[lbl-srg/obc#174](https://github.com/lbl-srg/obc/issues/174)). It is a JSON
list of the parts of the file, in order (`lib/sourceLayout.js`):

```json
[{"part":"within","line":1,"text":"within FromModelica;"},{"text":"\n"},
 {"part":"element","names":["u1"],"line":4,"text":"Buildings... u1 ...;","digest":"158dbf41a4c50d1a"},
 {"text":"\n\n  // a comment\n  "},
 {"part":"connect","from":"u1","to":"add2.u1","line":29,"text":"connect(u1, add2.u1) ...;"}]
```

The S231 data stays authoritative. The `digest` is computed from the S231
data of the declaration when it is exported. The translator uses the text
only if the S231 data still has this digest, and otherwise writes the
declaration from the S231 data, with a `source-changed` warning. So a tool
that changes a CXF doesn't have to know these properties, and can drop them.
The digest depends neither on the order of the nodes nor on the prefixes.

CXF has one `S231:isConnectedTo` for each pair of elements of a connection
between arrays. A connect clause that stands for other connections than the one
it spells out has them as `pairs`, such as
`"pairs":[["con[1,1].y","y[1]"],["con[1,2].y","y[2]"]]` for
`connect(con[1, :].y, y)`. Its text is used if the S231 data has all of them.
Otherwise, those that are left are written one by one.

The layout contains the whole text of the source, including its comments, so
whoever gets the CXF can also read these. Removing the `LBL:` properties
removes them, and the translator then works from the S231 data.

The elementary blocks have none of these properties, as they are never
written from their CXF, so `CXF-Core.jsonld` doesn't have them either.

---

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

Modelica/CDL `quantity="..."` attributes are translated to standardized QUDT `qudt:hasQuantityKind` IRIs (with unmapped custom strings falling back to `S231:hasQuantityKind`). Because quantities are canonicalized through QUDT, round-tripping back to CDL may replace non-canonical alias spellings (for example, `"AbsolutePressure"` → `"Pressure"`, `"Duration"` → `"Time"`) with the standardized QUDT quantity name.

When a variable or connector has `quantity="PressureDifference"`, `lib/qudt.js` and `lib/cxfExtractor.js` emit `qudt:isDeltaQuantity true` alongside `qudt:hasQuantityKind q:Pressure`. This preserves the distinction between `PressureDifference` and `AbsolutePressure`, which is required by CDL §7.7.4 (removed `RealInput` defaults: `0 Pa` vs. `101325 Pa`) and §7.17.1.
