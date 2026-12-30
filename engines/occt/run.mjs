import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { compare } from "./compare.mjs";

const native = JSON.parse(readFileSync(new URL("./reference.json", import.meta.url), "utf8"));
const origin = "https://occt.invalid";
const files = new Set([
  "index.js", "types.js", "xcaf-document.js", "png.js", "svg.js", "views.js", "font5x7.js",
  "occt-wasm.js", "occt-wasm.wasm",
]);
const unexpected = [];
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.href === `${origin}/`) return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    if (url.href === `${origin}/worker.mjs`) return route.fulfill({ path: "test/worker.mjs", contentType: "text/javascript" });
    const file = url.pathname.slice("/dist/".length);
    if (url.href === `${origin}/dist/${file}` && files.has(file)) return route.fulfill({ path: `package/dist/${file}` });
    unexpected.push(url.href);
    return route.abort();
  });
  await page.goto(`${origin}/`);
  const start = performance.now();
  const result = await page.evaluate(async () => {
    const worker = new Worker("/worker.mjs", { type: "module" });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("OCCT reference timed out")), 30000);
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message || "OCCT worker failed to load"));
      });
    } finally {
      clearTimeout(timer);
      worker.terminate();
    }
  });
  assert.deepEqual(unexpected, []);
  assert.equal(result.error, undefined);
  compare(native, result);
  const counter = name => Number(readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8"));
  const cgroupPeakBytes = counter("peak");
  assert.equal(counter("swap.max"), 0);
  assert.equal(counter("max"), 1024 ** 3);
  assert.ok(cgroupPeakBytes > 0 && cgroupPeakBytes <= counter("max"));
  console.log(JSON.stringify({
    kind: "occt-step-reference", browser: browser.version(), elapsedMs: performance.now() - start,
    cgroupPeakBytes, ...result,
  }));
} finally {
  await browser.close();
}
