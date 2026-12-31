import { fields, identifier, record, sha256 } from "../evaluation/protocol.ts";
import { readMesh } from "../qualification/mesh.ts";
import { design, dot, maxFaces, maxMeshBytes, roundingMm, scale, sub, triangles, vector, type Mesh } from "./geometry.ts";
import { admitInspection, Exhausted, inspectAdmitted, inspectionLimits, unchanged, validDigest, verifiedCopy } from "./packed.ts";
import { advice, checkProcess, type Process } from "./printability.ts";
import { probe } from "./probes.ts";
import type { PackedSurface } from "./query.ts";

interface Revision {
  readonly revision: string;
  readonly sha256: string;
}

export interface CorrectionPlan {
  readonly version: 1;
  readonly bodyId: string;
  /** Current placement and scale receipt. Both meshes are already in design mm. */
  readonly placementSha256: string;
  readonly before: Revision;
  readonly after: Revision;
  readonly faces: readonly number[];
  readonly maxMoveMm: number;
  readonly process: Process;
}

type Reason = "invalid-plan" | "source-mismatch" | "invalid-mesh" | "limit" | "topology" | "outside-region" | "motion";
type Refused = { ok: false; reason: Reason };
type Movement = { vertex: number; distanceMm: number };
export type CorrectionResult = Refused | {
  ok: true;
  plan: CorrectionPlan;
  planSha256: string;
  moved: Movement[];
  unchanged: boolean;
  before: ReturnType<typeof measure>;
  after: ReturnType<typeof measure>;
};

function revision(value: Revision) {
  return fields(value, ["revision", "sha256"]) && identifier(value.revision) && validDigest(value.sha256);
}

function validProcess(process: Process) {
  if (!record(process)) return false;
  const keys = ["nozzleMm", "minimumGapMm", "maxOverhangDeg", "up", "envelopeMm"];
  if (Object.entries(process).some(([key, value]) => !keys.includes(key) || value === undefined)) return false;
  checkProcess(process);
  return true;
}

function validRegion(faces: readonly number[]) {
  if (!Array.isArray(faces) || !faces.length || faces.length > maxFaces) return false;
  let previous = -1;
  for (const id of faces) {
    if (!Number.isInteger(id) || id <= previous) return false;
    previous = id;
  }
  return true;
}

function validPlan(p: CorrectionPlan) {
  if (!fields(p, ["version", "bodyId", "placementSha256", "before", "after", "faces", "maxMoveMm", "process"])) return false;
  if (p.version !== 1 || !identifier(p.bodyId) || !validDigest(p.placementSha256)) return false;
  if (!revision(p.before) || !revision(p.after) || p.before.revision === p.after.revision) return false;
  return true;
}

function snapshot(p: CorrectionPlan): CorrectionPlan | undefined {
  if (!validPlan(p) || !validRegion(p.faces) || !validProcess(p.process)) return;
  if (!Number.isFinite(p.maxMoveMm) || p.maxMoveMm <= 0) return;
  vector([p.maxMoveMm, 0, 0]);
  return structuredClone(p);
}

const limits = { ...inspectionLimits, faces: maxFaces, bytes: maxMeshBytes, diagnostics: 0 };

function admit(surface: PackedSurface, expected: Revision) {
  if (surface.sha256 !== expected.sha256) return "source-mismatch";
  if (surface.errorMm !== 0) return "invalid-mesh";
  const admission = admitInspection(surface.bytes, surface.bytes.byteLength, limits);
  return admission.ok ? admission : admission.reason;
}

type Admitted = Exclude<ReturnType<typeof admit>, string>;

function pointBytes(bytes: Uint8Array, id: number) {
  const start = 8 + id * 12;
  return bytes.subarray(start, start + 12);
}

function movements(plan: CorrectionPlan, a: Mesh, b: Mesh, before: Uint8Array, after: Uint8Array) {
  const selected = new Set(plan.faces), fixed = new Set<number>();
  a.indices.forEach((id, i) => {
    if (!selected.has(Math.floor(i / 3))) fixed.add(id);
  });
  const limit = BigInt(plan.maxMoveMm * scale) ** 2n;
  const moved: Movement[] = [];
  for (const [vertex, p] of a.points.entries()) {
    if (unchanged(pointBytes(before, vertex), pointBytes(after, vertex))) continue;
    if (fixed.has(vertex)) return "outside-region";
    const delta = sub(vector(b.points[vertex]!), vector(p));
    const squared = dot(delta, delta);
    if (squared > limit) return "motion";
    if (squared) moved.push({ vertex, distanceMm: Math.sqrt(Number(squared)) / scale });
  }
  return moved;
}

function measure(mesh: Mesh, header: Admitted, revision: string, process: Process) {
  const faces = triangles(mesh);
  // Stop on the first defect. Never expand a quadratic diagnostic list.
  const inspection = inspectAdmitted(faces, 0, limits, header);
  if (!inspection.ok || inspection.report.volumeMm3 === null) throw new RangeError("Invalid shell");
  // A changed surface can be the opposite hit of an unchanged face.
  const hits = faces.map(face => probe(face, faces));
  const report = advice(revision, mesh, process, faces, inspection.report, hits);
  return {
    ...design, ...report, errorMm: roundingMm, volumeMm3: inspection.report.volumeMm3,
    volumeErrorMm3: inspection.report.volumeErrorMm3,
    samples: hits.map(({ thickness, gap }, face) => ({ face, thickness: thickness ?? null, gap: gap ?? null })),
  };
}

function compare(plan: CorrectionPlan, planSha256: string, header: Admitted, before: Uint8Array, after: Uint8Array): CorrectionResult {
  const start = 8 + header.vertices * 12;
  if (!unchanged(before.subarray(start), after.subarray(start))) return { ok: false, reason: "topology" };
  const decode = (bytes: Uint8Array): Mesh => ({ ...design, ...readMesh(bytes, maxMeshBytes), errorMm: 0 });
  const a = decode(before), b = decode(after);
  const moved = movements(plan, a, b, before, after);
  if (typeof moved === "string") return { ok: false, reason: moved };
  const result = {
    ok: true, plan, planSha256, moved, unchanged: !moved.length,
    before: measure(a, header, plan.before.revision, plan.process),
    after: measure(b, header, plan.after.revision, plan.process),
  } as const;
  if (new TextEncoder().encode(JSON.stringify(result)).length > inspectionLimits.reportBytes) {
    return { ok: false, reason: "limit" };
  }
  return result;
}

function current(source: PackedSurface, view: Uint8Array, copy: Uint8Array | undefined, expected: Revision): copy is Uint8Array {
  return !!copy && source.bytes === view && source.sha256 === expected.sha256 && source.errorMm === 0 && unchanged(view, copy);
}

function checkPair(a: Admitted, b: Admitted, plan: CorrectionPlan): Reason | undefined {
  if (a.vertices !== b.vertices || a.faces !== b.faces) return "topology";
  if (plan.faces.at(-1)! >= a.faces) return "invalid-plan";
  // Each face casts one bidirectional ray against every other triangle.
  if (2 * a.faces * (a.faces - 1) > 2_000_000) return "limit";
  return;
}

async function run(before: PackedSurface, after: PackedSurface, plan: CorrectionPlan): Promise<CorrectionResult> {
  const a = admit(before, plan.before), b = admit(after, plan.after);
  if (typeof a === "string") return { ok: false, reason: a };
  if (typeof b === "string") return { ok: false, reason: b };
  const reason = checkPair(a, b, plan);
  if (reason) return { ok: false, reason };
  const left = before.bytes, right = after.bytes;
  const [first, second, digest] = await Promise.all([
    verifiedCopy(left, plan.before.sha256), verifiedCopy(right, plan.after.sha256),
    sha256(new TextEncoder().encode(JSON.stringify(plan))),
  ]);
  if (!current(before, left, first, plan.before) || !current(after, right, second, plan.after)) {
    return { ok: false, reason: "source-mismatch" };
  }
  return compare(plan, digest, a, first, second);
}

/** Compare a proposal, never apply it. Use one fresh worker per comparison. */
export async function compareCorrection(
  before: PackedSurface, after: PackedSurface, plan: CorrectionPlan,
): Promise<CorrectionResult> {
  try {
    const request = snapshot(plan);
    if (!request) return { ok: false, reason: "invalid-plan" };
    try {
      return await run(before, after, request);
    } catch (error) {
      if (error instanceof Exhausted && error.limit !== "diagnostics") return { ok: false, reason: "limit" };
      return { ok: false, reason: "invalid-mesh" };
    }
  } catch {
    return { ok: false, reason: "invalid-plan" };
  }
}
