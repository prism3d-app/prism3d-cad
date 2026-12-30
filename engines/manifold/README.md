# A reproducible Manifold build probe

This check builds **one fixed operation**, not an adapter, engine package
or permission to distribute a binary. It has no user-supplied inputs.
Use Bash or a POSIX shell from the repository root with `curl`, Docker
supporting `linux/arm64` with cgroup v2 peak counters, Bun 1.4.4 and Node 24.22.1:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:manifold
```

The [measurement container](measure.sh) supplies a pinned Chromium and
captures the [evidence report](../../docs/qualification.md). A native ARM64
runner is the reference environment. The standard `bun run check` does not
require Docker. No sibling checkout, application server, device or credentials.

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
  `sh engines/manifold/measure.sh` rechecks those exact bytes, rejects any
  WASM imports and compares an offline Chromium run with the ARM64 reference.
  The module has a fixed 32 MiB linear memory, not a process memory bound.

The reference cuts a 64-sided Ø6.2 mm through-bore in a 10 × 10 × 4 mm block.
The test bridge returns little-endian uint32 vertex and triangle counts,
then float32 XYZ and uint32 triangle triples (at most 16 KiB total). The
pinned output has 136 vertices and 272 triangles. Exact agreement detects
build drift **for this probe**; two implementations can agree on the wrong
shape. The runner also applies the independent geometry checks below to
each mesh. Neither check proves general mesh equivalence, host isolation
or engine qualification.

## Independent geometry check

`inspectBoreFixture` from `@prism3d/cad/qualification` takes an exact byte
view in the fixture format above. It does not need the compiler or a working
engine. Run `bun test packages/qualification` for the independent controls.

- Reject malformed, oversized, nonfinite or out-of-range data with `RangeError`.
  Require nondegenerate triangles, opposite edge pairs, one connected
  component and Euler characteristic zero. These are necessary checks, not
  a full proof of manifoldness or freedom from self-intersection.
- Measure the limiting centred diameter over projected triangles, not just
  vertices. The expected opening is `6.2 × cos(π/64)` ≈ 6.192532 mm. Compare
  signed volume to the block minus a regular polygon prism:
  `400 − 4 × 32 × 3.1² × sin(π/32)` ≈ 279.431076 mm³.
- Check each triangle against one common stock or bore facet plane and the
  stock extents. `maxDeviationMm` is the largest such residual or bounds
  overrun, not a general surface distance. Bore vertices start on +X; this
  test deliberately distinguishes rotating the facets from retriangulation.
- Return measured values and all failed checks. Allow 0.00001 mm on lengths
  and 0.001 mm³ on volume for float32 rounding at this scale only. Test an
  independently triangulated control and damage it: a displaced bore keeps
  the volume, an undersize bore stays closed, and neither is acceptable.
  These limits say nothing about printer tolerances or physical fit.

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
