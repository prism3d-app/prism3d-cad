import { design, scale, vector, type Point } from "../analysis/geometry.ts";
import { clearanceLower, socketReserveMm, storeFeature } from "./feature-storage.ts";
import type { makeFeature } from "./feature.ts";
import type { Key } from "./index.ts";
import type { frame } from "./seat.ts";

type Feature = ReturnType<typeof makeFeature>;
type Bounds = { low: number; high: number; spanMm: number; lowVertex: number; highVertex: number };
type Stored = ReturnType<typeof readPart>;
export type StoredPart = Stored["part"] & { sha256: string };
export type Oversize = Bounds & {
  id: string; side: "negative" | "positive"; axis: "x" | "y" | "z"; allowedMm: number; excessMm: number;
};

function bounds(points: readonly Point[], i: number): Bounds {
  const coordinates = points.map(p => p[i]!);
  const low = Math.min(...coordinates), high = Math.max(...coordinates);
  return { low, high, spanMm: high - low, lowVertex: coordinates.indexOf(low), highVertex: coordinates.indexOf(high) };
}

export function extent(part: Stored["part"], envelope: Point, side: Oversize["side"]) {
  const conflicts: Oversize[] = [];
  for (const [i, axis] of (["x", "y", "z"] as const).entries()) {
    const b = part.bounds[i]!, allowedMm = envelope[i]!;
    // Equality is allowed on the exact stored surface. Subtract on the
    // analysis grid so rounding a small overshoot to equality cannot pass.
    const [high, low, allowed] = vector([b.high, b.low, allowedMm]);
    const excess = high - low - allowed;
    if (excess > 0n) {
      conflicts.push({ id: part.id, side, axis, ...b, allowedMm, excessMm: Number(excess) / scale });
    }
  }
  return conflicts;
}

export function readPart(feature: Feature, id: string, basis: ReturnType<typeof frame>) {
  const { bytes, mesh, volumeMm3, stock, skin, wallLowerMm } = storeFeature(feature);
  const corners = skin.points.map(basis.local);
  const [u, v, w] = [bounds(corners, 0), bounds(corners, 1), bounds(corners, 2)];
  const part = {
    id, ...design, bytes, wallLowerMm, volumeMm3, bounds: [0, 1, 2].map(i => bounds(mesh.points, i)),
    widthMm: u.spanMm, heightMm: v.spanMm, depthMm: w.spanMm,
  };
  return { part, skin, stock, u, v, w };
}

function inside(key: Bounds, socket: Bounds, gap: number) {
  return key.low - socket.low >= gap && socket.high - key.high >= gap;
}

function located(key: Stored, socket: Stored, gap: number) {
  return key.w.low === 0 && socket.w.low === 0 && socket.w.high - key.w.high >= gap
    && inside(key.u, socket.u, gap) && inside(key.v, socket.v, gap);
}

function closeSize(part: Stored["part"], plan: Key, gap: number) {
  const deviation = Math.max(Math.abs(part.widthMm - plan.widthMm - 2 * gap),
    Math.abs(part.heightMm - plan.heightMm - 2 * gap), Math.abs(part.depthMm - plan.depthMm - gap));
  return deviation <= socketReserveMm;
}

export function checkFit(key: Stored, socket: Stored, plan: Key) {
  if (!located(key, socket, plan.clearanceMm)) return;
  if (!closeSize(key.part, plan, 0) || !closeSize(socket.part, plan, plan.clearanceMm + socketReserveMm)) return;
  if (Math.min(key.part.wallLowerMm, socket.part.wallLowerMm) < plan.minWallMm) return;
  // Parallel straight panels get closer only up to full insertion. Include
  // the closed tip and socket floor, but not the intentionally mating seats.
  const gap = Math.min(clearanceLower(key.skin, socket.skin), clearanceLower(key.skin, socket.stock));
  return gap >= plan.clearanceMm ? gap : undefined;
}
