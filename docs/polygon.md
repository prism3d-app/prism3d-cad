# Edit a small polygon surface

`@prism3d/cad/polygon` works on the [analysis Mesh](analysis.md): indexed
triangles already placed in right-handed design millimetres. Edit the
mesh itself (`errorMm: 0`), not an inferred original surface. No engine,
document, permission, persistence or history is involved.

```ts
import { createPrimitive, selectRegion, editRegion } from "@prism3d/cad/polygon";

const box = createPrimitive({ kind: "box", sizeMm: [20, 16, 4] });
const top = selectRegion(box, { kind: "faces", ids: [2, 3] });
const base = editRegion(box, top, { kind: "inset", distanceMm: 3 }, 20);
const cap = selectRegion(base.mesh, { kind: "faces", ids: base.capFaces });
const body = editRegion(base.mesh, cap, { kind: "extrude", offsetMm: [0, 0, 8] }, 28);
```

Both primitives have the specified full XYZ spans, centred on the Z axis
with minimum Z at zero and outward winding. The box has 12 triangles
(bottom 0–1, top 2–3); the octahedron has 8, with poles at ±half-height
from its centre. The example has a flat 20 × 16 seat and volume
`20 × 16 × 4 + 14 × 10 × 8 = 2400 mm³`. The [packed worker](../browser/analysis.ts)
then raises the corner at (−7, −5, 12) by 2 mm without changing the seat.
This original fixture is not a qualified joint or manufacturing result.

## Selection and lifetime

Pass nonempty, distinct zero-based `ids`: `kind: "vertices"` for point
indices, `"edges"` for undirected pairs or `"faces"` for triangle indices.
On faces, `grow: "ring"` includes direct edge neighbours only; `"connected"`
floods the component. Omit `grow` to use the exact selection. Inspect the
frozen region's sorted `faces`, `edges` and `vertices` and their lengths
before editing. Only the chosen domain is populated, plus all vertices
it touches. The entire input must be one edge-connected, consistently
wound manifold without intersections or pinches. Open boundaries are OK;
closed shells must point outwards.

Use a distinct immutable mesh object per body and revision. A selection is
local to that exact instance and checked against a snapshot. Do not pass
it across a worker boundary or reuse it after reload; retain source ID,
revision and digest on the caller and reselect on the verified source.
The SDK cannot tell whether a caller is editing an obsolete revision.

## `editRegion(mesh, region, edit, maxFaces)`

- `transform`: `matrix` is a positive-determinant row-major 3 × 4 affine
  map on design XYZ (last column translates in mm). It acts once on each
  selected vertex, including shared vertices. Compose pivot translation,
  rotation and scale in the caller; no implicit local frame or Euler order.
- `extrude`: translate a strictly convex planar face patch by `offsetMm`,
  a design vector with positive component along its front normal. Add two
  side triangles per rim edge. Require one loop and no interior vertices.
- `inset`: replace an axis-aligned two-triangle rectangle by a coplanar
  cap and rim. `distanceMm` is a positive perpendicular offset from each
  side, strictly below half the shorter side.
- `weld`: collapse one selected edge to its `keep` endpoint only within
  positive `toleranceMm`. No nearest-point search. An interior edge cannot
  touch an open boundary. Remove incident collapsed triangles and compact
  indices. This is a shape edit, not detail-preserving simplification.
- `fill`: select all open edges of one simple, strictly convex planar
  loop. Fan triangulate against its existing traversal. No inferred loops.

The result has a fresh frozen `mesh`. `remap.vertices` and `remap.faces`
are indexed by old ID; `remap.edges` gives canonical `from` and `to` pairs.
`null` invalidates a reference, including replaced patches, both welded
vertices, their incident edges and removed or rewired faces. `capFaces`
explicitly identifies a new inset or extrusion cap, not inherited paint.
`affected.before` and `affected.after` list changed, invalidated, removed
or new triangles in their own frames. An unchanged triangle can gain new
neighbours: compare [open edges](analysis.md) separately. A mapping is not
a fit guarantee. Check protected interfaces before accepting geometry;
do not silently transfer masks, features or paint to a replacement.

## Limits and verification

The [analysis limits](analysis.md#limits-and-checks) apply, including 1024
triangles and 3072 indices, also bounding growth. `maxFaces` is an integer
ceiling on **both** input and output within that limit. Coordinates and
transform coefficients use the analysis range. Unsupported selections,
invalid surfaces, stale references and budget failures throw `RangeError`
without partial output. Use a fresh selection after a successful edit.
These synchronous checks can take quadratic work; isolate them for
interactive use. They are not a cancellation or memory-management policy.

Run `bun install --frozen-lockfile --ignore-scripts`, `bun test packages/polygon`
and the [packed offline Chromium check](../README.md#build-and-test).
Fixtures include exact primitive volumes, a tip edit, stale and invalid
inputs, boundary repair, weld remapping and retry after refusal.
No sibling checkout, service or printer is needed. No qualification,
distribution or enablement is implied.
