import { readMesh } from "../qualification/mesh.ts";
import { design, triangles, validSurfaceError, vector, type Point } from "./geometry.ts";
import {
  counts, Exhausted, inspectionLimits, invalidBudget, snapshotLimits, unchanged, validDigest, verifiedCopy,
} from "./packed.ts";
import { indexedClearance, indexedDeviation, indexedNearest, indexedProbes, type Surface } from "./indexed.ts";
import { planeVectors, sectionFaces, type Plane } from "./section.ts";

export interface PackedSurface {
  readonly bytes: Uint8Array;
  readonly errorMm: number;
  readonly sha256: string;
}

export type MeshQuery =
  | { kind: "nearest"; point: Point }
  | { kind: "clearance" | "deviation"; other: PackedSurface }
  | { kind: "section"; plane: Plane }
  | { kind: "probe"; faces: readonly number[] };

const baseCaps = {
  bytes: inspectionLimits.bytes, faces: inspectionLimits.faces, vertices: inspectionLimits.vertices,
  nodes: 8_000_000, candidates: 2_000_000, probes: 1024, reportBytes: inspectionLimits.reportBytes,
};
export const queryLimits = Object.freeze({ ...baseCaps, segments: 10_000, ambiguousFaces: inspectionLimits.faces });
type Resource = keyof typeof queryLimits;
type Budget = { readonly [K in Resource]: number };
export type QueryLimits = Pick<Budget, keyof typeof baseCaps> & Partial<Pick<Budget, "segments" | "ambiguousFaces">>;
type Snapshot = Exclude<MeshQuery, { kind: "section" }> | { kind: "section"; plane: ReturnType<typeof planeVectors> };
type Refused =
  | { ok: false; reason: "invalid-query" | "invalid-mesh" | "source-mismatch" }
  | { ok: false; reason: "limit"; limit: Resource };
type Work = Record<Resource, number>;
type Admission = Refused | { ok: true; work: Work };
export type PackedQueryResult = Refused | {
  ok: true;
  work: Budget;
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

function prepare(query: MeshQuery, work: Work, limits: Budget): Snapshot | Refused {
  switch (query?.kind) {
    case "section":
      // Every face is classified exactly once, including coplanar patches.
      work.candidates = work.faces;
      try { return { kind: query.kind, plane: planeVectors(query.plane) }; }
      catch { return { ok: false, reason: "invalid-query" }; }
    case "nearest":
      try { vector(query.point); }
      catch { return { ok: false, reason: "invalid-query" }; }
      return { kind: query.kind, point: [...query.point] };
    case "clearance":
    case "deviation": return addInput(work, query.other) ?? { kind: query.kind, other: query.other };
    case "probe": return checkProbes(query.faces, work, limits) ?? { kind: query.kind, faces: [...query.faces] };
    default: return { ok: false, reason: "invalid-query" };
  }
}

function budget(requested: QueryLimits): Budget {
  const { segments = queryLimits.segments, ambiguousFaces = queryLimits.ambiguousFaces } = requested ?? {};
  return { ...snapshotLimits<keyof typeof baseCaps>(requested, baseCaps), segments, ambiguousFaces };
}

function admit(source: PackedSurface, request: MeshQuery, limits: Budget) {
  const invalid = invalidBudget(limits, queryLimits);
  if (invalid) return over(invalid);
  const work = {
    bytes: 0, faces: 0, vertices: 0, nodes: 0, candidates: 0, probes: 0,
    segments: 0, ambiguousFaces: 0, reportBytes: 1024,
  };
  const query = addInput(work, source) ?? prepare(request, work, limits);
  if ("reason" in query) return query;
  for (const key of ["bytes", "faces", "vertices", "candidates", "reportBytes"] as const) {
    if (work[key] > limits[key]) return over(key);
  }
  return { ok: true as const, work, query };
}

/** Aggregate admission for every operand. No geometry copy, hash or index yet. */
export function admitPackedQuery(source: PackedSurface, query: MeshQuery, limits: QueryLimits): Admission {
  const result = admit(source, query, budget(limits));
  return result.ok ? { ok: true, work: result.work } : result;
}

function decode(bytes: Uint8Array, errorMm: number): Surface {
  const mesh = { ...design, errorMm, ...readMesh(bytes, queryLimits.bytes) };
  return { faces: triangles(mesh, queryLimits.faces), errorMm };
}

type Charge = (key: Resource, amount?: number) => void;

function run(query: Snapshot, sources: Surface[], charge: Charge) {
  const left = sources[0]!;
  switch (query.kind) {
    case "nearest": return indexedNearest(left, query.point, charge);
    case "clearance": return indexedClearance(left, sources[1]!, charge);
    case "deviation": return indexedDeviation(left, sources[1]!, charge);
    case "probe": return indexedProbes(left, query.faces, charge);
    case "section": {
      const report = sectionFaces(left.faces, left.errorMm, query.plane, key => {
        charge(key);
        // Compact JSON: six coordinates, face ID and syntax, or one ID and delimiter.
        charge("reportBytes", key === "segments" ? 224 : 8);
      });
      return { kind: query.kind, ...report };
    }
  }
}

function execute(query: Snapshot, copies: Uint8Array[], errors: number[], work: Work, limits: Budget): PackedQueryResult {
  try {
    const surfaces = copies.map((bytes, i) => decode(bytes, errors[i]!));
    const report = run(query, surfaces, (key, amount = 1) => {
      if (work[key] + amount > limits[key]) throw new Exhausted(key);
      work[key] += amount;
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
  const limits = budget(requested);
  const admission = admit(source, request, limits);
  if (!admission.ok) return admission;
  const { query } = admission;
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
