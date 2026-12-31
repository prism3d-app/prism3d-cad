import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkOccurrences } from "./feature-checks.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const adapter = readFileSync("occt.js"), worker = readFileSync("test/adapter-worker.mjs");
const pins = {
  engine: hash(readFileSync("package/dist/occt-wasm.wasm")),
  adapter: hash(Buffer.concat([adapter, worker])), extension: hash(readFileSync("occt-wasm.tgz")),
};
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  const origin = "https://occurrences.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const name of ["index.js", "types.js", "xcaf-document.js", "png.js", "svg.js", "views.js", "font5x7.js",
    "occt-wasm.js", "occt-wasm.wasm"]) {
    await page.route(`${origin}/dist/${name}`, route => route.fulfill({ path: `package/dist/${name}` }));
  }
  for (const [name, body] of [["occt.js", adapter], ["adapter-worker.mjs", worker],
    ["precision.js", readFileSync("precision.js")], ["occurrences.mjs", readFileSync("test/occurrences.mjs")]]) {
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await page.goto(`${origin}/`);
  const start = performance.now();
  const { bodies, row, flipped, pair, stale, preserved } =
    await page.evaluate(async p => (await import("/occurrences.mjs")).exercise(p), pins);
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs <= 60000);
  assert.deepEqual(row, { cancelled: "cancelled", limit: "limit", preserved: true, replay: true, independent: true });
  assert.equal(flipped.preserved, true);
  assert.equal(flipped.reencodedIdentical, false, "fixture must distinguish retaining bytes from reserialization");
  assert.deepEqual(flipped.probes, ["out", "in"]);
  assert.equal(stale, "source-mismatch");
  assert.equal(preserved, true);
  assert.equal(pair.contact, "contact-only");
  assert.equal(pair.disjoint, "disjoint");
  assert.equal(pair.preserved, true);
  assert.ok(Math.abs(pair.separation - 1) < 0.001 && Math.abs(pair.intersection - 96) < 0.001);
  const measurements = Object.fromEntries(Object.entries(bodies).map(([id, part]) => [id, part.measurement]));
  checkOccurrences(measurements);
  if (process.argv[2]) {
    const directory = process.argv[2];
    const path = `${directory}/browser.json`;
    const previous = JSON.parse(readFileSync(path, "utf8"));
    for (const [name, part] of Object.entries(bodies)) {
      assert.match(name, /^[a-z0-9-]+$/);
      assert.ok(!Object.hasOwn(previous, name));
      writeFileSync(`${directory}/${name}.brep`, Buffer.from(part.binary, "base64"), { flag: "wx" });
    }
    writeFileSync(path, JSON.stringify({ ...previous, ...measurements }));
  }
  console.log(JSON.stringify({ kind: "occt-occurrences", pins, browser: browser.version(), elapsedMs,
    row, flipped, pair, stale, preserved, measurements }));
} finally {
  await browser.close();
}
