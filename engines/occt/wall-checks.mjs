import assert from "node:assert/strict";

const near = (a, b) => assert.ok(Math.abs(a - b) <= 1e-6, `${a} versus ${b}`);

export function checkWallBodies(measurements) {
  for (const cap of ["start", "end"]) {
    const thickness = cap === "start" ? 1.5 : 2;
    const clip = 6 - (2 - Math.SQRT2) * thickness;
    const cavity = ((40 - 2 * thickness) * (24 - 2 * thickness) - clip ** 2 / 2) * (8 - thickness);
    const shell = measurements[`open-${cap}`];
    near(shell.volumeMm3, 7536 - cavity);
    [4, 4, 0, 44, 28, 8].forEach((n, i) => near(shell.bounds[i], n));
    for (const kind of ["in", "out"]) {
      const draft = measurements[`${kind}-${cap}`];
      const shift = (kind === "in" ? 8 : -8) * Math.tan(Math.PI / 36);
      near(draft.volumeMm3, 7536 - 40 * 8 * shift / 2);
      [4, 4 + Math.min(0, shift), 0, 44, 28, 8].forEach((n, i) => near(draft.bounds[i], n));
    }
  }
}

export function verifyWalls(results) {
  for (const cap of ["start", "end"]) {
    const { opened, depths, inside, outside, budget, stopped, collapsed, replay, preserved } = results[cap];
    assert.deepEqual(opened.axis, cap === "start" ? ["out", "out", "in"] : ["in", "out", "out"]);
    depths.forEach(d => near(d, cap === "start" ? 1.5 : 2));
    assert.equal(opened.id, "mount/1");
    for (const [r, angle] of [[inside, 5], [outside, -5]]) {
      assert.equal(r.id, opened.id);
      const neutral = cap === "start" ? 0 : 1;
      near(r.front[neutral], 4);
      near((r.front[1 - neutral] - 4) / 8, Math.tan(angle * Math.PI / 180));
    }
    assert.notEqual(inside.recipe, outside.recipe);
    assert.notEqual(inside.sha256, outside.sha256);
    assert.deepEqual(budget, { ok: false, reason: "limit" });
    assert.deepEqual(stopped, { ok: false, reason: "cancelled" });
    assert.deepEqual(collapsed, { ok: false, reason: "invalid-feature", inputId: "mount/1", reference: `pad/${cap}` });
    assert.ok(replay && preserved);
  }
}
