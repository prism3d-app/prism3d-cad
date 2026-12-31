# Compare a proposed correction without applying it

`compareCorrection` in `@prism3d/cad/analysis` takes two complete, already
placed meshes and an independent current plan. It does not accept a preview
patch or generate repaired geometry. Run once in a disposable worker.

```ts
const comparison = await compareCorrection(original, proposed, {
  version: 1, bodyId: "fin", placementSha256,
  before: { revision: "v1", sha256: originalDigest },
  after: { revision: "v2", sha256: proposedDigest },
  faces: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  maxMoveMm: 0.5, process: { nozzleMm: 0.4 },
});
if (comparison.ok) {
  // A probe on an unedited face may see a different opposite wall.
  console.log(comparison.before.samples[10], comparison.after.samples[10]);
}
```

Both `PackedSurface` inputs contain `bytes` (the exact selected
`mesh.xyz32.tri32.v1` view), its lower-case SHA-256 `sha256`, and
`errorMm: 0`. No conversion, implicit transform or inference about an
earlier analytic surface. Revisions must be distinct; equal bytes are
allowed as a baseline. `placementSha256` is the digest of the host's
current placement and scale receipt for this comparison, not a transform
to apply. Use a new request after changing the body, either revision,
placement, scale, selection, movement allowance or process profile.

Supply a plain-data plan. The result carries its snapshot and the SHA-256
of the UTF-8 `JSON.stringify` of that snapshot, including field order.
Keep the exact plan, job identity and digests with the host and reject
a mismatch after any asynchronous work. These consistency checks do not
authenticate a plan or authorize adopting a change. Never reuse a
dismissal from another comparison.

## Locality and measurement

`faces` must be sorted, unique original face IDs scoped to the before
digest. Require byte-identical topology including winding and face order.
Only vertices whose **every** incident face is selected may change.
Every other 12-byte point record must match, including signed zeros.
Check each displacement against a positive `maxMoveMm` by squared length
on the [exact analysis grid](analysis.md#limits-and-checks). `moved`
reports numerical changes and distances in mm. `unchanged` refers to
positions, not bytes or revision identity. A signed-zero-only change
inside the editable region does not move a vertex.

Reinspect both complete surfaces. Require one embedded outward shell
each. The before/after reports contain their own volume and error,
face-indexed centroid rays, and the same findings and unavailable checks
as `printability`. `thickness` and `gap` are the first usable opposing
hit (face and distance in mm), or `null`. `errorMm` covers numerical
rounding, not sampling error. A ray is not the minimum over a wall.
An unmodified face can have a different opposite hit. Do not pair findings
by position in the array or infer approval from a disappearing warning.

`process: {}` supplies no assumptions. The [process checks](analysis.md)
are optional individually; omit unavailable fields. Never infer a nozzle
from geometry. A warning is not a hard refusal. A successful comparison
does not predict printing success or change a model.

## Budget and recovery

Check both headers before copying either payload: each at most 49,160
bytes and 1,024 triangles. The pair shares a limit of 2,000,000 probe
target tests (`2 × F × (F − 1)`), so even matching 1,024-face inputs
are too large. Stop topology inspection on the first diagnostic. Allow
one bidirectional sample and at most four face-local findings per face
plus three axis findings per mesh. The combined compact JSON reply is
limited to 2,400,000 bytes.

On `invalid-plan`, `source-mismatch`, `invalid-mesh`, `limit`, `topology`,
`outside-region` or `motion`, discard the whole candidate comparison.
No partial finding set or output mesh is returned. Terminate the worker
on cancellation, timeout or loss of authority. Retry with fresh copies
of both unchanged sources and recheck current access before use.

Run `bun test packages/analysis` and `bun run test:browser`. The
[offline consumer](../browser/correction.mjs) changes an asymmetric fin
from 0.25 to 0.75 mm. With a 0.4 mm nozzle, four thin-wall estimates
disappear but four fragile-detail notices remain. The same geometry
without process assumptions retains the wall measurements. The worker
refuses an incomplete region and repeats the comparison after cancellation.
