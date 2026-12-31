import { boxDistanceSquared, design, roundingMm, vector, type Point, type Triangle, type Vector } from "./geometry.ts";
import { faceGap, lengthMm, nearer, pointFace, type Squared } from "./distance.ts";
import { closest, cornerBound, index, lineTargets, pointBox, type Charge } from "./spatial.ts";
import { probe } from "./probes.ts";

export interface Surface {
  faces: Triangle[];
  errorMm: number;
}

type Tree = ReturnType<typeof index>;

function nearest(point: Vector, tree: Tree, charge: Charge) {
  const box = pointBox(point);
  return closest(tree, node => boxDistanceSquared(box, node), face => pointFace(point, face), charge);
}

export function indexedNearest(mesh: Surface, point: Point, charge: Charge) {
  const match = nearest(vector(point), index(mesh.faces), charge);
  return {
    ...design, kind: "nearest" as const, face: match.face,
    distanceMm: lengthMm(match.gap), errorMm: mesh.errorMm + roundingMm,
  };
}

export function indexedClearance(left: Surface, right: Surface, charge: Charge) {
  const tree = index(right.faces);
  let best: { gap: Squared; faceA: number; faceB: number } | undefined;
  // Visit the left in source order. The first exact zero is final once
  // all ties for that left face have been resolved on the right.
  for (const a of left.faces) {
    const hit = closest(tree, node => boxDistanceSquared(a, node), b => faceGap(a, b), charge);
    if (!best || nearer(hit.gap, best.gap)) best = { faceA: a.face, faceB: hit.face, gap: hit.gap };
    if (!best.gap.n) break;
  }
  return {
    ...design, kind: "clearance" as const, faceA: best!.faceA, faceB: best!.faceB,
    distanceMm: lengthMm(best!.gap), errorMm: left.errorMm + right.errorMm + roundingMm,
  };
}

function maximum(points: Vector[], target: Triangle) {
  const gaps = points.map(p => pointFace(p, target));
  return gaps.reduce((a, b) => nearer(a, b) ? b : a);
}

function directed(from: Surface, to: Surface, charge: Charge) {
  const tree = index(to.faces);
  const visited = new Set<number>();
  const errorMm = from.errorMm + to.errorMm + roundingMm;
  let sampled = 0, ceiling = 0;
  for (const face of from.faces) {
    face.ids.forEach((id, i) => {
      if (visited.has(id)) return;
      visited.add(id);
      const match = nearest(face.corners[i]!, tree, charge);
      sampled = Math.max(sampled, lengthMm(match.gap));
    });
    // As in deviation(), choose ONE convex target per source face. Its
    // maximum corner distance encloses the entire source face, even over holes.
    const best = closest(tree, cornerBound(face.corners), t => maximum(face.corners, t), charge);
    ceiling = Math.max(ceiling, lengthMm(best.gap));
  }
  return { lowerMm: Math.max(0, sampled - errorMm), upperMm: ceiling + errorMm, errorMm };
}

export function indexedDeviation(left: Surface, right: Surface, charge: Charge) {
  return {
    ...design, kind: "deviation" as const,
    forward: directed(left, right, charge), reverse: directed(right, left, charge),
  };
}

export function indexedProbes(mesh: Surface, ids: readonly number[], charge: Charge) {
  const tree = index(mesh.faces);
  const samples = ids.map(id => {
    const face = mesh.faces[id]!;
    const { thickness, gap } = probe(face, lineTargets(tree, face, charge));
    return { face: id, thickness: thickness ?? null, gap: gap ?? null };
  });
  return { ...design, kind: "probe" as const, samples, sourceErrorMm: mesh.errorMm, errorMm: roundingMm };
}
