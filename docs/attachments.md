# Form mating parts and hollow meshes

`@prism3d/cad/attachments` operates on [design-mm triangle meshes](analysis.md)
with `errorMm: 0`: edit the supplied mesh itself, not a speculative source
surface. An `Axis` names a datum in the caller's design. Resolve it before
calling; never use triangle numbers as pocket or assembly identity. Its
`origin` is on the seating plane and `direction` is a signed coordinate unit
vector pointing **from first to second** (outward for a single shell).

```ts
import { attach } from "@prism3d/cad/attachments";
import { createPrimitive } from "@prism3d/cad/polygon";

const top = createPrimitive({ kind: "box", sizeMm: [20, 16, 6] });
const bottom = {
  ...top,
  points: top.points.map(([x, y, z]): [number, number, number] => [x, y, z - 6]),
};
const pair = attach(bottom, top, {
  kind: "magnets", axis: { name: "mount/centre", origin: [1, 0, 0], direction: [0, 0, 1] },
  diameterMm: 6, depthMm: 2, sides: 32,
  clearanceMm: 0.1, minWallMm: 1, maxFaces: 512,
});
// pair.first.mesh and pair.second.mesh are still in their assembled poses.
```

## One interface per operation

`attach(first, second, options)` requires two outward solids on opposite
sides of the same planar seat. Only the coplanar end triangles are removed.
An annulus connects the existing boundary to the new feature. One simple
convex seat is supported; a second cut on a perforated seat is refused,
including overlapping cutters. No separate tools or construction bodies
are returned. Give the two results stable IDs in the caller's recipe.

- `kind: "magnets"` cuts both blind recesses to `depthMm`. `diameterMm`
  is the **insert** diameter. `clearanceMm` is a radial allowance on
  each body. The polygon circumscribes the required circular opening,
  not the reverse. In the example, the minimum opening is about 6.2 mm.
  The vertices are farther from the axis by the secant factor
  `1 / cos(π / sides)`. Allow for that upper bound in the independent
  [manufacturing plan](manufacturing.md); the example uses 0.05 mm
  diameter tolerance with 0.001 mm separately established surface error.
- `kind: "pin"` creates an integral polygonal pin on the first part and
  a wider socket on the second. The pin's circumdiameter and projection
  are `diameterMm` and `depthMm`. Reserve the requested allowance both
  radially and beyond the tip.
- `splitKeyed(mesh, {axis, widthMm, heightMm, depthMm, clearanceMm,
  minWallMm, maxFaces})` clips an existing solid at a **transverse**
  plane. No vertices on the cut, coplanar patches or multiple loops.
  The negative half receives the rectangular key and the positive half
  a complementary socket. Width and height follow the next two design
  coordinates cyclically (Y and Z for a cut along X). Keep the two
  meshes in place; do not apply the assembly pose again.
- For stored float32 parts, use [a checked split against a build envelope](split.md).
  It binds both output identities to the resolved cut and measures the entire
  part, including the key, before returning either mesh.

Both pin and key results measure the minimum separation of the new side
and end triangles, not the intentionally coincident seating faces. Magnet
results measure the smaller projected wall radius minus insert radius.
`clearanceLowerMm` is a lower bound after arithmetic allowance. The
socket adds 4 × 10⁻⁸ mm to the specified gap to reserve rounding headroom.
Each part's `wallLowerMm` bounds the distance from the new feature skin
to the retained exterior, including the blind floor. This is not a
global wall-thickness analysis of unrelated stock.

For a dense figure with an authored collar and an independently measured
B-rep conversion, see [fitting a detailed sculpt](dense-fit.md). The
large figure stays intact; only the closed foot takes part in the local
attachment construction.

## Open and hollow a freeform solid

For a digest-bound opening on an irregular miniature, use
[`hollowMiniature`](miniature.md). It checks stored float32 geometry and
locates failures on the source. It does not silently replace `hollow`.

`hollow(mesh, {axis, thicknessMm, toleranceMm, maxFaces})` removes a
planar end cap, moves the retained skin's vertices radially toward the
axis origin, reverses the inner skin and bridges the opening. The origin
must see the whole rim from inside. This is **not** a general normal
offset. It works best for dome-like shells with a clear line to the
opening. Inner and outer skins must be disjoint and the result must be
one embedded outward shell.

The minimum surface gap gives `lowerMm`. The largest displacement of
corresponding vertices bounds displacement across the paired triangles
by convexity, giving `upperMm`. Both bounds include arithmetic error.
The whole interval must lie within `thicknessMm ± toleranceMm`, with a
strictly positive lower target. This compares the two skins, not the
connecting lip or a physical extrusion model.

## Limits and reproduction

Positive lengths up to 1,000,000 mm; round features require 8–128 sides
in multiples of four. Pass an integer `maxFaces` at most 1,024 per mesh
including the source. [Analysis range and quadratic costs](analysis.md#limits-and-checks)
apply; use an isolated worker. Coordinates are binary64; converting the
result to float32 requires fresh error evidence and manufacturing checks.
Source meshes are not mutated. On `RangeError` discard the whole operation,
correct the datum, dimensions, geometry or budget and retry. No automatic
fallback, slicing, package approval or engine qualification.

Run `bun install --frozen-lockfile --ignore-scripts`, `bun test packages/attachments`
and the [packed browser check](../README.md#build-and-test). The original
fixtures vary magnet diameter, check both encoded outputs with the public
manufacturing API, measure a keyed split in Chromium and bound a hollow
asymmetric dome. No sibling checkout, service, printer or provider is needed.
