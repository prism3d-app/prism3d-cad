import { bindAdapter, brepFormat, fitMount, occtAdapter, stepFormat } from "./occt.js";
import { OcctKernel } from "./dist/index.js";

const limits = { maxInputBytes: 524288, maxOutputBytes: 3 * 262144, maxWorkingBytes: 1024 ** 3, timeoutMs: 15000 };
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
  const start = performance.now();
  const retry = await call("bracket", initial, [], ["bracket"]);
  const elapsedMs = performance.now() - start;
  const first = output(retry, "bracket");
  const digest = await hash(first);
  const parts = [];
  for (const parameters of [initial, edited]) {
    const shape = parameters === initial ? first : await bracket(parameters);
    const blind = await bracket({ ...parameters, depthMm: 2 });
    const wallMm = parameters.radiusMm - 1;
    const enclosure = output(await call("enclosure", { ...box, lengthMm: parameters.lengthMm, wallMm }));
    parts.push({ bracket: await inspect(k, shape), blind: await inspect(k, blind), enclosure: await inspect(k, enclosure) });
  }
  return {
    parts, refused: refused.reason, stopped: stopped.reason, preserved: digest === await hash(first),
    retry: { elapsedMs, recipeSha256: retry.provenance.recipeSha256, parameters: retry.provenance.recipe.parameters,
      inputBytes: retry.provenance.recipe.inputs.reduce((sum, source) => sum + source.bytes, 0),
      digest, operation: retry.provenance.recipe.operation, version: retry.provenance.recipe.version },
  };
}

// The same measured seat drives two edits, with no re-selection by array order.
async function replaceMount(k, call, target) {
  const ring = (observation, x, z) => Array.from({ length: 8 }, (_, index) => ({
    observation, index, point: [x + 2 * Math.cos(index * Math.PI / 4), 12 + 2 * Math.sin(index * Math.PI / 4), z],
  }));
  const bore = (name, x) => ({ name, near: ring(`${name}/top`, x, 20), far: ring(`${name}/end`, x, 16) });
  const holes = [bore("moving", 22), bore("fixed", 10)];
  const results = [];
  for (const confirmedMm of [12, 14]) {
    const fit = fitMount({
      space: "design", units: "mm", toleranceMm: 0.05, plane: ring("seat", 16, 20), holes,
      spacing: { fixed: "fixed", confirmedMm },
    });
    if (!fit.ok) throw new Error(`Mount repair: ${fit.region} ${fit.reason}`);
    const fixed = fit.sketch.find(c => c.name === "fixed");
    const params = {
      centerXMm: fixed.center[0], centerYMm: fixed.center[1], radiusMm: fixed.diameterMm / 2,
      depthMm: fixed.depthMm, count: 2, pitchMm: fit.proposedSpacingMm,
    };
    const part = output(await call("holes", params, [target]));
    results.push(await inspect(k, part));
  }
  return results;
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
    mounts: await replaceMount(k, call, target),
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

async function featureCases(k, call) {
  const bodies = {};
  async function record(name, data) {
    const bytes = new Uint8Array(await data.arrayBuffer());
    bodies[name] = { measurement: await inspect(k, data), binary: bytes.toBase64() };
  }
  const profiles = {
    revolve: { innerMm: 2, outerMm: 4, heightMm: 8, angleDeg: 270 },
    sweep: { sideMm: 4, heightMm: 8 },
    loft: { sideMm: 4, endMm: 2, heightMm: 8 },
    taper: { sideMm: 10, heightMm: 5, angleDeg: 5 },
    thread: { radiusMm: 4, pitchMm: 1, heightMm: 4 },
    outline: { strokeMm: 1, heightMm: 2 },
  };
  for (const [name, params] of Object.entries(profiles)) await record(name, output(await call(name, params)));
  const shaft = k.fromBREPBinary(Uint8Array.fromBase64(bodies.thread.binary));
  const flank = [1, 1.5, 2, 2.5, 3].map(z =>
    [3.8, -3.8].map(x => k.classifyPoint(shaft, { x, y: 0, z }, 1e-6)));
  const stock = output(await call("extrude", box));
  const edge = await input("stock", stock, ["stock/top-front"]);
  const impossible = await call("fillet", { radiusMm: 25 }, [edge]);
  await record("fillet", output(await call("fillet", { radiusMm: 2 }, [edge])));
  await record("chamfer", output(await call("chamfer", { distanceMm: 2 }, [edge])));
  await record("shell", output(await call("shell", { wallMm: 2 }, [await input("stock", stock, ["stock/top"])])));
  const resized = output(await call("extrude", { ...box, lengthMm: 48 }));
  await record("resized", output(await call("fillet", { radiusMm: 2 }, [
    await input("stock", resized, ["stock/top-front"]),
  ])));
  const seed = await input("mark", new Blob([Uint8Array.fromBase64(bodies.outline.binary)]));
  for (const count of [2, 3]) {
    const names = Array.from({ length: count }, (_, i) => `mark/${i}`).reverse();
    const pattern = await call("pattern", { count, pitchMm: 6 }, [seed], names);
    for (const name of names) await record(`pattern-${count}-${name.slice(5)}`, output(pattern, name));
  }
  return { bodies, flank, impossible, preserved: await hash(stock) === edge.sha256 };
}

export async function exercise(pins) {
  const wasm = await (await fetch("/dist/occt-wasm.wasm")).arrayBuffer();
  using kernel = await OcctKernel.init({ wasm });
  const call = caller(pins);
  const brackets = await bracketCases(kernel, call);
  const edits = await editStock(kernel, call);
  const pair = await pairCases(kernel, call);
  const features = await featureCases(kernel, call);
  return { brackets, edits, pair, features };
}
