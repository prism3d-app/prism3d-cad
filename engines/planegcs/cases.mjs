import { lineCases } from "./lines.mjs";
import { guideCases } from "./guides.mjs";
import { original, incompatible, edited } from "./bracket.mjs";

// The native stream is specified independently of the SDK's ID-to-slot mapping.
const points = [["a", 0, 0], ["b", 48, 0], ["c", 48, 28], ["d", 0, 28]];
const axes = [
  ["bottom", "horizontal", "a", "b"], ["right", "vertical", "b", "c"],
  ["top", "horizontal", "c", "d"], ["left", "vertical", "d", "a"],
];
const width = ["width", "dx", "a", "b", "w"];
const height = ["height", "dy", "a", "d", "h"];
const across = ["anchor-x", "fixX", "a", "x"];
const up = ["anchor-y", "fixY", "a", "y"];
const rectangle = [...axes, width, height];
const anchored = [...rectangle, across, up];
const dimensions = { w: 48, h: 28 };
const parameters = { ...dimensions, x: 0, y: 0 };
const fixed = { across: false, up: false, internal: 0 };
const free = { across: true, up: true, internal: 0 };
const vertical = { ...fixed, up: true };
const oneAnchor = { ...dimensions, x: 0 };

const edges = [[3, 1, 0], [4, 2, 0], [7, 5, 0], [0, 6, 0]];
const spans = [...edges, [2, 0, 48], [7, 1, 28]];
const pinnedX = [...spans, [0, -1, 0]];
const pinned = [...pinnedX, [1, -1, 0]];
const rectangles = [
  { constraints: rectangle, parameters: dimensions, rows: spans, freedom: free },
  { constraints: [...rectangle, across], parameters: oneAnchor, rows: pinnedX, freedom: vertical },
  { constraints: anchored, parameters, rows: pinned, freedom: fixed },
  { constraints: anchored, parameters: { ...parameters, w: -32, h: 16 },
    rows: [...edges, [2, 0, -32], [7, 1, 16], ...pinned.slice(6)], freedom: fixed },
  { constraints: [...axes, width, across, up], parameters: { w: 48, x: 0, y: 0 },
    rows: [...edges, [2, 0, 48], ...pinned.slice(6)], freedom: { ...fixed, internal: 1 } },
  { constraints: [...anchored, ["again", "dx", "a", "b", "w"]], parameters,
    rows: [...pinned, [2, 0, 48]], freedom: fixed },
  { constraints: [...anchored, ["other", "dx", "a", "b", "h"]], parameters,
    rows: [...pinned, [2, 0, 28]], conflict: ["width", "other"] },
  { constraints: [...anchored, ["end", "fixX", "b", "h"]], parameters,
    rows: [...pinned, [2, -1, 28]], conflict: ["width", "anchor-x", "end"] },
].map(example => ({
  points, ...example, rows: example.rows.map(([to, from, value], i) => [0, to, from, Number(i < 4), 0, value]),
}));

const unequal = {
  ...rectangles[2], lines: [["base", "a", "b"], ["side", "b", "c"]],
  constraints: [...anchored, ["match", "equal", "base", "side"]],
  rows: [...rectangles[2].rows, [5, 0, 2, 2, 4, 48]], conflict: ["bottom", "top", "width", "height", "match"],
};

// Fix the arc start, then change only its radius. The outgoing authored
// line shares the end point; neither the start nor the signed sweep changes.
export const chains = [2, 4].map(radius => ({
  points: [["start", 6, 3], ["center", 4, 3], ["end", 4, 1], ["tip", 9, 1]],
  rounds: [["bend", "center", 2, 0, -90]], lines: [["tail", "end", "tip"]],
  guides: [["prior", "point", 6, 3]], parameters: { radius, length: 5 },
  constraints: [
    ["seat", "touching", "start", "prior"], ["size", "radius", "bend", "radius"],
    ["from", "arcStart", "start", "bend"], ["to", "arcEnd", "end", "bend"],
    ["level", "horizontal", "end", "tip"], ["span", "dx", "end", "tip", "length"],
  ],
  rows: [
    [8, 0, 0, 6, 3, 0], [9, 2, 8, 0, 0, radius],
    [13, 2, 8, 0, 0, 0], [13, 2, 8, 4, 0, -Math.PI / 2],
    [0, 7, 5, 1, 0, 0], [0, 6, 4, 0, 0, 5],
  ],
  expected: [6, 3, 6 - radius, 3, 6 - radius, 3 - radius, 11 - radius, 3 - radius, radius],
  freedom: fixed,
}));

export const cases = [...rectangles, unequal, ...lineCases, ...guideCases, ...chains, original, incompatible, edited];

export function nativeRequests() {
  return Buffer.concat(cases.flatMap(({ rows, points, rounds = [] }) => {
    const values = [...points.flatMap(([, x, y]) => [x, y]), ...rounds.map(round => round[2])];
    const rules = rows.flatMap(row => [...row, ...Array(8 - row.length).fill(0)]);
    return [Buffer.from([points.length * 2, rounds.length, rows.length]), Buffer.from(new Float64Array([...values, ...rules]).buffer)];
  }));
}
