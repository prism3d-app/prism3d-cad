import { cross, dot, sub, triangles, vector, type Mesh, type Point, type Triangle } from "../analysis/geometry.ts";
import { incidence, inspectMesh } from "../analysis/inspect.ts";
import { validFrame, validOpening } from "../manufacturing/plan.ts";
import type { InterfacePlan } from "./index.ts";
import { patch, uniqueSeat } from "./patch.ts";

export interface Seat {
  readonly name: string;
  readonly origin: Point;
  readonly inward: Point;
}

export function anchorSeat(anchor: InterfacePlan["anchor"]): Seat | undefined {
  if (anchor.kind === "pocket" && validOpening(anchor)) {
    const axis = anchor.inward.findIndex(x => x !== 0);
    const floor = anchor.mouth[axis]! + anchor.inward[axis]! * anchor.depthMm;
    if (Math.abs(floor) > 1e6) return;
    return { name: anchor.name, origin: anchor.mouth, inward: anchor.inward };
  }
  if (anchor.kind === "seat" && validFrame(anchor.name, anchor.origin, anchor.inward)) return anchor;
  return;
}

export function separateExtents(mesh: Mesh, seat: Seat, gauge: Mesh) {
  const { depth } = frame(seat);
  const depths = gauge.points.map(depth);
  const end = Math.max(...depths);
  return Math.min(...depths) < 0 && mesh.points.some(p => depth(p) > end);
}

function interior(mesh: Mesh, origin: Point) {
  const faces = triangles(mesh);
  const p = vector(origin);
  // Points on an internal diagonal are fine; points on an outer edge are not.
  for (const { edge: [a, b], faces: adjacent } of incidence(faces).edges.values()) {
    if (adjacent.length !== 1) continue;
    const x = sub(p, vector(mesh.points[a]!)), y = sub(p, vector(mesh.points[b]!));
    if (dot(x, y) <= 0n && cross(x, y).every(t => t === 0n)) return false;
  }
  return faces.some(f => f.edges.every(e => dot(e.inward, sub(p, e.start)) >= 0n));
}

export function frame({ origin, inward }: Seat) {
  const axis = inward.findIndex(x => x !== 0);
  const depth = (p: Point) => (p[axis]! - origin[axis]!) * inward[axis]!;
  return { depth, axis };
}

// Removing a valid annular seat leaves the pocket (wall + floor) and
// the stock exterior. A second short component is ambiguous, not a match.
function pocketFaces(mesh: Mesh, rest: Triangle[], seat: Seat, depthMm: number) {
  const { components } = inspectMesh(patch(mesh, rest));
  if (components.length !== 2) return;
  const { depth } = frame(seat);
  const shallow = components.filter(group => group.every(i =>
    rest[i]!.ids.every(id => depth(mesh.points[id]!) <= depthMm)));
  if (shallow.length !== 1) return;
  return shallow[0]!.map(id => rest[id]!);
}

function partition(mesh: Mesh, seat: Seat) {
  const { depth } = frame(seat);
  const depths = mesh.points.map(depth);
  if (Math.min(...depths) !== 0) return;
  const plane: Triangle[] = [], rest: Triangle[] = [];
  for (const face of triangles(mesh)) {
    if (face.ids.every(i => !depths[i])) plane.push(face);
    else rest.push(face);
  }
  if (plane.length) return { plane, rest };
  return;
}

export function resolve(mesh: Mesh, seat: Seat, depthMm: number | null) {
  const parts = partition(mesh, seat);
  if (!parts) return;
  const { plane, rest } = parts;
  const flat = patch(mesh, plane);
  if (!uniqueSeat(flat, depthMm !== null)) return;
  if (depthMm === null) return interior(flat, seat.origin) ? plane : undefined;
  const pocket = pocketFaces(mesh, rest, seat, depthMm);
  return pocket && plane.concat(pocket);
}
