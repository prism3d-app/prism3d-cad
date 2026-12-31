import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const local = process.argv[2] === "--local";
const directory = local ? process.argv[3] : "target/dense";
const mode = process.argv[local ? 4 : 3];
const framing = process.argv[local ? 5 : 4] ?? "detail";
const symmetry = process.argv[local ? 6 : 5] ?? "none";
const hardware = process.env.CAD_REQUIRE_HARDWARE === "1";
assert.ok(["detail", "whole", "paired"].includes(framing));
assert.ok(symmetry === "none" || (symmetry === "mirror-x" && framing === "whole"));
if (mode === "pocket" || mode === "startup") assert.equal(framing, "detail");
if (hardware) assert.ok(local && mode === "startup");
const memory = name => readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8").trim();

function checkTiming(run) {
  const { preparationMs, firstMs, firstFeedbackMs, copyMs, contextMs, workerMs, basisMs, rendererMs, baselineMs } = run;
  const baseline = [run.profileMs, run.drawMs, run.readbackMs, run.contourMs];
  for (const ms of [preparationMs, firstMs, firstFeedbackMs, copyMs, contextMs, workerMs,
    run.guardMs, basisMs, rendererMs, run.cullMs, baselineMs, ...baseline]) {
    assert.ok(Number.isFinite(ms) && ms >= 0);
  }
  assert.ok(run.cullMs <= rendererMs);
  assert.ok(Math.abs(baseline.reduce((a, b) => a + b) - baselineMs) < 0.001);
  // Worker time can overlap the context. Allow for separate clock rounding.
  assert.ok(workerMs <= basisMs + 1);
  assert.ok(copyMs + contextMs <= basisMs + 0.001);
  assert.ok(run.guardMs + basisMs + rendererMs + baselineMs <= preparationMs + 0.001);
  assert.ok(Math.abs(firstFeedbackMs - preparationMs - firstMs) < 0.001);
  assert.ok(run.longestFrameGapMs > 0 && run.longestFrameGapMs <= run.longestGapMs);
  assert.ok(run.longestGapMs <= run.durationMs);
}

function checkShading(run, { samples, superseded, preparationMs }) {
  const { shading, combined } = run;
  assert.ok(run.maxLightError <= 1);
  assert.ok(run.finalLitPixels > 0);
  assert.ok(combined.changed >= Math.max(run.changed, shading.changed));
  assert.ok(combined.changed <= run.changed + shading.changed);
  assert.ok(combined.changed <= samples - superseded - 1);
  assert.ok(combined.longestGapMs >= run.longestFrameGapMs);
  assert.ok(combined.longestGapMs <= Math.min(run.longestGapMs, shading.longestGapMs));
  assert.equal(combined.firstFeedbackMs, Math.min(run.firstFeedbackMs, shading.firstFeedbackMs ?? Infinity));
  if (shading.changed) {
    assert.ok(shading.firstFeedbackMs >= preparationMs);
    assert.ok(shading.firstFeedbackMs < preparationMs + run.durationMs);
  } else {
    assert.equal(shading.firstFeedbackMs, null);
    assert.equal(shading.longestGapMs, run.durationMs);
  }
}

function checkPocket(result) {
  assert.equal(result.control, "protected-draw");
  for (const ms of [result.inspectionMs, result.previewMs, result.refusalMs, result.rebuildMs]) assert.ok(ms > 0);
  const threat = { ok: false, reason: "threat" };
  assert.deepEqual(result.refused, { masked: threat, reflected: threat, tight: { ok: false, reason: "clearance" } });
  assert.equal(result.referenceFaces, 24_128);
  assert.equal(result.work.faces, 3 * 24_128 + 12);
  assert.equal(result.moved, 24);
  assert.notEqual(result.source, result.sha256);
  assert.equal(result.evidence.length, 1);
  const plan = result.evidence[0];
  assert.equal(plan.name, "figure/pin");
  for (const report of [plan.original, plan.current, plan.candidate]) {
    assert.equal(report.faces.length, 160);
    assert.deepEqual(report.faces, plan.original.faces);
    assert.equal(report.deviationUpperMm, 0);
    assert.ok(Math.abs(report.opening.measuredDiameterMm - Math.cos(Math.PI / 32)) < 1e-6);
    assert.equal(report.clearance.distanceMm, 0.125);
    assert.ok(report.clearance.distanceMm - report.clearance.errorMm >= 0.124);
  }
  checkRuns(result, 12_066 * 16, 0);
}

if (!local) {
  assert.equal(process.argv[2], "--isolated");
  assert.equal(Number(memory("max")), 1024 ** 3);
  assert.equal(Number(memory("swap.max")), 0);
  assert.equal(`${process.platform}-${process.arch}`, "linux-arm64");
}

// Software WebGL is permitted only in this offline fixture. Report what
// actually ran instead of treating a CI software raster as hardware timing.
const softwareFlag = "--enable-unsafe-swiftshader";
const browser = await chromium.launch(hardware
  ? { headless: false, ignoreDefaultArgs: [softwareFlag] }
  : { args: [softwareFlag] });
try {
  assert.equal(browser.version(), "161.0.8219.4");
  const page = await browser.newPage({ offline: true, viewport: { width: 512, height: 480 } });
  page.on("console", message => console.error(message.text()));
  page.on("crash", () => console.error("Draw page crashed"));
  const origin = "https://draw.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body style='margin:0'>" }));
  for (const name of ["draw-trial", "draw-pocket", "draw-worker", "dense-worker"]) {
    await page.route(`${origin}/${name}.js`, route => route.fulfill({ path: `${directory}/${name}.js` }));
  }
  await page.goto(`${origin}/`);
  let result;
  if (mode === "pocket") result = await page.evaluate(async () => (await import("/draw-pocket.js")).protectedDraw());
  else if (mode === "startup") result = await page.evaluate(async () => (await import("/draw-trial.js")).startup());
  else result = await page.evaluate(async ([kind, view, mirror]) =>
      (await import("/draw-trial.js")).exercise(kind, view, mirror), [mode, framing, symmetry]);
  console.log(JSON.stringify({ browser: browser.version(), isolated: !local, ...result }));
  if (mode === "pocket") checkPocket(result);
  else if (mode === "startup") checkStartup(result);
  else checkBrush(result);
} finally {
  await browser.close();
  if (!local) {
    const peakBytes = Number(memory("peak")), events = memory("events");
    console.log(JSON.stringify({ peakBytes, events }));
    assert.ok(peakBytes > 0 && peakBytes < 1024 ** 3);
    assert.doesNotMatch(events, /^oom(?:_kill)? [1-9]/m);
  }
}

function checkStartup(result) {
  assert.equal(result.control, "startup");
  assert.equal(result.sample, 4);
  assert.notEqual(result.source, result.sha256);
  assert.equal(result.trials.length, 12);
  assert.equal(result.retry.policy, "preview-first");
  assert.equal(result.retry.warm, false);
  const { detailDisplacementPx, detailLitPixels, detailFaces, device } = result.retry;
  assert.ok(detailDisplacementPx > 0 || detailLitPixels > 0);
  assert.ok(detailFaces > 0 && detailFaces < 100_000);
  if (hardware) assert.doesNotMatch(device, /unknown|swiftshader|software|llvmpipe|softpipe|basic render/i);
  const keys = new Set();
  for (const run of result.trials) {
    assert.ok([0, 1, 2].includes(run.pair));
    keys.add(`${run.pair}/${run.warm}/${run.policy}`);
  }
  assert.equal(keys.size, 12);
  for (const run of [...result.trials, result.retry]) {
    checkStartupRaster(run, result.retry);
    checkStartupTiming(run);
  }
}

function checkStartupRaster(run, retry) {
  assert.equal(run.drawnFaces, 100_000);
  assert.equal(run.packBytes, 983_040);
  for (const key of ["device", "detailFaces", "uploadBytes", "detailDisplacementPx", "detailLitPixels"]) {
    assert.equal(run[key], retry[key]);
  }
  for (const raster of [run.baseline, run.edit]) {
    assert.equal(raster.wholeContourError, 0);
    assert.ok(raster.detailContourError <= 1);
    assert.ok(raster.maxLightError <= 1);
  }
}

function checkStartupTiming(run) {
  assert.ok(run.policy === "blocking" || run.policy === "preview-first");
  assert.equal(typeof run.warm, "boolean");
  for (const ms of [run.preflightMs, run.baselineCallMs, run.submitMs, run.rasterMs, run.downloadMs]) {
    assert.ok(Number.isFinite(ms) && ms >= 0);
  }
  assert.equal(run.preflightMs > 0, run.warm);
  if (run.policy === "preview-first") assert.equal(run.baselineCallMs, 0);
  else assert.ok(run.baselineCallMs <= run.submitMs);
  assert.ok(run.submitMs <= run.rasterMs && run.rasterMs <= run.downloadMs);
}

function checkBrush(result) {
  assert.equal(result.mode, mode);
  assert.equal(result.symmetry, symmetry);
  assert.equal(result.framing, framing);
  assert.equal(result.pixelsPerMm, framing === "detail" ? 160 : 12);
  assert.equal(result.detailPixelsPerMm, framing === "paired" ? 160 : null);
  assert.equal(result.faces, 100_000);
  assert.equal(result.referenceFaces, result.faces);
  assert.ok(result.projectionControl.changed > 1);
  // The offset plane puts the two outermost dabs beyond the end vertices'
  // brush radius. Every other mode follows the crest exactly.
  assert.equal(result.moved - result.reflected, mode === "flatten" ? 32 : 34);
  assert.equal(result.reflected, symmetry === "mirror-x" ? 25 : 0);
  const vertexBytes = 50_002 * (["inflate", "deflate", "smooth"].includes(mode) ? 28 : 16);
  // In the whole view a single pixel may be the entire deformation.
  checkRuns(result, vertexBytes, framing === "detail" ? 1 : 0);
}

function checkRuns(result, vertexBytes, finalTolerancePx) {
  assert.equal(result.runs.length, 3);
  for (const run of result.runs) {
    assert.ok(run.changed > 1);
    assert.ok(run.directPx > 0);
    if (symmetry === "mirror-x") assert.ok(run.reflectedPx > 0);
    else assert.equal(run.reflectedPx, 0);
    assert.equal(run.finalDisplacementPx, Math.max(run.directPx, run.reflectedPx));
    if (framing !== "detail") assert.equal(run.drawnFaces, result.referenceFaces);
    else assert.ok(run.drawnFaces > 0 && run.drawnFaces < result.referenceFaces);
    assert.equal(run.uploadBytes, vertexBytes + 12 * (run.drawnFaces + (run.detailFaces ?? 0)));
    checkTiming(run);
    checkShading(run, run);
    assert.ok(run.maxTraceErrorPx <= 1);
    assert.ok(run.maxContourErrorPx <= finalTolerancePx);
    checkDetail(run, result.referenceFaces);
  }
}

function checkDetail(run, referenceFaces) {
  const { detailFaces, lens } = run;
  if (framing !== "paired") {
    assert.equal(detailFaces, null);
    assert.equal(lens, null);
    return;
  }
  assert.ok(detailFaces > 0 && detailFaces < referenceFaces);
  assert.ok(lens.directPx > run.directPx);
  assert.equal(lens.reflectedPx, 0);
  assert.equal(lens.finalDisplacementPx, lens.directPx);
  assert.equal(lens.longestFrameGapMs, run.longestFrameGapMs);
  assert.ok(lens.changed > 1);
  assert.ok(Math.abs(lens.firstFeedbackMs - run.preparationMs - lens.firstMs) < 0.001);
  assert.ok(lens.maxTraceErrorPx <= 1);
  assert.ok(lens.maxContourErrorPx <= 1);
  checkShading(lens, run);
}
