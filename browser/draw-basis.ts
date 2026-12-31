import type { Point } from "@prism3d/cad/analysis";
import type { Brush, Stroke } from "@prism3d/cad/sculpt";

export type Mode = Exclude<Brush["kind"], "stamp">;
export type Tool = { brush: Exclude<Brush, { kind: "stamp" }>; symmetry: Stroke["symmetry"] };
export type Basis = { weights: Float32Array; vectors: Float32Array | null };

export function needsVectors(mode: Mode) {
  return mode === "inflate" || mode === "deflate" || mode === "smooth";
}

// Only complete selected stars can be movable. Keep the neighbourhood
// scratch proportional to the selected faces, not the whole drawing.
function neighbours(indices: Uint32Array, selection: readonly number[], weights: Float32Array) {
  const stars = new Map<number, [number, number][]>();
  for (const face of selection) {
    const at = (i: number) => indices[3 * face + i % 3]!;
    for (let i = 0; i < 3; i++) {
      const id = at(i);
      if (!weights[id]) continue;
      const star = stars.get(id) ?? [];
      star.push([at(i + 1), at(i + 2)]);
      stars.set(id, star);
    }
  }
  return stars;
}

type Offset = (index: number) => Point;

function normal(star: [number, number][], offset: Offset): Point {
  // Cross products already include area. Do not average unit shading normals.
  let x = 0, y = 0, z = 0;
  for (const [i, j] of star) {
    const [a, b, c] = offset(i), [u, v, w] = offset(j);
    x += b * w - c * v;
    y += c * u - a * w;
    z += a * v - b * u;
  }
  const length = Math.hypot(x, y, z);
  if (!length) throw Error("Undefined display normal");
  return [x / length, y / length, z / length];
}

function smoothing(star: [number, number][], offset: Offset): Point {
  const ids = new Set(star.flat());
  let x = 0, y = 0, z = 0;
  for (const id of ids) {
    const [a, b, c] = offset(id);
    x += a;
    y += b;
    z += c;
  }
  return [x / ids.size, y / ids.size, z / ids.size];
}

export function coefficients(
  mode: Mode, points: Float32Array, indices: Uint32Array, selected: readonly number[], weights: Float32Array,
) {
  if (!needsVectors(mode)) return null;
  const vectors = new Float32Array(points.length);
  for (const [id, star] of neighbours(indices, selected, weights)) {
    const diff = (i: number, k: number) => points[3 * i + k]! - points[3 * id + k]!;
    const offset: Offset = i => [diff(i, 0), diff(i, 1), diff(i, 2)];
    const vector = mode === "smooth" ? smoothing(star, offset) : normal(star, offset);
    if (!vector.every(Number.isFinite)) throw Error("Invalid display coefficient");
    vectors.set(vector, 3 * id);
  }
  return vectors;
}
