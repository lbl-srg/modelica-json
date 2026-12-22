# CDL → CXF → CDL round trip

The translator from CXF back to CDL must restore the original files byte for
byte (EQ-1 of lbl-srg/obc#174), which `../test_cxfToModelica.js` tests. It
relies on the source layout that the export adds (`LBL:sourceLayout`, see
`../../docs/cxf-namespaces.md`). `byteIdentical.js` checks it on library
code: it exports a package of the Modelica Buildings Library (by default
`Buildings.Controls.OBC`), translates it back, and compares every file. It
needs `MODELICAPATH`, so it is run by hand, not by `npm test`; see
`../../docs/roundtrip-testing.md` for its options and the recorded results.

CXF of other tools, and CXF that was changed, is translated from its S231 data.
The controls must then be the same as those of the original CDL, but not the
text. This directory holds the test setup for that, so its tests leave the
layout out (`sourceLayout: false`):

| File | Purpose |
|---|---|
| `../../lib/cdlEquivalence.js` | Decides whether two CDL sources are equivalent ("Level A"): it parses both, normalizes them into a canonical form, and compares the forms. |
| `../test_roundtrip.js` | Tests the equivalence check, then runs the round trip for every fixture. |
| `known-gaps.json` | Fixtures whose round trip is known not to be equivalent yet, and why. |
| `cases/` | Handwritten sources used by the tests of the equivalence check. |
| `compare.js` | Compares two files from the command line. |
| `withoutLbl.js` | Compares the classes of a library after a round trip without any `LBL:` property. Run by hand. |
| `../test_cxfOtherTools.js` | Translates CXF as another tool writes it: other forms of JSON-LD, and S231 data that this package doesn't export. |

## Levels

- **A (here):** the round-tripped CDL is equivalent to the original. Both are
  parsed with this package's parser, and the comparison ignores what doesn't
  change a class. Nothing is simulated.
- **B (planned, once the translator passes Level A for the flat fixtures):**
  CXF(CDL'(CXF(x))) is graph-isomorphic to CXF(x). It needs no new
  dependencies, since `rdflib` is already one.
- **C (`simulate.js`, optional):** simulate the validation models of real
  sequences, once as they are and once with the round-tripped sequences, and
  compare every variable. See "Simulation" below. It needs Docker, and isn't
  part of `npm test`. Level A is stricter for what the fixtures cover; Level C
  tests real sequences, which the fixtures don't cover.

To set up the environment and run the tests, see `CLAUDE.md` at the root of
the repository.

## What "equivalent" means

`lib/cdlEquivalence.js` documents its rules at the top. In short, it ignores:

- the annotations of the profile, and descriptions if the profile says so,
- the order of declarations, modifications, annotation arguments and equations,
- the direction of `connect`,
- `Real a, b;` written as two declarations,
- `x(u.unit="K")` written as `x(u(unit="K"))`,
- whitespace and the spelling of numbers (`+1` is `1`),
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
have. These losses are named rules in `CXF_LOSSES`, and all built-in profiles ignore all of them (`cxfLosses`). None of them changes
what a controller computes:

| Rule | CXF drops | Example |
|---|---|---|
| `finalOnAttributes` | `final` on attributes (`unit`, `min`, ...). CXF keeps `final` on values (`gain(final k=k)` gives `S231:isFinal`), and that one is still compared. | `abs(u(final unit="K"))` in VariableModification |
| `finalOnDeclarations` | `final` on declarations | `final parameter Real TOutHigLimCutHig` in Enable |
| `siTypes` | the type of a `Modelica.SIunits.*` parameter, which is compared as `Real` with the unit, quantity and display unit of the type | `parameter Modelica.SIunits.Area ARound` in ExtendsClause_1 |
| `arrayAttributes` | the attributes `unit`, `quantity`, `displayUnit`, `min`, `max` and `nominal` whose value is `fill(...)` | `uCO2[nZon](final unit=fill("1", nZon))` in Title24.SumZone of G36 |
| `enumerationDocumentation` | the annotation of an enumeration type | `Documentation` of `G36.Types.CoolingCoil` |
| `classDescriptions` | the description of a class (not of an enumeration type) | `block Block1 "A block that instantiates nothing"` |
| `constrainedComments` | the description and annotation of a declaration with `constrainedby` | `con ... constrainedby ...CivilTime "Replaceable block, ..."` in ReplaceableBlock |
| `quantityKinds` | the `quantity`, of which only the QUDT quantity kind is kept, so it is compared by that kind | `quantity="PressureDifference"` becomes `quantitykind:Pressure` in ParameterWithAttributes |
| `unrecordedAnnotations` | the annotations of the categories `documentation` (but `Documentation`), `dialog` and `toolHints` (`UNRECORDED_ANNOTATIONS`) | `Dialog(group="Gains")` in Parameter2, `defaultComponentName`, `uses` |
| `componentDocumentation` | `Documentation` of a component (CXF keeps it for classes) | MisplacedInfoWithComponent |
| `cdlEntries` | the `__cdl` entries that have no CXF property (`RECORDED_CDL_ENTRIES` lists those that do) | `__cdl(connection(hardwired=true), trend(...))` in MyController |
| `connectionComments` | the description and annotation of a `connect` clause, such as its `Line`: CXF records only the two connectors (`S231:isConnectedTo`) | `connect(add2.y, y) annotation (Line(points={{12,0},{120,0}}, ...))` in MyController |
| `propagatedPointlists` | whether `S231:generatePointlist` of an instance is its own or comes from `propagate()` of the class, and the other entries of `propagate()`. The flags of an instance are compared as a set. | `propagate(instance="subCon1", generatePointlist=false)` next to subCon1's own `true` in MyControllerWithExportAnnotation1 |
| `arrayConnections` | whether a connection of several array elements is one `connect` clause or one per element: the export of `lbl-srg/modelica-json#357` records one `S231:isConnectedTo` per pair of elements. Both sources are expanded with `lib/connectReference.js`, the module the export uses. | `connect(con[1, :].y, y)` in `#357`'s IndexedArrayConnections |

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
- A package node has the id of its class path, `ex:FromModelica` in
  `FromModelica/package.jsonld`, and two types: `S231:Block` (or
  `S231:ElementaryBlock` in CDL), as master's export, and `S231:Package`. Exports before
  2026-12-21 gave it the id `ex:<within>.package` and the type `S231:Block`.
- The id of the class node is `<within>.<file name>`, and the class name is
  `S231:label`; the two names differ in MyControllerWithPropagate.
- The translator writes a package for a node of type `S231:Package` or with
  the id `ex:<within>.package`, and for a class that has constants only.
- `S231:graphics` is the `Placement` annotation of a component, and
  `S231:icon` and `S231:diagram` are the arguments of `Icon(...)` and
  `Diagram(...)` of the class.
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

## Simulation (Level C)

`simulate.js` checks that the round-tripped sequences of a package (by
default `Buildings.Controls.OBC.ASHRAE.G36`) still compute the same. It

1. exports each class of the package to CXF with `app.js`, one file at a
   time, and translates the CXF back with `lib/cxfToModelica.js`. It passes
   `test/reference/cxf-core/CXF-Core.jsonld` and the CXF of the other sequences as
   the `library`, from which the translator takes the types of parameters that
   a sequence sets in its components;
2. writes the translated blocks into a package `RoundTrip` that mirrors the
   library, so `Buildings.Controls.OBC.ASHRAE.G36.X` becomes
   `RoundTrip.Controls.OBC.ASHRAE.G36.X`. Relative class names, which CXF
   keeps as written (`@type ex:CDL.Reals.Add`), are made fully qualified
   first, since they only resolve where the original class is;
3. copies each validation model of the package (each model in a
   `Validation` package that has an `experiment` annotation) into `RoundTrip`,
   with the sequences that it instantiates replaced by their round trips. The
   parameters and input signals are the ones the library authors chose;
4. simulates the original and the copy with OpenModelica, and compares every
   variable of the two results, protected ones included (`-emit_protected`).

Without `--deep`, a round-tripped sequence still instantiates the original
sub-sequences, so a difference points at the sequence of the validation
model. With `--deep`, every sequence is round-tripped, as a whole library
translated from CXF would be.

Run it from the repository root, with the environment of `CLAUDE.md`, and
with access to Docker:

```bash
node test/roundtrip/simulate.js                 # all of G36, about 20 minutes with --jobs 4
node test/roundtrip/simulate.js --deep
node test/roundtrip/simulate.js --filter 'SetPoints.Validation.CoolingCoil$'
```

| Option | Default | Meaning |
|---|---|---|
| `--package` | `Buildings.Controls.OBC.ASHRAE.G36` | The package whose sequences and validation models are used |
| `--filter` | | A regular expression on the names of the validation models |
| `--deep` | off | Round-trip the sub-sequences too |
| `--jobs` | 3 | Simulations at a time |
| `--tol` | `1e-6` | The largest difference of a variable, relative to its largest magnitude in the original |
| `--work` | `$TMPDIR/cdl-roundtrip-simulation` | The working directory: CXF, `RoundTrip`, results and `report.json` |
| `--image` | `openmodelica/openmodelica:v1.27.1-minimal` | The Docker image |
| `--force` | off | Simulate the original models again, instead of using the results of an earlier run |
| `--dry` | off | Write `RoundTrip`, and stop |

The environment variable `DOCKER` replaces the `docker` command, and
`CXF_TRANSLATOR` replaces the translator, for example with a copy that has a
planted bug.

The libraries of `MODELICAPATH` are mounted read-only into the container,
each as `<name> <version>`. omc loads a library by version only under that
name, and a clone of the Modelica Standard Library is named `Modelica`.

Each validation model gets one of these results:

- `same`: every variable is within the tolerance.
- `differs`: a variable differs, or exists in only one of the results.
- `roundtrip-fails`: the round trip does not parse, build or simulate. A
  sequence that omc can't parse is found before simulating, since one such
  file would keep omc from loading all of `RoundTrip`.
- `original-fails`: the original does not simulate, so nothing is compared.

The comparison skips variables whose name starts with `$`, such as
`$whenCondition12`. OpenModelica makes them, and numbers them in the order
of the equations, which the round trip changes. It also skips the points of
an event, where a variable has two values at the same time.

### Results

See `NEXT_STEPS.md`.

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
