# Hollow a closed miniature through one selected cap

Use `hollowMiniature` from `@prism3d/cad/attachments` in a disposable
worker. Unlike [radial hollowing](attachments.md#open-and-hollow-a-freeform-solid),
this operation follows the local surface of an asymmetric body. It is
conservative: a valid solid need not admit this particular inset.

```ts
import { hollowMiniature, miniatureLimits } from "@prism3d/cad/attachments";

// The host resolves a datum and picks a face on this exact source.
const source = { bytes, errorMm: 0, sha256: originalDigest };
const result = await hollowMiniature(source, {
  version: 1, sourceSha256: originalDigest, openingFace: 0,
  axis: { name: "bird/base", origin: [0, 0, 0], direction: [0, 0, -1] },
  thicknessMm: 1, toleranceMm: 0.25,
}, miniatureLimits);
if (result.ok) console.log(result.wall, result.output.sha256);
```

Supply a fixed, non-shared `mesh.xyz32.tri32.v1` byte view in design mm,
with the lower-case SHA-256 of exactly that view. The triangles themselves
are the source (`errorMm: 0`), not an approximation of some other geometry.
Require a single closed embedded outward mesh and a positive band
`thicknessMm ± toleranceMm` (each parameter positive and at most 10⁶ mm).

`openingFace` is a zero-based seed on the only planar cap at the named
support plane. The signed coordinate axis points **out**, and its origin
must see the whole rim from inside both loops. All other points of the
retained stock must lie strictly behind that plane. No arbitrary curved
cuts, multiple mouths or blind choice of a nearby face. A face index
means nothing on a different digest, even after a reorder.

## What is proved

Keep the exterior triangles. Propose a displacement of `thicknessMm`
opposite the sum of incident area vectors, projected into the opening
plane at rim vertices. Reverse the inner winding and bridge the two
loops. **No distance is inferred from that construction.** Read the
encoded float32 result back before accepting:

1. Require strict inward motion against each incident retained face,
   no collapsed or flipped triangles, the same outward opening with
   consistently oriented lip and one embedded outward closed shell.
   The lip participates in intersection and topology checks.
2. `exteriorDeviationMm` compares retained corners with the source.
   Zero displacement with unchanged connectivity proves zero deviation
   over the whole retained region, excluding the intentionally removed cap.
3. `wall.lowerMm` uses [minimum boundary clearance](analysis.md) of the
   complete outer and inner skins. Exact squared distances and conservative
   box pruning include non-corresponding triangle interiors and skew edges.
   `outerFace` and `innerFace` locate that pair on the **original**.
   `upperMm` bounds both directed distances: barycentric interpolation
   of paired corner displacements cannot exceed the largest length
   (`upperFace`). Expand the measured interval by 10⁻⁸ mm on each end
   and guard the requested endpoints against arithmetic rounding. Require
   the entire interval to fit. Only the connecting lip is excluded.

On success, `output` is a new packed surface with its own SHA-256.
`recipe` is the captured request. `lineage.cap` lists removed source faces.
For `N = lineage.retained.length`, output faces `i` and `N+i` are the
exterior and interior from source face `retained[i]`. Each lip face
`2N+j` maps to the retained rim neighbour `lip[j]`.

Refusals have `ok: false`, no geometry and a `reason`. `unsupported-opening`,
`collapse`, `contact` and `wall` give the source digest and `faces`
(requested seed, affected region or witness pair). `wall` includes the
failed bounds. Stop on `invalid-mesh`, `invalid-recipe`, `unsupported-version`,
`source-mismatch` or `limit` (field in `limit`). No repairs or fallback.

## Bounds, lifetime and evidence

Before copying or hashing, reserve for `F` source faces and `V` vertices:

- `inputBytes` and `outputBytes` each at most 49,160. Output reserves
  `8 + 12 × (2V + B)` bytes. `faces` reserves `B = 2F + 4 ≤ 1,024`:
  removing a disk with `R` rim vertices removes at least `R − 2`
  triangles, then the lip adds `2R`. This admits at most 510 input faces.
- `pairs` reserves `F(F−1)/2 + B(B−1)/2 + F² ≤ 1,000,000` potential
  pairs across both inspections and skin clearance. Compact face lineage
  and geometry grow linearly; inspection diagnostics on invalid inputs
  can grow with the pair count. These are work and payload caps, not
  a browser heap guarantee. All four limits are required nonnegative
  safe integers up to `miniatureLimits`. Success reports `reserved`.

The host keeps its original bytes, body/revision identity, selection,
authority and history. Send only private copies; terminate the worker to
cancel. Discard late replies and retry cold from the original. Recheck
the invocation, digest, exact recipe, datum and current host state before
adoption. These are geometry checks, not print advice, slicing or approval
to run an engine.

After a [frozen install](../README.md#build-and-test), run
`bun test packages/attachments` and `bun run test:browser`. The packed
offline Chromium consumer checks a [23 mm bird](../browser/miniature-fixture.ts)
with 192 input and 384 output faces. Independent floating-point projections
and segment distances give 0.815519 and 1.019586 mm minima for 1 and
1.25 mm edits. At Z = 9, Y = 0.35 mm a direct chord checks the section:
the exterior stays at X = −7.2712 and 9.5271 mm while the cavity narrows.
On the recessed feather, corresponding pairs alone pass a 0.24 mm
minimum (0.260183 mm); the actual closest pair (68, 66) fails at
0.210832 mm. Separate cases pinch the flanks to 1.8 mm, collapse the
crest with a 2 mm edit, exhaust work, cancel and replay in fresh workers.
