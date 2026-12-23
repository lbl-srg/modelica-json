# CXF-to-CDL Translator

The translator writes CDL (Modelica source) from CXF. It implements the
requirements of [lbl-srg/obc#174](https://github.com/lbl-srg/obc/issues/174),
whose numbers are given in parentheses.

## Command line

```bash
# A: one file. The composite blocks that it uses are only referenced.
node app.js -i Controller.jsonld -d out

# B: one file, and the composite blocks that it uses, recursively
node app.js -i Controller.jsonld -d out --recursive --cxf-path dir1:dir2

# C: all the CXF files of a directory and its subdirectories
node app.js -i cxf -d out

# D: as C, and the composite blocks of other packages that they use
node app.js -i cxf -d out --recursive --cxf-path dir1
```

| Option | Meaning |
|---|---|
| `--recursive` | Also translate the composite blocks that are used, if their CXF is in `--cxf-path`. |
| `--cxf-path` | Directories in which the CXF of the used classes is looked up. The default is the environment variable `CXFPATH`. Without `--recursive`, these files only give the types of the parameters of the used blocks. |
| `--no-connection-lines` | Don't draw the connections for which the CXF has no line. |

The output is written to `<directory>/modelica/`:

- Each class has its own `.mo` file, at the path given by its identifier (FR-4).
- Each package has a `package.mo` and a `package.order`. A `package.mo` that is
  neither in the CXF nor in the output directory is generated. One that exists
  in the output directory is kept, and its `package.order` is completed.
- If any file can't be translated, nothing is written, and the exit code is 1
  (ER-4).

A class is found by its identifier in the CXF, whatever the names of the files
and directories. It is an error if a class is defined in two files, or
contains itself. Elementary CDL blocks are never translated (FR-12).

For each composite block that is used, the translator reports whether it was
generated, resolved to an existing file (in the output directory or in
`MODELICAPATH`), or left unresolved (FR-11). It warns if the version of the
Modelica Buildings Library in `MODELICAPATH` is not the one that the CXF was
generated against (`LBL:version`, `LBL:uses`).

## Byte-identical round trip (EQ-1)

CDL → CXF → CDL gives the same bytes, including the order, the comments and
the line breaks, if the CXF was exported by this package and not changed. See
"The source layout" in [cxf-namespaces.md](cxf-namespaces.md).

If the CXF was changed after it was exported, the parts that changed are
written from the S231 data, and the rest of the file is kept. A component or
connection that was added goes to the end of its section.

Without the source layout, as for the CXF of another tool:

- **Order (D-2, D-3):** constants, parameters, inputs, outputs and blocks, each
  in the order of the CXF, then the connections in the order of the CXF.
- **Placement:** components without graphics are placed automatically, with the
  inputs on the left, the outputs on the right, and the blocks in columns that
  follow the connections. If only some blocks have no graphics, they are
  placed at the top right.
- **Connections** without a line are drawn with horizontal and vertical segments.

## API

```js
const { cxfToModelica, cxfToModelicaWithWarnings } = require('./lib/cxfToModelica.js')

const { modelica, warnings } = cxfToModelicaWithWarnings(cxf, {
  library: [cxfCore],     // parsed CXF of the classes that are used
  source: text,           // content of the CXF file, for the line numbers in the messages
  fileName: 'A.jsonld',   // for the messages
  validate: true,         // reject S231 terms that don't exist
  sourceLayout: true,     // use LBL:sourceLayout
  autoLayout: true,       // place the components without graphics
  connectionLines: true   // draw the connections without a line
})
```

`translateCxfFiles()` in `lib/cxfPackage.js` translates files and directories,
as the command line does.

## Validation, errors and warnings

Errors (`CxfError`) and warnings name the node, with its line in the CXF and,
if it is known, the line of the CDL source (ER-1):

```
Unknown S231 type "S231:RealOutpt" on node ex:A.B.y (B.jsonld:120, from A/B.mo:16)
```

**Errors:** a file that is not JSON or not a CXF graph (FR-2), an unknown S231
class or property (FR-3), a component without a class (ER-1), and a reference
of the class to a node that is not defined (ER-3).

| Warning | Meaning |
|---|---|
| `unknown-elementary-block`, `unknown-member` | `CXF-Core.jsonld` or the library doesn't have this elementary block, or this input, output or parameter of a block (FR-3). |
| `unresolved-reference` | The class of a component is not in the library. |
| `undefined-component` | A connection refers to a component that the class doesn't have (ER-3). |
| `lost-property` | A property has no CDL equivalent (ER-2). |
| `missing-graphics` | A component has no `S231:graphics`. |
| `extension-block` | An extension block is written as a reference to its FMU (`S231:hasFmuPath`), or it has none (FR-13). |
| `source-changed` | A part was changed after the export, so its format and comments are lost. |
| `stale-annotation` | `LBL:annotation` differs from the S231 properties, which are used. |
| `invalid-layout` | `LBL:sourceLayout` or `LBL:connectionDetail` can't be read, and is ignored. |
| `not-in-s231` | The source has code that S231 doesn't record, such as an equation. It is copied from the source layout. |
| `label-not-name` | The label of a component is not the name in its id, which is used. |
| `inner-block` | The blocks inside of an instance of a composite block are not written. |
| `unordered-values` | A parameter has several values, whose order JSON-LD doesn't define. |
| `lost-attribute` | `S231_SSPC:finalAttribute` names an attribute whose value is not in the CXF. |
| `literal-order` | The literals of an enumeration don't each have a different `LBL:literalIndex`, and S231 doesn't record their order. |
| `missing-condition` | A conditional component has no condition. |
| `inferred-type` | The type of a parameter is not recorded, so it is inferred. |

## How a class is written from its S231 data

- **Data types:** `LBL:hasSIType`, then `S231:isOfDataType`, then what follows
  from `S231:value`, from comparisons with enumeration literals, or from the
  `library`. Otherwise `Real`.
- **Units and quantities:** through `qudt.fromCxf()`, so an alias may be
  replaced by the QUDT name of the quantity.
- **Class names** are written with all their packages. A relative name in the
  CXF, such as `CDL.Reals.Add`, is looked up in the library.
- **Annotations:** the S231 properties, and from `LBL:annotation` those that
  S231 doesn't record.
- **Namespaces:** any prefix and any namespace of the classes is accepted.

## CXF of other tools

`lib/jsonld.js` reads any form of JSON-LD: expanded, compacted with terms,
`@vocab`, `@base`, coerced types or aliases of `@id` and `@type`, nodes
embedded in each other, nested graphs, `@reverse`, `@list`, `@set`, and typed
literals. A remote `@context`, and the containers `@language`, `@index`, `@id`,
`@type` and `@graph`, are rejected.

What another tool can write differently from this package:

| In the CXF | Is written as |
|---|---|
| A component that is a blank node, or whose id is not `<class>.<name>`, such as a UUID | `<class>.<label>`. The class is the node that has it (`S231:hasInput`, `S231:containsBlock`, ...). Without a label, it is an error. |
| No `S231:label`, or one that is not the name in the id | The name in the id |
| A name that Modelica doesn't allow, such as `outer` or `ahu.T` | An error |
| A connector with only `S231:isOfDataType` | `RealInput`, ..., as `S231:hasInput` and `S231:hasOutput` tell the direction |
| A class without `S231:Block`, or with the type of the block that it is an instance of | A block, if it is the only node that has components and is not one itself |
| The blocks inside of a composite block, at its instance | Not written: they are in its class |
| `u2` or `u_2` for an element of the input `u[nin]` of a block | `u[2]` |
| Several values of a parameter | A vector, in the order of the file, with a warning. Use a `@list`, or a string such as `"{1, 2}"`. |
| A string as the value of a parameter | Modelica text, as in the export: `"W"` with its quotes is a string, and `W` is the name of a parameter |

## Known limits

- CXF records a connection between arrays, such as `connect(con[1, :].y, y)`,
  as one connection per pair of elements. Only `LBL:sourceLayout` has the
  original clause, so without it, one `connect` clause per pair is written.
- The classes of a file that is not encoded in UTF-8, or that stores several
  classes, are exported without a source layout, with a warning. Neither
  occurs in `Buildings.Controls.OBC` of Buildings 12.1.0
  (`test/roundtrip/byteIdentical.js`).
- S231 doesn't record the order of the literals of an enumeration, on which
  `Integer(x)` and `x < y` depend. The export adds it as `LBL:literalIndex`.
  Literals without it, as in the CXF of another tool, are written last, in the
  order of the nodes in the file, with a `literal-order` warning.
- An attribute of an array, such as `unit=fill("K", n)` or `each unit="K"`, is
  exported as the value of one element. Without `LBL:sourceLayout`, it is
  written with `each`. A `fill` of an expression, such as `fill(2*k, n)`, is
  not exported.
- A package that is stored in a directory and has no `LBL:sourceFile` is
  written as a `package.mo`, also if its source was a file of its own.
- CXF that an earlier version of this package exported is not supported.
  Export it again.
- The export types the packages of CDL that hold elementary blocks, such as
  `CDL.Reals.Sources`, as `S231:ElementaryBlock` and `S231:Package`. The
  translator writes a package for a node of type `S231:Package`.
- A file with a nested class, such as `Buildings.Controls.OBC.UsersGuide`,
  has the label and the annotation of both classes on one node. Without
  `LBL:sourceLayout`, it can come back with the name of the nested class.
