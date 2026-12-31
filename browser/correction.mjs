import assert from "node:assert/strict";
import { join } from "node:path";

export async function exerciseCorrection(page, origin, directory) {
  await page.route(`${origin}/correction.js`, route => route.fulfill({ path: join(directory, "correction.js") }));
  const observations = await page.evaluate(async () => {
    async function digest(bytes) {
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
    }
    // Sloping fin, with its fixed side at x = 0. Opposite rays from the
    // fixed side must be recomputed even though faces 10 and 11 cannot move.
    async function fin(width) {
      const bytes = new Uint8Array(8 + 12 * (8 + 12));
      new Uint32Array(bytes.buffer, 0, 2).set([8, 12]);
      new Float32Array(bytes.buffer, 8, 24).set([
        0, 0, 0, width, 0, 0, width, 2, 1, 0, 2, 1,
        0, 0, 8, width, 0, 8, width, 2, 9, 0, 2, 9,
      ]);
      new Uint32Array(bytes.buffer, 104).set([
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
        1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
      ]);
      return { bytes, sha256: await digest(bytes), errorMm: 0 };
    }
    const before = await fin(0.25), after = await fin(0.75);
    const plan = {
      version: 1, bodyId: "fin", placementSha256: await digest(new TextEncoder().encode("identity:design-mm")),
      before: { revision: "v1", sha256: before.sha256 }, after: { revision: "v2", sha256: after.sha256 },
      faces: Array.from({ length: 10 }, (_, i) => i), maxMoveMm: 0.5, process: { nozzleMm: 0.4 },
    };
    async function run(patch, cancel = false) {
      const worker = new Worker("/correction.js", { type: "module" });
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error("Correction timeout")), 5000);
          worker.onerror = event => reject(Error(event.message));
          worker.onmessage = ({ data }) => {
            if (data !== "started") resolve(data);
            else if (cancel) resolve("cancelled");
          };
          worker.postMessage({ before, after, plan: { ...plan, ...patch } });
        });
      } finally {
        clearTimeout(timer);
        worker.terminate();
      }
    }
    const first = await run({}), geometry = await run({ process: {} });
    const cancelled = await run({}, true), refused = await run({ faces: [6, 7] }), retry = await run({});
    const intact = before.sha256 === await digest(before.bytes) && after.sha256 === await digest(after.bytes);
    return { first, geometry, cancelled, refused, retry, intact };
  });
  const { first, geometry, cancelled, refused, retry, intact } = observations;
  assert.deepEqual(first, retry);
  assert.equal(intact, true);
  assert.equal(cancelled, "cancelled");
  assert.deepEqual(refused, { ok: false, reason: "outside-region" });
  assert.equal(first.ok, true);
  assert.equal(geometry.ok, true);
  assert.notEqual(first.planSha256, geometry.planSha256);
  assert.equal(geometry.before.unavailable.length, 5);
  assert.equal(first.before.samples[10].thickness.mm, 0.25);
  assert.equal(first.after.samples[10].thickness.mm, 0.75);
  assert.equal(first.before.findings.filter(f => f.kind === "thin-wall").length, 4);
  assert.equal(first.after.findings.filter(f => f.kind === "thin-wall").length, 0);
  assert.equal(first.after.findings.filter(f => f.kind === "fragile").length, 4);
  console.log("Correction: remote witness 0.25 → 0.75 mm, four fragile notices remain", first.planSha256);
}
