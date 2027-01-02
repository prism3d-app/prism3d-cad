# Prism CAD

Headless modeling tools for browser applications. The goal is to join a
sculpted figure to a dimensioned mount, or keep them as detachable parts,
without replacing either source. The caller owns the editable design.

**Current scope:** a [versioned evaluation client](docs/evaluation.md),
an analytical reference, [mesh measurements](docs/analysis.md),
[polygon editing](docs/polygon.md),
an offline browser consumer, a bounded
[Manifold Boolean adapter](engines/manifold/README.md#two-operand-adapter),
an independent [Clipper2 prism adapter](engines/clipper2/README.md)
and a [PlaneGCS sketch adapter](engines/planegcs/README.md#solve-a-sketch).
No engine ships with the SDK. The [`private` flag](package.json) prevents
accidental publication of this public source project.

## Build and test

Use Bun 1.4.4 and Node 24.22.1. No sibling repository, account, model
provider or printer is needed.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run check
bunx playwright install chromium
bun run test:browser
```

The [browser test](browser/run.mjs) packs the project, builds a stand-alone
consumer against the tarball, and runs it in an offline Chromium worker.
It checks a known opening, discovers an operation, refuses a version mismatch
and evaluates a placed point through a host-supplied fixture. A second worker
checks open geometry, a section, clearance, unsigned deviation, a seated
polygon fixture and manufacturing validation, including refusal and retry.

For the additional native and WASM build check, use `bun run test:manifold`
with Linux ARM64 Docker, cgroup v2 and `curl`. This rebuilds the fixed bore
probe and a separate two-operand bridge from pinned upstream source. A packed
consumer exercises union, difference and intersection in disposable workers.
See [qualification evidence](docs/qualification.md) for the report and limits.

After `test:manifold`, run `bun run test:hybrid` for the [combined fixture](engines/hybrid/README.md).
It joins a sculpted miniature to an OpenCascade plinth or cuts opposed magnet
pockets in two separately validated parts, then repeats from cold sources.

After `bun run test:manifold`, run `bun run test:clipper2` to rebuild a
second native and WASM provider and compare both packed adapters on
prismatic cutters, a thin wall, disjoint and contact cases. This checks
a bounded subset, not arbitrary solids or permission to ship an engine.

`bun run test:extensions` runs the separate [signed CAD qualification suites](tools/extension-qualification/README.md)
for Manifold, Clipper2, and the organizer and measured recess. These use
immutable inputs, an ephemeral test authority, and the Extensions verifier;
they do not publish or enable a provider.

`bun run test:solidcore` rebuilds an independent [Solidcore reference](engines/solidcore/README.md)
on Linux ARM64 Docker. Check both bracket sizes, blind pockets and enclosures
on native and browser WASM against analytical controls. The [packed adapter](engines/solidcore/README.md#packed-adapter)
also checks exact binary solids and a named stock cut in disposable workers.

`bun run test:planegcs` uses Linux ARM64 Docker and `curl` to rebuild a
[fixed sketch probe and separate solver bridge](engines/planegcs/README.md).
Compare native and browser dimensions, remaining freedom and conflicts.
The packed consumer also exercises constrained translation. These are
build and conformance checks, not qualification.

`bun run test:occt` compares an independently built ARM64 OpenCascade
reference with a pinned browser release. The [STEP fixtures](engines/occt/README.md)
check a bracket and open enclosure at two sizes, without triangulating them.
The [packed solid adapter](engines/occt/README.md#packed-solid-adapter)
exercises design-mm B-reps, drilling, ordered subtraction and named bodies.

## Evaluate one operation

Import `Evaluator` from `@prism3d/cad` in a TypeScript-aware bundler.
The host supplies a resolved provider description, limits and an executor.
See [protocol 1](docs/evaluation.md) for the wire format and ownership rules
and the [standalone worker](browser/consumer.ts) for the complete example.
The worker uses the [adapter binding](docs/adapter.md) to check declared
accuracy and budgets, release the session and exercise grant withdrawal.
No engine is selected, downloaded or authorized by the SDK.
Use [bounded incremental rebuilds](docs/evaluation.md#incremental-rebuilds)
to reuse unchanged steps without retaining live geometry engines.

## Configure a model

Use `@prism3d/cad/generator` to [discover a command and expand typed
edits](docs/generator.md) into ordinary protocol-1 recipes. The host renders
controls, selects exact builds and decides whether to adopt a candidate.
The packed browser check refuses an impossible shelf, then edits its span.

`@prism3d/cad/organizer` is an original [Gridfinity-compatible bin
example](docs/organizer.md). Rebuild a 3 × 2 bin from the same declaration,
measure its mesh and keep the `bin` output for a downstream tool recess.

## Inspect geometry

Use `@prism3d/cad/scan` to [register overlapping handle scans](docs/scan.md)
and distinguish observations, rejected samples and inferred patches.

Use `@prism3d/cad/analysis` for [located mesh diagnostics, sections and
bounded comparisons](docs/analysis.md) in design millimetres. It works on
placed triangles, not a provider handle. Open patches can still be compared;
they do not get a volume.
The same API offers [non-blocking print advice](docs/analysis.md#non-blocking-print-advice),
including which checks need additional assumptions.

For larger placed surfaces, [opt into packed inspection](docs/dense-inspection.md)
in a disposable worker. `bun run test:dense` measures the isolated Linux
ARM64 Chromium workloads. This does not raise the default 1,024-face
limit or enable dense editing, slicing or manufacturing.

For plane sections, nearest points, clearance, two-way deviation bounds
or selected wall probes, use [packed queries](docs/packed-queries.md).
The query budget covers both inputs together, not each one separately.

Use `@prism3d/cad/comparison` to [compare an isolated candidate](docs/comparison.md)
with an adopted mesh operation. Only the caller can change the design.

## Check printable outputs

`tessellateSolid` converts [bounded OCCT solids](docs/tessellation.md)
to placed meshes with named triangle spans and measured error bounds.
It does not replace the editable solid or approve a preview for printing.

`@prism3d/cad/manufacturing` checks [one joined or two detachable parts](docs/manufacturing.md)
against an independent manufacturing plan. Reuse requires current evaluation
receipts, exact placed bytes, surface evidence and, for detachable parts,
two measured magnet recesses. It neither rewrites sources nor slices.

Use `@prism3d/cad/attachments` to [form paired recesses, pins and keyed
splits, or hollow a freeform mesh](docs/attachments.md). These are geometry
operations, not a substitute for checking the final manufacturing bytes.

## Edit a polygon surface

Use `@prism3d/cad/polygon` to [create a primitive, select a region and
edit a new mesh](docs/polygon.md) in the same design frame. Check the
reference maps before accepting an edit. History stays with the caller.

Use `@prism3d/cad/sculpt` to [preview a masked brush stroke or stamp](docs/sculpt.md)
on a selected region. The packed browser check cancels a preview, refuses
an over-budget refinement and retries on an unchanged miniature.
For larger surfaces, [preview a finite set of local strokes](docs/packed-sculpt.md)
on the same immutable source, then rebuild one alternative from scratch.
This is not approval to adopt a protected edit or a frame-rate guarantee.
Run `bun run measure:dense` for the [five-trial offline rehearsal](docs/dense-evidence.md)
including full validation, copies, cancellation, recovery and peak memory.
The [viewport experiment](docs/draw-trial.md) compares temporary WebGL2
shading and silhouettes with independently rebuilt surfaces for six position-only
brushes, including a paired whole-model and magnified view. It does not add
an editing capability to the SDK.

Use `@prism3d/cad/protection` to [check a named seat or blind pocket](docs/protection.md)
against the original surface and an independent clearance gauge. Check
again after every edit, even when the sculpt mask was preserved.
For a [protected packed rebuild](docs/packed-protection.md), retain the
original plans and lineage separately from the selected preview.

## Qualification reference

For a regular polygon inscribed in a 6.2 mm circle, the largest centred
round insert is smaller than 6 mm at 12 sides. At 64 sides it is about
6.193 mm. Use this analytical check independently of any tessellator:

```ts
import { centredOpeningMm } from "@prism3d/cad/qualification";

const diameter = centredOpeningMm(6.2, 64);
```

The entry point is TypeScript source for a TypeScript-aware bundler.
It does not measure arbitrary meshes or predict physical printer tolerances.

## Boundaries

See [ARCH-0003](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/adr/0003-hybrid-cad.md),
the [CAD initiative](https://github.com/prism3d-app/prism3d-architecture/issues/18)
and [the SDK epic](https://github.com/prism3d-app/prism3d-cad/issues/1).
Prism CAD owns evaluation contracts, adapters and independent qualification.
The application owns edits, agent turns and saving. The host grants access;
Extensions verifies packages. The SDK does not select an unrequested engine,
open a project or upload a model.

See [Contributing](CONTRIBUTING.md), [Apache-2.0](LICENSE) and [notices](NOTICE.md).
