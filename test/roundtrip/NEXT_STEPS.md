# CXF → CDL round trip: state and next steps

**2026-12-14: requirements of lbl-srg/obc#174.** The translator now meets the
comments of Michael Wetter in the issue: byte-identical round trip, command
line, packages, recursive resolution, automatic placement, and line numbers in
messages. See `docs/cxf-to-cdl-translation.md`. Open points for the maintainers:

- (Done 2026-12-21, TODO.md item 7.) S231 already has `S231:cdlLineNumStart` and `S231:cdlLineNumEnd`. The export
  writes `LBL:sourceLine` instead, as only `LBL:` properties were to be added.
  The translator reads both.
- All packages of `A.B` have the same identifier, `ex:A.B.package`.
- Three sequences of Buildings 12.1.0 can't be exported to CXF since the check
  of CDL compliance was merged from master: `Controller`,
  `Economizers.Controller` and `Economizers.Subsequences.Modulation` of
  `G36.AHUs.SingleZone.VAV`. They connect input connectors of instances
  together, which the check rejects (7.10). Either the library or the rule has
  to change. Until then, `simulate.js` can't compare 4 of the 119 models.

The rest of this file is older. Last updated 2026-12-08. See `README.md` in this directory for how the round
trip works, and `CLAUDE.md` at the repository root for the environment.

## Where the work is

- **Branch:** `cxf2cdl_roundtrip`, which is the draft PR
  `lbl-srg/modelica-json#356`. The translator, `lib/cxfToModelica.js`, is
  merged into it.
- `npm test`: 815 passing, 8 pending, lint clean.

### Current result

Every fixture round-trips under the `behavior`, `fidelity`, `graphics` and
`lossless` profiles, except `MisplacedInfoWithEquation`. That fixture is
invalid CDL: its equation `y2 = k * u` is not a connect clause, and CXF
records only connect clauses. It is listed in `known-gaps.json` with that
reason.

With the `LBL:` and `S231_SSPC:` properties removed from the CXF references,
which master's export doesn't write, every fixture still matches under the
`behavior` and `fidelity` profiles. See "Without the LBL and S231_SSPC
properties" below for what probes outside the fixtures lose.

## Upstream PRs that this branch depends on

Checked 2026-12-08 by exporting probe classes with each PR and translating
them with this branch.

| PR | State | What it means here |
|---|---|---|
| `#342` QUDT mapping (ours) | Merged (2026-12) | Renames the literal fallbacks `S231:unit` and `S231:quantity` to `S231:hasUnit` and `S231:hasQuantityKind`. This branch uses `#342`'s `lib/qudt.js` and ttl. The translator still reads the old names. The attributes of the Modelica SI types are in `lib/modelicaSiTypes.js`. |
| `#349` class description and `final` (merged) | In master | Master writes `S231:description` on a class and `S231:isFinal` on declarations, so `S231_SSPC:description` and `S231_SSPC:isFinal` in `lib/s231ClassesProperties-ext.ttl` are redundant. The translator already reads both. |
| `#357` indexed and sliced array connections | Merged (2026-12-14) | Merged here; see below. |
| `#320` data type of enumeration parameters | Open | Its export writes `S231:isOfDataType ex:<enumeration>` for a parameter without a value, and the translator reads it, so the type no longer needs to be guessed. Checked with `parameter ...G36.Types.VentilationStandard venStd;`. |
| `fix/placement-parentheses` (ours, to open) | Branch pushed | The `json2mo/graphic.js` fix (one `)` too many after each `transformation(...)`) and the bracket test, split out of this PR. Master's CXF can't be translated and parsed without it. |
| `fix/getjsons-options` (ours, to open) | Branch pushed | `getJsons` throws on the former positional arguments. Any `getJsons(moFiles, 'cxf', ...)` left here must become `getJsons(moFiles, { outputFormat: 'cxf', ... })`. |

### Array connections (`#357`)

`#357` writes one `S231:isConnectedTo` per pair of array elements, using
`lib/connectReference.js`. For example, `connect(con[1, :].y, y)` becomes
`con[1,1].y` to `y[1]`, `con[1,2].y` to `y[2]`, and so on. Three changes line
this branch up with it:

1. **Ids of array elements.** The export names an element `mul[1].y`, which
   the JSON-LD serializer leaves as a full IRI, `http://example.org#P.B.mul%5B1%5D.y`.
   The translator now shortens every id with the prefixes of the `@context`
   and decodes the percent escapes (`normalizeIds()`). Before, it threw
   `The connector ... is not in the class`.
2. **Slices come back one connection per element.** The new loss
   `CXF_LOSSES.arrayConnections` in `lib/cdlEquivalence.js` expands the
   connect clauses of both sources with `getConnectionPairs()` of
   `lib/connectReference.js`, the module the export uses. A connection that
   the export keeps as written is kept as written, such as a whole array
   whose size is a parameter that isn't final (`connect(u, gai.u)` with
   `parameter Integer n`). `lib/connectReference.js` is a byte-for-byte copy
   of `#357`'s file, so when the branch is rebased onto a master that
   includes `#357`, git merges the two identical copies without a conflict.
   If `#357` changes the file before it merges, copy it again.
3. **`each`.** CXF doesn't record `each`, so `con[2,3](each k=1)` came back
   as `con[2,3](k=1)`, which is invalid Modelica. The translator now writes
   `each` when a component is an array and the value is a scalar: a literal,
   or an expression of the class's scalar parameters, enumeration literals
   and functions other than `fill`, `cat` and the like. `k={2, 3}` and
   `k=ks`, with `ks` an array parameter, get no `each`. G36 has no `each`
   modification, so the simulation could not find this.

`#357`'s fixture `IndexedArrayConnections.mo` matches under the `behavior`,
`fidelity` and `graphics` profiles when its CXF reference from `#357` is
translated. When `#357` is merged, it becomes a round-trip fixture here
without further changes.

**Naming: this branch uses `#357`'s names for array elements** (decided
2026-12-08). An element is named as in Modelica, `blk[1]` and `con[1,2].y`,
with a percent-escaped IRI, and the declaration keeps its dimensions in
`S231:label` (`blk[n]`), `S231:isArray`, `S231:numberDimensions` and
`S231:sizeOfDimensions`. `#328`'s flattened names (`blk_1`) are not
supported: `blk_1` can't be told apart from a component that is really
named `blk_1`, and it doesn't write back to `blk[1]`.

Still open for `#357`:

- The ids of array elements (`%5B1%5D`) are an open question on the PR, for
  JoelBender. If they change, `normalizeIds()` may need to change too.

### Without the LBL and S231_SSPC properties

This branch's export adds `LBL:` and `S231_SSPC:` properties
(`lib/s231ClassesProperties-ext.ttl`), which make the `lossless` profile
pass. Master's export doesn't write them. A probe exported by master and
translated by this branch loses:

- **`propagate(instance="a", generatePointlist=false)`.** Master's export
  drops a propagate with `false` entirely, so the translator has nothing to
  restore. It changes the point list, not the computation.
- **Quotes in string values.** The export removes `'` and `"`, so
  `"Bad 'x' value"` comes back as `"Bad x value"`. A backslash is ambiguous:
  the translator reads a lone `\` as `\"`, so `"Line\nnext"` comes back as
  `"Line\"nnext"`.
- **`final` on an attribute of a component.** `gai(u(final unit="K"))` comes
  back as `gai(u(unit="K"))`.

If the maintainers don't accept the `LBL` and `S231_SSPC` namespaces, each
of these needs a `CXF_LOSSES` rule or a change to the export, which needs a
decision from the user.

### Rebase checklist, once `#342` is merged

- [x] Rebase onto master (merged instead). Take `#342`'s `lib/qudt.js`, `lib/qudtVocab.js`
      and ttl, so that the translator reads `S231:hasUnit` and
      `S231:hasQuantityKind`.
- [ ] Use the options object in every `getJsons` call.
- [x] Remove `S231_SSPC:description` and `S231_SSPC:isFinal` (`#349`).
- [ ] Regenerate the references that have absolute paths in
      `fullMoFilePath`: `test/reference/{json,objects}/FromModelica/{CdlConstructs,CoolingCoil,ExtendsClause_5}.json`.
- [ ] Copy `test/reference/cxf-core/CXF-Core.jsonld` over the root
      `CXF-Core.jsonld`.
- [ ] Decide whether `CLAUDE.md` belongs in the upstream PR.
- [x] If `#357` is merged first, check that `lib/connectReference.js` is
      identical, and add `IndexedArrayConnections` to the round trip.

## Audit against the CDL specification

On 2026-11-19 each construct of the CDL specification, section 7
(https://obc.lbl.gov/specification/cdl.html), was checked against the
fixtures in `test/FromModelica`. Constructs with no fixture were exported in a
probe class (see the end of this file) and run through the translator.

### Covered by a fixture that round-trips

- Parameters and constants of type Integer, Boolean and Real, enumeration
  types, and enum-valued parameters (§7.4).
- The Real attributes `quantity`, `unit`, `displayUnit`, `min`, `max` and
  `nominal`.
- 1-D and 2-D parameter arrays, iterators (including the 2-D form), `fill`
  and `cat`.
- `and`, `or`, `not`, `abs`, `min` and `max` in parameter expressions.
- `final` in a modification.
- Conditional instances and their connections. `__cdl(default=...)` for Real
  and Integer inputs (§7.7.4).
- Point-list annotations (§7.7.5): `generatePointlist` and `controlledDevice`
  on a class and on an instance, `propagate` (including a dotted instance),
  `connection(hardwired)` and `trend`.
- All six connector types (§7.8).
- Nested composite blocks and connections (§7.10, §7.12).
- `Documentation`, `Placement`, `Icon` and `Diagram` (§7.11).
- `replaceable`, `constrainedby` with bindings, and `redeclare` with
  parameters (§7.14).
- `__cdl(semantic(...))` (§7.17.2). CXF drops it, see decision 3.

### Not covered by a fixture, but the probe round-trips them

- A `String` parameter, and the `unbounded` attribute.
- Relations (`>`, `>=`), `div`, `mod`, `floor`, `sum` and `size` in parameter
  expressions (§7.7.1, §7.7.2).
- An instance array `mul[n](k={2, 3})`, a connector array `u[n]`, and a
  connection of a whole array, `connect(u, mul.u)` (§7.4.4, §7.8).
- `__cdl(default=true)` on a Boolean input, and `Evaluate=true`.

### Export bugs: valid CDL that breaks

1. **Connecting one element of an array crashes the CXF export.**
   `connect(mul[1].y, y[1])` fails on master with
   `Cannot find instance mul[1].y. Please check your code and instance names used in connect statements.`
   §7.10 allows connecting elements of vector connectors.
   - **Upstream PR:** `lbl-srg/modelica-json#357` fixes it, for both
     `mul[1].y` and `y[1]`, and also slices such as `con[1, :].y` (checked
     2026-12-08). `#354`, which these notes named before, is no longer open.
     See "Array connections" above.
2. **An attribute set with `fill` is dropped.**
   `parameter Real VSet_flow[n](final unit=fill("m3/s", n)) = fill(0.1, n)`
   arrives in CXF with no unit. The cause is `addAttributesToNode()` in
   `lib/cxfExtractor.js`, which skips values starting with `fill` (it has a TODO
   for it). This example is from the specification itself (§7.7.2).
   - **Upstream status:** No PR yet; tracked by open `lbl-srg/modelica-json#232`.

Fixing either one changes the CDL → CXF output. That was done once with the
user's go-ahead (`graphic.js`). Ask first.

### Fixtures that are not valid CDL

- `ExtendsClause_1` and `ExtendsClause_4` extend
  `Buildings.Controls.OBC.CDL.Reals.PID`, which is an elementary block. §7.15
  says an `extends` "must reference a composite block". So no valid `extends`
  is tested. `final` and `redeclare` inside an `extends` appear only in
  `ExtendsClause_2`, which has no CXF, because it has two `extends`.
- `ParameterWithAttributes` uses `start`, `fixed` and `stateSelect`, which
  §7.4.1.1 excludes from CDL.
- `MisplacedInfoWithEquation`: an equation other than a connect clause (§7.9).
- `ExtendsClause_2` and `ExtendsClause_3`: two `extends`. The export rejects
  them on purpose (`checkValidCdl()`), and `test_parser.js` checks that.

### Change to the CXF export, to discuss with the maintainers

**`PressureDifference` is now exported with `qudt:isDeltaQuantity true`**
(2026-11-20, on this branch). Before, CXF mapped both
`quantity="PressureDifference"` and `quantity="AbsolutePressure"` to
`quantitykind:Pressure` (`MODELICA_TO_QUDT_QK` in `lib/qudtVocab.js`),
because QUDT has no `PressureDifference` quantity kind. The translator could
only write `quantity="Pressure"` back, and the `quantityKinds` loss rule
treated that as harmless.

It isn't harmless. §7.7.4 sets the default of a removed `RealInput` with
`unit="Pa"` and no `__cdl(default)` from the quantity: 0 Pa for a
`PressureDifference`, 101325 Pa otherwise. Buildings v12.1.0 has no
`__cdl(default)` in `Controls/OBC`, and four conditional `PressureDifference`
inputs with no default, all in G36 AHU controllers: `dpBui` and `dpMinOutDam`
in `AHUs/MultiZone/VAV/Controller.mo`, `dpMinOutDam` in
`AHUs/MultiZone/VAV/Economizers/Controller.mo`, and `dpBui` in
`AHUs/SingleZone/VAV/Controller.mo`. After a round trip, a removed one would
default to 101325 Pa instead of 0 Pa. §7.17.1 also uses the quantity to catch
a `PressureDifference` connected to an absolute pressure.

What changed:

- `lib/qudtVocab.js`: `DELTA_QUANTITIES` lists the quantities whose QUDT
  kind doesn't record that they are a difference. Only `PressureDifference`
  is listed. `TemperatureDifference` has its own kind, so it isn't.
- `lib/cxfExtractor.js` and `toCxf()` in `lib/qudt.js` add
  `qudt:isDeltaQuantity true` next to `qudt:hasQuantityKind`.
  `fromCxf()` reads it back, so the translator writes `PressureDifference`.
- `lib/s231ClassesProperties.ttl` allows `qudt:isDeltaQuantity`
  (`xsd:boolean`) on the four shapes that allow `qudt:hasQuantityKind`.
- `lib/cdlEquivalence.js`: the `quantityKinds` rule no longer equates
  `PressureDifference` with `Pressure`.
- References: `test/reference/cxf/FromModelica/ParameterWithAttributes.jsonld`
  and `test/reference/cxf-core/CXF-Core.jsonld`.

Why this property: QUDT defines `qudt:isDeltaQuantity` (schema 3.5.3) as a
boolean that marks a `qudt:Quantity` as a change or interval, not an absolute
value. The description of `quantitykind:GaugePressure` says a quantity of
that kind "would typically also assert" it. `GaugePressure` itself was not
used, because not every pressure difference is relative to the atmosphere (a
pressure drop across a filter isn't). The CXF nodes aren't typed
`qudt:Quantity`, but they already carry `qudt:hasUnit` and
`qudt:hasQuantityKind`.

Questions for the maintainers: Is this acceptable in CXF, or should it be
an `S231` property? Should `TemperatureDifference` also get the flag, for
consistency, even though its kind already says it?

### Decisions for the user

1. **`PressureDifference`**: resolved by the export change above.
2. **§7.14 says `replaceable`, `constrainedby` and `redeclare` "must be
   evaluated and removed (absent from CXF)".** The export keeps them as
   `S231:isReplaceable`, `S231:constrainedBy` and `S231:redeclare`, and the
   translator relies on them. Either the export or the specification is out
   of step.
3. **Metadata that CXF doesn't record:** `__cdl(InstanceInReference=false)`
   and `__cdl(ValueInReference=false)` (§7.11), semantic information
   `__cdl(semantic(...))` (§7.17.2), and `__Buildings(semantic(...))`. The
   `cdlEntries` loss rule treats the `__cdl` ones as allowed losses. Should
   CXF record them?
4. **`__Buildings` is in no category of `ANNOTATION_CATEGORIES`** in
   `lib/cdlEquivalence.js`. So even the `behavior` comparison fails on a class
   with a `__Buildings` annotation. §7.17 says such metadata must not affect
   the computation, so it likely belongs in the `cdl` category. That is a fix
   to the check, with a test in the first part of `test_roundtrip.js`.

Two smaller mismatches between the specification and the export:

- §7.13 makes `__cdl(extensionBlock=true)` an annotation of the extension
  block's class. The export reads it only on an instance, and
  `CustomPWithLimiterExtensionBlock` puts it there.
- The export doesn't reject invalid CDL, such as equations other than connect
  clauses, or an `extends` of an elementary block.

## Next steps

1. **Rebase onto master once `#342` is merged**: see the checklist above.
2. **Open the two split-out PRs** (`fix/placement-parentheses`,
   `fix/getjsons-options`).
3. **Fixtures:** `redeclare` inside a valid `extends` of a composite block is
   still not covered by a valid-CDL fixture.
4. **Export bug 2** (`fill(...)` on attributes) has no PR yet
   (`lbl-srg/modelica-json#232`).
5. **Ask the maintainers** whether the `LBL` and `S231_SSPC` namespaces are
   acceptable (see "Without the LBL and S231_SSPC properties"), and about the
   `PressureDifference` change.
6. **Get decisions 2 to 4** from the user.

Other open items, by priority:

- **`-o modelica` (`json2mo/`) breaks 11 fixtures.** Their simplified-JSON
  references don't print back to the original. Found by printing each
  `test/reference/json/FromModelica/*.json` with `json2mo/storedDefinition.js`,
  then comparing the result with the `.mo` under the `graphics` profile.
  - arrays (`BlockWithArray1`, `BlockWithArray2`): a syntax error at `]`
  - conditional instances (`ConditionalBlock*`, `RemovableInputs`, `Enable`,
    `TestEvaluation_3`): wrong `if` condition and description
  - a class without a description (`CustomPWithLimiterNoDescription`,
    `NoClassComment`, `GainOutputsTwo`): the class name runs into the next
    word
  - `EmptyEquation`: no `end`; `Enumeration1`: missing `;`;
    `ReplaceableBlock`: `constrainedby` printed in the wrong place

  The CXF translator writes Modelica itself, so it isn't affected.
- **Level B** (planned in `README.md`): CXF(CDL′(CXF(x))) is graph-isomorphic
  to CXF(x).
- **Weak spots of the translator** that no fixture tests:
  - A string in a modification of a sub-component, `blk(name="abc")`, comes
    back as `name=abc` unless the translator is given the CXF of the
    sub-component's class as `library` (see "Simulation" below).
  - Modern CXF strips only the enclosing quotes of string literals (preserving
    escapes such as `\"` and `\n` in `S231:value`); legacy CXF stripped every
    `"`, which `quoteValue` still repairs when reading older CXF files.
  - `each` is inferred, not recorded (see "Array connections"). A scalar
    value of another form, such as a function of the class's own type,
    gets no `each`.
  - A class that has only constants is written as a `package`.
  - `S231:isFinal` on the node of an attribute of a sub-component would be
    written as `final u(...)`, not `u(final unit=...)`.

## Simulation of G36 (2026-11-23)

`simulate.js` (see `README.md`, "Simulation") simulates the 119 validation
models of `Buildings.Controls.OBC.ASHRAE.G36` with OpenModelica 1.27.1, once
with the original sequences and once with their round trips, and compares
every variable, protected ones included. All 110 blocks of G36 export,
translate and parse.

| Run | Result |
|---|---|
| Round trip of the sequence of each validation model | 119 of 119 the same, 45,621 variables. 113 identical, the other 6 within 6e-11 (the solver) |
| `--deep`: every sub-sequence round-tripped too | 119 of 119 the same, 45,621 variables. 115 identical, the other 4 within 6e-11 |
| Planted bug: every non-integer value 1% off | 80 of 119 found. The other 39 override or don't use the values. Two of the 39 differed by 1e-4 to 5e-4, which led to the tolerance of 1e-6 |

Translator fixes that the simulation found, which no fixture covered:

1. **A String set in a modification of a component**, as in
   `Assert(message="...")`, came back without its quotes, so the sequences
   with an `Assert` didn't parse. (With the library, 18 of the 120 G36
   classes translate differently.) CXF strips the quotes and doesn't record the type of
   `message`. The translator now takes an optional `library` of CXF documents,
   such as `CXF-Core.jsonld`, which records `message` as `S231:String`.
2. **An enumeration parameter without a value**, such as
   `parameter Types.VentilationStandard venStd;`, came back as `Real`. CXF
   records no type for it: an enumeration type is only known from the value.
   The translator now takes the type from a comparison with an enumeration
   literal (`venStd == Types.VentilationStandard.California_Title_24`) or
   from a binding to a component parameter whose type the library gives. A
   parameter that is used neither way would still come back as `Real`.

For the maintainers, both are gaps of CXF: it doesn't record the data type of
an enumeration parameter without a value, and it keeps the values of
`String` modifications without quotes. Two more were found:

- **Relative class names stay relative.** In `TrimAndRespond`,
  `CDL.Reals.Sources.Constant resAmoCon` is exported as
  `@type ex:CDL.Reals.Sources.Constant`, not
  `ex:Buildings.Controls.OBC.CDL.Reals.Sources.Constant`. In RDF these are two
  different classes, and only Modelica lookup from the original package
  tells that they are the same. `simulate.js` resolves them when it moves a
  class into `RoundTrip`. The translator writes them back as they are, which
  is correct where the class is.
- **Single quotes are removed from strings.** `message="Trim amount 'triAmo'
  ..."` arrives in CXF as `Trim amount triAmo ...`. This only changes the text
  of an alarm message.

What the simulation doesn't test: values that the validation models override,
and branches that they don't reach (39 of 119 models did not notice the
planted bug). Level A covers those for the fixtures.

## Probe class

The class used to check the constructs that no fixture covers (2026-11-19).
Its two connections of single array elements, `connect(mul[1].y, y[1])` and
`connect(mul[2].y, y[2])`, crash master's export, so they were removed before
the rest was checked. With them removed, the round trip differs only in the
`fill` unit (export bug 2) and the `__Buildings` annotation (decisions 3 and 4).
With `#357`'s export, the two connections round-trip.

```modelica
block Probe "Constructs of CDL that no round-trip fixture covers"
  parameter Integer n = 2 "Number of inputs";
  parameter String nam = "abc" "A string parameter";
  parameter Real VSet_flow[n](final unit=fill("m3/s", n)) = fill(0.1, n) "Array with attribute by fill";
  parameter Real x(unbounded=true) = 1 "Unbounded";
  parameter Boolean big = n > 1 and div(n, 2) >= 1 "Relation and div";
  parameter Real s = sum(VSet_flow[i] for i in 1:n) + size(VSet_flow, 1) + floor(1.5) + mod(5, 3) "Functions";
  parameter Real anyOut(final unit="1", final min=0, final max=1) = 0.8 "In reference"
    annotation (Evaluate=true, __cdl(ValueInReference=false));
  Buildings.Controls.OBC.CDL.Interfaces.RealInput u[n] "Connector array"
    annotation (__cdl(InstanceInReference=false));
  Buildings.Controls.OBC.CDL.Interfaces.BooleanInput b if big "Removable Boolean input"
    annotation (__cdl(default=true));
  Buildings.Controls.OBC.CDL.Interfaces.RealOutput y[n] "Output array";
  Buildings.Controls.OBC.CDL.Reals.MultiplyByParameter mul[n](k={2, 3}) "Instance array";
equation
  connect(u, mul.u);
  connect(mul[1].y, y[1]);
  connect(mul[2].y, y[2]);
  annotation (__Buildings(semantic(metadataLanguageDefinition="Brick 1.3 text/turtle" "https://brickschema.org/ontology/1.3")));
end Probe;
```

To export it: put it in an empty directory, then run
`node <repo>/app.js -f Probe.mo -o cxf -d out` from that directory, with the
environment above.
