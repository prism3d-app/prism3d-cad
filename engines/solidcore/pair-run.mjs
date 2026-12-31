import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const file = name => readFileSync(`out/${name}`);
const occtWorker = readFileSync("occt/adapter-worker.mjs");
const coreWorker = readFileSync("test/adapter-worker.mjs");
const exercise = readFileSync("test/pair.mjs");
const archive = hash(readFileSync("occt-wasm.tgz"));
const occt = {
  pins: {
    engine: hash(readFileSync("package/dist/occt-wasm.wasm")),
    adapter: hash(Buffer.concat([file("occt.js"), occtWorker])), extension: archive,
  },
  readerSha256: hash(Buffer.concat([exercise, Buffer.from(archive)])),
};
const rust = {
  pins: {
    engine: hash(file("bridge.wasm")), adapter: hash(Buffer.concat([file("solidcore.js"), coreWorker])),
    extension: hash(readFileSync("test/artifacts.sha256")),
  },
  readerSha256: hash(file("bridge")),
};

function readback(name) {
  const data = file(`${name}.bin`);
  return { bytes: data.length, sha256: hash(data), measurements: JSON.parse(file(`${name}.json`)) };
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  const origin = "https://compare.invalid";
  await page.route(`${origin}/`, route => route.fulfill({
    contentType: "text/html", body: '<!doctype html><input type="file" multiple>',
  }));
  for (const name of ["index.js", "types.js", "xcaf-document.js", "png.js", "svg.js", "views.js", "font5x7.js",
    "occt-wasm.js", "occt-wasm.wasm"]) {
    await page.route(`${origin}/dist/${name}`, route => route.fulfill({ path: `package/dist/${name}` }));
  }
  const scripts = [
    ["solidcore.js", file("solidcore.js")], ["occt.js", file("occt.js")], ["precision.js", file("precision.js")],
    ["solid-comparison.js", file("solid-comparison.js")], ["adapter-worker.mjs", coreWorker],
    ["occt-worker.mjs", occtWorker], ["pair.mjs", exercise],
  ];
  for (const [name, body] of scripts) {
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await page.goto(`${origin}/`);
  await page.setInputFiles("input", ["out/bridge.wasm", "out/stock.bin"]);
  const native = Object.fromEntries(["bracket-40-4", "bracket-48-4", "edited"].map(name => [name, readback(name)]));
  const reports = await page.evaluate(async args => (await import("/pair.mjs")).compare(args), { occt, rust, native });
  assert.deepEqual(reports.map(r => r.outputId), ["bracket", "bracket", "stock"]);
  assert.deepEqual(reports.map(r => r.expectedFaces), [9, 9, 8]);
  assert.deepEqual(reports.map(r => r.dimensionsMm.find(d => d.key === "x").adopted), [28, 36, 24]);
  assert.ok(reports.every(r => r.status === "within-limits" && r.volumeMm3.upper <= 0.001));
  console.log(JSON.stringify({ kind: "solid-comparison", browser: browser.version(),
    platform: `${process.platform}-${process.arch}/wasm32`, caller: hash(file("solid-comparison.js")), reports }));
} finally {
  await browser.close();
}
