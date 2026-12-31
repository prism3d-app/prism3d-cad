import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const memory = name => Number(readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8"));
assert.equal(memory("max"), 1024 ** 3);
assert.equal(memory("swap.max"), 0);
assert.equal(`${process.platform}-${process.arch}`, "linux-arm64");
const browser = await chromium.launch();
const fixture = process.argv[2];
const organic = fixture === "organic";

function times(runs, key) {
  const values = runs.map(run => run[key]).sort((a, b) => a - b);
  const percentile = p => values[Math.ceil(values.length * p) - 1];
  return { median: percentile(0.5), p95: percentile(0.95) };
}

async function closed(page) {
  const report = await page.evaluate(async organic => (await import("/dense.js")).exercise(organic, 5), organic);
  assert.equal(report.faces, organic ? 100_000 : 10_000);
  assert.equal(report.matchesReference, true);
  assert.deepEqual(report.replaced, { ok: false, reason: "source-mismatch" });
  assert.deepEqual(report.malformed, { ok: false, reason: "invalid-mesh" });
  assert.deepEqual(report.crowded, { ok: false, reason: "limit", limit: "projectedPairs" });
  for (const item of report.capacity) assert.deepEqual(item, { ok: false, reason: "limit", limit: "bytes" });
  const { runs, ...details } = report;
  for (const run of runs) {
    assert.ok(Math.abs(run.volumeMm3 - report.expectedVolumeMm3) < 0.001);
    assert.equal(run.work.faces, report.faces);
    assert.ok(run.work.candidatePairs > report.faces * 5);
    assert.ok(run.replyBytes <= run.work.reportBytes);
    assert.equal(run.volumeMm3, runs[0].volumeMm3);
    assert.deepEqual(run.work, runs[0].work);
  }
  return {
    ...details, ...runs[0], repeats: runs.length, elapsedMs: times(runs, "elapsedMs"),
    inspectionMs: times(runs, "inspectionMs"), copyMs: times(runs, "copyMs"),
  };
}

async function strip(page) {
  const report = await page.evaluate(async () => (await import("/dense.js")).vertexBoundary());
  assert.equal(report.admitted.vertices, 60_000);
  assert.deepEqual(report.result, { ok: false, reason: "limit", limit: "diagnostics" });
  assert.deepEqual(report.oneAbove, { ok: false, reason: "limit", limit: "vertices" });
  return report;
}

function checkQueries(runs, shift) {
  const [delta, gap, nearest, probes] = runs.map(run => run.result.report);
  for (const direction of [delta.forward, delta.reverse]) {
    assert.ok(direction.lowerMm <= shift && shift <= direction.upperMm);
    assert.ok(direction.upperMm - direction.lowerMm <= 2.01e-8);
  }
  assert.equal(gap.distanceMm, shift);
  assert.deepEqual([gap.faceA, gap.faceB], [0, 0]);
  assert.equal(nearest.distanceMm, 1);
  assert.equal(nearest.face, 0);
  assert.equal(probes.samples.length, 8);
  assert.equal(probes.samples[0].thickness.mm, 24);
  assert.ok(Math.abs(probes.samples[1].thickness.mm - 16 * Math.cos(Math.PI / 50)) < 1e-5);
  for (const { result, replyBytes } of runs) {
    assert.ok(replyBytes <= result.work.reportBytes);
    assert.ok(result.work.candidates < 1_000_000);
  }
}

function summarize(samples) {
  assert.equal(samples.length, 5);
  for (const sample of samples) assert.deepEqual(sample.result, samples[0].result);
  return {
    ...samples[0], elapsedMs: times(samples, "elapsedMs"), copyMs: times(samples, "copyMs"),
    inspectionMs: times(samples, "inspectionMs"),
  };
}

async function queries(page) {
  const { runs, ...report } = await page.evaluate(async separated => (await import("/dense.js")).queries(separated),
    fixture === "separated");
  assert.deepEqual(report.refusal, { ok: false, reason: "limit", limit: "candidates" });
  const results = runs.map(summarize);
  checkQueries(results, report.shift);
  return { ...report, results };
}

function checkMiddle({ segments, ambiguousFaces, complete, sourceErrorMm }, sides, rings, height) {
  assert.equal(complete, true);
  assert.equal(sourceErrorMm, 1e-8);
  assert.deepEqual(ambiguousFaces, []);
  assert.equal(segments.length, 2 * sides);
  // Each side contributes two triangles from the strip between the middle rings.
  for (const [i, { face, start, end }] of segments.entries()) {
    assert.equal(face, Math.floor(i / 2) * 2 * rings + rings - 1 + i % 2);
    assert.equal(start[2], height);
    assert.equal(end[2], height);
    assert.notDeepEqual(start, end);
  }
}

async function sections(page) {
  const large = fixture === "section-organic";
  const { runs, bottom, ...details } = await page.evaluate(async big => (await import("/dense.js")).sections(big), large);
  const { result, ...timing } = summarize(runs);
  const [sides, rings, height] = large ? [100, 500, 18] : [50, 100, 12];
  if (large) assert.ok(details.cancelMs > 0);
  assert.deepEqual(details.refusal, { ok: false, reason: "limit", limit: "segments" });
  assert.equal(result.work.candidates, sides * rings * 2);
  assert.ok(timing.replyBytes <= result.work.reportBytes);
  checkMiddle(result.report, sides, rings, height);
  // One cap and both triangles of the first strip touch the plane per side.
  const base = bottom.result.report;
  assert.equal(base.complete, false);
  assert.equal(base.sourceErrorMm, null);
  assert.deepEqual(base.segments, []);
  assert.deepEqual(base.ambiguousFaces, Array.from({ length: 3 * sides }, (_, i) => Math.floor(i / 3) * 2 * rings + i % 3));
  assert.ok(bottom.replyBytes <= bottom.result.work.reportBytes);
  return { ...details, ...timing, work: result.work, bottomWork: bottom.result.work };
}

function checkCold(cold, digest) {
  // Exact float32 output of the independently checked masked draw.
  assert.equal(digest, "a450badae139d42aa88975f8c9f86882085c62216d88079dceb2e9fe676f9b30");
  assert.equal(cold.work.faces, 100_000);
  assert.equal(cold.work.alternatives, 1);
  assert.ok(cold.sourceMs > 0 && cold.recheckMs > 0);
  assert.equal(cold.indexMs, 0);
  assert.ok(cold.replyBytes <= cold.work.reportBytes);
}

async function coldBrush(page) {
  const cold = await page.evaluate(async id => (await import("/dense-brush.js")).coldBrush(id), fixture);
  checkCold(cold, cold.sha256);
  return cold;
}

async function brushes(page) {
  const single = fixture === "draw";
  const report = await page.evaluate(async one => (await import("/dense-brush.js")).brushes(one), single);
  assert.deepEqual(report.refusal, { ok: false, reason: "limit", limit: "alternatives" });
  assert.equal(report.evidence.work.faces, 100_000);
  assert.equal(report.evidence.work.alternatives, single ? 1 : 8);
  assert.deepEqual(report.moved, [14402, 14502, 14552]);
  assert.ok(report.evidence.sourceMs > 0 && report.evidence.indexMs > 0);
  assert.equal(report.evidence.recheckMs, 0);
  checkCold(report.cold, report.sha256);
  const [draw, grab, inflate, deflate, smooth, flatten, raised, recessed] = report.changes;
  assert.ok(Math.abs(draw[2] - 0.01) < 1e-6 && Math.abs(report.mirroredZ - 0.02) < 1e-6);
  if (single) return report;
  assert.ok(Math.abs(grab[1] - 0.005) < 1e-6);
  assert.ok(inflate[0] > 0 && deflate[0] < 0 && smooth[0] < 0 && flatten[0] > 0);
  assert.ok(raised[0] > 0 && recessed[0] < 0);
  for (const delta of [inflate, deflate, raised, recessed]) assert.ok(Math.abs(Math.hypot(...delta) - 0.005) < 1e-6);
  return report;
}

async function detail(page) {
  const report = await page.evaluate(async () => (await import("/dense-detail.js")).detail());
  assert.deepEqual(report.refused, { ok: false, reason: "limit", limit: "faces" });
  const { split, adaptive, restored } = report;
  const slots = Array.from({ length: 100 }, (_, i) => 290 + i * 998);
  assert.deepEqual(adaptive.affectedAfter, [...slots, ...Array.from({ length: 200 }, (_, i) => 99_800 + i)]);
  assert.deepEqual(restored.affectedFaces, adaptive.affectedAfter);
  assert.deepEqual(restored.affectedAfter, slots);
  assert.deepEqual(restored.after, { vertices: 49_902, faces: 99_800 });
  assert.deepEqual(adaptive.after, { vertices: 50_002, faces: 100_000 });
  assert.equal(adaptive.fans[0].weight, split.fans[0].weight);
  assert.equal(split.fans[0].weight, Math.fround(1 / 6));
  assert.ok(Math.abs(adaptive.fans[0].point[0] - split.fans[0].point[0] - 0.001 * 5 / 6) < 1e-6);
  assert.ok(adaptive.deviationUpperMm <= 0.002 && restored.deviationUpperMm <= 0.002);
  assert.notEqual(report.source, report.refined);
  return {
    source: report.source, mask: report.mask, undoBytes: report.undoBytes, refined: report.refined,
    refinedMask: report.refinedMask, runs: report.runs, refused: report.refused,
    splitUpperMm: split.deviationUpperMm, adaptiveUpperMm: adaptive.deviationUpperMm, inverseUpperMm: restored.deviationUpperMm,
  };
}

async function pocket(page) {
  const result = await page.evaluate(async () => (await import("/dense-pocket.js")).pocket());
  assert.deepEqual(result.crossing, { ok: false, reason: "threat" });
  assert.equal(result.evidence.length, 1);
  const plan = result.evidence[0];
  for (const report of [plan.original, plan.current, plan.candidate]) {
    assert.ok(Math.abs(report.opening.measuredDiameterMm - Math.cos(Math.PI / 32)) < 1e-6);
    assert.equal(report.clearance.distanceMm, 0.125);
    assert.equal(report.deviationUpperMm, 0);
    assert.equal(report.faces.length, 160);
  }
  assert.deepEqual(plan.original.faces, plan.candidate.faces);
  assert.equal(result.work.faces, 3 * 24_128 + 2 + 12);
  assert.ok(result.replyBytes <= result.work.reportBytes);
  const { evidence, ...summary } = result;
  return { ...summary, diameterMm: plan.candidate.opening.measuredDiameterMm, gap: plan.candidate.clearance };
}

function runFixture(page) {
  switch (fixture) {
    case "pocket": return pocket(page);
    case "detail": return detail(page);
    case "draw":
    case "brushes": return brushes(page);
    case "cold-1":
    case "cold-2":
    case "cold-3": return coldBrush(page);
    case "mechanical":
    case "organic": return closed(page);
    case "strip": return strip(page);
    case "separated":
    case "coincident": return queries(page);
    case "section-organic":
    case "section-mechanical": return sections(page);
    default: throw new Error("Unknown dense fixture");
  }
}

try {
  assert.equal(browser.version(), "161.0.8219.4");
  const page = await browser.newPage({ offline: true });
  const origin = "https://inspect.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const name of ["dense.js", "dense-worker.js", "dense-brush.js", "dense-detail.js", "dense-pocket.js"]) {
    await page.route(`${origin}/${name}`, route => route.fulfill({ path: `target/dense/${name}` }));
  }
  await page.goto(`${origin}/`);
  const baselineBytes = memory("current");
  const started = performance.now();
  const report = await runFixture(page);
  const workflowMs = performance.now() - started;
  const peakBytes = memory("peak");
  assert.ok(peakBytes > 0 && peakBytes < 1024 ** 3);
  console.log(JSON.stringify({ fixture, browser: browser.version(), baselineBytes, peakBytes, workflowMs, ...report }));
} finally {
  await browser.close();
}
