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
