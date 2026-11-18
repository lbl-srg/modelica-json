# CDL → CXF → CDL round trip

The goal is a translator from CXF back to CDL whose output controls are the
same as those of the original CDL. They don't need to be byte-for-byte
identical. This directory holds the test setup for it:

| File | Purpose |
|---|---|
| `../../lib/cdlEquivalence.js` | Decides whether two CDL sources are equivalent ("Level A"): it parses both, normalizes them into a canonical form, and compares the forms. |
| `../test_roundtrip.js` | Tests the equivalence check, then runs the round trip for every fixture. |
| `known-gaps.json` | Fixtures whose round trip is known not to be equivalent yet, and why. |
| `cases/` | Handwritten sources used by the tests of the equivalence check. |
| `compare.js` | Compares two files from the command line. |

## Levels

- **A (here):** the round-tripped CDL is equivalent to the original. Both are
  parsed with this package's parser, and the comparison ignores what doesn't
  change a class. Nothing is simulated.
- **B (planned, once the translator passes Level A for the flat fixtures):**
  CXF(CDL'(CXF(x))) is graph-isomorphic to CXF(x). It needs no new
  dependencies, since `rdflib` is already one.
- **C (not planned):** simulate the original and the round trip with the same
  inputs and compare the outputs. That needs a Modelica simulator such as
  OpenModelica, and this package won't depend on one. Level A compares the
  classes themselves, which is stricter than comparing outputs.

To set up the environment and run the tests, see `CLAUDE.md` at the root of
the repository.

## What "equivalent" means

`lib/cdlEquivalence.js` documents its rules at the top. In short, it ignores:

- the annotations of the profile, and descriptions if the profile says so,
- the order of declarations, modifications, annotation arguments and equations,
- the direction of `connect`,
- `Real a, b;` written as two declarations,
- `x(u.unit="K")` written as `x(u(unit="K"))`,
- whitespace and the spelling of numbers,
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

Neither CDL nor its translation to CXF can be changed, so the translator
works with the CXF as it is. Where CXF doesn't record something, no
translator can restore it. These losses are named rules in `CXF_LOSSES`, and
all built-in profiles ignore all of them (`cxfLosses`). None of them changes
what a controller computes:

| Rule | CXF drops | Example |
|---|---|---|
| `finalOnAttributes` | `final` on attributes (`unit`, `min`, ...). CXF keeps `final` on values (`gain(final k=k)` gives `S231:isFinal`), and that one is still compared. | `abs(u(final unit="K"))` in VariableModification |
| `finalOnDeclarations` | `final` on declarations | `final parameter Real TOutHigLimCutHig` in Enable |
| `siTypes` | the type of a `Modelica.SIunits.*` parameter, which is compared as `Real` | `parameter Modelica.SIunits.Area ARound` in ExtendsClause_1 |
| `classDescriptions` | the description of a class (not of an enumeration type) | `block Block1 "A block that instantiates nothing"` |
| `constrainedComments` | the description and annotation of a declaration with `constrainedby` | `con ... constrainedby ...CivilTime "Replaceable block, ..."` in ReplaceableBlock |
| `quantityKinds` | the `quantity`, of which only the QUDT quantity kind is kept, so it is compared by that kind | `quantity="PressureDifference"` becomes `quantitykind:Pressure` in ParameterWithAttributes |
| `unrecordedAnnotations` | the annotations of the categories `documentation` (but `Documentation`), `dialog` and `toolHints` (`UNRECORDED_ANNOTATIONS`) | `Dialog(group="Gains")` in Parameter2, `defaultComponentName`, `uses` |
| `componentDocumentation` | `Documentation` of a component (CXF keeps it for classes) | MisplacedInfoWithComponent |
| `cdlEntries` | the `__cdl` entries that have no CXF property (`RECORDED_CDL_ENTRIES` lists those that do) | `__cdl(connection(hardwired=true), trend(...))` in MyController |
| `connectionComments` | the description and annotation of a `connect` clause, such as its `Line`: CXF records only the two connectors (`S231:isConnectedTo`) | `connect(add2.y, y) annotation (Line(points={{12,0},{120,0}}, ...))` in MyController |
| `propagatedPointlists` | whether `S231:generatePointlist` of an instance is its own or comes from `propagate()` of the class, and the other entries of `propagate()`. The flags of an instance are compared as a set. | `propagate(instance="subCon1", generatePointlist=false)` next to subCon1's own `true` in MyControllerWithExportAnnotation1 |

A rule ignores exactly one kind of loss, wherever it occurs. Exempting whole
fixtures in the ledger would also hide any other difference in them. To see
everything CXF loses, use `{ ...PROFILES.graphics, cxfLosses: [] }`. If you
find a new loss, add a rule and a test for it in the `CXF_LOSSES` test of
`test_roundtrip.js`. That test fails while a rule has no test.

Some information looks missing from CXF but can still be recovered, so it is
not a loss. For example, the enumeration type of a parameter follows from its
value (`...SimpleController.PI`), and whether something is a parameter follows
from `S231:hasParameter`.

### Profiles: what is removed

| Profile | Removes | Use |
|---|---|---|
| `behavior` | annotations in the categories `graphics`, `documentation`, `dialog`, `toolHints` and `cdl`, plus descriptions | Must pass: the controls are the same. |
| `fidelity` | annotations in the `graphics` category only; descriptions are kept | Everything CXF carries but the graphics. |
| `graphics` | nothing | Everything CXF carries, including the `Placement` of the components and the `Icon` and `Diagram` of the class. |

The annotation names in each category are in `ANNOTATION_CATEGORIES`. To
change what is removed:

- **A variant of a profile:** spread it, for example
  `{ ...PROFILES.fidelity, stripAnnotations: annotationsIn('documentation') }`.
- **Remove a new annotation:** add its name to a category.
- **Add a profile:** add an entry to `PROFILES`. `test_roundtrip.js` runs the
  round trip under every profile, and `known-gaps.json` takes a section per profile.

An annotation that is in no category is kept by every profile.

## The translator's interface

`test_roundtrip.js` looks for `lib/cxfToModelica.js` and skips the round trip
while that file doesn't exist. The module must export:

```js
/**
 * @param {object} cxf - parsed JSON-LD of one CXF file, as in test/reference/cxf/
 * @returns {string} Modelica source of the class, including its 'within' clause
 */
cxfToModelica(cxf)
```

The test reads the committed CXF references (`test/reference/cxf/<fixture>.jsonld`),
so it doesn't depend on running the CDL→CXF direction. Some references have
no `@graph`: a file with a single node is that node.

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
- The package node in `FromModelica/package.jsonld` has the id `ex:package`.
  Its class path is only in `S231:label`.
- The id of the class node is `<within>.<file name>`, and the class name is
  `S231:label`; the two names differ in MyControllerWithPropagate.
- A package is typed `S231:Block`, like a block. The translator writes a
  package for `ex:package`, and for a class that has constants only.
- `S231:graphics` is the `Placement` of a component, with one `)` too many
  after each `transformation(...)` and `iconTransformation(...)`, as in
  `"Placement(transformation(extent={{-10,-10},{10,10}})))"`. The translator
  removes it. `S231:icon` and `S231:diagram` are the arguments of `Icon(...)`
  and `Diagram(...)`, and are balanced.
- String values (of String parameters, `Documentation`, `__cdl` entries) lose
  every `"`, so the escape `\"` arrives as `\`. Descriptions keep their escapes.

## Running

```bash
npx mocha --timeout 120000 test/test_roundtrip.js     # this suite only
node test/roundtrip/compare.js ORIGINAL.mo OTHER.mo [--profile fidelity] [--canonical]
```

Difference paths look like `classes/MyController/.../composition/public/add2/...`.
Elements are keyed by name, extends clauses by `extends <name>`, and
modifications by the modified name. A path stops at the first node that is
missing on one side.

## Ledger: `known-gaps.json`

- A listed fixture that isn't equivalent passes. A listed fixture that **is**
  equivalent fails with "remove it from known-gaps.json", so the list only shrinks.
- The ledger is for what the translator doesn't handle yet. List a gap only
  if you know its cause, for example "the translator does not yet ...".
- Something CXF doesn't record isn't a ledger entry. It is a `CXF_LOSSES`
  rule, see above.

The one entry, `MisplacedInfoWithEquation`, is an exception: the fixture is
not valid CDL. Its equation `y2 = k * u` is allowed in Modelica but not in
CDL, whose equation section "can only contain connections and annotations"
(CDL specification, section 7.9 Equations). CXF records only connect clauses,
so the equation is lost. This changes what the block computes, so it is not a
`CXF_LOSSES` rule, but valid CDL can't lose information this way. The fixture
exists to test where the parser accepts a `Documentation` annotation.

## Loop for an agent

1. Run `npx mocha --timeout 120000 test/test_roundtrip.js` and pick the
   simplest failing fixture. Start with the flat ones (`Block1`, `Parameter*`,
   `MyController`), then conditional instances and arrays, then `extends`,
   `replaceable` and `redeclare`.
2. Make it pass in `lib/cxfToModelica.js`. Don't change `lib/cdlEquivalence.js`
   to make a fixture pass: if the check is wrong, fix it in its own change,
   with a test in the first part of `test_roundtrip.js`.
3. If the information isn't in the CXF at all, confirm that in
   `test/reference/cxf/`, then add a `CXF_LOSSES` rule with a test. Only do
   that if the loss doesn't change what the controller computes. If it does,
   stop and report it: the round trip can't be equivalent, and that decision
   belongs to a person.
4. Run the whole suite and the linter (`npm test`), then commit.
