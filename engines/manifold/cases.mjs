// Original convex prisms, ordered counterclockwise viewed from +Z.
export function prism(outline, bottom, top) {
  const n = outline.length;
  const vertices = [bottom, top].flatMap(z => outline.flatMap(([x, y]) => [x, y, z]));
  const faces = [];
  for (let i = 1; i < n - 1; i++) faces.push(0, i + 1, i, n, n + i, n + i + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    faces.push(i, j, n + j, i, n + j, n + i);
  }
  const bytes = Buffer.alloc(8 + 4 * (vertices.length + faces.length));
  bytes.writeUInt32LE(2 * n);
  bytes.writeUInt32LE(faces.length / 3, 4);
  vertices.forEach((v, i) => bytes.writeFloatLE(v, 8 + i * 4));
  faces.forEach((v, i) => bytes.writeUInt32LE(v, 8 + (vertices.length + i) * 4));
  return bytes;
}

export function box(x, y, z, dx = 1, dy = 1, dz = 1) {
  return prism([[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy]], z, z + dz);
}

// The clipped corner removes 0.5 mm² from a 4 × 3 rectangle. Volume 23 mm³.
const stock = prism([[0, 0], [4, 0], [4, 2], [3, 3], [0, 3]], 0, 2);
const placed = box(-1, 1, -1, 2, 1, 4);
// Native sees placed mm. The browser must derive the same vertices in the
// same order: rotating the starting corner would change the cap diagonals.
const local = prism([[0, 0.1], [0, -0.1], [0.1, -0.1], [0.1, 0.1]], -0.1, 0.3);
const placement = { space: "local", units: "cm", transform: [0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0] };
const open = stock.subarray(0, -12);
const damaged = Buffer.from(open);
damaged.writeUInt32LE(stock.readUInt32LE(4) - 1, 4);
const inverted = Buffer.from(stock);
for (let i = 8 + stock.readUInt32LE(0) * 12; i < stock.length; i += 12) {
  inverted.writeUInt32LE(stock.readUInt32LE(i + 4), i);
  inverted.writeUInt32LE(stock.readUInt32LE(i), i + 4);
}

export const cases = [
  { operation: "union", volume: 29, bounds: [-1, 0, -1, 4, 3, 3] },
  { operation: "difference", volume: 21, bounds: [0, 0, 0, 4, 3, 2] },
  { operation: "intersection", volume: 2, bounds: [0, 1, 0, 1, 2, 2] },
  { operation: "union", tool: box(5, 0, 0), reason: "disjoint" },
  { operation: "union", tool: box(4, 2, 2), reason: "contact-only" },
  { operation: "union", tool: box(4, 0, 0), reason: "contact-only" },
  { operation: "intersection", tool: box(5, 0, 0), reason: "empty-result" },
  { operation: "difference", tool: box(1, -1, -1, 1, 5, 4), reason: "disconnected-result" },
  { operation: "union", part: damaged, reason: "invalid-mesh" },
  { operation: "union", part: inverted, reason: "invalid-mesh" },
].map(test => ({
  ...test, part: test.part ?? stock, tool: test.tool ?? placed, local: test.tool ? null : { bytes: local, placement },
}));

const cube = box(0, 0, 0, 4, 4, 4);
export const boundaryCases = [
  { tool: box(1, 1, 1), reason: "disconnected-result" },
  { tool: box(1, 1, 3, 1, 1, 2), volume: 63, euler: 2 },
  { tool: box(1, 1, -1, 1, 1, 6), volume: 60, euler: 0 },
].map(test => ({ ...test, operation: "difference", part: cube, local: null, bounds: [0, 0, 0, 4, 4, 4] }));

export function nativeRequests(batch = cases) {
  return Buffer.concat(batch.flatMap(({ operation, part, tool }) => {
    const header = Buffer.alloc(12);
    header.writeUInt32LE({ union: 1, difference: 2, intersection: 3 }[operation]);
    header.writeUInt32LE(part.length, 4);
    header.writeUInt32LE(tool.length, 8);
    return [header, part, tool];
  }));
}
