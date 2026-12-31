import { triangles, type Mesh, type Point, type Triangle } from "../analysis/geometry.ts";
import { add, closest, dot, mirror, scale, SculptError, unit, type Brush, type Stroke } from "./stroke.ts";

function vertexNormal(star: Triangle[]): Point {
  const sum = (axis: number) => Number(star.reduce((n, f) => n + f.normal[axis]!, 0n));
  return unit([sum(0), sum(1), sum(2)]);
}

function smooth(point: Local["point"], id: number, star: Triangle[]) {
  const neighbours = new Set(star.flatMap(f => f.ids));
  neighbours.delete(id);
  const origin = point(id);
  const mean = (axis: number) => {
    let sum = 0;
    for (const i of neighbours) sum += point(i)[axis]! - origin[axis]!;
    return sum / neighbours.size;
  };
  return [mean(0), mean(1), mean(2)] as const;
}

interface Local {
  point: (id: number) => Point;
  id: number;
  star: Triangle[];
}

function displacement(local: Local, brush: Brush, offset: Point, reflected: boolean): Point {
  const orient = (p: Point) => reflected ? mirror(p) : p;
  switch (brush.kind) {
    case "draw": return scale(orient(brush.direction), brush.heightMm);
    case "grab": return orient(brush.deltaMm);
    case "inflate":
    case "deflate": return scale(vertexNormal(local.star), brush.kind === "inflate" ? brush.distanceMm : -brush.distanceMm);
    case "flatten": return scale(orient(brush.normal), -dot(offset, brush.normal));
    case "smooth": return smooth(local.point, local.id, local.star);
    case "stamp": {
      const normal = vertexNormal(local.star);
      if (dot(normal, orient(brush.normal)) < 0.5) throw new SculptError("surface");
      return scale(normal, brush.depthMm);
    }
  }
}

export function move(local: Local, stroke: Stroke, mask: number) {
  const p = local.point(local.id);
  const direct = closest(p, stroke);
  const reflected = stroke.symmetry === "mirror-x" ? closest(mirror(p), stroke) : undefined;
  const other = reflected?.weight ?? 0;
  const weight = Math.max(direct.weight, other) * stroke.strength * (1 - mask);
  if (!weight) return p;
  // Use the stronger hit once. Equal hits average vectors so the mirror
  // plane cannot acquire a normal displacement from mirrored grab/draw.
  let delta: Point = [0, 0, 0];
  if (direct.weight >= other) delta = displacement(local, stroke.brush, direct.offset, false);
  if (reflected && other >= direct.weight) {
    const opposite = displacement(local, stroke.brush, reflected.offset, true);
    delta = other === direct.weight ? scale(add(delta, opposite), 0.5) : opposite;
  }
  return add(p, scale(delta, weight));
}

export function vertexStars(faces: Triangle[]) {
  const stars: Triangle[][] = [];
  for (const face of faces) {
    for (const id of face.ids) (stars[id] ??= []).push(face);
  }
  return stars;
}

export function displace(mesh: Mesh, active: Set<number>, weights: readonly number[], stroke: Stroke) {
  return displaceAll(mesh, triangles(mesh), active, weights, stroke);
}

export function displaceAll(
  mesh: Mesh, faces: Triangle[], active: Set<number>, weights: readonly number[], stroke: Stroke,
) {
  const stars = vertexStars(faces);
  return mesh.points.map((point, id) => {
    const star = stars[id]!;
    // A shared boundary vertex would move an unselected triangle.
    if (weights[id] === 1 || !star.every(f => active.has(f.face))) return point;
    return move({ point: i => mesh.points[i]!, id, star }, stroke, weights[id]!);
  });
}
