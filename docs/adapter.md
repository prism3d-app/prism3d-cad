# Bind one geometry adapter

Use `@prism3d/cad/adapter` in trusted host code to implement the
[evaluation contract](evaluation.md). The binding returns an ordinary
`Evaluator`. Application tools need no engine-specific types. The
[offline worker](../browser/consumer.ts) uses a synthetic point adapter;
it does not load an extension or assert that a build is qualified.

```ts
import { bindAdapter, type Adapter } from "@prism3d/cad/adapter";

const limits = {
  maxInputBytes: 128, maxOutputBytes: 128, maxWorkingBytes: 1024, timeoutMs: 1000,
};
const client = bindAdapter(adapter, limits, grant.signal);
```

The host supplies a trusted `Adapter`, positive integer byte budgets, a
timeout in milliseconds and the lifetime of an **already authorized** grant.
Never construct these from an untrusted document. A binding is for one
resolved build and grant only; create another for a new choice. No server,
plugin JavaScript, registry, approval mechanism or WASM ABI is provided here.

## Lifecycle

1. `description` lists the pins and exact versioned operation signatures.
   Discovery and mismatches never open a session. Use only the representations
   the implementation can consume and produce.
2. `requirements(recipe)` is synchronous, metadata-only and runs before
   any binary reads. Validate the operation's parameter names, ranges,
   declared sizes and references. Return `null` for unsupported combinations,
   `"limit"` for oversized inputs, or `{errorMm, workingBytes, outputBytes}`
   for this request. The guaranteed
   maximum error must be finite, nonnegative and no larger than the requested
   tolerance. Both resource estimates must be positive safe integer upper
   bounds. Excess error means `unsupported`, excess capacity means `limit`,
   invalid estimates mean `failed`. No geometry or worker handles here.
3. After input checks, `open(limits)` synchronously creates a fresh session.
   If it throws it must release any partial acquisitions itself. Put async
   initialization in `run(job)`. Keep engine handles inside the owning worker.
   Use the verified sources, validate representation contents, preserve the
   invocation and recipe digest and return only complete named outputs or
   a [typed refusal](evaluation.md#results-lifetime-and-recovery).
4. `dispose()` runs once per opened session, on success, trap, invalid result,
   cancellation, replacement, timeout or loss of permission. It must terminate
   work and release resources synchronously without throwing, including during
   startup. Return independent immutable bytes, not views into engine memory.
   A late reply cannot revive a disposed session. Withdrawal permanently
   disables the binding; ordinary cancellation permits another invocation.

The binding checks declared bounds and the caller checks aggregate input and
output sizes. Neither measures private working memory nor stops synchronous
code. The reviewed host must enforce memory and writer limits during execution,
run interruptible work in isolation and recheck authorization before adoption.
The grant signal can withdraw access, never grant it.

## Conformance

Run `bun install --frozen-lockfile --ignore-scripts`, `bun run check` and
the [packed Chromium test](../README.md#build-and-test). For the fixture
matrix alone run `bun test packages/evaluation/__tests__/adapter.test.ts`.
The [same cases](../packages/evaluation/__tests__/adapter.test.ts) exercise
a placed binary point and a parameter-only diameter calculation, including
invalid results, refusal before reading geometry, loss of permission, cleanup
and retry. These tiny budgets are fixture limits, not performance evidence.
Run independent geometric and resource comparisons for each real build.
The [Manifold example](../engines/manifold/README.md#two-operand-adapter)
uses the same lifecycle for bounded two-input mesh operations.
The [Clipper2 adapter](../engines/clipper2/README.md) shares those operation
signatures but accepts only checked straight prisms on a fixed grid.
Select it explicitly by its own pins. An unsupported shape is not a
request to try another implementation.
The [Solidcore adapter](../engines/solidcore/README.md#packed-adapter)
uses the same lifecycle for independent exact brackets and single holes.
The [OpenCascade candidate](../engines/occt/README.md#packed-solid-adapter)
keeps solids in a versioned binary B-rep across disposable sessions.
Its [solved-profile extrusion](../engines/occt/README.md#extrude-a-solved-profile)
consumes the original sketch, a checked solve and the caller's directed
wire selection. An unsupported profile must never become a rectangle.
The [cut and revolve variants](../engines/occt/README.md#cut-or-revolve-a-solved-profile)
require a named blank or an explicitly directed sketch axis, respectively.
Check the current revision at adoption; no B-rep or solve digest proves freshness.
For [straight sweep and ruled loft](../engines/occt/README.md#sweep-or-loft-two-placed-solves),
bind two independently solved sketches. Only the solution occurrence in
each triple carries a frame. Keep the original solve bytes unchanged.
For [one named prism edge](../engines/occt/README.md#finish-a-named-prism-edge),
the two face origins are unordered. The line endpoints come in authored
order from the same adopted sketch. Neither order comes from kernel numbering.
For a [blind hole, counterbore or internal tap](../engines/occt/bores.md),
bind the inward sign and named cap separately. Fit changes the pilot
diameter only, never the explicit counter diameter or thread pitch.
For [body occurrences and split halves](../engines/occt/occurrences.md),
the producing feature owns the wire namespace. An omitted slot never
renumbers a surviving copy. Mirror and pattern preserve the seed bytes.
For [raised and recessed outlines](../engines/occt/outline.md), the caller
resolves text and artwork to named polygons. The adapter never loads
fonts, interprets SVG or infers the support from a face number.
For [uniform shell and one-wall draft](../engines/occt/walls.md), use an
explicit opening or neutral cap. Positive draft removes material in the
pull direction from that cap into the original stock.
