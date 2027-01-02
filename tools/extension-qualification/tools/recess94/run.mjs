import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registry } from "../../__tests__/fixtures.ts";
import { engine, signature } from "../manifold/profile.ts";
import { buildSha256, declarationSha256 } from "../organizer/protocol.ts";
import { organizerCandidate, signedPackage } from "../organizer/signed-run.mjs";
import { checkedCaller } from "./bundle-pin.mjs";

const origin = "https://recess94.invalid";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const sdkCommit = "6659164fe605b3dc8371d70865b68a6dfe510a6d";
const width = "columns"; // Bound by control ID, not by recipe position.
const edits = { wallMm: 3, lip: true, magnets: true };
const expectedCuts = new Map([
  [3, "d32f3e2f1e90a3fb0675b61d6369830d567332d2c14402851300a59380d58e37"],
  [2, "73eea606fe94069e89041bd17e29b8345dfc793c592058673549b0ae4087b18c"],
]);
const no = reason => ({ ok: false, reason });

function setup(target, mesh) {
  const locked = organizerCandidate(target, "organizer/dist");
  const worker = locked.bundles.worker;
  const { caller, adapter } = checkedCaller("recess94/dist/recess-caller.js");
  const loaded = { adapter, worker: locked.loaded.worker, target };
  const declaration = readFileSync("organizer/dist/declaration.json");
  const organizer = signedPackage(readFileSync("organizer/dist/expand.wasm"), declaration, loaded, "test.organizer-recess94");
  const { publicKey, signed } = registry();
  const catalog = signed([organizer.manifest, mesh.item.manifest]);
  const withdrawal = signed([mesh.item.manifest],
    { sequence: 2, revoked: [{ id: organizer.pin.id, version: organizer.pin.version }] });
  const selected = { ...organizer.pin, ...loaded };
  // The stock builder is host-owned code in the exact same reviewed caller,
  // not an executable extension. Its grant is independent of expansion.
  const stock = { engine: adapter, adapter,
    extension: hash(JSON.stringify(["host-stock-fixture", sdkCommit, adapter, target, "fixture.organizer", 1])) };
  const expansion = { publicKey, catalog, selected, authorized: selected, qualified: selected, loaded, stock, revision: "bin/1" };
  return { organizer, declaration: declaration.toString(), caller, worker, expansion, withdrawal, mesh };
}

async function trial(browser, material, use) {
  const context = await browser.newContext({ offline: true });
  const fetches = [];
  const workers = { organizer: 0, mesh: 0 };
  try {
    await context.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    for (const [name, item] of Object.entries({ organizer: material.organizer, mesh: material.mesh.item })) {
      await context.route(`${origin}/packages/${item.pin.sha256}.bin`, route => {
        fetches.push(name);
        return route.fulfill({ body: item.bytes });
      });
    }
    const organizer = await context.newPage(), mesh = await context.newPage();
    for (const [key, page, worker] of [["organizer", organizer, material.worker], ["mesh", mesh, material.mesh.worker]]) {
      await page.route(`${origin}/worker.js`, route => {
        workers[key]++;
        return route.fulfill({ contentType: "text/javascript", body: worker });
      });
    }
    await organizer.route(`${origin}/recess-caller.js`, route =>
      route.fulfill({ contentType: "text/javascript", body: material.caller }));
    await mesh.route(`${origin}/exercise.js`, route =>
      route.fulfill({ contentType: "text/javascript", body: material.mesh.caller }));
    await Promise.all([organizer.goto(`${origin}/`), mesh.goto(`${origin}/`)]);
    await mesh.evaluate(async () => (await import("/exercise.js")).provisionTrialLedger());
    return await use({ organizer, mesh, fetches, workers });
  } finally {
    await context.close();
  }
}

function expand(page, expansion, values, source) {
  return page.evaluate(async ({ expansion, values, source }) =>
    (await import("/recess-caller.js")).expandOrganizer(expansion, values, source), { expansion, values, source });
}

function oneBin(preview, columns, material) {
  assert.ok(preview.ok, JSON.stringify(preview));
  assert.equal(preview.provenance.pin.packageSha256, material.organizer.pin.sha256);
  assert.equal(preview.provenance.pin.declarationSha256, declarationSha256);
  assert.equal(preview.provenance.pin.buildSha256, buildSha256);
  assert.equal(preview.recipes.length, 1);
  const [recipe] = preview.recipes;
  assert.equal(recipe.operation, "fixture.organizer");
  assert.equal(recipe.parameters[width], columns);
  assert.deepEqual(recipe.pins, material.expansion.stock);
  assert.deepEqual(recipe.inputs, []);
  assert.deepEqual(recipe.outputs, [{ id: "bin", representation: signature.inputs[0] }]);
  return JSON.stringify(recipe);
}

async function buildBin(page, json, stock, grant = stock) {
  return page.evaluate(async ({ json, stock, grant }) =>
    (await import("/recess-caller.js")).authorizedStock(json, stock, grant), { json, stock, grant });
}

function cutRecipe(bin, cutter, mesh) {
  return {
    protocol: 1, version: 1, operation: "mesh.difference", toleranceMm: 0.001, parameters: {},
    pins: { engine, adapter: mesh.adapter, extension: mesh.item.pin.sha256 },
    inputs: [bin.bytes, cutter].map((bytes, i) => ({
      id: i ? "tool" : "stock", sha256: hash(Buffer.from(bytes)), bytes: bytes.length, references: [],
      representation: signature.inputs[0], space: "design", units: "mm",
    })),
    outputs: [{ id: "part", representation: signature.inputs[0] }],
  };
}

function cut(page, args, recipe) {
  return page.evaluate(async ({ args, recipe }) =>
    (await import("/exercise.js")).admittedCase({ ...args, recipe }), { args, recipe });
}

function cutArgs(material, catalog, bin, cutter) {
  const { item, adapter, target, inventorySha256 } = material.mesh;
  const selection = { ...item.pin, adapter, target };
  return {
    selection, authorized: selection, qualified: selection, inventorySha256,
    publicKey: material.expansion.publicKey, catalog, withdrawal: material.withdrawal,
    geometry: { stock: bin.bytes, tool: cutter }, source: "release", mode: "ordinary",
  };
}

function closeTo(actual, expected, tolerance = 0.0001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${expected}, got ${actual}`);
}

function checkFeatures({ pitchMm, wallMm, lipInsetMm, magnetsMm }) {
  closeTo(pitchMm, 42);
  closeTo(wallMm, 3);
  closeTo(lipInsetMm, 0.5);
  assert.equal(magnetsMm.length, 4);
  magnetsMm.forEach(depth => closeTo(depth, 2.3));
}

async function checkCut(page, stock, output, gauge, columns, tool) {
  const measured = await page.evaluate(async ({ stock, output, gauge, columns }) =>
    (await import("/recess-caller.js")).measureRecess(Uint8Array.from(stock), Uint8Array.from(output), Uint8Array.from(gauge), columns),
  { stock, output, gauge, columns });
  assert.ok(measured.clearanceLowerMm > 0.2);
  assert.deepEqual(measured.floor, [0, 5.5]);
  closeTo(measured.stockHeightMm, 29);
  closeTo(measured.cutHeightMm, 29);
  closeTo(measured.removedMm3, 2 * Math.SQRT2 * tool.cutterRadiusMm ** 2 * tool.depthMm, 0.001);
  checkFeatures(measured.original);
  checkFeatures(measured.result);
  assert.deepEqual(measured.result.unaffected, measured.original.unaffected);
  const { checkRecessFeet } = await import("../../recess94/dist/recess-foot.js");
  return { ...measured, feet: checkRecessFeet(stock, output) };
}

async function buildAndCut(host, material, columns, binJson, catalog, saved) {
  const { organizer, mesh } = host;
  const stock = material.expansion.stock;
  const wrongGrant = await buildBin(organizer, binJson, stock, { ...stock, extension: material.organizer.pin.sha256 });
  assert.deepEqual(wrongGrant, { status: "permission", calls: 0 });
  const bin = await buildBin(organizer, binJson, stock);
  assert.equal(bin.status, "complete");
  assert.equal(bin.calls, 1);
  assert.equal(bin.id, "bin");
  assert.equal(bin.sha256, hash(Buffer.from(bin.bytes)));
  const { cutter, gauge, report } = await organizer.evaluate(async () => {
    const measured = (await import("/recess-caller.js")).measuredTool();
    return { ...measured, cutter: [...measured.cutter], gauge: [...measured.gauge] };
  });
  const cutterSha256 = hash(Buffer.from(cutter));
  assert.equal(report.unchanged, true);
  const rebuilt = cutRecipe(bin, cutter, material.mesh);
  const recipe = saved ? JSON.parse(saved.cut) : rebuilt;
  assert.deepEqual(recipe, rebuilt, "Independent rebuild did not reproduce the saved operands");
  const args = cutArgs(material, catalog, bin, cutter);
  const wrong = await cut(mesh, args, { ...recipe, pins: { ...recipe.pins, engine: "0".repeat(64) } });
  assert.equal(wrong.result, "unsupported");
  assert.equal(wrong.reads, 0);
  const finished = await cut(mesh, args, recipe);
  assert.equal(finished.reads, 1);
  assert.equal(finished.result.components, 1);
  assert.equal(finished.result.sha256, expectedCuts.get(columns));
  assert.equal(finished.result.sha256, hash(Buffer.from(finished.result.bytes)));
  const measured = await checkCut(organizer, bin.bytes, finished.result.bytes, gauge, columns, report);
  assert.equal(hash(Buffer.from(bin.bytes)), bin.sha256);
  assert.equal(hash(Buffer.from(cutter)), cutterSha256);
  return { bin: binJson, cut: JSON.stringify(recipe), stockId: bin.id, stockSha256: bin.sha256, cutSha256: finished.result.sha256,
    cutterSha256, tool: report, measured, cutMs: finished.elapsedMs };
}

async function build(browser, material, previous) {
  return trial(browser, material, async host => {
    const { organizer, fetches, workers } = host;
    const discovered = await organizer.evaluate(async ({ expansion, json }) =>
      (await import("/recess-caller.js")).discoverOrganizer(expansion, json),
    { expansion: material.expansion, json: material.declaration });
    assert.ok(discovered.ok);
    assert.equal(discovered.declaration.command, "organizer");
    const control = discovered.declaration.parameters.find(parameter => parameter.id === width);
    assert.equal(control?.kind, "count");
    assert.equal(control.default, 3);
    assert.deepEqual(fetches, []);
    assert.deepEqual(workers, { organizer: 0, mesh: 0 });
    const columns = previous ? 2 : control.default;
    const defaults = Object.fromEntries(discovered.declaration.parameters.map(parameter => [parameter.id, parameter.default]));
    const values = { ...(previous?.values ?? { ...defaults, ...edits }), [width]: columns };
    let source = "release";
    if (columns === 3) {
      const invalid = await expand(organizer, material.expansion, { ...values, columns: 1, dividers: true }, "release");
      assert.deepEqual(invalid, { ...no("invalid-combination"), fields: ["columns", "dividers"] });
      source = "cache";
    }
    const preview = await expand(organizer, material.expansion, values, source);
    const bin = oneBin(preview, columns, material);
    if (previous) {
      const { parameters } = JSON.parse(previous.bin);
      assert.deepEqual(JSON.parse(bin).parameters, { ...parameters, [width]: columns });
    }
    const saved = await buildAndCut(host, material, columns, bin, material.expansion.catalog);
    assert.deepEqual(fetches, ["organizer", "mesh"]);
    assert.deepEqual(workers, { organizer: columns === 3 ? 2 : 1, mesh: 1 });
    return { columns, values, ...saved };
  });
}

async function offlineReplay(browser, material, saved) {
  return trial(browser, material, async host => {
    const { values } = saved;
    assert.deepEqual(await expand(host.organizer, material.expansion, values, "cache"), no("unavailable"));
    assert.deepEqual(host.fetches, []);
    assert.equal(host.workers.organizer, 0);
    const result = await buildAndCut(host, material, saved.columns, saved.bin, material.expansion.catalog, saved);
    assert.equal(result.cutSha256, saved.cutSha256);
    assert.equal(host.workers.organizer, 0);
    assert.deepEqual(host.fetches, ["mesh"]);
    const recovered = await expand(host.organizer, material.expansion, values, "release");
    assert.equal(oneBin(recovered, saved.columns, material), saved.bin);
    assert.deepEqual(host.fetches, ["mesh", "organizer"]);
    assert.deepEqual(host.workers, { organizer: 1, mesh: 1 });
    return { missing: "unavailable", replaySha256: result.cutSha256, explicitRecovery: true };
  });
}

async function withdrawnReplay(browser, material, saved) {
  return trial(browser, material, async host => {
    const { values } = saved;
    const first = await expand(host.organizer, material.expansion, values, "release");
    assert.equal(oneBin(first, saved.columns, material), saved.bin);
    const { publicKey } = material.expansion;
    const withdrawn = await host.organizer.evaluate(async ({ publicKey, catalog }) =>
      (await import("/recess-caller.js")).withdrawOrganizer(publicKey, catalog), { publicKey, catalog: material.withdrawal });
    assert.equal(withdrawn, null);
    const expansion = { ...material.expansion, catalog: material.withdrawal };
    assert.deepEqual(await expand(host.organizer, expansion, values, "cache"), no("revoked"));
    const result = await buildAndCut(host, material, saved.columns, saved.bin, material.withdrawal, saved);
    assert.equal(result.cutSha256, saved.cutSha256);
    assert.deepEqual(host.fetches, ["organizer", "mesh"]);
    assert.deepEqual(host.workers, { organizer: 1, mesh: 1 });
    return { regeneration: "revoked", replaySha256: result.cutSha256 };
  });
}

export async function recessTrial(browser, target, mesh) {
  const material = setup(target, mesh);
  const original = await build(browser, material);
  const resized = await build(browser, material, original);
  assert.equal(original.cutterSha256, resized.cutterSha256);
  assert.notEqual(original.stockSha256, resized.stockSha256);
  const missing = await offlineReplay(browser, material, resized);
  const withdrawn = await withdrawnReplay(browser, material, resized);
  return { kind: "ephemeral-organizer-recess", target, sdkCommit, organizerPin: material.organizer.pin, meshPin: mesh.item.pin,
    stockFixture: material.expansion.stock, original, resized, missing, withdrawn };
}
