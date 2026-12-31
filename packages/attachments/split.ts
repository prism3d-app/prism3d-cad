import { counts, unchanged, verifiedCopy } from "../analysis/packed.ts";
import { decodeMesh, encodeMesh, maxFaces, maxMeshBytes, vector, type Point } from "../analysis/geometry.ts";
import type { PackedSurface } from "../analysis/query.ts";
import { fields, hash, identifier, sha256 } from "../evaluation/protocol.ts";
import { validFrame } from "../manufacturing/plan.ts";
import { constructKey, positive } from "./feature.ts";
import type { Key } from "./index.ts";
import { frame, type Axis } from "./seat.ts";
import { checkFit, extent, readPart, socketReserveMm, type Oversize, type StoredPart } from "./split-checks.ts";

interface Binding {
  readonly bodyId: string;
  readonly revision: string;
  readonly sha256: string;
  readonly axis: Axis;
  readonly negativeId: string;
  readonly positiveId: string;
}

export type SplitSource = PackedSurface & Binding;
export interface SplitPlan extends Binding, Key {
  readonly version: 1;
  readonly envelopeMm: Point;
}

type Failure = "invalid-plan" | "invalid-mesh" | "stale" | "limit" | "unsupported-cut" | "fit";
export type SplitResult =
  | { ok: false; reason: Failure }
  | { ok: false; reason: "oversize"; conflicts: Oversize[] }
  | { ok: true; plan: SplitPlan; planSha256: string; clearanceLowerMm: number;
      negative: StoredPart; positive: StoredPart };

function validNames(p: Binding) {
  const ids = [p.bodyId, p.negativeId, p.positiveId];
  return ids.every(identifier) && new Set(ids).size === 3 && identifier(p.revision) && hash(p.sha256);
}

function validPlan(p: SplitPlan) {
  const keys = ["version", "bodyId", "revision", "sha256", "axis", "negativeId", "positiveId",
    "widthMm", "heightMm", "depthMm", "clearanceMm", "minWallMm", "maxFaces", "envelopeMm"];
  if (!fields(p, keys) || p.version !== 1 || !validNames(p)) return false;
  if (!fields(p.axis, ["name", "origin", "direction"])) return false;
  if (!validFrame(p.axis.name, p.axis.origin, p.axis.direction)) return false;
  vector(p.envelopeMm);
  positive(...p.envelopeMm, p.widthMm, p.heightMm, p.depthMm, p.clearanceMm, p.minWallMm);
  return Number.isInteger(p.maxFaces) && p.maxFaces > 0;
}

function current(source: SplitSource, plan: SplitPlan) {
  const keys = ["bodyId", "revision", "sha256", "negativeId", "positiveId"] as const;
  if (keys.some(k => source[k] !== plan[k])) return false;
  const { name, origin, direction } = source.axis;
  return validFrame(name, origin, direction) && name === plan.axis.name
    && origin.every((v, i) => v === plan.axis.origin[i]) && direction.every((v, i) => v === plan.axis.direction[i]);
}

function preflight(source: SplitSource, plan: SplitPlan): Failure | undefined {
  if (!validPlan(plan)) return "invalid-plan";
  if (!current(source, plan)) return "stale";
  const { bytes, errorMm } = source;
  if (bytes.byteLength > maxMeshBytes || plan.maxFaces > maxFaces) return "limit";
  const shape = counts(bytes, bytes.byteLength);
  if (!shape || errorMm !== 0) return "invalid-mesh";
  if (shape.faces > plan.maxFaces) return "limit";
  return;
}

function build(mesh: ReturnType<typeof decodeMesh>, plan: SplitPlan) {
  const { axis } = plan;
  const normal = axis.direction.findIndex(v => v !== 0);
  const z = axis.origin[normal]!;
  // Keep the shared plane exact. At |coordinate| <= 1024 mm, 0.000125 mm
  // leaves room for both independently rounded sides and arithmetic error.
  if (Math.fround(z) !== z || mesh.points.some(p => p.some(v => Math.abs(v) > 1024))) return;
  const { a, b } = constructKey(mesh, { ...plan, clearanceMm: plan.clearanceMm + socketReserveMm });
  const basis = frame(axis);
  return {
    negative: readPart(a, plan.negativeId, basis, encodeMesh(a.body.points, a.body.indices)),
    positive: readPart(b, plan.positiveId, basis, encodeMesh(b.body.points, b.body.indices)),
  };
}

async function evaluate(mesh: ReturnType<typeof decodeMesh>, plan: SplitPlan): Promise<SplitResult> {
  const pair = build(mesh, plan);
  if (!pair) return { ok: false, reason: "unsupported-cut" };
  const { negative, positive } = pair;
  const clearanceLowerMm = checkFit(negative, positive, plan);
  if (clearanceLowerMm === undefined) return { ok: false, reason: "fit" };
  const conflicts = [...extent(negative.part, plan.envelopeMm, "negative"),
    ...extent(positive.part, plan.envelopeMm, "positive")];
  if (conflicts.length) return { ok: false, reason: "oversize", conflicts };
  const [planSha256, a, b] = await Promise.all([
    sha256(new TextEncoder().encode(JSON.stringify(plan))),
    sha256(negative.part.bytes), sha256(positive.part.bytes),
  ]);
  return { ok: true, plan, planSha256, clearanceLowerMm,
    negative: { ...negative.part, sha256: a }, positive: { ...positive.part, sha256: b } };
}

async function verified(source: SplitSource, plan: SplitPlan): Promise<SplitResult> {
  const view = source.bytes;
  const bytes = await verifiedCopy(view, plan.sha256);
  if (!bytes) return { ok: false, reason: "stale" };
  const intact = () => view === source.bytes && unchanged(view, bytes) && source.errorMm === 0 && current(source, plan);
  if (!intact()) return { ok: false, reason: "stale" };
  let mesh;
  try {
    mesh = decodeMesh(bytes, 0);
  } catch {
    return { ok: false, reason: "invalid-mesh" };
  }
  try {
    const result = await evaluate(mesh, plan);
    return intact() ? result : { ok: false, reason: "stale" };
  } catch {
    return { ok: false, reason: "unsupported-cut" };
  }
}

/** One disposable invocation. The negative side owns the key. Recheck the
 * host's revision, datum, plan and authority before adopting both halves. */
export async function splitForEnvelope(source: SplitSource, request: SplitPlan): Promise<SplitResult> {
  try {
    const reason = preflight(source, request);
    if (reason) return { ok: false, reason };
    return await verified(source, structuredClone(request));
  } catch {
    return { ok: false, reason: "invalid-plan" };
  }
}
