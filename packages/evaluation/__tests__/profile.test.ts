import { expect, test } from "bun:test";
import type { Recipe, Source } from "@prism3d/cad";
import { bindAdapter } from "@prism3d/cad/adapter";
import {
  brepFormat, occtAdapter, prismSelectionFormat, profileFormat, runOcct,
  type PrismSelection, type ProfileBinding, type SolidKernel, type SolidRequest,
} from "@prism3d/cad/occt";
import { prismOutlineFormat, prismReceiptFormat, type PrismOutline, type PrismReceipt } from "@prism3d/cad/occt";
import { draftSections, shellSections } from "../prism-sections";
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

function turning(references = ["spindle", "low", "high"], x = -2, duplicate = false) {
  const spindle = ["spindle", "low", "high"] as const;
  const sketch: Sketch = {
    ...shape, points: [...shape.points, ["low", x, 0], ["high", x, 12]],
    lines: [spindle, ...shape.lines!, ...duplicate ? [spindle] : []],
    constraints: [...shape.constraints, ["lowX", "fixX", "low", "offset"], ["lowY", "fixY", "low", "zero"],
      ["highX", "vertical", "low", "high"], ["highY", "dy", "low", "high", "size"]],
  };
  const trial = fixture(sketch, { ...solved, points: sketch.points }, { ...values, offset: x });
  const inputs = [...trial.recipe.inputs];
  inputs[2] = { ...inputs[2]!, references };
  trial.recipe = { ...trial.recipe, inputs, operation: "solid.revolve-profile", parameters: { angleDeg: 90 } };
  return trial;
}

function cutting(parameters: Recipe["parameters"], reference = "stock/bottom") {
  const points: Sketch["points"] = [["a", 1, 1], ["b", 13, 1], ["c", 1, 13], ["center", 3, 3]];
  const trial = fixture({ ...shape, points }, { ...solved, points }, { ...values, zero: 1 });
  const stock = port("mount/1", brepFormat, "stock", [reference]);
  trial.recipe = { ...trial.recipe, operation: "solid.cut-profile", parameters, inputs: [stock, ...trial.recipe.inputs] };
  trial.blobs.unshift(new Blob(["stock"]));
  return trial;
}

test("negotiate exclusive extents, selected stock, explicit axis and angular limits before opening", async () => {
  const refused = { opens: 0, result: { ok: false, reason: "unsupported" } } as const;
  for (const params of [{}, { through: 0 }, { through: 2 }, { through: 1, distanceMm: 5 }, { distanceMm: 0 },
    { distanceMm: 1, reverse: 1 }, { through: 1, taper: 1 }, { distanceMm: 1001 }]) {
    expect(await evaluate(cutting(params))).toEqual(refused);
  }
  const cut = cutting({ through: 1 });
  cut.recipe = { ...cut.recipe, outputs: [{ id: "other", representation: brepFormat }] };
  expect(await evaluate(cut)).toEqual(refused);
  expect(await evaluate(turning([]))).toEqual(refused);
  const turn = turning();
  for (const angleDeg of [0, -90, 360.0001]) {
    turn.recipe = { ...turn.recipe, parameters: { angleDeg } };
    expect(await evaluate(turn)).toEqual(refused);
  }
});

test("locate lost, ambiguous, reversed and touching axes on the binding, not the wire", async () => {
  const repair = { ok: false, inputId: "profile/binding", reference: "spindle" } as const;
  for (const [trial, reason, reference] of [
    [turning(["missing", "low", "high"]), "missing-reference", "missing"],
    [turning(["spindle", "lost", "high"]), "missing-reference", "lost"],
    [turning(undefined, -2, true), "ambiguous-reference", "spindle"],
    [turning(["spindle", "high", "low"]), "invalid-feature", "spindle"],
    [turning(undefined, 0), "invalid-feature", "spindle"],
    [turning(undefined, 4), "invalid-feature", "spindle"],
  ] as const) expect((await evaluate(trial)).result).toEqual({ ...repair, reason, reference });
});

test("turn the holed triangle about its exact solved line and reject wrong volume or cap count", async () => {
  const trial = turning(), model = kernel();
  expect((await evaluate(trial, model)).result).toEqual({ ok: false, reason: "unsupported" });
  const calls: unknown[] = [];
  Object.assign(model.engine, {
    makeCircleEdge: () => 8, addHolesInFace: () => 9,
    revolve(...args: unknown[]) { calls.push(args); return 7; },
    getVolume: () => (72 * 6 - Math.PI * 5) * Math.PI / 2,
  });
  expect((await evaluate(trial, model)).result.ok).toBe(true);
  expect(calls).toEqual([[9, { point: { x: -2, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } }, Math.PI / 2]]);
  model.engine.getVolume = () => 42;
  expect((await evaluate(trial, model)).result).toEqual({ ok: false, reason: "failed" });
  model.faces.pop();
  expect((await evaluate(trial, model)).result).toEqual({ ok: false, reason: "failed" });
});

// Six distinct boundary planes for a 16 × 16 × 8 blank. The tool uses
// the original triangle double with its outline translated by (1, 1).
function blank() {
  const model = kernel();
  const k = model.engine;
  const { getBoundingBox, getSubShapes, getVolume } = k;
  k.fromBREPBinary = () => 20;
  k.cut = stock => stock === 20 ? 30 : 7;
  const planes = [{}, { xmax: 0 }, { xmin: 16 }, { ymax: 0 }, { ymin: 16 }, { zmax: 0 }, { zmin: 8 }];
  k.getBoundingBox = id => {
    if (id >= 20) return { xmin: 0, xmax: 16, ymin: 0, ymax: 16, zmin: 0, zmax: 8, ...planes[id - 20] };
    const b = getBoundingBox(id);
    return id < 10 ? b : { ...b, xmin: b.xmin + 1, xmax: b.xmax + 1, ymin: b.ymin + 1, ymax: b.ymax + 1 };
  };
  k.getSubShapes = (id, type) => {
    if (id === 20) return [21, 22, 23, 24, 25, 26];
    if (id === 30) return [31];
    return getSubShapes(id, type);
  };
  k.getVolume = id => id === 20 ? 2048 : id === 31 ? 2048 - getVolume(7) : getVolume(id);
  return model;
}

test("blind cut retains its stock; no through inference, remapping or partial disconnected result", async () => {
  const model = blank(), trial = cutting({ distanceMm: 5 });
  const repair = { ok: false, inputId: "mount/1", reference: "stock/bottom" } as const;
  for (const distanceMm of [7.9999, 8, 10]) {
    expect((await evaluate(cutting({ distanceMm }), model)).result).toEqual({ ...repair, reason: "invalid-feature" });
  }
  const lost = cutting({ through: 1 }, "lost");
  expect((await evaluate(lost, model)).result).toEqual({ ...repair, reference: "lost", reason: "missing-reference" });
  const { result } = await evaluate(trial, model);
  expect(result.ok && result.outputs.map(p => p.id)).toEqual(["mount/1"]);
  const original = model.engine.getSubShapes;
  model.engine.getSubShapes = (id, type) => id === 30 ? [31, 32] : original(id, type);
  expect((await evaluate(trial, model)).result).toEqual({ ok: false, reason: "disconnected-result" });
  model.engine.getSubShapes = (id, type) => id === 30 ? type === "solid" ? [31, 32] : [25, 25] : original(id, type);
  expect((await evaluate(trial, model)).result).toEqual({ ...repair, reason: "split-reference" });
  model.engine.getSubShapes = (id, type) => id === 20 ? [25, 25] : original(id, type);
  expect((await evaluate(trial, model)).result).toEqual({ ...repair, reason: "ambiguous-reference" });
});

const pair = ["pad/end", "pad/side/e0"];
const triangle = () => polygon([[0, 0], [12, 0], [0, 12]]);

function opening(ref = "pad/end", edit: Partial<PrismReceipt> = {}) {
  const trial = triangle(), extrudeJson = JSON.stringify(trial.recipe);
  const receipt: PrismReceipt = { extrudeJson, recipeSha256: digest(extrudeJson), bodySha256: digest("\x01"),
    producer: "pad", sketchStep: "panel", ...edit };
  const text = JSON.stringify(receipt);
  const inputs = [port("mount/1", brepFormat, "\x01", [ref]), ...trial.recipe.inputs,
    port("feature/prism", prismReceiptFormat, text)];
  const recipe: Recipe = { ...trial.recipe, inputs, operation: "solid.shell-profile", parameters: { wallMm: 1 } };
  return { ...trial, recipe, blobs: [new Blob(["\x01"]), ...trial.blobs, new Blob([text])] };
}

function finishing(edit: Partial<PrismSelection> = {}, refs = pair, trial = triangle(), stock = "\x01") {
  const extrudeJson = JSON.stringify(trial.recipe, null, 2);
  const selection: PrismSelection = {
    extrudeJson, recipeSha256: digest(extrudeJson), bodySha256: digest(stock),
    producer: "pad", sketchStep: "panel", item: "e0", from: "p0", to: "p1", ...edit,
  };
  const text = JSON.stringify(selection);
  const inputs = [port("mount/1", brepFormat, stock, refs), ...trial.recipe.inputs,
    port("feature/selection", prismSelectionFormat, text)];
  const recipe = { ...trial.recipe, inputs, operation: "solid.fillet-profile", parameters: { radiusMm: 2 } };
  return { ...trial, recipe, blobs: [new Blob([stock]), ...trial.blobs, new Blob([text])], selection };
}

// Reimport enumerates the faces in reverse. Only the incidence query
// supplies the selected handle, and curve parameter order is immaterial.
function prism(spans = [[12, 0]], cap = 2) {
  const model = kernel(false), k = model.engine;
  const { getVolume, getSubShapes } = k;
  const used: number[] = [];
  k.fromBREPBinary = () => 20;
  k.getVolume = id => id === 7 ? 330 : getVolume(id);
  k.getSubShapes = (id, type) => id === 20 ? [...model.faces].reverse() : getSubShapes(id, type);
  k.fillet = k.chamfer = (_, edges) => { used.push(...edges); return 7; };
  Object.assign(k, {
    sharedEdges: (a: number, b: number) => a === cap && b === 3 ? spans.map((_, i) => 30 + i) : [],
    curveType: () => "line", curveParameters: () => ({ first: 0, last: 1 }),
    curvePointAtParam: (edge: number, t: number) => ({ x: spans[edge - 30]![t], y: 0, z: cap === 2 ? 5 : 0 }),
  });
  return { ...model, used };
}

function wallModel(draft: boolean) {
  const model = prism(), k = model.engine;
  const points = [{ x: 0, y: 0, z: 0 }, { x: 12, y: 0, z: 0 }, { x: 0, y: 12, z: 0 }];
  const edges = points.map((start, i) => ({ id: `e${i}`, start, end: points[(i + 1) % 3]! }));
  const profile = { area: 72, edges };
  const expected = draft ? draftSections(profile, 5, false, edges[0]!, -Math.PI / 36)!
    : shellSections(profile, 5, false, 1)!;
  const { getSubShapes, getVolume } = k;
  const vertices = expected.faces.flat();
  Object.assign(k, {
    shell: () => 60, draft: () => 60, surfaceType: () => "plane", vertexPosition: (v: number) => vertices[v],
    getVolume: (id: number) => id === 60 ? expected.volume : getVolume(id),
    getSubShapes: (id: number, type: string) => {
      if (type === "vertex") return expected.faces[id - 100]!.map(v => vertices.indexOf(v));
      if (id === 60 && type === "face") return expected.faces.map((_, i) => 100 + i);
      return getSubShapes(id, type as "edge" | "solid" | "face");
    },
  });
  return model;
}

test("admit only the closed cap receipt, bind the solve, and locate missing and duplicate openings", async () => {
  const trial = opening(), { recipe } = trial, receipt = recipe.inputs[4]!;
  const model = wallModel(false);
  expect((await evaluate(trial, model)).result.ok).toBe(true);
  for (const change of [{ id: "other" }, { bytes: 131073 }, { references: ["wall"] }]) {
    const inputs = [...recipe.inputs.slice(0, 4), { ...receipt, ...change }];
    expect((await evaluate({ ...trial, recipe: { ...recipe, inputs } }, model)).opens).toBe(0);
  }
  for (const edit of [{ sketchStep: "lost" }, { bodySha256: pins.engine }, { ...trial.binding, producer: "pad" }]) {
    expect((await evaluate(opening("pad/end", edit), model)).result).toMatchObject({ reason: "unsupported" });
  }
  const refused = { ok: false, inputId: "mount/1", reason: "missing-reference" };
  expect((await evaluate(opening("pad/side/e0"), model)).result).toMatchObject({ ...refused, reference: "pad/side/e0" });
  // Only the reimported stock loses its cap. The pristine replay must
  // remain valid or we cannot attribute the problem to a selected face.
  const { getSubShapes } = model.engine;
  const imported = [1, 3, 4, 5];
  model.engine.getSubShapes = (id, type) => id === 20 ? imported : getSubShapes(id, type);
  expect((await evaluate(trial, model)).result).toMatchObject({ ...refused, reference: "pad/end" });
  imported.push(2, 2);
  expect((await evaluate(trial, model)).result).toMatchObject({ reason: "ambiguous-reference", reference: "pad/end" });
});

const bore = { centerXMm: 3, centerYMm: 3, axisZ: 1, diameterMm: 3, fitMm: 0.2, depthMm: 3 };
const step = { ...bore, counterDiameterMm: 4, counterDepthMm: 1 };
const tap = { ...bore, pitchMm: 1 };

function drilling(parameters: Recipe["parameters"], operation = "hole-profile", ref = "pad/start") {
  const trial = opening(ref);
  return { ...trial, recipe: { ...trial.recipe, operation: `solid.${operation}`, parameters } };
}

test("reject incomplete counterbores, non-numeric axes and unsupported tap combinations before opening", async () => {
  for (const params of [
    { ...bore, counterDepthMm: 1 }, { ...bore, counterDiameterMm: 4 }, { ...step, angleDeg: 90 },
    { ...bore, fitMm: -0.1 }, { ...bore, axisZ: 0 }, { ...bore, axisZ: 2 }, { ...bore, centerXMm: 10001 },
    { ...bore, diameterMm: 1000 }, { ...bore, depthMm: 0 }, tap,
  ]) expect((await evaluate(drilling(params))).opens).toBe(0);
  for (const params of [bore, { ...step, pitchMm: 1 }, { ...tap, pitchMm: 0.2 }, { ...tap, hand: -1 }]) {
    expect((await evaluate(drilling(params, "tap-profile"))).opens).toBe(0);
  }
});

test("check final shoulder, root, blind floor and axis against the named cap with numerical reserve", async () => {
  const invalid = { ok: false, reason: "invalid-feature", inputId: "mount/1", reference: "pad/start" } as const;
  for (const p of [
    { ...bore, axisZ: -1 }, { ...bore, depthMm: 4.999 }, { ...step, counterDiameterMm: 3.15 },
    { ...step, counterDepthMm: 2.999 }, { ...step, centerXMm: 1.9 }, { ...bore, centerXMm: 6.8 },
  ]) expect((await evaluate(drilling(p), prism())).result).toEqual(invalid);
  for (const p of [
    { ...tap, centerXMm: 1.8 }, { ...tap, depthMm: 2.5 }, { ...tap, depthMm: 1 },
    { ...tap, depthMm: 3.2, pitchMm: 1.6 }, { ...tap, pitchMm: 0.5 },
  ]) expect((await evaluate(drilling(p, "tap-profile"), prism())).result).toEqual(invalid);
  const lost = drilling(bore, "hole-profile", "other/end");
  expect((await evaluate(lost, prism())).result).toMatchObject({ reason: "missing-reference", reference: "other/end" });
});

// The packed tests use real exchanged B-reps. Here, assert the cut tools
// and classification requests without booting a geometry engine.
function boreModel(extra = 0, sign = 1) {
  const model = prism(), k = model.engine;
  const { getVolume, getSubShapes, getBoundingBox } = k;
  const tools: number[][] = [];
  const pilot = 360 - Math.PI * 1.6 ** 2 * 3;
  k.getVolume = id => id === 80 ? pilot : id === 81 ? pilot - extra : getVolume(id);
  k.getSubShapes = (id, type) => id >= 80 && type === "solid" ? [id] : getSubShapes(id, type);
  k.getBoundingBox = id => id === 70
    ? { xmin: 0.9, xmax: 5.1, ymin: 0.9, ymax: 5.1, zmin: sign === 1 ? 0 : 2, zmax: sign === 1 ? 3 : 5 }
    : getBoundingBox(id);
  k.makeCylinder = (radius, height) => { tools.push([radius, height]); return 60; };
  k.translate = (_, ...xyz) => { tools.at(-1)!.push(...xyz); return 61; };
  k.cut = stock => stock === 20 ? 80 : 81;
  const grooves: unknown[][] = [];
  k.threadGroove = (...args) => { grooves.push(args); return 70; };
  return { ...model, tools, grooves };
}

test("fit applies to the pilot once; counter diameter stays final and the far cap reverses the cutter", async () => {
  const simple = boreModel();
  expect((await evaluate(drilling(bore), simple)).result.ok).toBe(true);
  expect(simple.tools).toEqual([[1.6, 4, 3, 3, -1]]);
  const model = boreModel(Math.PI * (4 - 1.6 ** 2));
  const counter = drilling({ ...step, axisZ: -1 }, "hole-profile", "pad/end");
  const { result } = await evaluate(counter, model);
  expect(result.ok && result.outputs.map(out => out.id)).toEqual(["mount/1"]);
  expect(model.tools).toEqual([[1.6, 4, 3, 3, 2], [2, 2, 3, 3, 4]]);
  expect((await evaluate(counter, boreModel())).result).toEqual({ ok: false, reason: "failed" });
});

test("bind pitch and phase to both directed axes; refuse a no-op groove, wrong flank or overtravel", async () => {
  const extra = Math.PI * 3 * (0.45 * 1.6 + 11 / 120);
  for (const sign of [1, -1]) {
    const trial = drilling({ ...tap, axisZ: sign }, "tap-profile", sign === 1 ? "pad/start" : "pad/end");
    const model = boreModel(extra, sign);
    const z = sign === 1 ? 0 : 5;
    const samples: number[][] = [];
    Object.assign(model.engine, {
      classifyPoint(_: number, p: { x: number; y: number; z: number }) {
        samples.push([p.x, p.y, p.z]);
        return samples.length % 2 === 1 ? "out" : "in";
      },
    });
    expect((await evaluate(trial, model)).result.ok).toBe(true);
    expect(model.grooves[0]).toMatchObject([{ x: 3, y: 3, z }, { x: 0, y: 0, z: sign },
      { coverRadius: 1.6, rootRadius: 2.1, pitch: 1, phase: sign === 1 ? 0 : 0.5 }]);
    expect(samples.length).toBe(24);
    expect(samples[2]).toEqual([3, 3 + sign * 1.85, z + sign * 0.3]);
    Object.assign(model.engine, { classifyPoint: () => "in" });
    expect((await evaluate(trial, model)).result).toEqual({ ok: false, reason: "failed" });
  }
  const trial = drilling(tap, "tap-profile");
  const over = boreModel(extra);
  const bounds = over.engine.getBoundingBox;
  over.engine.getBoundingBox = id => id === 70 ? { ...bounds(id), zmax: 3.001 } : bounds(id);
  expect((await evaluate(trial, over)).result).toEqual({ ok: false, reason: "failed" });
  expect((await evaluate(trial, boreModel())).result).toEqual({ ok: false, reason: "failed" });
  expect((await evaluate(trial, boreModel(extra))).result).toEqual({ ok: false, reason: "unsupported" });
});

test("admit signed draft angles but refuse zero, extras, excess, reversed selections and split edges", async () => {
  const draft = (trial = finishing(), parameters: Recipe["parameters"] = { angleDeg: -5 }) =>
    ({ ...trial, recipe: { ...trial.recipe, operation: "solid.draft-profile", parameters } });
  expect((await evaluate(draft(), wallModel(true))).result.ok).toBe(true);
  for (const params of [{ angleDeg: 0 }, { angleDeg: 30.01 }, { angleDeg: -31 }, { angleDeg: 5, flip: 1 }]) {
    expect((await evaluate(draft(finishing(), params))).opens).toBe(0);
  }
  const reversed = draft(finishing({ from: "p1", to: "p0" }));
  expect((await evaluate(reversed, prism())).result).toMatchObject({ reason: "invalid-feature" });
  const split = prism([[0, 6], [6, 12]]);
  Object.assign(split.engine, { draft: () => 60, surfaceType: () => "plane", vertexPosition: () => ({}) });
  expect((await evaluate(draft(), split)).result).toMatchObject({ reason: "split-reference" });
});

const outer = { id: "letter", points: [[0, 0], [4, 0], [4, 4], [0, 4]] } as const;
const inner = { id: "counter", points: [[1, 1], [1, 3], [3, 3], [3, 1]] } as const;
const layout = { depthMm: 1, minWidthMm: 0.5, offsetXMm: 1, offsetYMm: 1 };

function relief(contours: PrismOutline["contours"] = [outer, inner], changes: Partial<PrismOutline> = {}) {
  const trial = triangle(), extrudeJson = JSON.stringify(trial.recipe);
  const pick: PrismOutline = { extrudeJson, recipeSha256: digest(extrudeJson), bodySha256: digest("\x01"),
    producer: "pad", sketchStep: "panel", contours, ...changes };
  const text = JSON.stringify(pick);
  const art = port("feature/outline", prismOutlineFormat, text, contours.map(c => c.id));
  const inputs = [port("mount/1", brepFormat, "\x01", ["pad/end"]), ...trial.recipe.inputs, art];
  const recipe = { ...trial.recipe, inputs, operation: "solid.raise-outline", parameters: layout };
  return { ...trial, recipe, blobs: [new Blob(["\x01"]), ...trial.blobs, new Blob([text])] };
}

test("bind the pristine cap, contour order and original extrusion to a single raised or engraved target", async () => {
  const model = prism(), request = relief(), k = model.engine;
  const changes: number[] = [];
  Object.assign(k, {
    addHolesInFace: () => 81, fuse: () => 82, cut: () => 83,
    getVolume: (id: number) => 360 + (id === 82 ? 12 : id === 83 ? -12 : 0),
    extrude: (face: number, _x: number, _y: number, d: number) => {
      if (face === 81) changes.push(d);
      return 4;
    },
  });
  for (const operation of ["solid.raise-outline", "solid.engrave-outline"]) {
    const recipe = { ...request.recipe, operation };
    const { result } = await evaluate({ ...request, recipe }, model);
    expect(result.ok && result.outputs.map(o => o.id)).toEqual(["mount/1"]);
  }
  expect(changes).toEqual([1, -1]);
  expect((await evaluate(relief([outer]), model)).result).toEqual({ ok: false, reason: "failed" });
  expect((await evaluate(request, prism())).result).toEqual({ ok: false, reason: "unsupported" });
  expect((await evaluate(relief([outer]), prism())).result).toEqual({ ok: false, reason: "unsupported" });
  const through = { ...request.recipe, operation: "solid.engrave-outline", parameters: { ...layout, depthMm: 5 } };
  expect((await evaluate({ ...request, recipe: through }, model)).result).toMatchObject({ reason: "invalid-feature", reference: "pad/end" });
  const faces = k.getSubShapes;
  k.getSubShapes = (id, type) => id === 20 ? [1, 2, 2, 3, 4, 5] : faces(id, type);
  expect((await evaluate(request, model)).result).toMatchObject({ reason: "ambiguous-reference", reference: "pad/end" });
});

test("reject unsupported outline ports before dispatch, and stale or reordered witnesses before construction", async () => {
  const trial = relief(), { recipe } = trial;
  const stock = recipe.inputs[0]!, outline = recipe.inputs[4]!;
  for (const parameters of [{ ...layout, extra: 1 }, { ...layout, offsetXMm: 1001 },
    { ...layout, depthMm: 0 }, { ...layout, minWidthMm: -1 }]) {
    expect((await evaluate({ ...trial, recipe: { ...recipe, parameters } })).opens).toBe(0);
  }
  for (const art of [{ ...outline, references: [] }, { ...outline, bytes: 131073 }, { ...outline, id: "lost" }]) {
    const inputs = [...recipe.inputs.slice(0, 4), art];
    expect((await evaluate({ ...trial, recipe: { ...recipe, inputs } })).opens).toBe(0);
  }
  for (const edits of [{ bodySha256: pins.engine }, { sketchStep: "lost" }, { producer: "elsewhere" },
    { contours: [inner, outer] }, { contours: [outer] }, { contours: [{ ...outer, points: [] }, inner] }]) {
    expect((await evaluate(relief([outer, inner], edits), prism())).result).toEqual({ ok: false, reason: "unsupported" });
  }
  const inputs = [{ ...stock, references: ["pad/start"] }, ...recipe.inputs.slice(1)];
  expect((await evaluate({ ...trial, recipe: { ...recipe, inputs } }, prism())).result).toEqual({ ok: false, reason: "unsupported" });
  expect((await evaluate(relief([outer, outer]))).opens).toBe(0);
});

test("decline crossed, retraced, wrongly wound, touching and uncertain outlines before the kernel can normalize them", async () => {
  for (const points of [
    [...outer.points].reverse(), [[0, 0], [4, 0], [3, 0], [0, 4]],
    [[0, 0], [4, 0], [4, 4], [2, 4], [2, -0.25], [0, -0.25]],
    [[0, 0], [0.501, 0], [0.501, 4], [0, 4]], [[0, 0], [3, 1], [3, 4], [0, 4]],
    [[0, 0], [6, 0], [6, 4], [0, 4]],
  ] as const) {
    expect((await evaluate(relief([{ ...outer, points }]), prism())).result)
      .toEqual({ ok: false, reason: "invalid-feature", inputId: "feature/outline", reference: "letter" });
  }
  for (const points of [
    [...inner.points].reverse(), [[0, 1], [0, 3], [3, 3], [3, 1]],
    [[0.5, 1], [0.5, 3], [3, 3], [3, 1]], [[5, 1], [5, 2], [6, 2], [6, 1]],
  ] as const) {
    expect((await evaluate(relief([outer, { ...inner, points }]), prism())).result)
      .toMatchObject({ reason: "invalid-feature", reference: "counter" });
  }
});

test("resolve unordered incident names with directed witnesses, not face or curve traversal order", async () => {
  for (const cap of [1, 2]) {
    const model = prism(undefined, cap);
    const example = finishing({}, ["pad/side/e0", cap === 1 ? "pad/start" : "pad/end"]);
    const { result } = await evaluate(example, model);
    expect(result.ok && result.outputs.map(o => o.id)).toEqual(["mount/1"]);
    const recipe = { ...example.recipe, operation: "solid.chamfer-profile", parameters: { distanceMm: 1 } };
    expect((await evaluate({ ...example, recipe }, model)).result.ok).toBe(true);
    expect(model.used).toEqual([30, 30]);
  }
});

test("reject extra qualifiers, identical names, missing witnesses and unsupported occurrence shapes", async () => {
  const model = prism();
  for (const extra of [{ near: ["pad/start"] }, { place: [1, 0, 0] }, { from: "" }, { producer: "pad/other" }]) {
    const edit = { ...finishing().selection, ...extra };
    expect((await evaluate(finishing(edit), model)).result).toEqual({ ok: false, reason: "unsupported" });
  }
  for (const refs of [["pad/end"], ["pad/end", "pad/end"], [...pair, "other"]]) {
    expect((await evaluate(finishing({}, refs), model)).opens).toBe(0);
  }
  const trial = finishing();
  for (const change of [{ id: "mount/1" }, { id: "other" }, { references: ["near"] }, { bytes: 131073 }]) {
    const inputs = [...trial.recipe.inputs.slice(0, 4), { ...trial.recipe.inputs[4]!, ...change }];
    expect((await evaluate({ ...trial, recipe: { ...trial.recipe, inputs } }, model)).opens).toBe(0);
  }
  expect(model.used).toEqual([]);
});

test("bind the exact extrusion recipe, all pins, source ports, directed items and pristine stock bytes", async () => {
  const model = prism(), { extrudeJson } = finishing().selection;
  const original = triangle().recipe;
  for (const changes of [
    { operation: "solid.extrude" }, { toleranceMm: 0.01 }, { pins: { ...pins, adapter: pins.extension } },
    { pins: { ...pins, extension: pins.engine } }, { pins: { ...pins, engine: pins.adapter } },
    { outputs: [{ id: "other", representation: brepFormat }] }, { inputs: [] },
    { inputs: original.inputs.map((s, i) => i ? s : { ...s, references: [...s.references].reverse() }) },
    { inputs: original.inputs.map(s => ({ ...s, sha256: pins.engine })) },
  ]) {
    const text = JSON.stringify({ ...original, ...changes });
    const trial = finishing({ extrudeJson: text, recipeSha256: digest(text) });
    expect((await evaluate(trial, model)).result.ok).toBe(false);
  }
  for (const edit of [{ extrudeJson: extrudeJson + "\n" }, { bodySha256: pins.engine }, { sketchStep: "lost" },
    { producer: "elsewhere" }, { item: "e1" }]) {
    expect((await evaluate(finishing(edit), model)).result.ok).toBe(false);
  }
  const swapped = finishing({}, pair, triangle(), "\x02");
  expect((await evaluate(swapped, model)).result).toEqual({ ok: false, reason: "unsupported" });
  const crossed = polygon([[0, 0], [12, 12], [0, 12], [12, 0]]);
  expect((await evaluate(finishing({}, pair, crossed), model)).result).toMatchObject({ inputId: "profile/source", reason: "invalid-feature" });
  expect(model.used).toEqual([]);
});

test("refuse lost, reversed, oversize, ambiguous and partitioned edges without choosing a fragment", async () => {
  const repair = { ok: false, inputId: "mount/1", reference: "pad/side/e0" } as const;
  const lost = finishing({ item: "gone" }, ["pad/side/gone", "pad/end"]);
  expect((await evaluate(lost, prism())).result).toEqual({ ...repair, reason: "missing-reference", reference: "pad/side/gone" });
  const reverse = finishing({ from: "p1", to: "p0" });
  const large = finishing();
  large.recipe.parameters.radiusMm = 5;
  for (const trial of [reverse, large]) {
    expect((await evaluate(trial, prism())).result).toEqual({ ...repair, reason: "invalid-feature" });
  }
  for (const [model, reason] of [
    [prism([]), "missing-reference"], [prism([[0, 12], [12, 0]]), "ambiguous-reference"],
    [prism([[0, 11]]), "ambiguous-reference"], [prism([[12, 8], [0, 8]]), "split-reference"],
  ] as const) {
    expect((await evaluate(finishing(), model)).result).toEqual({ ...repair, reason });
    expect(model.used).toEqual([]);
  }
  const curved = prism();
  Object.assign(curved.engine, { curveType: () => "circle" });
  expect((await evaluate(finishing(), curved)).result).toEqual({ ...repair, reason: "ambiguous-reference" });
});

test("merged wall origins are not two distinct faces; reject before querying incidence", async () => {
  const model = prism();
  const { getSubShapes } = model.engine;
  model.engine.getSubShapes = (id, type) => {
    if (id === 20) {
      model.edges.set(3, [10, 11, 12]);
      model.edges.delete(4);
    }
    return getSubShapes(id, type);
  };
  expect((await evaluate(finishing(), model)).result).toMatchObject({ ok: false, reason: "ambiguous-reference" });
  expect(model.used).toEqual([]);
});
