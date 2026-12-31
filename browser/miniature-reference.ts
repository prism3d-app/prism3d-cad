import { decodeMesh, inspectMesh, sectionMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import type { MiniatureResult } from "@prism3d/cad/attachments";
import { digest } from "./miniature-fixture.ts";

// Independent binary64 control on these well-conditioned, disjoint fixtures.
// Minimize over vertices projected into triangles and every closed segment pair.
function delta(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot(a: Point, b: Point) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function add(a: Point, b: Point, t: number): Point {
  return [a[0] + t * b[0], a[1] + t * b[1], a[2] + t * b[2]];
}

function clamp(t: number) {
  return Math.max(0, Math.min(1, t));
}

function segments(a: Point, b: Point, c: Point, d: Point) {
  const u = delta(b, a), v = delta(d, c), w = delta(a, c);
  const uu = dot(u, u), vv = dot(v, v), uv = dot(u, v), uw = dot(u, w), vw = dot(v, w);
  const det = uu * vv - uv * uv;
  let s = det > 0 ? clamp((uv * vw - vv * uw) / det) : 0;
  const t = clamp((uv * s + vw) / vv);
  s = clamp((uv * t - uw) / uu);
  return Math.hypot(...add(add(w, u, s), v, -t));
}

function interior(p: Point, face: Point[]) {
  const a = face[0]!, u = delta(face[1]!, a), v = delta(face[2]!, a), w = delta(p, a);
  const uu = dot(u, u), vv = dot(v, v), uv = dot(u, v);
  const det = uu * vv - uv * uv;
  const s = (vv * dot(u, w) - uv * dot(v, w)) / det;
  const t = (uu * dot(v, w) - uv * dot(u, w)) / det;
  if (s < 0 || t < 0 || s + t > 1) return Infinity;
  return Math.hypot(...add(add(w, u, -s), v, -t));
}

function distance(a: Point[], b: Point[]) {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    best = Math.min(best, interior(a[i]!, b), interior(b[i]!, a));
    for (let j = 0; j < 3; j++) {
      best = Math.min(best, segments(a[i]!, a[(i + 1) % 3]!, b[j]!, b[(j + 1) % 3]!));
    }
  }
  return best;
}

function triangle(mesh: Mesh, i: number) {
  return mesh.indices.slice(3 * i, 3 * i + 3).map(k => mesh.points[k]!);
}

// Solve in YZ directly, without the SDK's plane classification or segments.
function chord(mesh: Mesh) {
  const x: number[] = [];
  for (let i = 0; i < mesh.indices.length / 3; i++) {
    const face = triangle(mesh, i), a = face[0]!;
    const u = delta(face[1]!, a), v = delta(face[2]!, a);
    const det = u[1] * v[2] - u[2] * v[1];
    if (det === 0) continue;
    const s = ((0.35 - a[1]) * v[2] - (9 - a[2]) * v[1]) / det;
    const t = ((9 - a[2]) * u[1] - (0.35 - a[1]) * u[2]) / det;
    if (s > 0 && t > 0 && s + t < 1) x.push(a[0] + s * u[0] + t * v[0]);
  }
  return x.sort((a, b) => a - b);
}

// Transverse section at z=9: one outer and one inner ring. Read their
// intersections with y=0.35 for independent dimension checks.
function section(mesh: Mesh) {
  const cut = sectionMesh(mesh, { origin: [0, 0, 9], normal: [0, 0, 1] });
  if (!cut.complete || cut.segments.length !== 48) throw Error("Incomplete bird section");
  const x: number[] = [];
  for (const { start: a, end: b } of cut.segments) {
    if ((a[1] > 0.35) === (b[1] > 0.35)) continue;
    x.push(a[0] + (b[0] - a[0]) * (0.35 - a[1]) / (b[1] - a[1]));
  }
  x.sort((a, b) => a - b);
  const expected = chord(mesh);
  if (x.length !== 4 || expected.length !== 4 || x.some((v, i) => Math.abs(v - expected[i]!) > 1e-8)) {
    throw Error("Section does not match transverse chord");
  }
  return x;
}

function scanWall(outer: Point[][], inner: Point[][]) {
  let minimum = Infinity, paired = Infinity, maximum = 0;
  for (const [i, a] of outer.entries()) {
    const reversed = inner[i]!;
    const corresponding = [reversed[0]!, reversed[2]!, reversed[1]!];
    for (const [k, p] of a.entries()) maximum = Math.max(maximum, Math.hypot(...delta(p, corresponding[k]!)));
    for (const [j, b] of inner.entries()) {
      const gap = distance(a, b);
      minimum = Math.min(minimum, gap);
      if (i === j) paired = Math.min(paired, gap);
    }
  }
  return { minimum, paired, maximum };
}

function encloses(bound: number, measurement: number) {
  return bound >= measurement && bound - measurement <= 2e-8;
}

export async function control(original: Uint8Array, reply: Extract<MiniatureResult, { ok: true }>) {
  const { output, lineage, wall } = reply;
  const mesh = decodeMesh(output.bytes, 0), source = decodeMesh(original, 0);
  if (await digest(output.bytes) !== output.sha256 || inspectMesh(mesh).volumeMm3 === null) {
    throw Error("Invalid readback");
  }
  const n = lineage.retained.length;
  const outer = lineage.retained.map((f, i) => {
    const face = triangle(mesh, i);
    if (JSON.stringify(face) !== JSON.stringify(triangle(source, f))) throw Error("Exterior changed");
    return face;
  });
  const inner = lineage.retained.map((_, i) => triangle(mesh, i + n));
  const { minimum, paired, maximum } = scanWall(outer, inner);
  const witness = distance(outer[lineage.retained.indexOf(wall.outerFace)]!, inner[lineage.retained.indexOf(wall.innerFace)]!);
  if (Math.abs(witness - minimum) > 1e-8 || !encloses(minimum, wall.lowerMm) || !encloses(wall.upperMm, maximum)) {
    throw Error("Wrong wall witness");
  }
  return { minimum, paired, section: section(mesh) };
}
