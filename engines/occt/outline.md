# Raise or engrave a named planar outline

Use `solid.raise-outline/1` or `solid.engrave-outline/1` on the unique
positive-Z `end` of a [pristine solved prism](README.md#finish-a-named-prism-edge).
The saved sketch, font, text settings, artwork and alignment remain
caller-owned. This proof accepts **rectilinear polygons**, not font
files, text, SVG, external resources or curves. It does not wrap artwork
or approximate a diagonal. `solid.outline` remains the preset F.

## Bind the request

One design-mm `solid.occt.binary.v4` target and a single output with
that same body ID. Supply the five ordered inputs:

1. The exact unmodified target with one reference `<producer>/end`.
   No `near`, `place`, wall, start, other bodies or transform.
2. `profile/source`, `profile/solution`, `profile/binding` as for the
   original `solid.extrude-profile/1` with no hole.
3. `feature/outline`, `solid.prism-outline.v1` with one or two ordered
   references naming the outer contour and optional counter (hole).
   Use compact UTF-8 `JSON.stringify` of the closed `PrismOutline`
   record exported with `prismOutlineFormat` by `@prism3d/cad/occt`.

```ts
const witness = {
  extrudeJson, recipeSha256, bodySha256, producer: "pad", sketchStep: "panel",
  contours: [
    { id: "letter/O", points: [[0, 0], [10, 0], [10, 12], [0, 12]] },
    { id: "letter/counter", points: [[2, 2], [2, 10], [8, 10], [8, 2]] },
  ],
};
const parameters = { depthMm: 2, offsetXMm: 10, offsetYMm: 8, minWidthMm: 0.8 };
```

The target digest and original extrusion JSON digest are independent
checks. Recheck the selected build, ordered source ports, original solve,
sketch step and fixed solution, then reproduce the target bytes before
reimporting. Require the unique face origins on the reimported prism.
The caller binds the exact current outline, contour order and IDs,
producing step, solve and extrusion receipts, authority and invocation
through adoption. A successful replay is not proof of permission.

## Shape and limits

Points are in mm in the design XY basis before translation. Map `(x,y)`
to `(x + offsetXMm, y + offsetYMm, extrusion depth)` exactly once. The
offset is measured from design zero, not kernel UV or the minimum stock
corner. Each coordinate and offset is in [−1000, 1000]. Positive `depthMm`
and `minWidthMm` range from 0.01 to 1000. Raise along +Z; engrave along
−Z and leave more than the requested tolerance beneath the cut.

Each contour has 4–32 vertices. Close implicitly. Require alternating
horizontal and vertical edges, a simple counterclockwise outline, and,
if present, one simple clockwise counter strictly inside. Reject even
when the kernel would silently normalize winding. Every edge length,
nonadjacent edge separation, inter-contour gap and distance to each
stock boundary line must exceed `minWidthMm + 2 × toleranceMm`.
For these orthogonal segments the coordinate boxes are the segments.
After excluding contact and crossing, one interior witness establishes
nesting. The stock is convex, so its half-plane checks extend along the
entire edge. This conservative geometric guard is **not** a printer limit.

Require one valid resulting solid and a volume change matching signed
polygon area times depth within both 0.000001 mm³ and one part per
million. A malformed witness or unsupported selection refuses; a failed
width, containment or winding check identifies its contour. A through
engraving reports the cap. Keep the previous good result separately.
Budget 256 KiB target, 168 KiB total profile inputs, 128 KiB outline,
256 KiB output, 1 GiB working reservation, 15 s per invocation and
at least 0.001 mm tolerance. The host can set lower input limits.

`bun run test:occt` runs the [packed controls](outline.mjs) on a clipped
40 × 24 × 8 mm prism starting at (4,4,0). The 72 mm² block O gives
7,680 mm³ at 2 mm height, 7,608 mm³ after shifting 12 mm and reducing
height to 1 mm, and 7,428 mm³ engraved 1.5 mm. The recessed asymmetric
36 mm² mark leaves 7,500 mm³. Check sections through the stroke, counter,
unchanged stock and remaining floor, then compare all four native readbacks.
Reject a too-thin outline, misplaced origin, through cut, stale payload
and insufficient budget. Cancel and retry without changing source bytes.
