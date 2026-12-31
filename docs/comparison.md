# Compare an alternative mesh provider

`compareCandidate` from `@prism3d/cad/comparison` compares **one** successful
mesh-producing evaluation with a cold invocation of a host-selected adapter.
It has no access to the adopted evaluator, its cache or the editor. It
neither picks a fallback nor commits changes.

```ts
const report = await compareCandidate({
  adopted, json, sources, pins: selectedBuild,
  required: otherRequiredSignatures,
  resolve: (inputId, reference) => matchesForBuild(selectedBuild, inputId, reference),
  maxVolumeChangeMm3: 0.01,
}, candidateAdapter, limits, grant.signal, cancel.signal);
if (!report.ok) {
  console.log(report.reason);
} else {
  console.log(report.compatible, report.changes, report.cost);
}
```

- Supply a trusted successful [receipt](evaluation.md), its **original JSON**
  and ordered source Blobs. The comparison snapshots caller data, checks the
  receipt against that JSON and verifies output IDs, design-mm placement,
  byte counts and digests. This detects stale data; it cannot authenticate
  a forged receipt. Keep caller-owned revision and grant checks in the host.
- `pins` is the exact requested candidate build, not a default. The adapter
  must support the adopted operation and every additional `required`
  signature (name, revision and ordered representations). Declaration is
  not proof that other operations will execute. Compare every affected
  step separately before considering any design-wide change.
- `resolve` is a trusted, synchronous caller lookup for the snapshot and
  selected build. Return all proven matches for that input occurrence.
  Return `[]` for missing lineage. Even unchanged names must be verified;
  zero, multiple or colliding matches refuse before a worker opens. The
  candidate's inputs show the mapped names in adopted order. No operand
  placement, operation parameters, output IDs or tolerance can be changed.
- `ok: false` means no comparison. Preserve the original. The candidate
  uses a fresh [adapter binding](adapter.md); budget, missing build,
  cancellation, withdrawal and reference refusals never trigger a retry
  on a different provider. A host resolver exception yields `failed`.
- `ok: true` means the comparison **ran**, not that the candidate passed.
  For each named output, `changed` compares bytes. The report also gives
  xyz extents, component and face counts, defect kinds, Euler characteristic,
  volume and the two-way surface deviation interval. A new vertex order
  may change bytes without changing shape. `compatible` requires defect-free
  closed outward shells with the same Euler characteristic, a bounded
  volume difference including arithmetic allowances, and an upper deviation
  within the adopted recipe tolerance. Uncertain results do not pass.
- `cost` compares output bytes and gives elapsed milliseconds for the cold
  candidate invocation only. There is no baseline timing estimate or peak
  memory claim. Compare the actual design-mm `mesh.xyz32.tri32.v1` outputs,
  not their unknown source surface accuracy. The [analysis limits](analysis.md)
  apply per body (1024 triangles). Run comparisons in a disposable worker;
  cancellation cannot preempt synchronous analysis inside one body.

The caller may discard the report or ask for confirmation. Recheck current
revision, grant, qualification and every dependent reference first. Only
the application may adopt `candidateJson` and the matching results as an
undoable edit. Compatibility is not manufacturing validation or permission
to load a build.

Run `bun install --frozen-lockfile --ignore-scripts`, `bun run check` and
`bun run test:browser` with Chromium installed. Two independent fixture
implementations construct the same pair of solids in different orders.
The tests include translation without volume change, missing topology,
unavailable builds, stale data, cancellation, withdrawal and a cache hit
on the original. The [packed worker](../browser/comparison.ts) checks a
changed tip. Fixture providers do not qualify a production engine.

## Compare independently rebuilt precision solids

`compareSolidResults` from the same entry point accepts **two completed
evaluations**, not an adapter or a saved file. It never passes one provider's
private B-rep to another. The trusted host must cold-build each side with
its own authorized inputs and independent reader. A digest detects stale
evidence; it does not authenticate measurements supplied by a document.

```ts
import { compareSolidResults, type SolidEvidence } from "@prism3d/cad/comparison";

async function compare(adopted: SolidEvidence, candidate: SolidEvidence,
                       grant: AbortSignal, cancel: AbortSignal) {
  const result = await compareSolidResults(
    { adopted, candidate, maxVolumeChangeMm3: 0.001 }, grant, cancel,
  );
  if (!result.ok) return result.reason;
  return { status: result.status, dimensions: result.dimensionsMm, volume: result.volumeMm3 };
}
```

Only compare OCCT and Solidcore in either order, with the same protocol-1
operation, version, evaluated parameters, tolerance and one named design-mm
output. Supply the exact original JSON including whitespace, expected pins,
successful cold receipt, elapsed evaluation time in ms, expected reader
digest and [readback](../packages/evaluation/solid-comparison.ts). Each
binary body is limited to 256 KiB. No mesh conversion, multi-step migration,
history, retained results or engine selection happens in this call.

- `solid.bracket/1` takes no stock. `solid.holes/1` requires one `stock/top`
  cut, count 1 and pitch 0. Rebuild the same rectangular blank independently
  in each provider's native format. Pass each Blob and the same verified
  source-revision digest and dimensions. The host verifies the origin,
  positive XYZ alignment and semantic identity of the original stock.
- Bind each readback to its invocation, original recipe digest, output ID,
  size, output digest and reader build. The trusted reader verifies one
  valid solid, planar faces, a single vertical cylindrical bore cut from
  above along −Z, and the design origin. Supply extents `length`, `width`,
  `height`, bore axis `x`, `y`, radius, depth and bottom elevation `floor`
  in mm, signed volume in mm³ and face count. Supply conservative absolute
  errors in their own units. Provide **all** proven matches for `bore/axis`
  and, for stock, `stock/top`. Missing, split or colliding origins cannot
  be resolved by face order. The host must check additional references
  used elsewhere in the design separately.
- The report compares both sides to analytical dimensions and volume, and
  to each other. `lower` and `upper` bound the largest of these three
  discrepancies, accounting for both readers' errors. `within-limits`
  requires the expected topology and every upper bound within its limit.
  `different` means a topology discrepancy or a lower bound above the limit.
  An overlap with a limit is `inconclusive`, not compatible. Missing
  readback gives a refusal, not a partial report. Byte size and evaluation
  duration are costs, not evidence of shape equality or memory qualification.

Abort the combined grant on loss of either authorization. The host still
checks current revision, purpose, every dependent reference and both
qualified builds before explicit adoption. No verdict authorizes an edit,
manufacturing or release. Run `bun test packages/evaluation/__tests__/solid-comparison.test.ts`
for synthetic failure cases and `bun run test:solidcore` for the
[two-kernel comparison](../engines/solidcore/README.md#paired-comparison).
