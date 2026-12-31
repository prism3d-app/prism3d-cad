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
with `detail: null` or [one adaptive pass](#fan-edits). Draw, grab, inflate, deflate, smooth, flatten and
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
  A topology job also returns `candidate.mask` with `bytes` and `sha256`;
  bind the verified mask to the new mesh digest and generation. A position-only
  job leaves the original mask unchanged. This is a geometry candidate only.

The local path considers the complete incident star of each selected
vertex and fixes stars crossing the selection boundary. After rounding,
each brush-displaced face must retain positive normal agreement with its
pre-stroke triangle and the signed volume must remain positive. Since the
fan boundary and all other triangles are unchanged, only changed/changed and changed/unchanged
pairs can introduce intersections. Sweep the former, then query the
original bounding tree for each new face, ignoring obsolete entries for
changed faces. Use closed boxes and exact intersection predicates, including
nonadjacent surfaces. This checks the final pose, not a swept path.

Before any adoption the host must independently check the complete
required set of [original protected interface plans](packed-protection.md),
current source, invocation, generation, recipe and authority. **This
operation alone cannot approve a protected edit.** If proof is missing,
ambiguous or out of budget, discard it. On cancellation, timeout or loss
of authority terminate the worker, discard late replies and retry only
from unchanged retained inputs. The host owns one explicit undoable
adoption, undo data, drafts and persistence.

## Fan edits

Instead of `stroke`, a `PackedEdit` can supply `detail`. Select the
original slot(s), not all three children of a fan. For example, on a
source with 49,902 vertices and 99,800 faces:

```ts
const split = { ordinal: 1, faces: [290], detail: { kind: "subdivide", maxDeviationMm: 0.00001 } } as const;
// A separate job, after validating and binding the split result as a new source:
const inverse = { ordinal: 2, faces: [290],
  detail: { kind: "simplify", centres: [49902], maxDeviationMm: 0.002 } } as const;
```

`subdivide` splits each selection. `adaptive` additionally takes
`splitAboveMm2` and splits only triangles strictly above the threshold.
An invalid area threshold refuses as `selection` for a standalone edit
or `stroke` when part of a brush, never a geometry defect.
Alternatively, `stroke.detail: { splitAboveMm2, maxDeviationMm }` performs
this pass before evaluating the brush on the resulting selection. A
standalone pass without any eligible faces refuses as `empty`. A brush
may move original points without adding a fan. Masks constrain movement,
not subdivision. The full incident star must still be selected.

### Atomic patch grammar

Verify the binding and entire patch before displaying any change. Use
`affectedFaces` in the original frame and `affectedAfter` in the result
frame. `sizeBefore` and `sizeAfter` give full design-mm extrema. No
exterior record moves to a different index. The index buffer's **byte
offset** changes when vertex count changes.

- `correspondence: "split"`: `fans` in increasing `slot` order each
  replace one face `(a,b,c) = rim` by `(a,b,m)` at that slot. Append
  `centre: m` with its final `point` and `weight` (the float32 mean of
  original corner weights). Append `(b,c,m)` and `(c,a,m)` at `tail`
  in that order. Centres and face pairs must be consecutive from the
  old counts. `positions` can replace other retained vertices but never
  writes an appended centre twice.
- `correspondence: "collapse"`: `centres` must exactly identify a
  consecutive suffix of vertices. Require the corresponding suffix of
  face pairs, exact oriented child indices, a complete three-face star
  with **no outside incidence**, surviving rim vertices and the original
  interpolated centre weight. Restore the rim triangle in each selected
  slot and truncate those two suffixes and the matching mask suffix.
  Reject instead of compacting, guessing a fan or discarding a changed
  weight. The `point` and `weight` in a removed fan describe its old centre.
- Invalidate **all** replaced or removed face references, even when a
  slot is reused. The explicit slot ↔ child triple is a reselection
  option, not inherited paint. Collapse also invalidates the centre
  vertex, its weight and all three centre-to-rim edges. Split creates
  those records afresh. All others, including the rim edges, retain their
  IDs. Reject malformed counts, duplicate/conflicting writes or stale
  lineage rather than applying a prefix.

`maxDeviationMm` bounds the detail pass, not intentional brush motion.
The [fan projection proof](polygon.md#adjust-detail-without-shifting-the-boundary)
uses the **stored float32** centre. Its maximum across all fans bounds
both directions (`refinementUpperMm`). Matching barycentric coordinates
on corresponding displaced triangles adds at most the largest stored
vertex motion plus arithmetic allowance (`motionUpperMm`). The sum is
`deviationUpperMm` for the whole operation. The host must still compare
the actual rebuilt geometry, mask, seam and named interface evidence.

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

For each detail request select `n` slots. Reserve growth `g = n` for
subdivision or adaptive editing (including adaptive strokes), `g = 0`
for simplification. Check input plus `g` vertices, `2g` faces and `40g`
bytes (12 XYZ, 24 indices and 4 mask bytes per fan) **per alternative**,
never against another alternative's output. Add `1024 + 512n` metadata
bytes to the existing reservation **for each** detail request. A cold
detail job also reserves the full original mask plus `40g` bytes for
growth. No credit for prospective removals. Charge all requests against
one selection, collision and reply budget. Even an adaptive request that
might split nothing must fit worst-case growth. A 100,000-face source
can simplify but cannot grow. No default geometry ceiling is raised.

`ok: false` returns a `reason`, not a partial candidate. Check `limit`
for an invalid or exhausted budget; `source-mismatch` means the payload
failed verification. Correct `invalid-job`, `selection`, `mask`, `stroke`
or `depth` before retrying. `lineage` means the explicit fan reference
cannot be proven. `budget` covers excessive motion or deviation; `empty`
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

The [detail case](../browser/dense-detail.ts) refuses growth on the
100,000-face fixture. A 499-ring variant starts at 99,800 faces and
compares 100 explicit subdivisions with a masked adaptive draw. The
result reaches exactly 100,000 faces. Verify each fan's shared seam,
original XYZ/index bytes and new weights, compare sparse and full
results, then simplify the 100 tail fans on the new source. Require
exact restoration of the original mesh **and** mask digests.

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
