import { readMesh } from "../qualification/mesh.ts";

export type Point = readonly [number, number, number];
export const design = { space: "design", units: "mm" } as const;

/** Immutable, already placed. errorMm bounds surface displacement from the source. */
export interface Mesh {
  readonly space: "design";
  readonly units: "mm";
  readonly errorMm: number;
  readonly points: readonly Point[];
  readonly indices: readonly number[];
}

// Keep predicates exact for admitted binary coordinates (includes all in-range
// float32s). No welding or epsilon decisions about incidence, even on thin walls.
export type Vector = [bigint, bigint, bigint];
export const scale = 2 ** 160;
export const roundingMm = 1e-8;
export const maxFaces = 1024;
export const maxMeshBytes = 8 + 48 * maxFaces;

function coordinate(x: number): bigint {
  if (!Number.isFinite(x) || Math.abs(x) > 1e6 || !Number.isInteger(x * scale)) {
    throw new RangeError("Coordinate outside analysis range");
  }
  return BigInt(x * scale);
}

export function vector(p: Point): Vector {
  if (!Array.isArray(p) || p.length !== 3) throw new RangeError("Expected xyz triple");
  return [coordinate(p[0]), coordinate(p[1]), coordinate(p[2])];
}

export function sub(a: Vector, b: Vector): Vector {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function dot(a: Vector, b: Vector) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross([x, y, z]: Vector, [u, v, w]: Vector): Vector {
  return [y * w - z * v, z * u - x * w, x * v - y * u];
}

function vertex(points: Vector[], index: number) {
  if (!Number.isInteger(index) || !points[index]) throw new RangeError("Bad vertex index");
  return points[index];
}

function edgeVectors(corners: Vector[], normal: Vector) {
  return corners.map((start, i) => {
    const end = corners[(i + 1) % 3]!;
    const direction = sub(end, start);
    return { start, end, direction, inward: cross(normal, direction) };
  });
}

class Triangle {
  readonly corners: Vector[];
  readonly ids: number[];
  readonly face: number;
  readonly normal: Vector;
  readonly box;
  #edges?: ReturnType<typeof edgeVectors>;

  constructor(corners: Vector[], ids: number[], face: number) {
    this.corners = corners;
    this.ids = ids;
    this.face = face;
    const a = corners[0]!, b = corners[1]!, c = corners[2]!;
    this.normal = cross(sub(b, a), sub(c, a));
    if (!dot(this.normal, this.normal)) throw new RangeError(`Degenerate triangle ${face}`);
    this.box = [0, 1, 2].map(i => {
      const values = corners.map(p => p[i]!);
      return { min: values.reduce((x, y) => x < y ? x : y), max: values.reduce((x, y) => x > y ? x : y) };
    });
  }

  // Plane tests often settle every contact for a face. Keep the exact
  // edge vectors only on the face that needs them, never across edits.
  get edges() {
    return this.#edges ??= edgeVectors(this.corners, this.normal);
  }
}

export function triangle(corners: Vector[], ids: number[], face: number) {
  return new Triangle(corners, ids, face);
}

export type { Triangle };
export type Edge = Triangle["edges"][number];

export function boxDistanceSquared(a: Pick<Triangle, "box">, b: Pick<Triangle, "box">) {
  let sum = 0n;
  for (let i = 0; i < 3; i++) {
    const x = a.box[i]!, y = b.box[i]!;
    const gap = x.min > y.max ? x.min - y.max : y.min > x.max ? y.min - x.max : 0n;
    sum += gap * gap;
  }
  return sum;
}

export function validSurfaceError(errorMm: number) {
  return Number.isFinite(errorMm) && errorMm >= 0 && errorMm <= 1e6;
}

function checkFrame(mesh: Mesh) {
  if (mesh.space !== "design" || mesh.units !== "mm" || "transform" in mesh) {
    throw new RangeError("Expected design millimetres");
  }
  if (!validSurfaceError(mesh.errorMm)) {
    throw new RangeError("Invalid surface error");
  }
}

export function triangles(mesh: Mesh, faceLimit = maxFaces) {
  checkFrame(mesh);
  const { points, indices } = mesh;
  if (!Array.isArray(points) || !Array.isArray(indices) || !indices.length || indices.length % 3
    || indices.length > 3 * faceLimit || points.length > indices.length) {
    throw new RangeError("Invalid or excessive triangle counts");
  }
  const vertices = Array.from(points, vector);
  const faces = Array.from({ length: indices.length / 3 }, (_, i) => {
    const j = 3 * i;
    const ids = [indices[j]!, indices[j + 1]!, indices[j + 2]!];
    return triangle(ids.map(id => vertex(vertices, id)), ids, i);
  });
  if (new Set(indices).size !== points.length) throw new RangeError("Unused vertex");
  return faces;
}

/** Encode bounded, already placed geometry. Recheck the stored float32 mesh before adoption. */
export function encodeMesh(points: readonly Point[], indices: readonly number[]): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(8 + 12 * points.length + 4 * indices.length));
  view.setUint32(0, points.length, true);
  view.setUint32(4, indices.length / 3, true);
  points.flat().forEach((v, i) => view.setFloat32(8 + 4 * i, v, true));
  indices.forEach((v, i) => view.setUint32(8 + 12 * points.length + 4 * i, v, true));
  return new Uint8Array(view.buffer);
}

/** Decode a design-space mesh.xyz32.tri32.v1, not an unplaced source. */
export function decodeMesh(bytes: Uint8Array, errorMm: number): Mesh {
  const mesh = { ...design, errorMm, ...readMesh(bytes, maxMeshBytes) };
  triangles(mesh);
  return mesh;
}
