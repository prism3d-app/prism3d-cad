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
  positive dimensionless `scale` correction or `scale: null` to calibrate
  it. A mesh already uses mm. Omitting units or scale is not calibration.
  Keep the original observations, source uncertainty, files and permissions
  with the caller. No upload, mutation or replacement occurs.
- Specify three confirmed anchors in source coordinates: origin, end on
  the +Z axis and a +X mark at the base plane. The first two define the
  axis; the mark fixes the right-handed orientation. When the correction
  is unknown, solve it from the confirmed axial length and require the
  independent radial mark to agree in length and lie in the base plane.
  Do not average conflicting dimensions. `registration` gives units,
  scale and its source (`provided` or `calibrated`), the row-major 3 × 4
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

The [packed mixed-view recovery](../browser/scan-recovery.mjs) for
[#92](https://github.com/prism3d-app/prism3d-cad/issues/92) uses an
irregular open mesh strip and a noisy translated cloud rotated about two
axes. It recovers an unknown `1.25` correction, rejects a radial outlier,
and recovers one explicitly approved missing interior cell. The reader
independently checks the raw sample references, registered points and
inferred-triangle mask. A conflicting calibration, degenerate anchors,
sparse overlap, unapproved dropout and a one-sample-short budget refuse
without output. The host terminates a disposable worker and cold retries
from unchanged observations; both successful replies are identical.
The report identifies the 105-sample, 168-face fixture by digest and
records worker and round-trip times. Its sample residual is not a
bound on the unmeasured original grip.

## Fit two measured mounting bores

`fitMount` from `@prism3d/cad/scan` returns a **proposal**, not an edit.
Keep the grip, the original measurements and the editable mount separate.
The calibrated mounting plane must be parallel to design XY and both
cylinders must be along the same signed Z direction. Select each bore's
near and far rims explicitly. Never assign them by order, radius or
nearest centre. No automatic conversion of a scan or arbitrary-axis fitting.

```ts
const proposal = fitMount({
  space: "design", units: "mm", toleranceMm: 0.05,
  plane: seatSamples,
  holes: [
    { name: "mount/left", near: leftTop, far: leftBottom },
    { name: "mount/right", near: rightTop, far: rightBottom, confirmedDiameterMm: 4.2 },
  ],
  spacing: { fixed: "mount/left", confirmedMm: 14 },
});
```

- Each list contains at most 512 `Witness` records: `observation` ID,
  original nonnegative sample `index` and registered `point` in design mm.
  The caller must supply measured samples with verified provenance, not
  inferred patches. Do not reuse a witness across selections. The operation
  does not read files, infer units or establish authenticity.
- Fit the seat's mean Z from at least three non-collinear points. Fit
  each rim by centred circle least squares and mean radial distance.
  Require at least six samples per rim, a well-conditioned spread, no
  angular gap of 120° or more, and two distinct stations. Corresponding
  centres and radii must agree within the supplied tolerance. Return the
  shared centre, cylinder diameter, axis and depth. Confidence describes
  sample coverage, not a probability. Check `maxResidualMm` and the
  individual named witness residuals before considering a proposal.
- `fitted` and `spacingMm` always report measurements. `sketch` and
  `proposedSpacingMm` include any explicit confirmations, each labelled
  `fitted` or `confirmed`. A spacing edit leaves the chosen centre fixed
  and moves its mate along the measured baseline. The returned sketch
  circles and depths can drive editable cuts. `deviation` is the distance
  from each selected point to its proposed circular rim; unmeasured surface
  error remains unknown. No claim of wall thickness or print readiness.
- A confirmation never rescues missing evidence. Refusals name a region:
  `insufficient` for inadequate coverage, `ambiguous` for a non-unique
  pairing or incompatible rims, `residual` for excessive fit error,
  `interference` for overlapping proposed cuts, or `invalid-input` for
  bad selection data. Preserve the prior design and request correction.

Run `bun test packages/scan/__tests__/fit.test.ts` and `bun run test:browser`.
The original example fits two holes 12 mm apart, confirms 14 mm spacing,
and verifies that order, grip geometry and measured observation provenance
remain independent of that change.
`bun run test:occt` also exercises the packed proposal against STEP stock:
the fixed hole stays at x=10 mm while the other moves from x=22 to x=24.
Both are measured in the returned B-reps, not just in the proposal.

## Rebuild a tilted mount without remeshing the grip

Use `fitMeasuredMount(selection, accepted)` for a design-space sketch on a
tilted plane. Supply a named datum: three distinct references (`origin`,
`along` and `across`) in the selected measured plane. They define the
right-handed orientation; the fit then finds the mean seat height in
that frame and checks all selected samples. The datum determines the
bore direction: the tool checks near and far rims in its plane coordinates,
not a separate free-axis cylinder solve. It refuses a poorly distributed
rim, excessive residual or a pose inconsistent with the selected plane.
The fit returns centres in design mm, unit axes, coverage and residuals.

`accepted` is the caller's retained registry of **registered measured
samples**, not reconstructed vertices. Use stable `{ observation, index }`
references for the datum, plane, rims and retained-surface witnesses.
Duplicate IDs are ambiguous and an absent ID cannot become a sample.
The SDK checks membership, not scan authenticity: it cannot detect a
caller who mislabels an inferred point as measured. Keep raw inputs, masks
and calibration with the caller. Neither API guesses geometry from missing
observations, and confirmations cannot replace insufficient evidence.

`replaceMeasuredMount(grip, options, accepted)` previews both blind pockets
on the **same** exact mesh (`errorMm: 0` describes its triangles, not scan
accuracy). `options.mount` is the measured selection. Select two separate,
non-touching triangle disks by `{ bore, faces }`, keyed by bore name on
that exact grip. Each carries an old pocket inside one strictly convex
rim on the named seat. The new pockets must point into the grip, fit
within their rims, and satisfy the requested `minWallMm` to the retained
stock and each other. The circular sketch is analytic; the preview
uses an inscribed polygon with `sides` facets. It neither welds nor fits
the untouched surface, and rechecks the rebuilt mesh for a single closed
embedded shell. Return no partial mesh on refusal. The caller owns face
selection and adoption; face IDs are not persistent across source edits.

- `retained.fromFaces[i]` maps the original face to output face `i`.
  These triangles have identical coordinates and winding, so their
  surface-to-surface deviation is exactly zero. `retained.measuredUpperMm`
  bounds the distance from each selected untouched witness to that
  surface before and after the edit, not the unknown unmeasured grip.
- `seatUpperMm` and each patch's `sourceUpperMm` check the selected
  seat and bore measurements against the input grip. These and the
  untouched samples must satisfy the independent `maxMeasuredOffsetMm`.
  `fitted` preserves the original measurements; `sketch` reports
  how far the proposed rims depart from them after a confirmed edit.
- Work is limited to 8,192 registry samples, 512 references per fit
  group, 3–128 untouched witnesses, at most 1,024 source and output
  faces, and 8–128 facets per bore (multiples of four). No arbitrary
  curved seams, through-bores, whole-scan conversion or print approval.

Run `bun test packages/scan` and `bun run test:browser`. The packed
[tilted fixture](../browser/scan-mount-fixture.mjs) measures a faceted,
asymmetric grip with two noisy blind bores on a plane rotated about two
axes. The offline worker checks an as-measured preview and a 12-to-14 mm
spacing edit with the left bore fixed. The host measures the generated
rim and floor vertices independently of the fit, compares all 58
untouched triangles exactly, and checks all 73 witness identities against
the original registry. The admitted 190-face preview bounds untouched
sample offset below 0.00701 mm. A wrong patch, missing witness, sparse
rim, cut beyond the seat, insufficient wall, measured deviation and
one-face-short budget all refuse. Cancellation leaves the sources intact;
a fresh worker returns the identical edited result. The browser report
includes fixture and result digests plus worker and round-trip timings;
each request has a five-second harness deadline, not an SDK latency
guarantee.
