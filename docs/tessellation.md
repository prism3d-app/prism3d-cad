# Convert a bounded OCCT solid without replacing its source

`tessellateSolid` in `@prism3d/cad/manufacturing` returns a cold evaluation
receipt and separate evidence for the **same** placed triangle bytes.
It is not an import path for arbitrary B-reps and not manufacturing approval.
The [packed example](../engines/hybrid/curved.mjs) retains the unmeshed
source and starts a [disposable worker](../engines/hybrid/conversion-worker.mjs)
for each conversion.

```ts
import { tessellateSolid } from "@prism3d/cad/manufacturing";

// In the authorized worker, after verifying the binding and build.
const conversion = await tessellateSolid(kernel, pins, recipeJson, sourceBlob, grant);
if (conversion.ok) {
  const { result, evidence } = conversion;
  console.log(result.provenance.recipeSha256, evidence.outputSha256,
    evidence.surfaceErrorMm, evidence.spans);
}
```

## Requests

Use [protocol 1](evaluation.md), `operation: "solid.tessellate"`, `version: 1`.
One `solid.occt.binary.v4` source with no selected references, one
`mesh.xyz32.tri32.v1` output with the **same** caller-assigned ID.
Pass the exact JSON, not a reserialization of the receipt. The source
is in design mm or local mm translated by at most 1,000 mm per axis.
No rotations, scaling or unit conversion. The result is in design mm;
do not apply placement again. Parameter sets are exclusive:

| Family | Expected local geometry and parameters in mm |
| --- | --- |
| Sleeve or open enclosure | `outerMm`, `innerMm` are **radii** about Z at (0,0); `heightMm` from z=0; `floorMm` zero for a through bore, otherwise the cavity bottom height. |
| Mount or plinth | `lengthMm`, `widthMm`, `heightMm` along positive XYZ from the origin; `filletMm` zero for a box, otherwise four equal vertical corner radii. |

Supply `deflectionMm` in **both** cases. Dimensions other than explicit
zeros are 1–100 mm; require at least 1 mm of remaining wall, cavity depth
and straight run between fillets. Absolute linear deflection is 0.005–1 mm,
angular deflection 1 radian. Limit each curved radius to 1,000 times
the linear setting before calling the native mesher. `toleranceMm` is a
separate acceptance threshold, not proof of achieved quality.

The caller supplies independent dimensions for a known construction,
the approved OCCT binding and its pins, and the current source digest.
The worker checks the recipe and binary digest, then requires one valid
unmeshed solid, expected volume, and a unique face for each analytic role
by bounds, surface, area and trims. Reimport can retain older triangles:
reject premeshed inputs rather than silently reusing that discretization.
This is a consistency check under the trusted source and binding contract,
not authentication or shape recognition for untrusted files.

## What the bound covers

The pinned `occt-wasm` 5.29.0 `meshShape` group offsets and lengths count
**index elements**. Accept only a complete, contiguous partition aligned
to triangles, matched bijectively via `faceGroupsIndexed` on this exact
shape. Store the analytic role and zero-based triangle span, never an
ordinal or kernel hash as persistent identity. Bind those spans to body,
source digest, invocation, original recipe digest and output digest.

For each cylinder, sort actual angular samples around its own centre.
Full circles include the closing panel; quarter circles include both
specified endpoints. Each consecutive pair must span at most π/2 and
form a vertical rectangle with two triangles between the specified planes.
The maximum distance in **either** direction between the ideal arc and
its chord is `r × (1 − cos(gap / 2))`. Use the largest measured value
(`chordMm`), not a vertex sample. The same radial correspondence works
at every height. Straight walls have zero chord error.

`endpointMm` encloses local endpoint differences including height rounding,
limited to 0.00001 mm. Linear interpolation cannot amplify the maximum
endpoint displacement. Caps may use only the matching wall rims at their
own elevation. Require consistent cap orientation and one embedded closed
outward shell; the planar differences at outer boundaries and holes are
bounded by the same displaced rim strips. Only identical local coordinates
share indices. Never weld by proximity. Check the actual float32 positions
after translation; a collapsed or crossed seam fails inspection.

`surfaceErrorMm` is the sum of the chord and endpoint bounds, maximum
measured placement rounding `placementMm` and a 0.000001 mm allowance for
the 0.0000001 mm analytic checks and numerical arithmetic in this domain.
It bounds the supplied analytic model and placed triangulation, not printer
accuracy or a later Boolean. Refuse when the bound exceeds `toleranceMm`.

## Limits and recovery

Use a fresh authorized worker with an external deadline (15 s in the
example) and memory isolation. The 256 KiB source cap and bounded shape
and meshing settings do not limit native heap growth. Before expanding
groups or copying the result, enforce at most 1,024 triangles and 3,072
raw vertices; placed output is at most 49,160 bytes. [Inspection](analysis.md)
and the existing [manufacturing limits](manufacturing.md) still apply.
Host termination is required to interrupt synchronous kernel calls.

On unsupported geometry, uncertain accuracy, invalid mesh, stale bytes,
limit or loss of authority, discard the candidate. Retry from the retained
source. A changed feature, pose, deflection, tolerance or build requires
fresh evidence even if output bytes happen to match. Recheck current
revision, grants and independently expected dimensions and landmarks;
validate only the exact final outputs against the current plan. Keep the
validator build with its evidence. A separate preview is never a substitute.

Run `bun test packages/manufacturing` and the [packed hybrid suite](../engines/hybrid/README.md).
The through bore, filleted mount and enclosure use 0.18 and 0.02 mm
requests. The coarse meshes must fail the fine requirement. Each fine
mesh must pass an independent placed-byte readback, including the bore
or cavity and its floor where applicable. Repeat with fresh workers and
compare source and result digests and the entire output mesh.
