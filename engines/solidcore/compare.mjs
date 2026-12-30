import assert from "node:assert/strict";

function corners(xs, ys, zs) {
  return xs.flatMap(x => ys.flatMap(y => zs.map(z => [x, y, z])));
}

function expected(length, radius, wall) {
  const vertices = corners([0, length], [0, 24], [0, 20]);
  const volume = length * 24 * 20;
  const stock = { volume, shells: 2, faces: 6, vertices, cylinders: [] };
  const enclosure = {
    ...stock, faces: 11, volume: volume - (length - 2 * wall) * (24 - 2 * wall) * (20 - wall),
    vertices: [...vertices, ...corners([wall, length - wall], [wall, 24 - wall], [wall, 20])],
  };
  function bracket(depth) {
    const x = length - 12;
    const z = [4 - depth, 4];
    return {
      shells: 2, faces: depth === 4 ? 9 : 10,
      volume: 24 * (4 * length + 4 * 16) - Math.PI * radius ** 2 * depth,
      vertices: [
        ...corners([0, length], [0, 24], [0]),
        ...corners([4, length], [0, 24], [4]),
        ...corners([0, 4], [0, 24], [20]),
        ...corners([x + radius], [12], z), // seam on this pinned build
      ],
      cylinders: [{ center: [x, 12], axis: [0, 0, 1], radius, z }],
    };
  }
  return { stock, enclosure, through: bracket(4), blind: bracket(2) };
}

function close(value, expected, label, tolerance = 1e-5) {
  assert.ok(Number.isFinite(value) && Math.abs(value - expected) <= tolerance,
    `${label}: ${value} outside ${expected} ± ${tolerance}`);
}

function vector(values, expected, label) {
  assert.equal(values.length, expected.length, label);
  expected.forEach((v, i) => close(values[i], v, `${label}[${i}]`));
}

function shape(actual, reference, label) {
  assert.equal(actual.shells, reference.shells, `${label} oriented shells`);
  assert.equal(actual.faces, reference.faces, `${label} faces`);
  close(actual.volume, reference.volume, `${label} signed volume`, 0.001);
  assert.equal(actual.cylinders.length, reference.cylinders.length, `${label} cylinders`);
  reference.cylinders.forEach((c, i) => {
    const bore = actual.cylinders[i];
    vector(bore.center, c.center, `${label} center`);
    vector(bore.axis, c.axis, `${label} axis`);
    close(bore.radius, c.radius, `${label} radius`);
    const ascending = (a, b) => a - b;
    vector([...bore.z].sort(ascending), [...c.z].sort(ascending), `${label} trim depth`);
  });
  // Match every corner once, independently of topology traversal order.
  const unmatched = [...actual.vertices];
  assert.equal(unmatched.length, reference.vertices.length, `${label} vertex count`);
  for (const point of reference.vertices) {
    const index = unmatched.findIndex(v => v.length === 3 &&
      point.every((p, i) => Number.isFinite(v[i]) && Math.abs(v[i] - p) <= 1e-5));
    assert.notEqual(index, -1, `${label} missing vertex ${point}`);
    unmatched.splice(index, 1);
  }
}

export function compare(native, wasm) {
  assert.equal(native.length, 2);
  assert.equal(wasm.length, 2);
  [expected(40, 3, 2), expected(48, 4, 3)].forEach((control, index) => {
    for (const [name, analytic] of Object.entries(control)) {
      const label = `${index}:${name}`;
      const n = native[index][name], w = wasm[index][name];
      shape(n, analytic, `native ${label}`);
      shape(w, analytic, `wasm ${label}`);
      shape(w, n, `parity ${label}`);
    }
  });
}
