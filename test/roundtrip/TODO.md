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

### 3. ~~Connections to one element of an array of blocks (#357)~~ Done 2026-12-18, to be merged back

Done on the local branch `cxf2cdl_roundtrip_357` (worktree
`../modelica-json-357`), which has upstream master with #357 and #342. It
isn't in this working tree yet. To bring it back, once the other sessions are
finished:

1. `git reset --soft d692aced`. This is the branch's snapshot of the
   uncommitted work of 2026-12-18. It moves only the branch pointer, not the files.
2. Commit the work, then `git merge cxf2cdl_roundtrip_357`, and `npm install`.
3. In `lib/cxfToModelica.js`, which conflicts: take the branch's two lists of
   properties, keep both `unitAttributes()` and `valueOf()`/`checkValues()`, and
   call `unitAttributes(node, context.jsonld)` in `checkValues()`.
4. In `lib/cdlEquivalence.js`, which doesn't conflict but fails otherwise:
   `addSiAttributes()` must use `siTypeAttributes(type)` of
   `lib/modelicaSiTypes.js`, as `qudt.convertToQudt()` is gone.
5. `npm test`, and `node test/roundtrip/byteIdentical.js`.

### 4. Open the PR for the extra `)` in `S231:graphics` (open question 4)

The fix of `json2mo/graphic.js` (one `)` too many after each
`transformation(...)`) is on the pushed branch `fix/placement-parentheses`,
with no PR yet. Master's CXF can't be translated and parsed without it. Open
the PR against master, and answer open question 4 in obc#174 with its link.
Also open the PR for `fix/getjsons-options` (see `NEXT_STEPS.md`).

Prepared 2026-12-18, not pushed. Both branches are rebased onto upstream
master (834ef257), one commit each, and `npm test` passes on both:

| Local branch | Commit | Worktree | To be pushed to |
|---|---|---|---|
| `fix/placement-parentheses-rebased` | 1b3cf596 | `.claude/worktrees/fix-placement` | `fix/placement-parentheses` |
| `fix/getjsons-options-rebased` | a4c50a15 | `.claude/worktrees/fix-getjsons` | `fix/getjsons-options` |

Remaining: force-push both (`--force-with-lease`), open the PRs, and post the
answer to open question 4 with the link. All three need Lazlo's go-ahead.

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

Drafted 2026-12-18 in `/home/lazlo/Desktop/semantics/obc174-comment-draft.md`,
not posted. Before posting: push the branch, and update the draft with the
results of items 3 and 6.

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
