# Evaluate one CAD operation (protocol 1)

This is the caller boundary from [ARCH-0003](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/adr/0003-hybrid-cad.md).
The [packed example](../browser/consumer.ts) uses a synthetic operation, not a
qualified engine, extension ABI or manufacturing result. It runs in an offline
worker with Web Crypto in a secure context.

```ts
import { Evaluator } from "@prism3d/cad";

const client = new Evaluator(description, limits, execute);
const available = client.describe();
const result = await client.evaluate(recipeJson, sourceBlobs);
if (result.ok) {
  // Check the current edit, purpose and grant before using any result.
  console.log(result.provenance, result.outputs);
} else {
  console.log(result.reason);
}
```

## Host and adapter handoff

The trusted host resolves **one** provider. Its `Description` is `{pins,
operations}`. Each operation is `{operation, version, inputs, outputs}` with
ordered arrays of representation names for inputs and outputs. `describe()`
returns a copy without invoking the executor. A match requires the exact pins,
operation, version and both signatures, not just the engine name.

`execute(job)` is a host callback returning a promise. The SDK supplies a fresh
`id`, `recipeSha256`, the parsed `recipe`, immutable `sources` in operand order
and an `AbortSignal`. Only the first three are control data; the host maps the
others to bounded binary transport and cancellation. Engine handles stay with
the worker. The host checks grants, approvals and qualification for the operation
and target before dispatch and again on acceptance. The SDK does not grant
access, load code or implement the worker sandbox.

## Recipe

Supply a JSON string, at most 65,536 UTF-8 bytes. Use unique field names and
only the fields below. Numbers are finite binary64; positive integers must be
exactly representable safe integers. Names (including geometry IDs, references
and parameter keys) match `[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}`. Digests are
64 lowercase hex digits. The TypeScript [contract](../packages/evaluation/protocol.ts)
also describes the host bindings.

| Field | Meaning |
| --- | --- |
| `protocol` | `1`, independent of the operation and build versions |
| `pins` | `{engine, adapter, extension}`: SHA-256 of each exact build artifact or package; use distinct roles, not release labels |
| `operation`, `version` | Capability operation name and positive integer revision |
| `parameters` | Map of named numeric inputs. Lengths in mm, angles in degrees, independent of display settings. The operation defines permitted keys, domains and meaning. |
| `toleranceMm` | Positive geometric tolerance in mm |
| `inputs` | Zero to 64 ordered source descriptors, one binary blob per descriptor |
| `outputs` | One to 64 named `{id, representation}` ports. Declare only intended results, never temporary tools. |

Each source has `id`, `representation`, `references`, `bytes`, `sha256`,
`space` and `units`. `id` identifies a stable operand occurrence, not a buffer
index. IDs are unique within each list. References are distinct caller-owned
names scoped to that input, e.g. `face/1` or `datum/axis`. Never infer them
from triangle order, a nearby shape or a worker handle. `bytes` is the positive
byte count; the digest covers the exact binary contents, not the placement.

- `space: "design"`: `units: "mm"`, **no** transform. Already-placed geometry
  must not be placed again.
- `space: "local"`: `units` is `mm`, `cm` or `in`. Convert coordinates to mm
  (×1, ×10, ×25.4), then apply the required row-major 3×4 `transform` to a
  column point. Translation entries 3, 7 and 11 are in mm. Use right-handed
  axes, rotate normals without translation and preserve winding. The first two
  rotation rows must have unit length and zero dot product; their cross product
  must equal the third row (absolute tolerance 1e-9). No reflection, shear or
  model scaling. `placePointMm` applies a negotiated placement.

For example `fixture.place` takes UTF-8 `[1,2,3]` in cm on `step-1/foot`,
rotates +90° around Z and translates by `(12,8,1)` mm. `mount` must contain
`[-8,18,31]` mm. The [browser test](../browser/run.mjs) verifies the exact
bytes and digest after first refusing an unsupported version.

## Results, lifetime and recovery

`recipeSha256` hashes the **original UTF-8 JSON bytes**. Whitespace, order,
references, source digests, placement, tolerance and pins all matter. Persist
the original string if exact replay is required; do not hash a reserialization.
The invocation ID is not part of the recipe. Even identical retries have new
IDs. Bind both to the host session, design generation, purpose and current grant.

An executor must echo `id` and `recipeSha256` on every reply:

- `{ok: true, outputs}` adds a binary `data` Blob to each requested port.
  The SDK checks completeness, IDs, representations and sizes, and returns
  outputs in **requested** order with `bytes`, `sha256`, `space: "design"`
  and `units: "mm"`. Provenance includes the invocation and the checked recipe.
  A reversed `base`/`figure` pair is valid; an unrequested cutter is not.
  Adapters must validate parameters, representation contents, geometric
  correctness and references. Receipt of bytes does **not** validate topology,
  fit, manufacturing suitability or freshness for Slicer.
- `{ok: false, reason}` reports `unsupported`, `unavailable`, `withdrawn`,
  `limit` or `failed`. Mesh operations may also report `invalid-mesh`,
  `disjoint`, `contact-only`, `empty-result` or `disconnected-result`
  (see [Boolean semantics](../engines/manifold/README.md#two-operand-adapter)).
  For `invalid-feature` (an impossible feature at a named location),
  `missing-reference`, `ambiguous-reference` or
  `split-reference` also return the requested `inputId` and `reference`.
  Refuse rather than silently remapping. No refusal returns partial bodies.
- For `sketch.solve` version 1 only, an executor that can identify conflicting
  constraints may reply with `{ok: false, reason: "constraint-conflict",
  inputId, references: ["anchor", "width"]}` plus the invocation identity.
  The evaluator copies **1–64 distinct** references requested on that input,
  or reports `invalid-result`. The adapter must map solver tags to actual
  constraint IDs; the evaluator checks scope, not the mathematical cause.
  The set need not be minimal. Use `failed` rather than inventing IDs when
  the cause cannot be located. Keep the previous sketch on any refusal.
  See the bounded [PlaneGCS adapter](../engines/planegcs/README.md#solve-an-axial-sketch).
  This diagnostic does not advertise an installed solver.
- The client also reports `invalid-request`, `source-mismatch`, `stale`,
  `missing-input`, `invalid-result`, `cancelled` or `timeout`. A host exception yields `failed`.
  Retry with a new invocation, never another provider behind the user's back.

`maxInputBytes` and `maxOutputBytes` are positive aggregate binary limits.
The client snapshots immutable Blob ranges without detaching undo, draft or
save buffers. It hashes one blob at a time; budget for the source and result,
the largest transient readback and Web Crypto copies, host transfers, engine
scratch, resident history and display buffers. These limits are not process
memory ceilings. The host must enforce limits during production, not just on
completed output, and release worker resources on every terminal path.

Each evaluator has one active call. A new call (even invalid), `cancel()` or
the `timeoutMs` timer (1–2,147,483,647 ms) aborts the old signal and settles
without waiting for a late reply. A JavaScript timer cannot interrupt a
synchronous engine or free its memory. Run such work in a disposable worker,
terminate it on abort or withdrawal and discard late messages. Use a separate
evaluator to compare a candidate; only an explicit edit can adopt it.
See [caller tests](../packages/evaluation/__tests__/caller.test.ts) for
replacement, repair, separate outputs and independent comparison.

## Incremental rebuilds

Set `maxRetainedBytes` on the evaluator or `bindAdapter` limits to opt in.
Keep one evaluator per design, provider and grant. Call `rebuild` in dependency
order, using the current resolved input descriptors and Blobs for each step:

```ts
const result = await client.rebuild("mount", exactRecipeJson, [stock, cutter]);
if (result.ok) {
  const part = result.outputs.find(port => port.id === "mounted");
  // Supply part.data, bytes, sha256, representation and design-mm placement
  // to the next operation. Its input occurrence has its own stable ID.
  console.log(result.provenance.reusedFrom, part?.sha256, client.retainedBytes);
}
client.release("removed-step");
// At teardown:
client.release();
```

The caller owns the graph and resolves all parameters, references and source
identities. Never submit the previous geometry in place of a failed dependency.
Supply `undefined` for an unresolved input slot to get `missing-input`; if
dependencies are unknown, stop that branch rather than guessing an order.
Rebuild only known independent work. A changed upstream output digest changes
its dependent recipe. Identical resolved data can be reused even if another
branch changed. See the [cold versus incremental example](../packages/evaluation/__tests__/rebuild.test.ts).

Each step retains at most one successful result. A hit requires matching
**exact** recipe bytes by digest, fresh capability and admission checks, and
verification of every input. A hit receives a new invocation ID and
`provenance.reusedFrom` identifying the original evaluation, not a claim that
the engine ran again. `evaluate` always runs cold and never reads or replaces
retained results. Compare alternatives on a separate evaluator.

The default byte budget is zero. `retainedBytes` counts only retained binary
payloads, not metadata, transient readbacks, caller references or process
memory. Budget for an independent copy during a cacheable rebuild. Retention
is capped at 256 steps and evicts least recently used steps whole. Oversized
successes still return to the caller but displace the prior step without
being retained. Cancelled, stale and failed work cannot replace a success.
Releasing a matching step cancels its pending rebuild; revoking the grant
clears every retained entry. Neither releases caller-owned results. No
adapter sessions, engine handles, source history or project files are cached.
