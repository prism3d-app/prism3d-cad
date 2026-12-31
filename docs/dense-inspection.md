# Inspect a packed surface in a disposable worker

Use `@prism3d/cad/analysis` for one already placed `mesh.xyz32.tri32.v1`
surface in design millimetres. This path checks topology, intersections
and signed volume **only**. It uses the [same exact decisions](analysis.md),
original IDs and witness order as `inspectMesh`. The existing 1,024-face
limit on `inspectMesh`, `decodeMesh` and downstream operations is unchanged.

## Call and cancel

```ts
import { admitInspection, inspectionLimits, inspectPackedMesh } from "@prism3d/cad/analysis";

// Caller: retain the original bytes and digest with the current revision.
const limits = { ...inspectionLimits, diagnostics: 256 };
const admission = admitInspection(header, sourceByteLength, limits);
if (!admission.ok) return admission;
// Transfer a private copy of only the selected view to a fresh worker.

// Worker: repeat admission against the actual bytes before decoding.
const outcome = await inspectPackedMesh(bytes, errorMm, limits, expectedSha256);
```

Use a fixed, non-shared `Uint8Array`, including a subarray at a nonzero
offset. Supply the first eight bytes or the complete view for preflight,
with the exact source length. The little-endian header declares vertex
and face counts. The full payload must contain exactly those float32 XYZ
and uint32 index triples. Use the original lower-case SHA-256 hex digest
of that view and an independently established `errorMm` (zero for the
mesh itself). The worker snapshots the limits and bytes before awaiting
the digest. It rejects detachment or changed bytes on return from hashing
and parses only its private copy.

- `{ok: true, report, work}` means inspection finished, **not** that the
  mesh is valid. Inspect `report.defects`; only one defect-free outward
  shell gets volume. `work` records charges and conservative reservations.
- `{ok: false, reason: "limit", limit}` names the exhausted or invalid
  budget field. `"invalid-mesh"` means malformed bytes, unsupported buffer,
  coordinate, index, triangle or error bound. `"source-mismatch"` means
  invalid digest, digest mismatch or changed/detached pending input.
  None returns a partial diagnosis, volume or repaired geometry.
- [The caller](../browser/dense.ts) owns each [worker](../browser/dense-worker.ts).
  On cancellation, timeout or unexpected failure terminate it and discard
  late replies. Retry only in a fresh worker. Geometry is synchronous
  after the digest; an abort message to a busy worker is not cancellation.
  Recheck current body, revision, digest and authority before adoption.
  Header checks and byte equality are neither revision identity nor grants.
  No provider is selected, downloaded, enabled or qualified.

## Per-invocation limits

Supply all fields as nonnegative safe integers. Lower them as needed;
requesting more than the fixed ceiling refuses rather than clamping.
Counts alone never guarantee completion.

| Field | Ceiling | When charged |
| --- | ---: | --- |
| `vertices` | 60,000 | Before payload copy. Independent limit on point and incidence storage. |
| `faces` | 100,000 | Before payload copy. Bounds exact triangle records and linear sweep scratch. |
| `bytes` | 1,920,008 | `8 + 12 × (vertices + faces)`, not the underlying buffer length. |
| `adjacency` | 1,200,000 | Reserve 12 IDs per face: one vertex and one edge incidence per corner, at most two neighbour links per corner. |
| `valence` | 1,024 | Before adding each incident face to a vertex or edge list. |
| `projectedPairs` | 64,000,000 | Count all overlapping intervals on the least crowded axis **before** scanning any pairs, even if no full boxes intersect. |
| `candidatePairs` | 2,000,000 | Before each exact triangle test, including contacts and shared edges. |
| `diagnostics` | 4,096 | Before retaining each defect, including staging an intersection for sorting. |
| `diagnosticIds` | 120,000 | Charge each referenced face and vertex, including both edge endpoints. |
| `reportBytes` | 2,400,000 | Reserve compact UTF-8 JSON: 1,024 fixed bytes, 10 per component face ID, 96 per defect and 8 per diagnostic ID. |

At most six digits per ID plus delimiters fit those reservations, including
component brackets. The example transfers an encoded reply, checking the
actual size before posting it. This is not a JavaScript heap-size estimate.
The sweep sorts exact endpoints for up to three projections. For each
input slot it records the start rank and the first rank strictly beyond
the interval's end. Touching endpoints therefore overlap, including all
ties. The inner scan compares ranks, never rounded coordinates. The ranks
fit in 32 bits at the face ceiling, but the total projected pair count
can exceed 32 bits and is charged in full before scanning. Scratch space
is linear in faces; no candidate list is stored.
Undirected edges use exact integer keys, with one row per larger
endpoint. The first occurrence still determines edge direction and
diagnostic order. Over-subscribed edges form stars. Count their links
before filling a contiguous range per face in first-seen edge order.
Each traversal marks only the faces in its vertex fan or the full mesh
and clears each mark on enqueue, so repeated links cannot duplicate
component members. Across all fans each face's links are visited three
times, not once per pair of incident faces. Offsets, write positions
and marks are linear scratch per inspection.

The independent vertex ceiling leaves room beyond the 50,002
points of the closed 100k fixture without assuming the memory cost of
300,000 distinct points is safe. Run one job at a time and budget retained
sources, scratch, copies and the surrounding application separately.

## Reproduce

With Bun 1.4.4, Node 24.22.1 and Linux ARM64 Docker supporting cgroup v2:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check
bun run test:dense
```

The [launcher](../browser/dense.sh) packs the SDK and bundles a standalone
caller and worker. Each [fixture](../browser/dense-fixtures.ts) runs in a
fresh offline 1 GiB no-swap container with pinned Chromium 161.0.8219.4.
No sibling checkout, live service, printer or engine is needed. Check
the original stepped shaft (50 sides × 100 rings) and three-lobed
miniature (100 × 500). Independent expected volume sums the analytic
frusta between consecutive cross-sections before float32 conversion;
allow 0.001 mm³ for these fixtures. The runner requires one closed
component, no defects, repeated volume and work agreement, and unchanged
source bytes. It compares small defect reports, rejects changed and
malformed inputs, terminates an active invocation after a start notification
plus 50 ms, and retries from the same source. The host's 30 s timeout
is per job. No claim about an exact interrupted instruction.

### Measured envelope

One run of `bun run test:dense` on Linux ARM64, five fresh successful
workers per closed fixture. Median and nearest-rank p95 below are in
milliseconds (p95 is the maximum of five, not a population estimate).

| Measurement | 10,000-face shaft | 100,000-face miniature |
| --- | ---: | ---: |
| Vertices | 5,002 | 50,002 |
| Raw input bytes | 180,032 | 1,800,032 |
| Host copy median / p95 | <0.1 / 0.1 | 0.1 / 0.2 |
| Worker inspection median / p95 | 530.6 / 548.1 | 5,458.3 / 5,601.5 |
| Wall time median / p95 | 534.4 / 552.0 | 5,463.7 / 5,608.3 |
| Cancellation wall time | 54.0 | 54.4 |
| Projected / exact candidate pairs | 1,482,500 / 86,547 | 29,900,000 / 664,431 |
| Reserved adjacency IDs / peak valence | 120,000 / 50 | 1,200,000 / 100 |
| Encoded reply bytes | 49,249 | 589,256 |
| Expected / measured volume (mm³) | 3,033.064252 / 3,033.064180 | 4,397.667662 / 4,397.667661 |
| Pre-fixture cgroup charge (bytes) | 492,404,736 | 137,596,928 |
| Peak cgroup charge (bytes) | 617,680,896 | 692,154,368 |

The host retains the original and makes one full-length copy, transferred
without retaining the send buffer. The worker makes one more private
snapshot. Worker time includes that snapshot, hashing, verification,
decode and exact inspection. Wall time includes the host copy, worker
startup and encoded reply round trip, not fixture generation or the
subsequent host digest recheck. The peak includes scratch, WebCrypto
internals, transport, failed attempts, Node, Chromium and page cache.
The baseline is not subtracted: this is a whole-container high-water
charge, not a per-operation heap estimate or a universal upper bound.
The slowest measured workload is full validation, not interactive sculpting.

- The 60,000-vertex, 99,990-face open strip **passed preflight** at
  1,919,888 input bytes, then **refused** at the diagnostic limit.
  The 51-byte refusal contained no report. Wall time 2,321 ms and
  cgroup peak 396,607,488 bytes. A 60,001-vertex header was refused
  before copying.
- 12,000 coincident faces would require 71,994,000 projected pairs.
  The worker refused that projection in 20–24 ms before pair enumeration.
  The 500k and 2M probes sent only eight-byte headers to preflight;
  both exceeded `bytes`. No support claim for those sizes.
