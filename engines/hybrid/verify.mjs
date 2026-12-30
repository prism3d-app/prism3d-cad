import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { clearance, decodeMesh } from "@prism3d/cad/analysis";
import { centredOpeningMm } from "@prism3d/cad/qualification";

function near(actual, expected, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);
}

function geometry({ bytes, sha256 }) {
  const data = Uint8Array.from(bytes);
  assert.equal(createHash("sha256").update(data).digest("hex"), sha256);
  return decodeMesh(data, 0.001);
}

function patch(mesh, faces) {
  const points = [], ids = new Map();
  const indices = faces.flat().map(i => {
    if (!ids.has(i)) ids.set(i, points.push(mesh.points[i]) - 1);
    return ids.get(i);
  });
  return { ...mesh, points, indices };
}

// Repartition the delivered triangles independently of the cutter or adapter.
// The inner skin includes the blind floor. Exclude only the opened seating face.
function seat(mesh, radius, sign) {
  const inner = [], outer = [];
  let area = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const face = mesh.indices.slice(i, i + 3);
    const points = face.map(id => mesh.points[id]);
    if (points.every(p => p[2] === 5)) {
      const [[x, y], [u, v], [s, t]] = points;
      const oriented = (u - x) * (t - y) - (v - y) * (s - x);
      assert.ok(sign * oriented < 0, "seat normal must oppose the inward axis");
      area += Math.abs(oriented) / 2;
    } else if (points.every(([x, y]) => Math.hypot(x - 12, y - 10) <= radius + 0.001)) {
      inner.push(face);
    } else {
      outer.push(face);
    }
  }
  const skin = patch(mesh, inner);
  for (const [x, y, z] of skin.points) {
    near(Math.hypot(x - 12, y - 10), radius, 0.00001);
    assert.ok(z === 5 || z === 5 + sign * 2);
  }
  const wall = clearance(skin, patch(mesh, outer));
  // The shoulder starts at y = ±5, three mm above the floor. For
  // the smaller cutter this diagonal is shorter than the side wall.
  const figureWall = Math.min(7 - radius, Math.hypot(5 - radius, 3));
  near(wall.distanceMm, sign === 1 ? figureWall : 3);
  return { seatMm2: area, wallLowerMm: wall.distanceMm - wall.errorMm };
}

// Each tip is a pyramid over half of the 12 × 10 cap.
const figureVolume = 16 * 14 * 5 + 12 * 10 * 7 + 12 * 10 * 0.5 / 3;

function checkTips(mesh, lift) {
  const tips = mesh.points.filter(p => p[2] > 17).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(tips.map(([x, , z]) => [x, z]), [[10, 17.5], [14, 17.5 + lift]]);
  near(tips[0][1], 10 + 5 / 3);
  near(tips[1][1], 10 - 5 / 3);
}

function checkPair(parts, diameter, lift = 0) {
  assert.deepEqual(parts.map(p => p.id), ["figure", "base"]);
  const radius = diameter / 2;
  const area = 16 * radius ** 2 * Math.sin(Math.PI / 16);
  return parts.map(part => {
    const { id, opening, volumeMm3, sha256, recipe } = part;
    const sign = id === "figure" ? 1 : -1;
    assert.equal(opening.name, `${id}/pocket`);
    assert.deepEqual(opening.mouth, [12, 10, 5]);
    assert.deepEqual(opening.inward, [0, 0, sign]);
    near(opening.measuredDiameterMm, centredOpeningMm(diameter, 32), 0.00001);
    const clearanceLowerMm = (opening.measuredDiameterMm - opening.errorMm - (diameter - 0.2)) / 2;
    assert.ok(clearanceLowerMm > 0.075);
    const mesh = geometry(part);
    const measured = seat(mesh, radius, sign);
    if (sign === 1) checkTips(mesh, lift);
    near(measured.seatMm2, (sign === 1 ? 16 * 14 : 24 * 20) - area);
    assert.ok(measured.wallLowerMm > 2.89);
    near(volumeMm3, (sign === 1 ? figureVolume + 60 * lift / 3 : 2400) - 2 * area);
    return { id, sha256, recipe, volumeMm3, opening, clearanceLowerMm, ...measured };
  });
}

export function checkComposition({ before, after, joined, original, wider, raised }) {
  assert.deepEqual(after, before);
  assert.notEqual(before.figure, before.edited);
  assert.deepEqual(joined.refusals, ["disjoint", "contact-only", "limit", "cancelled"].map(reason => ({ ok: false, reason })));
  assert.deepEqual(joined.retained, joined.first);
  assert.deepEqual(joined.retry, joined.first);
  assert.deepEqual(joined.first.map(p => p.id), ["joined"]);
  const body = joined.first[0];
  assert.equal(body.opening, null);
  const mesh = geometry(body);
  near(Math.max(...mesh.points.map(p => p[2])), 16.5);
  // Sink the 16 × 14 foot by 1 mm only in joined mode.
  near(body.volumeMm3, 2400 + figureVolume - 16 * 14);
  assert.deepEqual(raised[1], original[1]);
  assert.notEqual(raised[0].sha256, original[0].sha256);
  assert.equal(raised[0].opening.measuredDiameterMm, original[0].opening.measuredDiameterMm);
  return {
    sources: before, refused: joined.refusals, recovered: true,
    joined: { sha256: body.sha256, recipe: body.recipe, volumeMm3: body.volumeMm3 },
    original: checkPair(original, 6.2), wider: checkPair(wider, 8.2), raised: checkPair(raised, 6.2, 0.5),
  };
}
