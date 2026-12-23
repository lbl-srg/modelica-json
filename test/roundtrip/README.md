# CDL → CXF → CDL round trip

CDL that is formatted with `lib/cdlFormat.js` must come back from CXF byte for
byte (EQ-1 of lbl-srg/obc#174), which `../test_cxfToModelica.js` tests. The CXF
has no copy of the source. `byteIdentical.js` checks it on library
code: it formats a package of the Modelica Buildings Library (by default
`Buildings.Controls.OBC`), checks that the formatted files are equivalent to
the originals, exports them, translates them back, and compares every file. It
needs `MODELICAPATH` and is run by hand, not by `npm test`; see
`../../docs/roundtrip-testing.md` for its options and the recorded results.

The tests in this directory don't use the formatter: they compare the original
CDL with what is translated from its CXF. The controls must be the same, but not the
text:

| File | Purpose |
|---|---|
| `cdlEquivalence.js` | Decides whether two CDL sources are equivalent: it parses both, normalizes them into a canonical form, and compares the forms. |
| `../test_roundtrip.js` | Tests the equivalence check, then the round trip of every fixture without formatting. |
| `formatWorker.js` | Child process of `byteIdentical.js`, which formats and checks files in parallel. |
| `compare.js` | Compares two files from the command line. |
| `withoutLbl.js` | Compares the classes of a library after a round trip without any `LBL:` property. Run by hand. |
| `../test_cxfOtherTools.js` | Translates CXF as another tool writes it: other forms of JSON-LD, and S231 data that this package doesn't export. Also CXF → CDL → CXF of every fixture without any `LBL:` property. |

The scripts that are run by hand need the versions of the Modelica Buildings
Library and the Modelica Standard Library of `.travis.yml` in
`MODELICAPATH`, as absolute paths.

## What "equivalent" means

`cdlEquivalence.js` documents its rules at the top. In short, it ignores:

- the order of declarations, modifications, annotation arguments and equations,
- the direction of `connect`,
- `Real a, b;` written as two declarations,
- `x(u.unit="K")` written as `x(u(unit="K"))`,
- whitespace and the spelling of numbers (`+1` is `1`),
- `unit=fill("K", n)` written as `each unit="K"`,
- an annotation argument that is repeated, such as the same `__cdl(...)` twice,
- unit spellings that map to the same QUDT unit (`1/s` and `s-1`),
- whether a class name is written relative to its package or fully qualified,
- what CXF doesn't record (see below).

It keeps everything else, including unknown annotations, so a difference it
doesn't understand is reported rather than ignored. Algorithm sections keep
their statement order.

Two known limitations:
- A redundant parenthesis counts as a difference. This only causes false alarms.
- The integer `2` and the real `2.0` count as the same. The parser already
  stores both as the number 2, so neither `json` nor CXF can tell them apart.

### What CXF doesn't record

Neither CDL nor the S231 part of CXF can be changed, so the translator
works with the S231 data as it is. Where S231 doesn't record something, it can
only be restored from `LBL:` properties, which the CXF of other tools doesn't
have. These losses are named rules in `CXF_LOSSES`, all of which the profile `s231` ignores. None of them changes
what a controller computes. `finalOnDeclarations`, `classDescriptions` and the description in `constrainedComments`
are recorded now, but the rules still ignore them:

| Rule | CXF drops | Example |
|---|---|---|
| `finalOnAttributes` | `final` on attributes (`unit`, `min`, ...). S231 has no term for it, but the export records it as `S231_SSPC:finalAttribute`. CXF keeps `final` on values (`gain(final k=k)` gives `S231:isFinal`), and that one is still compared. | `abs(u(final unit="K"))` in VariableModification |
| `finalOnDeclarations` | nothing any more: `final` on declarations is now `S231:isFinal` | `final parameter Real TOutHigLimCutHig` in Enable |
| `siTypes` | the type of a `Modelica.SIunits.*` parameter, which is compared as `Real` with the unit, quantity and display unit of the type | `parameter Modelica.SIunits.Area ARound` in ExtendsClause_1 |
| `enumerationDocumentation` | the annotation of an enumeration type | `Documentation` of `G36.Types.CoolingCoil` |
| `classDescriptions` | nothing any more: the description of a class is now `S231:description` | `block Block1 "A block that instantiates nothing"` |
| `constrainedComments` | the annotation of a declaration with `constrainedby`, but for its `Placement`. The description is now recorded. | `con ... constrainedby ...CivilTime "Replaceable block, ..."` in ReplaceableBlock |
| `quantityKinds` | the `quantity`, of which only the QUDT quantity kind is kept, so it is compared by that kind | `quantity="AbsolutePressure"` becomes `quantitykind:Pressure`, and is written back as `"Pressure"`. `"PressureDifference"` is kept, through `qudt:isDeltaQuantity`. |
| `unrecordedAnnotations` | the annotations for library management, dialogs and Modelica translators (`UNRECORDED_ANNOTATIONS`) | `Dialog(group="Gains")` in Parameter2, `defaultComponentName`, `uses` |
| `componentDocumentation` | `Documentation` of a component (CXF keeps it for classes) | MisplacedInfoWithComponent |
| `cdlEntries` | the `__cdl` entries that have no CXF property (`RECORDED_CDL_ENTRIES` lists those that do) | `__cdl(connection(hardwired=true), trend(...))` in MyController |
| `connectionComments` | the description and annotation of a `connect` clause, such as its `Line`: CXF records only the two connectors (`S231:isConnectedTo`) | `connect(add2.y, y) annotation (Line(points={{12,0},{120,0}}, ...))` in MyController |
| `propagatedPointlists` | whether `S231:generatePointlist` of an instance is its own or comes from `propagate()` of the class, and the other entries of `propagate()`. The flags of an instance are compared as a set. | `propagate(instance="subCon1", generatePointlist=false)` next to subCon1's own `true` in MyControllerWithExportAnnotation1 |
| `arrayConnections` | whether a connection of several array elements is one `connect` clause or one per element: the export of `lbl-srg/modelica-json#357` records one `S231:isConnectedTo` per pair of elements. Both sources are expanded with `lib/connectReference.js`, the module the export uses. | `connect(con[1, :].y, y)` in `#357`'s IndexedArrayConnections |

A rule ignores exactly one kind of loss, wherever it occurs. Exempting whole
fixtures would also hide any other difference in them. To see
everything CXF loses, use `{ cxfLosses: [] }`. If you
find a new loss, add a rule and a test for it in the `CXF_LOSSES` test of
`test_roundtrip.js`. That test fails while a rule has no test.

Some information looks missing from CXF but can still be recovered, so it is
not a loss. For example, the enumeration type of a parameter follows from its
value (`...SimpleController.PI`), and whether something is a parameter follows
from `S231:hasParameter`.

### Profiles

| Profile | Ignores | Use |
|---|---|---|
| `s231` | all `CXF_LOSSES` | What the S231 data carries, graphics included. |
| `lossless` | `quantityKinds` | What the CXF of this package carries. |

## The translator

`lib/cxfToModelica.js` writes the Modelica text directly. The values in CXF
are already Modelica text (expressions are printed by `json2mo` on export),
so there is little to gain from building the simplified `json` first.

Notes on the CXF that the translator reads:
- Units: `fromCxf(node, { context: cxf['@context'] })` in `lib/qudt.js`
  returns the CDL `{ unit, quantity, displayUnit }` of a CXF node. For single
  values, use `qudtToUnit()` and `qudtToQuantity()`. `S231:displayUnit` is
  the CDL string as written.
- `final` on a value is `S231:isFinal` on the node of the modified parameter,
  for example `ex:...gain.k`.
- A package node has the id of its class path, `ex:FromModelica` in
  `FromModelica/package.jsonld`, and two types: `S231:Block` (or
  `S231:ElementaryBlock` in CDL), as master's export, and `S231:Package`.
- The id of the class node is `<within>.<file name>`, and the class name is
  `S231:label`; the two names differ in MyControllerWithPropagate.
- The translator writes a package for a node of type `S231:Package`.
- `S231:graphics` is the `Placement` annotation of a component, and
  `S231:icon` and `S231:diagram` are the arguments of `Icon(...)` and
  `Diagram(...)` of the class.
- `S231:value` is Modelica text, so a string has its quotes, and `W` without
  quotes is the name of a parameter. Strings of annotations have no quotes.

## Running

```bash
npx mocha --timeout 120000 test/test_roundtrip.js     # this suite only
node test/roundtrip/compare.js ORIGINAL.mo OTHER.mo [--profile lossless] [--canonical]
```

Difference paths look like `classes/MyController/.../composition/public/add2/...`.
Elements are keyed by name, extends clauses by `extends <name>`, and
modifications by the modified name. A path stops at the first node that is
missing on one side.

## MisplacedInfoWithEquation

This fixture has no round trip, as it is not valid CDL. Its equation `y2 = k * u` is allowed in Modelica but not in
CDL, whose equation section "can only contain connections and annotations"
(CDL specification, section 7.9 Equations). CXF records only connect clauses,
so the equation is lost. The fixture
exists to test where the parser accepts a `Documentation` annotation.
