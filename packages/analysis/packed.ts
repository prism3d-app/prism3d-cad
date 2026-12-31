import { readMesh } from "../qualification/mesh.ts";
import { sha256 } from "../evaluation/protocol.ts";
import { design, triangles, validSurfaceError, type Triangle } from "./geometry.ts";
import { inspectFaces, type inspectMesh } from "./inspect.ts";

const vertices = 60_000, faces = 100_000;

/** Hard per-inspection ceilings, not an execution grant or a resident-memory estimate. */
export const inspectionLimits = Object.freeze({
  bytes: 8 + 12 * (vertices + faces),
  vertices,
  faces,
  adjacency: 12 * faces,
  valence: 1024,
  projectedPairs: 64_000_000,
  candidatePairs: 2_000_000,
  diagnostics: 4_096,
  diagnosticIds: 120_000,
  reportBytes: 2_400_000,
});

export type InspectionLimits = { readonly [K in keyof typeof inspectionLimits]: number };
type Resource = keyof InspectionLimits;
type Refused = { ok: false; reason: "invalid-mesh" | "source-mismatch" } | { ok: false; reason: "limit"; limit: Resource };
type Admission = { ok: true; bytes: number; vertices: number; faces: number; adjacency: number; reportBytes: number };
export type PackedInspection = Refused | {
  ok: true;
  report: ReturnType<typeof inspectMesh>;
  work: InspectionLimits;
};

function over(limit: Resource): Refused {
  return { ok: false, reason: "limit", limit };
}

export function invalidBudget<K extends string>(limits: Record<K, number>, ceilings: Record<K, number>) {
  for (const key of Object.keys(ceilings) as K[]) {
    const value = limits?.[key];
    if (!Number.isSafeInteger(value) || value < 0 || value > ceilings[key]) return key;
  }
  return;
}

export function fixedView(bytes: Uint8Array, length: number) {
  return bytes instanceof Uint8Array && bytes.buffer instanceof ArrayBuffer
    && !bytes.buffer.resizable && bytes.byteLength >= 8
    && (bytes.byteLength === 8 || bytes.byteLength === length);
}

export function counts(header: Uint8Array, bytes: number) {
  if (!fixedView(header, bytes)) return;
  const view = new DataView(header.buffer, header.byteOffset, 8);
  const vertices = view.getUint32(0, true), faces = view.getUint32(4, true);
  if (!vertices || !faces || vertices > 3 * faces || 8 + 12 * (vertices + faces) !== bytes) return;
  return { vertices, faces };
}

/** Check just the first eight bytes and the full source length before copying it. */
export function admitInspection(header: Uint8Array, bytes: number, limits: InspectionLimits): Admission | Refused {
  const invalid = invalidBudget(limits, inspectionLimits);
  if (invalid) return over(invalid);
  const shape = counts(header, bytes);
  if (!shape) return { ok: false, reason: "invalid-mesh" };
  const { vertices, faces } = shape;
  // One edge and vertex incident ID per corner, plus at most two neighbour
  // links per corner. Over-subscribed edges form stars, not cliques.
  // Compact JSON: reserve fixed fields and one face ID (up to six
  // digits), delimiter and possible component brackets per face.
  const admission = { bytes, vertices, faces, adjacency: 12 * faces, reportBytes: 1024 + 10 * faces };
  for (const key of ["bytes", "vertices", "faces", "adjacency", "reportBytes"] as const) {
    if (admission[key] > limits[key]) return over(key);
  }
  return { ok: true, ...admission };
}

export class Exhausted<K extends string> {
  readonly limit: K;

  constructor(limit: K) {
    this.limit = limit;
  }
}

export function inspectAdmitted(
  records: Triangle[], errorMm: number, limits: InspectionLimits, admitted: Admission,
): PackedInspection {
  const { vertices, faces, adjacency, reportBytes } = admitted;
  const work = {
    bytes: admitted.bytes, vertices, faces, adjacency, valence: 0, projectedPairs: 0,
    candidatePairs: 0, diagnostics: 0, diagnosticIds: 0, reportBytes,
  };
  function charge(key: Resource, amount: number) {
    if (amount > limits[key]) throw new Exhausted(key);
    work[key] = amount;
  }
  const report = inspectFaces(records, errorMm, {
    projected: count => charge("projectedPairs", count),
    candidate: () => charge("candidatePairs", work.candidatePairs + 1),
    valence: count => charge("valence", Math.max(work.valence, count)),
    diagnostic(ids) {
      charge("diagnostics", work.diagnostics + 1);
      charge("diagnosticIds", work.diagnosticIds + ids);
      charge("reportBytes", work.reportBytes + 96 + 8 * ids);
    },
  });
  return { ok: true, report, work };
}

export function unchanged(source: Uint8Array, snapshot: Uint8Array) {
  if (source.byteLength !== snapshot.byteLength) return false;
  for (let i = 0; i < snapshot.length; i++) if (source[i] !== snapshot[i]) return false;
  return true;
}

export function validDigest(expected: string) {
  return typeof expected === "string" && /^[0-9a-f]{64}$/.test(expected);
}

export async function verifiedCopy(bytes: Uint8Array, expectedSha256: string) {
  if (!validDigest(expectedSha256)) return;
  const snapshot = new Uint8Array(bytes);
  if (await sha256(snapshot) !== expectedSha256) return;
  return snapshot;
}

export function snapshotLimits<K extends string>(requested: Record<K, number>, ceilings: Record<K, number>) {
  const keys = Object.keys(ceilings) as K[];
  return Object.fromEntries(keys.map(k => [k, requested?.[k]])) as Record<K, number>;
}

/** Worker-side inspection of a placed mesh.xyz32.tri32.v1 byte view. */
export async function inspectPackedMesh(
  bytes: Uint8Array, errorMm: number, requested: InspectionLimits, expectedSha256: string,
): Promise<PackedInspection> {
  const limits = snapshotLimits(requested, inspectionLimits);
  const admission = admitInspection(bytes, bytes?.byteLength, limits);
  if (!admission.ok) return admission;
  if (!validSurfaceError(errorMm)) return { ok: false, reason: "invalid-mesh" };
  const snapshot = await verifiedCopy(bytes, expectedSha256);
  if (!snapshot || !unchanged(bytes, snapshot)) return { ok: false, reason: "source-mismatch" };
  try {
    const mesh = { ...design, errorMm, ...readMesh(snapshot, limits.bytes) };
    return inspectAdmitted(triangles(mesh, limits.faces), errorMm, limits, admission);
  } catch (error) {
    if (error instanceof Exhausted) return over(error.limit);
    if (error instanceof RangeError) return { ok: false, reason: "invalid-mesh" };
    throw error;
  }
}
