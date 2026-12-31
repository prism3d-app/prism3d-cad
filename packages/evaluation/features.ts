import type { Recipe, Repair } from "./protocol";
import type { SolidKernel } from "./solid";

type Point = { x: number; y: number; z: number };
type Params = Recipe["parameters"];
type Groove = {
  pitch: number; length: number; coverRadius: number; rootRadius: number;
  coverHalfWidth: number; rootHalfWidth: number; tolerance: number;
};

export interface FeatureKernel {
  revolve(shape: number, axis: { point: Point; direction: Point }, radians: number): number;
  pipe(profile: number, spine: number): number;
  loft(wires: number[], solid: boolean, ruled: boolean): number;
  draftPrism(face: number, x: number, y: number, z: number, angleDeg: number): number;
  threadGroove(origin: Point, axis: Point, groove: Groove): number;
  fillet(shape: number, edges: number[], radius: number): number;
  chamfer(shape: number, edges: number[], distance: number): number;
  shell(shape: number, faces: number[], thickness: number, tolerance: number, join?: number): number;
}

const point = (x: number, y: number, z = 0) => ({ x, y, z });

function wire(k: SolidKernel, points: Point[]) {
  return k.makeWire(points.map((a, i) => k.makeLineEdge(a, points[(i + 1) % points.length]!)));
}

function revolve(k: SolidKernel, p: Params) {
  const a = p["innerMm"]!, b = p["outerMm"]!, h = p["heightMm"]!, angle = p["angleDeg"]!;
  if (b - a < 0.001 || angle > 360) return;
  const section = wire(k, [point(a, 0), point(b, 0), point(b, 0, h), point(a, 0, h)]);
  const axis = { point: point(0, 0), direction: point(0, 0, 1) };
  return k.revolve(k.makeFace(section), axis, angle * Math.PI / 180);
}

function thread(k: SolidKernel, p: Params) {
  const radius = p["radiusMm"]!, pitch = p["pitchMm"]!, length = p["heightMm"]!;
  if (pitch < 0.25 || radius <= pitch || length < pitch || length > 6 * pitch) return;
  const groove = k.threadGroove(point(0, 0), point(0, 0, 1), {
    pitch, length, coverRadius: radius, rootRadius: radius - pitch / 2,
    coverHalfWidth: 0.35 * pitch, rootHalfWidth: 0.1 * pitch, tolerance: 1e-5,
  });
  return k.cut(k.makeCylinder(radius, length), groove);
}

function square(k: SolidKernel, side: number, z: number) {
  return wire(k, [point(0, 0, z), point(side, 0, z), point(side, side, z), point(0, side, z)]);
}

// Original block-letter F, with no font, SVG parser or external dependency.
function outline(k: SolidKernel, stroke: number, height: number) {
  const vertices = [[0, 0], [1, 0], [1, 2], [3, 2], [3, 3], [1, 3], [1, 4], [4, 4], [4, 5], [0, 5]];
  const contour = wire(k, vertices.map(([x, y]) => point(x! * stroke, y! * stroke)));
  return k.extrude(k.makeFace(contour), 0, 0, height);
}

export function constructProfile(k: SolidKernel, operation: string, p: Params) {
  const side = p["sideMm"]!, h = p["heightMm"]!;
  switch (operation) {
    case "solid.revolve": return revolve(k, p);
    case "solid.thread": return thread(k, p);
    case "solid.outline": return outline(k, p["strokeMm"]!, h);
    case "solid.sweep": {
      const spine = k.makeWire([k.makeLineEdge(point(0, 0), point(0, 0, h))]);
      return k.pipe(k.makeFace(square(k, side, 0)), spine);
    }
    case "solid.loft": return k.loft([square(k, side, 0), square(k, p["endMm"]!, h)], true, true);
    case "solid.taper": {
      const angle = p["angleDeg"]!;
      if (angle >= 90 || side - 2 * h * Math.tan(angle * Math.PI / 180) < 0.001) return;
      return k.draftPrism(k.makeFace(square(k, side, 0)), 0, 0, h, angle);
    }
    default: return;
  }
}

function selected(k: SolidKernel, stock: number, top: boolean, z: number) {
  return k.getSubShapes(stock, top ? "face" : "edge").filter(handle => {
    const b = k.getBoundingBox(handle);
    if (b.zmin !== z || b.zmax !== z) return false;
    return top || (b.ymin === 0 && b.ymax === 0);
  });
}

export function finish(k: SolidKernel, stock: number, recipe: Recipe, isBox: () => boolean): number | Repair {
  const { inputs, operation, parameters: p } = recipe;
  const location = { inputId: inputs[0]!.id, reference: inputs[0]!.references[0]! };
  const refuse = (reason: Repair["reason"]): Repair => ({ ...location, reason });
  const top = operation === "solid.shell";
  if (location.reference !== (top ? "stock/top" : "stock/top-front")) return refuse("missing-reference");
  const { xmax, ymax, zmax } = k.getBoundingBox(stock);
  const match = selected(k, stock, top, zmax);
  if (match.length === 0) return refuse("missing-reference");
  if (match.length !== 1) return refuse("ambiguous-reference");
  if (!isBox()) return refuse("invalid-feature");
  const wall = p["wallMm"]!;
  if (top) {
    if (Math.min(xmax - 2 * wall, ymax - 2 * wall, zmax - wall) < 0.001) return refuse("invalid-feature");
    return k.shell(stock, match, wall, 1e-6);
  }
  const size = p["radiusMm"] ?? p["distanceMm"]!;
  if (Math.min(ymax, zmax) - size < 0.001) return refuse("invalid-feature");
  return operation === "solid.fillet" ? k.fillet(stock, match, size) : k.chamfer(stock, match, size);
}
