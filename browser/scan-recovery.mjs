import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";

const sectors = 12, rings = 7, lengthMm = 42, markMm = 10, toleranceMm = 0.12;
const missing = 3 * sectors + 10;
const landmarks = [[0, 0, 0], [0, 0, lengthMm], [markMm, 0, 0]];

function idealPoint(cell) {
  const row = Math.floor(cell / sectors), angle = (cell % sectors) * 2 * Math.PI / sectors;
  const phase = row / (rings - 1);
  const radius = 5.4 + phase * 0.3 + 0.65 * Math.sin(Math.PI * phase)
    + 0.5 * Math.cos(angle) - 0.27 * Math.sin(2 * angle) + phase * 0.15 * Math.cos(3 * angle);
  return [radius * Math.cos(angle), radius * Math.sin(angle), lengthMm * phase];
}

function sample(cell, phase) {
  const [x, y, z] = idealPoint(cell);
  const radial = ((cell + phase) % 5 - 2) * 0.012;
  const factor = 1 + radial / Math.hypot(x, y);
  return [x * factor, y * factor, z + ((cell + phase) % 3 - 1) * 0.014];
}

function strip() {
  const cells = Array.from({ length: rings * 7 }, (_, i) => Math.floor(i / 7) * sectors + i % 7);
  const measured = cells.map(cell => sample(cell, 0));
  const place = ([x, y, z]) => [x - 3, y + 2, z + 6];
  const points = measured.map(place);
  const indices = [];
  for (let row = 0; row < rings - 1; row++) {
    for (let i = 0; i < 6; i++) {
      const a = row * 7 + i, b = a + 1;
      indices.push(a, b, b + 7, a, b + 7, a + 7);
    }
  }
  return {
    measured, cells, scan: { id: "strip", anchors: landmarks.map(place), units: "mm", scale: 1,
      data: { space: "design", units: "mm", errorMm: 0.02, points, indices } },
  };
}

function cloud() {
  const angles = [0, 5, 6, 7, 8, 9, 10, 11];
  const cells = Array.from({ length: rings }, (_, row) => angles.map(angle => row * sectors + angle)).flat()
    .filter(cell => cell !== missing);
  const measured = cells.map(cell => sample(cell, 3));
  // Two good witnesses in this shared cell outvote this radial outlier.
  const cell = 2 * sectors + 5, [x, y, z] = idealPoint(cell);
  const radius = Math.hypot(x, y), factor = 1 + 2 / radius;
  measured.push([x * factor, y * factor, z]);
  cells.push(cell);
  // Proper rotation about two axes, plus offset and nominal centimetres.
  // A hidden 5/4 scale correction is recovered from the named dimensions.
  const place = ([x, y, z]) => {
    const a = 0.6 * x - 0.8 * y, b = 0.8 * x + 0.6 * y, c = z;
    return [13 + a / 12.5, -7 + (0.8 * b - 0.6 * c) / 12.5, 5 + (0.6 * b + 0.8 * c) / 12.5];
  };
  return { measured, cells, scan: { id: "cloud", anchors: landmarks.map(place), units: "cm", scale: null, data: measured.map(place) } };
}

function fixture() {
  const views = [strip(), cloud()];
  const scans = views.map(({ scan }) => scan);
  const samples = views.reduce((count, { measured }) => count + measured.length, 0);
  const plan = { lengthMm, calibrationMm: markMm, rings, sectors, toleranceMm,
    minimumRadiusMm: 3, maxSamples: samples, maxFaces: 2 * sectors * rings, fill: [missing], capEnds: true };
  return { views, plan, scans, samples };
}

async function run(page, inputs) {
  return page.evaluate(async ({ plan, scans }) => {
    const original = JSON.stringify(scans);
    async function ask(request, cancel = false) {
      const start = performance.now();
      const worker = new Worker("/scan-recovery-worker.js", { type: "module" });
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error("Scan reconstruction timed out")), 5_000);
          worker.onerror = event => reject(Error(event.message));
          worker.onmessage = ({ data }) => {
            if (data !== "started") resolve({ ...data, roundTripMs: performance.now() - start });
            else if (cancel) {
              worker.terminate();
              resolve("cancelled");
            }
          };
          worker.postMessage(request);
        });
      } finally {
        clearTimeout(timer);
        worker.terminate();
      }
    }
    const [strip, cloud] = scans;
    const askPlan = (adjustment, selected = scans) => ask({ plan: { ...plan, ...adjustment }, scans: selected });
    const first = await askPlan({});
    const [origin, end, mark] = cloud.anchors;
    const offset = mark.map((value, i) => origin[i] + 0.8 * (value - origin[i]));
    const conflict = await askPlan({}, [strip, { ...cloud, anchors: [origin, end, offset] }]);
    const insufficient = await askPlan({}, [strip, { ...cloud, anchors: [origin, end, end] }]);
    const sparse = await askPlan({}, [strip, { ...cloud, data: cloud.data.slice(0, 2) }]);
    const hole = await askPlan({ fill: [] });
    const short = await askPlan({ maxSamples: plan.maxSamples - 1 });
    const cancelled = await ask({ plan, scans }, true);
    const retry = await askPlan({});
    return { first, conflict, insufficient, sparse, hole, short, cancelled, retry, intact: JSON.stringify(scans) === original };
  }, inputs);
}

function samePoint(actual, expected, tolerance = 1e-10) {
  assert.ok(Math.hypot(...actual.map((value, i) => value - expected[i])) <= tolerance, "wrong registered point");
}

function checkSamples({ observations, mesh, repairs }, views) {
  assert.deepEqual(repairs.interpolated, [missing]);
  assert.equal(repairs.cappedEnds, 2);
  const seen = new Set();
  for (const [cell, items] of observations.entries()) {
    assert.equal(items.length === 0, cell === missing);
    for (const sample of items) {
      const original = views.find(view => view.scan.id === sample.observation);
      assert.equal(original.cells[sample.index], cell);
      assert.equal(sample.cell, cell);
      samePoint(sample.point, original.measured[sample.index]);
      assert.ok(sample.offsetMm < toleranceMm);
      const key = `${sample.observation}/${sample.index}`;
      assert.ok(!seen.has(key), "duplicate witness");
      seen.add(key);
    }
    if (items.length) samePoint(mesh.points[cell], idealPoint(cell), 0.04);
  }
  const { measured } = views[1];
  assert.equal(repairs.rejected.length, 1);
  const [outlier] = repairs.rejected;
  assert.equal(outlier.observation, "cloud");
  assert.equal(outlier.index, measured.length - 1);
  samePoint(outlier.point, measured[outlier.index]);
  assert.equal(seen.size, views.reduce((total, view) => total + view.measured.length, 0) - 1);
}

function checkSurface({ mesh, inferredFaces, uncertainty }) {
  const cap = sectors * rings;
  assert.equal(mesh.points.length, cap + 2);
  assert.equal(mesh.indices.length / 3, 2 * sectors * rings);
  const expected = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    if (mesh.indices.slice(i, i + 3).some(index => index >= cap || index === missing)) expected.push(i / 3);
  }
  assert.deepEqual(inferredFaces, expected);
  assert.equal(expected.length, 2 * sectors + 6);
  const radii = [missing - sectors, missing + sectors, missing - 1, missing + 1]
    .map(index => Math.hypot(...mesh.points[index].slice(0, 2)));
  assert.ok(Math.abs(Math.hypot(...mesh.points[missing].slice(0, 2)) - radii.reduce((a, b) => a + b) / 4) < 1e-10);
  assert.ok(uncertainty.maxResidualMm <= 0.06 && uncertainty.maxResidualMm > 0);
  assert.equal(uncertainty.sourceErrorMm, null);
}

function checkCalibration({ registration }) {
  assert.deepEqual(registration.map(r => [r.observation, r.units, r.scaleSource, r.overlapCells]),
    [["strip", "mm", "provided", 0], ["cloud", "cm", "calibrated", 21]]);
  assert.ok(Math.abs(registration[1].scale - 1.25) < 1e-10);
  assert.ok(registration.every(r => r.residualMm <= 1e-10));
}

function checkRefusals(report) {
  assert.ok(report.intact);
  assert.equal(report.cancelled, "cancelled");
  for (const [key, reason] of [["conflict", "alignment"], ["insufficient", "invalid-input"], ["sparse", "overlap"],
    ["hole", "hole"], ["short", "budget"]]) {
    const { result, volumeMm3 } = report[key];
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.equal(volumeMm3, null);
    assert.ok(!("mesh" in result) && !("observations" in result));
  }
  assert.equal(report.conflict.result.observation, "cloud");
  assert.deepEqual(report.hole.result.cells, [missing]);
}

export async function exerciseScanRecovery(page, origin, directory) {
  await page.route(`${origin}/scan-recovery-worker.js`, route => route.fulfill({ path: join(directory, "scan-recovery-worker.js") }));
  const { plan, scans, views, samples } = fixture();
  const report = await run(page, { plan, scans });
  checkRefusals(report);
  const { result, volumeMm3, workerMs, roundTripMs } = report.first;
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(volumeMm3 > 0 && workerMs >= 0 && roundTripMs >= workerMs);
  assert.deepEqual(report.retry.result, result);
  assert.equal(report.retry.volumeMm3, volumeMm3);
  checkSamples(result, views);
  checkSurface(result);
  checkCalibration(result);
  const input = JSON.stringify({ plan, scans });
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  return { inputSha256: digest(input), meshSha256: digest(JSON.stringify(result.mesh)), samples, faces: plan.maxFaces,
    inferredFaces: result.inferredFaces.length, sampleResidualMm: result.uncertainty.maxResidualMm, scale: result.registration[1].scale,
    sourceErrorMm: result.uncertainty.sourceErrorMm, volumeMm3, workerMs, roundTripMs, jsonInputBytes: Buffer.byteLength(input) };
}
