# Split a part to fit an envelope

`splitForEnvelope` from `@prism3d/cad/attachments` is a design edit
candidate, not a plate placement. It runs the [keyed split](attachments.md)
and checks the actual stored triangle bytes. Supply an independent host
binding and the requested plan. See the [packed example](../browser/keys.ts).

```ts
const binding = {
  bodyId: "beam", revision: "v2", sha256,
  axis: { name: "seat", origin: [20, 1, 9], direction: [1, 0, 0] },
  negativeId: "left", positiveId: "right",
} as const;
const source = { ...binding, bytes, errorMm: 0 };
const result = await splitForEnvelope(source, {
  ...binding, version: 1, widthMm: 8, heightMm: 4, depthMm: 6,
  clearanceMm: 0.2, minWallMm: 2, maxFaces: 64, envelopeMm: [176, 40, 20],
});
```

## What is bound

Use one exact `mesh.xyz32.tri32.v1` placed in design mm and the SHA-256
of that byte view. No source error, transform, second placement or
unit conversion. Use distinct caller-assigned body and piece identifiers.
The current revision, source digest, IDs, datum name, origin and signed
coordinate direction must match the plan. **Negative always owns the key.**
A reversed direction or changed cut position requires a newly accepted
binding. Never select IDs by size, face order or proximity.

Use plain data. The output includes a snapshot of the plan, SHA-256 of
its UTF-8 `JSON.stringify` representation, and each piece's exact bytes
and digest. A property-order change can invalidate the plan digest.
The host checks the original plan, source, job identity and authority
again before adopting both outputs atomically. A digest is not authority.

## Geometry and measurements

One connected solid with coordinates in ±1,024 mm. A transverse plane at
an exactly representable float32 coordinate must produce one convex seat
loop. No contact with an existing vertex, oblique cut, multiple openings
or rotation search. Width and height follow the next two cyclic axes.
The common outer cut rim uses the same edge interpolation on both sides.
The opening, tip and floor are rectangular. The socket reserves an extra
0.000125 mm on each side and beyond the tip for float32 placement, plus
the existing arithmetic allowance. Report actual dimensions. Refuse
collapsed geometry, changes exceeding the rounding reserve or a missed
fit rather than widening a second time.

Recheck each encoded body as one embedded outward shell. Recover key and
socket surfaces and retained stock from the stored vertices and checked
construction topology. Require containment on both lateral axes and a
deeper socket. Check clearance across all skin triangles, including the
tip and floor, and from the key to the opposite retained exterior. For
straight parallel panels the lateral fit is fixed during insertion and
the tip gap is smallest when seated. The coincident seat is intentional.
Each `wallLowerMm` bounds separation from its own retained exterior;
it is not a global printability estimate.

Compare min/max coordinates over every vertex including the protrusion
against per-piece XYZ spans in the fixed design basis. Equality on the
exact stored geometry is allowed. A conflict gives side, ID, axis,
permitted and actual span, excess, extreme coordinates and local vertex
indices. Those indices locate this trial only. No inferred bed orientation
or claim that the pieces fit on one plate together.

## Limits and recovery

Budget at most 1,024 faces and 49,160 bytes per input or output. The
source view is checked before copying; the two output counts include
the cut, seat and feature. Use a disposable worker with a host deadline.
Terminate it to cancel, discard late responses and retry on original data.
`invalid-plan`, `stale`, `invalid-mesh`, `limit` (input admission),
`unsupported-cut` (including construction budget, impossible dimensions
or an invalid rounded result), `fit` and `oversize` return no piece bytes.
Process advice and manufacturing approval are separate.

Run `bun test packages/attachments` and `bun run test:browser`. The
asymmetric 300 mm beam tapers from 40 × 20 to 32 × 15 mm with a shifted
centre. At x=20 the 170 mm negative stock spans **176 mm** with the key.
A 175 mm limit must fail. Moving the cut to x=10 reduces the span to
166 mm and changing the allowance to 0.4 mm updates the socket. Recheck
the key section, tip gap, wall, original digest and cold replay.
