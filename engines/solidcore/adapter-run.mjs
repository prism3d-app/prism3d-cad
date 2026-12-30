import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const fileHash = name => hash(readFileSync(`out/${name}`));
const adapter = readFileSync("out/solidcore.js");
const worker = readFileSync("test/adapter-worker.mjs");
const pins = {
  engine: fileHash("bridge.wasm"),
  adapter: hash(Buffer.concat([adapter, worker])),
  extension: hash(readFileSync("test/artifacts.sha256")), // reference bundle only, not authorization
};

function check(result, name) {
  assert.equal(result.sha256, fileHash(name), `${name} native B-rep mismatch`);
  assert.ok(result.bytes > 0 && result.bytes <= 262144);
  assert.ok(result.elapsedMs > 0 && result.elapsedMs <= 15000);
}

function compare({ refused, stopped, preserved, parts, missing, multiple, invalid, drilled }) {
  assert.deepEqual(refused, { ok: false, reason: "limit" });
  assert.deepEqual(stopped, { ok: false, reason: "cancelled" });
  assert.equal(preserved, true);
  assert.equal(parts.length, 4);
  for (const [i, name] of ["40-4", "40-2", "48-4", "48-2"].entries()) {
    check(parts[i], `bracket-${name}.bin`);
  }
  const location = { ok: false, inputId: "stock", reference: "stock/top" };
  assert.deepEqual(missing, { ...location, reason: "missing-reference", reference: "unknown" });
  assert.deepEqual(multiple, { ...location, reason: "ambiguous-reference" });
  assert.deepEqual(invalid, { ...location, reason: "invalid-feature" });
  check(drilled, "hole.bin");
}

const origin = "https://solidcore.invalid";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  await page.route(`${origin}/`, route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><input type="file" multiple>',
  }));
  for (const [name, body] of [["solidcore.js", adapter], ["adapter-worker.mjs", worker],
    ["exercise.mjs", readFileSync("test/exercise.mjs")]]) {
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await page.goto(`${origin}/`);
  await page.setInputFiles("input", ["out/bridge.wasm", "out/stock.bin", "out/ambiguous.bin"]);
  const results = await page.evaluate(async pins => (await import("/exercise.mjs")).exercise(pins), pins);
  compare(results);
  console.log(JSON.stringify({ kind: "solidcore-adapter", browser: browser.version(), pins, results }));
} finally {
  await browser.close();
}
