# Cut a blind hole on a named prism cap

Use the same [five design-mm inputs and closed receipt as shell](walls.md#uniform-shell).
One exact pristine, solved, strictly convex, hole-free extrusion, one
unqualified cap reference, no transforms or imported stock. Bind the original
extrusion and sketch receipts to the current stock and producing step.
The worker replays the extrusion byte-for-byte, then checks the actual
reimported cap. One `solid.occt.binary.v4` output retains the stock ID.
Keep names, expressions, selection and current authorization at the host.
Check revision, grants, pins and the complete result before adoption.

| Protocol 1 operation | Accepted | Not accepted |
| --- | --- | --- |
| `solid.hole-profile/1` | One simple blind hole or one cylindrical counterbore | Through, countersink, pattern or a missing shoulder |
| `solid.tap-profile/1` | One blind pilot with a modeled right-handed internal groove | Cosmetic, left-hand, stepped, external or standard fastener thread |
| `solid.thread/1` | Existing preset grooved rod | Named stock or internal groove |

Use exactly these common numeric parameters:

```ts
const pilot = {
  centerXMm: 36, centerYMm: 20, axisZ: -1,
  diameterMm: 6, fitMm: 0.2, depthMm: 3,
};
const counterbore = { ...pilot, counterDiameterMm: 10, counterDepthMm: 1 };
const tap = { ...pilot, pitchMm: 1 };
```

The centre is absolute design XY (each within ±10,000 mm), not a cap
centroid, stock offset or UV. For `<producer>/start` at z=0 require
`axisZ: 1`; for `<producer>/end` at the extrusion depth require `axisZ: -1`.
Depth is positive along this inward axis, measured from the selected cap.
Require nominal diameter, adjusted diameter and depths in 0.01–1,000 mm.
`fitMm` is a nonnegative **diametral addition**, applied exactly once:
each pilot wall moves out by half that amount. The counterbore requires
both extra dimensions; the wider diameter is final, and its depth is less
than the pilot depth. Keep at least 0.001 mm plus 0.00001 mm numerical
reserve at the floor, every outline support (including clips), and both
the radial shoulder and its depth step. Use the largest cut radius.

For a tap, require only `pitchMm` in addition to the common fields.
Use 2–4 whole turns (depth agreement within 10⁻⁹ mm), pitch ≥0.25 mm
and less than the adjusted pilot radius. Cut a trapezoidal groove from
the pilot to a root radius larger by half a pitch. Half-widths are 0.35
pitch at the pilot and 0.10 pitch at the root. The groove centre starts
at design +X. Looking along +Z in design coordinates, use the radial
vector `(cos θ, axisZ × sin θ)` at inward travel `pitchMm × θ / (2π)`.
The pinned binding's −Z local X points toward −X; half a pitch of phase
compensates for that difference, **not** a handedness flip.

Verify the signed turns and volume before returning geometry. Calls that
cannot establish the groove extent, classify its flanks, reproduce stock
or resolve the datum refuse. An impossible depth, size or axis reports
`invalid-feature` on the selected cap. Never clamp a cut or substitute a
plain pilot for a failed tap. Retain the previous accepted body separately;
retry with corrected inputs in a fresh worker. There is no printer,
material, production or fit guarantee.

## Conformance

`bun run test:occt` runs the [packed examples](bores.mjs) in a separate
30 s batch with the existing 15 s job deadline, 1 GiB working reservation,
256 KiB stock, 168 KiB solve triple, 128 KiB witness and 256 KiB output
ceilings. A caller can set a smaller aggregate budget. Minimum requested
tolerance is 0.001 mm. Measured volume must agree within 0.001 mm³.
For a full-turn tap the removed fraction of each annulus varies linearly
from 0.70 at the pilot to 0.20 at the root. The [controls](bore-checks.mjs)
integrate that radial shell independently of the Boolean.

On the offset 40 × 24 × 8 mm clipped prism, change the pilot fit from
0.2 to 0.4 mm on both caps. Verify 6.2 → 6.4 mm pilots at unchanged
10 mm counter diameter. The nearest support is x+y=66, not the bounding
box. Check both inward signs, then edit pitch/depth from 1/3 to 1.25/3.75
mm. The [native reader](readback.cpp) reimports the nine exact B-reps,
measures cylindrical axes, radii and trims, the full cut's Z interval and
minimum distance from cut skin to all five side walls. It probes both
flanks and the land in the signed frame at eight angles per turn. Browser
checks also probe the retained floor, shell count, cold replay, unchanged
source bytes, refusal, limits and cancellation. These checks cover the
named cases, not arbitrary helical tolerances or general thread continuity.
