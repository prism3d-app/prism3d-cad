import { bindAdapter, planeGcsAdapter, profileFormat, sketchFormat, sketchReferences, solutionFormat } from "./occt.js";
import { digest } from "./precision.js";

// A clipped rectangle. Storage order is deliberately not wire order.
const sketch = {
  points: [["a", 0, 0], ["b", 40, 0], ["c", 40, 18], ["d", 34, 24], ["e", 0, 24], ["axis", 28, 12]],
  lines: [["bevel", "c", "d"], ["front", "a", "b"], ["close", "e", "a"], ["back", "d", "e"], ["right", "b", "c"]],
  rounds: [["hole", "axis", 3]],
  constraints: [
    ["originX", "fixX", "a", "zero"], ["originY", "fixY", "a", "zero"],
    ["base", "horizontal", "a", "b"], ["span", "dx", "a", "b", "length"],
    ["side", "vertical", "b", "c"], ["depth", "dy", "b", "c", "rise"],
    ["clipX", "dx", "d", "c", "clip"], ["clipY", "dy", "c", "d", "clip"],
    ["top", "horizontal", "d", "e"], ["left", "vertical", "e", "a"],
    ["insetX", "dx", "axis", "b", "inset"], ["insetY", "dy", "a", "axis", "inset"],
    ["bore", "diameter", "hole", "diameter"],
  ],
};
const selection = ["front", "right", "bevel", "back", "close", "hole"];

async function solve(pins, data, length, diameter = 6) {
  return solveSection(pins, data, { zero: 0, length, rise: 18, clip: 6, inset: 12, diameter }, "hole");
}

export async function solveSection(pins, data, parameters, clockwiseHole, step = "panel") {
  const section = JSON.parse(await data.text());
  const adapter = planeGcsAdapter(pins, () => new Worker("/sketch-worker.js", { type: "module" }));
  const client = bindAdapter(adapter, {
    maxInputBytes: 32768, maxOutputBytes: 8192, maxWorkingBytes: 33554432, timeoutMs: 10000,
  }, new AbortController().signal);
  const solveJson = JSON.stringify({
    protocol: 1, pins, operation: "sketch.solve", version: 1, toleranceMm: 1e-7,
    parameters,
    inputs: [{ id: step, representation: sketchFormat, space: "design", units: "mm",
      bytes: data.size, sha256: await digest(data), references: sketchReferences(section) }],
    outputs: [{ id: step, representation: solutionFormat }],
  }, null, 1);
  const result = await client.evaluate(solveJson, [data]);
  if (!result.ok) throw new Error(`Profile solve: ${result.reason}`);
  const source = result.provenance.recipe.inputs.find(item => item.id === step);
  const solution = result.outputs.find(item => item.id === step);
  if (!source || !solution) throw new Error(`Missing ${step} solve identity`);
  const binding = {
    solveJson, recipeSha256: result.provenance.recipeSha256, solutionSha256: solution.sha256,
    sketchStep: source.id, solutionId: solution.id, clockwiseHole,
  };
  return { binding, solution: solution.data, invocation: result.provenance.id };
}

export async function sources(input, data, { binding, solution }, wire = selection, axis = [], role = "profile") {
  return [
    await input(`${role}/source`, data, wire, sketchFormat),
    await input(`${role}/solution`, solution, [], solutionFormat),
    await input(`${role}/binding`, new Blob([JSON.stringify(binding)]), axis, profileFormat),
  ];
}

// Only this caller knows the current generation. A coherent receipt from a
// previous edit is still obsolete, even if it describes a valid extrusion.
function host(call, input, data) {
  let active;
  const submit = ports => call("extrude-profile", { distanceMm: 5 }, ports, ["mount/1"]);
  return {
    select(current) { active = current; },
    async evaluate(candidate) {
      if (candidate !== active) return { ok: false, reason: "stale" };
      const ports = await sources(input, data, candidate);
      if (candidate !== active) return { ok: false, reason: "stale" };
      const result = await submit(ports);
      return candidate === active ? result : { ok: false, reason: "stale" };
    },
    submit,
  };
}

// Match actual wall centroids after serialization by sketch-local item, not
// by traversal position. The cylinder wall's centroid is on its axis.
async function origins(k, body, { binding, solution }) {
  const shape = k.fromBREPBinary(new Uint8Array(await body.data.arrayBuffer()));
  const centers = k.getSubShapes(shape, "face").map(face => k.getSurfaceCenterOfMass(face));
  const { points } = JSON.parse(await solution.text());
  const point = id => points.find(([key]) => key === id);
  const items = [...sketch.lines, ["hole", "axis", "axis"]];
  return items.map(([item, a, b]) => {
    const [, ax, ay] = point(a), [, bx, by] = point(b);
    const matches = centers.filter(p => Math.hypot(p.x - (ax + bx) / 2, p.y - (ay + by) / 2, p.z - 2.5) <= 1e-6);
    if (matches.length !== 1) throw new Error(`Missing or ambiguous wall: ${item}`);
    return { step: binding.sketchStep, item, center: matches[0] };
  });
}

export async function profileCases(k, pins, call, input, record) {
  const data = new Blob([JSON.stringify(sketch)]);
  const original = await digest(data);
  const current = host(call, input, data);
  const initial = await solve(pins, data, 40);
  current.select(initial);
  const first = await current.evaluate(initial);
  if (!first.ok) throw new Error(`First extrusion: ${first.reason}`);
  const [body] = first.outputs;
  await record("profile", body.data);
  const tangent = await solve(pins, data, 40, 24);
  current.select(tangent);
  const touching = await current.evaluate(tangent);
  const edited = await solve(pins, data, 48);
  current.select(edited);
  const obsolete = await current.evaluate(initial);
  // Negative control only: deliberately attach the previous solution to the new solve.
  const stale = await current.submit(await sources(input, data, { binding: edited.binding, solution: initial.solution }));
  const retry = await current.evaluate(edited);
  if (!retry.ok) throw new Error(`Retry extrusion: ${retry.reason}`);
  const [changed] = retry.outputs;
  await record("profile-edit", changed.data);
  return {
    pins, touching, stale, obsolete, selections: [first, retry].map(r => r.provenance.recipe.inputs[0].references),
    names: [body.id, changed.id], solveDigests: [initial.binding.recipeSha256, edited.binding.recipeSha256],
    origins: [await origins(k, body, initial), await origins(k, changed, edited)],
    distinct: initial.invocation !== edited.invocation && first.provenance.id !== retry.provenance.id && body.sha256 !== changed.sha256,
    preserved: original === await digest(data) && initial.binding.solutionSha256 === await digest(initial.solution)
      && body.sha256 === await digest(body.data),
  };
}
