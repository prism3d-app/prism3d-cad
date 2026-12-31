# Query packed meshes in a disposable worker

`@prism3d/cad/analysis` provides opt-in spatial queries over the same
placed `mesh.xyz32.tri32.v1` bytes as [packed inspection](dense-inspection.md).
They do not raise the 1,024-face defaults or replace topology inspection,
feature identity, process advice or a manufacturing check.

```ts
import { admitPackedQuery, queryPackedMesh, queryLimits } from "@prism3d/cad/analysis";

const source = { bytes, errorMm: 0, sha256: originalDigest };
const other = { bytes: changedBytes, errorMm: 0, sha256: changedDigest };
const query = { kind: "deviation", other } as const;
const limits = { ...queryLimits, candidates: 500_000 };
const admission = admitPackedQuery(source, query, limits);
// Only transfer private copies of the selected views if admission.ok.
// In the caller's fresh worker, using the received copies:
const outcome = await queryPackedMesh(source, query, limits);
if (outcome.ok && outcome.report.kind === "deviation") {
  const { forward, reverse } = outcome.report;
  console.log(Math.max(forward.upperMm, reverse.upperMm));
}
```

Supply plain data. The caller retains source bytes, revision, offsets,
units and the trusted error bounds. The packed inputs are already in
design mm. Use `errorMm: 0` for the supplied triangles themselves. The
digest is the lower-case SHA-256 hex of the exact byte view. Preflight
reads both headers, checks digests for syntax, checks the **combined**
sizes and reserves fixed output before copying either payload. The worker
repeats admission, snapshots query arguments and limits, copies each
fixed non-shared view and verifies both copies before decoding either.
It checks for mutation, replacement or detachment after hashing. Never
adopt a result without rechecking current source identity, revision,
digest and authority. Identical bytes need not identify the same feature.

## Choose one query

Successful results have `ok: true`, `work` and `report`. Use `report.kind` to
distinguish these [measurement semantics](analysis.md#what-a-measurement-means):

- `{ kind: "nearest", point }` gives unsigned `distanceMm`, `errorMm`
  and original triangle `face`, including interior closest points.
- `{ kind: "clearance", other }` minimizes boundary distance over both
  complete surfaces, including interior edge minima and crossings.
  `faceA` and `faceB` are original input indices. This is not containment
  or penetration. Never infer a positive gap at or below `errorMm`.
- `{ kind: "deviation", other }` gives two directed unsigned intervals:
  `forward` from source to other and `reverse` from other to source.
  Each contains `lowerMm`, `upperMm` and `errorMm`. The bounds already
  include both source errors and rounding. This summary does not transfer
  every vertex residual. A tolerance passes only when **both upper bounds**
  fit; a zero lower bound does not rule out a bridge over a hole.
- `{ kind: "probe", faces: [0, 7] }` returns `samples` in request order.
  For each source `face`, `thickness` (inward) and `gap` (outward)
  identify an opposing first hit `{face, mm}` or `null` if none can be
  used. These are raw normal rays from the exact triangle centroid, not
  a minimum wall thickness or proof of printability. Check outward shell
  orientation and topology separately. `errorMm` covers arithmetic;
  `sourceErrorMm` is reported separately because surface displacement
  does not bound a ray hit near tangency.
- `{ kind: "section", plane }` reports transverse `segments` and
  `ambiguousFaces` in source order, using the same `Plane` and exact
  classification as `sectionMesh`. See [plane sections](#plane-sections).

### Plane sections

```ts
const query = { kind: "section", plane: { origin: [0, 0, 12], normal: [0, 0, 1] } } as const;
const limits = { ...queryLimits, segments: 500, ambiguousFaces: 250 };
```

The origin and nonzero normal are captured as exact grid vectors before
the first await. This query scans every triangle once without building a
tree. Each transverse hit has the original `face` and two design-mm points,
`start` and `end`, in triangle edge order. A vertex, edge or patch on the
plane, or two crossings that round to one point, yields that face ID in
`ambiguousFaces` instead. `complete` means no ambiguous faces, **not**
that the section is closed, oriented, manifold or suitable for slicing.
An empty section can be complete. `errorMm` bounds endpoint rounding on
the supplied surface. `sourceErrorMm` has the same bound only for an
exact source; otherwise it is `null`, even for a small displacement.

### Why the index is conservative

For proximity and probes the worker builds a balanced tree of closed axis-aligned triangle bounds,
splitting the longest span at the median of box centres down to at most
four triangles. Rank the exact sums of minimum and maximum once per axis.
Equal sums share a rank, so a stable sort at each split keeps the parent's
order on ties. Even equal boxes split in half. Private lists preserve
source order and IDs. Storage is linear, with three temporary 32-bit ranks
per face and at most `2F − 1` nodes for `F` faces. Centre ranking takes
`F log F` sorting work; sorting the ranks at successive splits still takes
`F log² F` work overall. Neither the ranks nor the tree survive the job.

For nearest point and clearance, exact squared box distance is a lower
bound. Prune only if it is **strictly** greater than the current rational
minimum. Choose the lowest original face ID on ties, lexicographically
for pairs. Compare before division even when reported lengths round to
the same number. The centroid line uses closed rational slab tests in
both directions; the same [ray predicate](../packages/analysis/probes.ts)
selects the nearest intersection before rounding and checking orientation.

For directed deviation, the maximum sampled vertex distance is a lower
estimate. For each source triangle, choose a **single** target triangle
minimizing the maximum of its three corner distances. Distance to a convex
set is convex, so this maximum encloses the whole triangle. The maximum
of the three corner-to-node distances lower-bounds every such score
inside that node. This allows pruning without weakening the exhaustive
upper estimate. Take the maximum across source triangles, then reverse
the operands. An inconclusive interval is not permission to adopt.

## Whole-job budgets and recovery

Use nonnegative safe integers. All `queryLimits` fields are required
except the two section output caps, which default to their ceilings. The
ceilings are 1,920,008 bytes including headers, 60,000 vertices and
100,000 faces **in total**, 8,000,000 traversal node visits, 2,000,000
leaf candidates, 1,024 requested probes and 2,400,000 compact JSON
reply bytes. Both directions of deviation share one counter set. Each
visited leaf candidate counts even if its own box rejects it. A candidate
may require three corner tests or a full triangle-pair test. Building the
index is bounded by source counts, not traversal charges. The reply
reserves 1,024 bytes plus 256 per requested probe (including repeats).
Never assume a large or highly overlapping input will fit from size alone.

Sections precharge one `candidate` per face against `candidates` at
admission. Before appending any result, the worker charges one `segments`
entry (maximum 10,000) and 224 bytes, or one `ambiguousFaces` entry
(maximum 100,000) and 8 bytes. Both share the same 1,024-byte base and
`reportBytes` budget. The byte charges allow for six numeric coordinates,
ID and JSON syntax, or just the ID and delimiter. Either output can
exhaust the combined budget before its own count ceiling.

Refusals have `ok: false` and `reason`: `invalid-query`, `invalid-mesh`,
`source-mismatch` or `limit` with the exhausted field in `limit`. No
partial interval, probe list or section. The host cancels or times out by terminating
the worker, discarding late replies and retrying with fresh copies and
authority. This path does not change runtime or provider policy.

## Evidence and reproduction

With Bun 1.4.4, Node 24.22.1 and Linux ARM64 Docker with cgroup v2:

```sh
bun install --frozen-lockfile --ignore-scripts
bun test packages/analysis
bun run test:dense
```

The [packed offline consumer](../browser/dense.ts) compares two
101 × 51 point grids (10,000 triangles each, 363,640 combined bytes)
coincident or separated by 1/128 mm. Both intervals enclose that exact
distance and clearance selects faces (0, 0). A point 1 mm below the
first corner selects face 0. Eight directional probes on a separate
10,000-triangle 50-sided cylinder measure 24 mm between caps and
`16 × cos(π/50)` mm between opposite side planes within 0.00001 mm.
Test interruption 50 ms after start, a one-candidate budget refusal
and a successful fresh retry with both source digests unchanged.

One Chromium 161.0.8219.4 run, five fresh workers per operation. Wall
time in ms includes input copies, hashing, index construction, computation,
worker startup and reply transport. P95 is the maximum of five.

| Query | Separated median / p95 | Coincident median / p95 | Candidates, separated / coincident |
| --- | ---: | ---: | ---: |
| Clearance | 1,127.7 / 1,190.9 | 44.5 / 55.1 | 278,370 / 12 |
| Both deviation intervals | 433.4 / 443.6 | 340.5 / 357.3 | 309,680 / 309,680 |
| Nearest (one grid) | 37.4 / 38.4 | 33.9 / 34.9 | 4 / 4 |
| Eight cylinder probes | 43.5 / 44.2 | 41.1 / 41.6 | 215 / 215 |

Separate 1 GiB no-swap containers peaked at 714,694,656 and 364,630,016
bytes respectively, including Node, Chromium, workers, cache and copies.
The host makes one private transfer copy per input; the worker snapshots
each once more. The runner logs copy time, worker time, traversal and
reply size separately. These measurements describe these fixtures,
not universal latency, a process memory guarantee or permission to ship.

### Section measurements

The same command runs each [inspection loft](dense-inspection.md) in
its own offline container. At half height, the plane crosses exactly
two triangles per side in the middle strip. The runner checks their
IDs and every endpoint height. At the bottom it must instead report one
cap triangle and two touching wall triangles per side as ambiguous,
with no transverse segments. A one-segment cap refuses both middle cuts;
the larger case also terminates a worker 50 ms after its start signal.
Fresh workers retry on the unchanged source, verifying its digest each time.

Five middle cuts per fixture in Chromium 161.0.8219.4. Times in ms are
median / p95. Peak is the whole container including browser and cache,
not the worker heap. Each source is copied once for transfer and once for
verification. A zero copy time means below clock resolution.

| Loft | Input bytes | Segments / bottom IDs | Copy | Worker | Round trip | Reply bytes | Peak bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mechanical, 10,000 faces, z = 12 mm | 180,032 | 100 / 150 | 0 / 0.2 | 15.3 / 17.5 | 19.1 / 22.0 | 11,529 | 555,999,232 |
| Organic, 100,000 faces, z = 18 mm | 1,800,032 | 200 / 300 | 0.1 / 0.2 | 138.4 / 141.5 | 142.2 / 145.6 | 23,192 | 569,012,224 |
