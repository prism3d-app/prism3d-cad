import assert from "node:assert/strict";

// The native reference rounds to six decimals. Compare physical measurements,
// not timestamped STEP bytes or implementation-specific handles.
function expected(length, radius, wall) {
  const volumeMm3 = length * 24 * 20;
  const stock = { solids: 1, faces: 6, volumeMm3, radiusMm: 0, bounds: [0, 0, 0, length, 24, 20] };
  const bracket = {
    ...stock, faces: 9, radiusMm: radius,
    volumeMm3: volumeMm3 - (length - 4) * 24 * 16 - Math.PI * radius ** 2 * 4,
  };
  const enclosure = {
    ...stock, faces: 11,
    volumeMm3: volumeMm3 - (length - 2 * wall) * (24 - 2 * wall) * (20 - wall),
  };
  return { bracket, bracketStep: bracket, enclosure, enclosureStep: enclosure, stock };
}

function close(actual, reference, tolerance, label) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - reference) <= tolerance,
    `${label}: ${actual} outside ${reference} ± ${tolerance}`);
}

function compareShape(actual, reference, label) {
  assert.equal(actual.solids, reference.solids, `${label} solid count`);
  assert.equal(actual.faces, reference.faces, `${label} face count`);
  close(actual.volumeMm3, reference.volumeMm3, 0.001, `${label} volume`);
  close(actual.radiusMm, reference.radiusMm, 0.00001, `${label} radius`);
  assert.equal(actual.bounds.length, 6);
  reference.bounds.forEach((value, i) => close(actual.bounds[i], value, 0.00001, `${label} bound ${i}`));
}

export function compare(native, browser) {
  assert.equal(browser.rejected, true, "zero width must fail");
  assert.equal(browser.remaining, 0, "unreleased browser handles");
  const controls = [expected(40, 3, 2), expected(48, 4, 3)];
  assert.equal(native.length, controls.length);
  assert.equal(browser.measurements.length, controls.length);
  controls.forEach((control, i) => {
    for (const [key, analytic] of Object.entries(control)) {
      const label = `${i}:${key}`;
      const n = native[i][key], b = browser.measurements[i][key];
      compareShape(n, analytic, `native ${label}`);
      compareShape(b, analytic, `browser ${label}`);
      compareShape(b, n, `parity ${label}`);
    }
  });
}
