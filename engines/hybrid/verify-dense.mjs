import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export function stored({ sha256, bytes }) {
  const data = typeof bytes === "string" ? Buffer.from(bytes, "base64") : Uint8Array.from(bytes);
  assert.equal(createHash("sha256").update(data).digest("hex"), sha256);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const vertices = view.getUint32(0, true), faces = view.getUint32(4, true);
  assert.equal(data.length, 8 + 12 * (vertices + faces));
  const points = Array.from({ length: vertices }, (_, i) =>
    [0, 4, 8].map(axis => view.getFloat32(8 + 12 * i + axis, true)));
  const indices = Array.from({ length: 3 * faces }, (_, i) => view.getUint32(8 + 12 * vertices + 4 * i, true));
  assert.ok(indices.every(i => i < vertices));
  return { points, indices };
}

export function remote({ indices, points }) {
  const triangles = [];
  for (let i = 0; i < indices.length; i += 3) {
    const tri = indices.slice(i, i + 3).map(id => points[id]);
    if (tri.some(p => p[2] > 10)) {
      assert.ok(tri.every(p => p[2] >= 10), "crossing or moved collar");
      triangles.push(tri);
    }
  }
  return triangles;
}

function opening(mesh, floorZ) {
  // Read the limiting inscribed circle from the blind floor ring, not a
  // feature span or the circumdiameter of the polygon's corners.
  const floor = mesh.points.filter(p => p[2] === floorZ).map(([x, y]) => [x - 22, y - 17.5]);
  assert.equal(floor.length, 16);
  floor.sort(([x, y], [u, v]) => Math.atan2(y, x) - Math.atan2(v, u));
  return 2 * Math.min(...floor.map(([x, y], i) => {
    const [u, v] = floor[(i + 1) % floor.length];
    return Math.abs(x * v - y * u) / Math.hypot(x - u, y - v);
  }));
}

function parts(result, input, gap, length) {
  assert.deepEqual(result.parts.map(part => part.id), ["mount", "figure"]);
  const [mount, figure] = result.parts.map(stored);
  assert.equal(Math.min(...mount.points.map(p => p[0])), 12);
  assert.equal(Math.max(...mount.points.map(p => p[0])), 12 + length);
  assert.deepEqual(remote(figure), remote(input), "preserve each remote triangle, including orientation");
  assert.ok(result.clearanceLowerMm >= gap);
  for (const [i, mesh] of [mount, figure].entries()) {
    const part = result.parts[i];
    const diameter = opening(mesh, i === 0 ? 4 : 8);
    assert.ok(Math.abs(diameter - part.diameterMm) < 0.000001);
    assert.ok(Math.abs(diameter - (4 + 2 * gap + 0.00025)) < 0.00001);
    assert.equal(part.depthMm, 2);
    assert.ok(part.wallLowerMm >= 1 && part.volumeMm3 > 0);
  }
}

export function checkDense(dense) {
  const { baseline, retry, refused, tipEdit, mountEdit, fitEdit, mounts } = dense;
  assert.deepEqual(retry, baseline);
  assert.deepEqual(refused, {
    staleFigure: { ok: false, reason: "source-mismatch" }, staleSolid: { ok: false, reason: "conversion" },
    staleConversion: { ok: false, reason: "conversion" },
    protected: { ok: false, reason: "protection" }, shortBudget: { ok: false, reason: "limit", limit: "outputBytes" },
    shortInspection: { ok: false, reason: "limit", limit: "projectedPairs" },
    crossed: { ok: false, reason: "geometry" }, cancelled: "cancelled",
  });
  assert.notEqual(mounts[0].sourceSha256, mounts[1].sourceSha256);
  for (const m of mounts) assert.ok(m.surfaceErrorMm > 0 && m.surfaceErrorMm < 0.02);
  assert.ok(dense.source.bytes.length > 65536);
  assert.notEqual(dense.tip.sha256, dense.source.sha256);
  const input = stored(dense.source), tip = stored(dense.tip);
  parts(baseline, input, 0.125, 20);
  parts(mountEdit, input, 0.125, 22);
  parts(tipEdit, tip, 0.125, 20);
  parts(fitEdit, input, 0.25, 20);
  assert.deepEqual(baseline.parts[0], tipEdit.parts[0]);
  assert.deepEqual(baseline.parts[1], mountEdit.parts[1]);
  assert.notEqual(baseline.parts[1].sha256, tipEdit.parts[1].sha256);
  assert.notEqual(baseline.parts[0].sha256, mountEdit.parts[0].sha256);
  for (const [i, before] of baseline.parts.entries()) assert.notEqual(before.sha256, fitEdit.parts[i].sha256);
  return { figureBytes: dense.source.bytes.length, mounts, refused,
    cases: Object.fromEntries(Object.entries({ baseline, tipEdit, mountEdit, fitEdit }).map(([name, result]) => [
      name, { ...result, parts: result.parts.map(({ bytes, ...part }) => ({ ...part, bytes: bytes.length })) },
    ])),
  };
}
