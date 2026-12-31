import assert from "node:assert/strict";
import { checkWallBodies } from "./wall-checks.mjs";
import { checkBoreBodies } from "./bore-checks.mjs";

const block = [0, 0, 0, 40, 24, 20];
const top = 10 - 10 * Math.tan(5 * Math.PI / 180);
const rounded = length => length * (24 * 20 - (4 - Math.PI));
const island = width => [24 * 16 * 8 - (width * 8 - 4 * Math.PI) * 3, [0, 0, 0, 24, 16, 8]];
const window = height => [(24 * 16 - 12 * 8) * height, [0, 0, 0, 24, 16, height]];
// Axis x=1, +Y. Rectangle centroid at radius 3 + width/2; void at radius 9.
const turn = (width, degrees) => (width * 8 * (3 + width / 2) - 4 * Math.PI * 9) * degrees * Math.PI / 180;
const full = [turn(16, 360), [-18, 4, -19, 20, 12, 19]];
const finish = (length, removed) => [(length * 24 - 18) * 8 - removed * length, [4, 4, 0, 4 + length, 28, 8]];

// Derive the expected volume and six plane extrema without invoking OCCT.
const controls = {
  profile: [5 * (40 * 24 - 18 - Math.PI * 9), [0, 0, 0, 40, 24, 5]],
  "profile-edit": [5 * (48 * 24 - 18 - Math.PI * 9), [0, 0, 0, 48, 24, 5]],
  island: island(12),
  "island-edit": island(16),
  window: window(8),
  "window-edit": window(12),
  quarter: [turn(12, 90), [1, 4, -15, 16, 12, 0]],
  "quarter-edit": [turn(16, 90), [1, 4, -19, 20, 12, 0]],
  almost: [turn(16, 359.99), full[1]],
  full,
  replay: full,
  "edge-round": finish(40, 4 - Math.PI),
  "edge-round-edit": finish(48, 4 - Math.PI),
  "edge-bevel": finish(40, 2),
  "edge-bevel-edit": finish(48, 2),
  letter: [7536 + 2 * 72, [4, 4, 0, 44, 28, 10]],
  "letter-edit": [7536 + 72, [4, 4, 0, 44, 28, 9]],
  "letter-recess": [7536 - 1.5 * 72, [4, 4, 0, 44, 28, 8]],
  "angle-recess": [7536 - 36, [4, 4, 0, 44, 28, 8]],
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

export function checkOccurrences(measurements) {
  const boxes = {
    "slot-one": [12, 22], "slot-three": [36, 46], "slot-edit": [42, 53], restored: [28, 38],
    joined: [0, 18], minus: [0, 8], reverse: [10, 18], negative: [8, 11], positive: [11, 18],
  };
  for (const [name, [low, high]] of Object.entries(boxes)) {
    const { volumeMm3, bounds } = measurements[name];
    assert.ok(Math.abs(volumeMm3 - (high - low) * 8 * 6) < 0.001, name);
    assert.ok([low, 0, 0, high, 8, 6].every((v, i) => Math.abs(bounds[i] - v) < 0.001), name);
  }
  const { volumeMm3, bounds } = measurements.mirrored;
  assert.ok(Math.abs(volumeMm3 - 72 * Math.PI) < 0.001);
  assert.ok([-6, -4, 0, 2, 4, 8].every((v, i) => Math.abs(bounds[i] - v) < 0.001));
}

export function checkReadback(native, browser) {
  checkBoreBodies(native, true);
  checkWallBodies(native);
  checkFeatures(native);
  checkOccurrences(native);
  checkPaths(native);
  assert.deepEqual(Object.keys(native).sort(), Object.keys(browser).sort());
  for (const [name, result] of Object.entries(native)) {
    assert.ok(Math.abs(result.volumeMm3 - browser[name].volumeMm3) < 0.001, `${name} readback volume`);
    assert.ok(result.bounds.every((v, i) => Math.abs(browser[name].bounds[i] - v) < 0.001), `${name} readback bounds`);
  }
}

function checkPaths(measurements) {
  // 12 × 10 less a 4 × 4 triangle. Integrate the linear scale squared
  // for a ruled transition of height 12 and end scales 1/2 and 3/4.
  const controls = {
    "path-up": [1120, 3, 13], "path-edit": [1568, 3, 17], "path-down": [1120, -7, 3],
    "blend-small": [784, 3, 15], "blend-edit": [1036, 3, 15], "blend-replay": [1036, 3, 15],
  };
  for (const [name, [volume, low, high]] of Object.entries(controls)) {
    const { volumeMm3, bounds } = measurements[name];
    assert.ok(Math.abs(volumeMm3 - volume) < 0.001, `${name} volume: ${volumeMm3}`);
    assert.ok([5, 7, low, 17, 17, high].every((v, i) => Math.abs(bounds[i] - v) < 0.001), `${name} bounds`);
  }
}

function pathEdit(first, edited, id) {
  assert.deepEqual([first.id, edited.id], [id, id]);
  assert.notEqual(first.invocation, edited.invocation);
  assert.notEqual(first.digest, edited.digest);
  assert.equal(first.bindings[0], edited.bindings[0]);
  assert.notEqual(first.bindings[1], edited.bindings[1]);
  assert.deepEqual(first.selections, edited.selections);
}

export function comparePaths({ bodies, sweeps, lofts }) {
  checkPaths(Object.fromEntries(Object.entries(bodies).map(([name, part]) => [name, part.measurement])));
  for (const { measurement } of Object.values(bodies)) assert.equal(measurement.faces, 7);
  const outline = ["base", "right", "clip", "top", "left"];
  for (const row of [sweeps.up, sweeps.edited, sweeps.down, lofts.small, lofts.edited, lofts.replay]) {
    const rail = row === sweeps.down ? "down/rail" : "up/rail";
    assert.deepEqual(row.walls, outline.map(item => [`inlet/${item}`, row.id === "duct" ? rail : `outlet/exit-${item}`]));
    assert.deepEqual(row.selections, [outline, row.id === "duct" ? ["rail", "foot", "tip"] : outline.map(item => `exit-${item}`)]);
  }
  pathEdit(sweeps.up, sweeps.edited, "duct");
  pathEdit(lofts.small, lofts.edited, "blend");
  assert.deepEqual(sweeps.up.sectionCheck, ["in", "out", "out"]);
  assert.deepEqual(sweeps.edited.sectionCheck, ["in", "out", "in"]);
  assert.deepEqual(sweeps.down.sectionCheck, ["out", "in", "out"]);
  assert.deepEqual(lofts.small.sectionCheck, ["in", "out", "out"]);
  assert.deepEqual(lofts.edited.sectionCheck, ["in", "in", "out"]);
  assert.equal(lofts.edited.digest, lofts.replay.digest);
  assert.notEqual(lofts.edited.invocation, lofts.replay.invocation);
  const invalid = { ok: false, reason: "invalid-feature", inputId: "path/source", reference: "rail" };
  assert.deepEqual(sweeps.reversed, invalid);
  assert.deepEqual(sweeps.offPlane, invalid);
  for (const row of [sweeps.stale, lofts.shifted, lofts.substituted]) assert.deepEqual(row, { ok: false, reason: "unsupported" });
  assert.deepEqual(lofts.reversed, { ...invalid, inputId: "end/source", reference: "exit-left" });
  assert.deepEqual(sweeps.stopped, { ok: false, reason: "cancelled" });
  assert.deepEqual(lofts.budget, { ok: false, reason: "limit" });
  assert.ok(sweeps.preserved && lofts.preserved);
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

function checkEdit(first, edit, id) {
  assert.equal(first.id, id);
  assert.equal(edit.id, id);
  assert.notEqual(first.invocation, edit.invocation);
  assert.notEqual(first.digest, edit.digest);
  const refs = row => row.inputs.map(({ id, references }) => [id, references]);
  assert.deepEqual(refs(first), refs(edit));
  const before = first.inputs.slice(-3), after = edit.inputs.slice(-3);
  assert.deepEqual(before.map(s => s.id), ["profile/source", "profile/solution", "profile/binding"]);
  assert.deepEqual(before[0].references, ["front", "right", "back", "left", "hole"]);
  assert.deepEqual(before[0], after[0]);
  assert.notEqual(before[1].sha256, after[1].sha256);
  assert.notEqual(before[2].sha256, after[2].sha256);
}

function checkCuts(cuts) {
  const { island, wider, window, deeper } = cuts;
  checkEdit(island, wider, "blank");
  assert.deepEqual(island.inputs[0], wider.inputs[0]);
  assert.deepEqual(island.inputs[0].references, ["stock/bottom"]);
  assert.deepEqual(island.section, ["out", "in", "in", "in"]);
  assert.deepEqual(wider.section, ["out", "in", "in", "out"]);
  assert.deepEqual(window.section, ["out", "in"]);
  assert.deepEqual(deeper.section, window.section);
  assert.deepEqual([window.id, deeper.id], ["blank", "blank"]);
  assert.deepEqual(window.inputs.slice(1), deeper.inputs.slice(1));
  assert.notEqual(window.inputs[0].sha256, deeper.inputs[0].sha256);
  const datum = { ok: false, inputId: "blank", reference: "stock/bottom" };
  assert.deepEqual(cuts.missing, { ...datum, reason: "missing-reference", reference: "lost" });
  assert.deepEqual(cuts.ambiguous, { ...datum, reason: "ambiguous-reference" });
  assert.deepEqual(cuts.split, { ...datum, reason: "split-reference" });
  assert.deepEqual(cuts.staleStock, { ok: false, reason: "stale" });
  assert.deepEqual(cuts.mismatch, { ok: false, reason: "source-mismatch" });
  assert.deepEqual(cuts.cancelled, { ok: false, reason: "cancelled" });
  assert.equal(cuts.preserved, true);
}

function checkTurns(turns) {
  const { part, wider, near, full, replay } = turns;
  checkEdit(part, wider, "hub");
  assert.deepEqual(part.inputs[2].references, ["spindle", "south", "north"]);
  assert.deepEqual(part.section, ["in", "out", "out", "out"]);
  assert.deepEqual(wider.section, ["in", "out", "out", "in"]);
  assert.deepEqual(near.section, ["out"]);
  assert.deepEqual(full.section, ["in"]);
  assert.deepEqual(replay.section, ["in", "in", "out", "in"]);
  for (const row of [near, full, replay]) assert.deepEqual(row.inputs, wider.inputs);
  assert.notEqual(replay.invocation, full.invocation);
  assert.equal(replay.digest, full.digest);
  const badAxis = { ok: false, reason: "invalid-feature", inputId: "profile/binding", reference: "spindle" };
  assert.deepEqual(turns.backwards, badAxis);
  assert.deepEqual(turns.tangent, badAxis);
  assert.deepEqual(turns.staleSolve, { ok: false, reason: "stale" });
  assert.deepEqual(turns.refused, { ok: false, reason: "limit" });
  assert.equal(turns.preserved, true);
}

function checkEdges({ fillet, chamfer, invalid, reversed, stale, budget, stopped, retry, resized, preserved, recipes }, bodies) {
  const refs = ["pad/end", "pad/side/front"];
  for (const [before, after, middle] of [[fillet, retry, "in"], [chamfer, resized, "out"]]) {
    assert.deepEqual([before.id, after.id], ["mount/1", "mount/1"]);
    assert.deepEqual(before.references, refs);
    assert.deepEqual(after.references, [...refs].reverse());
    assert.deepEqual(before.section, ["out", middle, "in", "in"]);
    assert.deepEqual(after.section, before.section);
    assert.equal(before.source, after.source);
    assert.notEqual(before.stock, after.stock);
    assert.notEqual(before.digest, after.digest);
    assert.notEqual(before.invocation, after.invocation);
  }
  for (const name of ["edge-round", "edge-round-edit", "edge-bevel", "edge-bevel-edit"]) {
    assert.equal(bodies[name].measurement.faces, 8);
  }
  const bad = { ok: false, inputId: "mount/1", reference: refs[1], reason: "invalid-feature" };
  assert.deepEqual(invalid, bad);
  assert.deepEqual(reversed, bad);
  assert.deepEqual(stale, { ok: false, reason: "unsupported" });
  assert.deepEqual(budget, { ok: false, reason: "limit" });
  assert.deepEqual(stopped, { ok: false, reason: "cancelled" });
  assert.equal(preserved, true);
  assert.notEqual(recipes[0], recipes[1]);
  assert.equal(fillet.stock, chamfer.stock);
  assert.equal(retry.stock, resized.stock);
}

function checkOutlines({ raised, moved, recessed, angle, thin, outside, through, stale, budget, stopped, preserved, replay }) {
  assert.ok([raised, moved, recessed, angle].every(r => r.id === "mount/1"));
  assert.notEqual(raised.recipe, moved.recipe);
  assert.notEqual(raised.digest, moved.digest);
  assert.deepEqual(raised.section, ["in", "out", "out", "out"]);
  assert.deepEqual(moved.section, ["out", "in", "out", "out"]);
  assert.deepEqual(recessed.section, ["out", "in", "in", "out"]);
  assert.deepEqual(angle.section, ["out", "out", "in", "in"]);
  const refusal = { ok: false, reason: "invalid-feature", inputId: "feature/outline" };
  assert.deepEqual(thin, { ...refusal, reference: "letter/counter" });
  assert.deepEqual(outside, { ...refusal, reference: "letter/O" });
  assert.deepEqual(through, { ...refusal, inputId: "mount/1", reference: "pad/end" });
  assert.deepEqual(stale, { ok: false, reason: "source-mismatch" });
  assert.deepEqual(budget, { ok: false, reason: "limit" });
  assert.deepEqual(stopped, { ok: false, reason: "cancelled" });
  assert.ok(preserved && replay);
}

export function compareFeatures({ bodies, profile, sections, finishes, flank, impossible, preserved }) {
  checkOutlines(finishes.outlines);
  checkProfile(profile, bodies);
  checkCuts(sections.cuts);
  checkTurns(sections.turns);
  checkEdges(finishes, bodies);
  assert.equal(preserved, true);
  assert.deepEqual(impossible, { ok: false, reason: "invalid-feature", inputId: "stock", reference: "stock/top-front" });
  assert.deepEqual(flank, [["out", "in"], ["in", "out"], ["out", "in"], ["in", "out"], ["out", "in"]]);
  checkFeatures(Object.fromEntries(Object.entries(bodies).map(([name, part]) => [name, part.measurement])));
}
