# modelica-json

Translates Modelica/CDL to JSON, CXF (JSON-LD) and documentation. Work in
progress: a translator from CXF back to CDL. See `test/roundtrip/README.md`.

## Environment

The tests need Node 24, the Modelica Buildings Library v12.1.0 and the
Modelica Standard Library v4.0.0, as in `.travis.yml`. None of these is
installed system-wide. They live next to the repository, in its parent
directory:

| Path (from the repository root) | Contents |
|---|---|
| `../.node/` | Node 24 (official linux-x64 build from nodejs.org) |
| `../.tmp/` | Buildings v12.1.0 |
| `../.msl/` | Modelica Standard Library v4.0.0 |

Set these in every shell before running anything:

```bash
export PATH="$(cd .. && pwd)/.node/bin:$PATH"
export MODELICAPATH="../.tmp:../.msl"
```

To recreate the environment from scratch, run this from the repository root:

```bash
cd ..
curl -fsSLO https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
f=$(grep -o 'node-v24[^ ]*-linux-x64.tar.xz' SHASUMS256.txt)
curl -fsSLO "https://nodejs.org/dist/latest-v24.x/$f"
grep " $f\$" SHASUMS256.txt | sha256sum -c -
mkdir -p .node && tar -xJf "$f" -C .node --strip-components=1 && rm "$f" SHASUMS256.txt
git clone --depth=1 --branch v12.1.0 https://github.com/lbl-srg/modelica-buildings .tmp
git clone --depth=1 --branch v4.0.0 https://github.com/modelica/ModelicaStandardLibrary .msl
cd modelica-json && npm install
```

## Commands

```bash
npm test                                          # all tests and the linter (standard); about 2 minutes
npx mocha --timeout 120000 test/test_roundtrip.js # round trip only; about 1 second, MODELICAPATH not needed
npx standard                                      # linter only
npx mocha --timeout 120000 test/test_cxfToModelica.js # requirements of obc#174, with the byte-identical round trip
node app.js -i X.jsonld -d out                    # CXF to CDL, also for a directory of CXF files
node test/roundtrip/compare.js A.mo B.mo [--profile fidelity] [--canonical]
node test/roundtrip/simulate.js [--filter REGEX] [--deep]  # simulates G36 in Docker; about 20 minutes
node test/roundtrip/byteIdentical.js [--g36]     # EQ-1 on Buildings.Controls.OBC; about 40 seconds
node test/roundtrip/withoutLbl.js DIR/cxf         # the same from S231 data only; DIR is --work of byteIdentical.js
```

`make test` runs `npm test`. The Makefile includes `.env`, which must exist
but can be empty.

## Constraints

- CDL, and the S231 terms that this package exports to CXF, can't be changed
  for the round trip. The export may only add `LBL:` properties (see
  `docs/cxf-namespaces.md`), and the translator must also work without them.
- CDL -> CXF -> CDL must be byte-identical (EQ-1 of lbl-srg/obc#174), which
  `test/test_cxfToModelica.js` checks. The S231 data stays authoritative: the
  source text in `LBL:sourceLayout` is only used while the S231 data is the one
  it was exported with.
- `test/test_roundtrip.js` checks what is written from the S231 data alone.
  Something CXF doesn't record is a `CXF_LOSSES` rule in
  `lib/cdlEquivalence.js` if it doesn't change what a controller computes, and
  a question for a person if it does.
- Don't add a Modelica simulator, such as OpenModelica, as a dependency. The
  one exception is `test/roundtrip/simulate.js`, which runs OpenModelica from
  its Docker image, only when it is run by hand. `npm test` never runs it,
  and nothing in `package.json` refers to it.
- The code style is `standard`, and `npm test` fails on a lint error.
