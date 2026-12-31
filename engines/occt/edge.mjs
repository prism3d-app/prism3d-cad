import { prismSelectionFormat } from "./occt.js";
import { solveSection, sources } from "./profile.mjs";
import { digest } from "./precision.js";
import { outlineCases } from "./outline.mjs";

const sketch = {
  points: [["a", 4, 4], ["b", 44, 4], ["c", 44, 22], ["d", 38, 28], ["e", 4, 28]],
  lines: [["right", "b", "c"], ["back", "d", "e"], ["front", "a", "b"], ["left", "e", "a"], ["clip", "c", "d"]],
  constraints: [
    ["ax", "fixX", "a", "inset"], ["ay", "fixY", "a", "inset"],
    ["base", "horizontal", "a", "b"], ["span", "dx", "a", "b", "length"],
    ["side", "vertical", "b", "c"], ["height", "dy", "b", "c", "rise"],
    ["clipX", "dx", "d", "c", "cut"], ["clipY", "dy", "c", "d", "cut"],
    ["top", "horizontal", "d", "e"], ["close", "vertical", "e", "a"],
  ],
};
const outline = ["front", "right", "clip", "back", "left"];
const id = "mount/1";
const references = ["pad/end", "pad/side/front"];

async function build(pins, call, input, data, length) {
  const solved = await solveSection(pins, data, { inset: 4, length, rise: 18, cut: 6 }, null);
  const ports = await sources(input, data, solved, outline);
  let extrudeJson;
  const result = await call("extrude-profile", { distanceMm: 8 }, ports, [id], "run", json => { extrudeJson = json; });
  if (!result.ok) throw new Error(`Prism: ${result.reason}`);
  const [stock] = result.outputs;
  const [item, from, to] = sketch.lines.find(([name]) => `pad/side/${name}` === references[1]);
  const pick = {
    extrudeJson, recipeSha256: result.provenance.recipeSha256, bodySha256: stock.sha256,
    producer: "pad", sketchStep: solved.binding.sketchStep, item, from, to,
  };
  return { pick, ports, stock };
}

export function pristineMount(pins, call, input) {
  return build(pins, call, input, new Blob([JSON.stringify(sketch)]), 40);
}

async function selected(input, { stock, pick, ports }, refs, edit = {}) {
  const witness = new Blob([JSON.stringify({ ...pick, ...edit })]);
  return [await input(id, stock.data, refs), ...ports,
    await input("feature/selection", witness, [], prismSelectionFormat)];
}

async function measure(k, result, name, record) {
  if (!result.ok) throw new Error(`${name}: ${result.reason}`);
  const [body] = result.outputs;
  await record(name, body.data);
  const shape = k.fromBREPBinary(new Uint8Array(await body.data.arrayBuffer()));
  const { inputs } = result.provenance.recipe;
  // Front corner removed, middle of round retained but bevel removed,
  // adjacent left edge and opposite cap remain sharp.
  const probes = [[16, 4.1, 7.9], [16, 4.7, 7.3], [4.1, 12, 7.9], [16, 4.1, 0.1]];
  return {
    id: body.id, digest: body.sha256, invocation: result.provenance.id,
    references: inputs.find(s => s.id === id).references,
    stock: inputs.find(s => s.id === id).sha256,
    source: inputs.find(s => s.id === "profile/source").sha256,
    section: probes.map(([x, y, z]) => k.classifyPoint(shape, { x, y, z }, 1e-6)),
  };
}

export async function edgeCases(k, pins, call, input, record) {
  const data = new Blob([JSON.stringify(sketch)]);
  const initial = await build(pins, call, input, data, 40);
  const first = await selected(input, initial, references);
  const round = (ports, radiusMm = 2, mode = "run") => call("fillet-profile", { radiusMm }, ports, [id], mode);
  const bevel = ports => call("chamfer-profile", { distanceMm: 2 }, ports, [id]);
  const original = await round(first);
  const fillet = await measure(k, original, "edge-round", record);
  const chamfer = await measure(k, await bevel(first), "edge-bevel", record);
  const invalid = await round(first, 8);
  const reversed = await round(await selected(input, initial, references, { from: "b", to: "a" }));
  const edited = await build(pins, call, input, data, 48);
  const refs = [...references].reverse();
  const next = await selected(input, edited, refs);
  // Even an internally consistent replacement digest cannot bind the old
  // solid to a newly solved width. A cold replay must reject it.
  const swapped = { ...edited, stock: initial.stock };
  const stale = await round(await selected(input, swapped, refs, { bodySha256: initial.stock.sha256 }));
  const budget = await round(next, 2, "limit");
  const stopped = await round(next, 2, "cancel");
  const retry = await measure(k, await round(next), "edge-round-edit", record);
  const resized = await measure(k, await bevel(next), "edge-bevel-edit", record);
  const preserved = await Promise.all([...first, ...next, ...original.outputs].map(async s => await digest(s.data) === s.sha256));
  return {
    outlines: await outlineCases(k, initial, call, input, record),
    fillet, chamfer, invalid, reversed, stale, budget, stopped, retry, resized,
    preserved: preserved.every(Boolean), recipes: [initial.pick.recipeSha256, edited.pick.recipeSha256],
  };
}
