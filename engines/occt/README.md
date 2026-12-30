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

These are shape and dimension checks, not proof of arbitrary STEP support,
hole location, complete reference continuity or print readiness. Both targets
use the same kernel family. Independent analytic controls matter even when
both agree. [#10](https://github.com/prism3d-app/prism3d-cad/issues/10) still
requires the public adapter, other modeling operations and qualification.

## Reproduction and limits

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
- CI replays the browser case every time and rebuilds the native lock for
  changes under `engines/occt`, workflow changes or missing base history.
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
