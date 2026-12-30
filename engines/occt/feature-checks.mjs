import assert from "node:assert/strict";

const block = [0, 0, 0, 40, 24, 20];
const top = 10 - 10 * Math.tan(5 * Math.PI / 180);
const rounded = length => length * (24 * 20 - (4 - Math.PI));

// Derive the expected volume and six plane extrema without invoking OCCT.
const controls = {
  revolve: [0.75 * Math.PI * (16 - 4) * 8, [-4, -4, 0, 4, 4, 8]],
  sweep: [4 * 4 * 8, [0, 0, 0, 4, 4, 8]],
  loft: [(16 + 8 + 4) * 8 / 3, [0, 0, 0, 4, 4, 8]],
  taper: [(100 + 10 * top + top ** 2) * 5 / 3, [0, 0, 0, 10, 10, 5]],
  outline: [2 * (5 + 2 + 3), [0, 0, 0, 4, 5, 2]],
  fillet: [rounded(40), block],
  resized: [rounded(48), [0, 0, 0, 48, 24, 20]],
  chamfer: [19200 - 2 * 40, block],
  shell: [19200 - 36 * 20 * 18, block],
};
for (const count of [2, 3]) {
  for (let i = 0; i < count; i++) controls[`pattern-${count}-${i}`] = [20, [6 * i, 0, 0, 6 * i + 4, 5, 2]];
}

export function checkFeatures(measurements) {
  for (const [name, [volume, bounds]] of Object.entries(controls)) {
    const actual = measurements[name];
    assert.ok(Math.abs(actual.volumeMm3 - volume) < 0.001, `${name} volume: ${actual.volumeMm3}, expected ${volume}`);
    assert.ok(bounds.every((v, i) => Math.abs(actual.bounds[i] - v) < 0.001), `${name} bounds`);
  }
  // A groove varies around the shaft. A cylinder of either radius is not a thread.
  const { volumeMm3, bounds } = measurements.thread;
  assert.ok(volumeMm3 > Math.PI * 3.5 ** 2 * 4 && volumeMm3 < Math.PI * 4 ** 2 * 4);
  assert.ok([-4, -4, 0, 4, 4, 4].every((v, i) => Math.abs(bounds[i] - v) < 0.001));
}

export function checkReadback(native, browser) {
  checkFeatures(native);
  assert.deepEqual(Object.keys(native).sort(), Object.keys(browser).sort());
  for (const [name, result] of Object.entries(native)) {
    assert.ok(Math.abs(result.volumeMm3 - browser[name].volumeMm3) < 0.001, `${name} readback volume`);
    assert.ok(result.bounds.every((v, i) => Math.abs(browser[name].bounds[i] - v) < 0.001), `${name} readback bounds`);
  }
}

export function compareFeatures({ bodies, flank, impossible, preserved }) {
  assert.equal(preserved, true);
  assert.deepEqual(impossible, { ok: false, reason: "invalid-feature", inputId: "stock", reference: "stock/top-front" });
  assert.deepEqual(flank, [["out", "in"], ["in", "out"], ["out", "in"], ["in", "out"], ["out", "in"]]);
  checkFeatures(Object.fromEntries(Object.entries(bodies).map(([name, part]) => [name, part.measurement])));
}
