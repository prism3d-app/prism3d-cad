# Open a named cap or draft one wall

These [OCCT adapter](README.md#packed-solid-adapter) operations use the
same pristine, solved, hole-free, convex XY extrusion as [named edge
finishing](README.md#finish-a-named-prism-edge). They preserve the
stock ID and keep the host responsible for the saved face reference,
selection qualifiers, receipts, current revision and authority through
adoption. They do not change `solid.shell` or `solid.taper`.

## Uniform shell

`solid.shell-profile/1` takes `{wallMm}` from 0.01 to 1,000 mm. Supply
five ordered design-mm inputs, no transforms:

1. The exact current binary v4 extrusion with exactly one reference,
   `<producer>/start` at Z=0 or `<producer>/end` at the extrusion depth.
2. The same three ordered profile occurrences as the original extrusion.
3. `feature/prism`, `solid.prism-receipt.v1`, no references. Import
   `PrismReceipt` and `prismReceiptFormat` from `@prism3d/cad/occt`.
   Use compact UTF-8 `JSON.stringify` of exactly these fields:

```ts
const receipt: PrismReceipt = {
  extrudeJson, // original evaluated string, including whitespace
  recipeSha256: extrusion.provenance.recipeSha256,
  bodySha256: stock.sha256,
  producer: "pad",
  sketchStep: "panel",
};
```

Recheck the solved section and authoring IDs, original pins, exact
recipe, binary replay and unique face map. Use the opening's handle on
this reimport only. The pinned binding uses **positive** inward thickness
and intersection joins. Offset every supporting line inward by `wallMm`
and intersect its original neighbours. Require the entire shorter
polygon and an inner floor that far from the **opposite** cap. Reject
collapsed offsets, lost short walls and blind floors that disappear.
This is one opening and one thickness, not variable-thickness shelling.

## One-wall draft

`solid.draft-profile/1` takes `{angleDeg}` with absolute value from
0.01 to 30 degrees. Use the same five inputs as `solid.fillet-profile`,
including the closed `feature/selection` witness. Require an explicitly
named neutral cap and a named side wall incident along one complete
straight edge. The order of those two references is immaterial. The
original directed sketch endpoints are not interchangeable. Do not
strip qualifiers, infer a wall, or select a split edge by order.

Pull **from the neutral cap into the stock**: +Z for start, −Z for end.
At distance `s` along the pull, the selected support line moves inward
by `s × tan(angle)` with the angle converted to radians. Negative angles
expand the section. Require at least 0.001 mm absolute shift at the far
cap. Keep the neutral section and the other support planes fixed.
Adjacent wall trims may change but must meet the same neighbours.

## Verification and limits

Require a unique solution at every corner (unit-normal determinant
above 10⁻⁶), at least 0.001 mm of each retained edge and that much
clearance to every nonincident support. Compare every expected face
against all measured planar trims by its complete vertex set, within
10⁻⁶ mm, with a one-to-one match. The open cap is a rim with **both**
loops. For a shell, subtract the expected cavity volume. For draft,
vertices vary linearly with height, so integrate the quadratic section
area using `(A0 + 4 × Amid + A1) × depth / 6`. Require volume agreement
within 0.001 mm³ and one valid solid. Any failure returns no geometry.

Allow at most 256 KiB stock, 168 KiB profile inputs and 128 KiB witness,
256 KiB result, 1 GiB working reservation, 15 s per invocation and a
minimum tolerance of 0.001 mm. The example caller may impose a smaller
aggregate byte budget. Run `bun run test:occt` for the separately timed
30 s [packed wall batch](walls.mjs) and independent native reimport.

On a 40 × 24 × 8 mm prism starting at (4,4) with a 6 × 6 mm triangular
corner removed, open start with 1.5 mm walls and end with 2 mm walls.
Check all five perpendicular clearances including the clipped corner,
measure the retained floor and probe the opening from both ends. Draft
the front wall by ±5° with each neutral cap; expect a far shift of
±0.699909 mm, about 111.985489 mm³ removed or added and unchanged wall
supports. The [controls](wall-checks.mjs) check reimported positions,
volumes, cancellation, exhaustion, refusal and cold replay. No general
draft, app integration, manufacturing approval or execution grant follows.
