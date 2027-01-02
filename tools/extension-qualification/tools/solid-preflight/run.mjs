import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { checkedInput, digest } from "../manifold/package-candidate.mjs";
import { declaredPrivateMemory } from "../wasm-abi.mjs";

const origin = "https://solid-preflight.invalid";
const pageBytes = 65536;
const GiB = 1024 ** 3;
const occtPath = "package/dist/occt-wasm.wasm";
const isolated = process.argv.includes("--isolated");

function lock(file, artifact) {
  const matches = readFileSync(file, "utf8").trim().split("\n").filter(line => line.split("  ")[1] === artifact);
  assert.equal(matches.length, 1);
  return matches[0].split("  ")[0];
}

async function inspectOcct(sha256) {
  const wasm = checkedInput("OCCT browser build", readFileSync(occtPath), sha256);
  const compiled = await WebAssembly.compile(wasm);
  const functions = WebAssembly.Module.imports(compiled);
  const memory = declaredPrivateMemory(wasm);
  assert.equal(functions.length, 53);
  assert.ok(functions.every(entry => entry.kind === "function" && entry.module === "a"));
  assert.deepEqual(memory, { initialPages: 2048, maximumPages: 65536, hasStart: false });
  return { imports: functions.length, ...memory, maximumBytes: memory.maximumPages * pageBytes };
}

function checkReport(report, module) {
  assert.equal(report.control, "settled");
  assert.equal(report.ceilingBytes, GiB);
  const availableBytes = report.ceilingBytes - report.residentBytes;
  for (const { need, status } of [report.create, report.cut]) {
    assert.equal(need.workingBytes, GiB);
    assert.ok(need.workingBytes > availableBytes);
    assert.equal(status, "limit");
  }
  assert.deepEqual([report.admitted, report.workers], [0, 0]);
  assert.equal(report.occt.workingBytes, GiB);
  assert.ok(module.maximumBytes > report.occt.workingBytes);
  return availableBytes;
}

const solidcore = lock("artifacts.sha256", "bridge.wasm");
const occt = lock("browser.sha256", occtPath);
const module = await inspectOcct(occt);
const caller = readFileSync("caller.js");
// These are inert adapter metadata bindings, not grants or signed packages.
const pins = engine => ({ engine, adapter: digest(caller), extension: "0".repeat(64) });
const browser = await chromium.launch();
try {
  const target = `${process.platform}-${process.arch}/wasm32-chromium-${browser.version()}`;
  if (isolated) assert.equal(target, "linux-arm64/wasm32-chromium-161.0.8219.4");
  const page = await browser.newPage({ offline: true });
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.route(`${origin}/caller.js`, route => route.fulfill({ contentType: "text/javascript", body: caller }));
  await page.goto(origin);
  const report = await page.evaluate(async args => (await import("/caller.js")).preflight(args),
    { solidcore: pins(solidcore), occt: pins(occt) });
  const availableBytes = checkReport(report, module);
  console.log(JSON.stringify({ kind: "solid-admission-preflight", target, pins: { solidcore, occt }, availableBytes,
    solidcore: { disposition: "insufficient-aggregate-budget", create: report.create, cut: report.cut },
    occt: { disposition: "unreviewed-imports-and-memory-maximum", need: report.occt, module },
    admitted: report.admitted, workers: report.workers }));
} finally {
  await browser.close();
}
