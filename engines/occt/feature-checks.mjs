import assert from "node:assert/strict";

const block = [0, 0, 0, 40, 24, 20];
const top = 10 - 10 * Math.tan(5 * Math.PI / 180);
const rounded = length => length * (24 * 20 - (4 - Math.PI));

// Derive the expected volume and six plane extrema without invoking OCCT.
const controls = {
  profile: [5 * (40 * 24 - 18 - Math.PI * 9), [0, 0, 0, 40, 24, 5]],
  "profile-edit": [5 * (48 * 24 - 18 - Math.PI * 9), [0, 0, 0, 48, 24, 5]],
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

function checkOrigins(origins, length) {
  const expected = {
    front: [length / 2, 0], right: [length, 9], bevel: [length - 3, 21],
    back: [(length - 6) / 2, 24], close: [0, 12], hole: [length - 12, 12],
  };
  assert.equal(origins.length, 6);
  for (const [item, [x, y]] of Object.entries(expected)) {
    const { center } = origins.find(origin => origin.step === "panel" && origin.item === item);
    assert.ok(Math.hypot(center.x - x, center.y - y, center.z - 2.5) <= 1e-6, `panel/${item}`);
  }
}

function checkProfile(profile, bodies) {
  assert.equal(profile.preserved, true);
  assert.equal(profile.distinct, true);
  assert.deepEqual(profile.names, ["mount/1", "mount/1"]);
  assert.notEqual(profile.solveDigests[0], profile.solveDigests[1]);
  const selected = ["front", "right", "bevel", "back", "close", "hole"];
  assert.deepEqual(profile.selections, [selected, selected]);
  checkOrigins(profile.origins[0], 40);
  checkOrigins(profile.origins[1], 48);
  assert.deepEqual(profile.obsolete, { ok: false, reason: "stale" });
  assert.deepEqual(profile.stale, { ok: false, reason: "unsupported" });
  assert.deepEqual(profile.touching, { ok: false, reason: "invalid-feature", inputId: "profile/source", reference: "hole" });
  for (const [name, x] of [["profile", 28], ["profile-edit", 36]]) {
    const { bores, faces } = bodies[name].measurement;
    assert.equal(faces, 8);
    assert.equal(bores.length, 1);
    const hole = bores[0];
    assert.ok(Math.hypot(hole.x - x, hole.y - 12, hole.radius - 3, hole.depth - 5) < 1e-6);
  }
}

export function compareFeatures({ bodies, profile, flank, impossible, preserved }) {
  checkProfile(profile, bodies);
  assert.equal(preserved, true);
  assert.deepEqual(impossible, { ok: false, reason: "invalid-feature", inputId: "stock", reference: "stock/top-front" });
  assert.deepEqual(flank, [["out", "in"], ["in", "out"], ["out", "in"], ["in", "out"], ["out", "in"]]);
  checkFeatures(Object.fromEntries(Object.entries(bodies).map(([name, part]) => [name, part.measurement])));
}
