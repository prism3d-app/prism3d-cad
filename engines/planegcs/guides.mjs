const origin = [["p", 0, 0]];
const fixed = { across: false, up: false, internal: 0 };
const circle = [["rim", "p", 2]];
const guide = [["pin", "circle", 1, 2, 4]];
const concentric = ["center", "concentric", "rim", "pin"];
const radius = ["size", "radius", "rim", "r"];
const centered = [8, 0, 0, 1, 2, 0];
const size = [9, 0, 2, 0, 0, 2];
const track = [["rail", "line", 0, 0, 10, 0]];

const resized = [2, 4].flatMap(r => ["radius", "diameter"].map(kind => ({
  points: [["p", 3, 2]], rounds: kind === "radius" ? [["rim", "p", 2, 0, -180]] : circle,
  guides: track, parameters: { size: kind === "radius" ? r : 2 * r, x: 3 },
  constraints: [["size-link", kind, "rim", "size"], ["contact", "tangent", "rim", "rail", "left"], ["x", "fixX", "p", "x"]],
  rows: [[9, 0, 2, 0, 0, r], [10, 0, 2, 0, 0, 1, 10, 0], [0, 0, -1, 0, 0, 3]],
  expected: [3, r, r],
})));

export const guideCases = [
  {
    guides: [["corner", "point", 4, 3]], constraints: [["touch", "touching", "p", "corner"]],
    rows: [[8, 0, 0, 4, 3, 0]], expected: [4, 3],
  },
  {
    guides: [["edge", "line", -2, 4, 8, 6]], constraints: [["middle", "midpoint", "p", "edge"]],
    rows: [[8, 0, 0, 3, 5, 0]], expected: [3, 5],
  },
  {
    guides: [["before", "point", 2, 3], ["axis", "line", 1, 1, 5, 5]],
    constraints: [["mirror", "symmetric", "p", "before", "axis"]],
    rows: [[8, 0, 0, 3, 2, 0]], expected: [3, 2],
  },
  {
    rounds: circle, guides: guide, parameters: { bore: 6 },
    constraints: [concentric, ["diam", "diameter", "rim", "bore"]],
    rows: [centered, [9, 0, 2, 0, 0, 3]], expected: [1, 2, 3],
  },
  {
    rounds: [["rim", "p", 2, 0, -90]], guides: guide, parameters: { r: 5 },
    constraints: [concentric, radius], rows: [centered, [9, 0, 2, 0, 0, 5]], expected: [1, 2, 5],
  },
  {
    rounds: circle, guides: guide, constraints: [concentric, ["match", "equalRadius", "rim", "pin"]],
    rows: [centered, [9, 0, 2, 0, 0, 4]], expected: [1, 2, 4],
  },
  {
    points: [["p", 3, 3]], rounds: [["rim", "p", 2, 0, -180]], guides: track, parameters: { r: 2 },
    constraints: [radius, ["contact", "tangent", "rim", "rail", "left"]],
    rows: [size, [10, 0, 2, 0, 0, 1, 10, 0]], expected: [3, 2, 2], freedom: { ...fixed, across: true },
  },
  {
    points: [["p", 4, 0]], rounds: circle, guides: [["pin", "circle", 0, 0, 3]],
    parameters: { r: 2 }, constraints: [radius, ["contact", "external", "rim", "pin"]],
    rows: [size, [11, 0, 2, 0, 0, 3]], expected: [5, 0, 2], freedom: { ...fixed, path: "circular" },
  },
  {
    points: [["a", 0, 0], ["b", 6, 0]], lines: [["edge", "a", "b"]], guides: [["pin", "arc", 3, -2, 2, 20, 100]],
    constraints: [["contact", "tangent", "edge", "pin", "right"]],
    rows: [[12, 0, 2, 3, -2, 2, -1]], expected: [0, 0, 6, 0], freedom: { ...fixed, across: true, internal: 2 },
  },
  {
    points: [["p", 1, 2]], rounds: [["rim", "p", 0.4]], guides: [["rail", "line", 0, 0, 3, 4]],
    constraints: [["contact", "tangent", "rim", "rail", "left"], radius],
    parameters: { r: 0.4 }, rows: [[10, 0, 2, 0, 0, 1, 3, 4], [9, 0, 2, 0, 0, 0.4]],
    expected: [1, 2, 0.4], freedom: { ...fixed, path: "linear" },
  },
  {
    rounds: circle, guides: guide, parameters: { r: 2 },
    constraints: [radius, ["match", "equalRadius", "rim", "pin"]],
    rows: [size, [9, 0, 2, 0, 0, 4]], conflict: ["size", "match"],
  },
  ...resized,
].map(example => ({ points: origin, parameters: {}, freedom: fixed, ...example }));

// All satisfy the infinite supporting line or circle equation. None is
// an admissible contact on the selected finite entities and branch.
const [, , , , , , sliding, orbit, edge, oblique] = guideCases;
export const invalidContacts = [
  { ...sliding, guides: [["rail", "line", 0, 0, 2, 0]] },
  { ...sliding, rounds: [["rim", "p", 2, 0, 180]] },
  { ...sliding, constraints: [radius, ["contact", "tangent", "rim", "rail", "right"]] },
  { ...edge, guides: [["pin", "arc", 3, -2, 2, 180, 90]] },
  { ...edge, guides: [["pin", "circle", 8, -2, 2]] },
  { ...orbit, rounds: [["rim", "p", 2, -45, 90]] },
  { ...orbit, guides: [["pin", "arc", 0, 0, 3, 30, 90]] },
];

export const drags = [
  { example: sliding, denied: [8, 0], desired: [2, 5], expected: [2, 0] },
  { example: orbit, denied: [-5, 0], desired: [-5, 9], expected: [-5, 5] },
  { example: edge, denied: [4, 0], desired: [-2, 1], expected: [-2, 0] },
  { example: oblique, denied: [6, 8], desired: [2, 1], expected: [1.2, 1.6] },
];
