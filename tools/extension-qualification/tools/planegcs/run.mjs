import assert from "node:assert/strict";
import { chromium } from "playwright";
import { cases } from "../../cad/engines/planegcs/cases.mjs";
import { checkCase, nativeResults } from "../../cad/engines/planegcs/consumer.mjs";
import { peakMemory } from "../../cad/engines/manifold/verify.mjs";
import { registry } from "../../__tests__/fixtures.ts";
import { envelope } from "../manifold/admission-limits.ts";
import { digest } from "../manifold/package-candidate.mjs";
import { candidate } from "./package.mjs";
import { engine, limits, signature, toleranceMm } from "./profile.ts";

const origin = "https://planegcs-trial.invalid";
const no = reason => ({ ok: false, reason });
const full = 2, edited = 3, free = 1, redundant = 5, conflict = 6;
const isolated = process.argv.includes("--isolated");

async function uses(browser, material, body, delivery) {
  const context = await browser.newContext({ offline: true });
  const { item, selection } = material;
  const { publicKey, signed } = registry();
  const catalog = signed([item.manifest]);
  const withdrawal = signed([], { sequence: 2, revoked: [{ id: item.pin.id, version: item.pin.version }] });
  const expired = signed([item.manifest], { sequence: 2, expiresAt: 1 });
  const authority = { selection, grant: selection, qualified: selection, publicKey, catalog, withdrawal, expired };
  const count = { downloads: 0, workers: 0 };
  try {
    await context.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await context.route(`${origin}/caller.js`, route =>
      route.fulfill({ contentType: "text/javascript", body: material.caller }));
    await context.route(`${origin}/planegcs-worker.js`, route => {
      count.workers++;
      return route.fulfill({ contentType: "text/javascript", body: material.worker });
    });
    await context.route(`${origin}/packages/${item.pin.sha256}.bin`, route => {
      count.downloads++;
      return route.fulfill({ body: delivery?.(count.downloads) ?? item.bytes });
    });
    const page = await context.newPage();
    await page.goto(`${origin}/`);
    await page.evaluate(async () => (await import("/caller.js")).provisionTrialLedger());
    return await body({ page, context, authority, count });
  } finally {
    await context.close();
  }
}

function request(authority, index, translation) {
  // This signed slice uses the existing native rectangle fixtures; the full
  // standalone suite owns guide, arc and dependent-sketch behavior.
  const { points, constraints, parameters } = cases[index];
  const sketch = JSON.stringify({ points, constraints, translation });
  const references = [...points, ...constraints, ...(translation ? [translation] : [])].map(([id]) => id);
  const recipe = {
    protocol: 1, operation: signature.operation, version: signature.version, toleranceMm, parameters,
    pins: { engine, adapter: authority.selection.adapter, extension: authority.selection.sha256 },
    inputs: [{ id: "profile", representation: signature.inputs[0], space: "design", units: "mm",
      references, bytes: Buffer.byteLength(sketch), sha256: digest(sketch) }],
    outputs: [{ id: "solved", representation: signature.outputs[0] }],
  };
  return { ...authority, source: "release", mode: "ordinary", recipe, sketch };
}

function solve(page, job, changes) {
  return page.evaluate(async args => (await import("/caller.js")).sketchCase(args), { ...job, ...changes });
}

function refused(report, reason, reads = 0, starts = 0, permits = 0) {
  assert.deepEqual(report.result, no(reason));
  assert.deepEqual([report.reads, report.starts, report.permits], [reads, starts, permits]);
  return reason;
}

function measured(report, index, native) {
  const { result, elapsedMs, reads, starts, permits } = report;
  assert.deepEqual([reads, starts, permits], [1, 1, 1]);
  checkCase(cases[index], native[index], result);
  if (!result.ok) return result;
  assert.ok(result.outputBytes > 0 && result.outputBytes <= limits.maxOutputBytes);
  return { ...result, elapsedMs };
}

async function rectangles(browser, material, native) {
  return uses(browser, material, async ({ page, authority, count }) => {
    const job = request(authority, full);
    refused(await solve(page, job, { grant: null }), "permission");
    refused(await solve(page, job, { qualified: null }), "unqualified");
    refused(await solve(page, job, { recipe: { ...job.recipe, operation: "mesh.difference" } }), "unsupported");
    const [port] = job.recipe.inputs;
    refused(await solve(page, job, { recipe: { ...job.recipe, inputs: [{ ...port, bytes: limits.maxInputBytes + 1 }] } }), "limit");
    assert.deepEqual(count, { downloads: 0, workers: 0 });
    const original = measured(await solve(page, job), full, native);
    const changed = request(authority, edited);
    assert.equal(changed.sketch, job.sketch); // only named dimensions change
    const edit = measured(await solve(page, changed, { source: "cache" }), edited, native);
    assert.notEqual(original.outputSha256, edit.outputSha256);
    assert.deepEqual(count, { downloads: 1, workers: 2 });
    return { original, edit };
  });
}

async function mobility(browser, material, native) {
  return uses(browser, material, async ({ page, authority, count }) => {
    const underconstrained = measured(await solve(page, request(authority, free)), free, native);
    const shifted = await solve(page, request(authority, free, ["drag", "project", 6, -3]), { source: "cache" });
    assert.deepEqual([shifted.reads, shifted.starts, shifted.permits], [1, 1, 1]);
    const { solution } = shifted.result;
    assert.deepEqual(solution.displacement, [0, -3]);
    assert.deepEqual(solution.freedom, underconstrained.solution.freedom);
    assert.ok(solution.maxResidualMm <= toleranceMm);
    for (const [i, [id, x, y]] of solution.points.entries()) {
      const [originalId, originalX, originalY] = underconstrained.solution.points[i];
      assert.equal(id, originalId);
      assert.ok(Math.abs(x - originalX) <= toleranceMm && Math.abs(y - originalY + 3) <= toleranceMm);
    }
    assert.deepEqual(count, { downloads: 1, workers: 2 });
    return { underconstrained, shifted: shifted.result };
  });
}

async function constraints(browser, material, native) {
  return uses(browser, material, async ({ page, authority, count }) => {
    const consistent = measured(await solve(page, request(authority, redundant)), redundant, native);
    const contradictory = measured(await solve(page, request(authority, conflict), { source: "cache" }), conflict, native);
    assert.deepEqual(count, { downloads: 1, workers: 2 });
    return { consistent, contradictory };
  });
}

async function cancelAndRetry(browser, material, native) {
  return uses(browser, material, async ({ page, context, authority, count }) => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const other = await context.newPage();
    await other.goto(origin);
    await page.exposeFunction("waitForSketchCancel", () => { entered.resolve(); return release.promise; });
    const job = request(authority, full);
    const pending = solve(page, job, { mode: "cancel" });
    try {
      await Promise.race([entered.promise, pending.then(() => { throw Error("Expected post-load cancellation gate"); })]);
      refused(await solve(other, job), "busy");
    } finally {
      release.resolve();
    }
    const cancelled = refused(await pending, "cancelled", 1, 1);
    const retry = measured(await solve(other, job, { source: "cache" }), full, native);
    assert.deepEqual(count, { downloads: 1, workers: 2 });
    return { cancelled, retry };
  });
}

async function withdraw(browser, material) {
  return uses(browser, material, async ({ page, authority, count }) => {
    const job = request(authority, full);
    const active = refused(await solve(page, job, { mode: "withdraw" }), "stale", 1, 1);
    const revoked = refused(await solve(page, job, { catalog: authority.withdrawal, source: "cache" }), "revoked");
    assert.deepEqual(count, { downloads: 1, workers: 1 });
    return { active, revoked };
  });
}

async function deadlines(browser, material) {
  return uses(browser, material, async ({ page, authority, count }) => {
    const job = request(authority, full);
    const timeout = refused(await solve(page, job, { mode: "timeout" }), "timeout", 1, 1);
    const late = refused(await solve(page, job, { mode: "stale", source: "cache" }), "stale", 1, 1, 1);
    assert.deepEqual(count, { downloads: 1, workers: 2 });
    return { timeout, late };
  });
}

async function integrity(browser, material, native) {
  const damaged = Buffer.from(material.item.bytes);
  damaged[0] ^= 1;
  return uses(browser, material, async ({ page, authority, count }) => {
    const job = request(authority, full);
    const corrupt = refused(await solve(page, job), "integrity");
    assert.deepEqual(count, { downloads: 1, workers: 0 });
    const retry = measured(await solve(page, job), full, native);
    assert.deepEqual(count, { downloads: 2, workers: 1 });
    return { corrupt, retry };
  }, index => index === 1 ? damaged : undefined);
}

async function incompatible(browser, material) {
  return uses(browser, material, async ({ page, authority, count }) => {
    const job = request(authority, full);
    const wrongTarget = { ...authority.selection, target: "unsupported/target" };
    const profile = refused(await solve(page, job, { selection: wrongTarget, grant: wrongTarget, qualified: wrongTarget }), "incompatible");
    const expired = refused(await solve(page, job, { catalog: authority.expired }), "expired");
    assert.deepEqual(count, { downloads: 0, workers: 0 });
    return { profile, expired };
  });
}

const browser = await chromium.launch();
try {
  const target = `${process.platform}-${process.arch}/wasm32-chromium-${browser.version()}`;
  if (isolated) assert.equal(target, "linux-arm64/wasm32-chromium-161.0.8219.4");
  const material = await candidate(target, isolated);
  const native = nativeResults(material.native);
  const positive = await rectangles(browser, material, native);
  const motion = await mobility(browser, material, native);
  const diagnostics = await constraints(browser, material, native);
  const cancellation = await cancelAndRetry(browser, material, native);
  const withdrawal = await withdraw(browser, material);
  const late = await deadlines(browser, material);
  const delivery = await integrity(browser, material, native);
  const metadata = await incompatible(browser, material);
  assert.equal(cancellation.retry.outputSha256, positive.original.outputSha256);
  assert.equal(delivery.retry.recipeSha256, positive.original.recipeSha256);
  const memory = isolated ? await peakMemory(envelope.ceilingBytes) : null;
  if (memory) assert.ok(memory.bytes > 0 && memory.bytes <= envelope.ceilingBytes);
  console.log(JSON.stringify({ kind: "signed-planegcs-trial", pin: material.item.pin, build: material.inventory,
    packageBytes: material.item.bytes.length, limits, positive, motion, diagnostics, cancellation, withdrawal, late, delivery,
    metadata, memory }));
} finally {
  await browser.close();
}
