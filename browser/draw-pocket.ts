// Private, first-generation control for the authored figure/pin fixture.
// The host keeps the plan and lineage. Neither is an input to WebGL.
import type { Point } from "@prism3d/cad/analysis";
import { interfaceDigest, previewDigest } from "@prism3d/cad/protection";
import { admitPackedSculpt, type SculptJob, type StrokeRequest } from "@prism3d/cad/sculpt";
import { checked, retained, same } from "./dense-brush.ts";
import {
  bindPocket, checkReply, crossingCheck, invoke, limits, pocketSource, type PocketFigure, type PocketSource,
} from "./dense-pocket.ts";
import { digest } from "./dense.ts";
import { height, slots, type Camera } from "./draw-render.ts";
import { segment } from "./draw-profile.ts";
import { difference, gestures, inspectRevision, renderReference, type Trace } from "./draw-trial.ts";

// The +X meridian occupies consecutive slots after the two cap centres.
// Final dabs land on 24 consecutive vertices, spaced > 0.096 mm apart.
const first = 2 + 97, last = first + slots - 1;
const radiusMm = 0.05, heightMm = 0.08;
const tool = { brush: { kind: "draw", direction: [1, 0, 0], heightMm }, symmetry: "none" } as const;

function point(points: Float32Array, id: number): Point {
  return [points[id * 3]!, points[id * 3 + 1]!, points[id * 3 + 2]!];
}

// A conservative box enclosing this fixture's entire annular seat,
// reserved pocket volume, backing and gauge. Check the enclosure against
// the retained records, not a list supplied by a stroke or its mask.
const low: Point = [-2.61, -3.2, -0.375], high: Point = [3.12, 3.2, 0.25];
const margin = 0.124 + 0.0001; // required clearance plus float32 guard, mm

function enclosed(p: Point) {
  return p.every((x, axis) => x >= low[axis]! && x <= high[axis]!);
}

function separate(points: readonly Point[], expansion: number) {
  const pad = expansion + margin;
  return points.length > 0 && low.some((lo, axis) => points.every(p => p[axis]! < lo - pad)
    || points.every(p => p[axis]! > high[axis]! + pad));
}

function clearSegments(path: readonly Point[], radius: number) {
  let previous = path[0]!;
  for (const p of path) {
    if (p.length !== 3 || !p.every(Number.isFinite)) return false;
    if (!separate([previous, p], radius)) return false;
    previous = p;
  }
  return true;
}

export function clearPath(path: readonly Point[], radius: number, symmetry: "none" | "mirror-x") {
  if (!path.length || path.length > 64 || !(radius > 0)) return false;
  if (!clearSegments(path, radius)) return false;
  if (symmetry === "none") return true;
  return symmetry === "mirror-x" && clearSegments(path.map(([x, y, z]) => [-x, y, z]), radius);
}

function centres(points: Float32Array, progress: number): Point[] {
  return Array.from({ length: slots }, (_, i) => {
    const at = first + progress * i, id = Math.floor(at);
    const read = (axis: number) => {
      const a = points[3 * id + axis]!, b = points[3 * (id + 1) + axis]!;
      return a + (b - a) * (at - id);
    };
    return [read(0), 0, read(2)];
  });
}

export function pocketCommand({ ids, source, points }: PocketFigure): StrokeRequest {
  const faces: number[] = [];
  for (let i = 0; i < ids.length; i += 3) {
    if (ids.slice(i, i + 3).some(id => id >= first && id <= last)) faces.push(i / 3);
  }
  const xyz = new Float32Array(source.bytes.buffer, 8, 3 * points.length);
  return { ordinal: 0, faces, stroke: {
    ...tool, centresMm: centres(xyz, 1), radiusMm, strength: 1, falloff: "linear", detail: null,
  } };
}

async function checkGauge({ pin }: PocketSource) {
  const gauge = pin.gauge.bytes;
  if (await digest(gauge as Uint8Array<ArrayBuffer>) !== pin.gauge.sha256) throw Error("Changed gauge");
  const count = new DataView(gauge.buffer, gauge.byteOffset).getUint32(0, true);
  const xyz = new Float32Array(gauge.buffer, gauge.byteOffset + 8, 3 * count);
  for (let i = 0; i < count; i++) if (!enclosed(point(xyz, i))) throw Error("Gauge outside guard");
}

async function checkPlan({ baseline, pin, required, original }: PocketSource) {
  const entry = required[0];
  if (required.length !== 1 || !entry || entry.name !== "figure/pin" || pin.minClearanceMm !== 0.124
    || entry.planSha256 !== await interfaceDigest(baseline, pin)) throw Error("Wrong pocket plan");
  if (entry.retainedFaces.length !== 160 || !same(entry.retainedFaces, original.retainedFaces)) {
    throw Error("Lost pocket lineage");
  }
}

function checkRegion(original: PocketFigure, request: StrokeRequest) {
  const points = new Float32Array(original.source.bytes.buffer, 8, 3 * original.points.length);
  const ids = new Uint32Array(points.buffer, 8 + points.byteLength);
  const triangle = (id: number) => Array.from(ids.subarray(id * 3, id * 3 + 3), v => point(points, v));
  for (const id of original.retainedFaces) {
    if (!triangle(id).every(enclosed)) throw Error("Seat outside guard");
  }
  // Every triangle incident to a movable vertex must be selected. Test
  // even fully masked faces, expanded by the entire movement budget.
  for (const id of request.faces) {
    if (!separate(triangle(id), limits.maxMoveMm)) throw Error("Unsafe selection");
  }
  // Every intermediate centre is on the source polyline between the
  // final dabs. Bound that entire band, including skipped descriptors.
  if (!separate(request.stroke.centresMm, request.stroke.radiusMm)) throw Error("Unsafe stroke");
}

export async function guardPocket(host: PocketSource, job: SculptJob) {
  const { baseline, original, request } = host;
  await checkPlan(host);
  await checkGauge(host);
  if (baseline.body !== job.body || baseline.baselineGeneration !== job.generation
    || baseline.baselineSha256 !== job.source.sha256) throw Error("Lost pocket lineage");
  // Compare the gesture with the original selection, not its fresh worker ID.
  const selected = { ...job, invocation: host.preview.invocation };
  if (job.alternatives.length !== 1 || await previewDigest(selected, limits, request.ordinal) !== host.requestSha256) {
    throw Error("Stale pocket stroke");
  }
  checkRegion(original, request);
  if (!same(request, pocketCommand(original))) throw Error("Wrong pocket command");
}

function pocketTrace(host: PocketSource, points: Float32Array): Trace {
  const [x, , z] = point(points, 2 + 108);
  const camera: Camera = { framing: "detail", focus: [x, z] };
  return {
    camera, tool, radiusMm,
    guard: job => guardPocket(host, job),
    verifyBasis(weights) {
      for (let id = 0; id < weights.length; id++) {
        if (weights[id] !== Number(id >= first && id <= last)) throw Error("Wrong pocket selection");
      }
    },
    path(progress) {
      const path = centres(points, progress);
      if (!clearPath(path, radiusMm, tool.symmetry)) throw Error("Pocket crossing");
      return path;
    },
    predict: () => path => {
      const edge = new Int32Array(2 * height);
      let previous = point(points, first - 6);
      for (let id = first - 5; id <= last + 6; id++) {
        const [u, , w] = point(points, id);
        const distance = Math.min(radiusMm, ...path.map(([a, , b]) => Math.hypot(a - u, b - w)));
        const next: Point = [Math.fround(u + heightMm * (1 - distance / radiusMm)), 0, w];
        segment(edge, camera, previous, next);
        previous = next;
      }
      return edge;
    },
  };
}

// Independently predict the final stored bytes. Each selected crest
// vertex is hit exactly once; even the rest of the index buffer must match.
async function expected(host: PocketSource) {
  const { patches } = await checked(host.preview);
  const patch = patches[0]!;
  if (patch.correspondence !== "identity" || patch.positions.length !== slots) throw Error("Unexpected pocket edit");
  const bytes = host.preview.source.bytes.slice();
  const xyz = new Float32Array(bytes.buffer, 8, host.original.points.length * 3);
  for (let id = first; id <= last; id++) xyz[3 * id]! += heightMm;
  return { patches, meshSha256: await digest(bytes), maskSha256: host.preview.mask.sha256 };
}

async function refusals({ input, trusted, request }: ReturnType<typeof bindPocket>) {
  const direct: Point[] = [[0.5, 0, 0]];
  // Both endpoints miss. Only the reflected segment crosses the wide
  // +X lip of the asymmetric seat; the -X side ends before X = -2.61.
  const across: Point[] = [[-3.05, -4, 10], [-3.05, -4, 0], [-3.05, 4, 0]];
  if (clearPath(direct, radiusMm, "none") || !clearPath(across, radiusMm, "none")
    || clearPath(across, radiusMm, "mirror-x")) throw Error("Wrong display exclusion");
  const masked = await crossingCheck(input, trusted, request, direct, "masked");
  const mirrored = { ...request, stroke: { ...request.stroke, symmetry: "mirror-x" as const } };
  const reflected = await crossingCheck(input, trusted, mirrored, across, "reflected");
  const stricter = { ...input.plans[0]!, minClearanceMm: 0.126 };
  const required = [{ ...trusted.required[0]!, planSha256: await interfaceDigest(trusted, stricter) }];
  const edit = { ...input.edit, invocation: "tight" };
  const { response } = await invoke({ ...input, edit, plans: [stricter] }, { ...trusted, required });
  if (response === "cancelled" || response.result.ok) throw Error("Expected clearance refusal");
  return { masked, reflected, tight: response.result };
}

export async function protectedDraw() {
  const host = await pocketSource(pocketCommand);
  const job = host.preview;
  const admission = admitPackedSculpt(job, limits);
  if (!admission.ok) throw Error(admission.reason);
  const undo = retained(job);
  const inspectionMs = await inspectRevision(job);
  const trace = pocketTrace(host, new Float32Array(job.source.bytes.buffer, 8, 3 * admission.work.vertices));
  const trials = await gestures(job, trace, "pocket");
  const checking = performance.now();
  const prepared = bindPocket(host, await expected(host));
  const previewMs = performance.now() - checking;
  const refused = await refusals(prepared);
  const retry = performance.now();
  const { response, copyMs, sentBytes } = await invoke(prepared.input, prepared.trusted);
  if (response === "cancelled" || !response.result.ok) throw Error(JSON.stringify(response));
  await checkReply(prepared, response.result);
  const rebuildMs = performance.now() - retry;
  const { candidate, evidence, work } = response.result;
  const { edge: checkedEdge, referenceFaces } = renderReference(candidate.bytes, trace);
  const runs = trials.map(({ edge, ...trial }) => ({ ...trial, maxContourErrorPx: difference(edge, checkedEdge) }));
  return { control: "protected-draw", ...await undo(), runs, referenceFaces, inspectionMs, previewMs, rebuildMs,
    refusalMs: retry - checking - previewMs, refused,
    evidence, work, copyMs, sentBytes, sha256: candidate.sha256, moved: prepared.selected.patches[0]!.positions.length };
}
