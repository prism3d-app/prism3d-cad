import assert from "node:assert/strict";
import { stored, remote } from "./verify-dense.mjs";

function volume({ points, indices }) {
  let six = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [[x, y, z], [a, b, c], [u, v, w]] = indices.slice(i, i + 3).map(id => points[id]);
    six += x * (b * w - c * v) + y * (c * u - a * w) + z * (a * v - b * u);
  }
  return six / 6;
}

function checked(result, figure, extent) {
  const { part, work, expectedVolumeMm3, reservation, union } = result;
  assert.equal(part.id, "joined");
  assert.notEqual(part.sha256, union.outputSha256);
  assert.ok(work.operandBytes.every(n => n > 0 && n < 65536));
  assert.ok(union.bytes < 262144);
  assert.ok(part.bytes.length <= reservation.outputBytes);
  assert.equal(work.restored.bytes, part.bytes.length);
  const mesh = stored(part);
  assert.equal(Math.min(...mesh.points.map(p => p[0])), 12);
  assert.equal(Math.max(...mesh.points.map(p => p[0])), extent);
  assert.deepEqual(remote(mesh), remote(figure));
  assert.ok(Math.abs(volume(mesh) - expectedVolumeMm3) < 0.001);
  assert.ok(Math.abs(volume(mesh) - part.volumeMm3) < 0.000001);
  return { ...result, part: { ...part, bytes: part.bytes.length } };
}

export function checkJoin({ figure, baseline, retry, widened, refusals }) {
  assert.ok(figure.bytes.length > 65536);
  assert.deepEqual(retry, baseline);
  assert.deepEqual(refusals, {
    gap: { result: { ok: false, reason: "overlap" }, dispatches: 0 },
    face: { result: { ok: false, reason: "overlap" }, dispatches: 0 },
    edge: { result: { ok: false, reason: "overlap" }, dispatches: 0 },
    point: { result: { ok: false, reason: "overlap" }, dispatches: 0 },
    collar: { result: { ok: false, reason: "geometry" }, dispatches: 0 },
    source: { result: { ok: false, reason: "source-mismatch" }, dispatches: 0 },
    conversion: { result: { ok: false, reason: "conversion" }, dispatches: 0 },
    protect: { result: { ok: false, reason: "protection" }, dispatches: 0 },
    budget: { result: { ok: false, reason: "limit", limit: "operandBytes" }, dispatches: 0 },
    staleUnion: { result: { ok: false, reason: "invalid-result" }, dispatches: 1 },
    extraShell: { result: { ok: false, reason: "geometry" }, dispatches: 1 },
    cancelled: { result: { ok: false, reason: "cancelled" }, dispatches: 1 },
    wrongVolume: { result: { ok: false, reason: "joined-evidence" }, dispatches: 1 },
  });
  const source = stored(figure);
  assert.notEqual(baseline.part.sha256, widened.part.sha256);
  assert.ok(Math.abs(widened.part.volumeMm3 - baseline.part.volumeMm3 - 180) < 0.001);
  return { figure: { sha256: figure.sha256, bytes: figure.bytes.length },
    baseline: checked(baseline, source, 32), widened: checked(widened, source, 34), refusals };
}
