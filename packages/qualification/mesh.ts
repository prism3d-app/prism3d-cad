export type Point = [number, number, number];

export function readMesh(bytes: Uint8Array, maxBytes: number) {
  if (bytes.length < 8 || bytes.length > maxBytes) throw new RangeError("Invalid fixture size");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vertices = view.getUint32(0, true);
  const faces = view.getUint32(4, true);
  if (!vertices || !faces || 8 + 12 * (vertices + faces) !== bytes.length) {
    throw new RangeError("Invalid fixture counts");
  }
  const points = Array.from({ length: vertices }, (_, i): Point => {
    const p = 8 + 12 * i;
    const xyz: Point = [view.getFloat32(p, true), view.getFloat32(p + 4, true), view.getFloat32(p + 8, true)];
    if (!xyz.every(Number.isFinite)) throw new RangeError(`Non-finite vertex ${i}`);
    return xyz;
  });
  const indices = Array.from({ length: faces * 3 }, (_, i) => {
    const index = view.getUint32(8 + 12 * vertices + 4 * i, true);
    if (index >= vertices) throw new RangeError(`Bad index at triangle ${Math.floor(i / 3)}`);
    return index;
  });
  return { points, indices };
}

function outgoingEdges(vertices: number, indices: number[]) {
  const edges = Array.from({ length: vertices }, () => new Set<number>());
  for (let i = 0; i < indices.length; i++) {
    const from = indices[i]!;
    const to = indices[i % 3 === 2 ? i - 2 : i + 1]!;
    if (edges[from]!.has(to)) throw new RangeError(`Repeated edge ${from} → ${to}`);
    edges[from]!.add(to);
  }
  return edges;
}

// Every oriented edge must have exactly one reverse. Traverse the adjacency
// to reject a detached component even if all its edges are paired.
export function checkTopology(vertices: number, indices: number[]) {
  const edges = outgoingEdges(vertices, indices);
  const visited = new Set([0]);
  for (const from of visited) {
    for (const to of edges[from]!) {
      if (!edges[to]!.has(from)) throw new RangeError(`Open edge ${from} → ${to}`);
      visited.add(to);
    }
  }
  if (visited.size !== vertices) throw new RangeError("Disconnected fixture");
  // Euler characteristic V - E + F with E = 3F / 2 for paired triangle edges.
  return vertices - indices.length / 6;
}

export function signedVolume(a: Point, b: Point, c: Point) {
  const [x, y, z] = a;
  const u = b[0] - x, v = b[1] - y, w = b[2] - z;
  const p = c[0] - x, q = c[1] - y, r = c[2] - z;
  const nx = v * r - w * q, ny = w * p - u * r, nz = u * q - v * p;
  if (nx === 0 && ny === 0 && nz === 0) throw new RangeError("Degenerate triangle");
  return (x * nx + y * ny + z * nz) / 6;
}
