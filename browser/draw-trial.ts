import { inspectionLimits, type PackedInspection, type Point } from "@prism3d/cad/analysis";
import { admitPackedSculpt, sculptLimits, type SculptJob, type StrokeRequest } from "@prism3d/cad/sculpt";
import { checkBytes, checked, input, retained, same } from "./dense-brush.ts";
import { dispatch } from "./dense.ts";
import { height, pixelsPerMm, renderer, slots, width } from "./draw-render.ts";

// One identity-mapped occurrence of the original loft. Its +X meridian
// is the visible right contour in the fixed XZ view. The nearest off-axis
// vertices are outside the brush. No general hit testing or protected edits.
const vertices = 50_002, faces = 100_000, samples = 300;
const radiusMm = 0.35, heightMm = 0.08;
const crest = (ring: number) => 2 + 100 * ring;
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
function pathAt(points: Float32Array, sample: number): Point[] {
  return Array.from({ length: slots }, (_, i) => {
    const ring = 132 + 26 * (sample / samples) * (i / (slots - 1));
    const index = Math.floor(ring);
    const read = (axis: number) => {
      const a = points[3 * crest(index) + axis]!, b = points[3 * crest(index + 1) + axis]!;
      return a + (b - a) * (ring - index);
    };
    return [read(0), 0, read(2)];
  });
}

function command(job: SculptJob): StrokeRequest {
  return { ordinal: 0, faces: selection(job.source.bytes), stroke: {
    brush: { kind: "draw", direction: [1, 0, 0], heightMm }, radiusMm,
    centresMm: pathAt(view(job.source.bytes), samples), symmetry: "none", strength: 1, falloff: "linear", detail: null,
  } };
}

function eligible(job: SculptJob, protection: readonly string[] | null) {
  if (!protection || protection.length || job.alternatives.length !== 1) return false;
  const admission = admitPackedSculpt(job, { ...sculptLimits, maxMoveMm: 0.1 });
  return admission.ok && admission.work.faces === faces && admission.work.vertices === vertices
    && same(job.alternatives[0], command(job));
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

async function prepare(job: SculptJob) {
  const worker = new Worker("/draw-worker.js", { type: "module" });
  let timer: number | undefined;
  try {
    const copy = structuredClone(job);
    return await new Promise<Float32Array>((resolve, reject) => {
      timer = window.setTimeout(() => reject(Error("Draw preparation timeout")), 90_000);
      worker.onerror = event => reject(Error(event.message));
      worker.onmessage = ({ data }) => {
        if (data.invocation !== job.invocation || !(data.weights instanceof Float32Array)
          || data.weights.length !== vertices) return reject(Error("Invalid Draw preparation"));
        resolve(data.weights);
      };
      worker.postMessage(copy, [copy.source.bytes.buffer, copy.mask.bytes.buffer]);
    });
  } finally {
    window.clearTimeout(timer);
    worker.terminate();
  }
}

// In this view every row crosses the continuous silhouette exactly once.
// Check the unmodified instance on every capture, not just after clearing.
function contour(pixels: Uint8Array, side: 0 | 1) {
  const edge = new Int32Array(height);
  for (let row = 0; row < height; row++) {
    const start = 4 * width * (row * 2 + side);
    let end = 0;
    for (let x = 0; x < width; x++) {
      if (pixels[start + 4 * x + 1]! < 128) continue;
      if (x !== end) throw Error("Gap in silhouette");
      end++;
    }
    if (!end || end === width) throw Error("Clipped or missing silhouette");
    edge[row] = end;
  }
  return edge;
}

function difference(a: Int32Array, b: Int32Array) {
  let maximum = 0;
  for (let i = 0; i < height; i++) maximum = Math.max(maximum, Math.abs(a[i]! - b[i]!));
  return maximum;
}

// Independent oracle for the whole visible stroke, not just the last
// frame. At each ring the maximum X is the +X crest. Draw can only increase
// it. Between rings the connecting crest edge remains the right boundary.
function predicted(points: Float32Array, centre: [number, number], path: Point[]) {
  const edge = new Int32Array(height);
  const dz = 36 / 499;
  let prior = 0;
  for (let ring = 123; ring <= 167; ring++) {
    const id = crest(ring);
    const x = points[3 * id]!, z = points[3 * id + 2]!;
    const nearest = Math.min(radiusMm, ...path.map(([u, , w]) => Math.hypot(u - x, w - z)));
    const weight = ring === 146 ? 0 : ring === 145 ? 0.5 : 1;
    const right = Math.fround(x + heightMm * weight * (1 - nearest / radiusMm));
    const end = Math.min(height, Math.round(height / 2 + (z - centre[1]) * pixelsPerMm));
    const start = Math.max(0, Math.round(height / 2 + (z - dz - centre[1]) * pixelsPerMm));
    for (let row = start; row < end; row++) {
      const t = 1 + ((row + 0.5 - height / 2) / pixelsPerMm + centre[1] - z) / dz;
      edge[row] = Math.round(width / 2 + (prior + t * (right - prior) - centre[0]) * pixelsPerMm);
    }
    prior = right;
  }
  return edge;
}

function observe(draw: ReturnType<typeof renderer>, points: Float32Array, focus: [number, number]) {
  const pixels = new Uint8Array(width * 2 * height * 4);
  const path = new Float32Array(slots * 3);
  draw.draw(path, radiusMm, 0);
  draw.capture(pixels);
  const reference = contour(pixels, 1);
  if (difference(reference, contour(pixels, 0))) throw Error("Different baseline occurrences");
  return (sample: number) => {
    const centres = sample ? pathAt(points, sample) : [];
    if (sample) path.set(centres.flat());
    draw.draw(path, radiusMm, sample ? heightMm : 0);
    draw.capture(pixels);
    const captured = performance.now();
    if (difference(reference, contour(pixels, 1))) throw Error("Changed shared occurrence");
    const edge = contour(pixels, 0);
    const error = difference(edge, predicted(points, focus, centres));
    return { edge, captured, displacement: difference(reference, edge), error };
  };
}

type Capture = ReturnType<typeof observe>;

function responses(updates: number[], ages: number[], durationMs: number) {
  const gaps = [...updates, durationMs].map((t, i) => t - (updates[i - 1] ?? 0));
  return {
    durationMs, changed: updates.length, firstMs: updates[0] ?? null,
    longestGapMs: Math.max(...gaps), maxAgeMs: ages.length ? Math.max(...ages) : null,
  };
}

async function motion(capture: Capture, current: () => boolean) {
  let submitted = 0, draws = 0, maxTraceErrorPx = 0;
  let previous = capture(0).edge;
  const updates: number[] = [], ages: number[] = [];
  // Fixed wall-clock trace. In particular, a blocked compositor/readback
  // cannot stretch a 1.2 s gesture by starving a setInterval input source.
  const start = performance.now(), durationMs = samples * 4;
  try {
    while (submitted < samples) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!current()) throw Error("Expired Draw gesture");
      const latest = Math.min(samples, Math.floor((performance.now() - start) / 4));
      if (latest <= submitted) continue;
      submitted = latest;
      draws++;
      const { edge, captured, displacement, error } = capture(submitted);
      maxTraceErrorPx = Math.max(maxTraceErrorPx, error);
      if (captured < start + durationMs && displacement && difference(previous, edge)) {
        updates.push(captured - start);
        ages.push(captured - start - submitted * 4);
      }
      previous = edge;
    }
    const finalMs = performance.now() - start - durationMs;
    return { samples, maxTraceErrorPx, superseded: samples - draws, finalMs, edge: previous,
      ...responses(updates, ages, durationMs) };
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

async function display(job: SculptJob, focus: [number, number], cancel = false) {
  const canvas = canvasForTrial(), scope = gesture(canvas);
  const start = performance.now();
  try {
    console.info("Preparing Draw basis");
    const weights = await prepare(job);
    if (!scope.current()) throw Error("Stale gesture");
    verifyBasis(weights);
    const draw = renderer(canvas, job.source.bytes, weights, focus);
    try {
      const capture = observe(draw, view(job.source.bytes), focus);
      const preparationMs = performance.now() - start;
      if (cancel) {
        if (!capture(samples / 2).displacement) throw Error("Missing pre-cancel deformation");
        scope.cancel();
        if (scope.current() || canvas.isConnected) throw Error("Stale drawing");
        return null;
      }
      console.info("Rendering Draw trace");
      const result = await motion(capture, scope.current);
      return { ...result, device: draw.device, uploadBytes: draw.uploadBytes, preparationMs };
    } finally {
      draw.release();
    }
  } finally {
    scope.cancel();
  }
}

async function reference(job: SculptJob, focus: [number, number]) {
  const start = performance.now();
  console.info("Checking independent preview");
  const preview = await checked({ ...job, invocation: "checked-preview" });
  console.info("Rebuilding from source");
  const cold = await checked({ ...job, invocation: "checked-cold", mode: "rebuild" });
  if (!same(preview.patches, cold.patches) || !cold.candidate) throw Error("Cold disagreement");
  const sha256 = await checkBytes(job, cold);
  const checkedMs = performance.now() - start;
  const canvas = canvasForTrial();
  const draw = renderer(canvas, cold.candidate.bytes, new Float32Array(vertices), focus);
  try {
    const pixels = new Uint8Array(width * 2 * height * 4);
    draw.draw(new Float32Array(slots * 3), radiusMm, 0);
    draw.capture(pixels);
    return { edge: contour(pixels, 0), sha256, checkedMs, rebuildMs: cold.evidence.elapsedMs,
      moved: cold.patches[0]!.positions.length };
  } finally {
    draw.release();
    canvas.remove();
  }
}

export async function exercise() {
  const source = await input();
  const undo = retained(source);
  const job = { ...source, invocation: "draw-display", alternatives: [command(source)] };
  if (!eligible(job, []) || eligible(job, null) || eligible(job, ["protected"]) || eligible(source, [])) {
    throw Error("Unexpected Draw admission");
  }
  const points = view(source.source.bytes);
  const focus: [number, number] = [points[3 * crest(145)]!, points[3 * crest(145) + 2]!];
  const inspectionMs = await inspectRevision(job);
  const cancelled = await display({ ...job, invocation: "draw-cancel" }, focus, true);
  if (cancelled !== null) throw Error("Failed cancellation");
  const trials = [];
  for (let i = 0; i < 3; i++) {
    const visual = await display({ ...job, invocation: `draw-display/${i}` }, focus);
    if (!visual) throw Error("Missing Draw trial");
    trials.push(visual);
  }
  const { edge: checkedEdge, ...cold } = await reference(job, focus);
  const runs = trials.map(({ edge, ...trial }) => ({ ...trial, maxContourErrorPx: difference(edge, checkedEdge) }));
  return { inspectionMs, runs, ...cold, ...await undo(), faces, pixelsPerMm };
}
