import { inspectionLimits, type PackedInspection, type Point } from "@prism3d/cad/analysis";
import { admitPackedSculpt, sculptLimits, type SculptJob, type StrokeRequest } from "@prism3d/cad/sculpt";
import { checkBytes, checked, input, retained, same } from "./dense-brush.ts";
import { dispatch } from "./dense.ts";
import { drawContext, height, renderer, scales, slots, width, type Camera, type Framing } from "./draw-render.ts";
import { needsVectors, type Basis, type Mode, type Tool } from "./draw-basis.ts";
import { brushes, crest, expectedWeight, flattenPlane, predictor, profile, radiusMm, shiftX, verifyProfile } from "./draw-profile.ts";

// One identity-mapped occurrence of the original loft. Its +X meridian
// is the visible right contour in the fixed XZ view. The nearest off-axis
// vertices are outside the brush. No general hit testing or protected edits.
const vertices = 50_002, faces = 100_000, samples = 300, intervalMs = 4;
const durationMs = samples * intervalMs;
const view = (bytes: Uint8Array) => new Float32Array(bytes.buffer, bytes.byteOffset + 8, vertices * 3);

function selection(bytes: Uint8Array, symmetry: Tool["symmetry"]) {
  const points = view(bytes);
  const indices = new Uint32Array(bytes.buffer, points.byteOffset + points.byteLength);
  const region = new Set(Array.from({ length: 41 }, (_, i) => crest(125 + i)));
  if (symmetry === "mirror-x") {
    for (let ring = 133; ring <= 157; ring++) region.add(crest(ring, 1));
  }
  const selected: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    if (indices.subarray(i, i + 3).some(id => region.has(id))) selected.push(i / 3);
  }
  return selected;
}

// Each synthetic input supplies a complete, fixed-size command. It changes
// the end of this path; coalescing frames never removes dabs from a command.
function pathAt(points: Float32Array, progress: number, { brush, symmetry }: Tool): Point[] {
  return Array.from({ length: slots }, (_, i) => {
    const ring = 132 + 26 * progress * (i / (slots - 1));
    const index = Math.floor(ring);
    const read = (axis: number) => {
      const a = points[3 * crest(index) + axis]!, b = points[3 * crest(index + 1) + axis]!;
      return a + (b - a) * (ring - index);
    };
    // All Flatten dabs lie on the same plane, so even an exact or near
    // tie cannot select a different projection along the normal.
    const x = brush.kind === "flatten" ? flattenPlane(symmetry) : read(0);
    // Leave a full extra radius of clearance between each dab and
    // the mirror plane. No float32 tie-breaking across the plane.
    if (symmetry === "mirror-x" && !(x > 2 * radiusMm)) throw Error("Ambiguous mirror path");
    return [x, 0, read(2)];
  });
}

export function command(job: SculptJob, tool: Tool): StrokeRequest {
  return { ordinal: 0, faces: selection(job.source.bytes, tool.symmetry), stroke: {
    ...tool, radiusMm,
    centresMm: pathAt(view(job.source.bytes), 1, tool), strength: 1, falloff: "linear", detail: null,
  } };
}

function eligible(job: SculptJob, tool: Tool, protection: readonly string[] | null) {
  if (!protection || protection.length || job.alternatives.length !== 1) return false;
  const admission = admitPackedSculpt(job, { ...sculptLimits, maxMoveMm: 0.1 });
  return admission.ok && admission.work.faces === faces && admission.work.vertices === vertices
    && same(job.alternatives[0], command(job, tool));
}

export async function inspectRevision(job: SculptJob) {
  const start = performance.now();
  const bytes = job.source.bytes.slice();
  const inspected = await dispatch<PackedInspection>(
    { bytes, digest: job.source.sha256, limits: inspectionLimits }, [bytes.buffer], false, 90_000,
  );
  if (inspected === "cancelled" || !inspected.result.ok || inspected.result.report.volumeMm3 === null) {
    throw Error("Unverified Draw revision");
  }
  return performance.now() - start;
}

function validBasis({ weights, vectors }: Basis, mode: Mode, count: number) {
  if (!(weights instanceof Float32Array) || weights.length !== count) return false;
  if (!needsVectors(mode)) return vectors === null;
  return vectors instanceof Float32Array && vectors.length === 3 * count && vectors.every(Number.isFinite);
}

async function prepare(job: SculptJob, { brush, symmetry }: Tool, canvas: HTMLCanvasElement) {
  const worker = new Worker("/draw-worker.js", { type: "module" });
  let timer: number | undefined;
  try {
    const copying = performance.now();
    const source = { ...job.source, bytes: job.source.bytes.slice() };
    const mask = { ...job.mask, bytes: job.mask.bytes.slice() };
    const copyMs = performance.now() - copying;
    const reply = new Promise<Basis & { workerMs: number }>((resolve, reject) => {
      timer = window.setTimeout(() => reject(Error("Draw preparation timeout")), 90_000);
      worker.onerror = event => reject(Error(event.message));
      worker.onmessage = ({ data }) => {
        if (data.invocation !== job.invocation || data.mode !== brush.kind
          || data.symmetry !== symmetry || !validBasis(data, brush.kind, job.mask.bytes.length / 4)) {
          return reject(Error("Invalid display preparation"));
        }
        resolve(data);
      };
    });
    worker.postMessage({ ...job, source, mask }, [source.bytes.buffer, mask.bytes.buffer]);
    // Only the empty context can overlap the worker. No uploads or
    // drawing until the worker is gone and the gesture is still current.
    const creating = performance.now();
    const gl = drawContext(canvas);
    const contextMs = performance.now() - creating;
    return { basis: await reply, gl, copyMs, contextMs };
  } finally {
    window.clearTimeout(timer);
    worker.terminate();
  }
}

function checkSpan(framing: Framing, left: number, end: number) {
  if (end === width) throw Error("Clipped silhouette");
  if (framing === "detail" && (!end || left)) throw Error("Missing detail silhouette");
  if (framing === "whole" && end && !left) throw Error("Clipped whole silhouette");
}

// One contiguous span per occupied row. Store exclusive right ends in
// the first half and left ends in the second. Empty margins are [0, 0].
export function contour(pixels: Uint8Array, side: 0 | 1, framing: Framing) {
  const edge = new Int32Array(2 * height);
  for (let row = 0; row < height; row++) {
    const start = 4 * width * (row * 2 + side);
    let left = 0, end = 0;
    for (let x = 0; x < width; x++) {
      if (!pixels[start + 4 * x + 3]) continue;
      if (!end) left = x;
      else if (x !== end) throw Error("Gap in silhouette");
      end = x + 1;
    }
    checkSpan(framing, left, end);
    edge[row] = end;
    edge[height + row] = left;
  }
  return edge;
}

export function difference(a: Int32Array, b: Int32Array) {
  let maximum = 0;
  for (let i = 0; i < a.length; i++) maximum = Math.max(maximum, Math.abs(a[i]! - b[i]!));
  return maximum;
}

// Coverage is checked independently by contour. Compare all three colour
// channels where both surfaces are present, within one viewport only.
export function maxLightError(a: Uint8Array, b: Uint8Array, side: 0 | 1) {
  let maximum = 0;
  for (let start = side * 4 * width; start < a.length; start += 8 * width) {
    for (let i = start; i < start + 4 * width; i += 4) {
      if (!a[i + 3] || !b[i + 3]) continue;
      maximum = Math.max(maximum, Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!),
        Math.abs(a[i + 2]! - b[i + 2]!));
    }
  }
  return maximum;
}

// Time changes in the dominant green channel on the edited (left) copy.
// Ignore newly covered pixels, small fluctuations and returns to baseline.
export function lightChanges(base: Uint8Array, previous: Uint8Array, current: Uint8Array) {
  let count = 0;
  for (let start = 0; start < current.length; start += 8 * width) {
    for (let i = start; i < start + 4 * width; i += 4) {
      if (!base[i + 3] || !previous[i + 3] || !current[i + 3]) continue;
      const value = current[i + 1]!;
      if (Math.abs(value - base[i + 1]!) >= 4 && Math.abs(value - previous[i + 1]!) >= 4) count++;
    }
  }
  return count;
}

// Each offline fixture owns its fixed selection, path and independent
// silhouette prediction. No interface plans or gauges go to the renderer.
export interface Trace {
  camera: Camera;
  tool: Tool;
  radiusMm: number;
  guard?(job: SculptJob): Promise<void>;
  path(progress: number): Point[];
  predict(): (path: Point[]) => Int32Array;
  verifyBasis(weights: Float32Array): void;
}

function observe(draw: ReturnType<typeof renderer>, trace: Trace) {
  const { camera, tool, radiusMm } = trace;
  const start = performance.now();
  const base = new Uint8Array(width * 2 * height * 4);
  let previous = new Uint8Array(base.length), pixels = new Uint8Array(base.length);
  const path = new Float32Array(slots * 3);
  const predict = trace.predict();
  const ready = performance.now();
  draw.draw(path, radiusMm, 0);
  const submitted = performance.now();
  draw.capture(base);
  const read = performance.now();
  const reference = contour(base, 0, camera.framing);
  previous.set(base);
  if (difference(reference, contour(base, 1, camera.framing))) throw Error("Different baseline occurrences");
  if (difference(reference, predict([])) > 1) throw Error("Unexpected baseline silhouette");
  const compared = performance.now();
  const timing = {
    baselineMs: compared - start, profileMs: ready - start, drawMs: submitted - ready,
    readbackMs: read - submitted, contourMs: compared - read,
  };
  function capture(sample: number) {
    const centres = sample ? trace.path(sample / samples) : [];
    if (sample) path.set(centres.flat());
    draw.draw(path, radiusMm, sample ? 1 : 0);
    draw.capture(pixels);
    const captured = performance.now();
    const other = contour(pixels, 1, camera.framing);
    if (difference(reference, other) || maxLightError(base, pixels, 1)) throw Error("Changed shared occurrence");
    const edge = contour(pixels, 0, camera.framing);
    if (tool.symmetry === "none" && difference(reference.subarray(height), edge.subarray(height))) {
      throw Error("Changed opposite edge");
    }
    const error = difference(edge, predict(centres));
    const lit = lightChanges(base, previous, pixels);
    // Alternate readbacks so clearing does not overwrite the final frame.
    [previous, pixels] = [pixels, previous];
    return { edge, captured, displacement: difference(reference, edge), error, pixels: previous, lit };
  }
  function clear() {
    const frame = capture(0);
    if (frame.displacement || maxLightError(base, frame.pixels, 0)) throw Error("Stale Draw effect");
  }
  return { capture, clear, baseline: reference, base, timing };
}

type Observation = ReturnType<typeof observe>;

function longestGap(updates: number[]) {
  const gaps = [...updates, durationMs].map((t, i) => t - (updates[i - 1] ?? 0));
  return Math.max(...gaps);
}

// Untimed control: even with an instantaneous draw at every input,
// several successive descriptors can project to exactly the same pixels.
export function projectionControl(points: Float32Array, camera: Camera, tool: Tool) {
  const predict = predictor(points, tool, camera);
  const baseline = predict([]);
  let previous = baseline;
  const updates: number[] = [];
  for (let sample = 1; sample < samples; sample++) {
    const edge = predict(pathAt(points, sample / samples, tool));
    if (difference(edge, baseline) && difference(edge, previous)) updates.push(sample * intervalMs);
    previous = edge;
  }
  return { changed: updates.length, longestGapMs: longestGap(updates) };
}

type Frame = { timeMs: number; ageMs: number; outline: boolean; shaded: boolean };

export function responses(frames: Frame[], preparationMs: number) {
  const time = (frame: Frame) => frame.timeMs;
  const updates = frames.filter(frame => frame.outline);
  function feedback(events: Frame[]) {
    return { changed: events.length, longestGapMs: longestGap(events.map(time)),
      firstFeedbackMs: events.length ? preparationMs + events[0]!.timeMs : null };
  }
  return {
    ...feedback(updates), durationMs, firstMs: updates[0]?.timeMs ?? null,
    longestFrameGapMs: longestGap(frames.map(time)),
    maxAgeMs: updates.length ? Math.max(...updates.map(frame => frame.ageMs)) : null,
    shading: feedback(frames.filter(frame => frame.shaded)),
    combined: feedback(frames.filter(frame => frame.outline || frame.shaded)),
  };
}

async function motion({ capture, clear, baseline, base }: Observation, current: () => boolean, gestureStart: number) {
  let submitted = 0, draws = 0, maxTraceErrorPx = 0;
  let previous = baseline;
  const frames: Frame[] = [];
  let pixels = base;
  // Fixed wall-clock trace. In particular, a blocked compositor/readback
  // cannot stretch a 1.2 s gesture by starving a setInterval input source.
  const start = performance.now();
  try {
    while (submitted < samples) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!current()) throw Error("Expired Draw gesture");
      const latest = Math.min(samples, Math.floor((performance.now() - start) / intervalMs));
      if (latest <= submitted) continue;
      submitted = latest;
      draws++;
      const frame = capture(submitted);
      const { edge, captured, displacement, error, lit } = frame;
      pixels = frame.pixels;
      maxTraceErrorPx = Math.max(maxTraceErrorPx, error);
      const outline = displacement > 0 && difference(previous, edge) > 0;
      previous = edge;
      // Keep the final raster for cold comparison, never as motion feedback.
      const timeMs = captured - start;
      if (timeMs < durationMs) frames.push({ timeMs, ageMs: timeMs - submitted * intervalMs, outline, shaded: lit > 0 });
    }
    const finalMs = performance.now() - start - durationMs;
    const preparationMs = start - gestureStart;
    return { samples, maxTraceErrorPx, superseded: samples - draws, finalMs, edge: previous, pixels,
      preparationMs, finalLitPixels: lightChanges(base, base, pixels),
      ...responses(frames, preparationMs) };
  } finally {
    clear();
  }
}

function canvasForTrial() {
  const canvas = document.createElement("canvas");
  document.body.replaceChildren(canvas);
  return canvas;
}

function gesture(canvas: HTMLCanvasElement) {
  const controller = new AbortController();
  const cancel = () => {
    canvas.remove();
    controller.abort();
  };
  const options = { signal: controller.signal };
  canvas.addEventListener("webglcontextlost", cancel, options);
  window.addEventListener("resize", cancel, options);
  window.addEventListener("pagehide", cancel, options);
  document.addEventListener("visibilitychange", cancel, options);
  return { cancel, current: () => !controller.signal.aborted && canvas.isConnected && document.visibilityState === "visible" };
}

function verifyBasis(weights: Float32Array, symmetry: Tool["symmetry"]) {
  // Only the selected interior chains may move. Adjacent vertices on
  // partially selected triangles must stay fixed even with a zero mask.
  for (let id = 0; id < weights.length; id++) {
    const ring = Math.floor((id - 2) / 100), slot = (id - 2) % 100;
    const expected = slot === 0 ? expectedWeight(ring, 0)
      : slot === 50 && symmetry === "mirror-x" ? expectedWeight(ring, 1) : 0;
    if (weights[id] !== expected) throw Error("Wrong mask or boundary");
  }
}

function cancelDisplay(observation: Observation, scope: ReturnType<typeof gesture>, canvas: HTMLCanvasElement) {
  const frame = observation.capture(samples / 2);
  if (frame.error > 1) throw Error("Wrong pre-cancel silhouette");
  if (!frame.displacement) throw Error("Missing pre-cancel deformation");
  scope.cancel();
  if (scope.current() || canvas.isConnected) throw Error("Stale drawing");
  return null;
}

async function display(job: SculptJob, trace: Trace, cancel = false) {
  const { camera, tool } = trace;
  const start = performance.now();
  const canvas = canvasForTrial(), scope = gesture(canvas);
  try {
    const guarding = performance.now();
    if (trace.guard) await trace.guard(job);
    const guardMs = performance.now() - guarding;
    if (!scope.current()) throw Error("Stale gesture");
    console.info("Preparing brush basis", tool.brush.kind);
    const preparing = performance.now();
    const { basis, gl, copyMs, contextMs } = await prepare(job, tool, canvas);
    if (!scope.current()) throw Error("Stale gesture");
    trace.verifyBasis(basis.weights);
    const rendering = performance.now();
    const draw = renderer(gl, job.source.bytes, basis, camera, tool, "display");
    try {
      const observing = performance.now();
      const observation = observe(draw, trace);
      if (cancel) return cancelDisplay(observation, scope, canvas);
      console.info("Rendering brush trace", tool.brush.kind);
      const result = await motion(observation, scope.current, start);
      const directPx = difference(observation.baseline.subarray(0, height), result.edge.subarray(0, height));
      const reflectedPx = difference(observation.baseline.subarray(height), result.edge.subarray(height));
      return { ...result, device: draw.device, uploadBytes: draw.uploadBytes,
        directPx, reflectedPx, finalDisplacementPx: Math.max(directPx, reflectedPx),
        drawnFaces: draw.drawnFaces, cullMs: draw.cullMs,
        guardMs, copyMs, contextMs, workerMs: basis.workerMs, basisMs: rendering - preparing,
        rendererMs: observing - rendering, ...observation.timing };
    } finally {
      draw.release();
    }
  } finally {
    scope.cancel();
  }
}

export async function gestures(job: SculptJob, trace: Trace, invocation: string) {
  const cancelled = await display({ ...job, invocation: `${invocation}/cancel` }, trace, true);
  if (cancelled !== null) throw Error("Failed cancellation");
  const trials = [];
  for (let i = 0; i < 3; i++) {
    const visual = await display({ ...job, invocation: `${invocation}/display/${i}` }, trace);
    if (!visual) throw Error("Missing Draw trial");
    trials.push(visual);
  }
  return trials;
}

async function reference(job: SculptJob, trace: Trace) {
  const { tool } = trace;
  const start = performance.now();
  console.info("Checking independent preview");
  const preview = await checked({ ...job, invocation: "checked-preview" });
  console.info("Rebuilding from source");
  const cold = await checked({ ...job, invocation: "checked-cold", mode: "rebuild" });
  if (!same(preview.patches, cold.patches) || !cold.candidate) throw Error("Cold disagreement");
  const sha256 = await checkBytes(job, cold);
  const checkedMs = performance.now() - start;
  const points = view(job.source.bytes);
  const moved = cold.patches[0]!.positions.map(p => p.vertex);
  verifyProfile(profile(points, tool), pathAt(points, 1, tool), view(cold.candidate.bytes), moved);
  const reflected = moved.filter(id => points[3 * id]! < 0).length;
  return { raster: renderReference(cold.candidate.bytes, trace), sha256, checkedMs, moved: moved.length, reflected,
    preview: preview.evidence, rebuild: cold.evidence };
}

export function renderReference(bytes: Uint8Array, { camera, tool, radiusMm }: Trace) {
  const canvas = canvasForTrial();
  const count = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
  const draw = renderer(drawContext(canvas), bytes,
    { weights: new Float32Array(count), vectors: null }, camera, tool, "reference");
  try {
    const pixels = new Uint8Array(width * 2 * height * 4);
    draw.draw(new Float32Array(slots * 3), radiusMm, 0);
    draw.capture(pixels);
    return { edge: contour(pixels, 0, camera.framing), pixels, referenceFaces: draw.drawnFaces };
  } finally {
    draw.release();
    canvas.remove();
  }
}

export function compareTrials(trials: Awaited<ReturnType<typeof gestures>>, checked: ReturnType<typeof renderReference>) {
  return trials.map(({ edge, pixels, ...trial }) => ({
    ...trial, maxContourErrorPx: difference(edge, checked.edge), maxLightError: maxLightError(pixels, checked.pixels, 0),
  }));
}

function fixture(source: SculptJob, tool: Tool) {
  const job = { ...source, invocation: `${tool.brush.kind}/display`, alternatives: [command(source, tool)] };
  if (!eligible(job, tool, []) || eligible(job, tool, null) || eligible(job, tool, ["protected"])) {
    throw Error("Unexpected protection admission");
  }
  const wrong = tool.brush.kind === "draw" ? brushes.grab : brushes.draw;
  if (eligible(source, tool, []) || eligible(job, { ...tool, brush: wrong }, [])) throw Error("Unexpected brush admission");
  return job;
}

function trialTool(mode: Mode, framing: Framing, symmetry: Tool["symmetry"]): Tool {
  if (!Object.hasOwn(brushes, mode)) throw Error("Unknown brush");
  if (!Object.hasOwn(scales, framing)) throw Error("Unknown framing");
  if (symmetry !== "none" && (symmetry !== "mirror-x" || framing !== "whole")) throw Error("Unsupported mirror view");
  return { brush: brushes[mode], symmetry };
}

export async function exercise(mode: Mode, framing: Framing = "detail", symmetry: Tool["symmetry"] = "none") {
  const tool = trialTool(mode, framing, symmetry);
  const source = await input(500, shiftX(symmetry));
  const undo = retained(source);
  const job = fixture(source, tool);
  const points = view(source.source.bytes);
  const camera: Camera = { framing, focus: framing === "whole"
    ? [0, 18] : [points[3 * crest(145)]!, points[3 * crest(145) + 2]!] };
  const inspectionMs = await inspectRevision(job);
  const trace: Trace = {
    camera, tool, radiusMm, path: progress => pathAt(points, progress, tool),
    predict: () => predictor(points, tool, camera), verifyBasis: weights => verifyBasis(weights, symmetry),
  };
  const trials = await gestures(job, trace, `${mode}/${framing}/${symmetry}`);
  const { raster, ...cold } = await reference(job, trace);
  const runs = compareTrials(trials, raster);
  return { mode, symmetry, inspectionMs, runs, referenceFaces: raster.referenceFaces,
    ...cold, ...await undo(), faces, framing, pixelsPerMm: scales[framing],
    projectionControl: projectionControl(points, camera, tool) };
}
