const design = { space: "design", units: "mm", errorMm: 0 };
export const normal = [0, -0.6, 0.8];
export const panels = [
  { name: "mount/left", x: -6, radius: 1.7, depth: 3.4, corners: [0, 1, 6, 7] },
  { name: "mount/right", x: 6, radius: 1.9, depth: 4.2, corners: [2, 3, 4, 5] },
];
const sides = 16;

// Turn about Z and then X, then translate. Keep the expected inverse independent
// of any datum or transform returned by the SDK.
export function place([x, y, z]) {
  const a = 0.8 * x - 0.6 * y, b = 0.6 * x + 0.8 * y;
  return [32 + a, 18 + 0.8 * b - 0.6 * z, 23 + 0.6 * b + 0.8 * z];
}

export function unplace([x, y, z]) {
  const a = x - 32, b = 0.8 * (y - 18) + 0.6 * (z - 23);
  return [0.8 * a + 0.6 * b, -0.6 * a + 0.8 * b, -0.6 * (y - 18) + 0.8 * (z - 23)];
}

function bore(panel, points, indices, sample) {
  const first = points.length, face = indices.length / 3;
  const rings = [0, -panel.depth].map((z, ring) => {
    const rim = [];
    for (let i = 0; i < sides; i++) {
      const angle = i * Math.PI / 8 - 3 * Math.PI / 4;
      const cx = Math.cos(angle), cy = Math.sin(angle);
      points.push([panel.x + panel.radius * cx, 0.75 + panel.radius * cy, z]);
      const radial = ((i * 7 + ring) % 5 - 2) * 0.006;
      rim.push(sample(`${panel.name}/rim`, [panel.x + (panel.radius + radial) * cx, 0.75 + (panel.radius + radial) * cy, z]));
    }
    return rim;
  });
  for (const [i, a] of panel.corners.entries()) {
    const b = panel.corners[(i + 1) % 4], start = i * 4 + 2;
    indices.push(a, b, first + start);
    for (let j = start; j < start + 4; j++) indices.push(b, first + (j + 1) % sides, first + j % sides);
  }
  for (let i = 0; i < sides; i++) {
    const a = first + i, b = first + (i + 1) % sides;
    indices.push(a, b, b + sides, a, b + sides, a + sides);
  }
  for (let i = 2; i < sides; i++) indices.push(first + sides, first + sides + i - 1, first + sides + i);
  return {
    hole: { name: panel.name, near: rings[0], far: rings[1] },
    patch: { bore: panel.name, faces: Array.from({ length: indices.length / 3 - face }, (_, i) => face + i) },
  };
}

function gripShell(points, indices) {
  const n = points.length;
  for (const [depth, sx, sy] of [[-5, 1.02, 0.87], [-11, 0.83, 0.96], [-19, 0.70, 0.60]]) {
    for (const [i, [x, y]] of points.slice(0, n).entries()) {
      points.push([x * sx + 0.1 * depth, y * sy + ((i % 3) - 1) * 0.24, depth]);
    }
  }
  for (let ring = 0; ring < 3; ring++) {
    for (let i = 0; i < n; i++) {
      const a = ring * n + i, b = ring * n + (i + 1) % n;
      indices.push(b, a, a + n, b, a + n, b + n);
    }
  }
  const center = points.push([-1.9, 0, -19]) - 1;
  for (let i = 0; i < n; i++) indices.push(center, 3 * n + (i + 1) % n, 3 * n + i);
}

export function mountFixture() {
  const points = [[-15, -6, 0], [-1, -6, 0], [1, -6, 0], [15, -6, 0], [15, 6, 0], [1, 6, 0], [-1, 6, 0], [-15, 6, 0]];
  const indices = [1, 2, 5, 1, 5, 6], accepted = [];
  const sample = (observation, p) => {
    const ref = { observation, index: accepted.length };
    accepted.push({ ...ref, point: place(p) });
    return ref;
  };
  const plane = [0, 3, 7, 5, 1].map(i => sample("mount/seat", points[i]));
  const [origin, along, across] = plane;
  gripShell(points, indices);
  const retained = [8, 13, 20, 24].map(i => {
    const [x, y, z] = points[i];
    return sample("grip/body", [x, y, z - 0.007]);
  });
  const features = panels.map(panel => bore(panel, points, indices, sample));
  const mount = { datum: { name: "mount/seat", origin, along, across }, toleranceMm: 0.04, plane,
    holes: features.map(x => x.hole).reverse() };
  const options = { mount, patches: features.map(x => x.patch), retained,
    maxMeasuredOffsetMm: 0.04, minWallMm: 0.75, maxFaces: indices.length / 3, sides };
  return { grip: { ...design, points: points.map(place), indices }, accepted, options };
}
