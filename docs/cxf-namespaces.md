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

Properties that preserve Modelica/CDL syntax, annotations, and graphics needed for a lossless round trip:

| Property | Range / Datatype | Used On | Meaning |
|---|---|---|---|
| `LBL:annotation` | `xsd:string` | `S231:Block`, `S231:Connector`, `S231:Parameter`, `S231:Constant`, sub-block instances | The Modelica `annotation (...)` without the parts that S231 has: `Placement` of components, and `Icon`, `Diagram` and `Documentation` of classes. What is left is `Dialog`, `Evaluate`, `defaultComponentName`, `uses`, `__cdl(...)`, `__Buildings(...)`, and the whole annotation of an enumeration |
| `LBL:hasSIType` | `xsd:string` | `S231:Parameter`, `S231:Constant` | Qualified name of the Modelica SI type (`Modelica.SIunits.*` / `Modelica.Units.SI.*`), see the note below |
| `LBL:quantity`, `LBL:unit`, `LBL:displayUnit` | `xsd:string` | `S231:Connector`, `S231:Parameter`, `S231:Constant`, sub-instance nodes | Original text of the attribute, only if the translator would not write it from the other terms, see the note below |
| `LBL:connectionDetail` | `xsd:string` | `S231:Block` | A `connect` clause as JSON, `{ from, to, order, pairs, description, annotation, comment }`, see below |
| `LBL:sourceFile` | `xsd:string` | class node | Path of the CDL source relative to the root of its library, such as `FromModelica/MyController.mo` |
| `LBL:containsClass` | class node | package node | A class that is defined in the package and has only base classes and annotations, such as `Conventions` in `Buildings.Controls.OBC.UsersGuide` |
| `LBL:comment` | `xsd:string` | class node, components, contained classes | The Modelica comments (`//` and `/* */`) of a declaration, or of a class that has no declaration or connect clause, such as an enumeration |
| `LBL:packageOrder` | `xsd:string` | package node | Content of `package.order` |
| `LBL:version` | `xsd:string` | class node | Version of the library of the class, as the Modelica annotation `version` |
| `LBL:uses` | `xsd:string` | class node | Each other library that the class uses, as the Modelica annotation `uses`, such as `Buildings(version="12.1.0")` |
| `LBL:literalIndex` | `xsd:integer` | literals of an `S231:EnumerationDatatype` | Position of the literal in its enumeration, starting at 1, which is the value of `Integer(x)` |

### Source lines

The export writes the lines of the CDL source on which a declaration starts
and ends, `S231:cdlLineNumStart` and `S231:cdlLineNumEnd`, on the class node
(from its header to its `end`) and on each component node: connectors,
parameters, constants and block instances. A diagnostic about the CXF can
then point to the source. S231 defines them for connectors, parameters and
constants; the shape of `S231:Block` in `lib/s231ClassesProperties.ttl` adds
them for classes and, with `sh:targetObjectsOf S231:containsBlock`, for block
instances, which are typed with their class and not with `S231:Block`. The
lines are integers (`xsd:integer`). They also give the order of the
declarations when the class is written back as CDL.

### No copy of the source

The CXF doesn't contain the text of the CDL source. CDL that is in the normal
form of `lib/cdlFormat.js` comes back from CXF with the same bytes because
each part of it is recorded as data, see
[cxf-to-cdl-translation.md](cxf-to-cdl-translation.md). The export warns about
code that the CXF doesn't record, such as an equation:

```
CXF does not record a part of A/B.mo, line 6: y = 2
```

`LBL:connectionDetail` has one entry for each connect clause:

```json
{"from":"con[1,:].y","to":"y","order":2,"pairs":[["con[1,1].y","y[1]"],["con[1,2].y","y[2]"]]}
```

CXF has one `S231:isConnectedTo` for each pair of elements of a connection
between arrays, which are the `pairs`. The S231 data stays authoritative: the
clause is only written if the S231 data has all of its connections. Otherwise,
those that are left are written one by one.

The elementary blocks are never written from their CXF. So `CXF-Core.jsonld` only has
`LBL:annotation` and `LBL:connectionDetail` of these properties.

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
(the `siTypes` rule of `CXF_LOSSES` in `test/roundtrip/cdlEquivalence.js`).

### Original text of units and quantities

QUDT has one term for all the spellings of a unit, and for several Modelica
quantities. `LBL:quantity`, `LBL:unit` and `LBL:displayUnit` keep the original
text only where it would not come back:

| CDL | Recorded as | Without the `LBL:` property |
|---|---|---|
| `unit="s-1"` | `qudt:hasUnit unit:PER-SEC`, `LBL:unit "s-1"` | `unit="1/s"` |
| `quantity="AbsolutePressure"` | `qudt:hasQuantityKind q:Pressure`, `LBL:quantity "AbsolutePressure"` | `quantity="Pressure"` |
| `Modelica.Units.SI.Length len(unit="m")` | as `Modelica.Units.SI.Length len`, `LBL:unit "m"` | `Modelica.Units.SI.Length len` |
| `unit=""` | `LBL:unit ""` | no unit |

The QUDT and S231 terms stay authoritative: a text that doesn't mean what they
say is ignored, with a `stale-spelling` warning. A `quantity` or `displayUnit` that is
set to a parameter, and not to a string, is not supported: CXF records it as a
string, and so it is written back. The export warns about it.

---

## QUDT Quantities & `qudt:isDeltaQuantity`

Modelica/CDL `quantity="..."` attributes are translated to standardized QUDT `qudt:hasQuantityKind` IRIs (with unmapped custom strings falling back to `S231:hasQuantityKind`). Because quantities are canonicalized through QUDT, translating CXF without `LBL:quantity` back to CDL replaces non-canonical alias spellings (for example, `"AbsolutePressure"` → `"Pressure"`, `"HeatFlow"` → `"HeatFlowRate"`) with the standardized QUDT quantity name.

When a variable or connector has `quantity="PressureDifference"`, `lib/qudt.js` and `lib/cxfExtractor.js` emit `qudt:isDeltaQuantity true` alongside `qudt:hasQuantityKind q:Pressure`. This preserves the distinction between `PressureDifference` and `AbsolutePressure`, which is required by CDL §7.7.4 (removed `RealInput` defaults: `0 Pa` vs. `101325 Pa`) and §7.17.1.
