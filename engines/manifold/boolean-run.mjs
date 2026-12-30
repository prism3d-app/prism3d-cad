import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { evidenceFailures } from "@prism3d/cad/qualification";
import { checkTopology, readMesh, signedVolume } from "../../packages/qualification/mesh.ts";
import { boundaryCases, cases } from "./cases.mjs";
import { checkedBytes, lockedDigest, peakMemory } from "./verify.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const asset = name => readFileSync(`target/manifold/${name}`);
const wasm = checkedBytes("boolean.wasm", asset("boolean.wasm"));
const sourceCommit = readFileSync(new URL("./upstream.commit", import.meta.url), "utf8").trim();
const worker = asset("boolean-worker.js");
const caller = asset("boolean.js");
const pins = {
  engine: hash(wasm),
  adapter: hash(worker),
  extension: hash(Buffer.concat([caller, worker, wasm])), // fixture bundle, not a grant
};

function nativeResults() {
  const bytes = checkedBytes("native.results", asset("native.results"));
  const errors = ["invalid-mesh", "disjoint", "contact-only", "empty-result", "disconnected-result"];
  let offset = 0;
  const results = [...cases, ...boundaryCases].map(test => {
    const size = bytes.readInt32LE(offset);
    offset += 4;
    if (test.reason) {
      assert.equal(errors[-size - 1], test.reason);
      return { test };
    }
    assert.ok(size > 0 && size <= bytes.length - offset);
    offset += size;
    return { test, native: bytes.subarray(offset - size, offset) };
  });
  assert.equal(offset, bytes.length);
  return results;
}

async function consumer(browser) {
  const page = await browser.newPage({ offline: true });
  const origin = "https://boolean.invalid";
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const [name, body] of [["boolean.js", caller], ["boolean-worker.js", worker], ["boolean.wasm", wasm]]) {
    const contentType = name.endsWith(".js") ? "text/javascript" : "application/wasm";
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType, body }));
  }
  await page.goto(`${origin}/`);
  return page;
}

async function evaluate(page, test) {
  const example = {
    operation: test.operation,
    stockId: test.stockId,
    part: new Uint8Array(test.part),
    tool: new Uint8Array(test.local?.bytes ?? test.tool),
    placement: test.local?.placement ?? { space: "design", units: "mm" },
  };
  const result = await page.evaluate(async ({ pins, example }) => {
    const { exercise } = await import("/boolean.js");
    return exercise(pins, example);
  }, { pins, example });
  assert.equal(result.unchanged, true);
  assert.equal(result.reason, test.reason, `${test.operation}: ${result.reason ?? "accepted"}`);
  return result;
}

function closedBody(bytes, expectedEuler = 2) {
  const { points, indices } = readMesh(bytes, 262144);
  assert.equal(checkTopology(points.length, indices), expectedEuler);
  let volumeMm3 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    volumeMm3 += signedVolume(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]);
  }
  return { points, volumeMm3 };
}

// A separate consumer check, not a change to the locked native reference.
async function recess(page) {
  await page.route("https://boolean.invalid/organizer.js", route => route.fulfill({
    contentType: "text/javascript", body: asset("organizer.js"),
  }));
  const { stocks, tool } = await page.evaluate(async () => (await import("/organizer.js")).organize());
  assert.equal(stocks.length, 2);
  for (const stock of stocks) {
    assert.equal(stock.id, "bin");
    const result = await evaluate(page, { operation: "difference", stockId: stock.id, part: stock.bytes, tool });
    const { volumeMm3 } = closedBody(Buffer.from(result.bytes));
    // Regular octagon of circumradius 5 mm cut 1.5 mm into the floor.
    const removed = stock.volumeMm3 - volumeMm3;
    assert.ok(Math.abs(removed - 75 * Math.SQRT2) < 0.001, `Recess volume: ${removed}`);
  }
}

function inspect(bytes, test) {
  const { points, volumeMm3 } = closedBody(bytes, test.euler);
  const axes = [0, 1, 2].map(axis => points.map(p => p[axis]));
  const bounds = [...axes.map(a => Math.min(...a)), ...axes.map(a => Math.max(...a))];
  const boundsErrorMm = Math.max(...bounds.map((value, i) => Math.abs(value - test.bounds[i])));
  checkCorners(points, test);
  return { volumeMm3, boundsErrorMm };
}

function checkCorners(points, test) {
  // The far clipped corner is outside the tool. Intersection retains the
  // two corners of the tool's inner edge instead.
  const retained = test.euler !== undefined ? [[0, 0], [4, 4]]
    : test.operation === "intersection" ? [[1, 1], [1, 2]] : [[4, 2], [3, 3]];
  for (const [x, y] of retained) {
    for (const z of [0, test.euler !== undefined ? 4 : 2]) {
      assert.ok(points.some(p => p[0] === x && p[1] === y && p[2] === z));
    }
  }
}

async function report(test, native, result, browser) {
  const output = Buffer.from(result.bytes);
  const target = {
    sourceCommit,
    license: "Apache-2.0 AND MIT AND Zlib", capability: `mesh.${test.operation}/1`,
    fixtureSha256: hash(Buffer.concat([test.part, test.local.bytes, Buffer.from(JSON.stringify(test.local.placement))])),
    nativeSha256: lockedDigest("boolean"), wasmSha256: lockedDigest("boolean.wasm"),
    platform: "linux-arm64/wasm32-serial", browser: "Chromium 161.0.8219.4",
  };
  const criteria = {
    target, inputBytes: test.part.length + test.local.bytes.length,
    maxOutputBytes: 262144, maxElapsedMs: 10000, maxResidentBytes: 1024 ** 3,
    measurements: {
      volumeMm3: { expected: test.volume, tolerance: 0.001 },
      boundsErrorMm: { expected: 0, tolerance: 0.0001 },
    },
  };
  const observation = {
    target: { ...target, browser, platform: `${process.platform}-${process.arch}/wasm32-serial`, wasmSha256: pins.engine },
    inputBytes: criteria.inputBytes, outputBytes: output.length, elapsedMs: result.elapsedMs,
    measurements: inspect(output, test), memory: await peakMemory(criteria.maxResidentBytes),
    nativeAgreement: output.equals(native), topologyValid: true, unchangedRegions: true,
    recovery: result.recovery,
  };
  const gaps = evidenceFailures(criteria, observation);
  console.log(JSON.stringify({ kind: "boolean-fixture", pins, criteria, observation, reference: inspect(native, test), gaps }));
  assert.deepEqual(gaps, []);
}

const batch = nativeResults().filter(({ test }) => test.operation === process.argv[2]);
const positive = batch.filter(entry => entry.native && entry.test.local);
assert.equal(positive.length, 1);
const [primary] = positive;
const browser = await chromium.launch();
let result;
try {
  const page = await consumer(browser);
  for (const entry of batch.filter(item => item.native && !item.test.local)) {
    const actual = await evaluate(page, entry.test);
    const bytes = Buffer.from(actual.bytes);
    assert.ok(bytes.equals(entry.native));
    const { volumeMm3, boundsErrorMm } = inspect(bytes, entry.test);
    assert.ok(Math.abs(volumeMm3 - entry.test.volume) < 0.001 && boundsErrorMm < 0.0001);
    console.log("Connected cut", { volumeMm3, euler: entry.test.euler });
  }
  for (const { test: control } of batch.filter(entry => !entry.native)) {
    const refusal = await evaluate(page, control);
    console.log(control.operation, refusal.reason);
  }
  result = await evaluate(page, primary.test);
  if (primary.test.operation === "difference") await recess(page);
} finally {
  await browser.close();
}
await report(primary.test, primary.native, result, `Chromium ${browser.version()}`);
