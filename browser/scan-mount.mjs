import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mountFixture, normal, panels, place, unplace } from "./scan-mount-fixture.mjs";

async function run(page, fixture) {
  return page.evaluate(async ({ grip, options, accepted }) => {
    const snapshot = JSON.stringify({ grip, options, accepted });
    const revised = { ...options, mount: { ...options.mount, spacing: { fixed: "mount/left", confirmedMm: 14 } } };
    function ask(next, cancel = false) {
      const start = performance.now(), worker = new Worker("/scan-recovery-worker.js", { type: "module" });
      let timer;
      return new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error("Tilted mount timed out")), 5_000);
        worker.onerror = event => reject(Error(event.message));
        worker.onmessage = ({ data }) => {
          if (data !== "started") resolve({ ...data, roundTripMs: performance.now() - start });
          else if (cancel) resolve("cancelled");
        };
        worker.postMessage({ kind: "mount", grip, options: next, accepted });
      }).finally(() => {
        clearTimeout(timer);
        worker.terminate();
      });
    }
    const sparse = structuredClone(options);
    sparse.mount.holes[0].near = sparse.mount.holes[0].near.slice(0, 4);
    const unknown = structuredClone(options);
    unknown.mount.holes[1].far[0].index = accepted.length;
    const wrongPatch = { ...options, patches: options.patches.map((patch, i, list) => ({ ...patch, faces: list[1 - i].faces })) };
    const report = {
      baseline: await ask(options), edited: await ask(revised), sparse: await ask(sparse), unknown: await ask(unknown),
      wrongPatch: await ask(wrongPatch), overhang: await ask({ ...revised, mount: { ...revised.mount,
        spacing: { fixed: "mount/left", confirmedMm: 24 } } }),
      budget: await ask({ ...options, maxFaces: options.maxFaces - 1 }),
      wall: await ask({ ...options, minWallMm: 3 }),
      changedSample: await ask({ ...options, maxMeasuredOffsetMm: 0.005 }),
      cancelled: await ask(revised, true), retry: await ask(revised),
    };
    return { ...report, intact: JSON.stringify({ grip, options, accepted }) === snapshot };
  }, fixture);
}

function approx(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${expected} ± ${tolerance}, got ${actual}`);
}

function point(actual, expected, tolerance) {
  actual.forEach((value, i) => approx(value, expected[i], tolerance));
}

function triangle(mesh, id) {
  return mesh.indices.slice(id * 3, id * 3 + 3).map(v => mesh.points[v]);
}

function checkRetained(result, { grip, options }) {
  const removed = new Set(options.patches.flatMap(patch => patch.faces));
  const ids = Array.from({ length: grip.indices.length / 3 }, (_, i) => i).filter(i => !removed.has(i));
  assert.deepEqual(result.retained.fromFaces, ids);
  for (const [i, id] of ids.entries()) assert.deepEqual(triangle(result.mesh, i), triangle(grip, id));
  assert.equal(result.retained.surfaceDeviationMm, 0);
  assert.ok(result.retained.measuredUpperMm >= 0.007 && result.retained.measuredUpperMm < 0.00701);
}

function checkWitnesses(result, { accepted, options }) {
  assert.equal(result.seat.name, "mount/seat");
  point(result.seat.normal, normal);
  point(result.seat.origin, place([-15, -6, 0]));
  assert.ok(result.seat.maxResidualMm < 1e-10);
  assert.ok(result.seatUpperMm < 1e-7);
  const exact = (actual, refs) => {
    assert.deepEqual(actual.map(({ observation, index }) => ({ observation, index })), refs);
    for (const { observation, index, point } of actual) assert.deepEqual({ observation, index, point }, accepted[index]);
  };
  exact(result.retained.witnesses, options.retained);
  exact(result.seat.samples, options.mount.plane);
  for (const bore of result.fitted) {
    const { near, far } = options.mount.holes.find(hole => hole.name === bore.name);
    exact(bore.residuals, [...near, ...far]);
    exact(result.sketch.find(sketch => sketch.name === bore.name).deviation, [...near, ...far]);
    assert.equal(bore.confidence.sampleCount, 32);
    assert.ok(bore.maxResidualMm > 0.012 && bore.maxResidualMm < 0.014);
  }
}

function checkBore(result, { name, x, radius, depth }, shift) {
  const bore = result.fitted.find(item => item.name === name);
  const sketch = result.sketch.find(item => item.name === name);
  point(bore.axis, normal.map(v => -v));
  point(unplace(bore.center), [x, 0.75, 0], 0.002);
  point(unplace(sketch.center), [x + shift, 0.75, 0], 0.002);
  approx(bore.diameterMm, 2 * radius, 0.002);
  approx(bore.depthMm, depth);
  const patch = result.rebuilt.find(item => item.bore === name);
  assert.ok(patch.stockWallLowerMm > 2.7 && patch.sourceUpperMm < 0.013);
  // Independently extract the two newly tessellated rings from the returned
  // triangles, not from the fitter or any repeat of its least-squares solve.
  const used = new Set(result.mesh.indices.slice(patch.first * 3, (patch.first + patch.count) * 3));
  const vertices = [...used].map(id => unplace(result.mesh.points[id]));
  const floor = vertices.filter(p => Math.abs(p[2] + depth) < 1e-8);
  const opening = vertices.filter(([a, b, z]) => Math.abs(z) < 1e-8 && Math.hypot(a - x - shift, b - 0.75) < 3);
  for (const ring of [opening, floor]) {
    assert.equal(ring.length, 16);
    const center = [0, 1].map(i => ring.reduce((sum, p) => sum + p[i] / ring.length, 0));
    point(center, [x + shift, 0.75], 0.002);
    for (const [a, b] of ring) approx(Math.hypot(a - center[0], b - center[1]), radius, 0.002);
  }
}

function checkRefusals(report) {
  const expected = { sparse: ["insufficient", "mount/right"], unknown: ["unmeasured", "mount/left"],
    wrongPatch: ["deviation", "mount/left"], overhang: ["patch", "mount/right"], budget: ["budget", "grip"],
    wall: ["wall", "mount/left"], changedSample: ["deviation", "retained"] };
  for (const [key, [reason, region]] of Object.entries(expected)) {
    assert.deepEqual(report[key].result, { ok: false, reason, region });
    assert.equal(report[key].volumeMm3, null);
  }
  assert.equal(report.cancelled, "cancelled");
  assert.ok(report.intact);
}

export async function exerciseScanMount(page) {
  const fixture = mountFixture(), report = await run(page, fixture);
  checkRefusals(report);
  const { baseline, edited, retry } = report;
  assert.deepEqual(edited.result, retry.result);
  assert.equal(JSON.stringify(edited.result.mesh), JSON.stringify(retry.result.mesh));
  assert.equal(edited.volumeMm3, retry.volumeMm3);
  for (const [reply, spacing] of [[baseline, 12], [edited, 14]]) {
    const { result, volumeMm3, workerMs, roundTripMs } = reply;
    assert.equal(result.ok, true, JSON.stringify(result).slice(0, 256));
    assert.ok(volumeMm3 > 5100 && volumeMm3 < 5200);
    assert.ok(workerMs >= 0 && workerMs <= roundTripMs);
    approx(result.spacingMm, 12, 0.002);
    approx(result.proposedSpacingMm, spacing, 0.002);
    for (const panel of panels) checkBore(result, panel, panel.name === "mount/right" ? spacing - 12 : 0);
    checkRetained(result, fixture);
    checkWitnesses(result, fixture);
  }
  const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  return { fixtureSha256: hash(fixture), meshSha256: [baseline, edited].map(reply => hash(reply.result.mesh)),
    witnesses: fixture.accepted.length, faces: edited.result.mesh.indices.length / 3,
    unchangedFaces: edited.result.retained.fromFaces.length, retainedUpperMm: edited.result.retained.measuredUpperMm,
    webLowerMm: edited.result.webLowerMm, workerMs: [baseline, edited, retry].map(reply => reply.workerMs),
    roundTripMs: [baseline, edited, retry].map(reply => reply.roundTripMs), refusals: 7, coldReplay: true };
}
