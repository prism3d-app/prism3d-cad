# Check a named mechanical interface

`@prism3d/cad/protection` compares a complete proposed mesh with the
originally protected one. It does not infer identity from triangle numbers,
a mask or the last accepted preview. Keep one trusted plan per named
interface. Check **all** required plans before adoption; a missing plan,
failed check or ambiguous reference requires repair, not automatic removal.
For a dense sculpt job use the narrower [protected rebuild](packed-protection.md)
with a zero-deviation policy and independently retained lineage.

```ts
import { createPrimitive } from "@prism3d/cad/polygon";
import { checkInterface, type InterfacePlan } from "@prism3d/cad/protection";

const block = createPrimitive({ kind: "box", sizeMm: [6, 6, 2] });
const plan: InterfacePlan = {
  anchor: { kind: "seat", name: "figure/seat", origin: [0, 0, 0], inward: [0, 0, 1] },
  gauge: { ...block, points: block.points.map(([x, y, z]) => [x, y, z - 2.5]) },
  minClearanceMm: 0.49, maxDeviationMm: 0,
};
const report = checkInterface(plan, original, proposed);
if (report.ok) {
  console.log(report.name, report.candidate.clearance, report.deviation);
} else {
  console.log(report.reason); // Discard proposed, retain the plan and original.
}
```

The [packed consumer](../browser/analysis.ts) uses the seated
[miniature](polygon.md), refuses a moved seat and checks a remote tip
edit: 0.5 mm boundary gap and zero protected surface displacement.

## What identifies a region

Use the [analysis mesh](analysis.md) in design millimetres, `errorMm: 0`
(the indexed surface itself), one closed outward embedded shell per input.
`inward` is **one signed unit coordinate axis**, not an arbitrary normal.
The seat is the entire connected outermost planar face set at the specified
axial coordinate. That plane is exact even when `maxDeviationMm` is
positive. Reordering faces and vertices is harmless.

- `kind: "seat"` requires a disk with the specified origin strictly inside.
- `kind: "pocket"` uses the [manufacturing Opening](manufacturing.md#paired-pockets)
  fields `name`, `mouth`, `inward`, `depthMm`, `diameterMm`, `toleranceMm`.
  The seat must be one annulus, not a collection of similar openings.
  Removing it must separate exactly one shallow recess from the surrounding
  stock. Protect the entire seat, wall and floor together. Recheck the
  straight blind recess at the **original axis** with the manufacturing
  checker. Report `opening.measuredDiameterMm` and its error separately
  from gauge clearance and deviation. This is the limiting centred
  diameter through the full depth, not a best-fit circle or printer fit.
  Its independent dimensional tolerance must cover both facets and
  arithmetic. The same principal-axis, exact plane and rectangular
  wall-panel limits apply: wall subdivisions, taper and a second opening
  can be refused. Never search for a replacement bore by size.

## Independent measurements

Supply a **solid clearance gauge** in its intended position, not a
construction step to print. It must extend in front of the seat, and
the stock must extend farther inward than the gauge. With disjoint
boundaries these witnesses exclude containment in either direction.
The gauge can be an inset fit envelope, not necessarily the whole mate.
For both original and proposed bodies, `clearance` checks the minimum
over the **full** surfaces, including face interiors and edge pairs.
Require `distanceMm - errorMm >= minClearanceMm`, never just a sampled
gap. Contact cannot pass even at zero minimum. Both `minClearanceMm` and
`maxDeviationMm` must be finite in [0, 10⁶] mm.

For each protected patch, cancel internal edges between exactly
coplanar triangles with the same orientation. If all remaining directed
segments and oriented supporting planes match, every bounded planar
region has the same oriented boundary and hence covers the same area.
This proves zero displacement even after interior retriangulation.
Otherwise use the maximum of the two [directed deviation](analysis.md)
intervals. Accept only if `upperMm <= maxDeviationMm`; an inconclusive
bound refuses, even if all sampled points agree.

Success returns `reference` and `candidate` evidence with current face
IDs and vertex masks, plus the deviation interval. Use each mask **only**
on its own mesh, for example to propose a [masked retry](sculpt.md).
Recheck the retry from scratch. A remeshed side can violate clearance
without moving a single original vertex. Reasons on refusal are `plan`
(invalid frame, dimensions or gauge), `surface` (invalid body), `anchor`
(missing or ambiguous seat), `opening`, `clearance` and `deviation`.
No partial mesh or replacement reference is returned.

## Caller responsibilities and checks

Persist the original reference mesh, exact plan including gauge geometry,
units, placement and tolerances, and bind their digests to the protected
body ID, named occurrence and revision. Preserve them through undo, reload
and subsequent edits. Never advance the baseline after each check, which
would allow cumulative drift. Recheck the current candidate and authority
before accepting. The SDK neither authenticates that evidence nor owns
history, protection changes, saved files or manufacturing qualification.

The [analysis limits](analysis.md#limits-and-checks) apply separately to
each mesh, including the 1,024-face limit and quadratic checks. Run in a
disposable worker. Reproduce with `bun install --frozen-lockfile --ignore-scripts`,
`bun test packages/protection` and the [packed offline browser check](../README.md#build-and-test).
Tests include two identical recesses, pin clearance, bore diameter after
reload, a refused crossing stroke, masked retry, reindexed seat and a
remesh losing clearance while all original vertices stay fixed.
No sibling checkout, printer, account or service is needed.
