# Measure placed surfaces

`@prism3d/cad/analysis` accepts an indexed triangle surface from any provider.
Keep the editable source, pose, recipe and output ID with the caller. Use
[protocol 1 placement](evaluation.md) once, **before** measuring. No implicit
conversion, transform, healing, alignment or inference of printability.

```ts
import { inspectMesh, sectionMesh, type Mesh } from "@prism3d/cad/analysis";

const body: Mesh = {
  space: "design", units: "mm", errorMm: 0,
  points: [[0, 0, 0], [2, 0, 0], [0, 3, 0], [0, 0, 4]],
  indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
};
const report = inspectMesh(body); // 2 × 3 × 4 / 6 = 4 mm³
const cut = sectionMesh(body, { origin: [0, 0, 2], normal: [0, 0, 1] });
// Three segments, including the 1 mm leg on face 1.
```

Use `decodeMesh(bytes, errorMm)` for an already placed `mesh.xyz32.tri32.v1`
byte view: little-endian uint32 vertex and face counts, float32 xyz triples
and uint32 index triples. `Mesh` also accepts ordinary arrays, including
double coordinates. All results are in the common right-handed design frame,
in mm (volume in mm³). Vertex IDs are zero-based offsets into `points`;
face `i` uses `indices[3*i..3*i+2]`. IDs select regions **only on those
exact inputs**, never across rebuilds. Ties select one witness, not a unique
correspondence or persistent feature.

## What a measurement means

- `inspectMesh(mesh)` groups faces by shared indexed edges. `defects` locate
  open, over-subscribed and inconsistently traversed edges, pinched vertices,
  disconnected groups, self-intersections (including coplanar overlaps and
  contacts outside shared simplices), and inverted closed shells. Only one
  defect-free outward shell gets `volumeMm3` and `volumeErrorMm3`; otherwise
  both are `null`. No interpretation of nested shells or cavities. This is
  the supplied mesh volume, **not** a volume bound on its source.
- `sectionMesh(mesh, {origin, normal})` intersects a plane with each face.
  The nonzero normal need not be normalized. `segments` give design-space
  `start`, `end` and `face`, without ordering or stitching. A plane touching
  even one vertex or a segment whose ends round to the same point leaves
  that face in `ambiguousFaces`, not in the segments;
  `complete: false` means do not measure the partial cut as a full section.
  `complete: true` need not mean closed or nonempty. Inspect topology first.
  `errorMm` bounds endpoint rounding. A surface displacement alone cannot
  bound a source section near tangency: `sourceErrorMm` is `null` for nonzero
  input error. A single section cannot certify a full-depth opening.
- `distanceToMesh(point, mesh)` returns unsigned `distanceMm` to the nearest
  triangle (`face`), including its interior. `clearance(a, b)` minimizes over
  both whole surfaces, including edge pairs and crossings, and selects
  `faceA` and `faceB`. This is a boundary gap: even nested solids may have a
  positive gap. Neither test distinguishes solid containment or penetration.
- `deviation(candidate, reference)` is **directed and unsigned**. `samples`
  map each candidate vertex to a nearest reference face and `distanceMm`.
  `regions` bound maximum deviation on each candidate face. The largest
  sampled distance is a lower estimate. For each reference triangle,
  distance to that convex set is convex, so its maximum over a candidate
  triangle is attained at a vertex. Taking the smallest of these maxima
  gives a conservative upper estimate even across a hole. The overall
  `lowerMm` and `upperMm` enclose directed Hausdorff distance. Run both ways
  for additions and omissions. If the interval straddles a tolerance, the
  result is inconclusive; refine the geometry rather than passing on samples.

Supply `errorMm: 0` for analysis of the mesh itself. For comparison against
original surfaces, provide an independently established two-sided Hausdorff
bound per input including placement and tessellation. Do not substitute a
requested tolerance for evidence. Distance, clearance and deviation add
input bounds and numerical error in their `errorMm`; deviation intervals
already include this allowance. Never infer a positive gap below the error.
Face selections, local intervals and topology describe the supplied meshes,
not guaranteed correspondences on the original surfaces.

## Limits and checks

Each mesh must have 1–1024 nondegenerate faces, three valid indices per
face and no unused vertices (at most 3072 points, 49160 packed bytes).
Coordinates and normal components must be finite, within ±1,000,000 and
exact multiples of 2⁻¹⁶⁰; errors must be finite in [0, 1,000,000] mm.
Malformed or excessive geometry throws `RangeError`; fix and retry with
fresh data. No mutation, fallback or partial acceptance on refusal. Pair
checks are quadratic in the worst case, including possible diagnostic
output. Use small fixtures or an isolated worker; these synchronous routines
are not a scan-scale index, runtime budget or cancellation mechanism.

Binary coordinates scale exactly to integers. Incidence, projection,
intersection, nearest comparisons and signed volume sums use `bigint`
before any division. Conversion truncates by less than one grid step
(one squared step before square root); at this coordinate limit, binary64
conversion, square root and bound addition fit inside the 10⁻⁸ mm numerical
allowance. Volume conversion and division use a relative allowance of 10⁻¹⁵.
These are arithmetic bounds, not physical tolerances.

Run `bun install --frozen-lockfile --ignore-scripts`, `bun test packages/analysis`
and the [packed Chromium check](../README.md#build-and-test). Tests use
original analytical fixtures, including thin wedges, known offsets, crossing
and open patches, a bridge with zero vertex residuals, refusal and retry.
No provider, service or sibling checkout is required. This does not qualify
an engine or authorize distribution or enablement.
