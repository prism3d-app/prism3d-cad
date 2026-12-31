import { expect, test } from "bun:test";
import type { Recipe, Source } from "@prism3d/cad";
import { bindAdapter } from "@prism3d/cad/adapter";
import {
  brepFormat, occtAdapter, profileFormat, runOcct, type ProfileBinding, type SolidKernel, type SolidRequest,
} from "@prism3d/cad/occt";
import { sketchFormat, sketchReferences, solutionFormat, type Sketch } from "@prism3d/cad/planegcs";

const digest = (bytes: string | ArrayBuffer) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const wasm = new ArrayBuffer(1);
const pins = { engine: digest(wasm), adapter: "a".repeat(64), extension: "b".repeat(64) };
const limits = { maxInputBytes: 172032, maxOutputBytes: 262144, maxWorkingBytes: 1024 ** 3, timeoutMs: 15000 };
const wire = ["base", "slope", "close"];
const shape: Sketch = {
  points: [["a", 0, 0], ["b", 12, 0], ["c", 0, 12], ["center", 3, 3]],
  lines: [["close", "c", "a"], ["base", "a", "b"], ["slope", "b", "c"]],
  rounds: [["hole", "center", 1]],
  constraints: [
    ["anchorX", "fixX", "a", "zero"], ["anchorY", "fixY", "a", "zero"],
    ["span", "dx", "a", "b", "size"], ["baseY", "horizontal", "a", "b"],
    ["rise", "dy", "a", "c", "size"], ["sideX", "vertical", "a", "c"],
    ["axisX", "fixX", "center", "inset"], ["axisY", "fixY", "center", "inset"],
    ["bore", "radius", "hole", "radius"],
  ],
};
const fixed = { across: false, up: false, internal: 0 };
const solved = { points: [...shape.points].reverse(), radii: [["hole", 1]], displacement: [0, 0], freedom: fixed, maxResidualMm: 0 };
const values = { zero: 0, size: 12, inset: 3, radius: 1 };

function port(id: string, representation: string, text: string, references: readonly string[] = []): Source {
  return { id, representation, references, bytes: new Blob([text]).size, sha256: digest(text), space: "design", units: "mm" };
}

function fixture(sketch = shape, solution: unknown = solved, parameters: Recipe["parameters"] = values,
  refs = [...wire, "hole"], edit: Partial<ProfileBinding> = {}) {
  const source = JSON.stringify(sketch), result = JSON.stringify(solution);
  const solveJson = JSON.stringify({
    protocol: 1, operation: "sketch.solve", version: 1, parameters, pins, toleranceMm: 1e-7,
    inputs: [port("panel", sketchFormat, source, [...new Set(sketchReferences(sketch))])],
    outputs: [{ id: "panel", representation: solutionFormat }],
  }, null, 2);
  const binding: ProfileBinding = {
    solveJson, recipeSha256: digest(solveJson), solutionSha256: digest(result),
    sketchStep: "panel", solutionId: "panel", clockwiseHole: "hole", ...edit,
  };
  const text = JSON.stringify(binding);
  const recipe: Recipe = {
    protocol: 1, operation: "solid.extrude-profile", version: 1, pins, parameters: { distanceMm: 5 }, toleranceMm: 0.001,
    inputs: [port("profile/source", sketchFormat, source, refs), port("profile/solution", solutionFormat, result),
      port("profile/binding", profileFormat, text)],
    outputs: [{ id: "mount/1", representation: brepFormat }],
  };
  return { recipe, blobs: [source, result, text].map(s => new Blob([s])), binding };
}

// Only a transport / face matching double. The packed browser case uses both real engines.
function kernel(hole = true) {
  const faces = [1, 2, 3, 4, 5, ...hole ? [6] : []];
  const edges = new Map([[3, [10, 11]], [4, [11, 12]], [5, [12, 10]]]);
  const k = {
    makeLineEdge: () => 1, makeWire: () => 2, makeFace: () => 3, extrude: () => 4,
    makeCylinder: () => 5, translate: () => 6, cut: () => 7, isSolid: () => true, isValid: () => true,
    getVolume: (id: number) => (72 - (id === 7 ? Math.PI : 0)) * 5,
    getSubShapes: (id: number, type: string) => type === "solid" ? [7] : type === "face" ? faces : edges.get(id) ?? [],
    getBoundingBox(id: number) {
      const x = Number(id === 11) * 12, y = Number(id === 12) * 12;
      if (id === 6) return { xmin: 2, xmax: 4, ymin: 2, ymax: 4, zmin: 0, zmax: 5 };
      return { xmin: x, xmax: x, ymin: y, ymax: y, zmin: id === 2 ? 5 : 0, zmax: id === 1 ? 0 : 5 };
    },
    toBREPBinary: () => new Uint8Array([1]), [Symbol.dispose]() {},
  };
  return { engine: k as unknown as SolidKernel & Disposable, faces, edges };
}

function evaluate({ recipe, blobs }: ReturnType<typeof fixture>, model = kernel(), budget = limits) {
  let opens = 0;
  const adapter = occtAdapter(pins, () => {
    opens++;
    const worker = {
      onmessage: (_event: { data: unknown }) => {},
      postMessage(request: SolidRequest) {
        void runOcct(request, wasm, async () => model.engine).then(data => worker.onmessage({ data }));
      },
      terminate() {},
    };
    return worker as unknown as Worker;
  });
  const client = bindAdapter(adapter, budget, new AbortController().signal);
  return client.evaluate(JSON.stringify(recipe), blobs).then(result => ({ result, opens }));
}

test("resolve reordered solution records by identity, including equal logical source and output names", async () => {
  const trial = fixture();
  const { result } = await evaluate(trial);
  expect(result.ok && result.outputs.map(p => p.id)).toEqual(["mount/1"]);
  const triangle = { points: shape.points.slice(0, 3), lines: shape.lines!, constraints: shape.constraints.slice(0, 6) };
  const plain = { points: triangle.points, freedom: fixed, displacement: [0, 0], maxResidualMm: 0 };
  const noHole = fixture(triangle, plain, { zero: 0, size: 12 }, wire, { clockwiseHole: null });
  expect((await evaluate(noHole, kernel(false))).result.ok).toBe(true);
});

test("refuse incompatible signatures, duplicate occurrences and excess bytes before worker creation", async () => {
  const trial = fixture();
  const [source, solution, binding] = trial.recipe.inputs as [Source, Source, Source];
  for (const [inputs, reason] of [
    [[source, solution], "unsupported"],
    [[source, { ...solution, id: source.id }, binding], "invalid-request"],
    [[{ ...source, references: ["base", "base", "close"] }, solution, binding], "invalid-request"],
    [[source, { ...solution, references: ["x"] }, binding], "unsupported"],
    [[source, solution, { ...binding, id: "wrong" }], "unsupported"],
    [[{ ...source, bytes: 32769 }, solution, binding], "limit"],
    [[source, { ...solution, bytes: 8193 }, binding], "limit"],
    [[source, solution, { ...binding, bytes: 131073 }], "limit"],
  ] as const) {
    expect(await evaluate({ ...trial, recipe: { ...trial.recipe, inputs } })).toEqual({ opens: 0, result: { ok: false, reason } });
  }
  expect(await evaluate(trial, kernel(), { ...limits, maxInputBytes: 10 })).toEqual({ opens: 0, result: { ok: false, reason: "limit" } });
});

test("bind original solve JSON, identity, pins, dimensions and exact solution bytes", async () => {
  const { binding } = fixture();
  const parameterEdit = { ...values, size: 13 };
  const changedPins = binding.solveJson.replace(pins.engine, pins.extension);
  const changedOperation = binding.solveJson.replace("sketch.solve", "sketch.other");
  for (const edit of [
    { sketchStep: "lost" }, { solutionId: "other" }, { solutionSha256: pins.engine }, { solveJson: changedPins },
    { solveJson: binding.solveJson.trimEnd() + "\n" }, { solveJson: changedOperation, recipeSha256: digest(changedOperation) },
    { solveJson: "not-json" }, { clockwiseHole: null },
  ]) {
    const example = fixture(shape, solved, values, [...wire, "hole"], edit);
    expect((await evaluate(example)).result.ok).toBe(false);
  }
  expect((await evaluate(fixture(shape, solved, parameterEdit))).result).toEqual({ ok: false, reason: "unsupported" });
  const huge = fixture(shape, solved, values, [...wire, "hole"], { solveJson: " ".repeat(65537) });
  expect((await evaluate(huge)).result).toEqual({ ok: false, reason: "limit" });
});

test("reject invalid UTF-8 and ambiguous or oversized binding records", async () => {
  const trial = fixture();
  const text = JSON.stringify(trial.binding);
  for (const bytes of [
    new Uint8Array([0xff]), new TextEncoder().encode(`{"sketchStep":"other",${text.slice(1)}`),
    new TextEncoder().encode(JSON.stringify({ ...trial.binding, extra: 0 })),
  ]) {
    const blob = new Blob([bytes]);
    const descriptor = { ...trial.recipe.inputs[2]!, bytes: blob.size, sha256: digest(await blob.arrayBuffer()) };
    const recipe = { ...trial.recipe, inputs: [...trial.recipe.inputs.slice(0, 2), descriptor] };
    const blobs = [...trial.blobs.slice(0, 2), blob];
    expect((await evaluate({ ...trial, recipe, blobs })).result).toEqual({ ok: false, reason: "unsupported" });
  }
});

test("reject forged freedom, residual, motion, incomplete or aliased solver identities", async () => {
  for (const edit of [
    { freedom: { ...fixed, internal: 1 } }, { displacement: [0, 1] }, { maxResidualMm: 1e-8 },
    { points: [...solved.points.slice(1), solved.points[1]] }, { points: solved.points.slice(1) },
    { radii: [["hole", 3]] }, { radii: [["missing", 1]] }, { radii: [] }, { extra: true },
  ]) expect((await evaluate(fixture(shape, { ...solved, ...edit }))).result.ok).toBe(false);
  const free = { ...shape, constraints: shape.constraints.slice(1) };
  expect((await evaluate(fixture(free))).result.ok).toBe(false);
  const moving: Sketch = { ...shape, translation: ["drag", "exact", 0, 0] };
  expect((await evaluate(fixture(moving))).result.ok).toBe(false);
});

test("never infer closure, reorder the selection, guess an edge or replace the hole", async () => {
  const lost = { ok: false, inputId: "profile/source", reason: "missing-reference" } as const;
  const duplicate: Sketch = { ...shape, lines: [...shape.lines!, ["base", "b", "a"]] };
  expect((await evaluate(fixture(duplicate))).result).toEqual({ ...lost, reason: "ambiguous-reference", reference: "base" });
  const missing = fixture(shape, solved, values, ["base", "slope", "lost", "hole"]);
  expect((await evaluate(missing)).result).toEqual({ ...lost, reference: "lost" });
  const replaced = fixture(shape, solved, values, [...wire, "other"], { clockwiseHole: "other" });
  expect((await evaluate(replaced)).result).toEqual({ ...lost, reference: "other" });
  const reverse = fixture(shape, solved, values, ["close", "slope", "base", "hole"]);
  expect((await evaluate(reverse)).result).toMatchObject({ reason: "invalid-feature" });
  const touching = fixture(shape, { ...solved, radii: [["hole", 3]] }, { ...values, radius: 3 });
  expect((await evaluate(touching)).result).toEqual({ ...lost, reference: "hole", reason: "invalid-feature" });
  const noSelection = fixture(shape, solved, values, wire, { clockwiseHole: null });
  expect((await evaluate(noSelection)).result.ok).toBe(false);
});

function polygon(points: [number, number][], end = 0) {
  const named = points.map(([x, y], i) => [`p${i}`, x, y] as const);
  const lines = named.map(([id], i) => [`e${i}`, id, `p${i + 1 === named.length ? end : i + 1}`] as const);
  const constraints = named.flatMap(([id]) => [
    [`x${id}`, "fixX", id, `x${id}`] as const, [`y${id}`, "fixY", id, `y${id}`] as const,
  ]);
  const parameters = Object.fromEntries(named.flatMap(([id, x, y]) => [[`x${id}`, x], [`y${id}`, y]]));
  const result = { points: named, freedom: fixed, displacement: [0, 0], maxResidualMm: 0 };
  return fixture({ points: named, lines, constraints }, result, parameters, lines.map(line => line[0]), { clockwiseHole: null });
}

test("reject clockwise, crossed, collinear, retraced and open outlines even at zero residual", async () => {
  for (const sample of [
    polygon([[0, 0], [0, 12], [12, 0]]),
    polygon([[0, 0], [12, 12], [0, 12], [12, 0]]),
    polygon([[0, 0], [6, 0], [12, 0]]),
    polygon([[0, 0], [12, 0], [6, 0], [0, 12]]),
    polygon([[0, 0], [12, 0], [12, 12], [0, 12]], 1),
  ]) expect((await evaluate(sample)).result).toMatchObject({ ok: false, reason: "invalid-feature" });
  // Distinct endpoint IDs at identical coordinates cannot close a wire.
  const alias = polygon([[0, 0], [12, 0], [12, 12], [0, 12], [0, 0]], 1);
  expect((await evaluate(alias)).result.ok).toBe(false);
});

test("refuse a missing or ambiguous generated wall and incorrect solid volume", async () => {
  const example = fixture();
  const model = kernel();
  model.edges.set(4, [10, 11]);
  expect((await evaluate(example, model)).result).toEqual({ ok: false, reason: "failed" });
  model.faces.pop();
  expect((await evaluate(example, model)).result.ok).toBe(false);
  const wrong = kernel();
  wrong.engine.getVolume = () => 42;
  expect((await evaluate(example, wrong)).result.ok).toBe(false);
});
