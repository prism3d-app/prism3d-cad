import { design, dot, triangles, type Mesh } from "../analysis/geometry.ts";
import {
  inspectAdmitted, inspectionLimits, unchanged, verifiedCopy,
} from "../analysis/packed.ts";
import { sha256 } from "../evaluation/protocol.ts";
import { readMesh } from "../qualification/mesh.ts";
import { prepareJob, refuse, type PackedSculptLimits, type Prepared, type SculptJob, type SculptRefusal } from "./job.ts";
import { previews, rebuild } from "./local.ts";
import { SculptError } from "./stroke.ts";

export type PackedSculptResult = SculptRefusal | {
  ok: true;
  binding: Prepared["identity"];
  work: Prepared["work"];
  patches: ReturnType<typeof previews>["patches"];
  timing: { sourceMs: number; indexMs: number; editMs: number; recheckMs: number };
  candidate: { bytes: Uint8Array; sha256: string } | null;
};

function weights(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return Array.from({ length: bytes.length / 4 }, (_, i) => {
    const value = view.getFloat32(4 * i, true);
    if (!(value >= 0 && value <= 1)) throw new SculptError("mask");
    return value;
  });
}

function surface(bytes: Uint8Array, job: Prepared) {
  const mesh: Mesh = { ...design, errorMm: 0, ...readMesh(bytes, job.admission.bytes) };
  const faces = triangles(mesh, job.admission.faces);
  const remaining = (key: "projectedPairs" | "candidatePairs") =>
    Math.min(inspectionLimits[key], job.limits[key] - job.work[key]);
  const result = inspectAdmitted(faces, 0, {
    ...inspectionLimits, projectedPairs: remaining("projectedPairs"), candidatePairs: remaining("candidatePairs"),
  }, job.admission);
  if (!result.ok || result.report.volumeMm3 === null) throw new SculptError("surface");
  job.charge("projectedPairs", result.work.projectedPairs);
  job.charge("candidatePairs", result.work.candidatePairs);
  return { mesh, faces };
}

function evaluate(bytes: Uint8Array, mask: Uint8Array, job: Prepared) {
  const start = performance.now();
  const source = { weights: weights(mask), ...surface(bytes, job) };
  const ready = performance.now();
  const sourceMs = ready - start;
  if (job.identity.mode === "preview") return { ...previews(source, job), candidate: null, sourceMs } as const;
  const patch = rebuild(source, job);
  const candidate = bytes.slice();
  const view = new DataView(candidate.buffer);
  for (const { vertex, point } of patch.positions) {
    point.forEach((x, i) => {
      if (x !== source.mesh.points[vertex]![i]) view.setFloat32(8 + vertex * 12 + i * 4, x, true);
    });
  }
  const normals = patch.affectedFaces.map(id => source.faces[id]!.normal);
  return { patches: [patch], candidate, normals, sourceMs, indexMs: 0, editMs: performance.now() - ready };
}

// The full original face records need not stay live during cold inspection.
function verify(bytes: Uint8Array, mask: Uint8Array, job: Prepared) {
  const result = evaluate(bytes, mask, job);
  const { sourceMs, indexMs, editMs } = result;
  const timing = { sourceMs, indexMs, editMs, recheckMs: 0 };
  if (result.candidate) {
    const start = performance.now();
    const actual = surface(result.candidate, job);
    result.patches[0]!.affectedFaces.forEach((id, i) => {
      if (dot(result.normals[i]!, actual.faces[id]!.normal) <= 0n) throw new SculptError("surface");
    });
    timing.recheckMs = performance.now() - start;
  }
  return { patches: result.patches, candidate: result.candidate, timing };
}

/** One disposable invocation. Rebuild one alternative from source to obtain
 * a cold candidate, not permission to apply the preview or bypass protection. */
export async function sculptPackedMesh(job: SculptJob, limits: PackedSculptLimits): Promise<PackedSculptResult> {
  try {
    const prepared = prepareJob(job, limits);
    const { identity: binding, work } = prepared;
    const original = job.source.bytes, originalMask = job.mask.bytes;
    const [bytes, mask] = await Promise.all([
      verifiedCopy(original, binding.sourceSha256), verifiedCopy(originalMask, binding.maskSha256),
    ]);
    if (!bytes || !mask) return { ok: false, reason: "source-mismatch" };
    const current = () => job.source.bytes === original && job.mask.bytes === originalMask &&
      job.source.sha256 === binding.sourceSha256 && job.mask.sha256 === binding.maskSha256 &&
      job.mask.sourceSha256 === binding.sourceSha256 && unchanged(original, bytes) && unchanged(originalMask, mask);
    if (!current()) return { ok: false, reason: "source-mismatch" };
    const { patches, candidate, timing } = verify(bytes, mask, prepared);
    const output = candidate && { bytes: candidate, sha256: await sha256(candidate) };
    if (output && !current()) return { ok: false, reason: "source-mismatch" };
    return { ok: true, binding, work, patches, timing, candidate: output };
  } catch (error) {
    return refuse(error);
  }
}
