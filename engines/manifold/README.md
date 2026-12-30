# Reproducible Manifold builds and mesh Booleans

This check builds both a fixed probe and a separate, caller-driven adapter.
Neither is an approved extension package or permission to distribute binaries.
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
- [inputs.sha256](inputs.sha256) locks the archive, compiler options,
  [probe](probe.cpp), [Boolean bridge](boolean.cpp) and native input stream
  independently of the SDK and adapter versions.
  [notices.sha256](notices.sha256) covers the licensing files below.
  [artifacts.sha256](artifacts.sha256) lists the four binaries, then the
  native outputs in build order. Refuse binary drift before execution and
  output drift before staging the candidate.
- The ignored `target/manifold` receives the two WASM modules, native
  results and the test consumer bundles built against the SDK tarball.
  `sh engines/manifold/measure.sh` rechecks those exact bytes, rejects any
  WASM imports and compares an offline Chromium run with the ARM64 reference.
  Each module has a fixed 32 MiB linear memory, not a process memory bound.

## Two-operand adapter

```ts
import { bindAdapter } from "@prism3d/cad/adapter";
import { manifoldAdapter, meshFormat } from "@prism3d/cad/manifold";

const client = bindAdapter(manifoldAdapter(pins, createWorker), {
  maxInputBytes: 131072, maxOutputBytes: 262144,
  maxWorkingBytes: 33554432, timeoutMs: 10000,
}, grant.signal);
const result = await client.evaluate(JSON.stringify(recipe), [stock, tool]);
```

Use [protocol 1](../../docs/evaluation.md) with `mesh.union`,
`mesh.difference` (stock minus tool) or `mesh.intersection`, version 1.
Supply exactly two ordered inputs, one caller-named output, `parameters: {}`
and empty `references`. All three ports use `meshFormat` (`mesh.xyz32.tri32.v1`):
little-endian uint32 vertex and triangle counts followed by float32 XYZ
triples and zero-based uint32 triangle triples. No trailing data, normals,
paint or material attributes. Place local inputs once in design mm. Model
scale in source coordinates or units; v1 does not allow scale in the
rigid placement matrix.

The host resolves and verifies the **specific** engine (`boolean.wasm`),
adapter and package pins before binding. It creates a fresh worker per job.
In that trusted worker, call `runManifold(request, approvedWasmBlob)` and
post its one reply. Do not accept module bytes from the design or use the
fixed `probe.wasm`. The [caller](../../browser/boolean.ts) and
[worker](../../browser/boolean-worker.ts) use an offline, intercepted
test origin and fixture pins; they do not implement application grants,
revocation checks or a package loader. No production access is granted.

### Supported subset

- **Limits:** 64 KiB per operand, 256 KiB output, coordinates in ±256 mm
  after placement. The 0.001 mm admission threshold is for this bounded
  float32 candidate, not a guarantee for arbitrary ill-conditioned inputs.
  Reject tighter requests. A trap is a failed invocation, not permission
  to use a different provider or a partial result.
- **Inputs:** one closed, positively wound shell per operand. Require
  valid indices, paired opposite edges, finite coordinates and nonzero
  triangles. Reject invalid inputs as `invalid-mesh` rather than silently
  welding, reorienting or filling holes. Supply already triangulated and
  validated solids; these checks do not detect every self-intersection.
- **Outputs:** one connected, nonempty shell. A join requires positive
  overlap: `disjoint` means a gap, `contact-only` includes point, edge
  and face contact. `empty-result` and `disconnected-result` are refusals,
  including a difference that splits the stock or yields separate nested
  boundaries. Keep multipart designs as independent bodies instead.
  The bridge counts triangle components across paired edges on both input
  and output. Manifold 4.0's `Decompose()` alone is insufficient: it groups
  enclosed negative-volume boundaries with the surrounding material.

### Evidence and limits

The [matrix](cases.mjs) trims one corner of a 4 × 3 × 2 mm prism, leaving
23 mm³. A tool of volume 8 mm³ overlaps by 2 mm³. The browser rotates and
translates centimetre input; the native runner uses independently placed mm.
Expect union/difference/intersection volumes of 29/21/2 mm³ within 0.001 mm³.
Check bounds within 0.0001 mm, retained corners, orientation, paired edges,
one component and Euler characteristic 2. Require identical native bytes for
these **same indexed inputs**; changing the triangulation can change bytes.
Negative cases include a gap, point and face contact, empty intersection,
a split, missing face and reversed winding. The Bun bridge tests also cover
invalid indices, collapsed faces, duplicate edges and out-of-range coordinates.
An independent boundary regression subtracts a 1 mm cube wholly inside a
4 mm cube. Refuse its two boundaries without returning bytes. With a tool
that reaches the top, require a 63 mm³ blind pocket (Euler characteristic
2); when it cuts through, require 60 mm³ and Euler characteristic 0. Both
connected cases must preserve outer corners and match the native bytes.

Each operation runs in its own fresh 1 GiB no-swap measurement container.
The [runner](boolean-run.mjs) verifies rejection before opening a worker for
an oversized operand, cancels a dispatched invocation after the worker has
loaded its bytes, then retries in a fresh worker. It times the retry through
the public evaluator, including startup and copying, not just kernel time.
Peak charge includes the caller, Chromium, previous attempts and copies.
This is not evidence for general scans, an interrupted instruction inside
WASM, application integration or production distribution.

## Fixed build probe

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
