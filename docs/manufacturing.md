# Validate a manufacturing mesh handoff

`validateManufacturing` in `@prism3d/cad/manufacturing` checks an existing mesh against current design
requirements, not a preview label. It does not tessellate solids, repair
meshes, qualify providers, plan a plate or write a file. The same checks
apply to a [newly tessellated result](tessellation.md) and to reuse. This implements the SDK
side of [ARCH-0003](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/adr/0003-hybrid-cad.md).

```ts
import { validateManufacturing, type ManufacturingPlan } from "@prism3d/cad/manufacturing";

const plan: ManufacturingPlan = {
  mode: "joined", surfaceToleranceMm: 0.01,
  parts: [{
    id: "mount", recipeJson, sha256, surfaceErrorMm: 0.001,
    pose: [[0, 0, 0], [2, 0, 0], [0, 3, 0]],
  }],
};
const report = await validateManufacturing(plan, [result]);
if (report.ok) {
  // Recheck current revision and authority before using these bytes.
  for (const part of report.parts) console.log(part.id, part.sha256, part.volumeMm3);
} else {
  console.log(report.reason, report.partId);
}
```

## Two independent inputs

1. The host supplies a **trusted current plan**, not one inferred from the
   candidate. Allowlist only final printable IDs. Never allowlist construction
   steps or cutters. Keep the exact [protocol 1](evaluation.md) `recipeJson`
   for each final step, including its source digests, ordered transforms,
   references, parameters and build pins. `sha256` is the independently
   accepted digest of this output's exact placed bytes. Bind that digest to
   verified `surfaceErrorMm` evidence, including placement and conversion
   error, before considering reuse. Neither the requested tolerance nor
   the receipt alone establishes achieved accuracy. Refuse unknown error;
   zero means the mesh itself is the reference. Require
   `0 ≤ surfaceErrorMm ≤ recipe.toleranceMm ≤ surfaceToleranceMm`.
2. Pass one or two final `Evaluator` results. A pair may share one recipe
   (repeat the exact string on both parts) or come from two final steps.
   Output and result order do not matter. The check recomputes SHA-256 of
   the original UTF-8 recipe string, compares the parsed recipe to receipt
   provenance, matches all declared ports, rehashes the exact Blob bytes
   and requires the receipt and plan digests to agree. No extra outputs,
   duplicates, intermediates or partial successes. This is a consistency
   check, not authentication of an untrusted host or an engine signature.

Use plain data matching the [types](../packages/manufacturing/contract.ts).
All coordinates are right-handed design millimetres. Each `pose` is three
independently expected non-collinear landmarks present as exact float32
vertices, in **already placed** coordinates. The digest binds the full
orientation and position, even on symmetric meshes. Do not apply a second
transform. The landmarks are not persistent references across tessellations.
Only `mesh.xyz32.tri32.v1` is accepted, one outward, embedded closed
component per output. The [analysis limits](analysis.md#limits-and-checks)
apply: at most 1,024 triangles and 49,160 bytes per mesh. Each recipe is at
most 65,536 UTF-8 bytes. Run in a disposable worker for quadratic topology
checks and allow for snapshots, hash readbacks and separate returned Blobs.

## Paired pockets

`mode: "detachable"` requires two independently named `opening` records,
one on each part, e.g.:

```ts
const base = {
  name: "base/pocket", mouth: [0, 0, 0], inward: [0, 0, -1],
  depthMm: 2, diameterMm: 6.2, toleranceMm: 0.04,
} as const;
const figure = { ...base, name: "figure/pocket", inward: [0, 0, 1] } as const;
```

The mouth centres must coincide; inward directions must be opposing signed
unit coordinate axes. The seat is the outermost plane. The axial mouth
coordinate and absolute floor coordinate (`mouth + inward × depthMm`)
are each rounded to float32 only within the approved surface error.
Require distinct planes and a flat floor at that exact mesh depth. Dimensions,
positive tolerances and errors are capped at 1,000,000 mm. The diameter
tolerance is absolute, less than the target diameter and independent of the
surface tolerance. Joined mode has no detachable interfaces.

For each straight, blind polygonal pocket, project all triangles in front
of the floor along the axis. The smallest distance from the centre to any
projected triangle (including edges and interiors), doubled, limits a
centred insert. Check the entire depth rather than one arbitrary cut.
Require one inward-facing loop of rectangular wall panels, each split on
a diagonal, matched rim and bottom edges, and a backing floor at the axis.
Every wall vertex must also fit the upper diameter bound. Reserve twice
the per-side error plus numerical allowance within each diameter tolerance.
`measuredDiameterMm`, `limitingFace` and `errorMm` refer to this placed
mesh check, not a guarantee of fit on the source or on a printer.
Unsupported geometry (including taper, oblique axes, additional wall
subdivisions or stock crossing the seat) can be conservatively refused.
This is not a proof of remaining wall thickness or adhesion.

## Acceptance and recovery

On success, `parts` follow **plan** order. Bind the returned IDs, unchanged
bytes, digests, invocation and recipe digests, pose and measurements to the
exact saved revision and plan. Keep editable sources separately. Snapshot
inputs at invocation; the host must still discard late results after edits,
failed rebuilds or loss of access. Do not substitute an older valid result.
`ok: false` blocks the whole handoff with a `reason` and, where identified,
`partId`. Correct the plan, rebuild or obtain stronger evidence and retry.
Process advice is separate, non-blocking and cannot override a refusal.

Run `bun install --frozen-lockfile --ignore-scripts`, `bun test packages/manufacturing`
and the [packed browser check](../README.md#build-and-test). The tests use
original stock, independently calculated polygon dimensions and stand-alone
evaluation receipts, not an application, service or printer. The packed
worker refuses a tighter requirement and retries successfully. This does
not authorize package distribution or enablement.
