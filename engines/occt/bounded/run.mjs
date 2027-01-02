import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { audit } from "./audit.mjs";

const [build, site, reference] = process.argv.slice(2);
const isolated = process.argv.includes("--isolated");
const policy = dirname(fileURLToPath(import.meta.url));
const { wasm, worker, caller, pins, imports } = await audit({ build, site, policy });
const native = JSON.parse(readFileSync(reference, "utf8"));
const origin = "https://bounded-occt.invalid";
const scriptPolicy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'";

function shape(actual, expected) {
  assert.ok(Math.abs(actual.volumeMm3 - expected.volumeMm3) <= 0.001);
  assert.equal(actual.faces, expected.faces);
  assert.equal(actual.bounds.length, expected.bounds.length);
  actual.bounds.forEach((value, i) => assert.ok(Math.abs(value - expected.bounds[i]) <= 0.00001));
  assert.ok(actual.bytes > 0 && actual.bytes <= 262144);
}

function compare({ brackets, shell, bores, invalid, unsupported, preserved }) {
  assert.equal(brackets.length, native.length);
  for (const [i, bracket] of brackets.entries()) {
    shape(bracket, native[i].bracket);
    assert.deepEqual(bracket.bores, [{ x: 28 + 8 * i, y: 12, radius: 3 + i, depth: 4 }]);
  }
  shape(shell, native[1].enclosure);
  assert.equal(bores.length, 2);
  for (const [i, cut] of bores.entries()) {
    const hole = { x: 28 - 4 * i, y: 12, radius: 3 + i, depth: 4 - 2 * i };
    shape(cut, { volumeMm3: 19200 - Math.PI * hole.radius ** 2 * hole.depth, bounds: native[0].stock.bounds, faces: 8 });
    assert.deepEqual(cut.bores, [hole]);
  }
  assert.deepEqual(invalid, { ok: false, reason: "missing-reference", inputId: "stock", reference: "lost/edge" });
  assert.deepEqual(unsupported, { ok: false, reason: "unsupported" });
  assert.equal(preserved, true);
}

function peak() {
  const read = name => Number(readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8"));
  assert.equal(read("max"), 1024 ** 3);
  assert.equal(read("swap.max"), 0);
  const bytes = read("peak");
  assert.ok(bytes > 0 && bytes <= 1024 ** 3);
  return bytes;
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  page.on("console", message => { if (message.type() === "error") console.error(message.text()); });
  page.on("pageerror", error => console.error(error));
  const routes = {
    "/": { contentType: "text/html", body: "<!doctype html>", policy: `${scriptPolicy}; connect-src 'self'` },
    "/worker.js": { contentType: "text/javascript", body: worker, policy: `${scriptPolicy}; connect-src 'none'` },
    "/candidate-cases.js": { contentType: "text/javascript", body: caller },
    "/occt.wasm": { contentType: "application/wasm", body: wasm },
  };
  const unexpected = [];
  await page.route("**/*", route => {
    const { origin: from, pathname, search } = new URL(route.request().url());
    const file = from === origin && !search && Object.hasOwn(routes, pathname) ? routes[pathname] : undefined;
    if (!file) {
      unexpected.push(route.request().url());
      return route.abort();
    }
    const { contentType, body, policy } = file;
    return route.fulfill({ contentType, body, ...(policy ? { headers: { "Content-Security-Policy": policy } } : {}) });
  });
  await page.goto(origin);
  const results = await page.evaluate(async pins => {
    const wasm = await (await fetch("/occt.wasm")).arrayBuffer();
    return (await import("/candidate-cases.js")).exercise(wasm, pins);
  }, pins);
  assert.deepEqual(unexpected, []);
  compare(results);
  console.log(JSON.stringify({ kind: "bounded-occt-candidate", target: `${process.platform}-${process.arch}`,
    browser: browser.version(), pins, imports, fixedMemoryBytes: 256 * 1024 ** 2, peakBytes: isolated ? peak() : null, results }));
} finally {
  await browser.close();
}
