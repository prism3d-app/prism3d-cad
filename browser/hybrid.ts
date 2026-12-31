import type { Pins, Placement, Recipe, Result, Source } from "@prism3d/cad";
import { bindAdapter } from "@prism3d/cad/adapter";
import { manifoldAdapter, meshFormat } from "@prism3d/cad/manifold";
import { validateManufacturing, type ManufacturingPlan, type Part } from "@prism3d/cad/manufacturing";
import { brepFormat, occtAdapter } from "@prism3d/cad/occt";
import { cutter, miniature } from "./hybrid-fixture.ts";

// The existing host worker imports this same packed bundle at /occt.js.
export { runOcct } from "@prism3d/cad/occt";
export { tessellateSolid, validateManufacturing } from "@prism3d/cad/manufacturing";
export { brepFormat, meshFormat };

const limits = { maxInputBytes: 131072, maxOutputBytes: 262144, timeoutMs: 15000, maxWorkingBytes: 32 * 1024 ** 2 };
const toleranceMm = 0.001;
const design = { space: "design", units: "mm" } as const;

function place(x: number, y: number, z: number): Placement {
  return { space: "local", units: "mm", transform: [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z] };
}

async function digest(blob: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function output(result: Result, id: string) {
  if (!result.ok) throw Error(`${id}: ${result.reason}`);
  const port = result.outputs.find(o => o.id === id);
  if (result.outputs.length !== 1 || !port) throw Error(`Expected only ${id}`);
  return port;
}

export async function baseSolid(pins: Pins) {
  const adapter = occtAdapter(pins, () => {
    const worker = new Worker("/adapter-worker.mjs", { type: "module" });
    worker.addEventListener("message", event => {
      if (event.data === "ready") event.stopImmediatePropagation();
    });
    return worker;
  });
  const client = bindAdapter(adapter, { ...limits, maxWorkingBytes: 1024 ** 3 }, new AbortController().signal);
  const recipe: Recipe = {
    protocol: 1, version: 1, operation: "solid.extrude", pins, toleranceMm,
    parameters: { lengthMm: 24, widthMm: 20, heightMm: 5 }, inputs: [],
    outputs: [{ id: "plinth", representation: brepFormat }],
  };
  return output(await client.evaluate(JSON.stringify(recipe), []), "plinth");
}

async function input(id: string, data: Blob, placement: Placement) {
  const source: Source = {
    id, ...placement, representation: meshFormat, bytes: data.size, sha256: await digest(data), references: [],
  };
  return { data, source };
}

type Operand = Awaited<ReturnType<typeof input>>;

function booleans(pins: Pins) {
  let interrupt = false;
  const adapter = manifoldAdapter(pins, () => {
    const worker = new Worker("/boolean-worker.js", { type: "module" });
    worker.addEventListener("message", event => {
      if (event.data !== "loaded") return;
      event.stopImmediatePropagation();
      if (interrupt) client.cancel();
    });
    return worker;
  });
  const grant = new AbortController();
  const client = bindAdapter(adapter, limits, grant.signal);
  const small = bindAdapter(adapter, { ...limits, maxWorkingBytes: limits.maxWorkingBytes - 1 }, grant.signal);
  return async (id: string, a: Operand, b: Operand, mode = "run") => {
    const recipe: Recipe = {
      protocol: 1, version: 1, operation: id === "joined" ? "mesh.union" : "mesh.difference",
      pins, toleranceMm, parameters: {}, inputs: [a.source, b.source], outputs: [{ id, representation: meshFormat }],
    };
    interrupt = mode === "cancel";
    const recipeJson = JSON.stringify(recipe);
    const result = await (mode === "limit" ? small : client).evaluate(recipeJson, [a.data, b.data]);
    return { result, recipeJson, id };
  };
}

type Run = ReturnType<typeof booleans>;
type Cut = Awaited<ReturnType<Run>>;

function part({ result, recipeJson, id }: Cut, pose: Part["pose"]): Part {
  return { id, recipeJson, sha256: output(result, id).sha256, surfaceErrorMm: toleranceMm, pose };
}

async function checked(plan: ManufacturingPlan, results: Result[]) {
  const report = await validateManufacturing(plan, results);
  if (!report.ok) throw Error(`${report.partId}: ${report.reason}`);
  return Promise.all(report.parts.map(async ({ id, sha256, data, volumeMm3, opening, provenance }) =>
    ({ id, sha256, volumeMm3, opening, recipe: provenance.recipeSha256, bytes: Array.from(new Uint8Array(await data.arrayBuffer())) })));
}

async function pair(run: Run, base: Operand, figure: Operand, diameterMm: number) {
  const tool = cutter(diameterMm);
  const lower = await run("base", base, await input("cutter", tool, place(12, 10, 3)));
  const upper = await run("figure", figure, await input("cutter", tool, place(12, 10, 5)));
  const opening = { mouth: [12, 10, 5], depthMm: 2, diameterMm, toleranceMm: 0.05 } as const;
  const plan: ManufacturingPlan = {
    mode: "detachable", surfaceToleranceMm: toleranceMm, parts: [
      { ...part(upper, [[4, 3, 5], [20, 3, 5], [4, 17, 5]]),
        opening: { ...opening, name: "figure/pocket", inward: [0, 0, 1] } },
      { ...part(lower, [[0, 0, 0], [24, 0, 0], [0, 20, 0]]),
        opening: { ...opening, name: "base/pocket", inward: [0, 0, -1] } },
    ],
  };
  return checked(plan, [lower.result, upper.result]);
}

async function join(run: Run, base: Operand, figure: Operand) {
  const attempt = (placement: Placement, mode?: string) =>
    run("joined", base, { ...figure, source: { ...figure.source, ...placement } }, mode);
  const overlap = place(12, 10, 4);
  const good = await attempt(overlap);
  const plan: ManufacturingPlan = {
    mode: "joined", surfaceToleranceMm: toleranceMm, parts: [part(good, [[0, 0, 0], [24, 0, 0], [4, 3, 9]])],
  };
  const first = await checked(plan, [good.result]);
  const gap = await attempt(place(12, 10, 6));
  const point = await attempt(place(32, 27, 5));
  const budget = await attempt(overlap, "limit");
  const cancel = await attempt(overlap, "cancel");
  const retained = await checked(plan, [good.result]);
  const retry = await checked(plan, [(await attempt(overlap)).result]);
  return { first, retained, retry, refusals: [gap, point, budget, cancel].map(c => c.result) };
}

export async function compose(pins: Pins, solid: Blob, plinth: Blob) {
  const base = await input("stock", plinth, design);
  const model = miniature();
  const figure = await input("sculpt", model.original, place(12, 10, 5));
  const edited = await input("sculpt", model.edited, place(12, 10, 5));
  const sources = async () => ({
    brep: await digest(solid), plinth: await digest(base.data),
    figure: await digest(figure.data), edited: await digest(edited.data),
  });
  const before = await sources();
  const run = booleans(pins);
  const joined = await join(run, base, figure);
  const original = await pair(run, base, figure, 6.2);
  const wider = await pair(run, base, figure, 8.2);
  const raised = await pair(run, base, edited, 6.2);
  return { before, after: await sources(), joined, original, wider, raised };
}
