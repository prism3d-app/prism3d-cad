# Evidence for one build and operation

`evidenceFailures` in `@prism3d/cad/qualification` compares a trusted test
runner's [observation](../packages/qualification/evidence.ts) with explicit
criteria chosen before the run. It returns all failing field names, not an
engine rating. This is not an untrusted report parser, a signature check,
or permission to distribute or execute a package.

- Match the upstream commit, license, capability and version, fixture
  digest, native and WASM binary digests, platform and exact browser. The
  runner verifies build provenance before collecting results. Use a new
  record for a new target. A native result cannot stand in for a browser run.
- Supply named measurements in fixed units, with an independent expected
  value and nonnegative absolute tolerance per field. Missing or nonfinite
  results fail. Also require native agreement, valid topology and preservation
  of the fixture's unchanged regions. Raw byte identity is a separate,
  stronger requirement for the pinned [bore fixture](../engines/manifold/README.md),
  not a requirement for unrelated engines with different triangulations.
- Compare external geometry input bytes, output size, elapsed milliseconds
  and peak memory to the declared case. Use a measured workload peak that
  includes the host, binary copies and workers, or a conservative upper
  bound from a fresh no-swap cgroup covering that workload. Missing data
  fails. A WASM memory buffer size or Node-only RSS cannot replace this.
- Require evidence of cancellation, over-budget refusal and a subsequent
  successful invocation. See the [controlled adapter and negative tests](../packages/qualification/evidence.test.ts).
  A passing synthetic record demonstrates the harness, not a real provider.

## Constrained bracket sketch

Run `bun run test:planegcs` after the frozen install for the
[bracket evidence](../engines/planegcs/README.md#bracket-evidence).
The fixed probe, conformance comparisons and isolated `sketch-bracket`
report are separate. Only the last measures the packed caller's cold
invocation and workload peak. Require an empty gap list and a failing
wrong-axis reference. The two 2D projections do not qualify a solid.

## Reproduce a deliberately incomplete report

Run `bun install --frozen-lockfile --ignore-scripts`, `bun run check` and
`bun run test:manifold` from a clean checkout. The last command rebuilds
the native and browser probes and prints a JSON record in the CI log. For
another measurement after a verified build, run `sh engines/manifold/measure.sh`.

The fixture is compiled in (`inputBytes: 0`), with a 16 KiB output limit.
The 30 s smoke limit covers one cold page invocation including transport,
compilation, instantiation, execution and output copying, not browser startup,
build time or geometry checks. It is not an interactive performance target.
The 1 GiB limit covers a separate, network-disabled, no-swap Linux ARM64
container including the Node caller, Playwright and Chromium. `memory.peak`
is the cgroup high-water charge, including cache and startup, not per-process
RSS or just engine allocation. It excludes the compiler and native process.
Missing counters or the wrong container limits fail the isolated check.

The probe implements no cancellable adapter. A successful build test must
therefore still report **three gaps**: `recovery.cancelled`,
`recovery.refusedOverBudget` and `recovery.retried`. Any other gap fails CI.
Do not copy the synthetic results into the probe report. A direct
`node engines/manifold/run.mjs` with local Chromium is diagnostic only:
it reports unknown memory and any platform differences, not an isolated run.

`test:manifold` also runs the [two-operand adapter](../engines/manifold/README.md#two-operand-adapter)
in separate containers. These `boolean-fixture` reports require their **own**
successful recovery observations and an empty gap list, not the probe's three
expected gaps. They cover only the listed workloads, not all CAD designs.

After the Manifold build, `bun run test:clipper2` applies this same
evidence gate to [independent prismatic Booleans](../engines/clipper2/README.md).
Compare closed surfaces across a native build and both browser providers
by their oriented planar boundaries, not triangle order. The operation's
fresh cgroup includes both browser comparisons and recovery attempts.

## Independent solid evidence

Run `bun run test:solidcore` for [the six bracket and stock cut cases](../engines/solidcore/README.md#qualification-scope).
Require exact native B-rep agreement before using the reader's measurements,
then compare with analytic shape, bore and depth controls. A passing fixed
probe, different target or unmeasured browser process cannot qualify the
packed adapter.

`bun run test:occt` uses the [same caller](../browser/precision.mjs) for
these dimensions, with its own stock bytes, build pins and
[bracket evidence](../engines/occt/README.md). Compare geometry across
providers, not binary files. The extra stock edits are comparison cases,
not an extension of the OpenCascade qualification scope.
