// Independent native rows use coordinate offsets, not the adapter's name lookup.
const points = [["a", 0, 0], ["b", 3, 0], ["c", 3, 4]];
const lines = [["first", "a", "b"], ["second", "b", "c"]];
const origin = [["x", "fixX", "a", "zero"], ["y", "fixY", "a", "zero"]];
const length = ["base", "length", "first", "width"];
const direction = ["bearing", "direction", "first", "heading"];
const equal = ["same", "equal", "first", "second"];
const turn = ["corner", "angle", "first", "second", "degrees"];
const base = [...origin, length, direction];
const fixed = { across: false, up: false, internal: 0 };
const parameters = { zero: 0, width: 6, heading: 0 };
const anchor = [[0, 0, -1, 0, 0, 0], [0, 1, -1, 0, 0, 0]];
const baseline = [...anchor, [1, 0, 2, 0, 0, 6], [2, 0, 2, 0, 0, 0]];
const chain = [...baseline, [5, 0, 2, 2, 4, 3]];
const radians = 2 * Math.PI / 3;
const bent = [0, 0, 6, 0, 9, 3 * Math.sqrt(3)];

const tiers = {
  points: [["a", 0, 0], ["b", 4, 0], ["c", 5, 3], ["d", 1, 3], ["e", 2, 7], ["f", 6, 7]],
  lines: [["low", "a", "b"], ["mid", "c", "d"], ["high", "e", "f"], ["link", "b", "c"]],
  parameters: { zero: 0, width: 4, middle: 5, upper: 2, first: 3, second: 4 },
  constraints: [
    ...origin, ["base", "length", "low", "width"], ["axis", "horizontal", "a", "b"],
    ["midX", "fixX", "c", "middle"], ["upperX", "fixX", "e", "upper"],
    ["gap1", "gap", "low", "mid", "first"], ["gap2", "gap", "mid", "high", "second"],
    ["same1", "equal", "low", "mid"], ["same2", "equal", "mid", "high"],
  ],
  rows: [
    ...anchor, [1, 0, 2, 0, 0, 4], [0, 3, 1, 1, 0, 0], [0, 4, -1, 0, 0, 5], [0, 8, -1, 0, 0, 2],
    [7, 0, 2, 4, 6, 3], [7, 4, 6, 8, 10, 4], [5, 0, 2, 4, 6, 4], [5, 4, 6, 8, 10, 4],
  ],
  expected: [0, 0, 4, 0, 5, 3, 1, 3, 2, 7, 6, 7],
};

export const lineCases = [
  {
    constraints: [...base, equal, ["square", "perpendicular", "first", "second"]],
    rows: [...chain, [4, 0, 2, 2, 4, 0]], expected: [0, 0, 6, 0, 6, 6],
  },
  {
    constraints: [...base, equal, turn], parameters: { ...parameters, degrees: 120 },
    rows: [...chain, [6, 2, 0, 2, 4, -radians]], expected: bent,
  },
  {
    constraints: [...base, equal, ["corner", "angle", "second", "first", "degrees"]],
    parameters: { ...parameters, degrees: 120 }, rows: [...chain, [6, 2, 4, 2, 0, radians]], expected: bent,
  },
  {
    points: [...points.slice(0, 2), ["c", 12, 0], ["d", 11, 2]],
    lines: [lines[0], ["second", "c", "d"]],
    constraints: [...base, ["cx", "fixX", "c", "start"], ["cy", "fixY", "c", "zero"],
      ["size", "length", "second", "len"], turn],
    parameters: { ...parameters, start: 12, len: 4, degrees: 120 },
    rows: [...baseline, [0, 4, -1, 0, 0, 12], [0, 5, -1, 0, 0, 0], [1, 4, 6, 0, 0, 4], [6, 0, 2, 4, 6, radians]],
    expected: [0, 0, 6, 0, 12, 0, 10, 2 * Math.sqrt(3)],
  },
  tiers,
  {
    ...tiers, parameters: { ...tiers.parameters, first: 4, second: 5 },
    rows: tiers.rows.map(row => row[0] === 7 ? [...row.slice(0, 5), row[5] + 1] : row),
    expected: [0, 0, 4, 0, 5, 4, 1, 4, 2, 9, 6, 9],
  },
  {
    ...tiers, constraints: [...tiers.constraints, ["total", "gap", "low", "high", "all"],
      ["opposite", "parallel", "low", "mid"]],
    parameters: { ...tiers.parameters, all: 7 },
    rows: [...tiers.rows, [7, 0, 2, 8, 10, 7], [3, 0, 2, 4, 6, 0]],
  },
  {
    constraints: [...base, ["different", "length", "first", "other"]],
    parameters: { ...parameters, other: 5 }, rows: [...baseline, [1, 0, 2, 0, 0, 5]], conflict: ["base", "different"],
  },
  {
    constraints: [...base, ["tilted", "direction", "first", "other"]],
    parameters: { ...parameters, other: 30 }, rows: [...baseline, [2, 0, 2, 0, 0, Math.PI / 6]],
    conflict: ["bearing", "tilted"],
  },
  {
    constraints: [...origin, length, ["axis", "horizontal", "a", "b"], ["bearing", "direction", "first", "tilt"]],
    parameters: { zero: 0, width: 6, tilt: 30 },
    rows: [...baseline.slice(0, 3), [0, 3, 1, 1, 0, 0], [2, 0, 2, 0, 0, Math.PI / 6]],
    conflict: ["axis", "bearing"],
  },
  {
    constraints: [...origin, length, ["axis", "horizontal", "b", "a"], direction],
    rows: [...baseline.slice(0, 3), [0, 1, 3, 1, 0, 0], baseline[3]], conflict: ["axis", "bearing"],
  },
].map(example => ({ points, lines, parameters, freedom: fixed, ...example }));
