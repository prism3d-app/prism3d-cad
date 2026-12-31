# Preview dense strokes without changing the source

Use `@prism3d/cad/sculpt` for a **finite set of alternatives**, not
consecutive dabs applied to a shared mutable surface. Each job runs in
one disposable worker. No prepared state, handle or grant survives it.
For gestures and history the host remains authoritative.

```ts
import { admitPackedSculpt, sculptPackedMesh, sculptLimits, type SculptJob } from "@prism3d/cad/sculpt";

const job: SculptJob = {
  version: "sculpt.v1", space: "design", units: "mm",
  invocation: "preview/19", body: "figure", generation: 3,
  source: { bytes: meshBytes, errorMm: 0, sha256: meshDigest },
  mask: { format: "mask.f32le.v1", bytes: maskBytes, sha256: maskDigest, sourceSha256: meshDigest },
  mode: "preview", alternatives: [{ ordinal: 0, faces: selectedFaceIds, stroke }],
};
const limits = { ...sculptLimits, maxMoveMm: 0.25 };
const admission = admitPackedSculpt(job, limits);
// Only if admission.ok: transfer private copies of both views to a fresh worker.
// In that worker, with the received job:
const reply = await sculptPackedMesh(job, limits);
```

## Bind inputs before copying

Supply plain structured data, **already placed** `mesh.xyz32.tri32.v1`
triangles and a mask in the same vertex order. Use the [packed inspection
rules](dense-inspection.md) for fixed non-shared `Uint8Array` views and
lower-case SHA-256 hex digests of their exact contents. `errorMm: 0`
means edit the supplied geometry itself. The mask has exactly four bytes
per vertex, little-endian IEEE float32 in [0,1]. No header, missing
weights, clamping or assumed transfer. Supply explicit zero bytes for
an unmasked surface. A mask is not mechanical protection.

The host binds both digests and the source order to one body and edit
generation. Use distinct invocation IDs even for retries. IDs use the
SDK identifier syntax. Use nonnegative safe integers for generation and
unique alternative ordinals. `faces` must be nonempty, strictly increasing
source triangle IDs. Use the [brush and falloff rules](sculpt.md#stroke-rules)
with `detail: null`. Draw, grab, inflate, deflate, smooth, flatten and
signed curved stamps use the same displacement code as `sculpt`.

Preflight checks the aggregate request, header, mask length, digest
syntax and reply reservation. The worker repeats admission, snapshots
the arguments, verifies both private copies, checks every weight and
requires a single outward, closed, embedded shell. No trust is placed in
an inspection report supplied by the caller.

## Read a patch, then independently rebuild

On success, compare `binding` with the expected invocation, version,
mode, design frame, body, generation, mesh and mask digests, mask format
and movement limit. Each patch repeats its validated `request`, including
ordinal, selection and operation. Compare structured fields, not JSON
member order. A refusal applies to the **whole** job. Never reuse a late
reply, combine alternatives or apply one alternative to another.

- `mode: "preview"` returns `patches` in request order, `work` and
  `candidate: null`. Each patch has `before` and `after` vertex and face
  counts, sorted unique `positions: [{ vertex, point }]` in source index
  order, and sorted unique `affectedFaces`. A `point` is the replacement
  XYZ triple, not a delta. Compare and replace only numerically changed
  components so unchanged signed zeros survive. `correspondence: "identity"`
  means no vertex, edge, face, index or mask reference is removed, added
  or renumbered. No append, compaction or mask edit is allowed here.
  Check the complete patch before displaying any part of it.
- For `mode: "rebuild"` start a **new invocation** with exactly one
  original alternative and the trusted inputs, never a client patch.
  Recalculate all vertices, materialize the actual float32 geometry and
  inspect the full candidate independently. Require exact patch agreement
  and verify every candidate byte against the expected replacements,
  including header, exterior positions and all triangle indices. Check
  the returned `candidate.sha256` against the binary `candidate.bytes`.
  The original mask stays unchanged. This is a geometry candidate only.

The local path considers the complete incident star of each selected
vertex and fixes stars crossing the selection boundary. After rounding,
each changed face must retain positive normal agreement with its original
and the signed volume must remain positive. Since connectivity and all
other triangles are unchanged, only changed/changed and changed/unchanged
pairs can introduce intersections. Sweep the former, then query the
original bounding tree for each new face, ignoring obsolete entries for
changed faces. Use closed boxes and exact intersection predicates, including
nonadjacent surfaces. This checks the final pose, not a swept path.

Before any adoption the host must independently check the complete
required set of [original protected interface plans](protection.md),
current source, invocation, generation, recipe and authority. **This
operation alone cannot approve a protected edit.** If proof is missing,
ambiguous or out of budget, discard it. On cancellation, timeout or loss
of authority terminate the worker, discard late replies and retry only
from unchanged retained inputs. The host owns one explicit undoable
adoption, undo data, drafts and persistence.

## Limits and recovery

Supply every `sculptLimits` key. All counts are nonnegative safe integers;
`maxMoveMm` is a positive supported design length up to 1,000,000 mm
applied to the **stored** displacement. Lower ceilings are allowed.

| Scope | Maximum |
| --- | --- |
| Source | 100,000 faces, 60,000 vertices, 2,160,008 mesh + mask bytes; packed inspection ceilings still apply |
| Whole batch | 8 alternatives, 4,096 selected faces counting repeats between alternatives, 64 dab centres per alternative |
| Local collision work | 2,000,000 tree node visits; 1,000,000 projected changed pairs and leaf candidates combined |
| Full inspections | 128,000,000 projected pairs and 4,000,000 candidate pairs combined, never more than one [inspection budget](dense-inspection.md) per mesh |
| Combined reply | 2,400,000 bytes of compact UTF-8 JSON metadata plus binary candidate, not JSON-encoded byte arrays |

Reserve 1,024 fixed bytes plus 1,024 per request, 96 per centre and
400 per selected face (IDs and at most three XYZ records). Reserve the
full candidate bytes before rebuilding. A selection that fits a preview
may not fit a rebuild. `work` counts full inspection pairs separately
from local traversal; `reportBytes` is the reservation, not heap usage.

`ok: false` returns a `reason`, not a partial candidate. Check `limit`
for an invalid or exhausted budget; `source-mismatch` means the payload
failed verification. Correct `invalid-job`, `selection`, `mask`, `stroke`
or `depth` before retrying. `budget` covers excessive motion; `empty`
means nothing moved at stored resolution. For `surface`, check the source
and proposed geometry, brush direction and position. Unexpected worker
failure is not acceptance.

## Reproduce

Run `bun install --frozen-lockfile --ignore-scripts`, `bun run check`
and `bun run test:dense` on the [isolated ARM64 setup](dense-inspection.md#reproduce).
The [packed caller](../browser/dense-brush.ts) uses the original 100,000-face
three-lobed miniature. It terminates one invocation, refuses eight
alternatives under a seven-alternative limit, then tries all six brushes
and both stamp signs. A 0.02 mm draw with coincident reflected hits
moves the half-weight tip by 0.01 mm, the opposite tip by 0.02 mm and a
fully masked neighbour by zero (0.000001 mm witness tolerance). Compare
the draw to a complete fresh rebuild with **zero byte differences**.
Small fixtures compare every mode to the whole-mesh path and reject a
locally upright fan that pierces the remote bottom.

Three more cold rebuilds each use a fresh container, browser and worker
under the same 1 GiB, no-swap cap. Check the candidate digest on every
trial. Read `baselineBytes` and `peakBytes` separately: the latter is the
whole cgroup high-water mark, not a difference or a worker heap estimate.

The SDK's `timing` fields are diagnostics, not identity or adoption
evidence. `sourceMs` includes mask decoding, mesh expansion and full
source inspection. `indexMs` measures local index preparation. `editMs`
measures the batch of local alternatives including collision checks, or
the cold full edit and serialization. `recheckMs` measures the second
complete inspection and normal check in a rebuild. The harness also
records worker time including hashes, host copy time and total round trip.
Neither these correctness checks nor a fast local kernel establishes
an interactive frame rate, threshold or production qualification.
