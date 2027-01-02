# OpenCascade solid and STEP reference

From the repository root with Bun 1.4.4, `curl`, Linux ARM64 Docker and
cgroup v2:

```sh
bun install --frozen-lockfile --ignore-scripts
bun test engines/occt
bun run test:occt
```

This is a standalone comparison for [#37](https://github.com/prism3d-app/prism3d-cad/issues/37).
The native and browser programs build the same original geometry separately.
Neither program reads a workshop project, uses the other program's shapes,
or converts a mesh to a solid. The STEP exports are temporary test inputs,
not an application export feature.

| Geometry | Initial | Edited |
| --- | ---: | ---: |
| Stock length × width × height (mm) | 40 × 24 × 20 | 48 × 24 × 20 |
| L-bracket through-hole radius (mm) | 3 | 4 |
| Bracket volume (mm³) | 5262.902664 | 5942.938070 |
| Open enclosure wall and floor thickness (mm) | 2 | 3 |
| Enclosure volume (mm³) | 6240 | 10188 |

Both legs of the bracket are 4 mm thick. Its hole is 12 mm from the free
end and centred across the width. The enclosure cavity extends through the
top. `compare.mjs` checks both runs against analytic subtraction and each
other before and after STEP exchange. Require one valid solid, exact face
counts, bounds and bore radius within 0.00001 mm and signed volume within
0.001 mm³. Recheck the original stock after both operations. The native
driver refuses a collapsed cavity before calling the kernel; the worker
also tests the browser binding's zero-width refusal followed by a successful
edit. No handles may remain after releasing the browser arena.

The fixed probe does not check arbitrary STEP support, hole location,
reference continuity or print readiness. Both targets use the same kernel
family. Independent analytic controls matter even when both agree.

The separate [bounded worker candidate](bounded/README.md) builds from the
same kernel and reuses these solid controls with fixed Wasm memory and
host-owned, restricted imports. It does not replace or upgrade this
standalone npm reference.

## Packed solid adapter

`@prism3d/cad/occt` is a bounded development candidate. The host calls
`bindAdapter(occtAdapter(pins, createWorker), limits, grant.signal)` with
an already approved worker factory. Each session posts one `SolidRequest`.
Inside that disposable worker, `runOcct(request, wasm, open)` verifies the
WASM digest and calls the trusted host's `open` to get a `SolidKernel` with
synchronous disposal. The host verifies the binding and worker separately.
Only the standalone fixture uses the upstream JS glue. No application or
extension loader is provided. See the [worker](adapter-worker.mjs) and
[caller](exercise.mjs) for the exact handshake, test-only ready message
and cancellation path.

All operations use [protocol 1](../../docs/evaluation.md), version 1,
right-handed design mm, and caller-named `solid.occt.binary.v4` outputs.
These are OCCT binary B-reps scoped to the selected build, **not** meshes,
portable STEP identities or serialized worker handles. One body unless
stated otherwise. No extra parameters or references are accepted.

| Operation | Inputs and parameters |
| --- | --- |
| `solid.extrude` | No inputs. Extrude the origin-based XY rectangle `lengthMm` × `widthMm` by `heightMm` along +Z. |
| `solid.extrude-profile` | Three [solved profile inputs](#extrude-a-solved-profile). Extrude the selected directed wire by `distanceMm` along +Z. |
| `solid.cut-profile` | One origin-based blank, then the three [profile inputs](#cut-or-revolve-a-solved-profile). Cut from `stock/bottom` along +Z by `distanceMm` or `through: 1`. |
| `solid.revolve-profile` | Three [profile inputs](#cut-or-revolve-a-solved-profile) with a directed axis on the binding. Turn the section by `angleDeg`. |
| `solid.sweep-profile`, `solid.loft-profiles` | [Two placed solves](#sweep-or-loft-two-placed-solves), no parameters. Select one straight path or two ordered section wires. |
| `solid.fillet-profile`, `solid.chamfer-profile` | [Pristine extrusion and selection](#finish-a-named-prism-edge). Round one cap/wall edge by `radiusMm` or bevel by `distanceMm`. |
| `solid.raise-outline`, `solid.engrave-outline` | [Named planar contours](outline.md) on a pristine extrusion's positive-Z end. |
| `solid.shell-profile`, `solid.draft-profile` | [Named opening or neutral cap](walls.md), uniform inward `wallMm` or one selected wall with signed `angleDeg`. |
| `solid.enclosure` | No inputs. Same three dimensions plus `wallMm` for the floor and sides, open at +Z. |
| `solid.bracket` | No inputs. Same three dimensions plus `thicknessMm` for both legs, `centerXMm`, `centerYMm`, `radiusMm`, `depthMm`. The upright begins at x=0. Cut down from the foot's upper face; full thickness means through. |
| `solid.import` | One `solid.step` Part 21 input, no parameters. OCCT must read one valid solid, not an assembly. The STEP reader performs file-unit conversion; no caller transform. |
| `solid.holes` | One rectangular B-rep blank at the origin. Require `stock/top` and retain the blank ID. Specify the same four bore parameters plus `count` and +X `pitchMm` (zero for one hole). |
| `solid.hole-profile`, `solid.tap-profile` | [Blind hole, counterbore or right-handed internal groove](bores.md) on a selected start or end cap of a pristine solved prism. |
| `solid.difference` | Two B-reps in target, cutter order, no parameters. Keep the target ID. Empty or split cuts refuse; never pick the largest fragment. |
| `solid.pair` | Two B-reps, no parameters. Return both by input ID, in requested order, with no combining or implicit placement. |
| `solid.linear-members`, `solid.mirror-body` | [Named body copies](occurrences.md) from one placed seed; preserve the original bytes. |
| `solid.join-overlap`, `solid.split-x` | [Partial overlap or signed plane sides](occurrences.md), not assignment by kernel order. |
| `solid.revolve` | Revolve a rectangular radial section from `innerMm` to `outerMm` of height `heightMm` around +Z by `angleDeg` (through 360°). |
| `solid.sweep` | Sweep a square `sideMm` along a straight +Z wire of length `heightMm`. |
| `solid.loft` | Ruled solid between two squares of sides `sideMm` and `endMm`, aligned on their minimum XY corner and separated by `heightMm`. |
| `solid.taper` | Draft a square prism (`sideMm`, `heightMm`) inward by `angleDeg` from vertical. Refuse collapsed tops. |
| `solid.fillet`, `solid.chamfer` | One rectangular blank. Round by `radiusMm` or bevel by `distanceMm` at the named `stock/top-front` edge. |
| `solid.shell` | One rectangular blank. Remove `stock/top` and offset remaining faces inward by `wallMm`. |
| `solid.thread` | Cut a right-handed helical groove in a shaft of `radiusMm` and `heightMm` at `pitchMm`. 1–6 turns, pitch at least 0.25 mm and smaller than the shaft radius. |
| `solid.outline` | Extrude an original block-letter F with `strokeMm` and `heightMm`. No file or font interpreter. |
| `solid.pattern` | One B-rep, no references. Request `count` copies (1–8) along +X at `pitchMm`, zero for one member. Output IDs are `<source>/0` through `<source>/<count-1>` in any order. |

The last nine operations are deliberately narrow fixtures for the
[sketch-to-solid](https://github.com/prism3d-app/prism3d/issues/1215),
[path](https://github.com/prism3d-app/prism3d/issues/1216),
[finishing](https://github.com/prism3d-app/prism3d/issues/1217),
[thread](https://github.com/prism3d-app/prism3d/issues/1218),
[pattern](https://github.com/prism3d-app/prism3d/issues/1219),
[multiple body](https://github.com/prism3d-app/prism3d/issues/1220) and
[outline](https://github.com/prism3d-app/prism3d/issues/1221) requirements.
They do not implement arbitrary sketches, guided sweeps, thread standards,
font layout, arbitrary fillet chains or general topological naming. Finishing
uses the unique plane at maximum Z or its edge at Y=0 on an origin-based
box. Missing and ambiguous selections refuse instead of choosing an ordinal.
The stock ID stays fixed after a dimension edit; pattern members keep their
index even when the caller requests reversed output order. The thread is
physical geometry, with groove depth 0.5 pitch, cover and root half-widths
0.35 and 0.1 pitch, respectively. Classify points on opposite flanks at
half-pitch intervals; a reduced-radius plain cylinder must not pass.

Lengths are 0.01–1000 mm except the single-hole pitch; count is an integer
from 1 to 16. Require 0.001 mm clearance at side walls, between holes and
at blind floors. Through holes have exactly the material depth. A missing or
ambiguous top datum refuses; an impossible hole reports `invalid-feature`
at the requested input and `stock/top`. No nearest-face fallback. `stock/top`
means the unique upper plane on a checked six-sided box, not a persistent
STEP face number. Further feature lineage is outside this subset.

Admission reserves 1 GiB working space and 256 KiB per output; each input
is also capped at 256 KiB. The fixture uses 15 s per evaluation and a 60 s
batch limit. The 0.001 mm admission tolerance is for the tested cases, not
a general import accuracy guarantee. The fixture hashes the actual packed
adapter and worker, the release archive and WASM. It checks the two native
cases, blind holes, a three-hole pattern, STEP stock, equal-volume reversed
outputs, changed extents, split refusal and source preservation. Results are
read back by another kernel *after* production workers terminate. Bounds,
hole axes and depths use exactly representable fixture dimensions.

This does not qualify arbitrary untrusted inputs, imported tolerances,
production memory enforcement, or all [#10](https://github.com/prism3d-app/prism3d-cad/issues/10)
features. A size check after a binding serializes cannot bound the binding's
private allocations; keep the external no-swap limit and worker termination.
The browser check reports the combined container peak after both runs.

## Extrude a solved profile

`solid.extrude-profile/1` is an opt-in protocol-1 operation. Negotiate it
separately from `solid.extrude/1`, which still takes no inputs. Request one
caller-named `solid.occt.binary.v4` output, `parameters: {distanceMm: 5}`
(0.01–1000 mm), and tolerance at least 0.001 mm. All three sources are
design mm without transforms. Their exact bytes and SHA-256 digests are
checked by the evaluator. Use these ordered **occurrence** IDs and formats:

| ID | Representation | Maximum | References |
| --- | --- | ---: | --- |
| `profile/source` | `sketch.constraints.v1` | 32 KiB | Ordered CCW outer line IDs, then the optional hole ID |
| `profile/solution` | `sketch.solution.v1` | 8 KiB | None |
| `profile/binding` | `sketch.profile.v1` | 128 KiB | None |

Use `profileFormat` and `ProfileBinding` from `@prism3d/cad/occt`. Serialize
the binding as compact UTF-8 `JSON.stringify` output, with only these fields:

```ts
const binding: ProfileBinding = {
  sketchStep: "panel", solutionId: "panel",
  solveJson, // original string passed to the sketch evaluator, not a reserialization
  recipeSha256: solved.provenance.recipeSha256,
  solutionSha256: solution.sha256,
  clockwiseHole: "hole", // or null when the sketch has no circle
};
```

The two logical IDs can coincide. `sketchStep` must be the original
`sketch.solve/1` input ID and `solutionId` its output ID. Keep the successful
receipt, the exact solution Blob and the original source. The original
solve recipe (≤65,536 UTF-8 bytes) binds the solver pins, all sketch IDs,
source digest, tolerance and named dimensions. The extrusion recipe binds
the separate OCCT pins and selected wire. Keep these with the same edit
generation. Only the caller can verify that the solve is still current and
authorized, including after asynchronous work. An internally consistent
binding is not proof of either. See the [packed example](profile.mjs).

The first version accepts one **strictly convex**, explicitly closed
straight wire (3–16 lines) at z=0 and at most one through hole. The
[PlaneGCS limits](../planegcs/README.md#solve-a-sketch) apply. No guide,
drag, arc or remaining freedom. Resolve solution coordinates and radius by
ID, not storage order. Recompute the constraint residual (≤1e-7 mm) and
rank. Every line must participate once in its authored direction; consecutive
endpoint IDs, including the final closing endpoint, must match. Require
edges at least 0.001 mm long and every nonincident vertex at least 0.001 mm
left of every directed edge. This excludes retracing, contact and crossing.
`clockwiseHole` explicitly selects the one full circle as the inner wire;
the equivalent cylindrical subtraction does not edit the source. Require
radius and clearance to every wall at least 0.001 mm.

Use `(sketchStep, item ID)` for logical wall origins, never a face number.
Require one start, one end and one matching wall per selected item. The
caller keeps the checked selection and binding, not a persistent face map.
Missing or duplicate selected items and invalid boundaries can produce
located repair refusals. Unsupported shapes or inconsistent solve metadata
refuse as `unsupported`; byte mismatch at the evaluator is `source-mismatch`.
An invalid or ambiguous kernel result fails without partial geometry.
Retain the previous good body separately. Never reuse it as a current solve.

The test builds or reuses the [locked PlaneGCS solver](../planegcs/artifacts.sha256)
and verifies it before running the packed worker. Total profile inputs are
at most 168 KiB; the normal 1 GiB OCCT reservation, 256 KiB output cap and
15 s deadline still apply. The solver runs separately with 32 MiB working
memory and a 10 s deadline. A 40 × 24 mm outline loses a 6 × 6 mm triangular
corner and a radius-3 hole. Changing only `length` to 48 moves its axis
from (28, 12) to (36, 12). At 5 mm depth expect 4568.628331 and
5528.628331 mm³. Read back each B-rep, checking named wall centroids,
hole dimensions, eight faces, volume and bounds. Reject a tangent hole,
obsolete receipt and mismatched solve, then retry. These are conformance
cases, not runtime admission or general profile qualification.

## Cut or revolve a solved profile

Negotiate each version-1 operation separately. Both reuse the [three
profile ports](#extrude-a-solved-profile), solver checks, directed wire,
optional circular inner loop and budgets above. No implicit frame conversion:
select only design-mm sources, XY at z=0. Both return one named OCCT binary
v4 solid. Keep the previous good solid separately. Check the exact original
solve receipt, stock revision (if any), selection, direction, pins and grant
before dispatch **and** adoption. An old but internally consistent set of
inputs can pass byte verification. Discard obsolete work and retry the
corrected revision in a new worker; never silently remap a reference.

### Cut

Prepend the target `solid.occt.binary.v4` (≤256 KiB; all four inputs
≤424 KiB) with `references: ["stock/bottom"]`. The sole output ID must
equal the target ID. Select one bottom plane at z=0 of an axis-aligned
rectangular blank at the design origin (each dimension 0.01–1000 mm).
Require at least 0.001 mm from the outline to each XY stock boundary.
Dispatch only for explicit +Z. Never infer a side from the selected face.
Choose exactly one parameter:

- `{distanceMm: 3}` means blind, 0.01–1000 mm, leaving at least 0.001 mm
  of floor. An inner circle leaves an attached island.
- `{through: 1}` uses the **current** verified thickness. Save the marker,
  not a length. A through island disconnects; return `split-reference`
  only if multiple bottom faces prove the split on the formerly unique
  datum. Otherwise refuse the disconnected or invalid geometry. Never
  return fragments or assign IDs by traversal order.

Missing and ambiguous bottom faces report the selected reference. Refuse
other stock, reverse, taper and up-to-face variants. A blind depth equal
to stock thickness is invalid, not shorthand for through.

### Revolve

Keep the three original ports, except require `references: [lineId,
fromPointId, toPointId]` on `profile/binding`. Select one **additional**
authored straight line in the same solved sketch, in its authored direction.
All other lines must form the outer wire (16 lines total including axis).
Keep `(sketchStep, item ID)` origins. Require the entire section on one
side of the infinite axis with ≥0.001 mm clearance. No inferred, reversed,
touching, crossed or external axes. Located axis repairs name the binding.

Use `{angleDeg: 90}` for a positive right-hand rotation about `from → to`
(0.01–360°). A partial turn must retain two caps; a full turn has none.
For a circle the pinned binding builds a clockwise inner wire before
turning the face, not a cylindrical bore after turning. Refuse a binding
without `makeCircleEdge` and `addHolesInFace` for this case. Verify volume
by integrating the section's first moment about the axis.

### Packed checks

The [offline example](section.mjs) changes `width` from 12 to 16 mm on
an 8 mm high section starting at (4, 4), with a radius-2 void at (10, 8).
The 3 mm blind cut in a 24 × 16 × 8 blank leaves 2821.699112 then
2725.699112 mm³. A plain through window follows an 8 → 12 mm stock edit.
About +Y at x=1, the quarter turn reaches z=−15 then −19 mm, never
positive Z. Signed section probes distinguish the void, the turn direction
and the gap at 359.99° from 360°. Check cold replay bytes, stale stock
and solve, split and ambiguous bottoms, invalid axes, cancellation, limits
and recovery. The native reader independently checks validity, volume and
bounds of all returned example B-reps. This does not admit a runtime.

## Sweep or loft two placed solves

Negotiate `solid.sweep-profile/1` or `solid.loft-profiles/1` separately from
the square presets. Both take `parameters: {}`, six ordered inputs, and one
caller-named `solid.occt.binary.v4` output. The first and second **roles**
are `section`, `path` for sweep or `start`, `end` for loft. For each role,
in this order:

| Occurrence ID | Representation | Placement and selection |
| --- | --- | --- |
| `<role>/source` | `sketch.constraints.v1` | Original design mm; ordered outer line IDs or `[lineId, fromId, toId]` for the path |
| `<role>/solution` | `sketch.solution.v1` | Local mm; explicit frame below, no references |
| `<role>/binding` | `sketch.profile.v1` | Design mm; original `ProfileBinding` with `clockwiseHole: null`, no references |

Use the [same solve checks and byte limits](#extrude-a-solved-profile)
independently: two distinct sketch steps, 336 KiB total inputs, 256 KiB
output, 1 GiB working reservation, 0.001 mm minimum tolerance and 15 s
per operation. Validate each fixed solve and rank in sketch coordinates.
The original solve recipe and solution bytes remain unchanged. **Only**
the solution occurrence in the solid recipe has `space: "local"`. Apply
its [3×4 transform](../../docs/evaluation.md) once. Each translation
component is within ±10,000 mm. No implicit frames or preplacement.

- **Sweep:** use `[1,0,0,x, 0,1,0,y, 0,0,1,z]` for the section and
  `[1,0,0,x, 0,0,-1,y, 0,1,0,z]` for the path, with independent translations.
  Select one straight authored path line in a two-point sketch. Its placed
  start must lie on the section plane and at least 0.001 mm inside every
  wall. Travel exactly along +Z or −Z for 0.01–1000 mm. A separately
  authored negative path is valid; swapping its endpoint witnesses is not.
  Reject misplaced starts and unsupported bends, crossings, guides,
  twist or scaling instead of reanchoring or approximating the path.
- **Ruled loft:** use the section frame above twice, with the end plane
  0.01–1000 mm above the start. Pair directed lines **by position in the
  two authored selections**. Require the same strictly convex straight
  outline up to positive uniform scale and translation (1e−7 mm coordinate
  check). No rotation, cyclic realignment, holes or smoothing. Labels may
  differ between sketches. The worker checks that both caps and every
  wall have their actual expected straight boundaries, including the
  connectors. Volume or matching cap sets alone do not prove correspondence.

The host retains both solve receipts, selected item IDs scoped by sketch,
frames, pins and revision. Recheck the exact invocation, generation and
authority at adoption. Never adopt partial or stale results. A located
refusal names the affected role, not a new saved face number.

The separately timed [packed batch](path.mjs) has a 30 s ceiling. It sweeps
a clipped 112 mm² pentagon at (5, 7, 3) by +10, +14 and −10 mm. The ruled
loft ends at (7, 9, 15) with scales 1/2 and 3/4, giving 784 and 1036 mm³.
Reimport the six solids including cold replay, check connected walls, signed
sections, volume and bounds and add them to native readback. Exercise
stale solutions, role substitution, shifted and reversed selections,
off-plane start, cancellation and budget refusal. These limits describe
the tested subset, not general path or blend support.

## Finish a named prism edge

Negotiate `solid.fillet-profile/1` or `solid.chamfer-profile/1` separately
from the box presets. Both take **five ordered design-mm inputs**, no
transforms. Return one `solid.occt.binary.v4` output with the stock ID:

1. The exact pristine `solid.occt.binary.v4` output of a current
   `solid.extrude-profile/1` (≤256 KiB). Supply two **unordered** references:
   `pad/end` or `pad/start`, and `pad/side/front`. Here `pad` is the
   producing extrusion step, `front` the selected sketch line ID.
2. The same three [profile ports](#extrude-a-solved-profile) as the
   extrusion, in the same order, with the same bytes and references.
   Use a strictly convex straight outline **without a hole**.
3. `feature/selection`, `solid.prism-selection.v1`, ≤128 KiB, no references.
   Encode only these fields as compact UTF-8 JSON. Import `PrismSelection`
   and `prismSelectionFormat` from `@prism3d/cad/occt`:

```ts
const pick: PrismSelection = {
  extrudeJson, // exact string evaluated, not JSON.stringify of parsed provenance
  recipeSha256: extrusion.provenance.recipeSha256,
  bodySha256: stock.sha256,
  producer: "pad", sketchStep: "panel", item: "front", from: "a", to: "b",
};
```

This is an invocation witness, **not** a new saved edge reference. The host
checks the adopted extrusion, producing step, sketch receipt and grant at
dispatch and adoption. Derive ordered `from` and `to` only from the named
line in that same sketch revision, never from pick order or curve traversal.
`producer` and `item` are single path components. Do not send a pick with
`near`, `place` or selection rules by stripping its qualifiers. Those picks,
derived bodies, imported stock and multi-edge operations are unsupported.

Require the same OCCT pins and tolerance (≥0.001 mm) as the extrusion.
Reserve up to 552 KiB of aggregate input, one 256 KiB output and 1 GiB
working memory; the packed examples fit a 512 KiB input budget and 15 s
per invocation. The worker rechecks the original solve, replays the
extrusion and requires byte equality **before** reimporting the stock.
Resolve one cap and one wall per origin, then their single shared line
with the expected two endpoints. Neither handles nor face positions persist.
Use only `{radiusMm}` or `{distanceMm}` respectively, 0.01–1000 mm. Leave
at least 0.001 mm of depth and distance to every nonincident vertex
measured from the selected side's supporting line.

Refuse lost references as `missing-reference`, reversed witnesses and
impossible sizes as `invalid-feature`, multiple candidates and converging
wall origins as `ambiguous-reference`. Only a measured partition of the
selected straight span warrants `split-reference`. A different stock
digest cannot establish split or merge history. Keep the previous good
result separately; correct the selection or dimensions and retry cold.

The [packed example](edge.mjs) changes a clipped pentagon's length from
40 to 48 mm at (4, 4), height 8 mm. A 2 mm end/front fillet removes
`length × (4 − π)` mm³, a 2 mm chamfer `length × 2` mm³. Test both
reference orders, probe the modified corner, adjacent edge and opposite
cap, check all eight faces and reimport the exact B-reps natively.
Reject a swapped body even with a matching replacement digest, invalid
radius and reversed witness. Check budget refusal, cancellation and retry.
Synthetic incidence tests cover ambiguous, partitioned and merged
candidates; they are not claims of general persistent topology history.

## Reproduction and limits

`bun run test:occt` emits an `occt-bracket` record for the **40 mm through
bracket only**, using the [public evidence gate](../../docs/qualification.md).
Require an empty gap list. The fixture digest covers every numeric parameter
as UTF-8 `name=value` lines (ASCII name order, LF after each, JavaScript
number formatting); the recipe digest also binds the selected builds and
output identity. The 15 s limit measures the retry from caller dispatch through
worker teardown and receipt. No geometry blobs are supplied for this operation.
The no-swap peak includes the entire browser suite as a conservative upper
bound, not just the bracket. Check the compiled native reference and binary
readback first. Other features are conformance cases, not blanket approval.

- `sh engines/occt/native.sh` downloads a locked source archive and builds
  static libraries with the pinned Linux ARM64 compiler image in a fresh
  offline container (4 CPUs, 7 GiB). Check the archive, notices, driver
  and compile script, then the executable **before** running it and the
  six-decimal measurement record against `native.sha256`. The JSON record
  in this directory is that exact output, not a substitute for the build.
  STEP headers can contain timestamps; do not use STEP byte equality.
- `sh engines/occt/browser.sh` downloads the locked release without an npm
  installation. It checks the archive before extraction, required notices,
  source identity, WASM and glue, and the native record digest. A disposable
  offline Chromium worker in a pinned Playwright container runs both cases
  under a 30 s deadline. Its report gives the browser version, worker batch
  time and the entire no-swap container's peak at measurement, including
  extraction and Chromium startup (1 GiB ceiling). This does not measure
  the native kernel's working set or bound arbitrary user designs.
- `bun run test:occt` also hands the seventeen browser-produced binary solids to
  a separate native reader. Verify that each is a valid solid, recompute
  bounds and volume natively and compare to both analytic controls and
  browser values (absolute tolerances 0.001 mm and 0.001 mm³). Thread
  volume is bounded by the root and outer cylinders, not evaluated as a
  closed-form helix. Native readback tests interchange, not independent
  native construction of every feature. No body files enter the SDK.
- CI replays the browser case every time and rebuilds the native lock for
  changes to the OCCT adapter, fixtures, workflow or missing base history.
  To update a pin, inspect the new source, license files and toolchain,
  independently check dimensions, rebuild cleanly twice and review the
  resulting hashes and record together. Do not auto-accept differences.

## Inputs and notices

These tests use facilities of the Open CASCADE Technology software. The
[native OCCT fork](https://github.com/andymai/OCCT/tree/e9a3596c0854df050ce5a07a8da89f3df071c081)
is the submodule identified in `SOURCE.txt` by
[`occt-wasm` 5.29.0](https://github.com/andymai/occt-wasm/tree/e9c09ce14549a6c323b8c94c91fa021b111fc578).
The browser input is the exact npm release, **not** a locally reproduced
WASM build. Only test code loads the pinned JS binding. Neither it nor any
downloaded package becomes an extension or a dependency of the public SDK.

- OCCT: [LGPL 2.1](https://github.com/andymai/OCCT/blob/e9a3596c0854df050ce5a07a8da89f3df071c081/LICENSE_LGPL_21.txt)
  with [Open CASCADE exception 1.0](https://github.com/andymai/OCCT/blob/e9a3596c0854df050ce5a07a8da89f3df071c081/OCCT_LGPL_EXCEPTION.txt).
- Wrapper: [MIT or Apache-2.0](https://github.com/andymai/occt-wasm/blob/e9c09ce14549a6c323b8c94c91fa021b111fc578/LICENSE).
  Preserve the [RapidJSON notices](https://github.com/andymai/occt-wasm/blob/e9c09ce14549a6c323b8c94c91fa021b111fc578/LICENSE_RAPIDJSON.txt)
  and corresponding-source instructions in the release.

The header exception is not a blanket waiver for distributing linked code.
Review source availability, relinking, notices, runtime isolation and
qualification separately before considering any distribution or enablement.
