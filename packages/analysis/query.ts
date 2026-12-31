import { readMesh } from "../qualification/mesh.ts";
import { design, triangles, validSurfaceError, vector, type Point } from "./geometry.ts";
import {
  counts, Exhausted, inspectionLimits, invalidBudget, snapshotLimits, unchanged, validDigest, verifiedCopy,
} from "./packed.ts";
import { indexedClearance, indexedDeviation, indexedNearest, indexedProbes, type Surface } from "./indexed.ts";
import type { Charge } from "./spatial.ts";

export interface PackedSurface {
  readonly bytes: Uint8Array;
  readonly errorMm: number;
  readonly sha256: string;
}

export type MeshQuery =
  | { kind: "nearest"; point: Point }
  | { kind: "clearance" | "deviation"; other: PackedSurface }
  | { kind: "probe"; faces: readonly number[] };

export const queryLimits = Object.freeze({
  bytes: inspectionLimits.bytes, faces: inspectionLimits.faces, vertices: inspectionLimits.vertices,
  nodes: 8_000_000, candidates: 2_000_000, probes: 1024, reportBytes: inspectionLimits.reportBytes,
});
type Resource = keyof typeof queryLimits;
export type QueryLimits = { readonly [K in Resource]: number };
type Refused =
  | { ok: false; reason: "invalid-query" | "invalid-mesh" | "source-mismatch" }
  | { ok: false; reason: "limit"; limit: Resource };
type Work = Record<Resource, number>;
type Admission = Refused | { ok: true; work: Work };
export type PackedQueryResult = Refused | {
  ok: true;
  work: QueryLimits;
  report: ReturnType<typeof run>;
};

function over(limit: Resource): Refused {
  return { ok: false, reason: "limit", limit };
}

function addInput(work: Work, source: PackedSurface): Refused | undefined {
  const size = source?.bytes?.byteLength;
  const header = counts(source?.bytes, size);
  if (!header || !validSurfaceError(source.errorMm)) return { ok: false, reason: "invalid-mesh" };
  if (!validDigest(source.sha256)) return { ok: false, reason: "source-mismatch" };
  work.bytes += size;
  work.faces += header.faces;
  work.vertices += header.vertices;
  return;
}

function checkProbes(ids: readonly number[], work: Work, limits: QueryLimits): Refused | undefined {
  if (!Array.isArray(ids) || !ids.length) return { ok: false, reason: "invalid-query" };
  if (ids.length > limits.probes) return over("probes");
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || id >= work.faces) return { ok: false, reason: "invalid-query" };
  }
  work.probes = ids.length;
  work.reportBytes += 256 * ids.length;
  return;
}

function checkQuery(query: MeshQuery, work: Work, limits: QueryLimits): Refused | undefined {
  switch (query?.kind) {
    case "nearest":
      try { vector(query.point); }
      catch { return { ok: false, reason: "invalid-query" }; }
      return;
    case "clearance":
    case "deviation": return addInput(work, query.other);
    case "probe": return checkProbes(query.faces, work, limits);
    default: return { ok: false, reason: "invalid-query" };
  }
}

/** Aggregate admission for every operand. No geometry copy, hash or index yet. */
export function admitPackedQuery(source: PackedSurface, query: MeshQuery, limits: QueryLimits): Admission {
  const invalid = invalidBudget(limits, queryLimits);
  if (invalid) return over(invalid);
  const work = { bytes: 0, faces: 0, vertices: 0, nodes: 0, candidates: 0, probes: 0, reportBytes: 1024 };
  const refusal = addInput(work, source) ?? checkQuery(query, work, limits);
  if (refusal) return refusal;
  for (const key of ["bytes", "faces", "vertices", "reportBytes"] as const) {
    if (work[key] > limits[key]) return over(key);
  }
  return { ok: true, work };
}

function decode(bytes: Uint8Array, errorMm: number): Surface {
  const mesh = { ...design, errorMm, ...readMesh(bytes, queryLimits.bytes) };
  return { faces: triangles(mesh, queryLimits.faces), errorMm };
}

function run(query: MeshQuery, sources: Surface[], charge: Charge) {
  const left = sources[0]!;
  switch (query.kind) {
    case "nearest": return indexedNearest(left, query.point, charge);
    case "clearance": return indexedClearance(left, sources[1]!, charge);
    case "deviation": return indexedDeviation(left, sources[1]!, charge);
    case "probe": return indexedProbes(left, query.faces, charge);
  }
}

function snapshotQuery(query: MeshQuery): MeshQuery {
  switch (query.kind) {
    case "nearest": return { kind: query.kind, point: [...query.point] };
    case "probe": return { kind: query.kind, faces: [...query.faces] };
    default: return { kind: query.kind, other: query.other };
  }
}

function execute(query: MeshQuery, copies: Uint8Array[], errors: number[], work: Work, limits: QueryLimits): PackedQueryResult {
  try {
    const surfaces = copies.map((bytes, i) => decode(bytes, errors[i]!));
    const report = run(query, surfaces, key => {
      if (work[key] >= limits[key]) throw new Exhausted(key);
      work[key]++;
    });
    return { ok: true, report, work };
  } catch (error) {
    if (error instanceof Exhausted) return over(error.limit);
    if (error instanceof RangeError) return { ok: false, reason: "invalid-mesh" };
    throw error;
  }
}

function currentCopies(inputs: PackedSurface[], views: PackedSurface[], copies: (Uint8Array | undefined)[]) {
  const verified: Uint8Array[] = [];
  for (const [i, copy] of copies.entries()) {
    if (!copy || !current(inputs[i]!, views[i]!, copy)) return;
    verified.push(copy);
  }
  return verified;
}

function current(source: PackedSurface, view: PackedSurface, copy: Uint8Array) {
  return source.bytes === view.bytes && source.sha256 === view.sha256
    && source.errorMm === view.errorMm && unchanged(view.bytes, copy);
}

/** One worker invocation; do not adopt a reply without checking the current revision. */
export async function queryPackedMesh(
  source: PackedSurface, request: MeshQuery, requested: QueryLimits,
): Promise<PackedQueryResult> {
  const limits = snapshotLimits(requested, queryLimits);
  const admission = admitPackedQuery(source, request, limits);
  if (!admission.ok) return admission;
  const query = snapshotQuery(request);
  const inputs = "other" in query ? [source, query.other] : [source];
  const views = inputs.map(({ bytes, errorMm, sha256 }) => ({ bytes, errorMm, sha256 }));
  const copies = await Promise.all(views.map(s => verifiedCopy(s.bytes, s.sha256)));
  if ("other" in query && (!("other" in request) || request.other !== query.other)) {
    return { ok: false, reason: "source-mismatch" };
  }
  const verified = currentCopies(inputs, views, copies);
  if (!verified) return { ok: false, reason: "source-mismatch" };
  return execute(query, verified, views.map(s => s.errorMm), admission.work, limits);
}
