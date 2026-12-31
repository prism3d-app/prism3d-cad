import { digest } from "./precision.js";
import { prismInputs } from "./walls.mjs";

const pilot = { centerXMm: 36, centerYMm: 20, diameterMm: 6, fitMm: 0.2, depthMm: 3 };
const stepped = { ...pilot, counterDiameterMm: 10, counterDepthMm: 1 };
const thread = { ...pilot, pitchMm: 1 };

// Inspect the delivered B-rep, not the tool or construction handles.
function probe(k, shape, { centerXMm, centerYMm, axisZ, pitchMm, depthMm }) {
  const at = (d, r = 0, angle = 0) => k.classifyPoint(shape, {
    x: centerXMm + r * Math.cos(angle), y: centerYMm + axisZ * r * Math.sin(angle),
    z: (axisZ === 1 ? 0 : 8) + axisZ * d,
  }, 1e-6);
  const floor = [at(depthMm - 0.01), at(depthMm + 0.01), at(7.95)];
  const shoulder = [at(0.9, 4), at(1.1, 4)];
  const phase = [];
  if (pitchMm) {
    for (let i = 1; i < 12; i++) {
      const angle = Math.PI * i / 2;
      const point = (radius, offset) => at((i / 4 + offset) * pitchMm, 3.1 + radius * pitchMm, angle);
      phase.push([point(-0.05, 0), point(0.45, 0), point(0.55, 0), point(0.1, 0.2), point(0.4, 0.2)]);
    }
  }
  return { floor, shoulder, phase };
}

async function inspect(k, result, name, record) {
  if (!result.ok) throw Error(`${name}: ${result.reason}`);
  const [body] = result.outputs;
  await record(name, body.data);
  const shape = k.fromBREPBinary(new Uint8Array(await body.data.arrayBuffer()));
  const { inputs, parameters } = result.provenance.recipe;
  const cylinders = [];
  for (const face of k.getSubShapes(shape, "face")) {
    const surface = k.surfaceData(face);
    if (surface.kind !== "cylinder") continue;
    const { zmin, zmax } = k.getBoundingBox(face);
    cylinders.push([surface.location.x, surface.location.y, surface.radius, zmin, zmax]);
  }
  return {
    id: body.id, sha256: body.sha256, stock: inputs[0].sha256, reference: inputs[0].references,
    recipe: result.provenance.recipeSha256, invocation: result.provenance.id, cylinders,
    shells: k.getSubShapes(shape, "shell").length, ...probe(k, shape, parameters),
  };
}

async function cuts(k, call, ports, cap, record) {
  const axisZ = cap === "start" ? 1 : -1;
  const apply = (op, params, mode) => call(op, { axisZ, ...params }, ports, [ports[0].id], mode);
  const hole = p => apply("hole-profile", p);
  const tap = (p, mode) => apply("tap-profile", p, mode);
  const simple = await inspect(k, await hole(pilot), `bore-simple-${cap}`, record);
  const first = await hole(stepped);
  const counter = await inspect(k, first, `bore-counter-${cap}`, record);
  const invalid = await hole({ ...pilot, depthMm: 8 });
  const outward = await hole({ ...pilot, axisZ: -axisZ });
  const collapsed = await hole({ ...stepped, counterDiameterMm: 6.1 });
  const edited = await inspect(k, await hole({ ...stepped, fitMm: 0.4 }), `bore-fit-${cap}`, record);
  const budget = await tap(thread, "limit"), stopped = await tap(thread, "cancel");
  // Both pilot and root fit the rectangle. Only the pilot clears the clip.
  const clip = await tap({ ...thread, centerXMm: 39, centerYMm: 22 });
  const tapped = await inspect(k, await tap(thread), `bore-tap-${cap}`, record);
  const retry = await tap(thread);
  const replay = retry.ok && retry.outputs[0].sha256 === tapped.sha256 && retry.provenance.id !== tapped.invocation;
  const preserved = await digest(first.outputs[0].data) === counter.sha256;
  return { simple, counter, edited, invalid, outward, collapsed, budget, stopped, clip, tapped, replay, preserved };
}

export async function boreCases(k, original, call, input, record) {
  const start = await prismInputs(input, original, "start"), end = await prismInputs(input, original, "end");
  const id = original.stock.id;
  const lost = await call("hole-profile", { ...pilot, axisZ: 1 },
    [{ ...start[0], references: ["other/start"] }, ...start.slice(1)], [id]);
  const mismatch = await call("hole-profile", { ...pilot, axisZ: 1 },
    [{ ...start[0], data: new Blob(["wrong"]) }, ...start.slice(1)], [id]);
  const lower = await cuts(k, call, start, "start", record);
  const upper = await cuts(k, call, end, "end", record);
  const change = await call("tap-profile", { ...thread, axisZ: -1, pitchMm: 1.25, depthMm: 3.75 }, end, [id]);
  const edit = await inspect(k, change, "bore-tap-edit", record);
  const preserved = (await Promise.all([...start, ...end].map(async p => await digest(p.data) === p.sha256))).every(Boolean);
  return { lower, upper, edit, lost, mismatch, preserved };
}
