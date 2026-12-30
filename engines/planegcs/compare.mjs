import assert from "node:assert/strict";

const toleranceMm = 1e-7;

function checkRectangle([dof, ax, ay, bx, by, cx, cy, dx, dy], anchored) {
  assert.equal(dof, anchored ? 0 : 2, "remaining degrees of freedom");
  const residuals = [by - ay, cx - bx, dy - cy, ax - dx, bx - ax - 12, dy - ay - 5];
  if (anchored) residuals.push(ax + 3, ay - 4);
  const maxResidualMm = Math.max(...residuals.map(Math.abs));
  assert.ok(maxResidualMm <= toleranceMm, `rectangle residual: ${maxResidualMm} mm`);
  return { dof, maxResidualMm };
}

function checkProbe(values) {
  assert.equal(values.length, 18, "two complete records");
  assert.ok(values.every(Number.isFinite), "non-finite result");
  return { free: checkRectangle(values, false), fixed: checkRectangle(values.slice(9), true) };
}

export function compare(native, browser) {
  const reference = checkProbe(native);
  const observed = checkProbe(browser);
  // A free rectangle can satisfy every equation yet drift between builds.
  const maxDeltaMm = Math.max(...native.map((value, i) => Math.abs(value - browser[i])));
  assert.ok(maxDeltaMm <= toleranceMm, `native/browser disagreement: ${maxDeltaMm} mm`);
  return { reference, observed, toleranceMm, maxDeltaMm };
}
