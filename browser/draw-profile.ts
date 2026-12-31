import type { Point } from "@prism3d/cad/analysis";
import type { Brush } from "@prism3d/cad/sculpt";
import type { Mode } from "./draw-basis.ts";
import { height, scales, width, type Camera } from "./draw-render.ts";

export const crest = (ring: number) => 2 + 100 * ring;
export const radiusMm = 0.35;
export const flattenPlane = 9.85;
export const brushes: Record<Mode, Brush> = {
  draw: { kind: "draw", direction: [1, 0, 0], heightMm: 0.08 },
  grab: { kind: "grab", deltaMm: [0.045, 0, 0.02] },
  inflate: { kind: "inflate", distanceMm: 0.045 },
  deflate: { kind: "deflate", distanceMm: 0.016 },
  smooth: { kind: "smooth" },
  flatten: { kind: "flatten", normal: [1, 0, 0] },
};

// Independent of worker adjacency and GPU coefficients. The six neighbours
// of meridian zero are known from the loft's winding, including wraparound.
function ringVector(points: Float32Array, id: number, smooth: boolean): Point {
  const ids = [id + 1, id + 101, id + 100, id + 99, id - 1, id - 100];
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

function delta(points: Float32Array, id: number, brush: Brush): Point {
  switch (brush.kind) {
    case "draw": return [brush.heightMm, 0, 0];
    case "grab": return brush.deltaMm;
    case "smooth": return ringVector(points, id, true);
    case "flatten": return [flattenPlane - points[3 * id]!, 0, 0];
    case "inflate":
    case "deflate": {
      const [x, y, z] = ringVector(points, id, false);
      const d = brush.kind === "inflate" ? brush.distanceMm : -brush.distanceMm;
      return [x * d, y * d, z * d];
    }
    case "stamp": throw Error("No stamp reference");
  }
}

export function profile(points: Float32Array, brush: Brush) {
  return Array.from({ length: 45 }, (_, index) => {
    const ring = 123 + index, id = crest(ring);
    const [dx, dy, dz] = delta(points, id, brush);
    const mask = ring === 146 ? 1 : ring === 145 ? 0.5 : 0;
    const x = points[3 * id]!, z = points[3 * id + 2]!;
    return (path: Point[]) => {
      const distance = Math.min(radiusMm, ...path.map(([u, , w]) => Math.hypot(u - x, w - z)));
      const amount = (1 - mask) * (1 - distance / radiusMm);
      const position: Point = [Math.fround(x + amount * dx), Math.fround(amount * dy), Math.fround(z + amount * dz)];
      if (Math.hypot(amount * dx, amount * dy, amount * dz) > 0.1) throw Error("Exceeded movement bound");
      return { id, position };
    };
  });
}

type Profile = ReturnType<typeof profile>;

// Check the oracle against the actual stored XYZ, including the component
// invisible in this orthographic projection. Disallow any remote changes.
export function verifyProfile(reference: Profile, path: Point[], candidate: Float32Array, moved: number[]) {
  const known = new Set<number>();
  for (const at of reference) {
    const { id, position } = at(path);
    known.add(id);
    if (position.some((v, i) => Math.abs(v - candidate[3 * id + i]!) > 0.000001)) throw Error("Cold position mismatch");
  }
  if (moved.some(id => !known.has(id))) throw Error("Unexpected off-crest motion");
}

// Both endpoints can move vertically. Interpolate at pixel centres.
function segment(edge: Int32Array, { focus, framing }: Camera, a: Point, b: Point) {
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

// On this 100-sided loft the extrema of each ring are slots 0 and 50.
// The detail view is filled from the left edge; its 45-ring profile
// covers every row. In the whole view only that band can change.
export function predictor(points: Float32Array, brush: Brush, camera: Camera) {
  const reference = profile(points, brush);
  const fixed = new Int32Array(height * 2);
  if (camera.framing === "whole") {
    for (const side of [0, 1]) {
      const edge = fixed.subarray(side * height, (side + 1) * height);
      const at = (ring: number): Point => {
        const i = 3 * (crest(ring) + side * 50);
        return [points[i]!, 0, points[i + 2]!];
      };
      for (let i = 1; i < 500; i++) segment(edge, camera, at(i - 1), at(i));
    }
  }
  return (path: Point[]) => {
    const edge = fixed.slice();
    let previous = reference[0]!(path).position;
    for (let i = 1; i < reference.length; i++) {
      const next = reference[i]!(path).position;
      segment(edge, camera, previous, next);
      previous = next;
    }
    return edge;
  };
}
