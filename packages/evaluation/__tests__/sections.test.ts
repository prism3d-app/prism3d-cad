import { expect, test } from "bun:test";
import type { Recipe, Source } from "@prism3d/cad";
import { bindAdapter } from "@prism3d/cad/adapter";
import { brepFormat, occtAdapter, profileFormat, runOcct, type SolidKernel, type SolidRequest } from "@prism3d/cad/occt";
import { sketchFormat, sketchReferences, solutionFormat, type Sketch } from "@prism3d/cad/planegcs";

const hash = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
const pins = { engine: hash(""), adapter: hash("adapter"), extension: hash("extension") };
const limits = { maxInputBytes: 336 * 1024, maxOutputBytes: 262144, maxWorkingBytes: 1024 ** 3, timeoutMs: 15000 };
const xy = (z: number) => [1, 0, 0, 5, 0, 1, 0, 7, 0, 0, 1, z] as const;
const xz = [1, 0, 0, 6, 0, 0, -1, 8, 0, 1, 0, 3] as const;
const ring = ["base", "diagonal", "close"];
const rail = ["rail", "a", "b"];

function triple(role: string, step = role, travel = 8) {
  const path = role === "path";
  const points: Sketch["points"] = path ? [["a", 0, 0], ["b", 0, travel]] : [["a", 0, 0], ["b", 6, 0], ["c", 0, 4]];
  const sketch: Sketch = {
    points,
    lines: path ? [["rail", "a", "b"]] : [["close", "c", "a"], ["base", "a", "b"], ["diagonal", "b", "c"]],
    constraints: points.flatMap(([id]) => [
      [`${id}X`, "fixX", id, `${id}X`] as const, [`${id}Y`, "fixY", id, `${id}Y`] as const,
    ]),
  };
  const parameters = Object.fromEntries(points.flatMap(([id, x, y]) => [[`${id}X`, x], [`${id}Y`, y]]));
  const text = JSON.stringify(sketch);
  const solution = JSON.stringify({ points, freedom: { across: false, up: false, internal: 0 }, displacement: [0, 0], maxResidualMm: 0 });
  const source = {
    id: step, representation: sketchFormat, space: "design", units: "mm",
    references: sketchReferences(sketch), bytes: text.length, sha256: hash(text),
  } as const;
  const solveJson = JSON.stringify({
    protocol: 1, pins, operation: "sketch.solve", version: 1, toleranceMm: 1e-7, parameters, inputs: [source],
    outputs: [{ id: step, representation: solutionFormat }],
  }, null, 1);
  const binding = JSON.stringify({
    solveJson, recipeSha256: hash(solveJson), solutionSha256: hash(solution),
    sketchStep: step, solutionId: step, clockwiseHole: null,
  });
  const inputs: Source[] = [
    { ...source, id: `${role}/source`, references: path ? rail : ring },
    { id: `${role}/solution`, references: [], space: "local", units: "mm", representation: solutionFormat,
      bytes: solution.length, sha256: hash(solution), transform: path ? xz : xy(role === "end" ? 11 : 3) },
    { id: `${role}/binding`, references: [], space: "design", units: "mm", representation: profileFormat,
      bytes: binding.length, sha256: hash(binding) },
  ];
  return { inputs, blobs: [text, solution, binding].map(s => new Blob([s])) };
}

function request(sweep = true, other = sweep ? triple("path") : triple("end")) {
  const first = triple(sweep ? "section" : "start");
  const inputs = [...first.inputs, ...other.inputs];
  const recipe: Recipe = {
    protocol: 1, version: 1, pins, toleranceMm: 0.001, parameters: {},
    operation: sweep ? "solid.sweep-profile" : "solid.loft-profiles",
    inputs, outputs: [{ id: "result", representation: brepFormat }],
  };
  return { recipe, inputs, blobs: [...first.blobs, ...other.blobs] };
}

// Independent triangular prism readback, including both caps and every
// connector. A wrong seam can preserve the cap sets and reported volume.
function model(top = 11) {
  const lower = [[5, 7, 3], [11, 7, 3], [5, 11, 3]];
  const points = [...lower, ...lower.map(([x, y]) => [x, y, top])];
  const loops = [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]];
  const lines: unknown[][] = [];
  const k = {
    [Symbol.dispose]() {}, makeWire: () => 1, makeFace: () => 2,
    makeLineEdge(...args: unknown[]) { lines.push(args); return 3; },
    pipe: () => 4, loft: () => 4, isValid: () => true, isSolid: () => true,
    getVolume: () => 96, toBREPBinary: () => new Uint8Array([1]),
    getSubShapes(id: number, type: string) {
      if (type === "solid") return [4];
      if (type === "face") return [4, 3, 1, 2, 0];
      return loops[id]!.map((_, i) => id * 10 + i);
    },
    curveType: () => "line", curveParameters: () => ({ first: 1, last: 0 }),
    curvePointAtParam(id: number, t: number) {
      const loop = loops[Math.floor(id / 10)]!;
      const [x, y, z] = points[loop[(id % 10 + t) % loop.length]!]!;
      return { x, y, z };
    },
  };
  return { engine: k as unknown as SolidKernel & Disposable, loops, lines };
}

async function evaluate(trial: ReturnType<typeof request>, geometry = model(), budget = limits) {
  let opens = 0;
  const adapter = occtAdapter(pins, () => {
    opens++;
    const worker = {
      onmessage: (_event: { data: unknown }) => {},
      postMessage(job: SolidRequest) {
        void runOcct(job, new ArrayBuffer(0), async () => geometry.engine).then(data => worker.onmessage({ data }));
      },
      terminate() {},
    };
    return worker as unknown as Worker;
  });
  const client = bindAdapter(adapter, budget, new AbortController().signal);
  const result = await client.evaluate(JSON.stringify(trial.recipe), trial.blobs);
  return { result, opens };
}

test("place independently verified local solutions exactly once and retain signed path direction", async () => {
  for (const travel of [8, -8]) {
    const geometry = model(3 + travel);
    const { result } = await evaluate(request(true, triple("path", "rail-step", travel)), geometry);
    expect(result.ok && result.outputs.map(o => o.id)).toEqual(["result"]);
    expect(geometry.lines[0]).toEqual([{ x: 5, y: 7, z: 3 }, { x: 11, y: 7, z: 3 }]);
    expect(geometry.lines.at(-1)).toEqual([{ x: 6, y: 8, z: 3 }, { x: 6, y: 8, z: 3 + travel }]);
  }
  const loft = model();
  expect((await evaluate(request(false), loft)).result.ok).toBe(true);
  expect(loft.lines.length).toBe(6);
});

test("admit only exact roles, rotations, units and budgets before opening", async () => {
  for (const [i, patch] of [
    [0, { id: "start/source" }], [1, { units: "cm" }], [1, { transform: xz }], [2, { references: ["extra"] }],
    [3, { references: ["rail"] }], [4, { transform: xy(3) }], [4, { transform: [...xz.slice(0, 11), 10001] }],
    [5, { bytes: 131073 }], [5, { id: "profile/binding" }],
  ] as const) {
    const trial = request();
    trial.inputs[i] = { ...trial.inputs[i]!, ...patch } as Source;
    expect((await evaluate(trial)).opens).toBe(0);
  }
  const extra = request();
  extra.recipe = { ...extra.recipe, parameters: { twist: 1 } };
  expect((await evaluate(extra)).opens).toBe(0);
  expect((await evaluate(request(), model(), { ...limits, maxInputBytes: 10 })).opens).toBe(0);
});

test("refuse lost, reversed, off-plane, short and out-of-section paths", async () => {
  const invalid = { ok: false, reason: "invalid-feature", inputId: "path/source", reference: "rail" } as const;
  for (const [i, change] of [
    [3, { references: ["rail", "b", "a"] }], [4, { transform: [...xz.slice(0, 11), 4] }],
    [4, { transform: [1, 0, 0, 5, 0, 0, -1, 7, 0, 1, 0, 3] }],
  ] as const) {
    const trial = request();
    trial.inputs[i] = { ...trial.inputs[i]!, ...change } as Source;
    expect((await evaluate(trial)).result).toEqual(invalid);
  }
  const lost = request();
  lost.inputs[3] = { ...lost.inputs[3]!, references: ["gone", "a", "b"] };
  expect((await evaluate(lost)).result).toEqual({ ...invalid, reason: "missing-reference", reference: "gone" });
  expect((await evaluate(request(true, triple("path", "short", 0.005)))).result).toEqual(invalid);
});

test("a different receipt, role, cyclic shift or actual wall mismatch cannot substitute for a named loft", async () => {
  const shifted = request(false);
  shifted.inputs[3] = { ...shifted.inputs[3]!, references: ["close", "base", "diagonal"] };
  const stale = request();
  const old = triple("path", "path", 9);
  stale.inputs[4] = old.inputs[1]!;
  stale.blobs[4] = old.blobs[1]!;
  for (const trial of [shifted, stale, request(false, triple("end", "start"))]) {
    expect((await evaluate(trial)).result).toEqual({ ok: false, reason: "unsupported" });
  }
  const wrong = model();
  wrong.loops[2] = [0, 1, 3, 4];
  expect((await evaluate(request(false), wrong)).result).toEqual({ ok: false, reason: "failed" });
  const duplicate = model();
  duplicate.loops[3] = duplicate.loops[2]!;
  expect((await evaluate(request(false), duplicate)).result).toEqual({ ok: false, reason: "failed" });
  const volume = model();
  volume.engine.getVolume = () => 90;
  expect((await evaluate(request(false), volume)).result).toEqual({ ok: false, reason: "failed" });
});
