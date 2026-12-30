import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function exerciseSculpt(page, origin, directory, source) {
  await page.route(`${origin}/sculpt-worker.js`, route => route.fulfill({ path: join(directory, "sculpt-worker.js") }));
  const result = await page.evaluate(async mesh => {
    // The caller retains a byte snapshot, never transfers its editable source.
    const snapshot = () => new TextEncoder().encode(JSON.stringify(mesh));
    const before = snapshot();
    const unchanged = () => {
      const after = snapshot();
      return after.length === before.length && before.every((b, i) => after[i] === b);
    };
    async function preview(maxFaces, cancel = false) {
      const worker = new Worker("/sculpt-worker.js", { type: "module" });
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Sculpt preview timed out")), 5000);
          worker.onerror = event => reject(new Error(event.message));
          worker.onmessage = ({ data }) => {
            if (data !== "started") resolve(data);
            else if (cancel) resolve("cancelled");
          };
          worker.postMessage({ mesh, maxFaces });
        });
      } finally {
        clearTimeout(timer);
        worker.terminate();
      }
    }
    const cancelled = await preview(32, true);
    const intact = unchanged();
    const refusal = await preview(31);
    const start = performance.now();
    const reply = await preview(32);
    const roundTripMs = performance.now() - start;
    const { volumeMm3, mask, moved, elapsedMs } = reply;
    reply.mesh.points[0][2] = 100; // Discard a modified preview.
    return { cancelled, intact, refusal, volumeMm3, mask, moved, elapsedMs, roundTripMs, unchanged: unchanged() };
  }, source);
  const { elapsedMs, roundTripMs, ...observations } = result;
  assert.deepEqual(observations, {
    cancelled: "cancelled", intact: true, refusal: "budget", volumeMm3: (2400 * 3 + 14 * 10) / 3,
    mask: [...Array(4).fill(1), ...Array(14).fill(0)], moved: [16, 17], unchanged: true,
  });
  console.log("Sculpt miniature (28 → 32 faces)", { elapsedMs, roundTripMs });
}

export async function reportPeak() {
  if (process.env.SCULPT_MEASURE !== "1") return;
  const memory = async name => Number(await readFile(`/sys/fs/cgroup/memory.${name}`, "utf8"));
  assert.equal(await memory("swap.max"), 0);
  assert.equal(await memory("max"), 1024 ** 3);
  const peakBytes = await memory("peak");
  assert.ok(peakBytes > 0 && peakBytes <= 1024 ** 3);
  console.log("Packed suite cgroup peak (includes Chromium and sculpt workers)", { peakBytes });
}
