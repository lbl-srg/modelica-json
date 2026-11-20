# CXF → CDL round trip: state and next steps

Written 2026-11-19, at the end of the session that wrote the translator. See
`README.md` in this directory for how the round trip works.

## Where the work is

- **Branch:** `worktree-cxf2cdl-translator`, based on `cxf2cdl_roundtrip`.
  Nothing has been pushed or merged yet. To merge it:
  `git checkout cxf2cdl_roundtrip && git merge worktree-cxf2cdl-translator`.
- **Worktree:** `.claude/worktrees/cxf2cdl-translator` in the main checkout.
  It has an untracked `node_modules` symlink to the main checkout's
  `node_modules`. Don't commit it.
- **Environment:** from the worktree, the paths in `CLAUDE.md` are relative to
  the main checkout. Use absolute paths instead:

  ```bash
  export PATH="/home/lazlo/Desktop/semantics/.node/bin:$PATH"
  export MODELICAPATH="/home/lazlo/Desktop/semantics/.tmp:/home/lazlo/Desktop/semantics/.msl"
  npm test   # 732 passing, 6 pending, and the linter, at the last commit
  ```

### Commits on the branch

| Commit | What |
|---|---|
| `97c61508` | Equivalence check: repeated arguments of the same name (two `propagate(...)`) are no longer merged |
| `2e1b4ee6` | `lib/cxfToModelica.js`, the translator, and seven new `CXF_LOSSES` rules |
| `0248ce34` | Note that `MisplacedInfoWithEquation` is not valid CDL (spec §7.9) |
| `91da5bed` | The translator writes `Placement`; new profile `graphics`; loss rule `connectionComments` |
| `d385870f` | `json2mo/graphic.js`: one `)` too many after each `transformation(...)`, which broke `-o modelica`; CXF references corrected |

### Current result

Every fixture round-trips under the `behavior`, `fidelity` and `graphics`
profiles, except `MisplacedInfoWithEquation`. That fixture is invalid CDL: its
equation `y2 = k * u` is not a connect clause, and CXF records only connect
clauses. It is listed in `known-gaps.json` with that reason.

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
   `connect(mul[1].y, y[1])` fails with
   `Cannot find instance mul[1].y. Please check your code and instance names used in connect statements.`
   The error is thrown by `getInstanceNode()` in `lib/cxfExtractor.js`, which has
   `// TODO: handle vector connections`. §7.10 allows connecting elements of
   vector connectors.
2. **An attribute set with `fill` is dropped.**
   `parameter Real VSet_flow[n](final unit=fill("m3/s", n)) = fill(0.1, n)`
   arrives in CXF with no unit. The cause is `addAttributesToNode()` in
   `lib/cxfExtractor.js`, which skips values starting with `fill` (it has a TODO
   for it). This example is from the specification itself (§7.7.2).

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

### Decisions for the user

1. **`PressureDifference` can change behavior, but the `quantityKinds` loss
   rule treats it as harmless.** CXF maps both `quantity="PressureDifference"`
   and `quantity="AbsolutePressure"` to `quantitykind:Pressure`
   (`MODELICA_TO_QUDT_QK` in `lib/qudtVocab.js`), because QUDT v3.1.11 has no
   `PressureDifference` quantity kind. Only `Pressure` and `GaugePressure`
   exist. But §7.7.4 uses the quantity to set the default value of a removed
   `RealInput` with `unit="Pa"` and no `__cdl(default)`: 0 Pa for
   `PressureDifference`, 101325 Pa otherwise. §7.17.1 also uses the quantity
   to reject connecting a `PressureDifference` to an `AbsolutePressure`. One
   option is to also keep the CDL quantity string in CXF.
   `TemperatureDifference` has its own QUDT kind and is not affected.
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

1. **Add fixtures** (no code changes needed). Each new `.mo` in
   `test/FromModelica` also needs its references in `test/reference/` (`json`,
   `raw-json`, `cxf`, ...), since `test_parser.js` compares all of them. The
   fixtures needed:
   - the constructs under "Not covered by a fixture";
   - a valid `extends` of a composite block, with `final` and `redeclare`
     in it. §7.15 has an example:
     `extends Buildings.Controls.OBC.Utilities.PIDWithInputGains(final yMin = 0, final yMax = 1);`
   - the G36 sequence `CoolingCoil`, whose CXF is already in
     `test/reference/cxf/Buildings/Controls/OBC/ASHRAE/G36/AHUs/SingleZone/VAV/SetPoints/`.
     It is the only real composite control sequence there. The other files
     in that tree are mostly CDL elementary blocks, which round-trip only
     their interface.
2. **Fix the two export bugs**, after asking the user.
3. **Get the four decisions** from the user.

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
    back as `name=abc`. CXF strips the quotes, and the translator only knows a
    value is a string when the parameter itself is declared `String`.
  - CXF strips `"` from string values, so `\"` arrives as `\`, and the
    translator turns a lone `\` back into `\"`. An original `\n` would come
    back wrong.
  - A class that has only constants is written as a `package`.
  - `S231:isFinal` on the node of an attribute of a sub-component would be
    written as `final u(...)`, not `u(final unit=...)`.

## Probe class

The class used to check the constructs that no fixture covers. Its two
connections of single array elements, `connect(mul[1].y, y[1])` and
`connect(mul[2].y, y[2])`, crash the export, so they were removed before the
rest was checked. With them removed, the round trip differs only in the
`fill` unit (export bug 2) and the `__Buildings` annotation (decisions 3 and 4).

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
