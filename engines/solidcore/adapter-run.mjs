import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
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

function compare({ bracketRecovery, holeRecovery, preserved, parts, missing, multiple, invalid, unsupported }) {
  for (const result of [bracketRecovery, holeRecovery]) {
    assert.deepEqual(result.refused, { ok: false, reason: "limit" });
    assert.deepEqual(result.stopped, { ok: false, reason: "cancelled" });
    assert.deepEqual(result.timedOut, { ok: false, reason: "timeout" });
  }
  assert.deepEqual(unsupported, { ok: false, reason: "unsupported" });
  assert.equal(preserved, true);
  assert.equal(parts.length, 4);
  const location = { ok: false, inputId: "stock", reference: "stock/top" };
  assert.deepEqual(missing, { ...location, reason: "missing-reference", reference: "unknown" });
  assert.deepEqual(multiple, { ...location, reason: "ambiguous-reference" });
  assert.deepEqual(invalid, { ...location, reason: "invalid-feature" });
}

const origin = "https://solidcore.invalid";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  await page.route(`${origin}/`, route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><input type="file" multiple>',
  }));
  for (const [name, body] of [["solidcore.js", adapter], ["adapter-worker.mjs", worker], ["precision.js", readFileSync("out/precision.js")],
    ["exercise.mjs", readFileSync("test/exercise.mjs")]]) {
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await page.goto(`${origin}/`);
  await page.setInputFiles("input", ["out/bridge.wasm", "out/stock.bin", "out/ambiguous.bin"]);
  const results = await page.evaluate(async pins => (await import("/exercise.mjs")).exercise(pins), pins);
  compare(results);
  const run = { browser: `Chromium ${browser.version()}`, platform: `${process.platform}-${process.arch}/wasm32`, pins, results };
  writeFileSync(process.argv[2], JSON.stringify(run));
  console.log(JSON.stringify({ kind: "solidcore-adapter", ...run }));
} finally {
  await browser.close();
}
