# Rebuild a protected sculpt alternative

`@prism3d/cad/protection` checks one [packed sculpt](packed-sculpt.md)
alternative in a disposable worker. It returns a cold geometry candidate
and evidence, **not** permission to adopt. The caller owns the original
binding, preview, document, authority, undo and recovery. A sculpt-only
result cannot stand in for this check.

## Host inputs

1. At protection creation keep immutable, already placed design-mm
   `PackedSurface` bytes with `errorMm: 0`, their digest, the body ID and
   original edit generation. Keep this baseline across subsequent edits.
   Use the [seat or pocket](protection.md#what-identifies-a-region) anchor
   and a packed, exact solid gauge. Require `maxDeviationMm: 0`; the
   dense subset deliberately refuses even equivalent retriangulation of
   protected records. `minClearanceMm` is an independent lower limit.
2. From the original trusted plans store `interfaceDigest(baseline, plan)`
   for every required name. It includes the operation version, body,
   original generation, baseline digest, complete anchor, tolerances and
   gauge digest. `baseline` here contains `body`, `baselineGeneration`
   and `baselineSha256`. Keep the **complete** sorted nonempty required
   set outside the submitted job. Also retain the sorted, unique original
   protected triangle IDs proven to survive each change, including their
   referenced vertices. Never reconstruct this history from a matching
   index or a current digest. Unknown, lost or ambiguous continuity must
   stop the host before invoking the worker.
3. Retain a checked preview's ordinal. Independently verify its atomic
   patch against the trusted source, materialize the expected result in
   private storage and hash the **actual** mesh and mask views. For an
   unchanged mask use the original mask digest. Bind the selected request
   with `previewDigest(previewJob, limits, ordinal)`. This covers the
   preview invocation, body, generation, frame, version, mesh and mask
   digests, motion ceiling, selection, ordinal and complete operation.
   Neither digest helper authenticates a caller.

```ts
import {
  admitProtectedSculpt, rebuildProtectedSculpt, type ProtectionScope,
} from "@prism3d/cad/protection";

const trusted: ProtectionScope = {
  body, baselineGeneration, baselineSha256, generation,
  sourceSha256, maskSha256,
  required: [{ name, planSha256, retainedFaces }],
  preview: { invocation: previewId, ordinal, requestSha256, meshSha256, maskSha256: expectedMaskSha256 },
};
const input = { baseline: originalSurface, plans: [originalPlan], edit: coldJob };
const admission = admitProtectedSculpt(input, trusted, limits);
// Only on admission.ok: send private copies of the selected views.
// In a new authorized disposable worker:
const result = await rebuildProtectedSculpt(input, trusted, limits);
```

Use the same `sculptLimits` fields for both jobs. `coldJob` must specify
`mode: "rebuild"`, a new unique invocation, and exactly the chosen operation,
not a client patch. `plans` must match all independently retained names
and digests in ascending name order. An omitted plan, a same-name gauge
substitution or an edited original with a reused ID cannot qualify.

## What is checked

- Check the complete job and budgets before copying. Snapshot arguments,
  verify each fixed, non-shared selected view against its digest and compare
  retained inputs again after hashing. Inspect the original, current and
  rebuilt geometry and each gauge as single closed, outward, embedded
  shells. Re-evaluate the selected operation from source and read back
  the actual float32 candidate, not a submitted patch.
- On **each** body resolve the named seat and, for a pocket, the straight
  wall and backing. Include every whole triangle with any corner at or
  in front of the original floor. A triangle omitted only when all corners
  are strictly behind that plane cannot cross the protected depth, by
  linearity. No point can project in front of the seat. Apply the same
  bounded seat and opening predicates to this slab; unsupported partitions
  refuse. Translate witnesses back to the full mesh's original IDs.
- Require exactly the retained IDs, byte-identical index triples and
  referenced XYZ records on the baseline, current mesh and result.
  Reject protected slots in the edit's affected set, even for a coplanar
  split. The host must still establish that no intervening operation lost
  identity. A protected patch has zero permitted displacement.
- Check each dab and the path between adjacent centres against the full
  protected patch, including mirrored paths, **without consulting the
  mask**. Expand closed segment boxes by the major radius. This encloses
  every supported brush, so a near miss may conservatively refuse. It
  does not add dabs or change the sculpt operation.
- Measure minimum boundary distance from the entire gauge (`faceA`) to
  the entire shell (`faceB`), including remote walls. Require the lower
  bound after rounding to meet the requested minimum. A contact always
  fails. The gauge must extend in front of the seating plane and the
  body must extend past the gauge's deepest point. These witnesses rule
  out nested shells even with positive boundary separation.

`ok: true` includes the cold result, snapshotted `scope` and per-name
`evidence` for `original`, `current` and `candidate`. Compare with trusted
requirements, preview, complete patch, expected binary digests, generation,
invocation and current permission before a single explicit adoption.
Never use returned requirements as the authority. On cancellation, timeout,
lost access or stale reply terminate the worker, discard its output and
retry from retained sources in a fresh invocation only.

`ok: false` returns **no candidate**. `binding` or `plan` requires checking
identity, digests and the complete original plan set. `lineage` needs
explicit repair; `anchor`, `opening` or `clearance` means the geometry
cannot prove fit. For `threat`, move the stroke away rather than relying
on a mask. The packed sculpt refusals and limits also apply.

## Aggregate envelope and evidence

Use at most four plans. Each gauge has at most 1,024 faces. A slab has
at most 512 triangles, including crossing stock; a larger slab refuses
rather than sampling. Precharge the original, current source, mask, worst
case output including growth and any returned mask, and all gauges against
**one** ceiling of 1,920,008 bytes, 60,000 vertices and 100,000 faces.
This does not admit a 100k source plus a gauge. Limit combined inspections
to 64 million projected and 2 million exact candidate pairs, reserving
`n(n−1)/2` of each per `n`-face slab. Gauge traversal shares the sculpt
job's node and candidate limits; every protected-face sweep test also
counts as a candidate. Add 2,048 fixed bytes and 24,576 per plan for the
retained IDs, three sets of evidence and bindings to the existing reply
reservation. The ceilings are not resident-memory estimates: separately
budget host retention, transfers, private snapshots, index and scratch.

Run `bun test packages/protection` and `bun run test:dense` following
the [packed ARM64 setup](dense-inspection.md#reproduce). The [offline
caller](../browser/dense-pocket.ts) authors a 24,128-face original
miniature with a 32-sided 1 mm opening and a 0.25 mm recess. The limiting
diameter is `cos(π/32)` mm within 0.000001 mm; the axial gap is 0.125 mm.
Check 160 original protected IDs independently across all three shells.
Terminate an invocation, refuse a masked crossing, then accept a remote
adaptive stroke in a fresh worker. Check exact preview agreement, both
output digests and all retained inputs. These measurements do not certify
interactive speed, manufacturing suitability or production use.
