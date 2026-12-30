# Independent mesh Booleans on straight prisms

This is a caller-driven second provider for a subset of [Manifold's
operations](../manifold/README.md#two-operand-adapter). It uses Clipper2
for polygon Booleans and triangulation, **not** a Manifold result or a
fixed geometry probe. No engine or loader is shipped in the SDK.

## Selection and notices

| Candidate | Trade-off for this workload |
| --- | --- |
| [Manifold 4.0.0](../manifold/README.md) | Existing serial 3D mesh engine, Apache-2.0 with additional notices. A second wrapper or different compile flags would not be an independent implementation. |
| [csgjs-cpp](https://github.com/dabroz/csgjs-cpp/blob/76d7ff2d82bbb31459b0bc4c09633320fc49d2fb/csgjs.cpp) | MIT attribution in the source, C++ port of [csg.js](https://github.com/evanw/csg.js/tree/a8512afbac3cf503195870f7ef11c0a32f36c6d4). Small BSP implementation but floating plane classification uses a fixed epsilon. Splitting triangles can require conforming edges and vertex reconciliation. No silent repair in this contract. No browser build or cost claim for this rejected option. |
| [Clipper2 2.0.1](https://github.com/AngusJohnson/Clipper2/tree/21ebba05db8894f0c7217ad35ea518080f324946) | Selected for independent integer planar operations, native and WASM from the same two C++ units, and explicit limits on conversion. Accept the narrower shape domain instead of approximating arbitrary 3D meshes. The triangulation header labels the module beta: check its outputs, not just its status. |

Clipper2 copyright Angus Johnson 2010–2025, [Boost Software License
1.0](https://github.com/AngusJohnson/Clipper2/blob/21ebba05db8894f0c7217ad35ea518080f324946/LICENSE).
Keep copyright and the complete license with source copies or derivatives;
the license states its machine-executable-only exception. No upstream
patches, examples, bindings or secondary downloads. [Notices](notices.sha256)
lock the license and the two compiled sources; the full archive lock
also covers included headers. Review toolchain runtimes, notices and
source obligations separately before any proposed distribution.

## Call one explicitly selected build

```ts
import { bindAdapter } from "@prism3d/cad/adapter";
import { clipper2Adapter, meshFormat } from "@prism3d/cad/clipper2";

const client = bindAdapter(clipper2Adapter(pins, createWorker), {
  maxInputBytes: 131072, maxOutputBytes: 262144,
  maxWorkingBytes: 33554432, timeoutMs: 10000,
}, grant.signal);
const result = await client.evaluate(JSON.stringify(recipe), [stock, cutter]);
```

Use [protocol 1](../../docs/evaluation.md), `mesh.union`, `mesh.difference`
(stock minus cutter) or `mesh.intersection`, version 1. Two ordered
`meshFormat` inputs (`mesh.xyz32.tri32.v1`), empty references and
parameters, one named mesh output in design mm. Host code selects and
verifies the exact pins and supplies the worker and approved module.
Inside that worker call `runClipper2(request, approvedBlob)`. The
[test caller](../../browser/boolean.ts) and [worker](../../browser/clipper2-worker.ts)
use a private offline test origin. They do not grant execution, install
packages or substitute providers. Both adapters share the transport,
resource admission and private WASM ABI, not geometry code or engine pins.

### Supported subset and refusal

- Each operand must be one outward closed indexed shell: strictly convex
  XY outline with 3–64 corners, positive height parallel to Z, exactly
  two matching rings, triangulated caps without interior vertices and
  vertical rectangular sides divided along diagonals. No tapered, tilted,
  concave or holed inputs. Outputs need not be eligible as new inputs.
- Design coordinates within ±256 mm on a 1/4096 mm grid. For local sources
  allow only exact quarter turns about Z and grid translations in range.
  Apply negotiated unit conversion and rigid placement once. Limit the
  final float32 write to 10⁻⁶ mm per component; check the stored result
  on the grid. This admits the centimetre fixture but does not authorize
  arbitrary snapping. Features below input precision cannot be recovered.
  The shared 0.001 mm minimum request tolerance is an admission floor,
  not an accuracy claim for ill-conditioned intersections.
- The [bridge](prisms.cpp) checks proper XY crossings for integral
  coordinates before clipping. Reject off-grid cuts rather than accepting
  Clipper2's rounding. Compute A-only, B-only and common footprints; verify
  area conservation and new intersection vertices on both outlines.
  Triangulate each footprint once, extrude only occupied intervals between
  sorted, distinct Z levels, and cancel opposite interior facets using
  matching side diagonals. Refuse triangulation or area failures.
- The worker checks both inputs and the complete output with [analysis](../../docs/analysis.md).
  No welding, repair, unverified partial mesh or implicit retry. One
  nonempty connected output boundary, at most 1,024 faces. Each input
  allows 64 KiB, 128 vertices and 252 triangles. Output transport cap
  256 KiB. Fixed 32 MiB linear memory per fresh WASM instance, with no
  imports. That cap does not include the host and copies.
- `unsupported` for incompatible frames, unsupported prisms, grid misses
  and tighter tolerances; `invalid-mesh` for damaged inputs; `limit` for
  resource excess. Union requires positive-volume overlap. Convex
  separating axes distinguish `disjoint` from `contact-only` (point,
  edge or face). Refuse `empty-result`, `disconnected-result` (including
  separate nested boundaries), or `failed` on inconsistent cell geometry,
  invalid output or trap. Degenerate contacts and very small features
  can fail conservatively even inside the nominal domain.

## Reproduce the build and comparison

Use Bun 1.4.4, Node 24.22.1, `curl` and Linux ARM64 Docker with cgroup v2:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check
bun run test:manifold
bun run test:clipper2
```

The first engine command stages the verified Manifold baseline. The
[second build](build.sh) verifies [inputs](inputs.sha256) before compiling
with no network in the same immutable ARM64 Emscripten SDK image.
Review [compiler options](compile.sh) and [artifact locks](artifacts.sha256).
Binary drift stops the build before execution; the native reference stream
is checked again before staging. Rebuild twice for a pin change. No sibling
repository, account, printer or application process. Run
`sh engines/clipper2/measure.sh` to repeat the packed browser comparison
after both builds. Never accept new hashes automatically.

The [matrix](cases.mjs) includes the exact [Manifold fixtures](../manifold/cases.mjs).
Native receives independently placed mm; the browser applies the centimetre
cutter transform. Both browser implementations run in separate disposable
workers against the installed tarball. Require exact agreement of the
oriented boundary of each planar patch, allowing different triangulations:
internal edges cancel and collinear intervals telescope by signed endpoint
counts on their exact supporting line. Also check independent volumes
(0.001 mm³ tolerance), bounds and thin wall (0.0001 mm), retained corners,
winding, one component, no intersections and expected Euler characteristic.
Negative cases exercise disjoint, point/edge/face contact, split, empty,
open and inverted inputs. Both engines must now refuse the nested cavity
from [#72](https://github.com/prism3d-app/prism3d-cad/issues/72), while
accepting a blind recess (Euler 2) and through-cut (Euler 0). Candidate-only
controls cover a flat four-vertex mesh, off-grid input and intersection.

| Case | Expected mm³ | Clipper2 / Manifold triangles |
| --- | ---: | ---: |
| Clipped stock union | 29 | 64 / 48 |
| Clipped stock difference | 21 | 32 / 32 |
| Clipped stock intersection | 2 | 12 / 12 |
| Lower union | 68 | 44 / 28 |
| Upper intersection | 8 | 12 / 12 |
| Touching cutter difference | 64 | 28 / 12 |
| Through cut, 1/64 mm wall | 48 | 32 / 32 |
| Blind difference | 56 | 44 / 28 |
| Boundary control: blind recess | 63 | 44 / 28 |
| Boundary control: through-cut | 60 | 32 / 32 |

One Linux ARM64 run on Chromium 161.0.8219.4 measured 10.9–18.3 ms
per successful Clipper2 retry versus 12.1–20.7 ms for Manifold, including
worker startup and copies. The Clipper2 WASM was 105,836 bytes. A fresh
1 GiB no-swap cgroup **per operation** peaked at 578,498,560 bytes for
union, 216,387,584 for difference and 196,403,200 for intersection.
This includes Node, Chromium, both providers and failed attempts, not
just one kernel. [Evidence records](run.mjs) check exact target and
fixture pins, input/output sizes, 10 s invocation limit, peak, cancellation
after worker load, oversized-input refusal and fresh retry. All ten
positive reports had no gaps. These are small workload results, not a
speed ranking, an interrupt inside WASM or qualification for production
distribution, enablement, arbitrary meshes or the application shells.
