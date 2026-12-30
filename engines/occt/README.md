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
| `solid.enclosure` | No inputs. Same three dimensions plus `wallMm` for the floor and sides, open at +Z. |
| `solid.bracket` | No inputs. Same three dimensions plus `thicknessMm` for both legs, `centerXMm`, `centerYMm`, `radiusMm`, `depthMm`. The upright begins at x=0. Cut down from the foot's upper face; full thickness means through. |
| `solid.import` | One `solid.step` Part 21 input, no parameters. OCCT must read one valid solid, not an assembly. The STEP reader performs file-unit conversion; no caller transform. |
| `solid.holes` | One rectangular B-rep blank at the origin. Require `stock/top` and retain the blank ID. Specify the same four bore parameters plus `count` and +X `pitchMm` (zero for one hole). |
| `solid.difference` | Two B-reps in target, cutter order, no parameters. Keep the target ID. Empty or split cuts refuse; never pick the largest fragment. |
| `solid.pair` | Two B-reps, no parameters. Return both by input ID, in requested order, with no combining or implicit placement. |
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
- `bun run test:occt` also hands the fifteen browser-produced binary solids to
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
