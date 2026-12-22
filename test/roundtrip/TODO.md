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

### 3. ~~Connections to one element of an array of blocks (#357)~~ Done 2026-12-18, merged 2026-12-19

`connect(mul[1].y, y[1])`, and slices such as `connect(con[1, :].y, y)`, come
back byte-identical. The local branch `cxf2cdl_roundtrip_357` is merged into
`cxf2cdl_roundtrip`, with upstream master (#357 and #342, among others), and
pushed on 2026-12-21 with d8d137de (see item 4). After the merge, `npm test` passes (1536 passing, 8 pending), and
`byteIdentical.js` gives the same result as in item 1. `withoutLbl.js` and
`simulate.js` have not been run since the merge. What CXF records of these
connections is in `docs/cxf-to-cdl-translation.md`, "Known limits".

### 4. Open the PR for the extra `)` in `S231:graphics` (open question 4)

The fix of `json2mo/graphic.js` (one `)` too many after each
`transformation(...)`) is on the pushed branch `fix/placement-parentheses`,
with no PR yet. Master's CXF can't be translated and parsed without it. Open
the PR against master, and answer open question 4 in obc#174 with its link.
Also open the PR for `fix/getjsons-options` (see `NEXT_STEPS.md`).

2026-12-21: no new PRs; everything goes into #356.
- The `graphic.js` fix and its bracket test were already in #356.
- The `getJsons` check is commit d8d137de on `cxf2cdl_roundtrip` (local, not
  pushed). `npm test` passes on it: 1541 passing, 8 pending, lint clean.
- #393 and #395 (corroleaus) are unrelated to both fixes; left as they are.
- The temporary rebased branches and worktrees are deleted.

`cxf2cdl_roundtrip` pushed 2026-12-21 (d8d137de), with the merge of
#357/#342. Remaining, with Lazlo: add the two fixes to
#356's description, answer obc#174 open question 4 with the link to #356, and
delete `fix/placement-parentheses` and `fix/getjsons-options` (local and on
the fork).

### 5. ~~Test with CXF from another tool~~ Done 2026-12-18

- **Forms of JSON-LD:** `test/test_cxfOtherTools.js` writes every fixture in six
  forms with the `jsonld` library (a new devDependency, already installed by
  `rdflib`). CDL -> CXF -> CDL stays byte-identical in all of them. The
  translator reads them with `lib/jsonld.js`. Before, it only read the compact
  form with prefixes.
- **A non-Modelica tool:** https://github.com/jscott3201/open-control-engine
  (Rust, Apache-2.0). Of the 302 CXF files in its repository, 241 are translated
  to CDL that parses. The others are mostly its invalid test cases, names that
  are reserved words, nested blocks without a class, and conditions with `!`,
  which is not Modelica. Of its 43 G36 sequences that are translated, 16 have
  exactly the components and connections of the class in Buildings. The others
  that were looked at are specialized or have their vectors flattened. Its files
  are not copied here: the tests write the same cases.
- **G36 without any `LBL:` property** (`withoutLbl.js`): 160 of 166 classes are
  equivalent (`behavior` and `fidelity`), and 6 enumerations differ by the order of
  their literals.
- What another tool can write, and how it is read, is in "CXF of other tools" in
  `docs/cxf-to-cdl-translation.md`.

Open, for the comment of item 10, as S231 doesn't record it and it can change
what a controller computes:

- **The order of the literals of an enumeration.** `Integer(x)` and `x < y` depend
  on it. No class of G36 in Buildings 12.1.0 uses `Integer()` on its enumerations.
  The translator warns (`literal-order`).
- **A String parameter bound to another one:** `message=msg` and `message="msg"`
  both become `S231:value "msg"`. It only changes the text of a message.

## Decisions for the maintainers

### 6. ~~G36 sequences that can't be exported (CDL spec 7.10 and 7.4.3)~~ Resolved in Buildings master, checked 2026-12-18

No decision is needed: the library was wrong, and it is fixed.
lbl-srg/modelica-buildings#4907 reported these classes, and
lbl-srg/modelica-buildings#4947 fixed them (merged 2026-12-09, `8646cbec`).
With that commit, the 10 classes that Buildings 12.1.0 can't export are
exported and come back byte-identical (`docs/roundtrip-testing.md`).

- The fix is not in a release yet (the latest is 14.0.0). With 12.1.0, which
  this repository tests against, the 10 classes are still rejected, and
  `simulate.js` still can't compare 4 of the 119 models. They have not been
  simulated with the fixed library.
- To do when a release has the fix: update the version in `CLAUDE.md` and
  `.travis.yml`. The newer library also has `G36.Plants.Chillers`, which this
  branch can't export without lbl-srg/modelica-json#357 (item 3).

### 7. ~~`S231:cdlLineNumStart` / `S231:cdlLineNumEnd` versus `LBL:sourceLine`~~ Done 2026-12-21

The committee cleared the change (Lazlo, 2026-12-21). The export writes
`S231:cdlLineNumStart` and `S231:cdlLineNumEnd` on the class node and on every
component node, block instances included, and no longer `LBL:sourceLine`,
which the translator still reads. The shape of `S231:Block` now has both
properties, and targets block instances with `sh:targetObjectsOf
S231:containsBlock`. The existing shapes said `xsd:decimal`, which an integer
literal doesn't match in SHACL, so all of them are now `xsd:integer`. See
"Source lines" in `docs/cxf-namespaces.md`.

### 8. ~~All packages of `A.B` have the id `ex:A.B.package`~~ Done 2026-12-21

Lazlo approved the change (2026-12-21). The export now gives a package its class
path as id, `ex:A.B.C`. It keeps the type of master's export, `S231:Block`, or
`S231:ElementaryBlock` for the packages of CDL such as `CDL.Reals.Sources`, and
adds the type `S231:Package` (Lazlo, 2026-12-21: keep the typing of the spec,
and add `S231:Package`). The translator still reads the earlier
`ex:A.B.package`. The shape of `S231:Block` also targets `S231:Package`, and
`S231:Package` got the `rdfs:label` "Package" in place of "Block". The draft
comment reports it as done.

**Open, found 2026-12-21 with pyshacl (no inference and RDFS), on
`CXF-Core.jsonld` and all `test/reference/cxf/FromModelica/*.jsonld` against both ttl
files.** Lazlo will decide in a new session:

- ~~Regression of this item: the Constant shape requires `sh:class S231:Block`
  on its owner, and a package was `S231:Package` only.~~ Fixed 2026-12-21: a
  package is again `S231:Block` (or `S231:ElementaryBlock`), and also
  `S231:Package`. Packages have always been class nodes, never instances, as
  CDL can't instantiate a package.
- How block instances are typed. The obc spec (`specification/source/cxf.rst`
  and its example `CustomPWithLimiter.jsonld`), master's export and
  `CXF-Core.jsonld` type an instance with its class only (`gain` a
  `…MultiplyByParameter`), and the class node is an *instance* of
  `S231:ElementaryBlock` or `S231:Block`, not a subclass. modelica-json#320 chose
  the same for enumerations ("punning, as s223"). SHACL follows
  `rdfs:subClassOf` without inference, but not this, so shapes on `S231:Block`
  apply to definitions, not instances. The shape of `S231:Block` reaches
  instances through `sh:targetObjectsOf S231:containsBlock` only. Subclasses
  would move the Block shapes onto instances, which have `hasInstance` and not
  `hasInput`: a redesign. Recommendation so far: keep the spec's pattern, and
  ask in obc#174.
- Elements of arrays from #357 (`u[2]`, `mul[1].u`, `gai[1]`) are reached only
  through `S231:hasInstance`, which has no range. Their connectors fail the
  connector shapes (inverse `hasInput`/`hasOutput`, min 1): 28 violations.
  Block elements like `gai[1]` aren't targeted by the Block shape.
- An instance of an elementary block is typed `ex:Buildings…CDL.Reals.Add`,
  but `CXF-Core.jsonld` defines `S231:Buildings…CDL.Reals.Add`, so in RDF the
  instance doesn't link to its definition. This was already so on master.
- About 700 older violations not related to this (connectors without
  `isOfDataType`, QUDT `sh:class` on units, `xsd:decimal` on `min`/`max`). The
  line properties raise none.

Checked and committed 2026-12-21 with item 7. Without `LBL:`, the packages of CDL
typed `S231:ElementaryBlock`, such as `CDL.Reals.Sources`, were written as blocks,
as they no longer have the id `…package`. The translator then wrote such a node
without any component as a package. Since they are also typed `S231:Package`,
that guess is gone again (`withoutLbl.js` gives the same result for each class,
and `byteIdentical.js` the same as in item 1). `npm test` passes (1543 passing, 8 pending), and `byteIdentical.js`
gives the same result as in item 1.

### 9. Byte-identity relies on `LBL:sourceLayout`

The byte-identical round trip uses the source text in `LBL:sourceLayout`, as
long as the S231 data is the one it was exported with; from the S231 data
alone, the result is equivalent CDL, not the same bytes. That follows mw's
answer to D-4, but state it explicitly in the PR and the issue, so a reviewer
doesn't take it for a shortcut.

### 10. Comment on obc#174

Draft one comment with items 6 to 9, the status of each requirement, and the
question of EQ-2 and EQ-3 (item 11). Show it to Lazlo before posting.

Drafted 2026-12-18 in `/home/lazlo/Desktop/semantics/obc174-comment-draft.md`,
not posted. Lazlo agreed with the proposals for items 8 and 11 (2026-12-21),
and the draft now reports item 7 as done. Before posting: push the branch, and
update the draft with the results of items 3 and 6.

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
