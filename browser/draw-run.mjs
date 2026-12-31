import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const local = process.argv[2] === "--local";
const directory = local ? process.argv[3] : "target/dense";
const mode = process.argv[local ? 4 : 3];
const framing = process.argv[local ? 5 : 4] ?? "detail";
const symmetry = process.argv[local ? 6 : 5] ?? "none";
assert.ok(framing === "detail" || framing === "whole");
assert.ok(symmetry === "none" || (symmetry === "mirror-x" && framing === "whole"));
const memory = name => readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8").trim();

function checkTiming(run) {
  const { preparationMs, firstMs, firstFeedbackMs, copyMs, contextMs, workerMs, basisMs, rendererMs, baselineMs } = run;
  const baseline = [run.profileMs, run.drawMs, run.readbackMs, run.contourMs];
  for (const ms of [preparationMs, firstMs, firstFeedbackMs, copyMs, contextMs, workerMs,
    basisMs, rendererMs, run.cullMs, baselineMs, ...baseline]) {
    assert.ok(Number.isFinite(ms) && ms >= 0);
  }
  assert.ok(run.cullMs <= rendererMs);
  assert.ok(Math.abs(baseline.reduce((a, b) => a + b) - baselineMs) < 0.001);
  // Worker time can overlap the context. Allow for separate clock rounding.
  assert.ok(workerMs <= basisMs + 1);
  assert.ok(copyMs + contextMs <= basisMs + 0.001);
  assert.ok(basisMs + rendererMs + baselineMs <= preparationMs + 0.001);
  assert.ok(Math.abs(firstFeedbackMs - preparationMs - firstMs) < 0.001);
  assert.ok(run.longestFrameGapMs > 0 && run.longestFrameGapMs <= run.longestGapMs);
  assert.ok(run.longestGapMs <= run.durationMs);
}

if (!local) {
  assert.equal(process.argv[2], "--isolated");
  assert.equal(Number(memory("max")), 1024 ** 3);
  assert.equal(Number(memory("swap.max")), 0);
  assert.equal(`${process.platform}-${process.arch}`, "linux-arm64");
}

// Software WebGL is permitted only in this offline fixture. Report what
// actually ran instead of treating a CI software raster as hardware timing.
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
try {
  assert.equal(browser.version(), "161.0.8219.4");
  const page = await browser.newPage({ offline: true, viewport: { width: 512, height: 480 } });
  page.on("console", message => console.error(message.text()));
  page.on("crash", () => console.error("Draw page crashed"));
  const origin = "https://draw.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body style='margin:0'>" }));
  for (const name of ["draw-trial", "draw-worker", "dense-worker"]) {
    await page.route(`${origin}/${name}.js`, route => route.fulfill({ path: `${directory}/${name}.js` }));
  }
  await page.goto(`${origin}/`);
  const result = await page.evaluate(async ([kind, view, mirror]) =>
    (await import("/draw-trial.js")).exercise(kind, view, mirror), [mode, framing, symmetry]);
  console.log(JSON.stringify({ browser: browser.version(), isolated: !local, ...result }));
  assert.equal(result.mode, mode);
  assert.equal(result.symmetry, symmetry);
  assert.equal(result.framing, framing);
  assert.equal(result.pixelsPerMm, framing === "whole" ? 12 : 160);
  assert.equal(result.faces, 100_000);
  assert.equal(result.referenceFaces, result.faces);
  assert.ok(result.projectionControl.changed > 1);
  // The offset plane puts the two outermost dabs beyond the end vertices'
  // brush radius. Every other mode follows the crest exactly.
  assert.equal(result.moved - result.reflected, mode === "flatten" ? 32 : 34);
  assert.equal(result.reflected, symmetry === "mirror-x" ? 25 : 0);
  assert.equal(result.runs.length, 3);
  const vertexBytes = 50_002 * (["inflate", "deflate", "smooth"].includes(mode) ? 28 : 16);
  for (const run of result.runs) {
    assert.ok(run.changed > 1);
    assert.ok(run.directPx > 0);
    if (symmetry === "mirror-x") assert.ok(run.reflectedPx > 0);
    else assert.equal(run.reflectedPx, 0);
    assert.equal(run.finalDisplacementPx, Math.max(run.directPx, run.reflectedPx));
    if (framing === "whole") assert.equal(run.drawnFaces, result.faces);
    else assert.ok(run.drawnFaces > 0 && run.drawnFaces < result.faces);
    assert.equal(run.uploadBytes, vertexBytes + 12 * run.drawnFaces);
    checkTiming(run);
    assert.ok(run.maxTraceErrorPx <= 1);
    // In the whole view a single pixel may be the entire deformation.
    assert.ok(run.maxContourErrorPx <= (framing === "whole" ? 0 : 1));
  }
} finally {
  await browser.close();
  if (!local) {
    const peakBytes = Number(memory("peak")), events = memory("events");
    console.log(JSON.stringify({ peakBytes, events }));
    assert.ok(peakBytes > 0 && peakBytes < 1024 ** 3);
    assert.doesNotMatch(events, /^oom(?:_kill)? [1-9]/m);
  }
}
