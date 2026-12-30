# Register and reconstruct a sampled handle

`reconstructHandle` from `@prism3d/cad/scan` is for controlled, star-shaped
grip scans. It accepts multiple observations of **one radial surface**.
It is not a scanner driver, an arbitrary point-cloud mesher, an automatic
alignment search or a guarantee of fit. Work in a worker for large cases.

```ts
const result = reconstructHandle({
  lengthMm: 40, calibrationMm: 10, rings: 5, sectors: 8,
  toleranceMm: 0.15, minimumRadiusMm: 2,
  maxSamples: 100, maxFaces: 80, fill: [16], capEnds: true,
}, [{
  id: "view/a", data: samples, units: "mm", scale: 1,
  anchors: [[0, 0, 0], [0, 0, 40], [10, 0, 0]],
}]);
if (!result.ok) console.log(result.reason, result.observation, result.cells);
else console.log(result.registration, result.repairs, result.inferredFaces);
```

## Calibration and coverage

- Each view has a unique stable `id`, a `Point[]` or an open strip
  [analysis mesh](analysis.md), explicit `units` (`mm`, `cm`, `in`) and a
  positive dimensionless `scale` correction. A mesh already uses mm.
  Keep the original observations, source uncertainty, files and permissions
  with the caller. No upload, mutation or replacement occurs.
- Specify three confirmed anchors in source coordinates: origin, end on
  the +Z axis and a +X mark at the base plane. The first two define the
  axis; the mark fixes the right-handed orientation. Require agreement with
  both known distances. `registration` gives units, scale, row-major 3 × 4
  source-to-design-mm transform (includes scaling), worst anchor residual
  in mm and accepted overlap cell count with prior views (zero on the
  first). Never apply this transform to an already reconstructed output.
- Set at least three equally spaced rings, including both ends, and four
  sectors per ring. Cell `ring * sectors + sector` starts at +X and
  increases towards +Y. Views must share at least three accepted cells
  across two rings and two angles with the union of earlier views. Order
  them accordingly. This tests alignment evidence, not global uniqueness.
- Keep points near their assigned grid ray and station within `toleranceMm`,
  then require a strict majority near the median radius in each occupied
  cell. `observations[cell]` retains accepted source IDs, original indices,
  transformed points, offsets and radii. `repairs.rejected` retains the
  discarded sample records. No density compensation, denoising across
  cells or automatic unit inference. Reconstruct again from the untouched
  observations to revise any choice.

## Inference and limits

The mesh uses mean accepted radii. Explicit `fill` IDs may interpolate
isolated **interior** dropouts from four measured neighbours only. Never
authorize a fill where a functional hole or undercut may exist. Empty cells
cannot distinguish missing coverage from a real opening by themselves.
Strip mesh triangles must support the chosen diagonal, even with all four
corners present. Point observations instead require sampled vertices.
Both planar end caps require explicit `capEnds: true`; do not use this
operation for open pipes, branched surfaces or internal bores.

`inferredFaces` marks caps and every triangle touching an interpolated
cell. All remaining triangles connect observations; they are not continuous
surface measurements. `uncertainty.maxResidualMm` compares accepted points
to reconstructed samples, not to an unseen original. The source surface
error stays `null`, including at inferred patches. The returned analysis
mesh's `errorMm: 0` is for measuring its own triangles only. Never reuse it
as a source error certificate or manufacturing approval.

Refusals return no mesh. Check `alignment` against calibration, `overlap`
against view ordering, `noise` against sample agreement, `thin` against
the minimum radial size, `hole` against missing coverage, `invalid-surface`
against topology and `invalid-input` against the contract. `budget` requires
smaller inputs or more caller budget: at most eight observations, 8192
points in aggregate and 1024 output faces (`2 * sectors * rings`).
The [analysis coordinate limits](analysis.md#limits-and-checks) also apply.

Run `bun install --frozen-lockfile --ignore-scripts`, `bun test packages/scan`
and `bun run test:browser`. The original [grip fixture](../packages/scan/__tests__/handle.test.ts)
has a missing centre sample, an outlier and overlapping translated and rotated
mm/cm views. It checks the reconstructed handle against independent profile
dimensions. Negative cases include a missing strip face, conflicting scale,
noise, a thin station and a failed budget followed by a successful retry.
