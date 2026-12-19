# TODO: open points of lbl-srg/obc#174

Audit of 2026-12-18 against https://github.com/lbl-srg/obc/issues/174, with
Michael Wetter's comments ("mw:"). Every requirement as he rewrote it has an
implementation and a test (`test/test_cxfToModelica.js`, 93 passing). The items
below are what remains. Each one can be a session of its own. See
`docs/cxf-to-cdl-translation.md`, `docs/cxf-namespaces.md` and `NEXT_STEPS.md`
in this directory for the background.

Items 1 to 5 are code (1 and 2 are done). Items 6 to 9 need a decision from the maintainers;
put them in one comment on obc#174 (item 10).

## Code

### 1. ~~Automate the byte-identical round trip on library code (EQ-1)~~ Done 2026-12-18

`test/roundtrip/byteIdentical.js`, run by hand. All of `Buildings.Controls.OBC`
is byte-identical: 166 class files, 70 `package.mo`, 70 `package.order`.
10 classes can't be exported (not CDL-compliant, see item 6). Results and the
two translator fixes it led to are in `docs/roundtrip-testing.md`.

### 2. Classes that are exported without the source layout

A file that is not encoded in UTF-8, or that stores several classes, comes back
equivalent, but not byte-identical (`docs/cxf-to-cdl-translation.md`, "Known
limits"). Neither occurs in `Buildings.Controls.OBC` of Buildings 12.1.0
(item 1), so the warning stays, and the docs say so. Open only if another
package that is to be exported has such a file: `byteIdentical.js` lists them.

### 3. Connections to one element of an array of blocks (#357)

`connect(mul[1].y, y[1])` can't be exported until
lbl-srg/modelica-json#357 is merged. The translator already reads such
connections. When #357 is merged: merge it here, add a fixture with such a
connection to the EQ-1 test, and remove the item from "Known limits".

### 4. Open the PR for the extra `)` in `S231:graphics` (open question 4)

The fix of `json2mo/graphic.js` (one `)` too many after each
`transformation(...)`) is on the pushed branch `fix/placement-parentheses`,
with no PR yet. Master's CXF can't be translated and parsed without it. Open
the PR against master, and answer open question 4 in obc#174 with its link.
Also open the PR for `fix/getjsons-options` (see `NEXT_STEPS.md`).

### 5. Test with CXF from another tool

The issue puts any S231-conforming CXF in scope. So far only synthetic
examples have been tested (other prefixes and namespaces, expanded IRIs,
`rdflib` re-serialization, no `LBL:` properties). Find or write CXF the way
another tool would (another JSON-LD form: compacted differently, `@graph`
nested, `@list`, typed literals, blank nodes; a CXF produced by a non-Modelica
tool if one exists), and add tests. Check also the CXF of the G36 classes with
every `LBL:` property removed, translated, and compared with
`cdlEquivalence.js` (`behavior` profile).

## Decisions for the maintainers

### 6. G36 sequences that can't be exported (CDL spec 7.10)

`Controller`, `Economizers.Controller` and
`Economizers.Subsequences.Modulation` of `G36.AHUs.SingleZone.VAV` connect
input connectors of instances together, and so do 3 classes of
`Utilities.PIDWithAutotuning` (`AutoTuner.AMIGO.PI`, `.PID`,
`TimeConstantDelay`), which `byteIdentical.js` found; `Relay.BaseClasses.TuningMonitor`
has a constant of type `Modelica.Units.SI.Time` (7.4.3). The CDL compliance check, merged from
master, rejects this (spec 7.10), so they can't be exported, and
`simulate.js` can't compare 4 of the 119 models. Either the library or the
rule has to change.

### 7. `S231:cdlLineNumStart` / `S231:cdlLineNumEnd` versus `LBL:sourceLine`

S231 already has properties for the source lines. The export writes
`LBL:sourceLine` because only `LBL:` properties were to be added. The
translator reads both. Ask whether the export should write the S231 ones.

### 8. All packages of `A.B` have the id `ex:A.B.package`

The ids collide between packages. The translator works around it by taking
the name of a package from its label. Ask how a package should be
identified.

### 9. Byte-identity relies on `LBL:sourceLayout`

The byte-identical round trip uses the source text in `LBL:sourceLayout`, as
long as the S231 data is the one it was exported with; from the S231 data
alone, the result is equivalent CDL, not the same bytes. That follows mw's
answer to D-4, but state it explicitly in the PR and the issue, so a reviewer
doesn't take it for a shortcut.

### 10. Comment on obc#174

Draft one comment with items 6 to 9, the status of each requirement, and the
question of EQ-2 and EQ-3 (item 11). Show it to Lazlo before posting.

## Dropped requirements, if they come back

### 11. EQ-2 (funnel) and EQ-3 (`checkModel`)

mw replaced EQ-1 to EQ-4 with byte-identity alone. If anyone wants them back:

- EQ-2: `simulate.js` compares the results with its own check (largest
  difference over the largest magnitude, tolerance 1e-6, events skipped), not
  with BuildingsPy's funnel. Add `--funnel` to call `pyfunnel` from
  `simulate.js` only (nothing in `package.json`), with the tolerances of the
  Buildings regression tests.
- EQ-3: nothing runs OpenModelica's `checkModel` on the output. It could be
  added to `simulate.js`, which already runs OpenModelica in Docker.
