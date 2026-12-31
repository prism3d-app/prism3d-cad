# Does the surface move while the brush is moving?

This is the first [ARCH-0005 experiment](https://github.com/prism3d-app/prism3d-architecture/pull/26)
for [#139](https://github.com/prism3d-app/prism3d-cad/issues/139). It runs
against an installed SDK tarball, not the application. Nothing is adopted.
No SDK export, persistent geometry worker, extension or saved format changes.

## Reproduce

With the [repository tools](../README.md#build-and-test) installed:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run test:draw
```

The [isolated run](../browser/dense.sh) requires Linux ARM64 Docker and
cgroup v2. It uses the locked Playwright image without network or swap
under the same 1 GiB limit as packed inspection. Inspect `peakBytes` and
`memory.events` even on failure. A browser crash without counters is not
proof of its cause. Do not run another dense suite concurrently.

`bun run test:draw --local` uses installed Chromium without a container
and labels its output `isolated: false`. It cannot establish peak memory
or compliance with the limit. Both modes permit SwiftShader only for this
offline test and report the WebGL renderer. Software rendering is not a
measurement on a physical graphics device.

## What the fixture does

1. Build the original 100,000-triangle [loft](../browser/dense-fixtures.ts)
   and [mask](../browser/dense-brush.ts). Retain undo bytes. Verify the
   entire current revision in a disposable inspection worker **before**
   starting any gesture. Report `inspectionMs` separately. This is a
   private fixture, with one immutable source, view and selection; there
   is no general API for submitting a purportedly verified surface.
2. For each gesture transfer one private mesh and mask copy to a fresh
   [preparation worker](../browser/draw-worker.ts). Repeat admission and
   check both digests. Return only one scalar per vertex. A vertex touching
   any unselected face is fixed. Verify every weight, including one half
   mask and one full mask, against the known selection. Terminate the
   worker before drawing. Unknown or nonempty protection requirements
   refuse the experiment; a mask cannot authorize a protected stroke.
3. Draw two copies in one WebGL2 canvas using the same position, weight
   and index buffers. Only the left copy receives the temporary effect.
   The [fixed vertex shader](../browser/draw.vert.glsl) uses design +X,
   0.08 mm height, 0.35 mm radius, linear falloff, no mirroring and no
   topology changes. Each frame uses the nearest of 24 centres on the
   **original** mesh. No displaced coordinates return from the viewport.
   Cancel once with displacement visible, remove the canvas and retry
   three times with new invocations. Clear the effect after each trace.
4. Independently run the installed SDK's checked preview and fresh cold
   rebuild from the original source, mask and final command. Require
   exact patch agreement and verify all candidate and retained bytes.
   Render the stored candidate with the effect disabled. Compare its
   entire visible contour with the last frame of every trace. No display
   data enters the checked jobs.

The source has 50,002 vertices and one draw slot per vertex. A gesture
transfers 2,000,040 bytes of mesh and mask data and returns 200,008 bytes
of weights. The three GPU buffers total 2,000,032 bytes, shared by both
copies. Updating the centre list takes 288 bytes per draw plus scalar
uniforms. The test also reuses a 983,040-byte RGBA readback buffer. These
are payload counts, not a bound on browser, driver or process memory.

## What counts as feedback

The [trace](../browser/draw-trial.ts) schedules 300 complete brush
descriptors at 4 ms spacing over exactly 1.2 seconds. It samples the
latest descriptor by elapsed time on each animation frame. A slow frame
cannot stretch the input stream. Skipped descriptors do not become a
backlog. These are synthetic inputs, not OS pointer events.

The test reads **colour pixels** after each draw. `changed` counts only
distinct displaced silhouettes completed before the end of motion.
`firstMs` starts at trace time zero, after `preparationMs` (worker,
transfer, setup and baseline raster). `longestGapMs` includes silence at
both ends, `maxAgeMs` starts at the scheduled time of the displayed sample,
and `finalMs` measures completion after the final input. The test reports
`checkedMs` and its cold `rebuildMs` separately. Synchronous pixel readback
can stall the GPU. This measures raster completion, not compositor
presentation, input-to-photon latency or application frame rate.

The orthographic XZ view is zoomed to the +X silhouette at 160 pixels/mm.
Each row intersects that outline once. The selected meridian is outermost
at every ring and moves only outward. This allows an independent check:
compute the expected float32 X at each ring from the stroke, interpolate
the connecting edge at every pixel row, then compare with the measured
edge. `maxTraceErrorPx` covers every sampled frame; `maxContourErrorPx`
compares the final contour to the cold result. Allow one pixel for raster
rounding and **zero** change in the other occurrence. This fixture-level
test is not a general error bound or a responsiveness threshold.

Other views, selection changes, occlusion, protected plans, mirror ties,
multiple active viewports and the other brush modes are not qualified.
Live application work still needs its own approved design, authorization
and invalidation tests. Keep the [checked protected path](packed-protection.md)
independent of any visual effect.
