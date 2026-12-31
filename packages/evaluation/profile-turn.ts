import { leftDistance, type Edge, type Point, type Profile } from "./profile-wire";
import type { SolidKernel } from "./solid";

// Integrate the first moment over a triangle fan. The checked profile is
// convex and lies entirely on one side of the directed axis.
function moment(profile: Profile, axis: Edge) {
  const radius = (point: Point) => Math.abs(leftDistance(axis, point));
  const a = profile.edges[0]!.start;
  let sum = 0;
  for (const { start: b, end: c } of profile.edges) {
    const twiceArea = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    sum += twiceArea * (radius(a) + radius(b) + radius(c)) / 6;
  }
  const { hole } = profile;
  return hole ? sum - Math.PI * hole.radius ** 2 * radius(hole.center) : sum;
}

interface InnerWire {
  makeCircleEdge(center: Point, normal: Point, radius: number): number;
  addHolesInFace(face: number, wires: number[]): number;
}

function supportsHole(k: SolidKernel): k is SolidKernel & InnerWire {
  return "makeCircleEdge" in k && typeof k.makeCircleEdge === "function"
    && "addHolesInFace" in k && typeof k.addHolesInFace === "function";
}

function sectionFace(k: SolidKernel, { edges, hole }: Profile) {
  const wire = k.makeWire(edges.map(e => k.makeLineEdge(e.start, e.end)));
  const outer = k.makeFace(wire);
  if (!hole) return outer;
  if (!supportsHole(k)) return;
  const circle = k.makeCircleEdge(hole.center, { x: 0, y: 0, z: -1 }, hole.radius);
  return k.addHolesInFace(outer, [k.makeWire([circle])]);
}

export function revolveProfile(k: SolidKernel, profile: Profile, degrees: number) {
  const { axis, hole } = profile;
  if (!axis || !(degrees >= 0.01 && degrees <= 360)) return "unsupported";
  const face = sectionFace(k, profile);
  if (face === undefined) return "unsupported";
  if (!k.isValid(face)) return "failed";
  const x = axis.end.x - axis.start.x, y = axis.end.y - axis.start.y;
  const length = Math.hypot(x, y);
  const direction = { x: x / length, y: y / length, z: 0 };
  const radians = degrees * Math.PI / 180;
  const shape = k.revolve(face, { point: axis.start, direction }, radians);
  const count = profile.edges.length + Number(!!hole) + (degrees === 360 ? 0 : 2);
  if (k.getSubShapes(shape, "face").length !== count) return "failed";
  const expected = moment(profile, axis) * radians;
  return Math.abs(k.getVolume(shape) - expected) <= 0.001 ? shape : "failed";
}
