import assert from "node:assert/strict";
import { join } from "node:path";

export async function exerciseKeys(page, origin, directory) {
  await page.route(`${origin}/keys.js`, route => route.fulfill({ path: join(directory, "keys.js") }));
  const { cancelled, tooBig, first, moved, retry } = await page.evaluate(async () => {
    async function split(x, limit, clearance, stop = false) {
      const worker = new Worker("/keys.js", { type: "module" });
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error("Split timeout")), 5000);
          worker.onerror = e => reject(Error(e.message));
          worker.onmessage = ({ data }) => {
            if (data !== "started") resolve(data);
            else if (stop) resolve("cancelled");
          };
          worker.postMessage({ x, envelope: [limit, 40, 20], clearance });
        });
      } finally {
        clearTimeout(timer);
        worker.terminate();
      }
    }
    return {
      first: await split(20, 176, 0.2), tooBig: await split(20, 175, 0.2),
      cancelled: await split(20, 176, 0.2, true), moved: await split(10, 176, 0.4), retry: await split(20, 176, 0.2),
    };
  });
  assert.equal(cancelled, "cancelled");
  assert.deepEqual(retry, first);
  assert.equal(tooBig.reason, "oversize");
  assert.equal(tooBig.conflicts.length, 1);
  assert.equal(tooBig.conflicts[0].excessMm, 1);
  assert.equal(first.source, moved.source);
  assert.notEqual(first.planSha256, moved.planSha256);
  assert.notDeepEqual(first.outputs, moved.outputs);
  for (const [result, span, gap] of [[first, 176, 0.2], [moved, 166, 0.4]]) {
    assert.deepEqual(result.ids, ["left", "right"]);
    assert.equal(result.span, span);
    assert.equal(result.width, 8);
    assert.ok(result.wall >= 2 && result.clearanceLowerMm >= gap);
    assert.ok(result.gap >= gap && result.gap <= gap + 0.00025);
  }
  console.log("Stored keyed split, assembly and envelope", { first, moved });
}
