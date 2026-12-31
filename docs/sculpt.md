# Sculpt one selected surface

`@prism3d/cad/sculpt` takes a [polygon mesh and face region](polygon.md),
vertex mask, stroke and limits. It returns a disposable candidate, not a
document command. The caller owns source identity, masks, undo and adoption.
For larger, closed surfaces use the separate [packed stroke job](packed-sculpt.md)
with its own admission, mask format and cold verification.

```ts
import { createPrimitive, selectRegion } from "@prism3d/cad/polygon";
import { sculpt } from "@prism3d/cad/sculpt";

const body = createPrimitive({ kind: "octahedron", sizeMm: [8, 8, 12] });
const region = selectRegion(body, { kind: "faces", ids: [0], grow: "connected" });
const preview = sculpt(body, region, [0, 1, 0, 0, 0, 0], {
  centresMm: [[4, 0, 6]], radiusMm: 3, strength: 1,
  falloff: "smooth", symmetry: "mirror-x", detail: null,
  brush: { kind: "stamp", normal: [1, 0, 0], tangent: [0, 0, 1],
    minorRadiusMm: 1, depthMm: 0.5 },
}, { maxFaces: 32, maxMoveMm: 1 });

// If accepted, use preview.mesh and preview.mask together. Reselect:
const next = selectRegion(preview.mesh, { kind: "faces", ids: preview.regionFaces });
```

This raises both sides of a faceted miniature by 0.5 mm without changing
the seat. Relief is real triangle geometry, not a texture. There is no
projection onto a separate analytic surface or guaranteed print resolution.

## Stroke rules

- Supply 1–64 design-mm dab centres, not pointer samples. Use a positive
  `radiusMm` and `strength` in (0, 1]. At normalized distance `d < 1`,
  linear weight is `w = 1 - d`; smooth weight is `w²(3 - 2w)`. The radius
  and exterior have zero weight. Take the nearest dab (first on ties).
  No path interpolation, time dependence or repeated accumulation.
- `symmetry: "mirror-x"` also evaluates the reflected stroke across X=0;
  `"none"` does not. Reflect directions too. Use the stronger hit **once**,
  averaging the displacement vectors on equal weights. A mirrored grab on
  the plane cannot drag it sideways. Geometry, selection and masks are
  **not** mirrored: select both sides to affect both. Asymmetric local
  normals, neighbours and mask weights can produce asymmetric geometry.
- Evaluate all displacements from the same input after optional refinement.
  A vertex moves only if **every** incident face is selected. Shared
  boundaries with unselected faces are fixed, including nearby thin walls.
  This is a spatial radius, not a geodesic: select the intended side.
  Multiply displacement by falloff × strength × (1 − mask). Provide one
  weight per source point in [0, 1], where 1 fixes the point. Bind that
  array to the same body and revision as the region; equal-length arrays
  cannot identify their source. A mask is not mechanical protection. Check
  named interfaces, tolerances and clearance independently before adoption.
- `draw` applies positive `heightMm` along the normalized `direction`;
  `grab` uses `deltaMm`. `inflate` and `deflate` move by positive
  `distanceMm` along or against the area-weighted vertex normal. `smooth`
  moves toward the arithmetic mean of distinct edge neighbours. `flatten`
  projects toward the plane through the nearest dab with supplied `normal`.
- `stamp` uses an oriented ellipsoid: major radius `radiusMm` along
  `tangent`, `minorRadiusMm` along both perpendicular axes. Supply a
  positive minor radius no larger than the major, and nonzero tangent and
  front `normal` perpendicular after normalization (dot within 10⁻¹⁰).
  Affected vertex normals must face within 60° of the front. Relief moves
  **along each local normal** by signed `depthMm`, positive raised, negative
  recessed. Require nonzero depth at most half the minor radius in magnitude.

## Refinement and refusal

Use `detail: null` or `{ splitAboveMm2, maxDeviationMm }` for one
[adaptive pass](polygon.md#adjust-detail-without-shifting-the-boundary)
over the selected faces before applying the brush. This can refine faces
outside the radius or under masks, but never unselected faces. All old
vertices survive; each new centroid inherits the mean of its three source
weights. The returned frozen `mask` is indexed by output vertex. Use
`regionFaces` for the entire updated selection, `moved` for displaced
output vertices, and the [edit maps](polygon.md) for affected triangles
and invalidated references. Never infer feature identity from a repeated
triangle index. `refinementUpperMm` bounds refinement alone, not sculpting.

`maxFaces` bounds input and output (at most 1024). `maxMoveMm` bounds
each actual post-refinement vertex displacement. Use positive lengths up
to 10⁶ mm within the [analysis numeric range](analysis.md#limits-and-checks).
Invalid geometry, excessive work or a missed stroke returns **no** partial
mesh. Catch `SculptError` and use `code`, not message text:

| Code | Recovery |
| --- | --- |
| `selection` | Reselect faces on the exact current mesh. |
| `mask` | Supply matching weights; never discard unknown protection. |
| `stroke` | Check brush, directions, centres, radius, strength and modes. |
| `depth` | Reduce or correct signed stamp depth. |
| `surface` | Check facing, normals, range and resulting topology; reposition or reduce the stroke. |
| `budget` | Check face, refinement and movement limits; narrow the selection or lower detail. |
| `empty` | No point moved. Check selection, resolution, masks and radius. |

## Browser evidence and reproduction

Run `bun install --frozen-lockfile --ignore-scripts`, `bun run check` and
the [packed Chromium check](../README.md#build-and-test). The
[standalone caller](../browser/sculpt.mjs) sends a copy of the seated
polygon fixture to a disposable offline worker. It terminates one preview
on the start notification, checks retained bytes, refuses 31 faces, then
retries at 32. It discards the modified reply and checks the input again.
Synchronous geometry is not cooperatively preemptible. Terminate the worker
and ignore late replies; the check does not assert which instruction ran last.

For an isolated peak on Linux with Docker and cgroup v2, set `BUN` to
the absolute path of the Linux x64 Bun 1.4.4 executable extracted from
the [pinned, SHA-256-checked archive](../.agents/cloud-tools.sh). With
dependencies installed and the image available:

```sh
docker run --rm --init --network none --shm-size 1g --platform linux/amd64 \
  --memory=1g --memory-swap=1g -e SCULPT_MEASURE=1 \
  -v "$PWD:/suite:ro" -w /suite -v "$BUN:/usr/local/bin/bun:ro" \
  mcr.microsoft.com/playwright@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199 \
  bun run test:browser
```

One Chromium 161.0.8219.4 run measured 46.8 ms for selection and the
successful stroke, 60.5 ms for the fresh worker round trip including the
volume check, and 745,742,336 bytes peak cgroup charge for the entire
packed suite (including packaging, cache, Node, Chromium and workers).
The 28-triangle miniature gained two 1 mm peaks on a 14 × 10 mm cap:
32 triangles, volume 2400 + 140/3 mm³. This small example is not a
frame-rate promise, a per-stroke memory estimate, engine qualification
or approval to distribute or enable anything.
