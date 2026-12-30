import { expect, test } from "bun:test";
import type { Result } from "@prism3d/cad";
import { validateManufacturing, type ManufacturingPlan, type Refused } from "@prism3d/cad/manufacturing";
import { encode, evaluate, joined, opening, pair, stock } from "./fixture.ts";

async function refuse(plan: ManufacturingPlan, results: Result[], reason: Refused["reason"]) {
  const report = await validateManufacturing(plan, results);
  expect(report).toMatchObject({ ok: false, reason });
  expect(report).not.toHaveProperty("parts");
}

test("return the complete pair by stable ID, with two independent, facet-limited openings", async () => {
  const { plan, result } = await pair();
  const report = await validateManufacturing(plan, [result]);
  if (!report.ok) throw new Error(JSON.stringify(report));
  expect(report.parts.map(p => p.id)).toEqual(["figure", "base"]);
  expect(report.parts.map(p => p.opening?.name)).toEqual(["figure/pocket", "base/pocket"]);
  for (const part of report.parts) {
    const source = result.outputs.find(o => o.id === part.id)!;
    expect(part).toMatchObject({ components: 1, space: "design", units: "mm", sha256: source.sha256 });
    expect(part.provenance.recipeSha256).toBe(result.provenance.recipeSha256);
    expect(part.opening!.measuredDiameterMm).toBeCloseTo(6.2 * Math.cos(Math.PI / 32), 5);
    expect(part.opening!.errorMm).toBeGreaterThan(0.002);
    expect(part.volumeMm3).toBeCloseTo(16 * Math.sin(Math.PI / 16) * (4 * 25 - 2 * 3.1 ** 2), 4);
    expect(await part.data.arrayBuffer()).toEqual(await source.data.arrayBuffer());
  }
});

test("independent final steps accept reversed receipts, never a missing mate or leaked tool", async () => {
  const a = await evaluate({ base: encode(stock(-1)) });
  const b = await evaluate({ figure: encode(stock(1)) });
  const plan: ManufacturingPlan = {
    mode: "detachable", surfaceToleranceMm: 0.01,
    parts: [{ ...b.part("figure", 1), opening: opening(1) }, { ...a.part("base", -1), opening: opening(-1) }],
  };
  await refuse(plan, [a.result], "outputs");
  await refuse(plan, [a.result, a.result], "outputs");
  const tool = await evaluate({ cutter: encode(stock(1)) });
  await refuse(plan, [a.result, tool.result], "outputs");
  expect((await validateManufacturing(plan, [a.result, b.result])).ok).toBe(true);
});

test("joined receipt snapshots exact bytes and current controls before yielding", async () => {
  const { result, plan } = await joined();
  const pending = validateManufacturing(plan, [result]);
  Object.assign(plan.parts[0], { id: "cutter" });
  Object.assign(result.outputs[0]!, { data: new Blob(["late"]), units: "cm" });
  const report = await pending;
  if (!report.ok) throw new Error(report.reason);
  expect(report.parts).toHaveLength(1);
  expect(report.parts[0]).toMatchObject({ id: "joined", opening: null });
  expect(await report.parts[0]!.data.arrayBuffer()).toEqual(await encode(stock(1)).arrayBuffer());
});

test("recheck exact JSON, parsed provenance and both digest bindings", async () => {
  const { result, plan } = await joined();
  const part = plan.parts[0], output = result.outputs[0]!;
  for (const recipeJson of [part.recipeJson + " ", part.recipeJson.replace("0.01", "0.02")]) {
    await refuse({ ...plan, parts: [{ ...part, recipeJson }] }, [result], "stale");
  }
  const recipe = { ...result.provenance.recipe, version: 2 };
  await refuse(plan, [{ ...result, provenance: { ...result.provenance, recipe } }], "stale");
  await refuse({ ...plan, parts: [{ ...part, sha256: "b".repeat(64) }] }, [result], "bytes");
  for (const patch of [{ data: encode(stock(-1)) }, { bytes: 2 }, { sha256: "f".repeat(64) }]) {
    await refuse(plan, [{ ...result, outputs: [{ ...output, ...patch }] }], "bytes");
  }
  expect((await validateManufacturing(plan, [result])).ok).toBe(true);
});

test("reject stale frames, wrong landmarks, invalid geometry, missing or failed results", async () => {
  const { result, plan } = await joined();
  const output = result.outputs[0]!, part = plan.parts[0];
  for (const patch of [{ units: "in" }, { space: "local" }, { transform: [] }, { representation: "brep" }]) {
    await refuse(plan, [{ ...result, outputs: [{ ...output, ...patch }] } as Result], "invalid-result");
  }
  await refuse({ ...plan, parts: [{ ...part, pose: [[0, 0, -4], [5, 0, 0], [5, 0, 4]] }] }, [result], "pose");
  await refuse({ ...plan, parts: [{ ...part, pose: [[0, 0, 4], [0, 0, 4], [5, 0, 0]] }] }, [result], "pose");
  await refuse({ ...plan, parts: [{ ...part, pose: [[NaN, 0, 4], [0, 0, 4], [5, 0, 0]] }] }, [result], "pose");
  await refuse(plan, [{ ...result, outputs: [{ ...output, data: new Blob([new ArrayBuffer(49161)]) }] }], "limit");
  await refuse(plan, [], "invalid-result");
  await refuse(plan, [{ ok: false, reason: "failed" }], "invalid-result");
  const damaged = stock(1);
  damaged.indices.splice(0, 3);
  const open = await joined(damaged);
  await refuse(open.plan, [open.result], "topology");
  damaged.indices[0] = 123456;
  const malformed = await joined(damaged);
  await refuse(malformed.plan, [malformed.result], "invalid-result");
});

test("surface tolerance, not a viewport label, controls reuse", async () => {
  const coarse = await joined(stock(1), 0.5);
  await refuse(coarse.plan, [coarse.result], "surface");
  const { plan, result } = await joined();
  const part = plan.parts[0];
  await refuse({ ...plan, parts: [{ ...part, surfaceErrorMm: 0.011 }] }, [result], "surface");
  await refuse({ ...plan, surfaceToleranceMm: NaN }, [result], "invalid-plan");
  await refuse({ ...plan, parts: [{ ...part, recipeJson: "{" }] }, [result], "invalid-plan");
  expect((await validateManufacturing(plan, [result])).ok).toBe(true);
});

test("a single output ID cannot hide a disconnected second body", async () => {
  const a = stock(1, 3.1, 12), b = stock(-1, 3.1, 12);
  const offset = a.xyz.length / 3;
  a.indices.push(...b.indices.map(i => i + offset));
  a.xyz.push(...b.xyz.map((x, i) => i % 3 === 0 ? x + 20 : x));
  const { plan, result } = await joined(a);
  await refuse(plan, [result], "topology");
});

test("reject either undersize pocket, coarse faceting, oversize, taper and an obstructed floor", async () => {
  const taper = stock(1);
  taper.xyz[15] = 2.8; // first inner lower vertex
  const bump = stock(1);
  bump.xyz[5] = 1.5; // centre of pocket floor
  const sloped = stock(1);
  sloped.xyz[5] = 2.2;
  for (const { plan, result } of [
    await pair(stock(1, 3)), await pair(stock(1), stock(-1, 3)), await pair(stock(1, 3.1, 12)),
    await pair(stock(1, 3.3)), await pair(taper), await pair(bump), await pair(sloped),
  ]) {
    await refuse(plan, [result], "opening");
  }
});

test("round absolute mouth and floor planes to float32 only within approved error", async () => {
  const shifted = (sign: number) => {
    const body = stock(sign);
    body.xyz = body.xyz.map((x, i) => i % 3 === 2 ? 0.1 + (Math.abs(x) === 2 ? sign * 2.2 : x) : x);
    return body;
  };
  const { plan, result } = await pair(shifted(1), shifted(-1));
  for (const part of plan.parts) {
    const sign = part.opening.inward[2];
    const z = Math.fround(0.1 + sign * 4);
    Object.assign(part, { pose: [[0, 0, z], [5, 0, Math.fround(0.1)], [5, 0, z]] });
    Object.assign(part.opening, { mouth: [0, 0, 0.1], depthMm: 2.2 });
  }
  expect((await validateManufacturing(plan, [result])).ok).toBe(true);
  Object.assign(plan.parts[1], { surfaceErrorMm: 0 });
  await refuse(plan, [result], "opening");
});

test("uncertainty, ambiguous names and wrong axes cannot silently remove a feature check", async () => {
  const { plan, result } = await pair();
  const [a, b] = plan.parts;
  for (const patch of [{ depthMm: 3 }, { toleranceMm: 0.031 }, { diameterMm: 5 }]) {
    await refuse({ ...plan, parts: [a, { ...b, opening: { ...b.opening, ...patch } }] }, [result], "opening");
  }
  for (const patch of [{ name: a.opening.name }, { inward: [0, 0, 1] }, { mouth: [0.1, 0, 0] }, { depthMm: NaN }]) {
    await refuse({ ...plan, parts: [a, { ...b, opening: { ...b.opening, ...patch } }] } as ManufacturingPlan, [result], "invalid-plan");
  }
  await refuse(plan, [{ ...result, outputs: result.outputs.slice(1) }], "outputs");
  await refuse({ ...plan, parts: [a, b, a] } as unknown as ManufacturingPlan, [result], "invalid-plan");
  await refuse({ ...plan, parts: [a, { ...b, opening: undefined }] } as unknown as ManufacturingPlan, [result], "invalid-plan");
  expect((await validateManufacturing(plan, [result])).ok).toBe(true);
});
