import assert from "node:assert/strict";
import { join } from "node:path";
import { packConsumer } from "./pack.mjs";

export async function exerciseMiniature(page, origin, directory) {
  const entries = ["miniature-worker", "miniature-reference", "miniature-fixture"];
  packConsumer(entries.map(name => `${name}.ts`), directory);
  for (const name of entries) {
    await page.route(`${origin}/${name}.js`, route => route.fulfill({ path: join(directory, `${name}.js`) }));
  }
  const report = await page.evaluate(async () => {
    const { fixture, pinched, feather, digest } = await import("/miniature-fixture.js");
    const { control } = await import("/miniature-reference.js");
    const bird = await fixture();
    const narrow = await fixture(pinched(1.8));
    const crease = await fixture(feather());
    const limits = { inputBytes: 4096, outputBytes: 8192, faces: 400, pairs: 150000 };
    async function run(input, edit = {}, budget = limits, cancel = false) {
      const worker = new Worker("/miniature-worker.js", { type: "module" });
      let timer;
      try {
        const result = await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error("Hollow timed out")), 10000);
          worker.onerror = e => reject(Error(e.message));
          worker.onmessage = ({ data }) => {
            if (data !== "started") resolve(data);
            else if (cancel) {
              worker.terminate();
              resolve("cancelled");
            }
          };
          worker.postMessage({ source: input.source, recipe: { ...input.recipe, ...edit }, limits: budget });
        });
        if (await digest(input.source.bytes) !== input.source.sha256) throw Error("Changed source");
        if (result.ok === false && "output" in result) throw Error("Partial shell");
        return result;
      } finally {
        clearTimeout(timer);
        worker.terminate();
      }
    }
    const cancelled = await run(bird, {}, limits, true);
    const limited = await run(bird, {}, { ...limits, pairs: 1 });
    const collision = await run(narrow);
    const collapse = await run(bird, { thicknessMm: 2 });
    const thin = await run(crease, { thicknessMm: 1.6, toleranceMm: 1.36 });
    const relaxed = await run(crease, { thicknessMm: 1.6, toleranceMm: 1.4 });
    const original = await run(bird);
    const edited = await run(bird, { thicknessMm: 1.25 });
    const replay = await run(bird);
    return {
      cancelled, limited, collision, collapse, thin,
      crease: await control(crease.source.bytes, relaxed),
      original: await control(bird.source.bytes, original),
      edited: await control(bird.source.bytes, edited),
      replay: original.output.sha256 === replay.output.sha256 && original.output.sha256 !== edited.output.sha256,
      counts: [original.lineage.cap.length, original.lineage.retained.length, original.lineage.lip.length],
    };
  });
  assert.equal(report.cancelled, "cancelled");
  assert.deepEqual(report.limited, { ok: false, reason: "limit", limit: "pairs" });
  assert.equal(report.collision.reason, "contact");
  assert.deepEqual(report.collision.faces, [64, 76]);
  assert.equal(report.collapse.reason, "collapse");
  assert.deepEqual(report.collapse.faces, [179]);
  assert.equal(report.thin.reason, "wall");
  assert.deepEqual(report.thin.faces, [68, 66]);
  assert.ok(report.crease.minimum < 0.24 && report.crease.paired > 0.24);
  assert.ok(Math.abs(report.crease.minimum - report.thin.wall.lowerMm) < 2e-8);
  assert.equal(report.replay, true);
  assert.deepEqual(report.counts, [12, 180, 24]);
  assert.ok(report.original.minimum > 0.81 && report.original.minimum < 0.82);
  assert.ok(report.edited.minimum > 1.01 && report.edited.minimum < 1.02);
  assert.deepEqual(report.original.section.map(x => x.toFixed(4)), ["-7.2712", "-6.2259", "8.5558", "9.5271"]);
  assert.deepEqual(report.edited.section.map(x => x.toFixed(4)), ["-7.2712", "-5.9641", "8.3127", "9.5271"]);
  console.log("Packed hollow bird (192 → 384 faces)", report.original, report.edited);
}
