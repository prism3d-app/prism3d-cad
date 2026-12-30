// Two orthographic profiles share the X baseline and a named dimension.
// XY is the foot plan, XZ the side elevation. This is not a solid operation.
export const bracket = {
  points: [
    ["origin", 0, 0], ["toe", 40, 0], ["rear", 40, 24], ["back", 0, 24],
    ["axis", 28, 12], ["end", 40, 4], ["elbow", 4, 4], ["cap", 4, 20], ["top", 0, 20],
  ],
  rounds: [["hole", "axis", 3]],
  constraints: [
    ["zeroX", "fixX", "origin", "zero"], ["zeroY", "fixY", "origin", "zero"],
    ["baseline", "horizontal", "origin", "toe"], ["span", "dx", "origin", "toe", "length"],
    ["far", "vertical", "toe", "rear"], ["depth", "dy", "toe", "rear", "width"],
    ["backEdge", "horizontal", "rear", "back"], ["left", "vertical", "origin", "back"],
    ["offset", "dx", "axis", "toe", "inset"], ["axisY", "dy", "origin", "axis", "inset"],
    ["toeFace", "vertical", "toe", "end"], ["floor", "dy", "toe", "end", "thickness"],
    ["seat", "horizontal", "end", "elbow"], ["wall", "dx", "origin", "elbow", "thickness"],
    ["inside", "vertical", "elbow", "cap"], ["rise", "dy", "origin", "cap", "height"],
    ["outside", "vertical", "origin", "top"], ["lip", "horizontal", "cap", "top"],
    ["bore", "diameter", "hole", "diameter"],
  ],
};

const parameters = { zero: 0, length: 40, width: 24, height: 20, thickness: 4, inset: 12, diameter: 6 };
const fixed = { across: false, up: false, internal: 0 };

function profile(length, diameter) {
  // Native coordinate slots are specified independently of the JS adapter.
  const axis = (a, b) => [0, a, b, 1, 0, 0];
  const span = (a, b, value) => [0, a, b, 0, 0, value];
  const rows = [
    span(0, -1, 0), span(1, -1, 0), axis(3, 1), span(2, 0, length),
    axis(4, 2), span(5, 3, 24), axis(7, 5), axis(6, 0),
    span(2, 8, 12), span(9, 1, 12), axis(10, 2), span(11, 3, 4),
    axis(13, 11), span(12, 0, 4), axis(14, 12), span(15, 1, 20),
    axis(16, 0), axis(17, 15), [9, 8, 18, 0, 0, diameter / 2],
  ];
  const expected = [
    0, 0, length, 0, length, 24, 0, 24, length - 12, 12,
    length, 4, 4, 4, 4, 20, 0, 20, diameter / 2,
  ];
  return { ...bracket, parameters: { ...parameters, length, diameter }, rows, expected, freedom: fixed };
}

export const original = profile(40, 6);
export const edited = profile(48, 8);
export const incompatible = {
  ...edited,
  parameters: { ...edited.parameters, otherRadius: 2 },
  constraints: [...bracket.constraints, ["other", "radius", "hole", "otherRadius"]],
  rows: [...edited.rows, [9, 8, 18, 0, 0, 2]],
  conflict: ["bore", "other"],
};
