import type { Point } from "@prism3d/cad/analysis";
import type { MiniatureRecipe } from "@prism3d/cad/attachments";

export async function digest(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

// Original palm-sized nesting bird: off-centre head, asymmetric flanks,
// swelling breast and a short crest. The underside is a fan, not a hole.
const sides = 12;
const rings = [
  [0, 7, 6, 0], [3, 8, 7, 0], [7, 9, 7.5, 0.5], [11, 8, 7, 1],
  [14, 6, 5.5, 1.5], [17, 5, 4, 2.5], [20, 4, 3, 3], [22, 2, 1.75, 3],
] as const;

export function bird() {
  const points: Point[] = [[0, 0, 0]];
  const indices: number[] = [];
  for (const [z, x, y, shift] of rings) {
    const base = points.length;
    for (let i = 0; i < sides; i++) {
      const t = 2 * Math.PI * i / sides;
      const ripple = 1 + 0.055 * Math.sin(3 * t + z / 7);
      points.push([shift + x * Math.cos(t) * ripple, y * Math.sin(t) * ripple, z]);
      const a = base + i, b = base + (i + 1) % sides;
      if (base === 1) indices.push(0, b, a);
      else indices.push(a - sides, b - sides, b, a - sides, b, a);
    }
  }
  const top = points.push([3.25, 0.25, 23]) - 1;
  for (let i = 0; i < sides; i++) indices.push(top - sides + i, top - sides + (i + 1) % sides, top);
  return { points, indices };
}

// Pinch the two flanks to a known transverse width at the same X and Z.
export function pinched(width: number) {
  const mesh = bird();
  mesh.points[40] = [1, width / 2, 11];
  mesh.points[46] = [1, -width / 2, 11];
  return mesh;
}

// A recessed feather under the shoulder. The closest inner triangle
// does not correspond to the outer triangle at the bottom of the crease.
export function feather() {
  const mesh = bird();
  mesh.points[40] = [-0.2, 2.05, 12.075];
  mesh.points[41] = [-5.4, 5.7, 10.4];
  return mesh;
}

export async function fixture({ points, indices } = bird()) {
  const data = new DataView(new ArrayBuffer(8 + 12 * points.length + 4 * indices.length));
  data.setUint32(0, points.length, true);
  data.setUint32(4, indices.length / 3, true);
  points.flat().forEach((x, i) => data.setFloat32(8 + 4 * i, x, true));
  indices.forEach((x, i) => data.setUint32(8 + 12 * points.length + 4 * i, x, true));
  const bytes = new Uint8Array(data.buffer);
  const source = { bytes, errorMm: 0, sha256: await digest(bytes) };
  const recipe: MiniatureRecipe = {
    version: 1, sourceSha256: source.sha256, openingFace: 0,
    axis: { name: "bird/base", origin: [0, 0, 0], direction: [0, 0, -1] },
    thicknessMm: 1, toleranceMm: 0.25,
  };
  return { source, recipe };
}
