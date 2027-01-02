import { exerciseMiniature } from "./miniature.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { packConsumer } from "./pack.mjs";
import { exerciseSculpt, reportPeak } from "./sculpt.mjs";
import { exerciseKeys } from "./keys.mjs";
import { exerciseCorrection } from "./correction.mjs";
import { exerciseScanRecovery } from "./scan-recovery.mjs";
import { exerciseScanMount } from "./scan-mount.mjs";

const directory = mkdtempSync(join(tmpdir(), "cad-consumer-"));
try {
  packConsumer(["consumer.ts", "analysis.ts", "comparison.ts", "organizer.ts", "sculpt-worker.ts",
    "keys.ts", "correction.ts", "scan-recovery-worker.ts"], directory, ["organizer-recess.ts"]);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ offline: true });
    // Give the module worker a same-origin document without running a web server.
    const origin = "https://consumer.invalid";
    await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.route(`${origin}/worker.js`, route => route.fulfill({ path: join(directory, "consumer.js") }));
    await page.route(`${origin}/analysis.js`, route => route.fulfill({ path: join(directory, "analysis.js") }));
    await page.route(`${origin}/comparison.js`, route => route.fulfill({ path: join(directory, "comparison.js") }));
    await page.route(`${origin}/organizer.js`, route => route.fulfill({ path: join(directory, "organizer.js") }));
    await page.goto(`${origin}/`);
    await exerciseMiniature(page, origin, directory);
    const replies = await page.evaluate(async () => {
      const worker = new Worker("/worker.js", { type: "module" });
      const analysis = new Worker("/analysis.js", { type: "module" });
      const comparison = new Worker("/comparison.js", { type: "module" });
      try {
        async function ask(request, target = worker) {
          let timeout;
          try {
            return await new Promise((resolve, reject) => {
              timeout = setTimeout(() => reject(new Error(`No reply for ${request}`)), 5000);
              target.onmessage = (event) => resolve(event.data);
              target.onerror = (event) => reject(new Error(event.message || "Failed to load worker"));
              target.postMessage(request);
            });
          } finally {
            clearTimeout(timeout);
          }
        }
        return {
          openings: [await ask(12), await ask(0), await ask(64)], evaluation: await ask("evaluate"),
          generated: await ask("generate"),
          analysis: await ask("analyse", analysis),
          comparison: await ask("compare", comparison),
        };
      } finally {
        worker.terminate();
        analysis.terminate();
        comparison.terminate();
      }
    });
    assert.deepEqual(replies.openings.map(v => typeof v === "number" ? v.toFixed(4) : v), ["5.9887", "invalid", "6.1925"]);
    assert.deepEqual(replies.generated, {
      refused: { ok: false, reason: "invalid-combination", fields: ["width", "wall"] }, spanMm: 48,
    });
    assert.deepEqual(replies.evaluation, {
      capability: "fixture.place", refused: "unsupported", calls: 1, disposed: 1, withdrawn: "withdrawn", id: "mount",
      reused: true, retained: 10, afterWithdrawal: 0,
      xyz: "[-8,18,31]", digest: "4b1a9c4bedf9d573c8b56d5c8485d68bf09c66ac039afbe7168a6ee4cd8c8569", original: "[1,2,3]",
    });
    const { split, stack, ...analysis } = replies.analysis;
    const { elapsedMs, ...inspection } = stack;
    assert.deepEqual(inspection, { volumeMm3: null, shells: 256, defects: 256, detached: true });
    console.log("Inspect 1024 faces in 256 separated shells", { elapsedMs });
    const { source, protection, ...polygon } = analysis.polygon;
    assert.deepEqual(protection, { refused: "anchor", name: "miniature/seat", gap: 0.5, deviation: 0 });
    assert.deepEqual({ ...analysis, polygon }, {
      mount: { original: 8, proposed: 10, fixed: -4 },
      scan: { refused: "hole", faces: 24 },
      wallMm: 0.25, unavailable: ["build-volume", "overhang", "small-gap"],
      detail: { counts: [3, 1, 3], lost: null, bound: 0, restored: [0, 1, 2] },
      manufacturing: { refused: "surface", volume: 4 },
      polygon: { refused: true, before: 2400, point: [-7, -5, 14], seat: [-10, -8, 0], oldTop: null, original: 8 },
      volume: null, defects: ["open-edge", "open-edge", "open-edge"], distance: 1,
      segments: [{ face: 0, start: [1, 0, 0], end: [1, 1, 0] }], samples: [1, 1, 1],
    });
    assert.equal(split.length, 2);
    assert.equal(split[0], 136192);
    assert.ok(Math.abs(split[1] - (104000 - 8.4 * 4.4 * 6.2)) < 0.0001);
    assert.deepEqual(replies.comparison, { compatible: false, changed: ["tip"] });
    const organizer = await page.evaluate(async () => {
      const { organize } = await import("/organizer.js");
      return (await organize()).report;
    });
    assert.deepEqual(organizer, {
      invalid: "invalid-combination", version: "unsupported", failed: "unsupported", recovered: true,
      original: [125.5, 83.5, 28], edited: [83.5, 83.5, 35], output: "bin", changed: true,
    });
    const recess = await page.evaluate(async () => {
      const { stocks, report } = await (await import("/organizer.js")).recessInputs();
      return { stocks: stocks.map(({ id, columns, size }) => ({ id, columns, size })), report };
    });
    assert.deepEqual(recess.stocks, [
      { id: "bin", columns: 3, size: [125.5, 83.5, 29] },
      { id: "bin", columns: 2, size: [83.5, 83.5, 29] },
    ]);
    assert.ok(Math.abs(recess.report.scale - 1.25) < 1e-10);
    assert.deepEqual([recess.report.samples, recess.report.inferredFaces, recess.report.sparse,
      recess.report.unchanged, recess.report.sourceErrorMm], [48, 16, "hole", true, null]);
    await exerciseSculpt(page, origin, directory, source);
    await exerciseKeys(page, origin, directory);
    await exerciseCorrection(page, origin, directory);
    console.log("Calibrated mixed-view scan recovery", await exerciseScanRecovery(page, origin, directory));
    console.log("Checked tilted scan mount", await exerciseScanMount(page));
    console.log(`Packed CAD reference, evaluation, analysis, manufacturing, comparison and sculpt passed in Chromium ${browser.version()}`);
  } finally {
    await browser.close();
  }
  await reportPeak();
} finally {
  rmSync(directory, { recursive: true, force: true });
}
