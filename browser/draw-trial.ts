import { inspectionLimits, type PackedInspection, type Point } from "@prism3d/cad/analysis";
import { admitPackedSculpt, sculptLimits, type SculptJob, type StrokeRequest } from "@prism3d/cad/sculpt";
import { checkBytes, checked, input, retained, same } from "./dense-brush.ts";
import { dispatch } from "./dense.ts";
import { drawContext, height, renderer, scales, slots, width, type Camera, type Framing } from "./draw-render.ts";
import { needsVectors, type Basis, type Mode } from "./draw-basis.ts";
import { brushes, crest, flattenPlane, predictor, profile, radiusMm, verifyProfile } from "./draw-profile.ts";

// One identity-mapped occurrence of the original loft. Its +X meridian
// is the visible right contour in the fixed XZ view. The nearest off-axis
// vertices are outside the brush. No general hit testing or protected edits.
const vertices = 50_002, faces = 100_000, samples = 300, intervalMs = 4;
const durationMs = samples * intervalMs;
const view = (bytes: Uint8Array) => new Float32Array(bytes.buffer, bytes.byteOffset + 8, vertices * 3);

function selection(bytes: Uint8Array) {
  const points = view(bytes);
  const indices = new Uint32Array(bytes.buffer, points.byteOffset + points.byteLength);
  const region = new Set(Array.from({ length: 41 }, (_, i) => crest(125 + i)));
  const selected: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    if (indices.subarray(i, i + 3).some(id => region.has(id))) selected.push(i / 3);
  }
  return selected;
}

// Each synthetic input supplies a complete, fixed-size command. It changes
// the end of this path; coalescing frames never removes dabs from a command.
function pathAt(points: Float32Array, sample: number, mode: Mode): Point[] {
  return Array.from({ length: slots }, (_, i) => {
    const ring = 132 + 26 * (sample / samples) * (i / (slots - 1));
    const index = Math.floor(ring);
    const read = (axis: number) => {
      const a = points[3 * crest(index) + axis]!, b = points[3 * crest(index + 1) + axis]!;
      return a + (b - a) * (ring - index);
    };
    // All Flatten dabs lie on the same plane, so even an exact or near
    // tie cannot select a different projection along the normal.
    return [mode === "flatten" ? flattenPlane : read(0), 0, read(2)];
  });
}

function command(job: SculptJob, mode: Mode): StrokeRequest {
  return { ordinal: 0, faces: selection(job.source.bytes), stroke: {
    brush: brushes[mode], radiusMm,
    centresMm: pathAt(view(job.source.bytes), samples, mode), symmetry: "none", strength: 1, falloff: "linear", detail: null,
  } };
}

function eligible(job: SculptJob, mode: Mode, protection: readonly string[] | null) {
  if (!protection || protection.length || job.alternatives.length !== 1) return false;
  const admission = admitPackedSculpt(job, { ...sculptLimits, maxMoveMm: 0.1 });
  return admission.ok && admission.work.faces === faces && admission.work.vertices === vertices
    && same(job.alternatives[0], command(job, mode));
}

async function inspectRevision(job: SculptJob) {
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

function validBasis({ weights, vectors }: Basis, mode: Mode) {
  if (!(weights instanceof Float32Array) || weights.length !== vertices) return false;
  if (!needsVectors(mode)) return vectors === null;
  return vectors instanceof Float32Array && vectors.length === 3 * vertices && vectors.every(Number.isFinite);
}

async function prepare(job: SculptJob, mode: Mode, canvas: HTMLCanvasElement) {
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
        if (data.invocation !== job.invocation || data.mode !== mode || !validBasis(data, mode)) {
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
      if (pixels[start + 4 * x + 1]! < 128) continue;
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

function difference(a: Int32Array, b: Int32Array) {
  let maximum = 0;
  for (let i = 0; i < a.length; i++) maximum = Math.max(maximum, Math.abs(a[i]! - b[i]!));
  return maximum;
}

function observe(draw: ReturnType<typeof renderer>, points: Float32Array, camera: Camera, mode: Mode) {
  const start = performance.now();
  const pixels = new Uint8Array(width * 2 * height * 4);
  const path = new Float32Array(slots * 3);
  const predict = predictor(points, brushes[mode], camera);
  const ready = performance.now();
  draw.draw(path, radiusMm, 0);
  const submitted = performance.now();
  draw.capture(pixels);
  const read = performance.now();
  const reference = contour(pixels, 1, camera.framing);
  if (difference(reference, contour(pixels, 0, camera.framing))) throw Error("Different baseline occurrences");
  if (difference(reference, predict([])) > 1) throw Error("Unexpected baseline silhouette");
  const compared = performance.now();
  const timing = {
    baselineMs: compared - start, profileMs: ready - start, drawMs: submitted - ready,
    readbackMs: read - submitted, contourMs: compared - read,
  };
  function capture(sample: number) {
    const centres = sample ? pathAt(points, sample, mode) : [];
    if (sample) path.set(centres.flat());
    draw.draw(path, radiusMm, sample ? 1 : 0);
    draw.capture(pixels);
    const captured = performance.now();
    if (difference(reference, contour(pixels, 1, camera.framing))) throw Error("Changed shared occurrence");
    const edge = contour(pixels, 0, camera.framing);
    if (difference(reference.subarray(height), edge.subarray(height))) throw Error("Changed opposite edge");
    const error = difference(edge, predict(centres));
    return { edge, captured, displacement: difference(reference, edge), error };
  }
  return { capture, baseline: reference, timing };
}

type Observation = ReturnType<typeof observe>;

function longestGap(updates: number[]) {
  const gaps = [...updates, durationMs].map((t, i) => t - (updates[i - 1] ?? 0));
  return Math.max(...gaps);
}

// Untimed control: even with an instantaneous draw at every input,
// several successive descriptors can project to exactly the same pixels.
export function projectionControl(points: Float32Array, camera: Camera, mode: Mode) {
  const predict = predictor(points, brushes[mode], camera);
  const baseline = predict([]);
  let previous = baseline;
  const updates: number[] = [];
  for (let sample = 1; sample < samples; sample++) {
    const edge = predict(pathAt(points, sample, mode));
    if (difference(edge, baseline) && difference(edge, previous)) updates.push(sample * intervalMs);
    previous = edge;
  }
  return { changed: updates.length, longestGapMs: longestGap(updates) };
}

export function responses(frames: number[], updates: number[], ages: number[]) {
  return {
    durationMs, changed: updates.length, firstMs: updates[0] ?? null,
    longestFrameGapMs: longestGap(frames), longestGapMs: longestGap(updates),
    maxAgeMs: ages.length ? Math.max(...ages) : null,
  };
}

async function motion({ capture, baseline }: Observation, current: () => boolean, gestureStart: number) {
  let submitted = 0, draws = 0, maxTraceErrorPx = 0;
  let firstFeedbackMs: number | null = null;
  let previous = baseline;
  const frames: number[] = [], updates: number[] = [], ages: number[] = [];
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
      const { edge, captured, displacement, error } = capture(submitted);
      maxTraceErrorPx = Math.max(maxTraceErrorPx, error);
      const changed = displacement && difference(previous, edge);
      previous = edge;
      // Keep the final contour for cold comparison, never as motion feedback.
      if (captured >= start + durationMs) continue;
      frames.push(captured - start);
      if (changed) {
        firstFeedbackMs ??= captured - gestureStart;
        updates.push(captured - start);
        ages.push(captured - start - submitted * intervalMs);
      }
    }
    const finalMs = performance.now() - start - durationMs;
    return { samples, maxTraceErrorPx, superseded: samples - draws, finalMs, edge: previous,
      preparationMs: start - gestureStart, firstFeedbackMs,
      ...responses(frames, updates, ages) };
  } finally {
    if (capture(0).displacement) throw Error("Stale Draw effect");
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

function verifyBasis(weights: Float32Array) {
  // Only the interior chain of vertices may move. Adjacent vertices on
  // partially selected triangles must stay fixed even with a zero mask.
  for (let id = 0; id < weights.length; id++) {
    const interior = id >= crest(125) && id <= crest(165) && (id - 2) % 100 === 0;
    const weight = id === crest(145) ? 0.5 : 1;
    if (weights[id] !== (interior && id !== crest(146) ? weight : 0)) throw Error("Wrong mask or boundary");
  }
}

async function display(job: SculptJob, camera: Camera, mode: Mode, cancel = false) {
  const start = performance.now();
  const canvas = canvasForTrial(), scope = gesture(canvas);
  try {
    console.info("Preparing brush basis", mode);
    const preparing = performance.now();
    const { basis, gl, copyMs, contextMs } = await prepare(job, mode, canvas);
    if (!scope.current()) throw Error("Stale gesture");
    verifyBasis(basis.weights);
    const rendering = performance.now();
    const draw = renderer(gl, job.source.bytes, basis, camera, brushes[mode], "display");
    try {
      const observing = performance.now();
      const observation = observe(draw, view(job.source.bytes), camera, mode);
      if (cancel) {
        const frame = observation.capture(samples / 2);
        if (frame.error > 1) throw Error("Wrong pre-cancel silhouette");
        if (!frame.displacement) throw Error("Missing pre-cancel deformation");
        scope.cancel();
        if (scope.current() || canvas.isConnected) throw Error("Stale drawing");
        return null;
      }
      console.info("Rendering brush trace", mode);
      const result = await motion(observation, scope.current, start);
      return { ...result, device: draw.device, uploadBytes: draw.uploadBytes,
        finalDisplacementPx: difference(observation.baseline, result.edge),
        drawnFaces: draw.drawnFaces, cullMs: draw.cullMs,
        copyMs, contextMs, workerMs: basis.workerMs, basisMs: rendering - preparing,
        rendererMs: observing - rendering, ...observation.timing };
    } finally {
      draw.release();
    }
  } finally {
    scope.cancel();
  }
}

async function reference(job: SculptJob, camera: Camera, mode: Mode) {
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
  verifyProfile(profile(points, brushes[mode]), pathAt(points, samples, mode), view(cold.candidate.bytes), moved);
  const canvas = canvasForTrial();
  const draw = renderer(drawContext(canvas), cold.candidate.bytes,
    { weights: new Float32Array(vertices), vectors: null }, camera, brushes[mode], "reference");
  try {
    const pixels = new Uint8Array(width * 2 * height * 4);
    draw.draw(new Float32Array(slots * 3), radiusMm, 0);
    draw.capture(pixels);
    return { edge: contour(pixels, 0, camera.framing), sha256, checkedMs, moved: moved.length, referenceFaces: draw.drawnFaces,
      preview: preview.evidence, rebuild: cold.evidence };
  } finally {
    draw.release();
    canvas.remove();
  }
}

function fixture(source: SculptJob, mode: Mode) {
  if (!Object.hasOwn(brushes, mode)) throw Error("Unknown brush");
  const job = { ...source, invocation: `${mode}/display`, alternatives: [command(source, mode)] };
  if (!eligible(job, mode, []) || eligible(job, mode, null) || eligible(job, mode, ["protected"])) {
    throw Error("Unexpected protection admission");
  }
  const wrong = mode === "draw" ? "grab" : "draw";
  if (eligible(source, mode, []) || eligible(job, wrong, [])) throw Error("Unexpected brush admission");
  return job;
}

export async function exercise(mode: Mode, framing: Framing = "detail") {
  if (!Object.hasOwn(scales, framing)) throw Error("Unknown framing");
  const source = await input();
  const undo = retained(source);
  const job = fixture(source, mode);
  const points = view(source.source.bytes);
  const camera: Camera = { framing, focus: framing === "whole"
    ? [0, 18] : [points[3 * crest(145)]!, points[3 * crest(145) + 2]!] };
  const inspectionMs = await inspectRevision(job);
  const cancelled = await display({ ...job, invocation: `${mode}/${framing}/cancel` }, camera, mode, true);
  if (cancelled !== null) throw Error("Failed cancellation");
  const trials = [];
  for (let i = 0; i < 3; i++) {
    const visual = await display({ ...job, invocation: `${mode}/${framing}/display/${i}` }, camera, mode);
    if (!visual) throw Error("Missing Draw trial");
    trials.push(visual);
  }
  const { edge: checkedEdge, ...cold } = await reference(job, camera, mode);
  const runs = trials.map(({ edge, ...trial }) => ({ ...trial, maxContourErrorPx: difference(edge, checkedEdge) }));
  return { mode, inspectionMs, runs, ...cold, ...await undo(), faces, framing, pixelsPerMm: scales[framing],
    projectionControl: projectionControl(points, camera, mode) };
}
