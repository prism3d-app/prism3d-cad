import { expect, test } from "bun:test";
import { decodeMesh, inspectMesh, type Point } from "@prism3d/cad/analysis";
import { hollowMiniature, miniatureLimits as limits, type MiniatureRecipe } from "@prism3d/cad/attachments";
import { bird, digest, feather, fixture, pinched } from "../../../browser/miniature-fixture.ts";
import { control } from "../../../browser/miniature-reference.ts";

test("retains the bird exterior, removes the selected fan and bridges one outward opening", async () => {
  const { source, recipe } = await fixture();
  const result = await hollowMiniature(source, recipe, limits);
  if (!result.ok) throw Error(result.reason);
  expect(result.recipe).toEqual(recipe);
  expect(result.exteriorDeviationMm).toBe(0);
  expect(result.output.errorMm).toBe(0);
  const { cap, retained, lip } = result.lineage;
  expect(cap).toEqual(Array.from({ length: 12 }, (_, i) => i));
  expect(retained).toEqual(Array.from({ length: 180 }, (_, i) => 12 + i));
  expect(lip).toHaveLength(24);
  const shell = decodeMesh(result.output.bytes, 0);
  expect(shell.indices).toHaveLength(384 * 3);
  for (const [i, f] of lip.entries()) {
    const at = 3 * (360 + i);
    const [a, b, c] = shell.indices.slice(at, at + 3).map(j => shell.points[j]!);
    expect([a![2], b![2], c![2]]).toEqual([0, 0, 0]);
    expect((b![0] - a![0]) * (c![1] - a![1]) - (b![1] - a![1]) * (c![0] - a![0])).toBeLessThan(0);
    expect(f).toBe(12 + 2 * ((12 - Math.floor(i / 2)) % 12));
  }
  const original = await control(source.bytes, result);
  expect(original.minimum).toBeCloseTo(0.8155189, 6);
  expect(result.wall.upperMm).toBeGreaterThan(1); // includes stored rounding
  const edit = await hollowMiniature(source, { ...recipe, thicknessMm: 1.25 }, limits);
  if (!edit.ok) throw Error(edit.reason);
  const changed = await control(source.bytes, edit);
  expect(changed.minimum).toBeCloseTo(1.0195857, 6);
  expect(changed.section[1]).toBeGreaterThan(original.section[1]!);
  expect(edit.output.sha256).not.toBe(result.output.sha256);
  expect(await digest(source.bytes)).toBe(recipe.sourceSha256);
}, 15000);

test("a non-corresponding pair defeats an otherwise passing 0.24 mm minimum", async () => {
  const { source, recipe } = await fixture(feather());
  const plan = { ...recipe, thicknessMm: 1.6, toleranceMm: 1.36 };
  const failed = await hollowMiniature(source, plan, limits);
  if (failed.ok || failed.reason !== "wall") throw Error("Expected measured refusal");
  expect(failed.faces).toEqual([68, 66]);
  expect(failed.sourceSha256).toBe(source.sha256);
  expect(failed).not.toHaveProperty("output");
  // Same construction with a different acceptance band lets the independent
  // consumer examine the otherwise discarded candidate, without a bypass.
  const relaxed = await hollowMiniature(source, { ...plan, toleranceMm: 1.4 }, limits);
  if (!relaxed.ok) throw Error(relaxed.reason);
  expect(relaxed.wall).toEqual(failed.wall);
  const { minimum, paired } = await control(source.bytes, relaxed);
  expect(paired).toBeGreaterThan(0.26);
  expect(minimum).toBeCloseTo(0.21083157, 6);
}, 15000);

test("float32 storage can erase the proposed inset at a distant datum", async () => {
  const shifted = bird();
  shifted.points = shifted.points.map(([x, y, z]) => [500000 + x, 500000 + y, z]);
  const { source, recipe } = await fixture(shifted);
  const axis = { ...recipe.axis, origin: [500000, 500000, 0] as Point };
  const plan = { ...recipe, axis, thicknessMm: 0.01, toleranceMm: 0.0025 };
  expect(await hollowMiniature(source, plan, limits)).toEqual({
    ok: false, reason: "collapse", faces: [12], sourceSha256: source.sha256,
  });
});

test("pinched flanks collide; a thick edit collapses the crest; both preserve the source", async () => {
  const { source, recipe } = await fixture(pinched(1.8));
  expect(inspectMesh(decodeMesh(source.bytes, 0)).volumeMm3).not.toBeNull();
  expect(await hollowMiniature(source, recipe, limits)).toEqual({
    ok: false, reason: "contact", sourceSha256: source.sha256, faces: [64, 76],
  });
  expect(await digest(source.bytes)).toBe(source.sha256);
  const clean = await fixture();
  expect(await hollowMiniature(clean.source, { ...clean.recipe, thicknessMm: 2 }, limits)).toEqual({
    ok: false, reason: "collapse", sourceSha256: clean.source.sha256, faces: [179],
  });
  expect((await hollowMiniature(clean.source, clean.recipe, limits)).ok).toBe(true);
});

test("rejects an unrelated, reversed, missing or off-centre opening instead of choosing another", async () => {
  const { source, recipe } = await fixture();
  const axis = recipe.axis;
  const choices: MiniatureRecipe[] = [
    { ...recipe, openingFace: 12 }, { ...recipe, openingFace: 192 },
    { ...recipe, axis: { ...axis, direction: [0, 0, 1] } },
    { ...recipe, axis: { ...axis, origin: [0, 0, 3] } },
    { ...recipe, axis: { ...axis, origin: [10, 0, 0] } },
  ];
  for (const choice of choices) {
    expect(await hollowMiniature(source, choice, limits)).toEqual({
      ok: false, reason: "unsupported-opening", sourceSha256: source.sha256, faces: [choice.openingFace],
    });
  }
});

test("a recessed underside with two rim loops is not one selectable disk", async () => {
  const body = bird();
  body.points[0] = [0, 0, 1];
  body.indices.splice(0, 36);
  const base = body.points.length;
  for (let i = 0; i < 12; i++) {
    const [x, y] = body.points[i + 1]!;
    body.points.push([x / 2, y / 2, 0]);
    const j = (i + 1) % 12;
    body.indices.push(i + 1, base + i, j + 1, j + 1, base + i, base + j, 0, base + j, base + i);
  }
  const { source, recipe } = await fixture(body);
  expect(inspectMesh(decodeMesh(source.bytes, 0)).volumeMm3).not.toBeNull();
  expect(await hollowMiniature(source, { ...recipe, openingFace: 180 }, limits)).toEqual({
    ok: false, reason: "unsupported-opening", faces: [180], sourceSha256: source.sha256,
  });
});

test("checks the version, dimensions, frame, exact source and topology", async () => {
  const { source, recipe } = await fixture();
  const evaluate = (patch: Partial<MiniatureRecipe>) => hollowMiniature(source, { ...recipe, ...patch }, limits);
  expect(await evaluate({ version: 2 as 1 })).toEqual({ ok: false, reason: "unsupported-version" });
  for (const patch of [
    { thicknessMm: NaN }, { toleranceMm: 1 }, { openingFace: -1 },
    { axis: { ...recipe.axis, direction: [0, 1, -1] as Point } },
  ]) expect(await evaluate(patch)).toEqual({ ok: false, reason: "invalid-recipe" });
  expect(await evaluate({ sourceSha256: "f".repeat(64) })).toEqual({ ok: false, reason: "source-mismatch" });
  const invalid = { ok: false, reason: "invalid-mesh" } as const;
  expect(await hollowMiniature({ ...source, errorMm: 0.01 }, recipe, limits)).toEqual(invalid);
  const open = bird();
  open.indices.splice(0, 3);
  const missing = await fixture(open);
  expect(await hollowMiniature(missing.source, missing.recipe, limits)).toEqual(invalid);
  open.indices[0] = 999;
  const broken = await fixture(open);
  expect(await hollowMiniature(broken.source, broken.recipe, limits)).toEqual(invalid);
});

test("precharges both inspections, complete skin work and stored growth before copying", async () => {
  const { source, recipe } = await fixture();
  const reserved = { inputBytes: 3488, outputBytes: 7016, faces: 388, pairs: 130278 };
  const result = await hollowMiniature(source, recipe, limits);
  if (!result.ok) throw Error(result.reason);
  expect(result.reserved).toEqual(reserved);
  for (const limit of Object.keys(reserved) as (keyof typeof reserved)[]) {
    const constrained = { ...limits, [limit]: reserved[limit] - 1 };
    expect(await hollowMiniature(source, recipe, constrained)).toEqual({ ok: false, reason: "limit", limit });
  }
  expect(await hollowMiniature(source, recipe, { ...limits, pairs: -1 })).toEqual({
    ok: false, reason: "limit", limit: "pairs",
  });
});

test("snapshots recipe and limits; never accepts detached, substituted or changed bytes", async () => {
  const { source, recipe } = await fixture();
  const backing = new Uint8Array(source.bytes.length + 8);
  backing.set(source.bytes, 4);
  const input = { ...source, bytes: backing.subarray(4, -4) };
  const origin: [number, number, number] = [...recipe.axis.origin];
  const plan = { ...recipe, axis: { ...recipe.axis, origin } };
  const budget = { ...limits, pairs: 150000 };
  const first = hollowMiniature(input, plan, budget);
  origin[0] = 100;
  budget.pairs = 0;
  expect(await first).toMatchObject({ ok: true, recipe });
  const mismatch = { ok: false, reason: "source-mismatch" } as const;
  const replaced = hollowMiniature(input, recipe, limits);
  input.bytes = source.bytes.slice();
  expect(await replaced).toEqual(mismatch);
  const changed = hollowMiniature(input, recipe, limits);
  input.bytes[20] = input.bytes[20]! ^ 1;
  expect(await changed).toEqual(mismatch);
  expect(await hollowMiniature(input, recipe, limits)).toEqual(mismatch);
  const detached = hollowMiniature(source, recipe, limits);
  structuredClone(source.bytes, { transfer: [source.bytes.buffer] });
  expect(await detached).toEqual(mismatch);
});
