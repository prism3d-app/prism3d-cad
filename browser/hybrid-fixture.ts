import { inspectMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import { createPrimitive, editRegion, selectRegion } from "@prism3d/cad/polygon";
import { sculpt } from "@prism3d/cad/sculpt";

function encode({ points, indices }: Mesh) {
  const view = new DataView(new ArrayBuffer(8 + 12 * points.length + 4 * indices.length));
  view.setUint32(0, points.length, true);
  view.setUint32(4, indices.length / 3, true);
  points.flat().forEach((v, i) => view.setFloat32(8 + 4 * i, v, true));
  indices.forEach((v, i) => view.setUint32(8 + 12 * points.length + 4 * i, v, true));
  return new Blob([view.buffer]);
}

// Only this planar box: OCCT duplicates corners across face-normal seams.
// Never weld nearby points or treat curved tessellations as exact.
export function plinth({ positions, indices }: { positions: Float32Array; indices: Uint32Array }) {
  const points: Point[] = [];
  const corners = new Map<string, number>();
  const faces = Array.from(indices, id => {
    const [x, y, z] = positions.subarray(3 * id, 3 * id + 3);
    const p: Point = [x!, y!, z!];
    if (!corners.has(String(p))) corners.set(String(p), points.push(p) - 1);
    return corners.get(String(p))!;
  });
  const mesh: Mesh = { points, indices: faces, space: "design", units: "mm", errorMm: 0 };
  if (points.length !== 8 || faces.length !== 36 || inspectMesh(mesh).volumeMm3 !== 2400) {
    throw Error("Expected the 24 × 20 × 5 mm plinth");
  }
  return encode(mesh);
}

export function miniature() {
  const foot = createPrimitive({ kind: "box", sizeMm: [16, 14, 5] });
  const cap = (m: Mesh) => selectRegion(m, { kind: "faces", ids: [2, 3] });
  const shoulder = editRegion(foot, cap(foot), { kind: "inset", distanceMm: 2 }, 64).mesh;
  const head = editRegion(shoulder, cap(shoulder), { kind: "extrude", offsetMm: [0, 0, 7] }, 64).mesh;
  const preview = sculpt(head, cap(head), head.points.map(p => p[2] < 12 ? 1 : 0), {
    centresMm: [[2, -5 / 3, 12], [-2, 5 / 3, 12]], radiusMm: 3, strength: 1,
    falloff: "smooth", symmetry: "none", detail: { splitAboveMm2: 36, maxDeviationMm: 0 },
    brush: { kind: "stamp", depthMm: 0.5, normal: [0, 0, 1], tangent: [1, 0, 0], minorRadiusMm: 2 },
  }, { maxFaces: 64, maxMoveMm: 1 });
  if (preview.moved.length !== 2) throw Error("Expected two raised tips");
  const original = encode(preview.mesh);
  const tips = selectRegion(preview.mesh, { kind: "faces", ids: preview.regionFaces });
  const raised = sculpt(preview.mesh, tips, preview.mask, {
    centresMm: [[2, -5 / 3, 12.5]], radiusMm: 1, strength: 1, falloff: "smooth",
    symmetry: "none", detail: null, brush: { kind: "grab", deltaMm: [0, 0, 0.5] },
  }, { maxFaces: 64, maxMoveMm: 0.5 });
  if (raised.moved.length !== 1) throw Error("Expected a single remote edit");
  return { original, edited: encode(raised.mesh) };
}

// Local straight-sided prism, placed flush against either seat.
export function cutter(diameter: number) {
  const points: Point[] = [], indices: number[] = [];
  for (let i = 0; i < 32; i++) {
    const angle = i * Math.PI / 16;
    const x = diameter / 2 * Math.cos(angle), y = diameter / 2 * Math.sin(angle);
    points.push([x, y, 0], [x, y, 2]);
    const a = 2 * i, b = (a + 2) % 64;
    indices.push(a, b, b + 1, a, b + 1, a + 1);
    if (i >= 2) indices.push(0, a, a - 2, 1, a - 1, a + 1);
  }
  return encode({ space: "design", units: "mm", points, indices, errorMm: 0 });
}
