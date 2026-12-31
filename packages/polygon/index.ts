import { cross, dot, sub, vector, type Mesh, type Point } from "../analysis/geometry.ts";
import { edgeKey } from "../analysis/inspect.ts";
import { placePointMm, type Placement } from "../evaluation/protocol.ts";
import { fill, patch, type PatchEdit } from "./patch.ts";
import { checkBudget, corners, edgesOf, Region, surface, type Edge } from "./region.ts";
import { identity, result, type EditResult } from "./result.ts";

export { selectRegion, type Pick, type Edge, type Region } from "./region.ts";
export type { EditResult } from "./result.ts";
export { refineRegion, type DetailEdit, type DetailBudget, type DetailResult } from "./detail.ts";

export interface Primitive {
  kind: "box" | "octahedron";
  sizeMm: Point;
}

export function createPrimitive({ kind, sizeMm }: Primitive): Mesh {
  vector(sizeMm);
  if (sizeMm.some(x => x <= 0)) throw new RangeError("Expected positive size");
  const x = sizeMm[0] / 2, y = sizeMm[1] / 2, h = sizeMm[2];
  if (kind === "box") {
    return surface([
      [-x, -y, 0], [x, -y, 0], [x, y, 0], [-x, y, 0],
      [-x, -y, h], [x, -y, h], [x, y, h], [-x, y, h],
    ], [
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
    ]);
  }
  if (kind !== "octahedron") throw new RangeError("Unknown primitive");
  return surface([
    [0, 0, h], [0, 0, 0], [x, 0, h / 2], [0, y, h / 2], [-x, 0, h / 2], [0, -y, h / 2],
  ], [0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 2, 1, 3, 2, 1, 4, 3, 1, 5, 4, 1, 2, 5]);
}

type Matrix = Extract<Placement, { space: "local" }>["transform"];
type Weld = { kind: "weld"; keep: number; toleranceMm: number };
export type Edit = PatchEdit | Weld | { kind: "fill" } | { kind: "transform"; matrix: Matrix };

function transform(mesh: Mesh, region: Region, matrix: Matrix) {
  if (!Array.isArray(matrix) || matrix.length !== 12 || !Array.from(matrix).every(Number.isFinite)) {
    throw new RangeError("Expected a 3 × 4 transform");
  }
  const row = (i: number) => vector([matrix[i]!, matrix[i + 1]!, matrix[i + 2]!]);
  if (dot(row(0), cross(row(4), row(8))) <= 0n) throw new RangeError("Expected positive determinant");
  const points = [...mesh.points];
  for (const id of region.vertices) {
    points[id] = placePointMm({ space: "local", units: "mm", transform: matrix }, points[id]!);
  }
  return result(mesh, surface(points, mesh.indices));
}

function checkWeldBoundary(mesh: Mesh, pair: Edge) {
  const edges = edgesOf(mesh);
  if (edges.get(edgeKey(...pair))!.faces.length === 1) return;
  for (const { edge, faces } of edges.values()) {
    if (faces.length === 1 && pair.some(i => edge.includes(i))) {
      throw new RangeError("Cannot collapse interior edge onto boundary");
    }
  }
}

function weldEndpoints(mesh: Mesh, region: Region, { keep, toleranceMm }: Weld) {
  const pair = region.edges[0];
  if (region.edges.length !== 1 || !pair?.includes(keep)) throw new RangeError("Select one edge and endpoint");
  const drop = pair[0] === keep ? pair[1] : pair[0];
  const delta = sub(vector(mesh.points[keep]!), vector(mesh.points[drop]!));
  const [limit] = vector([toleranceMm, 0, 0]);
  if (limit <= 0n || dot(delta, delta) > limit * limit) throw new RangeError("Beyond weld tolerance");
  checkWeldBoundary(mesh, pair);
  return { keep, drop, pair };
}

function weld(mesh: Mesh, region: Region, edit: Weld) {
  const { keep, drop, pair } = weldEndpoints(mesh, region, edit);
  const compact = (i: number) => i > drop ? i - 1 : i;
  const vertices = identity(mesh.points.length).map((_, i) => pair.includes(i) ? null : compact(i));
  const indices: number[] = [];
  const faces = identity(mesh.indices.length / 3).map((_, face) => {
    const ids = corners(mesh, face);
    if (ids.includes(drop) && ids.includes(keep)) return null;
    const mapped = ids.includes(drop) ? null : indices.length / 3;
    indices.push(...ids.map(id => compact(id === drop ? keep : id)));
    return mapped;
  });
  const output = surface(mesh.points.filter((_, i) => i !== drop), indices);
  return result(mesh, output, faces, vertices);
}

export function editRegion(mesh: Mesh, region: Region, edit: Edit, maxFaces: number): EditResult {
  checkBudget(mesh.indices.length / 3, maxFaces);
  Region.check(mesh, region);
  switch (edit.kind) {
    case "transform": return transform(mesh, region, edit.matrix);
    case "extrude":
    case "inset": return patch(mesh, region, edit, maxFaces);
    case "fill": return fill(mesh, region, maxFaces);
    case "weld": return weld(mesh, region, edit);
    default: throw new RangeError("Unsupported polygon edit");
  }
}
