import { lineCases } from "./lines.mjs";
import { guideCases } from "./guides.mjs";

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
  points, ...example, rows: example.rows.map(([to, from, value]) => [0, to, from, 0, 0, value]),
}));

export const cases = [...rectangles, ...lineCases, ...guideCases];

export function nativeRequests() {
  return Buffer.concat(cases.flatMap(({ rows, points, rounds = [] }) => {
    const values = [...points.flatMap(([, x, y]) => [x, y]), ...rounds.map(round => round[2])];
    const rules = rows.flatMap(row => [...row, ...Array(8 - row.length).fill(0)]);
    return [Buffer.from([points.length * 2, rounds.length, rows.length]), Buffer.from(new Float64Array([...values, ...rules]).buffer)];
  }));
}
