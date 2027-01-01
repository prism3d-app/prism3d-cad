# Hybrid composition in offline Chromium

Run from the repository root on Linux ARM64 with Docker, cgroup v2,
`curl`, Node 24.22.1 and Bun 1.4.4:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:manifold
bun run test:hybrid
bun run test:hybrid --join
bun run test:hybrid --rotated
bun run test:hybrid --reuse
```

The second test reuses the [locked Manifold bridge](../manifold/README.md)
and checks the [OpenCascade archive and notices](../occt/README.md) before
loading it. Both are test candidates only. Retain the upstream notices
described there. The [miniature and cutters](../../browser/hybrid-fixture.ts)
are original fixtures under this project's license. No model download,
engine redistribution, runtime grant or application is involved.

## What the report proves

The [caller](../../browser/hybrid.ts) imports from the packed SDK. It keeps
the binary `solid.extrude/1` output and the sculpted mesh separate. A fresh
worker [converts](../../docs/tessellation.md) the 24 × 20 × 5 mm plinth
and validates its placed bytes before composition. The same conversion
also runs separately on a bored cylinder, filleted mount and open cup.
The [curved controls](curved.mjs) check two tolerances, translation, a
wider bore, stale dimensions, premeshed input and a cold retry. The Node
reader remeasures the placed chords, heights and radii independently of
kernel handles or mesh groups. Curved parts are not the Boolean operands.

- **Joined:** `mesh.union/1` sinks the 16 × 14 mm foot by 1 mm. Expect one
  4,156 mm³ body. Refuse a 1 mm gap, single corner contact and a working
  budget one byte below 32 MiB. Cancel after worker load, validate the
  retained good receipt again, then reproduce it with a new worker.
- **Detachable:** keep the seats at z = 5, on the axis through (12, 10).
  Use `mesh.difference/1` twice with a 32-sided, 2 mm deep tool. Submit
  receipts in reverse plan order. Only `figure` and `base` pass through
  [manufacturing validation](../../packages/manufacturing/index.ts), with
  opposed openings, independent landmarks and a 0.05 mm diameter allowance.
  The [independent controls](verify.mjs) compare full-depth openings to
  `diameter × cos(π/32)`, inspect seat area and orientation, and measure
  separation from the cut skin (including the floor) to the outer faces.
  For 6.2 and 8.2 mm cutters, require more than 0.075 mm radial clearance
  for 6 and 8 mm inserts respectively and more than 2.89 mm remaining wall.
  These are geometric limits, not printer or adhesive allowances.
- **Edit and rebuild:** grab just one tip by 0.5 mm. Expect 10 mm³ more
  material, unchanged fit and byte-identical base. Repeat in a new browser
  context and compare all source digests, recipe hashes and output bytes.
- **Dense detachable:** use the [authored-collar fit](../../docs/dense-fit.md)
  on a figure that exceeds the Boolean bridge's input cap. The mount is
  a measured filleted B-rep conversion. Widen the source mount and raise
  one sculpt tip independently, then change only the pocket allowance.
  Remeasure both openings and check every retained triangle. The report
  records unchanged dependent outputs, refusals and byte-for-byte cold
  replay. The dense case does not use the Boolean bridge and is not
  manufacturing validation.

`--join` runs the [dense joined control](../../docs/dense-join.md) in
its own isolated browser group with the same locked artifacts. Check the
closed foot and converted mount as separate small operands, reconstruct
the entire detailed shell, and verify refusals and a cold replay.

`--rotated` uses the dense fit sources to exercise opposed magnets and
an integral mount pin with a figure socket after a right-handed
quarter-turn. The [stored-byte reader](verify-rotated-fit.mjs) checks
assembled landmarks, dimensions, retained surfaces, seat contact,
identity after reorder, and recovery in a separate isolated run.

`--reuse` checks [caller-retained local results](../../docs/dense-reuse.md)
against independent cold evaluations for a joined shell and both rotated
detachable fits. It checks stale bindings, final geometry after a remote
edit, cancellation and recovery. It does not introduce a persistent session.

See [dense composition qualification](../../docs/dense-composition-evidence.md)
for the complete backend matrix and how to read the per-case Boolean,
conversion, copies, full rebuild and memory evidence.

The JSON report records engine, adapter and fixture
package hashes, Chromium version, platform, measurements, refusals and
elapsed time for both runs. CI requires Chromium 161.0.8219.4 and measures
the whole offline process group in a fresh 1 GiB no-swap container, not just
WASM linear memory. The surface allowance is 0.001 mm for this fixture;
volume comparisons allow 0.001 mm³. A direct development run without
`--isolated` reports `memory: null` and is not ARM64 resource evidence.

This pair does not select a default provider. The [Solidcore](../solidcore/README.md)
and [Clipper2](../clipper2/README.md) comparisons are separate; the latter's
right-prism domain does not cover the raised tips. The
[application consumer](https://github.com/prism3d-app/prism3d/issues/1783)
still owns references, revisions, adoption, undo, persistence and Slicer handoff.
