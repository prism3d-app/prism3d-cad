import type { Point } from "@prism3d/cad/analysis";
import type { Mode, Tool } from "./draw-basis.ts";
import { height, scales, width, type Camera } from "./draw-render.ts";

export const crest = (ring: number, side = 0) => 2 + 100 * ring + side * 50;
export const radiusMm = 0.35;
// Place the midpoint of the asymmetric crests near X=0 at ring 145.
// Translate the Flatten plane with the source, not the mirror plane.
export const shiftX = (symmetry: Tool["symmetry"]) => symmetry === "mirror-x" ? -0.81 : 0;
export const flattenPlane = (symmetry: Tool["symmetry"]) => 9.85 + shiftX(symmetry);
export const brushes: Record<Mode, Tool["brush"]> = {
  draw: { kind: "draw", direction: [1, 0, 0], heightMm: 0.08 },
  grab: { kind: "grab", deltaMm: [0.045, 0, 0.02] },
  inflate: { kind: "inflate", distanceMm: 0.045 },
  deflate: { kind: "deflate", distanceMm: 0.016 },
  smooth: { kind: "smooth" },
  flatten: { kind: "flatten", normal: [1, 0, 0] },
};

// Independent of worker adjacency and GPU coefficients. Only meridian
// zero wraps around to slot 99; slot 50 has a different local star.
function ringVector(points: Float32Array, id: number, smooth: boolean): Point {
  const previous = (id - 2) % 100 === 0 ? id + 99 : id - 1;
  const ids = [id + 1, id + 101, id + 100, previous, previous - 100, id - 100];
  const component = (axis: number) => {
    const a = (axis + 1) % 3, b = (axis + 2) % 3;
    let sum = 0;
    for (const [i, p] of ids.entries()) {
      const q = ids[(i + 1) % ids.length]!;
      if (smooth) sum += points[3 * p + axis]!;
      else sum += (points[3 * p + a]! - points[3 * q + a]!) * (points[3 * p + b]! + points[3 * q + b]!);
    }
    return smooth ? sum / ids.length - points[3 * id + axis]! : sum;
  };
  const x = component(0), y = component(1), z = component(2);
  const divisor = smooth ? 1 : Math.hypot(x, y, z);
  return [x / divisor, y / divisor, z / divisor];
}

function delta(points: Float32Array, id: number, { brush, symmetry }: Tool, sign: number): Point {
  switch (brush.kind) {
    case "draw": return [sign * brush.heightMm, 0, 0];
    case "grab": return [sign * brush.deltaMm[0], brush.deltaMm[1], brush.deltaMm[2]];
    case "smooth": return ringVector(points, id, true);
    case "flatten": return [sign * flattenPlane(symmetry) - points[3 * id]!, 0, 0];
    case "inflate":
    case "deflate": {
      const [x, y, z] = ringVector(points, id, false);
      const d = brush.kind === "inflate" ? brush.distanceMm : -brush.distanceMm;
      return [x * d, y * d, z * d];
    }
  }
}

// The opposite selection is deliberately shorter. The source mask is
// NOT mirrored, so its half and full exclusions apply only on +X.
export function expectedWeight(ring: number, side: number) {
  if (side === 1) return Number(ring >= 133 && ring <= 157);
  if (ring < 125 || ring > 165 || ring === 146) return 0;
  return ring === 145 ? 0.5 : 1;
}

function meridian(points: Float32Array, tool: Tool, side: number) {
  const sign = side === 0 ? 1 : -1;
  return Array.from({ length: 45 }, (_, index) => {
    const ring = 123 + index, id = crest(ring, side);
    const [dx, dy, dz] = delta(points, id, tool, sign);
    const weight = expectedWeight(ring, side);
    const x = points[3 * id]!, y = points[3 * id + 1]!, z = points[3 * id + 2]!;
    return (path: Point[]) => {
      const distance = Math.min(radiusMm, ...path.map(([u, v, w]) => Math.hypot(sign * u - x, v - y, w - z)));
      const amount = weight * (1 - distance / radiusMm);
      const position: Point = [Math.fround(x + amount * dx), Math.fround(y + amount * dy), Math.fround(z + amount * dz)];
      if (Math.hypot(amount * dx, amount * dy, amount * dz) > 0.1) throw Error("Exceeded movement bound");
      return { id, position, movable: weight > 0 };
    };
  });
}

export function profile(points: Float32Array, tool: Tool) {
  const bands = [meridian(points, tool, 0)];
  if (tool.symmetry === "mirror-x") bands.push(meridian(points, tool, 1));
  return bands;
}

type Profile = ReturnType<typeof profile>;

// Check the oracle against the actual stored XYZ, including the component
// invisible in this orthographic projection. Disallow any remote changes.
export function verifyProfile(reference: Profile, path: Point[], candidate: Float32Array, moved: number[]) {
  const known = new Set<number>();
  for (const at of reference.flat()) {
    const { id, position, movable } = at(path);
    if (movable) known.add(id);
    if (position.some((v, i) => Math.abs(v - candidate[3 * id + i]!) > 0.000001)) throw Error("Cold position mismatch");
  }
  if (moved.some(id => !known.has(id))) throw Error("Moved masked or unselected vertex");
}

// Both endpoints can move vertically. Interpolate at pixel centres.
export function segment(edge: Int32Array, { focus, framing }: Camera, a: Point, b: Point) {
  if (b[2] <= a[2]) throw Error("Folded profile");
  const pixelsPerMm = scales[framing];
  const pixel = (z: number) => Math.round(height / 2 + (z - focus[1]) * pixelsPerMm);
  const end = Math.min(height, pixel(b[2]));
  for (let row = Math.max(0, pixel(a[2])); row < end; row++) {
    const z = (row + 0.5 - height / 2) / pixelsPerMm + focus[1];
    const t = (z - a[2]) / (b[2] - a[2]);
    const x = a[0] + t * (b[0] - a[0]);
    edge[row] = Math.round(width / 2 + (x - focus[0]) * pixelsPerMm);
  }
}

function fixedEdge(points: Float32Array, camera: Camera, slot: number) {
  const edge = new Int32Array(height);
  const at = (ring: number): Point => {
    const i = 3 * (crest(ring) + slot);
    return [points[i]!, 0, points[i + 2]!];
  };
  for (let i = 1; i < 500; i++) segment(edge, camera, at(i - 1), at(i));
  return edge;
}

// The extrema of each source ring are slots 0 and 50. The detail view
// is filled from the left edge; its 45-ring profile covers every row.
export function predictor(points: Float32Array, tool: Tool, camera: Camera) {
  const reference = profile(points, tool);
  const fixed = new Int32Array(height * 2);
  if (camera.framing === "whole") {
    fixed.set(fixedEdge(points, camera, 0));
    fixed.set(fixedEdge(points, camera, 50), height);
  }
  // Deflating the flatter -X side can expose slots 49 and 51. They
  // have identical XZ projections and are outside the selected strip.
  const neighbor = tool.symmetry === "mirror-x" ? fixedEdge(points, camera, 49) : null;
  return (path: Point[]) => {
    const outline = fixed.slice();
    for (const [side, band] of reference.entries()) {
      const edge = outline.subarray(side * height, (side + 1) * height);
      let previous = band[0]!(path).position;
      for (let i = 1; i < band.length; i++) {
        const next = band[i]!(path).position;
        segment(edge, camera, previous, next);
        previous = next;
      }
    }
    if (neighbor) {
      const left = outline.subarray(height);
      for (let i = 0; i < height; i++) left[i] = Math.min(left[i]!, neighbor[i]!);
    }
    return outline;
  };
}
