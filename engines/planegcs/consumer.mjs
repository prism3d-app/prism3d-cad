import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cases } from "./cases.mjs";
import { drags, invalidContacts } from "./guides.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const toleranceMm = 1e-7;

async function packedConsumer(browser, wasm) {
  const page = await browser.newPage({ offline: true });
  const origin = "https://sketch.invalid";
  const caller = readFileSync("target/planegcs/sketch.js");
  const worker = readFileSync("target/planegcs/sketch-worker.js");
  await page.route(`${origin}/`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  for (const [name, body] of [["sketch.js", caller], ["sketch-worker.js", worker], ["solver.wasm", wasm]]) {
    const contentType = name.endsWith(".js") ? "text/javascript" : "application/wasm";
    await page.route(`${origin}/${name}`, route => route.fulfill({ contentType, body }));
  }
  await page.goto(`${origin}/`);
  const pins = { engine: hash(wasm), adapter: hash(worker), extension: hash(Buffer.concat([caller, worker, wasm])) };
  const solve = await page.evaluateHandle(async pins => (await import("/sketch.js")).consumer(pins), pins);
  return ({ points, lines, rounds, guides, constraints, parameters }, translation) => solve.evaluate(
    (run, { sketch, parameters }) => run(sketch, parameters),
    { sketch: { points, lines, rounds, guides, constraints, translation }, parameters },
  );
}

function nativeResults(bytes) {
  let offset = 0;
  const results = cases.map(({ points, rounds = [] }) => {
    const dof = bytes.readInt32LE(offset);
    offset += 4;
    const length = dof < 0 ? -dof : points.length * 2 + rounds.length;
    assert.ok(length <= 64 && offset + length * 8 <= bytes.length);
    const values = Array.from({ length }, (_, i) => bytes.readDoubleLE(offset + 8 * i));
    offset += length * 8;
    return { dof, values };
  });
  assert.equal(offset, bytes.length);
  return results;
}

function checkCoordinates(xy, example, [x, y] = [0, 0]) {
  const { w, h = 28 } = example.parameters;
  const expected = example.expected ?? [x, y, x + w, y, x + w, y + h, x, y + h];
  assert.equal(xy.length, expected.length);
  for (const [i, value] of xy.entries()) assert.ok(Math.abs(expected[i] - value) <= toleranceMm);
}

function checkCase(example, { dof, values }, result) {
  const { freedom, conflict, constraints } = example;
  if (conflict) {
    assert.equal(dof, -conflict.length);
    assert.deepEqual(values.map(tag => constraints[tag - 1][0]).sort(), [...conflict].sort());
    assert.deepEqual(result, {
      ok: false, reason: "constraint-conflict", inputId: "profile", references: values.map(tag => constraints[tag - 1][0]),
    });
    return;
  }
  assert.equal(dof, Number(freedom.across) + Number(freedom.up) + Number(!!freedom.path) + freedom.internal);
  checkCoordinates(values, example);
  assert.equal(result.ok, true, result.reason);
  const { points, radii = [], maxResidualMm } = result.solution;
  assert.deepEqual(result.solution.freedom, freedom);
  assert.deepEqual(points.map(([id]) => id), example.points.map(([id]) => id));
  assert.deepEqual(radii.map(([id]) => id), (example.rounds ?? []).map(([id]) => id));
  const xy = [...points.flatMap(([, x, y]) => [x, y]), ...radii.map(([, radius]) => radius)];
  checkCoordinates(xy, example);
  assert.ok(maxResidualMm <= toleranceMm);
  for (const [i, value] of xy.entries()) assert.ok(Math.abs(values[i] - value) <= toleranceMm);
}

async function motion(solve) {
  const [free, vertical] = cases;
  const exact = ["drag", "exact", 6, -3];
  assert.deepEqual(await solve(vertical, exact), {
    ok: false, reason: "constraint-conflict", inputId: "profile", references: ["drag", "anchor-x"],
  });
  for (const [example, goal, delta] of [
    [vertical, ["drag", "project", 6, -3], [0, -3]], [free, exact, [6, -3]],
  ]) {
    const { solution } = await solve(example, goal);
    assert.deepEqual(solution.displacement, delta);
    checkCoordinates(solution.points.flatMap(([, x, y]) => [x, y]), example, delta);
  }
}

async function finiteContacts(solve) {
  for (const example of invalidContacts) {
    assert.deepEqual(await solve(example), { ok: false, reason: "failed" });
  }
  for (const { example, denied, desired, expected } of drags) {
    const before = await solve(example);
    assert.deepEqual(await solve(example, ["move", "project", ...denied]), { ok: false, reason: "failed" });
    const after = await solve(example, ["move", "project", ...desired]);
    assert.equal(after.ok, true);
    assert.deepEqual(after.solution.radii, before.solution.radii);
    for (const [i, [, x, y]] of before.solution.points.entries()) {
      const [, newX, newY] = after.solution.points[i];
      assert.ok(Math.abs(newX - x - expected[0]) <= toleranceMm);
      assert.ok(Math.abs(newY - y - expected[1]) <= toleranceMm);
    }
    assert.deepEqual(await solve(example), before);
  }
}

export async function checkAdapter(browser, wasm, bytes) {
  const native = nativeResults(bytes);
  const solve = await packedConsumer(browser, wasm);
  for (const [index, example] of cases.entries()) {
    const result = await solve(example);
    checkCase(example, native[index], result);
    assert.deepEqual(await solve(example), result);
  }
  const unsupported = { ...cases[0], constraints: [["slope", "parallel", "a", "b"]] };
  assert.deepEqual(await solve(unsupported), { ok: false, reason: "unsupported" });
  await motion(solve);
  await finiteContacts(solve);
  checkCase(cases[0], native[0], await solve(cases[0]));
  console.log(JSON.stringify({ kind: "sketch-conformance", nativeCases: cases.length, toleranceMm, browser: browser.version() }));
}
