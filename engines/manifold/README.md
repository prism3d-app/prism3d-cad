# A reproducible Manifold build probe

This check builds **one fixed operation**, not an adapter, engine package
or permission to distribute a binary. It has no user-supplied inputs.
Use Bash or a POSIX shell from the repository root with `curl`, Docker
supporting `linux/arm64`, Bun 1.4.4 and Node 24.22.1:

```sh
bun install --frozen-lockfile --ignore-scripts
bunx playwright install chromium
bun run test:manifold
```

On a Linux runner missing browser libraries, install Chromium with
`bunx playwright install --with-deps chromium`. A native ARM64 runner is
the reference environment. The standard `bun run check` does not require
Docker. No sibling checkout, application server, device or credentials.

## Inputs and outputs

- [Manifold v4.0.0 source](https://github.com/elalish/manifold/tree/2800e3b453e4c16b4c28530d8cdaa6451d423369)
  at `2800e3b453e4c16b4c28530d8cdaa6451d423369`. No submodules,
  patches or additional dependency downloads. Only the serial static core
  is linked. No TBB, examples, language bindings or generated JS glue.
- [build.sh](build.sh) pins the Linux ARM64 Emscripten SDK image by
  digest (6.0.10, GCC 13.3.0, CMake 3.28.3). Download the archive outside
  the container. Compile with networking disabled in a fresh filesystem
  without mounting a checkout, compiler cache or credentials.
- [inputs.sha256](inputs.sha256) locks the archive, compiler options and
  [test bridge](probe.cpp) independently of the SDK and adapter versions.
  [notices.sha256](notices.sha256) covers the licensing files below.
  [artifacts.sha256](artifacts.sha256) lists the native executable, WASM
  module and native mesh in that order. A mismatch stops before running
  either new binary. A result mismatch prevents promotion of the new pair.
- The ignored `target/manifold` receives only `native.mesh` and `probe.wasm`.
  `node engines/manifold/run.mjs` rechecks those exact bytes, rejects any
  WASM imports and compares an offline Chromium run with the ARM64 reference.
  The module has a fixed 32 MiB linear memory, not a process memory bound.

The reference cuts a 64-sided Ø6.2 mm through-bore in a 10 × 10 × 4 mm block.
The test bridge returns little-endian uint32 vertex and triangle counts,
then float32 XYZ and uint32 triangle triples (at most 16 KiB total). The
pinned output has 136 vertices and 272 triangles. Exact agreement detects
build drift **for this probe**; two implementations can agree on the wrong
shape. Do not infer dimensional accuracy, general mesh equivalence, host
isolation or engine qualification from this check.

## Review and change policy

Run the build twice from clean inputs and compare both binaries and the
reference digest. To exercise refusal, change a byte of `probe.cpp` in a
disposable copy; the input check must fail before compilation. A changed
compiler, source or binary needs a separate review. Investigate the printed
hash diff rather than accepting new hashes automatically. Review upstream
and toolchain licenses, record any new dependency and ordered patch with its
reason and removal condition, then repeat native and browser comparisons.
Never use a different upstream on one side or skip the artifact gate.

The [Apache-2.0 license](https://github.com/elalish/manifold/blob/2800e3b453e4c16b4c28530d8cdaa6451d423369/LICENSE)
applies to Manifold. Retain upstream notices, including the MIT terms in
[svd.h](https://github.com/elalish/manifold/blob/2800e3b453e4c16b4c28530d8cdaa6451d423369/src/svd.h)
and the terms for Wenzel Jakob's modified
[disjoint sets](https://github.com/elalish/manifold/blob/2800e3b453e4c16b4c28530d8cdaa6451d423369/src/disjoint_sets.h).
The source credits Sterling Orsten's public-domain linear algebra and
Antti Kuukka's public-domain QuickHull. No distribution is authorized:
review corresponding source, linked runtime libraries and notice obligations
for any proposed deliverable independently.
