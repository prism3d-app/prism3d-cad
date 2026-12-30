import { expect, test } from "bun:test";
import { bindAdapter } from "@prism3d/cad/adapter";
import { planeGcsAdapter, runPlaneGcs, sketchFormat, sketchReferences, solutionFormat, type Sketch } from "@prism3d/cad/planegcs";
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
  for (const change of [{ bytes: 32769 }, { references: Array.from({ length: 122 }, (_, i) => `id-${i}`) }]) {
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

const chain: Sketch = {
  points: [["a", 0, 0], ["b", 2, 0], ["c", 2, 2]],
  lines: [["ab", "a", "b"], ["bc", "b", "c"]],
  constraints: [["turn", "angle", "ab", "bc", "degrees"]],
};
const chainSource = { ...input, references: ["a", "b", "c", "ab", "bc", "turn"] };

test("refuse ambiguous, degenerate and unknown line picks before loading PlaneGCS", async () => {
  const change = { inputs: [chainSource], parameters: { degrees: 90 } };
  const unsupported = { ...refused, reason: "unsupported" } as const;
  for (const patch of [
    { lines: [] }, { lines: Array(17).fill(chain.lines![0]) },
    { lines: [["ab", "a", "missing"], ["bc", "b", "c"]] },
    { lines: [["ab", "a", "b"], ["bc", "b", "a"]] },
    { points: [["a", 0, 0], ["b", 0, 0], ["c", 2, 2]] },
    { points: [["a", 0, 0], ["b", 2, 0], ["c", 4, 0]] },
    { constraints: [["turn", "angle", "ab", "ab", "degrees"]] },
    { constraints: [["turn", "angle", "ghost", "ab", "degrees"]] },
    { constraints: [["turn", "angle", "ab", "ghost", "degrees"]] },
    { constraints: [["turn", "gap", "ab", "bc", "degrees"]] },
  ]) expect(await run({ ...chain, ...patch }, change)).toEqual(unsupported);
  for (const degrees of [-1, 0, 180, 360]) {
    expect(await run(chain, { ...change, parameters: { degrees } })).toEqual(unsupported);
  }
  const mixed = { ...chain, constraints: [...chain.constraints, ["size", "length", "ab", "degrees"]] };
  const source = { ...chainSource, references: [...chainSource.references, "size"] };
  expect(await run(mixed, { ...change, inputs: [source] })).toEqual(unsupported);
  expect(await run({ ...chain, lines: [["ab", "a", "b"], ["ab", "b", "c"]] }, change)).toEqual({
    ...refused, reason: "ambiguous-reference", inputId: input.id, reference: "ab",
  });
  expect(await run(chain, change)).toEqual({ ...refused, reason: "unavailable" });
});

test("reject nonpositive lengths and gaps with no well-defined side", async () => {
  const source = { ...chainSource, references: [...chainSource.references, "d"] };
  const sketch = {
    ...chain, points: [...chain.points, ["d", 2, -2]], lines: [["ab", "a", "b"], ["bc", "c", "d"]],
  };
  const change = { inputs: [source], parameters: { distance: 4 } };
  const gap = { ...sketch, constraints: [["turn", "gap", "ab", "bc", "distance"]] };
  const unsupported = { ...refused, reason: "unsupported" } as const;
  expect(await run(gap, change)).toEqual(unsupported);
  const parallel = { ...gap, points: [...chain.points, ["d", 0, 2]] };
  for (const distance of [-1, 0, 1e-6]) {
    const params = { ...change, parameters: { distance } };
    expect(await run(parallel, params)).toEqual(unsupported);
    expect(await run({ ...sketch, constraints: [["turn", "length", "ab", "distance"]] }, params)).toEqual(unsupported);
  }
  expect(await run(parallel, change)).toEqual({ ...refused, reason: "unavailable" });
});

const orbit: Sketch = {
  points: [["p", 5, 0]], rounds: [["rim", "p", 2, 120, 90]],
  guides: [["pin", "arc", 0, 0, 3, -90, 180]],
  constraints: [["size", "radius", "rim", "r"], ["contact", "external", "rim", "pin"]],
};

test("validate round sizes, directed sweeps and guide types before engine access", async () => {
  const references = sketchReferences(orbit);
  expect(references).toEqual(["p", "rim", "pin", "size", "contact"]);
  const change = { inputs: [{ ...input, references }], parameters: { r: 2 } };
  const unsupported = { ...refused, reason: "unsupported" } as const;
  for (const patch of [
    { rounds: [["rim", "p", 0]] }, { rounds: [["rim", "p", 2, 0, 360]] },
    { rounds: [["rim", "p", 2, 0, 0]] }, { rounds: [["rim", "lost", 2]] },
    { rounds: Array(9).fill(orbit.rounds![0]) }, { guides: Array(17).fill(orbit.guides![0]) },
    { guides: [["pin", "circle", 0, 0, -3]] }, { guides: [["pin", "arc", 0, 0, 3, 0, -360]] },
    { guides: [["pin", "line", 1, 0, 1, 0]] }, { guides: [["pin", "ellipse", 0, 0, 4]] },
    { points: [["p", 0, 0]] },
  ]) expect(await run({ ...orbit, ...patch }, change)).toEqual(unsupported);
  for (const rule of [
    ["contact", "external", "rim", "lost"], ["contact", "concentric", "lost", "pin"],
    ["contact", "midpoint", "p", "pin"], ["contact", "tangent", "rim", "pin", "internal"],
    ["contact", "tangent", "rim", "pin", "left"], ["contact", "touching", "rim", "pin"],
    ["contact", "external", "lost", "pin"], ["contact", "touching", "p", "pin"],
    ["contact", "symmetric", "p", "pin", "lost"],
  ]) expect(await run({ ...orbit, constraints: [orbit.constraints[0], rule] }, change)).toEqual(unsupported);
  expect(await run(orbit, { ...change, parameters: { r: -1 } })).toEqual(unsupported);
  expect(await run(orbit, change)).toEqual({ ...refused, reason: "unavailable" });
});

test("a line through the center does not establish a tangent branch in either operand order", async () => {
  const movingRound: Sketch = {
    points: [["p", 1, 0]], rounds: [["rim", "p", 1]], guides: [["axis", "line", 0, 0, 2, 0]],
    constraints: [["branch", "tangent", "rim", "axis", "left"]],
  };
  const movingLine: Sketch = {
    points: [["a", 0, 0], ["b", 2, 0]], lines: [["axis", "a", "b"]], guides: [["rim", "circle", 1, 0, 1]],
    constraints: [["branch", "tangent", "axis", "rim", "right"]],
  };
  for (const candidate of [movingRound, movingLine]) {
    const source = { ...input, references: sketchReferences(candidate) };
    expect(await run(candidate, { inputs: [source], parameters: {} })).toEqual({ ...refused, reason: "unsupported" });
  }
});

test("an arc endpoint must name a distinct point and an authored arc", async () => {
  const sketch: Sketch = {
    points: [["p", 1, 0], ["c", 0, 0]], rounds: [["bend", "c", 1, 0, 90]],
    constraints: [["join", "arcStart", "p", "bend"]],
  };
  const source = { ...input, references: sketchReferences(sketch) };
  const change = { inputs: [source], parameters: {} };
  for (const patch of [
    { rounds: [["bend", "c", 1]] },
    { constraints: [["join", "arcEnd", "c", "bend"]] },
    { constraints: [["join", "arcEnd", "p", "absent"]] },
    { constraints: [["join", "arcStart", "lost", "bend"]] },
    { points: [["p", 0, 0], ["c", 0, 0]] },
  ]) {
    expect(await run({ ...sketch, ...patch }, change)).toEqual({ ...refused, reason: "unsupported" });
  }
  expect(await run(sketch, change)).toEqual({ ...refused, reason: "unavailable" });
});
