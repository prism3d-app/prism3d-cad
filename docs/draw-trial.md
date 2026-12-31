# Does the surface move while the brush is moving?

This standalone CAD experiment for [#139](https://github.com/prism3d-app/prism3d-cad/issues/139)
runs against an installed SDK tarball, not the application. It follows
[ARCH-0003](https://github.com/prism3d-app/prism3d-architecture/blob/main/docs/adr/0003-hybrid-cad.md):
the viewport draws temporary feedback, the SDK independently checks the
edit from source, and only the host can adopt a result. The experiment
adopts nothing and changes no public API, worker lifetime or saved format.

The [six-brush results](https://github.com/prism3d-app/prism3d-cad/pull/142#issuecomment-8251890884)
record raster accuracy, memory use and checked edit times for this fixture.

## Reproduce

With the [repository tools](../README.md#build-and-test) installed:

```sh
bun install --frozen-lockfile --ignore-scripts
for brush in draw grab inflate deflate smooth flatten; do
  bun run test:draw "$brush"
  bun run test:draw "$brush" whole
  bun run test:draw "$brush" whole mirror-x
done
bun run test:draw pocket
bun run test:draw deflate paired
bun run test:draw smooth paired
bun run test:draw startup
```

The [isolated run](../browser/dense.sh) requires Linux ARM64 Docker and
cgroup v2. It uses the locked Playwright image without network or swap
under the same 1 GiB limit as packed inspection. Inspect `peakBytes` and
`memory.events` even on failure. A browser crash without counters is not
proof of its cause. Do not run another dense suite concurrently.

Each command starts a separate browser and container. Omitting the brush
selects Draw. The default `detail` framing zooms in on the edited crest.
`whole` shows the entire miniature. Add `mirror-x` only to `whole`
to exercise the separate two-sided fixture described below.
`bun run test:draw --local smooth whole mirror-x`, for example, uses
installed Chromium without a container
and labels its output `isolated: false`. It cannot establish peak memory
or compliance with the limit. Both modes permit SwiftShader only for this
offline test and report the WebGL renderer. Software rendering is not a
measurement on a physical graphics device.

## Whole model with a magnified detail pane

`paired` shows the same edited mesh twice in one canvas: the entire
miniature at 12 pixels/mm on the left, and the fixed +X crest at 160
pixels/mm on the right. Unlike the two same-scale controls, **both**
panes receive the identical stroke sample. The close-up covers 1.6 mm ×
3 mm around the stroke midpoint without changing the radius, mask,
displacement, or final checked command. It is not an independently
editable viewport, a tracking lens, or a replacement for either control.
Mirroring and protected previews remain in their separate controls.

Both panes share the shader, vertex buffers, worker result, gesture
lifetime and pixel readback. The whole pane submits every face; the
detail pane gets a separate culled index buffer (`detailFaces`).
`uploadBytes` includes both index buffers. Resizing, losing the context,
or cancelling invalidates the entire canvas; clearing must restore both
panes to baseline. The fixture still starts a disposable worker for each
gesture. No viewport state goes into the checked rebuild.

The top-level run metrics describe the whole pane. `lens` reports the
same per-pane signals for the close-up, with the same clock and frame
completions. Compare them **within a run** to see what magnification
reveals without confusing it with frame timing. The trace checks each
pane against its own projected outline; both final panes are compared
against unfiltered renders of the same independently rebuilt mesh. The
ARM64 workflow covers paired Deflate and Smooth. The regular tests
still require their second occurrence to remain unchanged.

## What delays the first edited raster?

The `startup` probe compares two schedules for the same early Deflate
descriptor (sample four of the paired trace). It submits that descriptor
once as the input, without waiting 16 ms or counting a later one instead:

- **Blocking:** submit the neutral baseline and synchronously read its
  pixels, then submit the edited view.
- **Preview-first:** no neutral draw or readback on the critical path.
  Submit the edit first; after observing and retrieving that raster, give
  the browser a paint opportunity before drawing and reading the neutral
  raster. The neutral reference is safe to measure later because this
  fixture starts from an immutable, verified revision.

Both schedules use the same edited-draw fence and asynchronous pixel pack
readback. Poll a zero-timeout fence rather than waiting on the CPU. Read the
pack buffer only after its own fence signals. Only one 983,040-byte pack
buffer is needed at a time. Independently check the edited and restored
rasters against unfiltered renders of the checked early edit and the
original source. Cancel once with an edited readback pending and require a
fresh successful retry. The full brush and protection trials are unchanged.

Compare `submitMs` from synthetic input to edit draw submission,
`rasterMs` through first observation of the draw fence, and `downloadMs`
through edited pixel readback. `baselineCallMs` is the blocking baseline
read call, including queued rendering it waits on. No number measures
pointer-to-photon latency, and the polling interval limits resolution.
Compare the times within each A/B pair, not between unrelated trials.

- **Cold** includes a fresh display context, worker and GPU preparation.
- **Warm** starts the timer after drawing and reading the neutral source
  once on that same context. Report `preflightMs` separately. The probe
  doesn't warm the edited raster, keep a worker alive, or reuse resources
  from a previous gesture. “Cold” doesn't imply empty browser driver caches.

CI runs with software WebGL. To run the exact same probe on a machine with
a display and a physical GPU, record the device reported in its output:

```sh
CAD_REQUIRE_HARDWARE=1 bun run test:draw --local startup
```

This requires the full Chromium installation and its platform dependencies.
It opens headed Chromium without the software fallback flag and refuses
unknown or recognized software renderers. It does not measure compositor
presentation; measure presentation or use external capture before claiming
product latency.

## What the fixture does

1. Build the original 100,000-triangle [loft](../browser/dense-fixtures.ts)
   and [mask](../browser/dense-brush.ts). Retain undo bytes. Verify the
   entire current revision in a disposable inspection worker **before**
   starting any gesture. Report `inspectionMs` separately. This is a
   private fixture, with one immutable source, view and selection; there
   is no general API for submitting a purportedly verified surface.
2. For each gesture transfer one private mesh and mask copy to a fresh
   [preparation worker](../browser/draw-worker.ts). Repeat admission and
   check both digests. Return a scalar mask factor per vertex plus a
   [static vector](../browser/draw-basis.ts) only for modes requiring
   neighbourhood data. A vertex touching
   any unselected face is fixed. Create only the empty WebGL2 context
   while the worker runs. Terminate the worker, check the gesture is
   still current and verify every weight (including one half mask and
   one full mask) before uploading or drawing. These 100k cases refuse
   unknown or nonempty protection requirements. A mask cannot authorize
   a protected stroke.
3. Draw both panes in one WebGL2 canvas, sharing positions and weights.
   Outside `paired`, the panes share indices and only the left copy
   receives the temporary effect.
   The [fixed vertex shader](../browser/draw.vert.glsl) uses a 0.35 mm
   radius, unit strength, linear falloff and no topology
   changes. Each frame uses the nearest of 24 centres on the **original**
   mesh. No displaced coordinates return from the viewport.
   Cancel once with displacement visible, remove the canvas and retry
   three times with new invocations. Clear the effect after each trace.
4. Independently run the installed SDK's checked preview and fresh cold
   rebuild from the original source, mask and final command. Require
   exact patch agreement and verify all candidate and retained bytes.
   Render all 100,000 faces of the stored candidate with the effect
   disabled and no display filtering (`referenceFaces`). Compare its
   entire visible contour and surface colours with the last frame of every trace. The
   independent profile also checks all three stored coordinates on the
   selected meridians to 0.000001 mm and rejects remote changes. No
   display data enters the checked jobs.

## Surface lighting

The [fragment shader](../browser/draw.frag.glsl) computes a face normal
from the screen derivatives of the **displaced** position in design mm.
In this XZ view their cross product points towards the eye (−Y). The
same fixed upper-left light, ambient term and grazing highlight shade
both copies. This shows actual facets, not smoothed vertex normals, an
influence overlay or amplified motion. No new vertex buffers or per-frame
normal uploads are needed. Lighting never enters the brush calculation.

Read coverage from alpha (transparent background, opaque surface), not
brightness. Disable dithering. Check that the untouched copy retains
its outline and RGB values on every draw, and that clearing restores the
edited copy exactly. Compare the final edited copy against the independently
rebuilt mesh under the same shader: `maxLightError` is the largest absolute
8-bit RGB channel difference where both renders cover the pixel. Allow one
level for rounding. Check coverage separately using the contour tolerances
below. This tests agreement with the stored shape, not an independent
implementation of the lighting model.

## What differs by brush

Both unmirrored framings use the same region. Test one command at a time so
the checked result for one brush cannot stand in for any other.

| Brush | Motion before mask and falloff |
| --- | --- |
| Draw | 0.08 mm along design +X |
| Grab | Translate by (0.045, 0, 0.02) mm, including a vertical component |
| Inflate | 0.045 mm along the normalized sum of incident area vectors |
| Deflate | 0.016 mm opposite that same normal |
| Smooth | Offset to the mean of the unique neighbouring source vertices |
| Flatten | Project onto the nearest dab's plane, normal +X |

Unmirrored Flatten uses one common plane at X = 9.85 mm. Even if float rounding
changes which dab wins, the projection plane is unchanged. This is **not**
evidence for changing planes or general near-tie handling. The fixed
movements keep this meridian visible; if it folds, the test refuses
instead of comparing the wrong side of the miniature.

## Mirrored strokes

The original loft is asymmetric. Reflecting the original dabs across
X = 0 would miss the opposite surface by more than the brush radius.
For `whole mirror-x` only, translate the loft by −0.81 mm along X
**before** hashing and inspection. This centres the two crests near
ring 145 without making their neighbourhoods identical. The stroke
follows the placed +X crest; the Flatten planes are at X = ±9.04 mm.
The mask is bound to the placed source, not to the unshifted digest.

Select complete stars on the +X crest at rings 125–165, but only
133–157 on −X. The half mask at ring 145 and full mask at 146 stay
on +X. Selection and mask do not propagate by symmetry. Every checked
result must move exactly 25 −X vertices (`reflected`) in addition to
the original 34 +X vertices (32 for Flatten). Both edges must show
nonzero final displacement (`directPx`, `reflectedPx`), and the entire
final silhouette must match the unfiltered stored result exactly.

Every generated centre must have X greater than twice the radius.
The direct and reflected envelopes therefore cannot overlap, even
between centres. For a −X vertex, look up the nearest dab at its
reflected position. Reflect the X component of Draw, Grab and the
Flatten normal. Inflate, Deflate and Smooth instead use that vertex's
own normal or neighbour offset. The independent profile reflects dab
centres and computes both ordered neighbourhoods separately. When
the flatter −X crest recedes, its fixed neighbours can become the
visible boundary. Check their projected outline as well.

This trial refuses mirrored detail views and ambiguous paths. It does
not qualify overlapping influences or near-ties across the mirror
plane. The [checked stroke rules](sculpt.md) remain authoritative.

## Protected pocket control

`bun run test:draw --local pocket` exercises a separate, fixed Draw
gesture on the [24,128-face pocket fixture](packed-protection.md).
The original, current and rebuilt shells and gauge together cost
72,396 faces. A 100k source alone would exhaust the aggregate face
budget. This case does not expand that limit or enable protected edits
in the app.

The fixture host owns the original `figure/pin` plan, gauge, baseline
and 160 retained face IDs at generation one. Before **each** gesture it
checks the plan and gauge digests, lineage and bound stroke, including
selection and mask identity. `guardMs` is included in `preparationMs`.
The display worker still verifies the transferred byte views. Neither
the plan nor the gauge goes to WebGL.

For this model only, the seat, reserved opening, backing and gauge fit
inside the design-mm box from (−2.61, −3.2, −0.375) to (3.12, 3.2, 0.25).
Check those bounds against the retained records. Keep every selected
triangle clear after expanding by the 0.1 mm movement limit, 0.124 mm
minimum clearance and 0.0001 mm numerical guard. A moving vertex must
have its entire incident star selected. All intermediate dab centres
lie on the polyline through the 24 final centres. Check the entire band
before setup and each segment box before drawing, using the brush radius
instead of the movement limit. These conservative exclusions can refuse
near misses. They are not proof of clearance.

After cancellation and three measured traces, run a checked preview
and an independent protected rebuild from source. The 24 final dabs
are spaced farther apart than the 0.05 mm radius. Independently predict
the complete candidate bytes by raising only those 24 X coordinates
by 0.08 mm and rounding to float32. Require exact final contour agreement.
Before the successful retry, require refusals with no candidate for a
masked pocket contact, a mirror-only segment crossing with clear endpoints,
and a 0.126 mm clearance requirement against the 0.125 mm gap. The mirrored
crossing is a refusal control, not an enabled protected mirror preview.
`previewMs`, `refusalMs` and `rebuildMs` are separate from first feedback.

## Resource accounting

The source has 50,002 vertices and one draw slot per vertex. A gesture
transfers 2,000,040 bytes of mesh and mask data and returns 200,008 bytes
of weights. The shared position and weight buffers use 800,032 bytes.
Inflate, Deflate and Smooth return and upload another 600,024 bytes of
vectors once. The index buffer adds 12 bytes per submitted triangle
(`drawnFaces` per occurrence). `uploadBytes` counts the shared buffers once.

For this fixed orthographic view, prepare one display index list per
distinct camera per gesture. Keep every triangle touching a movable
vertex, including partial masks. For fixed triangles, discard only those
with all three corners beyond the **same** viewport side, allowing one
pixel of slack for float32 rounding. Triangles spanning the view survive
even when none of their corners are inside. Preserve source order,
winding and vertex IDs.
This needs at most 50,002 bytes of side flags and 1,200,000 bytes of index
scratch. It does not change the source, brush selection or checked jobs.
The `detail` view submits only part of the mesh. The `whole` trial
requires that the display submit all 100,000 faces per occurrence.

Updating the centre list takes 288 bytes per draw plus scalar
uniforms. The test keeps a baseline and alternates two RGBA readback
buffers (983,040 bytes each). It retains one final frame per trace until
comparison and reads the rebuilt reference once. These
are payload counts, not a bound on browser, driver or process memory.

## What counts as feedback

The [trace](../browser/draw-trial.ts) schedules 300 complete brush
descriptors at 4 ms spacing over exactly 1.2 seconds. It samples the
latest descriptor by elapsed time on each animation frame. A slow frame
cannot stretch the input stream. Skipped descriptors do not become a
backlog. These are synthetic inputs, not OS pointer events.

The test reads **colour pixels** after each draw. `changed` counts only
distinct displaced silhouettes completed before the end of motion.
`firstFeedbackMs` measures from the start of gesture setup on a verified
revision to readback of the first such silhouette. It includes
`preparationMs` (through trace time zero) and `firstMs` (from trace time
zero). Both first-change fields are null if nothing changed in time,
which fails the trial. Before this measurement, a second baseline draw
fell between the two timers, so old sums understate the full interval.

The top-level fields still describe the outline alone. Compare `shading`
and `combined` on the **same frames**. Both report `changed`,
`firstFeedbackMs` (including setup) and `longestGapMs`, with the same
gesture deadline and endpoint gaps. A shading update needs at least one
pixel on the edited copy that:

- was covered at baseline, on the preceding draw and now; and
- differs from **both** earlier readings by at least four 8-bit levels
  in green, the dominant channel of the teal material.

This excludes new coverage, clearing, repeated frames and small colour
fluctuations. `combined` counts a frame once if either test registers a
change. `finalLitPixels` counts pixels that meet the shading threshold
against baseline at release; require a nonzero count even if shading
alone missed the motion window. One changed pixel is a raster signal,
not evidence a person noticed it. Neither the four-level threshold nor
the proposed latency targets are perceptual acceptance criteria.

Preparation breakdown, in milliseconds:

- `basisMs`: worker creation through reply validation, termination and
  the fixture's weight check. Includes `copyMs` for the two private byte
  copies and `contextMs` for creating the empty context. `workerMs` is
  measured inside the worker from message receipt through admission,
  digest checks and coefficient calculation. It can overlap `contextMs`;
  do not add these fields to `basisMs`.
- `rendererMs`: shader setup, display index selection (`cullMs`), buffer
  uploads and draw configuration.
- `baselineMs`: sum of buffer and profile setup (`profileMs`), first
  unmodified draw submission (`drawMs`), synchronous pixel readback
  (`readbackMs`) and contour comparison (`contourMs`). These are elapsed
  times on the host, not GPU timers. Readback also waits for queued
  rendering, so it does not isolate transfer cost. Both occurrences must
  match. Reuse that contour for the first change comparison; still check
  the other occurrence on every frame and draw again to verify clearing.

`longestGapMs` measures gaps between distinct displaced silhouettes,
including silence at both ends. `longestFrameGapMs` measures the same
interval using every completed readback, even unchanged frames. A frame
completed after the last input counts toward neither. `maxAgeMs` starts
at the scheduled time of the displayed sample,
and `finalMs` measures completion after the final input. The test reports
`checkedMs`, plus the individual `preview` and `rebuild` timings. Inspect
`preview.sourceMs`, `rebuild.sourceMs` and `rebuild.recheckMs` to separate
the two source inspections and the final stored geometry inspection
from index creation, edit math, copies and transfers. Initial source
inspection and display are outside `checkedMs`. Synchronous pixel readback
can stall the GPU. This measures raster completion, not compositor
presentation, input-to-photon latency or application frame rate.

## What the two views can show

The orthographic XZ `detail` view is centred on the +X crest at 160
pixels/mm. The surface fills every row from the left border. The `whole`
view is centred at (0, 18) mm at 12 pixels/mm. The 36 mm miniature
occupies 432 rows with 24 blank rows at each end. Its left and right
outlines follow slots 50 and 0 on each 100-sided ring. Read both ends
of every occupied span, reject holes, and require the entire second
occurrence to stay fixed. Without mirroring the left outline of the
edited occurrence must also stay fixed.

An [independent profile](../browser/draw-profile.ts)
derives the six ordered neighbours of each crest vertex from the loft
layout, not the worker's face list. It uses the enclosing polygon's area
vector for the normal and averages the six positions for smoothing.
Compute the expected float32 position at each ring, interpolate the
displaced edge at every pixel row using its new Z coordinates, then
compare with the measured edge. `maxTraceErrorPx` covers every sampled
frame; `maxContourErrorPx`
compares the final contour to the cold result. Allow one pixel for raster
rounding during the trace. Require a nonzero `finalDisplacementPx` from
the baseline, and exact final agreement with the cold result in `whole`:
one pixel can be the entire visible change. `detail` retains its one-pixel
final tolerance. This is not a general error bound or responsiveness threshold.

At 12 pixels/mm, a 0.016 mm deflation moves a vertex at most 0.192 pixels.
Quick redraws cannot guarantee changes in the rounded silhouette. After
the timed work, `projectionControl` evaluates the independent profile at
every scheduled input before release, with no skipped samples or render
delay. Its `changed` and `longestGapMs` describe predicted pixel changes,
not observed latency or a strict bound on hardware rasterization. Compare
with the measured frame and silhouette gaps before attributing a pause
to rendering. If the outline is too small to judge, use the detail view;
do not increase the brush strength or count cursor motion as deformation.

Other views, selection changes, general occlusion, other protected plans,
multiple active viewports, stamps and topology changes are not qualified.
Live application work still needs its own approved design, authorization
and invalidation tests. Keep the [checked protected path](packed-protection.md)
independent of any visual effect.
