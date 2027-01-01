import type { Mesh, Point } from "@prism3d/cad/analysis";
import { denseFitLimits, type DenseFitLimits, type DenseFitPlan, type DenseLocalOptions, type fitDense } from "@prism3d/cad/attachments";
import type { Conversion } from "@prism3d/cad/manufacturing";
import type { PackedSculptResult, SculptJob } from "@prism3d/cad/sculpt";
import { encode } from "./hybrid-fixture.ts";
import { rotatedFit } from "./hybrid-rotated-fit.ts";

type Fit = Awaited<ReturnType<typeof fitDense>>;
type FitInput = Parameters<typeof fitDense>[0];
type Success = Extract<Fit, { ok: true }>;
type PackedMount = { solid: Blob; conversion: Extract<Conversion, { ok: true }>; part: DenseFitPlan["mount"] };
const sides = 16, bands = 150, midX = 22, midY = 17.5, seatZ = 6, seamZ = 10;

function ring(z: number, radius: number): Point[] {
  return Array.from({ length: sides }, (_, i) => [
    Math.fround(midX + radius * Math.cos(i * 2 * Math.PI / sides)),
    Math.fround(midY + radius * Math.sin(i * 2 * Math.PI / sides)), z,
  ]);
}

function miniature(): Mesh {
  const points = ring(seatZ, 4);
  const indices: number[] = [];
  for (let i = 2; i < sides; i++) indices.push(0, i, i - 1);
  for (let band = 0; band <= bands; band++) {
    const t = band / bands;
    points.push(...ring(seamZ + 12 * t, 4 - 2 * t + 0.4 * Math.sin(Math.PI * t * 4)));
    for (let i = 0; i < sides; i++) {
      const a = band * sides + i, b = band * sides + (i + 1) % sides;
      indices.push(a, b, b + sides, a, b + sides, a + sides);
    }
  }
  const end = points.length - sides;
  for (let i = 2; i < sides; i++) indices.push(end, end + i - 1, end + i);
  return { space: "design", units: "mm", errorMm: 0, points, indices };
}

async function digest(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    b => b.toString(16).padStart(2, "0")).join("");
}

function invoke<T>(message: unknown, cancel = false) {
  const worker = new Worker("/hybrid-dense-worker.js", { type: "module" });
  let timer: number;
  return new Promise<T | "cancelled">((resolve, reject) => {
    timer = window.setTimeout(() => reject(Error("Dense hybrid worker timed out")), 30_000);
    worker.onmessage = ({ data }) => {
      if (data === "started") {
        if (cancel) {
          worker.terminate();
          resolve("cancelled");
        }
        return;
      }
      resolve(data);
    };
    worker.onerror = event => reject(Error(event.message));
    worker.postMessage(message);
  }).finally(() => { clearTimeout(timer); worker.terminate(); });
}

async function raiseTip(mesh: Mesh, bytes: ArrayBuffer, sha256: string) {
  const vertex = mesh.points.length - sides;
  const faces = Array.from({ length: mesh.indices.length / 3 }, (_, i) => i)
    .filter(f => mesh.indices.slice(3 * f, 3 * f + 3).includes(vertex));
  const mask = new ArrayBuffer(mesh.points.length * 4);
  const job: SculptJob = {
    version: "sculpt.v1", space: "design", units: "mm", invocation: "raise-tip", body: "figure", generation: 1,
    source: { bytes: new Uint8Array(bytes), sha256, errorMm: 0 },
    mask: { bytes: new Uint8Array(mask), format: "mask.f32le.v1", sourceSha256: sha256, sha256: await digest(mask) },
    alternatives: [{ ordinal: 0, faces, stroke: {
      centresMm: [mesh.points[vertex]!], strength: 1, falloff: "linear", symmetry: "none",
      radiusMm: 0.04, detail: null, brush: { kind: "grab", deltaMm: [0, 0, 0.125] },
    } }], mode: "rebuild",
  };
  const result = await invoke<PackedSculptResult>({ sculpt: job });
  if (result === "cancelled" || !result.ok || !result.candidate) throw Error(JSON.stringify(result));
  if (result.patches[0]!.positions.length !== 1 || result.patches[0]!.positions[0]!.vertex !== vertex) {
    throw Error("Unexpected tip edit");
  }
  const expected = bytes.slice(0);
  new DataView(expected).setFloat32(8 + 12 * vertex + 8, 22.125, true);
  if (await digest(expected) !== result.candidate.sha256) throw Error("Changed unrelated sculpt data");
  return { figure: new Blob([result.candidate.bytes as Uint8Array<ArrayBuffer>]), sha256: result.candidate.sha256 };
}

function plan(part: PackedMount["part"], sha256: string): DenseFitPlan {
  return {
    version: 1, invocation: "fit", figure: { id: "figure", revision: "figure-1", sha256 }, mount: part,
    seam: { name: "figure/collar", direction: [0, 0, 1], origin: [midX, midY, seamZ], ring: ring(seamZ, 4) },
    attachment: { axis: { name: "mount/seat", origin: [midX, midY, seatZ], direction: [0, 0, 1] },
      kind: "magnets", diameterMm: 4, depthMm: 2, minWallMm: 1, clearanceMm: 0.125, sides, maxFaces: 1024 },
    requiredProtection: [],
  };
}

function fit(inputs: FitInput, request: DenseFitPlan, limits: DenseFitLimits = denseFitLimits, cancel = false,
  reverseParts = false, options?: DenseLocalOptions) {
  return invoke<Fit>({ fit: [inputs, request, limits, options], reverseParts }, cancel);
}

async function accept(result: Awaited<ReturnType<typeof fit>>, request: DenseFitPlan) {
  if (result === "cancelled" || !result.ok) throw Error(`${request.invocation}: ${JSON.stringify(result)}`);
  if (JSON.stringify(request) !== JSON.stringify(result.plan)) throw Error("Stale dense fit reply");
  const { parts, work, reservation, clearanceLowerMm } = result;
  if (parts[0].id !== request.mount.id || parts[1].id !== request.figure.id) throw Error("Wrong dense fit roles");
  const measured = await Promise.all(parts.map(async ({ bytes, ...part }) => {
    if (await digest(bytes.buffer) !== part.sha256) throw Error("Wrong dense fit output bytes");
    return { ...part, bytes: Array.from(bytes) };
  }));
  return { parts: measured, work, reservation, clearanceLowerMm };
}

async function refusals(inputs: FitInput, request: DenseFitPlan, bound: Success["reservation"], differentSolid: Blob) {
  return {
    staleFigure: await fit(inputs, { ...request, figure: { ...request.figure, sha256: "0".repeat(64) } }),
    staleSolid: await fit({ ...inputs, solid: differentSolid }, request),
    staleConversion: await fit(inputs, { ...request, mount: { ...request.mount, conversionId: "outdated" } }),
    protected: await fit(inputs, { ...request, requiredProtection: ["mount/seat"] }),
    shortBudget: await fit(inputs, request, { ...denseFitLimits, outputBytes: bound.outputBytes - 1 }),
    shortInspection: await fit(inputs, request, { ...denseFitLimits, projectedPairs: 0 }),
    crossed: await fit(inputs, { ...request, seam: { ...request.seam, ring: [...request.seam.ring].reverse() } }),
    cancelled: await fit(inputs, request, denseFitLimits, true),
  };
}

export async function denseFit(original: PackedMount, wider: PackedMount) {
  const mesh = miniature();
  const source = encode(mesh), bytes = await source.arrayBuffer(), figureSha256 = await digest(bytes);
  if (source.size <= 65536) throw Error("Expected a dense source");
  const inputs = { figure: source, solid: original.solid, conversion: original.conversion };
  const request = plan(original.part, figureSha256);
  const baseline = await accept(await fit(inputs, request), request);
  const refused = await refusals(inputs, request, baseline.reservation, wider.solid);
  const retry = await accept(await fit(inputs, request), request);
  const tip = await raiseTip(mesh, bytes, figureSha256);
  const sculpted = { ...request, invocation: "tip", figure: { ...request.figure, revision: "figure-2", sha256: tip.sha256 } };
  const extended = { ...request, invocation: "wider-mount", mount: wider.part };
  const widerFit = { ...request, invocation: "wider-fit", attachment: { ...request.attachment, clearanceMm: 0.25 } };
  return {
    source: { sha256: figureSha256, bytes: Array.from(new Uint8Array(await source.arrayBuffer())) },
    tip: { sha256: tip.sha256, bytes: Array.from(new Uint8Array(await tip.figure.arrayBuffer())) },
    mounts: [original.conversion.evidence, wider.conversion.evidence].map(e =>
      ({ sourceSha256: e.sourceSha256, outputSha256: e.outputSha256, surfaceErrorMm: e.surfaceErrorMm })),
    baseline, retry, refused,
    tipEdit: await accept(await fit({ ...inputs, figure: tip.figure }, sculpted), sculpted),
    mountEdit: await accept(await fit({ ...inputs, solid: wider.solid, conversion: wider.conversion }, extended), extended),
    fitEdit: await accept(await fit(inputs, widerFit), widerFit),
  };
}

export async function denseRotated(mount: PackedMount) {
  const mesh = miniature(), figure = encode(mesh), buffer = await figure.arrayBuffer();
  const sha256 = await digest(buffer);
  const inputs = { figure, solid: mount.solid, conversion: mount.conversion };
  return {
    source: { sha256, bytes: new Uint8Array(buffer).toBase64() },
    surfaceErrorMm: mount.conversion.evidence.surfaceErrorMm,
    rotated: await rotatedFit(fit, inputs, mesh, plan(mount.part, sha256)),
  };
}

export { fit, miniature, plan as fitPlan, raiseTip, ring };
