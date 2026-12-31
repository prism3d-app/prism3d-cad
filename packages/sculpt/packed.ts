import { design, dot, triangles, type Mesh } from "../analysis/geometry.ts";
import {
  admitInspection, inspectAdmitted, inspectionLimits, unchanged, verifiedCopy,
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
  candidate: { bytes: Uint8Array; sha256: string; mask?: { bytes: Uint8Array; sha256: string } } | null;
};

function weights(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return Array.from({ length: bytes.length / 4 }, (_, i) => {
    const value = view.getFloat32(4 * i, true);
    if (!(value >= 0 && value <= 1)) throw new SculptError("mask");
    return value;
  });
}

export function surface(bytes: Uint8Array, job: Prepared) {
  const admission = admitInspection(bytes, bytes.length, inspectionLimits);
  if (!admission.ok) throw new SculptError("surface");
  const mesh: Mesh = { ...design, errorMm: 0, ...readMesh(bytes, admission.bytes) };
  const faces = triangles(mesh, admission.faces);
  const remaining = (key: "projectedPairs" | "candidatePairs") =>
    Math.min(inspectionLimits[key], job.limits[key] - job.work[key]);
  const result = inspectAdmitted(faces, 0, {
    ...inspectionLimits, projectedPairs: remaining("projectedPairs"), candidatePairs: remaining("candidatePairs"),
  }, admission);
  if (!result.ok || result.report.volumeMm3 === null) throw new SculptError("surface");
  job.charge("projectedPairs", result.work.projectedPairs);
  job.charge("candidatePairs", result.work.candidatePairs);
  return { mesh, faces };
}

type Patch = ReturnType<typeof rebuild>;

function serialize(bytes: Uint8Array, mask: Uint8Array, patch: Patch) {
  const { before, after } = patch;
  const candidate = new Uint8Array(8 + 12 * (after.vertices + after.faces));
  const view = new DataView(candidate.buffer);
  view.setUint32(0, after.vertices, true);
  view.setUint32(4, after.faces, true);
  candidate.set(bytes.subarray(8, 8 + 12 * Math.min(before.vertices, after.vertices)), 8);
  const indices = 8 + 12 * after.vertices;
  const old = 8 + 12 * before.vertices;
  candidate.set(bytes.subarray(old, old + 12 * Math.min(before.faces, after.faces)), indices);
  const write = (face: number, a: number, b: number, c: number) => {
    [a, b, c].forEach((v, i) => view.setUint32(indices + 12 * face + 4 * i, v, true));
  };
  let outputMask: Uint8Array<ArrayBuffer> | undefined;
  if (patch.correspondence !== "identity") {
    outputMask = new Uint8Array(4 * after.vertices);
    outputMask.set(mask.subarray(0, outputMask.length));
    const weights = new DataView(outputMask.buffer);
    for (const { slot, tail, centre, point, weight, rim: [a, b, c] } of patch.fans) {
      if (patch.correspondence === "collapse") write(slot, a, b, c);
      else {
        point.forEach((x, i) => view.setFloat32(8 + 12 * centre + i * 4, x, true));
        weights.setFloat32(4 * centre, weight, true);
        write(slot, a, b, centre);
        write(tail[0], b, c, centre);
        write(tail[1], c, a, centre);
      }
    }
  }
  for (const { vertex, point } of patch.positions) {
    point.forEach((x, i) => {
      const offset = 8 + vertex * 12 + i * 4;
      if (x !== view.getFloat32(offset, true)) view.setFloat32(offset, x, true);
    });
  }
  return { bytes: candidate, mask: outputMask };
}

function evaluate(bytes: Uint8Array, mask: Uint8Array, job: Prepared) {
  const start = performance.now();
  const source = { weights: weights(mask), ...surface(bytes, job) };
  const ready = performance.now();
  const sourceMs = ready - start;
  if (job.identity.mode === "preview") return { ...previews(source, job), candidate: null, sourceMs } as const;
  const patch = rebuild(source, job);
  const candidate = serialize(bytes, mask, patch);
  const normals = patch.correspondence === "identity" ? patch.affectedFaces.map(id => source.faces[id]!.normal) : [];
  return { patches: [patch], candidate, normals, sourceMs, indexMs: 0, editMs: performance.now() - ready };
}

// The full original face records need not stay live during cold inspection.
function verify(bytes: Uint8Array, mask: Uint8Array, job: Prepared) {
  const result = evaluate(bytes, mask, job);
  const { sourceMs, indexMs, editMs } = result;
  const timing = { sourceMs, indexMs, editMs, recheckMs: 0 };
  if (result.candidate) {
    const start = performance.now();
    const actual = surface(result.candidate.bytes, job);
    result.normals.forEach((normal, i) => {
      const id = result.patches[0]!.affectedFaces[i]!;
      if (dot(normal, actual.faces[id]!.normal) <= 0n) throw new SculptError("surface");
    });
    timing.recheckMs = performance.now() - start;
  }
  return { patches: result.patches, candidate: result.candidate, timing };
}

async function outputBytes({ bytes, mask }: ReturnType<typeof serialize>) {
  const output = { bytes, sha256: await sha256(bytes) };
  return mask ? { ...output, mask: { bytes: mask, sha256: await sha256(mask) } } : output;
}

/** Internal callers must admit the job and verify both private copies first. */
export async function evaluateVerified(bytes: Uint8Array, mask: Uint8Array, prepared: Prepared) {
  const { patches, candidate, timing } = verify(bytes, mask, prepared);
  const output = candidate && await outputBytes(candidate);
  return { ok: true as const, binding: prepared.identity, work: prepared.work, patches, timing, candidate: output };
}

/** One disposable invocation. Rebuild one alternative from source to obtain
 * a cold candidate, not permission to apply the preview or bypass protection. */
export async function sculptPackedMesh(job: SculptJob, limits: PackedSculptLimits): Promise<PackedSculptResult> {
  try {
    const prepared = prepareJob(job, limits);
    const { identity: binding } = prepared;
    const original = job.source.bytes, originalMask = job.mask.bytes;
    const [bytes, mask] = await Promise.all([
      verifiedCopy(original, binding.sourceSha256), verifiedCopy(originalMask, binding.maskSha256),
    ]);
    if (!bytes || !mask) return { ok: false, reason: "source-mismatch" };
    const current = () => job.source.bytes === original && job.mask.bytes === originalMask &&
      job.source.sha256 === binding.sourceSha256 && job.mask.sha256 === binding.maskSha256 &&
      job.mask.sourceSha256 === binding.sourceSha256 && unchanged(original, bytes) && unchanged(originalMask, mask);
    if (!current()) return { ok: false, reason: "source-mismatch" };
    const result = await evaluateVerified(bytes, mask, prepared);
    if (!current()) return { ok: false, reason: "source-mismatch" };
    return result;
  } catch (error) {
    return refuse(error);
  }
}
