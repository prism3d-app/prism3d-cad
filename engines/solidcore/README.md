# Solidcore native and browser reference

This fixed [#52](https://github.com/prism3d-app/prism3d-cad/issues/52)
comparison uses the kernel directly. A separate [packed adapter](#packed-adapter)
exercises the same kernel. Neither uses OpenCascade, its measurements, app
code, models or browser bindings. Neither authorizes distribution or use.

From a clean checkout with Bun 1.4.4, Node 24.22.1, `curl`, GNU tar with xz, and Linux
ARM64 Docker with cgroup v2:

```sh
bun install --frozen-lockfile --ignore-scripts
bun test engines/solidcore --coverage
bun test packages/evaluation/__tests__/solidcore.test.ts
bun run test:solidcore
```

The unit tests exercise the comparator on a fixed native record, including
a shifted bore with unchanged volume. Only the last command builds and
executes real solids. It checks the native record byte-for-byte, then
runs the WASM in a fresh offline Chromium worker and exercises the adapter.

## Geometry

Use the dimensions of [#37](https://github.com/prism3d-app/prism3d-cad/issues/37)
without depending on its implementation. The origin is the stock minimum;
+Z is up. The stock measures 40 or 48 × 24 × 20 mm. The L has a 4 mm
upright at minimum X and a 4 mm foot at minimum Z. Cut down from the foot
top at (length − 12, 12) mm. A separate enclosure has no lid.

| Case | Initial | Edited |
| --- | ---: | ---: |
| Radius (mm) | 3 | 4 |
| Through, 4 mm deep (mm³) | 5262.902664 | 5942.938070 |
| Blind, 2 mm deep (mm³) | 5319.451332 | 6043.469035 |
| Wall and floor (mm) | 2 | 3 |
| Enclosure (mm³) | 6240 | 10188 |

`probe.rs` subtracts real box and cylinder tools from independent stock
copies, checks outward manifold validity, integrity and Level2 diagnostics,
and remeasures the retained stock. Require two regions (material and
exterior) with two oriented shells in this kernel. The volume integral
uses accuracy 1e-9. No record is returned on kernel failure. Exercise a
kernel refusal for zero width and driver refusals for collapsed cavity,
tangent bore and zero or excessive depth, then retry in the same kernel.

`compare.mjs` checks both targets against analytic subtraction and each
other. Require signed volume within 0.001 mm³, exact face and shell counts,
and coordinates within 0.00001 mm for **all** corners, the seam endpoints,
cylinder radius, centre and trimmed height. Check the axis components to
1e-5. The seam convention belongs to this pin only. These measurements are
not persistent feature identities, proof of STEP interchange, or an
accuracy promise for other inputs.

## Packed adapter

Use `bindAdapter(solidcoreAdapter(pins, createWorker), limits, grant.signal)`
with `solidcoreAdapter` from `@prism3d/cad/solidcore`. The host supplies the
verified worker and compiled bridge bytes. In that disposable worker,
`runSolidcore(request, wasm, open)` checks the engine digest before calling
the trusted host's `open`. The [test worker](adapter-worker.mjs) accepts a
local file, refuses module imports and signals readiness for the cancellation
test. It is not an extension loader or a selectable engine.

Both [protocol 1](../../docs/evaluation.md) operations use caller IDs and
design mm. The representation `solid.solidcore.binary.v1` is the pinned
kernel's binary B-rep, **not** an OCCT file, a mesh or a durable feature
map. The ABI is specific to this bridge. Use identical pins for readback.

- `solid.bracket` v1: no inputs, one named output. Use the same `lengthMm`,
  `widthMm`, `heightMm`, `thicknessMm`, `centerXMm`, `centerYMm`, `radiusMm`
  and `depthMm` as [OpenCascade](../occt/README.md#packed-solid-adapter).
  Full foot thickness cuts through; otherwise retain a blind floor.
- `solid.holes` v1: one rectangular stock at the design origin, one output
  retaining the stock ID. Specify the same centre, radius and depth, with
  `count: 1`, `pitchMm: 0`. Select `stock/top` only. Missing or multiple top
  planes produce located `missing-reference` or `ambiguous-reference`;
  do not choose by traversal order. A crossing or tangent hole yields
  `invalid-feature`. Other stock shapes, patterns and STEP are unsupported.

Lengths are 0.01–1000 mm with 0.001 mm minimum clearance to sides, upright
and blind floor. Admission requires 1 GiB working memory, at most 256 KiB
per body and tolerance at least 0.001 mm. The packed test allows 15 s per
call. A kernel error, unexpected topology, invalid binary or failed
round-trip check refuses without partial output. Never reuse a trapped
instance. The Rust reader refreshes derived caches from restored use links
before checking integrity. Recheck the complete vertex set, shell count,
volume and analytic cylinder after reading the actual bytes in a fresh kernel.

## Paired comparison

After the single-provider gate, `bun run test:solidcore` runs the
[packed comparison caller](pair.mjs) in a separate 1 GiB no-swap container.
It checks the [locked OCCT browser release](../occt/browser.sha256) and
compares independently generated 40 and 48 mm through brackets and a
single blind 4 mm radius, 2 mm deep stock edit. Solidcore observations
require a match to the locked native reader's exact output bytes; OCCT
uses a fresh kernel to re-open the actual binary and inspect its faces.
Both use a 0.001 mm recipe tolerance and a separate 0.001 mm³ volume
allowance. The two measurement allowances (0.00001 mm, 0.0001 mm³)
are fixture assumptions, not general bounds for other solids.

The `solid-comparison` report includes build and reader digests, timings,
named origins, topology and intervals. No translation between B-rep
formats, shared memory, substitution, adoption or engine activation.
Passing these controls is not proof of general equivalence.

## Qualification scope

`bun run test:solidcore` requires six `solidcore-qualification` records with
empty `gaps` from the [evidence gate](evidence.mjs). The [packed caller](../../browser/precision.mjs)
uses the same public protocol and resource limits for both representations.
Only the pinned Solidcore build is assessed here. The fixed enclosure probe
is not an adapter capability: requesting `solid.enclosure` must refuse.

| Operation | Stock | Axis XY (mm) | Radius (mm) | Depth (mm) | Result |
| --- | --- | --- | --- | --- | --- |
| `solid.bracket/1` | 40 × 24 × 20 | 28, 12 | 3 | 4 then 2 | `bracket`, 9 then 10 faces |
| `solid.bracket/1` | 48 × 24 × 20 | 36, 12 | 4 | 4 then 2 | `bracket`, 9 then 10 faces |
| `solid.holes/1` | 40 × 24 × 20 | 28, 12 | 3 | 4 | `stock`, 8 faces |
| `solid.holes/1` | same untouched stock | 24, 12 | 4 | 2 | `stock`, 8 faces |

The bracket has no external geometry. The stock cut requires the exact
13,374-byte input and `stock/top`. The stock stays fixed while the axis,
radius and floor change. Each bracket edit keeps the `bracket` ID and
locates `bore/axis` from design parameters, not a cylinder index. The extra
face on a blind cut is the floor. A channel that splits the stock's top
into two planes must return `ambiguous-reference`, never a guessed face.
Test an absent datum, tangent cut and retained results too. No general
face lineage or cross-kernel binary compatibility is implied.

The native bridge decodes each output and reports signed volume, extents,
face count, cylinder centre, radius, floor and depth. The same validity
and vertex checks run during browser serialization and readback.
Only a byte-identical browser result can use the native reader's measured
geometry. The gate also compares each observation with independent
analytic controls, not just with another run. The [negative tests](evidence.test.mjs)
include a displaced bore of unchanged volume and a mismatched output ID.

Each operation must refuse a small working budget, time out at 1 ms,
cancel a ready worker, then succeed with a fresh invocation. The 15 s
limit per result includes evaluation, worker startup, digest checks,
compilation, output copying and the SDK receipt. The same conservative
no-swap container peak (including the probe, caller and all copies) applies
to all six records. It excludes compilation of the Rust artifacts.
The reports include fixture, recipe, output, engine, native reader and
adapter digests. The extension pin identifies the test manifest only.
Review new evidence for any build or target change. No result authorizes
distribution, extension execution, enablement or substitution.

## Reproduction and limits

`build.sh` uses a fresh directory under `target/`. The ARM64 Rust 1.100.1
Bookworm image is locked by manifest digest. `inputs.sha256` locks the
upstream archive, WASM standard library, driver and compiler script.
Only `cargo fetch --locked` needs network access in Docker. The offline
build uses `--frozen` with no patches or shared build caches. Build just
`solidcore-kernel` and dependencies, unoptimized and stripped, not the
upstream test corpus. Allow 3 CPUs and 12 GiB without swap for at most
15 minutes of compilation; serialize WASM code generation. Check both
native executables and both WASM hashes before running any. Limit each
native execution to 20 s.

The browser test uses a pinned Playwright image with 2 CPUs and 1 GiB
without swap, a 30 s probe worker deadline and process deadlines of 60 s
for the probe and 90 s for the adapter. Each
import-free WASM module has an 8 MiB stack and a 64 MiB linear memory
ceiling. Each worker returns at most one result and is terminated, never
reused. These are fixture limits, not production memory estimates.

The [workflow](../../.github/workflows/solidcore.yml) rebuilds on reference,
workflow or Bun lock changes and missing base history. To update pins,
review source, toolchain, dependency and notice changes together. Rebuild
twice from clean directories, inspect the hashes and independent geometry,
and review the lock and record changes together. Do not accept drifting
hashes automatically.

## Source and notices

- [Solidcore](https://github.com/tangency-labs/solidcore/tree/d0a8d1b8b9280508fd341c7041ddeb98c770273d)
  is an Apache-2.0 Rust port of SMLib and SM_API from NVIDIA USD BRep
  v1.0.1, not OCCT. Preserve its [LICENSE](https://github.com/tangency-labs/solidcore/blob/d0a8d1b8b9280508fd341c7041ddeb98c770273d/LICENSE),
  [NOTICE](https://github.com/tangency-labs/solidcore/blob/d0a8d1b8b9280508fd341c7041ddeb98c770273d/NOTICE)
  and [attribution](https://github.com/tangency-labs/solidcore/blob/d0a8d1b8b9280508fd341c7041ddeb98c770273d/ATTRIBUTION.md).
  The attribution excludes OCCT translation and USD/Hydra. No application
  source or third-party test corpus is needed.
- `notices.sha256` binds these files and the upstream Cargo.lock containing
  the registry versions and archive checksums. The kernel's workspace
  dependencies declare Apache-2.0. Registry build and normal dependencies
  offer MIT or Apache-2.0 except for `foldhash` (Zlib), `libm` (MIT with
  additional upstream notices), and `unicode-ident` (MIT or Apache-2.0
  **and** Unicode-3.0). Preserve those additional license files, also
  locked here. Review Rust runtime and linked system library notices
  separately before considering any redistribution.
- [brepkit 4.12.21](https://github.com/andymai/brepkit/tree/cd8f9f2db6a000e8a4ba336116705cd81f6c5258)
  is AGPL-3.0-only and is not used in this trial. Earlier results on a
  different version are not evidence about this pin.
