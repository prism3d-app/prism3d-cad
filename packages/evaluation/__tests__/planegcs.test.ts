import { expect, test } from "bun:test";
import { bindAdapter } from "@prism3d/cad/adapter";
import { planeGcsAdapter, runPlaneGcs, sketchFormat, solutionFormat, type Sketch } from "@prism3d/cad/planegcs";
import type { Recipe, Source } from "@prism3d/cad";

const pins = { engine: "1".repeat(64), adapter: "2".repeat(64), extension: "3".repeat(64) };
const input: Source = {
  id: "profile", representation: sketchFormat, bytes: 112, sha256: "4".repeat(64), references: ["a", "b", "length"],
  space: "design", units: "mm",
};
const recipe: Recipe = {
  protocol: 1, operation: "sketch.solve", version: 1, pins, parameters: { w: 10 }, toleranceMm: 1e-7,
  inputs: [input], outputs: [{ id: "solved", representation: solutionFormat }],
};
const limits = { maxInputBytes: 32768, maxOutputBytes: 8192, maxWorkingBytes: 33554432, timeoutMs: 1000 };
const line: Sketch = { points: [["a", 1, 2], ["b", 4, 3]], constraints: [["length", "dx", "a", "b", "w"]] };

test("admit only bounded design-mm sketches before reading a source or opening a worker", async () => {
  let opens = 0;
  const adapter = planeGcsAdapter(pins, () => { opens++; throw new Error("Unexpected worker"); });
  const grant = new AbortController();
  const client = bindAdapter(adapter, limits, grant.signal);
  const local = { ...input, space: "local", units: "cm", transform: [1,0,0,0, 0,1,0,0, 0,0,1,0] };
  for (const change of [
    { inputs: [local] }, { operation: "other" }, { version: 2 }, { toleranceMm: 1e-8 },
    { parameters: { w: -10001 } }, { outputs: [{ id: "solution", representation: sketchFormat }] },
  ]) expect(await client.evaluate(JSON.stringify({ ...recipe, ...change }), [])).toEqual({ ok: false, reason: "unsupported" });
  for (const change of [{ bytes: 32769 }, { references: Array.from({ length: 82 }, (_, i) => `id-${i}`) }]) {
    const request = { ...recipe, inputs: [{ ...input, ...change }] };
    expect(await client.evaluate(JSON.stringify(request), [])).toEqual({ ok: false, reason: "limit" });
  }
  for (const change of [{ maxOutputBytes: 8191 }, { maxWorkingBytes: 33554431 }]) {
    const limited = bindAdapter(adapter, { ...limits, ...change }, grant.signal);
    expect(await limited.evaluate(JSON.stringify(recipe), [])).toEqual({ ok: false, reason: "limit" });
  }
  expect(opens).toBe(0);
});

const identity = { id: "invocation", recipeSha256: "5".repeat(64) };
const refused = { ...identity, ok: false } as const;
function run(sketch: unknown, change: Partial<Recipe> = {}) {
  const source = sketch instanceof Blob ? sketch : new Blob([JSON.stringify(sketch)]);
  return runPlaneGcs({ ...identity, recipe: { ...recipe, ...change }, sources: [source] }, new Blob(["wrong module"]));
}

test("reject malformed, unresolved and unsupported equations before engine access", async () => {
  for (const value of [
    null, new Blob(["{"]), new Blob([new Uint8Array([255])]), { ...line, extra: [] },
    { ...line, points: [] }, { ...line, points: [["a", -10001, 1]] }, { ...line, points: Array(17).fill(line.points[0]) },
    { ...line, constraints: [] }, { ...line, constraints: Array(65).fill(line.constraints[0]) },
    { ...line, translation: ["goal", "snap", 0, 0] }, { ...line, translation: ["goal", "exact", Infinity, 0] },
  ]) expect(await run(value)).toEqual({ ...refused, reason: "unsupported" });
  for (const rule of [
    null, ["length", "angle", "a", "b"], ["length", "dx", "a", "b"], ["length", "fixY", "a", "absent"],
    ["length", "dx", "a", "b", "constructor"], ["length", "dx", "a", "a", "w"],
    ["length", "dx", "b", "missing", "w"], ["length", "dx", "missing", "b", "w"],
    ["length", "vertical", "a", "b"], ["foreign", "dy", "b", "a", "w"],
  ]) expect(await run({ ...line, constraints: [rule] })).toEqual({ ...refused, reason: "unsupported" });
  expect(await run(new Blob([new Uint8Array(32769)]))).toEqual({ ...refused, reason: "limit" });
  expect(await run(line, { version: 2 })).toEqual({ ...refused, reason: "unsupported" });
  expect(await run(line)).toEqual({ ...refused, reason: "unavailable" });
});

test("use only requested identities for missing and ambiguous sketch repairs", async () => {
  const missing = { ...input, references: [...input.references, "lost"] };
  expect(await run(line, { inputs: [missing] })).toEqual({
    ...refused, reason: "missing-reference", inputId: input.id, reference: "lost",
  });
  expect(await run({ ...line, points: [...line.points, line.points[0]] })).toEqual({
    ...refused, reason: "ambiguous-reference", inputId: input.id, reference: "a",
  });
});
