import { box, cases, prism } from "../manifold/cases.mjs";

const cube = box(0, 0, 0, 4, 4, 4);
const bounds = [0, 0, 0, 4, 4, 4];
const wall = 1 / 64;
const flat = Buffer.concat([
  Buffer.from(new Uint32Array([4, 4]).buffer),
  Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1]).buffer),
  Buffer.from(new Uint32Array([0, 1, 3, 0, 3, 2, 1, 0, 2, 1, 2, 3]).buffer),
]);
export const matrix = [
  ...cases,
  { operation: "union", part: flat, tool: cube, reason: "invalid-mesh", label: "flat" },
  { operation: "difference", part: cube, tool: box(4, 1, 1), volume: 64, bounds, label: "touch" },
  { operation: "difference", part: cube, tool: box(wall, 1, -1, 2, 2, 6),
    volume: 48, bounds, label: "thin", euler: 0 },
  { operation: "difference", part: cube, tool: box(1, 1, 2, 2, 2, 3),
    volume: 56, bounds, label: "blind" },
  { operation: "intersection", part: cube, tool: box(1, 1, 2, 2, 2, 3),
    volume: 8, bounds: [1, 1, 2, 3, 3, 4], label: "upper" },
  { operation: "union", part: cube, tool: box(1, 1, -1, 2, 2, 3),
    volume: 68, bounds: [0, 0, -1, 4, 4, 4], label: "lower" },
  { operation: "union", part: cube, tool: box(4, 4, 1), reason: "contact-only" },
  { operation: "union", part: cube, tool: box(1, 1, 5), reason: "disjoint" },
  { operation: "difference", part: cube, tool: cube, reason: "empty-result" },
  { operation: "difference", part: cube, tool: box(1, 1, 1), reason: "disconnected-result", label: "nested" },
  { operation: "difference", part: cube, tool: box(-1, -1, 1, 6, 6, 1), reason: "disconnected-result" },
  { operation: "union", part: cube, tool: box(0.01, 0, 1), reason: "unsupported" },
  { operation: "intersection", part: cube, tool: prism([[-1, 1], [2, 2], [-1, 3]], -1, 5), reason: "unsupported" },
];
