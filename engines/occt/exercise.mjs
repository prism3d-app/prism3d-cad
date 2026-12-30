import { bindAdapter, brepFormat, occtAdapter, stepFormat } from "./occt.js";
import { OcctKernel } from "./dist/index.js";

const limits = { maxInputBytes: 524288, maxOutputBytes: 524288, maxWorkingBytes: 1024 ** 3, timeoutMs: 15000 };
const box = { lengthMm: 40, widthMm: 24, heightMm: 20 };
const bore = { centerXMm: 28, centerYMm: 12, radiusMm: 3, depthMm: 4 };

async function hash(blob) {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

async function input(id, data, references = [], representation = brepFormat) {
  return {
    id, representation, references, bytes: data.size, sha256: await hash(data),
    space: "design", units: "mm", data,
  };
}

function caller(pins) {
  const grant = new AbortController();
  let interrupt = false;
  const adapter = occtAdapter(pins, () => {
    const worker = new Worker("/adapter-worker.mjs", { type: "module" });
    worker.addEventListener("message", event => {
      if (event.data !== "ready") return;
      event.stopImmediatePropagation();
      if (interrupt) client.cancel();
    });
    return worker;
  });
  const client = bindAdapter(adapter, limits, grant.signal);
  const small = bindAdapter(adapter, { ...limits, maxWorkingBytes: 1024 }, grant.signal);
  return async (operation, parameters, sources = [], names = ["stock"], mode = "run") => {
    const recipe = {
      protocol: 1, version: 1, operation: `solid.${operation}`, pins, parameters, toleranceMm: 0.001,
      inputs: sources.map(({ data, ...source }) => source),
      outputs: names.map(id => ({ id, representation: brepFormat })),
    };
    interrupt = mode === "cancel";
    const receiver = mode === "limit" ? small : client;
    return receiver.evaluate(JSON.stringify(recipe), sources.map(s => s.data));
  };
}

function output(result, name = "stock") {
  if (!result.ok) throw new Error(`Unexpected refusal: ${result.reason}`);
  const port = result.outputs.find(p => p.id === name);
  if (!port || port.space !== "design" || port.units !== "mm") throw new Error(`Missing ${name}`);
  return port.data;
}

// Measure independently, after the producing worker (and all its handles) is gone.
async function inspect(k, blob) {
  const shape = k.fromBREPBinary(new Uint8Array(await blob.arrayBuffer()));
  if (!k.isValid(shape) || !k.isSolid(shape)) throw new Error("Expected one valid solid");
  const { xmin, ymin, zmin, xmax, ymax, zmax } = k.getBoundingBox(shape);
  const faces = k.getSubShapes(shape, "face");
  const bores = faces.flatMap(face => {
    const cylinder = k.getFaceCylinderData(face);
    if (!cylinder) return [];
    const b = k.getBoundingBox(face);
    return [{ x: (b.xmin + b.xmax) / 2, y: (b.ymin + b.ymax) / 2, radius: cylinder.radius, depth: b.zmax - b.zmin }];
  });
  return { volumeMm3: k.getVolume(shape), faces: faces.length, bounds: [xmin, ymin, zmin, xmax, ymax, zmax],
    bores: bores.sort((a, b) => a.x - b.x), bytes: blob.size };
}

async function bracketCases(k, call) {
  const initial = { ...box, ...bore, thicknessMm: 4 };
  const edited = { ...initial, lengthMm: 48, centerXMm: 36, radiusMm: 4 };
  const refused = await call("bracket", initial, [], ["bracket"], "limit");
  const stopped = await call("bracket", initial, [], ["bracket"], "cancel");
  const bracket = async p => output(await call("bracket", p, [], ["bracket"]), "bracket");
  const first = await bracket(initial);
  const digest = await hash(first);
  const parts = [];
  for (const parameters of [initial, edited]) {
    const shape = parameters === initial ? first : await bracket(parameters);
    const blind = await bracket({ ...parameters, depthMm: 2 });
    const wallMm = parameters.radiusMm - 1;
    const enclosure = output(await call("enclosure", { ...box, lengthMm: parameters.lengthMm, wallMm }));
    parts.push({ bracket: await inspect(k, shape), blind: await inspect(k, blind), enclosure: await inspect(k, enclosure) });
  }
  return { parts, refused: refused.reason, stopped: stopped.reason, preserved: digest === await hash(first) };
}

async function editStock(k, call) {
  const step = new Blob([k.exportStep(k.makeBox(40, 24, 20))]);
  const source = await input("step", step, [], stepFormat);
  const stock = output(await call("import", {}, [source]));
  const target = await input("stock", stock, ["stock/top"]);
  const pattern = { ...bore, centerXMm: 10, count: 3, pitchMm: 10 };
  const invalid = await call("holes", { ...pattern, depthMm: 21 }, [target]);
  const missing = await call("holes", pattern, [{ ...target, references: ["lost/edge"] }]);
  const drilled = output(await call("holes", pattern, [target]));
  return {
    invalid, missing, drilled: await inspect(k, drilled), imported: await inspect(k, stock),
    preserved: await hash(stock) === target.sha256 && await hash(step) === source.sha256,
  };
}

async function pairCases(k, call) {
  const first = output(await call("extrude", box));
  const second = output(await call("extrude", { ...box, lengthMm: 24, widthMm: 40 }));
  const pair = [await input("a", first), await input("b", second)];
  const result = await call("pair", {}, pair, ["b", "a"]);
  const cut = output(await call("difference", {}, pair, ["a"]), "a");
  const splitTool = k.translate(k.makeBox(2, 26, 22), 19, -1, -1);
  const tool = await input("tool", new Blob([k.toBREPBinary(splitTool)]));
  const split = await call("difference", {}, [pair[0], tool], ["a"]);
  return {
    a: await inspect(k, output(result, "a")), b: await inspect(k, output(result, "b")),
    cut: await inspect(k, cut), split: split.reason,
  };
}

export async function exercise(pins) {
  const wasm = await (await fetch("/dist/occt-wasm.wasm")).arrayBuffer();
  using kernel = await OcctKernel.init({ wasm });
  const call = caller(pins);
  const brackets = await bracketCases(kernel, call);
  const edits = await editStock(kernel, call);
  const pair = await pairCases(kernel, call);
  return { brackets, edits, pair };
}
