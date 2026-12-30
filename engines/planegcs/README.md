# PlaneGCS sketches and rectangle build probe

From the repository root with [Bun and Node](../../README.md#build-and-test),
`curl` and Docker supporting Linux ARM64 and cgroup v2 peak counters:

```sh
bun install --frozen-lockfile --ignore-scripts
bun test engines/planegcs
bun run test:planegcs
```

The last command builds two separate targets for
[#11](https://github.com/prism3d-app/prism3d-cad/issues/11): a fixed test
probe and a caller-driven solver. Neither is distributed in the SDK. The
standalone checks need no application, account, printer or sibling checkout.
Conformance does not qualify a solver or authorize an extension. A
separate [bracket report](#bracket-evidence) measures one exact workload.

## Solve a sketch

Use [protocol 1](../../docs/evaluation.md) and the
[adapter binding](../../docs/adapter.md). A trusted host supplies pins,
a fresh worker per call and an existing grant, **not** a path from the
document. The [packed consumer](../../browser/sketch.ts) and
[test worker](../../browser/sketch-worker.ts) illustrate the whole exchange.
Pass the reviewed `solver.wasm` Blob to `runPlaneGcs` inside the worker.
It checks the engine digest, rejects imports and copies out a complete
result. The test origin is intercepted offline; it is not a package loader.

```ts
import { bindAdapter } from "@prism3d/cad/adapter";
import { planeGcsAdapter, type Sketch } from "@prism3d/cad/planegcs";

const client = bindAdapter(planeGcsAdapter(pins, createWorker), {
  maxInputBytes: 32768, maxOutputBytes: 8192,
  maxWorkingBytes: 33554432, timeoutMs: 10000,
}, grant.signal);
const sketch: Sketch = {
  points: [["a", 0, 0], ["b", 30, 0]],
  constraints: [["axis", "horizontal", "a", "b"], ["width", "dx", "a", "b", "w"]],
  translation: ["move", "exact", 2, 3],
};
const source = new Blob([JSON.stringify(sketch)]);
```

Request `sketch.solve` version 1 with **one** `sketch.constraints.v1`
source (UTF-8 JSON in design mm, no placement), and one named
`sketch.solution.v1` output. Use protocol names, unique JSON fields and
only the documented tuples. Supply the exact byte count and SHA-256, all
point, line, round, guide, constraint and optional motion IDs exactly once
in `references` (`sketchReferences(sketch)` collects these)
(`a,b,axis,width,move` above), and the named values in `parameters` (e.g.
`{w: 48}`). Change `w` to resize without replacing the source. Parameter
names are not geometry IDs. No implicit defaults or unused parameters.
Do not bind the same name to both lengths and angles.

- `points`: 1–16 `[id, x, y]` tuples. Input positions seed the solve;
  (0, 0) is not an implicit anchor. Coordinates, lengths and translation
  components are finite within ±10,000 mm. Use degrees for angles, never
  display units. The caller maps the XY sketch plane. Limit input to 32 KiB.
- Optional `lines`: 1–16 `[id, startPointId, endPointId]` tuples. Supply
  each endpoint pair once, in authored traversal order. Require lengths
  above 0.000001 mm before and after solving, even for unconstrained
  segments. The caller retains connectivity; match solved points by ID.
- `constraints`: 1–64 relations. `[id, "horizontal", a, b]` equates
  Y; `"vertical"` equates X. `[id, "dx", a, b, name]` sets `b.x − a.x`
  to the signed parameter, and `"dy"` sets `b.y − a.y`. Endpoints must be
  distinct IDs. `[id, "fixX", point, name]` or `"fixY"` pins one coordinate
  to a named value. Use two to anchor a point. Point pairs alone do not
  assert nonzero length. See [line relations](#line-relations) and
  [fixed guides and rounds](#fixed-guides-and-rounds) below.
- Optional `translation: [id, mode, across, up]` moves the **whole solved
  set** without resizing it. A fixed coordinate anywhere blocks translation
  on that axis. `"exact"` refuses a blocked nonzero component and identifies
  the motion and a blocking constraint; `"project"` projects the request
  onto the available path and refuses a blocked gesture that would produce
  no motion. Fixed guides never move.
  This is not a drag of one endpoint or motion within internal freedoms.
- Success returns UTF-8 `SolvedSketch` JSON (≤8 KiB) with `points` in
  input order, achieved `displacement` from the solve before translation,
  `freedom: {across, up, internal}` and `maxResidualMm`. The two booleans
  describe whole-set translation. For an oblique straight or circular
  path, both flags are false and `freedom.path` is `"linear"` or
  `"circular"` respectively. Count a path as one coupled freedom, not
  two independent axes. Add that and the true flags to `internal` to
  recover total DOF, including independent component or size changes. The
  adapter independently checks the rank of the differential equations
  at the returned coordinates and measures the maximum geometric residual
  within 0.0000001 mm. Tighter tolerances are refused. DOF is local to
  the solution, not a guarantee of global mobility or uniqueness.
- Refuse unsupported equations, bad parameters and malformed shapes, not
  silently dropping constraints. Missing or duplicate requested identities
  use the protocol's repair refusals. `constraint-conflict` carries caller
  IDs from localized solver tags, not necessarily a minimal set. A failed
  solve, unverified freedom or out-of-range result returns `failed` without
  geometry. Keep the previous source and valid result and retry with a new
  invocation. Never substitute another provider.

## Line relations

Use full authored segments, not trimmed pieces or generated closing edges.
The SDK never infers a driving axis or angle from a drawing suggestion.
An accepted axis and a driving direction cannot both control the same
pair of endpoints, even if the current angle agrees. A signed span whose
value happens to be zero is not an accepted axis.

| Constraint | Meaning |
| --- | --- |
| `[id, "length", line, name]` | Named length above 0.000001 mm. |
| `[id, "direction", line, name]` | Named angle from +X, counterclockwise, within ±10,000°, modulo 360°. |
| `[id, "parallel", first, second]` | Either traversal, including opposite directions. |
| `[id, "perpendicular", first, second]` | Right angle, either turn sense. |
| `[id, "equal", first, second]` | Shared unknown length; no implied parallelism. |
| `[id, "angle", first, second, name]` | Unsigned included angle strictly between 0° and 180°. Use outward rays at a shared endpoint, otherwise authored directions. Keep the turn side of the seed; refuse when the absolute sine is ≤1e-9. |
| `[id, "gap", first, second, name]` | Parallel supporting lines with a positive normal distance above 0.000001 mm. Both endpoints of the second segment must start on the same side of the first supporting line and farther than 0.000001 mm from it. Preserve that side. |

For example, `lines: [["ab", "a", "b"], ["bc", "b", "c"]]` and
`["corner", "angle", "ab", "bc", "opening"]` with `opening: 120` mean
120° between BA and BC, not the 60° traversal change. Swapping the two
line IDs preserves that meaning. Link a separate accepted horizontal
constraint with point IDs, not line IDs.

The [bridge](solver.cpp) converts each relation into tagged equations.
For directly incompatible directions or a direction and an axis on the
same endpoints it reports both IDs even when the numerical solver cannot
localize them. The [independent checks](../../packages/evaluation/sketch-checks.ts)
measure direction and angle error in radians times segment length, using
the longer segment and at least 1 mm. Parallel and perpendicular use the
absolute sine or cosine times that same scale. Check both gap endpoints.
Reject rank disagreement (relative independence threshold 1e-9), a
degenerate segment or excessive residual, not just solver failure.
Inputs close to singular configurations can therefore be refused.

## Fixed guides and rounds

`rounds` optionally supplies 1–8 moving circles or arcs. A circle is
`[id, centerPointId, radiusMm]`. Append `startDeg, sweepDeg` for an arc.
The start is measured counterclockwise from +X, the signed sweep may
cross zero, and its magnitude must be strictly between 0° and 360°.
Start and sweep are authored constants, **not** additional solver
variables. Require radius above 0.000001 mm and at most 10,000 mm.
Success includes `radii` as `[id, radiusMm]` pairs in input order; join
these with the solved centers and original sweeps by ID.

Optional `guides` are 1–16 immutable, same-plane references supplied by
the caller. A guide never enters the solver's unknowns or output geometry.
Resolve the referenced earlier item again on rebuild; never infer it from
draw order. Use `[id, "point", x, y]`, `[id, "line", x1, y1, x2, y2]`,
`[id, "circle", x, y, radiusMm]`, or
`[id, "arc", x, y, radiusMm, startDeg, sweepDeg]`. The same bounds apply.
All IDs share a namespace; the caller owns edits and parameter formulas.

| Constraint | Meaning |
| --- | --- |
| `[id, "radius", round, name]` or `"diameter"` | Named size in mm. The input radius is a seed, not an implicit driving dimension. |
| `[id, "arcStart", point, arc]` or `"arcEnd"` | Bind a moving point to the authored angle or angle plus signed sweep. Use a distinct seed point more than 0.000001 mm from the center. Share its ID with a line or another arc. |
| `[id, "touching", point, guidePoint]` | Coincide with the fixed point. |
| `[id, "midpoint", point, guideLine]` | Follow the midpoint of the guide segment. |
| `[id, "symmetric", point, guidePoint, guideLine]` | Reflect the guide point in the fixed construction axis. |
| `[id, "concentric", round, guideRound]` | Match centers without matching sizes. |
| `[id, "equalRadius", round, guideRound]` | Match sizes without matching centers. |
| `[id, "tangent", moving, guide, side]` | Exactly one line and one round. A line through the seed center (within 0.000001 mm) is ambiguous. The solved center must be on the specified `"left"` or `"right"` of the directed line. |
| `[id, "external", round, guideRound]` | External contact only; require unambiguous distinct seed centers. |

For example, a radius-2 circle centered at (3, 2) on the left of the
guide (0, 0)–(10, 0) can slide along X. A projected (2, 5) drag achieves
(2, 0); (8, 0) would leave the segment and fails. For two external
rounds, project the moving center radially onto the contact circle.
Refuse an ambiguous goal at its center. Intersecting distinct paths
do not permit continuous rigid translation. These are pose checks,
not a search for another branch or a continuous collision test.

[Contact checks](../../packages/evaluation/contact.ts) verify the solved
pose and proposed translation separately. Require the perpendicular foot
on the finite segment, the declared side, and the contact direction inside
each actual arc sweep. Measure sweep overrun along the circumference in
mm; the same residual limit applies. A solution on just the supporting
line or circle fails without geometry. A failed drag never replaces a
previous pose. This subset does not infer internal tangency, solve free
arc angles or move earlier sketches.

## Sketch consumer parity

These cases exercise the geometry needed by
[the sketch feature](https://github.com/prism3d-app/prism3d/issues/1214)
against the public SDK, not the application or a second document model.
See the documented [path](https://github.com/prism3d-app/prism3d/blob/bd8acaf10c2fe5a15f9534155eb6ea3886dc7e83/docs/development/cad-design-v1.md#L254-L261)
and [dimension, link and movement rules](https://github.com/prism3d-app/prism3d/blob/bd8acaf10c2fe5a15f9534155eb6ea3886dc7e83/docs/development/cad-design-v1.md#L332-L410).

| Approved behavior | Standalone evidence | Caller responsibility or limit |
| --- | --- | --- |
| [Rectangle](https://github.com/prism3d-app/prism3d/issues/1743) | [48 × 28 at the origin](cases.mjs), one or two bound coordinates, undriven height, signed reversal | Supply only accepted dimensions; do not infer an anchor. |
| [Named sizes](https://github.com/prism3d-app/prism3d/issues/1744) | [Radius 2 → 4 and diameter 4 → 8](guides.mjs) preserve segment contact. [Connected arc](cases.mjs) changes center and end while the start stays fixed. | Resolve formulas and units. The sweep is authored, not inferred from a radius or tangent edit. |
| [Accepted axes](https://github.com/prism3d-app/prism3d/issues/1745) | [Matching and contradictory bearings](lines.mjs) both identify the axis and angle on refusal. | Suggestions, picking and acceptance are UI state. |
| [Pairs](https://github.com/prism3d-app/prism3d/issues/1746) | [Angles and overlapping gaps](lines.mjs), [unequal fixed rectangle sides](cases.mjs), [redundant gaps](conformance.mjs) | Full authored edges, not trims. The solver is bounded to 64 relations, not the document's 512. |
| [Links](https://github.com/prism3d-app/prism3d/issues/1747) | [Point targets, independent centers and sizes, explicit tangent branches and finite domains](guides.mjs) | Resolve stable same-plane guides. No internal tangency, spline constraints or generated closing edges. |
| [Movement](https://github.com/prism3d-app/prism3d/issues/1748) | [Coupled paths, exact refusal and retry](conformance.mjs); [three dependent sketches](consumer.mjs) reject a locally valid move beyond a later contact. | Rebuild dependents in order. Adopt the whole candidate only after all affected results pass. |

In the mixed chain, the start stays at (6, 3), the start angle is 0°
and the sweep is −90°. With radius `r`, the center is (6 − r, 3), the
shared end is (6 − r, 3 − r) and a 5 mm horizontal line ends at
(11 − r, 3 − r). No change to a formula, edit history or approval is
implied. The application still checks simple closed outlines, maps sketch
planes, and retains earlier sources and the last accepted pose.

## Adapter conformance

The [matrix](cases.mjs) specifies native constraints independently
of the SDK mapping. The [offline comparison](consumer.mjs) checks a
48 × 28 mm rectangle, one and two fixed coordinates, a reversed signed
dimension, an undriven height, redundancy and two conflicting edits.
The [line cases](lines.mjs) add a right-angle edit with equal nonparallel
lengths, reversed adjacent picks, a nonadjacent 120° turn, overlapping gaps
and transitive equalities with an oblique connector, redundant constraints,
and incompatible dimensions and axes.
The [guide cases](guides.mjs) exercise point targets, independent and
linked sizes, external and directed tangencies, finite-contact refusals,
ambiguous projection, rejected drag and successful retry.
Compare DOF and tagged conflicts exactly, coordinates to native and
analytic positions within 0.0000001 mm, and repeat the browser solve in
fresh workers. Test exact refusal vs projected displacement and successful
retry. [Bun conformance](conformance.mjs) also checks disposal and withdrawal.

These cases are not evidence of arbitrary line or curve relationships,
per-point dragging, resource qualification, in-flight interruption,
application integration or distribution rights. A free solution may have
multiple valid placements; do not infer an implicit fixed corner.

## Bracket evidence

`bun run test:planegcs` runs the conformance suite first, then starts a
fresh network-disabled Chromium container for `sketch-bracket`. To repeat
the two browser runs after a verified build, use `sh engines/planegcs/browser.sh`.
Require both a successful exit and an empty `gaps` list. The [runner](qualify.mjs)
uses the SDK's [evidence gate](../../docs/qualification.md), not just the
solver status. The [fixture](bracket.mjs) matches the dimensions of the
[precision bracket](../occt/README.md), **not** the solid or STEP operation.
The XY plan and XZ elevation share the bottom X edge. The origin is the
stock minimum. Inspect these in a single 2D solve as two projections,
not a combined extrusion profile.

| Measurement, in mm | Original | Edited |
| --- | ---: | ---: |
| Length × width × height | 40 × 24 × 20 | 48 × 24 × 20 |
| Floor and wall thickness | 4 | 4 |
| `axis` center | (28, 12) | (36, 12) |
| `hole` diameter | 6 | 8 |
| Minimum clearance from hole rim to foot edges or upright | 9 | 8 |

Change only named `length` and `diameter` on the same 883-byte source.
`axis` remains 12 mm from the free end and 12 mm above the baseline.
Adding an incompatible 2 mm radius must refuse `bore` and `other` without
geometry. Retry without that constraint. Compare the points and radius
against native output and analytic positions within 0.0000001 mm, and
check the unchanged origin and upright, corner closure, positive clearance,
zero remaining freedom and zero requested motion. These are the topology
and unchanged-region checks for this fixture, not a general profile test.
The gate must reject a deliberately wrong X reference of 35 mm. The
[controls](measure.test.mjs) also detect a displaced axis with unchanged
diameter, a clipped hole and a moved leg.

The [packed caller](../../browser/sketch.ts) times its first edited
`evaluate` through receipt of the checked result, including source
verification, a fresh worker, module loading and copies. This excludes
browser startup, fixture preparation and independent measurements. The
10 s and 8 KiB output limits are smoke bounds, not interactive targets.
The 1 GiB no-swap cgroup peak includes Node, Chromium, workers, copies,
startup, failed requests and retries, not the compiler or native process.
Reject excess input before opening a worker. Cancel and withdraw at a
test-only barrier after the worker receives the request and module bytes,
not in the middle of a WASM instruction. The revoked binding must stay
closed. Require an identical recipe and output on a fresh authorized retry.

The JSON record includes the [source and image pins](build.json), hashes
of the build script and input lock, native and WASM binaries, native result
stream, packed worker (`pins.adapter`), combined test bundle (`pins.extension`),
source, edited fixture, recipe and output. The fixture hash covers the
UTF-8 JSON of `{sketch, parameters}`; the source hash covers just the
sketch. Re-evaluate after any change to these identities, target or limits.
This qualification is specific to the standalone bracket sketch. Its 19
constraints do not demonstrate all 64 supported relations at once, much
less the document's 512. Coupled linear and circular paths count as one
freedom and have [separate conformance cases](#sketch-consumer-parity);
this fixed bracket does not qualify their performance. No application
acceptance or permission to distribute the linked engine is implied.

## Fixed build probe

[probe.cpp](probe.cpp) starts with four shared points at (1, 2), (10, 3),
(11, 9) and (0, 8) mm. Constrain alternate edges horizontal and vertical
and set signed width 12 mm and height 5 mm. Six independent equations on
eight coordinates leave **two** translations, not a fixed position.
Solve again from the same skewed input with the first corner anchored at
(−3, 4) mm. Expect **zero** remaining degrees of freedom and the other
corners at (9, 4), (9, 9) and (−3, 9) mm.

Each solve must succeed. Each target returns two records of nine
little-endian doubles: the remaining degrees of freedom, then four XY pairs.
[compare.mjs](compare.mjs) checks all the equations and the counts on
each target independently. A free position need not be centred, but the
same inputs should land at the same coordinates on both builds. Require
finite results, exact counts, and at most 0.0000001 mm for both maximum
absolute residual and native/browser coordinate difference. This limit is
for this small fixture only. The [controls](compare.test.mjs) include two
matching but incorrectly sized results and drift that preserves every
equation. The final JSON line records the browser and measurements.

## Rebuild and review

- [build.sh](build.sh) downloads the three pinned inputs using the
  [source and image identities](build.json). The compiler
  container has no network, checkout or persistent cache. It checks the
  [input hashes](inputs.sha256) before extraction and the
  [notices](notices.sha256) before compilation. The pinned ARM64 emsdk
  image supplies GCC 13.3.0 and Emscripten 6.0.10.
- [compile.sh](compile.sh) builds the same solver and fixture twice,
  without vectorization or floating-point contraction. The one local
  source modification runs both dense and sparse QR dependency analyses
  synchronously instead of launching futures. The serial WASM target has
  no threads. Check the resulting `GCS.cpp` digest; remove this change
  when upstream supports a serial build. No generated JavaScript glue.
  Local WASM stubs expose an empty environment and reject descriptor
  closes. [run.mjs](run.mjs) refuses any imports before instantiation.
- [artifacts.sha256](artifacts.sha256) locks all four binaries before native
  execution and both native results before staging. `native.bin`, `solver.bin`,
  `probe.wasm`, `solver.wasm` and packed consumer bundles go to ignored
  `target/planegcs/`. `sh engines/planegcs/browser.sh` rechecks both modules
  and reference outputs and runs offline Chromium in the pinned image.
  Each module has 32 MiB fixed linear memory, not a process memory guarantee.
- Rebuild twice from clean inputs. In a disposable copy, append a newline
  to `probe.cpp`: the input comparison must fail before compilation. After
  a clean build, change one byte in the staged WASM: the browser command
  must refuse it before launch. Review any changed source, toolchain,
  patch, notice or artifact; do not auto-update hashes on failure.

## Source and license review

The Apache-2.0 SDK does not vendor or distribute any of these inputs.
Use the exact source URLs in `build.sh` and the locks above to reproduce
this **local comparison only**.

- [CadQuery/PlaneGCS at 07df2a5](https://github.com/CadQuery/PlaneGCS/tree/07df2a56ec4bf64638c790ea538104b53dde9eb4)
  is a standalone 2021 FreeCAD extraction, not current FreeCAD or a
  prebuilt browser wrapper. It avoids FreeCAD application dependencies;
  parity with newer Sketcher versions is not assumed. Source headers
  credit Konstantinos Poulios and Victor Titov and specify GNU Library
  GPL v2 or later. The repository supplies [LGPL 2.1](https://github.com/CadQuery/PlaneGCS/blob/07df2a56ec4bf64638c790ea538104b53dde9eb4/LICENSE).
  Keep the original terms on the solver including the QR modification.
- [Eigen 3.4.0](https://gitlab.com/libeigen/eigen/-/tree/3.4.0):
  `EIGEN_MPL2_ONLY` selects MPL-2.0 or more permissively licensed headers.
  Preserve file notices and check corresponding source and third-party
  terms, including BSD. [Boost 1.83](https://sources.debian.org/src/boost1.83/1.83.0-4.2/)
  uses only headers extracted from Debian's development archive, no
  installed package, scripts or binary libraries. Review the Boost
  Software License 1.0 and file-specific exceptions in Debian's copyright.
- Before considering **any** delivery, review the exact combined binaries,
  compiler runtimes, notices and license compatibility. In particular,
  static linking into WASM is not a shared-library replacement mechanism.
  Assess LGPL terms for modification and reverse engineering for debugging,
  supply corresponding library source with dated changes and build scripts,
  and provide relinkable objects or equivalent permitted materials and
  instructions for replacing the library. Test that replacement. A source
  link, the SDK license and these checks alone do not authorize distribution.
