import assert from "node:assert/strict";

const near = (a, b) => assert.ok(Math.abs(a - b) < 0.001, `${a} versus ${b}`);
const stock = (40 * 24 - 18) * 8;

function dimensions(name) {
  const pitch = name === "bore-tap-edit" ? 1.25 : name.startsWith("bore-tap-") ? 1 : 0;
  const pilot = name.startsWith("bore-fit-") ? 3.2 : 3.1;
  const counter = name.startsWith("bore-counter-") || name.startsWith("bore-fit-");
  const outer = counter ? 5 : pilot + pitch / 2;
  return { start: name.endsWith("-start"), pilot, outer, pitch, counter, depth: pitch ? 3 * pitch : 3 };
}

function checkRadii(cylinders, { start, pilot, outer, counter, depth }) {
  assert.ok(cylinders.length > 0);
  const radii = [];
  for (const [x, y, radius, low, high] of cylinders) {
    near(x, 36);
    near(y, 20);
    radii.push(radius);
    assert.ok(Math.min(Math.abs(radius - pilot), Math.abs(radius - outer)) < 1e-6);
    if (counter) {
      const shoulder = radius > 4;
      const first = shoulder ? 0 : 1, last = shoulder ? 1 : depth;
      near(low, start ? first : 8 - last);
      near(high, start ? last : 8 - first);
    }
  }
  near(Math.min(...radii), pilot);
  near(Math.max(...radii), outer);
}

function volume({ pilot, pitch, depth, counter }) {
  // Integrate the trapezoidal groove over full pitches. Simpson's rule
  // is exact for the quadratic radial shell integrand.
  const ring = t => 2 * Math.PI * (pilot + t * pitch / 2) * (0.7 - t / 2);
  const groove = depth * pitch / 12 * (ring(0) + 4 * ring(0.5) + ring(1));
  const shoulder = counter ? Math.PI * (25 - pilot ** 2) : 0;
  return stock - depth * Math.PI * pilot ** 2 - shoulder - groove;
}

export function checkBoreBodies(measurements, native) {
  const names = ["bore-tap-edit"];
  for (const cap of ["start", "end"]) {
    for (const kind of ["simple", "counter", "fit", "tap"]) names.push(`bore-${kind}-${cap}`);
  }
  for (const name of names) {
    const part = measurements[name], expected = dimensions(name);
    near(part.volumeMm3, volume(expected));
    [4, 4, 0, 44, 28, 8].forEach((n, i) => near(part.bounds[i], n));
    if (!native) continue;
    checkRadii(part.cylinders, expected);
    // The clipped side x+y=66 limits all nine cuts, not the box extrema.
    near(part.wall, 10 / Math.SQRT2 - expected.outer);
    near(part.cutZ[0], expected.start ? 0 : 8 - expected.depth);
    near(part.cutZ[1], expected.start ? expected.depth : 8);
  }
}

function verifyPart(name, part, stockDigest) {
  const expected = dimensions(name);
  assert.equal(part.id, "mount/1");
  assert.deepEqual(part.reference, [expected.start ? "pad/start" : "pad/end"]);
  assert.equal(part.stock, stockDigest);
  assert.equal(part.shells, 1);
  checkRadii(part.cylinders, expected);
  assert.deepEqual(part.floor, ["out", "in", "in"]);
  assert.deepEqual(part.shoulder, [expected.counter ? "out" : "in", "in"]);
  assert.equal(part.phase.length, expected.pitch ? 11 : 0);
  for (const samples of part.phase) assert.deepEqual(samples, ["out", "out", "in", "out", "in"]);
}

export function verifyBores({ lower, upper, edit, lost, mismatch, preserved }) {
  assert.equal(preserved, true);
  assert.deepEqual(lost, { ok: false, reason: "missing-reference", inputId: "mount/1", reference: "other/start" });
  assert.deepEqual(mismatch, { ok: false, reason: "source-mismatch" });
  for (const [cap, row] of [["start", lower], ["end", upper]]) {
    for (const [kind, part] of [["simple", row.simple], ["counter", row.counter], ["fit", row.edited], ["tap", row.tapped]]) {
      verifyPart(`bore-${kind}-${cap}`, part, lower.simple.stock);
    }
    assert.notEqual(row.counter.recipe, row.edited.recipe);
    assert.notEqual(row.counter.sha256, row.edited.sha256);
    for (const failure of [row.invalid, row.outward, row.collapsed, row.clip]) {
      assert.deepEqual(failure, { ok: false, reason: "invalid-feature", inputId: "mount/1", reference: `pad/${cap}` });
    }
    assert.deepEqual(row.budget, { ok: false, reason: "limit" });
    assert.deepEqual(row.stopped, { ok: false, reason: "cancelled" });
    assert.ok(row.replay && row.preserved);
  }
  verifyPart("bore-tap-edit", edit, lower.simple.stock);
  assert.notEqual(upper.tapped.sha256, edit.sha256);
}
