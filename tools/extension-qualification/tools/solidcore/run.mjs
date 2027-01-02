import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { chromium } from "playwright";
import { registry } from "../../__tests__/fixtures.ts";
import { digest } from "../manifold/package-candidate.mjs";
import { candidates } from "./package.mjs";
import { body, engine, envelope, limits } from "./profile.ts";

const isolated = process.argv.includes("--isolated");
const bore = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };
const original = { ...bore, lengthMm: 40, widthMm: 24, heightMm: 20, thicknessMm: 4 };
const edited = { ...original, lengthMm: 48, centerXMm: 36, radiusMm: 4, depthMm: 2 };
const pocket = { ...bore, count: 1, pitchMm: 0 };
const moved = { ...pocket, centerXMm: 24, radiusMm: 4, depthMm: 2 };
const read = name => readFileSync(`out/${name}`);
const stock = read("stock.bin");
const stockDigest = "0d7e5c737d3aa21e96909a5f2a684713647601cb145234a7ebb70fbf659e663b";
assert.equal(digest(stock), stockDigest, "Unreviewed native stock");

function host(material) {
  const { publicKey, signed } = registry();
  const manifest = [...material.profiles.values()].map(({ item }) => item.manifest);
  return { publicKey, signed, catalog: signed(manifest), manifest };
}

function binding(registry, selection, source = "release") {
  return { publicKey: registry.publicKey, catalog: registry.catalog, selection, grant: selection, qualified: selection, source };
}

async function uses(browser, material, use) {
  const context = await browser.newContext();
  const count = { fetches: 0, workers: 0 };
  const assets = new Map([
    ["/", { type: "text/html", bytes: Buffer.from("<!doctype html>") }],
    ["/caller.js", { type: "text/javascript", bytes: material.caller }],
    ["/solidcore-worker.js", { type: "text/javascript", bytes: material.worker, counter: "workers" }],
  ]);
  for (const { item } of material.profiles.values()) {
    assets.set(`/packages/${item.pin.sha256}.bin`, { type: "application/octet-stream", bytes: item.bytes, counter: "fetches" });
  }
  // Serving the large module over private loopback avoids base64-encoding it
  // through DevTools. Hosted Chromium and this server share a network-none container.
  const server = createServer((request, response) => {
    const asset = request.method === "GET" && assets.get(request.url);
    if (!asset) return response.writeHead(404).end();
    if (asset.counter) count[asset.counter]++;
    response.writeHead(200, { "Content-Type": asset.type, "Content-Length": asset.bytes.length, "Cache-Control": "no-store" });
    response.end(asset.bytes);
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    await context.route("**/*", route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(async () => (await import("/caller.js")).provisionSolidLedger());
    return await use(page, count);
  } finally {
    await context.close();
    server.close();
  }
}

function recipe(selection, parameters, source, reference) {
  const inputs = source ? [{ id: "stock", representation: body, bytes: source.length, sha256: digest(source),
    references: [reference], space: "design", units: "mm" }] : [];
  return {
    protocol: 1, version: 1, operation: selection.operation, toleranceMm: 0.001, parameters,
    pins: { engine, adapter: selection.adapter, extension: selection.sha256 },
    inputs, outputs: [{ id: source ? "stock" : "bracket", representation: body }],
  };
}

function run(page, scope, recipe, { stock, mode = "ordinary", withdrawal } = {}) {
  return page.evaluate(async job => (await import("/caller.js")).solidCase(job),
    { ...scope, recipe, stock: stock ? [...stock] : [], mode, withdrawal: withdrawal ?? scope.catalog });
}

function verify(page, scope) {
  return page.evaluate(async job => (await import("/caller.js")).verifySolid(job), scope);
}

function refuse(report, reason, reads = 0, starts = 0) {
  assert.deepEqual(report.result, { ok: false, reason });
  assert.deepEqual([report.reads, report.starts], [reads, starts]);
  return reason;
}

function matches(report, requested, name) {
  const { result, reads, starts, elapsedMs } = report;
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual([reads, starts], [requested.inputs.length, 1]);
  assert.equal(result.id, requested.outputs[0].id);
  assert.equal(result.representation, body);
  assert.ok(result.bytes > 0 && result.bytes <= limits.maxOutputBytes);
  const native = read(`${name}.bin`);
  assert.equal(result.bytes, native.length);
  assert.equal(result.outputSha256, digest(native), "B-rep differs from the independently built native output");
  assert.equal(result.recipeSha256, digest(JSON.stringify(requested)));
  return { ...result, elapsedMs, nativeAgreement: true, measurements: JSON.parse(read(`${name}.json`)) };
}

async function bracket(browser, material, registry) {
  const create = material.profiles.get("solid.bracket").selection;
  const cut = material.profiles.get("solid.holes").selection;
  return uses(browser, material, async (page, count) => {
    const scope = binding(registry, create);
    const requested = recipe(create, original);
    refuse(await run(page, { ...scope, grant: cut }, requested), "permission");
    refuse(await run(page, { ...scope, qualified: cut }, requested), "unqualified");
    const unsupported = { ...requested, operation: "solid.enclosure" };
    refuse(await run(page, scope, unsupported), "unsupported");
    assert.deepEqual(count, { fetches: 0, workers: 0 });
    const result = matches(await run(page, scope, requested), requested, "bracket-40-4");
    assert.deepEqual(count, { fetches: 1, workers: 1 });
    return result;
  });
}

async function hole(browser, material, registry, parameters, name) {
  const { selection } = material.profiles.get("solid.holes");
  return uses(browser, material, async (page, count) => {
    const requested = recipe(selection, parameters, stock, "stock/top");
    const result = matches(await run(page, binding(registry, selection), requested, { stock }), requested, name);
    assert.deepEqual(count, { fetches: 1, workers: 1 });
    assert.equal(digest(stock), stockDigest);
    return result;
  });
}

async function invalidReference(browser, material, registry, source, reference, reason, starts) {
  const { selection } = material.profiles.get("solid.holes");
  return uses(browser, material, async (page, count) => {
    const requested = recipe(selection, pocket, source, reference);
    const report = await run(page, binding(registry, selection), requested, { stock: source });
    assert.deepEqual(report.result, { ok: false, reason, inputId: "stock", reference });
    assert.deepEqual([report.reads, report.starts], [1, starts]);
    assert.deepEqual(count, { fetches: 1, workers: 1 });
    return report.result;
  });
}

async function interrupt(browser, material, registry, requested, selection, mode, withdrawal) {
  return uses(browser, material, async (page, count) => {
    const scope = binding(registry, selection);
    const report = await run(page, scope, requested, { mode, withdrawal });
    const reason = { cancel: "cancelled", withdraw: "stale", stale: "stale", timeout: "timeout" };
    const initial = refuse(report, reason[mode], 0, 1);
    assert.deepEqual(count, { fetches: 1, workers: 1 });
    if (mode === "withdraw") {
      const revoked = await verify(page, { ...scope, catalog: withdrawal, source: "cache" });
      assert.equal(revoked, "revoked");
      assert.deepEqual(count, { fetches: 1, workers: 1 });
      return { initial, revoked };
    }
    // The verified worker charge is retained. Never silently reclaim it.
    refuse(await run(page, { ...scope, source: "cache" }, requested), "limit");
    assert.deepEqual(count, { fetches: 1, workers: 1 });
    return { initial, samePartition: "limit" };
  });
}

async function recovery(browser, material, registry) {
  const { selection } = material.profiles.get("solid.bracket");
  const requested = recipe(selection, edited);
  const { id, version } = selection;
  const withdrawal = registry.signed(registry.manifest.filter(item => item.id !== id), { sequence: 2, revoked: [{ id, version }] });
  const cancelled = await interrupt(browser, material, registry, requested, selection, "cancel");
  const withdrawn = await interrupt(browser, material, registry, requested, selection, "withdraw", withdrawal);
  const stale = await interrupt(browser, material, registry, requested, selection, "stale");
  const timeout = await interrupt(browser, material, registry, requested, selection, "timeout");
  // Fresh partition after accounted cleanup. Verify release, then execute only from cache.
  const retry = await uses(browser, material, async (page, count) => {
    const scope = binding(registry, selection);
    assert.equal(await verify(page, scope), "verified");
    assert.deepEqual(count, { fetches: 1, workers: 0 });
    const result = matches(await run(page, { ...scope, source: "cache" }, requested), requested, "bracket-48-2");
    assert.deepEqual(count, { fetches: 1, workers: 1 });
    return result;
  });
  return { cancelled, withdrawn, stale, timeout, retry };
}

function peakMemory() {
  const counter = name => Number(readFileSync(`/sys/fs/cgroup/memory.${name}`, "utf8"));
  assert.equal(counter("max"), envelope.ceilingBytes);
  assert.equal(counter("swap.max"), 0);
  const bytes = counter("peak");
  assert.ok(bytes > 0 && bytes <= envelope.ceilingBytes);
  return { method: "isolated-no-swap-cgroup-peak", bytes };
}

const browser = await chromium.launch();
try {
  const target = `${process.platform}-${process.arch}/wasm32-chromium-${browser.version()}`;
  if (isolated) assert.equal(target, "linux-arm64/wasm32-chromium-161.0.8219.4");
  const material = await candidates(target, isolated);
  const registry = host(material);
  const before = await bracket(browser, material, registry);
  const first = await hole(browser, material, registry, pocket, "hole");
  const second = await hole(browser, material, registry, moved, "edited");
  assert.notEqual(first.outputSha256, second.outputSha256);
  const missing = await invalidReference(browser, material, registry, stock, "unknown", "missing-reference", 0);
  const ambiguous = await invalidReference(browser, material, registry, read("ambiguous.bin"), "stock/top", "ambiguous-reference", 1);
  const lifecycle = await recovery(browser, material, registry);
  const profiles = [...material.profiles.values()].map(({ item, inventory }) =>
    ({ pin: item.pin, packageBytes: item.bytes.length, ...inventory }));
  console.log(JSON.stringify({ kind: "signed-solidcore-trial", target, profiles, envelope, limits,
    before, first, second, missing, ambiguous, lifecycle, memory: isolated ? peakMemory() : null }));
} finally {
  await browser.close();
}
