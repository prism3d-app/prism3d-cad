import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkWallBodies, verifyWalls } from "./wall-checks.mjs";
import { checkBoreBodies, verifyBores } from "./bore-checks.mjs";
import { compareFeatures, comparePaths } from "./feature-checks.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const native = JSON.parse(readFileSync("test/reference.json", "utf8"));
const adapter = readFileSync("occt.js");
const worker = readFileSync("test/adapter-worker.mjs");
const pins = {
  engine: hash(readFileSync("package/dist/occt-wasm.wasm")),
  adapter: hash(Buffer.concat([adapter, worker])),
  extension: hash(readFileSync("occt-wasm.tgz")), // isolated test package, not a host approval
};
const sketchWorker = readFileSync("sketch-worker.js");
const solver = readFileSync("solver.wasm");
const sketchPins = {
  engine: hash(solver), adapter: hash(sketchWorker),
  extension: hash(Buffer.concat([adapter, sketchWorker, solver])),
};

function check(shape, volume, bounds) {
  assert.ok(Math.abs(shape.volumeMm3 - volume) <= 0.001, `expected ${volume}, got ${shape.volumeMm3}`);
  assert.deepEqual(shape.bounds, bounds);
  assert.ok(shape.bytes > 0 && shape.bytes <= 262144);
}

function compare({ brackets, edits, pair }) {
  assert.equal(brackets.stopped, "cancelled");
  assert.equal(brackets.refused, "limit");
  assert.equal(brackets.preserved, true);
  assert.equal(brackets.parts.length, native.length);
  for (const [i, { bracket, enclosure, blind }] of brackets.parts.entries()) {
    const reference = native[i], radius = 3 + i;
    for (const [actual, expected] of [[bracket, reference.bracket], [enclosure, reference.enclosure]]) {
      check(actual, expected.volumeMm3, expected.bounds);
      assert.equal(actual.faces, expected.faces);
    }
    const hole = { x: 28 + 8 * i, y: 12, radius, depth: 4 };
    assert.deepEqual(bracket.bores, [hole]);
    assert.deepEqual(blind.bores, [{ ...hole, depth: 2 }]);
    check(blind, reference.bracket.volumeMm3 + 2 * Math.PI * radius ** 2, reference.bracket.bounds);
  }
  assert.deepEqual(edits.invalid, { ok: false, reason: "invalid-feature", inputId: "stock", reference: "stock/top" });
  assert.deepEqual(edits.missing, { ok: false, reason: "missing-reference", inputId: "stock", reference: "lost/edge" });
  assert.equal(edits.preserved, true);
  const bounds = native[0].stock.bounds;
  check(edits.imported, 19200, bounds);
  check(edits.drilled, 19200 - 3 * Math.PI * 9 * 4, bounds);
  assert.deepEqual(edits.drilled.bores, [10, 20, 30].map(x => ({ x, y: 12, radius: 3, depth: 4 })));
  assert.equal(edits.pockets.length, 2);
  for (const [i, shape] of edits.pockets.entries()) {
    const hole = { x: 28 - 4 * i, y: 12, radius: 3 + i, depth: 4 - 2 * i };
    check(shape, 19200 - Math.PI * hole.radius ** 2 * hole.depth, bounds);
    assert.equal(shape.faces, 8);
    assert.deepEqual(shape.bores, [hole]);
  }
  assert.equal(edits.mounts.length, 2);
  for (const [i, mount] of edits.mounts.entries()) {
    check(mount, 19200 - 2 * Math.PI * 4 * 4, bounds);
    // Circle fits use floating point, unlike the exact integer pattern above.
    assert.equal(mount.bores.length, 2);
    for (const [j, bore] of mount.bores.entries()) {
      const expectedX = j === 0 ? 10 : 22 + 2 * i;
      assert.ok(Math.hypot(bore.x - expectedX, bore.y - 12, bore.radius - 2, bore.depth - 4) < 1e-6);
    }
  }
  check(pair.a, 19200, bounds);
  check(pair.b, 19200, [0, 0, 0, 24, 40, 20]);
  check(pair.cut, 16 * 24 * 20, [24, 0, 0, 40, 24, 20]);
  assert.equal(pair.split, "disconnected-result");
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  const origin = "https://solids.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const name of ["index.js", "types.js", "xcaf-document.js", "png.js", "svg.js", "views.js", "font5x7.js",
    "occt-wasm.js", "occt-wasm.wasm"]) {
    await page.route(`${origin}/dist/${name}`, route => route.fulfill({ path: `package/dist/${name}` }));
  }
  for (const [name, body] of [["occt.js", adapter], ["adapter-worker.mjs", worker], ["precision.js", readFileSync("precision.js")],
    ["path.mjs", readFileSync("test/path.mjs")],
    ["profile.mjs", readFileSync("test/profile.mjs")], ["section.mjs", readFileSync("test/section.mjs")],
    ["sketch-worker.js", sketchWorker], ["edge.mjs", readFileSync("test/edge.mjs")],
    ["outline.mjs", readFileSync("test/outline.mjs")],
    ["walls.mjs", readFileSync("test/walls.mjs")], ["bores.mjs", readFileSync("test/bores.mjs")],
    ["exercise.mjs", readFileSync("test/exercise.mjs")],
    ["inspect-body.mjs", readFileSync("test/inspect-body.mjs")]]) {
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType: "text/javascript", body }));
  }
  await page.route(`${origin}/solver.wasm`, route => route.fulfill({ contentType: "application/wasm", body: solver }));
  await page.goto(`${origin}/`);
  const wallStart = performance.now();
  const { bodies, results: walls } = await page.evaluate(async args =>
    (await import("/exercise.mjs")).exercisePrism(...args), [pins, sketchPins, "walls"]);
  const wallMs = performance.now() - wallStart;
  assert.ok(wallMs <= 30000);
  verifyWalls(walls);
  checkWallBodies(Object.fromEntries(Object.entries(bodies).map(([id, part]) => [id, part.measurement])));
  console.log(JSON.stringify({ kind: "occt-walls", pins, sketchPins, browser: browser.version(), wallMs, walls }));
  const boreStart = performance.now();
  const { bodies: holes, results: bores } = await page.evaluate(async args =>
    (await import("/exercise.mjs")).exercisePrism(...args), [pins, sketchPins, "bores"]);
  const boreMs = performance.now() - boreStart;
  assert.ok(boreMs <= 30000);
  verifyBores(bores);
  checkBoreBodies(Object.fromEntries(Object.entries(holes).map(([id, part]) => [id, part.measurement])), false);
  console.log(JSON.stringify({ kind: "occt-bores", pins, sketchPins, browser: browser.version(), boreMs, bores }));
  const start = performance.now();
  const results = await page.evaluate(async args => (await import("/exercise.mjs")).exercise(...args), [pins, sketchPins]);
  const elapsedMs = performance.now() - start;
  compare(results);
  compareFeatures(results.features);
  assert.ok(elapsedMs <= 60000);
  const pathStart = performance.now();
  const paths = await page.evaluate(async args => (await import("/path.mjs")).paths(...args), [pins, sketchPins]);
  const pathMs = performance.now() - pathStart;
  assert.ok(pathMs <= 30000);
  comparePaths(paths);
  for (const batch of [bodies, holes, paths.bodies]) {
    for (const [name, part] of Object.entries(batch)) {
      assert.ok(!Object.hasOwn(results.features.bodies, name));
      results.features.bodies[name] = part;
    }
  }
  console.log(JSON.stringify({ kind: "occt-paths", pins, sketchPins, browser: browser.version(), pathMs,
    sweeps: paths.sweeps, lofts: paths.lofts }));
  for (const [name, part] of Object.entries(results.features.bodies)) {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error("Invalid feature name");
    const bytes = Buffer.from(part.binary, "base64");
    assert.equal(bytes.length, part.measurement.bytes);
    if (process.argv[2]) writeFileSync(`${process.argv[2]}/${name}.brep`, bytes);
    delete part.binary;
  }
  if (process.argv[2]) {
    const measurements = Object.fromEntries(Object.entries(results.features.bodies).map(([id, part]) => [id, part.measurement]));
    writeFileSync(`${process.argv[2]}/browser.json`, JSON.stringify(measurements));
    const report = { pins, browser: browser.version(), platform: `${process.platform}-${process.arch}/wasm32`,
      license: JSON.parse(readFileSync("package/package.json", "utf8")).license,
      brackets: results.brackets };
    writeFileSync(`${process.argv[2]}/bracket.json`, JSON.stringify(report));
  }
  console.log(JSON.stringify({ kind: "occt-adapter", pins, browser: browser.version(), elapsedMs, results }));
} finally {
  await browser.close();
}
