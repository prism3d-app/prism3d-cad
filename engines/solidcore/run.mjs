import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { compare } from "./compare.mjs";

// Avoid one large base64-encoded copy of the entire unoptimized binary in
// each Playwright/CDP transport layer. Transfer the assembled buffer once.
async function load(page, bytes) {
  const target = await page.evaluateHandle(size => new Uint8Array(size), bytes.length);
  const step = 1024 * 1024;
  for (let offset = 0; offset < bytes.length; offset += step) {
    const chunk = new Uint8Array(bytes.subarray(offset, offset + step));
    await target.evaluate((buffer, arg) => buffer.set(arg.chunk, arg.offset), { chunk, offset });
  }
  return target;
}

const native = JSON.parse(readFileSync("out/native.json", "utf8"));
const origin = "https://solidcore.invalid";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.route(`${origin}/worker.mjs`, route => route.fulfill({ path: "test/worker.mjs", contentType: "text/javascript" }));
  await page.goto(`${origin}/`);
  const bytes = await load(page, readFileSync("out/probe.wasm"));
  const start = performance.now();
  const result = await page.evaluate(async wasm => {
    const worker = new Worker("/worker.mjs", { type: "module" });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Solidcore deadline")), 30000);
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message || "Solidcore worker failed"));
        worker.postMessage(wasm, [wasm.buffer]);
      });
    } finally {
      clearTimeout(timer);
      worker.terminate();
    }
  }, bytes);
  assert.equal(result.error, undefined);
  assert.ok(result.linearBytes > 0 && result.linearBytes <= 64 * 1024 ** 2);
  compare(native, result.measurements);
  console.log(JSON.stringify({
    kind: "solidcore-reference", browser: browser.version(), workerMs: performance.now() - start,
    ...result,
  }));
} finally {
  await browser.close();
}
