# PlaneGCS rectangle build probe

From the repository root with [Bun and Node](../../README.md#build-and-test),
`curl` and Docker supporting Linux ARM64:

```sh
bun install --frozen-lockfile --ignore-scripts
bun test engines/planegcs
bun run test:planegcs
```

This is a **fixed build probe** for [#11](https://github.com/prism3d-app/prism3d-cad/issues/11).
It reads no user geometry. There is no SDK operation, extension, loader or
grant. A passing comparison does not qualify a solver, measure peak resource
use or demonstrate editing, dragging, conflicts, cancellation or recovery.

## What should happen?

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

- [build.sh](build.sh) downloads the three pinned inputs. The compiler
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
- [artifacts.sha256](artifacts.sha256) locks both binaries before native
  execution and the native result before staging. Only `native.bin` and
  `probe.wasm` go to ignored `target/planegcs/`. `sh engines/planegcs/browser.sh`
  rechecks those bytes and runs offline Chromium in the pinned image. The
  module has 32 MiB fixed linear memory, not a process memory guarantee.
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
