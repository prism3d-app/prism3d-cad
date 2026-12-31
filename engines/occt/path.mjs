import { bindAdapter, brepFormat, occtAdapter } from "./occt.js";
import { OcctKernel } from "./dist/index.js";
import { digest, precisionCaller } from "./precision.js";
import { solveSection, sources } from "./profile.mjs";
import { input, inspect } from "./exercise.mjs";

const outline = ["base", "right", "clip", "top", "left"];
const outlet = outline.map(item => `exit-${item}`);
const section = {
  points: [["a", 0, 0], ["b", 12, 0], ["c", 12, 6], ["d", 8, 10], ["e", 0, 10]],
  lines: [["clip", "c", "d"], ["base", "a", "b"], ["left", "e", "a"], ["right", "b", "c"], ["top", "d", "e"]],
  constraints: [
    ["ax", "fixX", "a", "zero"], ["ay", "fixY", "a", "zero"], ["width", "dx", "a", "b", "width"],
    ["level", "horizontal", "a", "b"], ["side", "vertical", "b", "c"], ["rise", "dy", "b", "c", "rise"],
    ["dx", "dx", "d", "c", "cut"], ["dy", "dy", "c", "d", "cut"],
    ["back", "horizontal", "d", "e"], ["close", "vertical", "e", "a"],
  ],
};
const direction = ["rail", "foot", "tip"];
const path = sign => ({
  points: [["foot", 2, 1], ["tip", 2, 1 + sign * 10]], lines: [direction],
  constraints: [["x", "fixX", "foot", "x"], ["y", "fixY", "foot", "y"],
    ["normal", "vertical", "foot", "tip"], ["length", "dy", "foot", "tip", "travel"]],
});
const xy = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
const xz = z => [1, 0, 0, 8, 0, 0, -1, 12, 0, 1, 0, z];

async function solve(pins, role, sketch, parameters, refs, transform, step) {
  const data = new Blob([JSON.stringify(sketch)]);
  const solved = await solveSection(pins, data, parameters, null, step);
  const [source, solution, binding] = await sources(input, data, solved, refs, [], role);
  return [source, { ...solution, space: "local", transform }, binding];
}

function face(pins, role, scale) {
  const params = { zero: 0, width: 12 * scale, rise: 6 * scale, cut: 4 * scale };
  if (role !== "end") return solve(pins, role, section, params, outline, xy(5, 7, 3), "inlet");
  const lines = section.lines.map(([id, a, b]) => [`exit-${id}`, a, b]);
  return solve(pins, role, { ...section, lines }, params, outlet, xy(7, 9, 15), "outlet");
}
const rail = (pins, travel) => solve(pins, "path", path(Math.sign(travel)),
  { x: 2, y: 1, travel }, direction, xz(2), travel < 0 ? "down" : "up");

// Independent of the adapter: match complete vertex sets after serialization
// and check that each wall actually shares edges with both named caps.
function readWalls(k, solid, end, origins) {
  const start = section.points.map(([, x, y]) => [5 + x, 7 + y, 3]);
  const faces = k.getSubShapes(solid, "face").map(face => ({
    face, vertices: k.getSubShapes(face, "vertex").map(v => k.vertexPosition(v)),
  }));
  const unique = points => {
    const matches = faces.filter(({ vertices }) => vertices.length === points.length && points.every(([x, y, z]) =>
      vertices.some(v => Math.hypot(v.x - x, v.y - y, v.z - z) < 1e-6)));
    if (matches.length !== 1) throw new Error("Missing or ambiguous section boundary");
    return matches[0].face;
  };
  const caps = [unique(start), unique(end)];
  return origins.map((origin, i) => {
    const j = (i + 1) % outline.length;
    const wall = unique([start[i], start[j], end[i], end[j]]);
    if (!caps.every(cap => k.sharedEdges(wall, cap).length === 1)) throw new Error(`Disconnected ${origin}`);
    return origin;
  });
}

async function origins(inputs, ports) {
  if (!inputs.every((s, i) => s.id === ports[i].id && s.sha256 === ports[i].sha256)) throw new Error("Wrong solve receipt");
  const first = JSON.parse(await ports[2].data.text()), second = JSON.parse(await ports[5].data.text());
  const rail = inputs[3].id === "path/source";
  return inputs[0].references.map((item, i) => [
    `${first.sketchStep}/${item}`, `${second.sketchStep}/${inputs[3].references[rail ? 0 : i]}`,
  ]);
}

function recorder(k, bodies) {
  return async (name, response, travel, scale = 1) => {
    if (!response.result) throw new Error(`${name}: ${response.reason}`);
    const { result, ports } = response;
    const [body] = result.outputs;
    const bytes = new Uint8Array(await body.data.arrayBuffer());
    const shape = k.fromBREPBinary(bytes);
    const end = section.points.map(([, x, y]) =>
      [x * scale + (travel ? 5 : 7), y * scale + (travel ? 7 : 9), travel ? 3 + travel : 15]);
    const { inputs } = result.provenance.recipe;
    const walls = readWalls(k, shape, end, await origins(inputs, ports));
    const probes = travel ? [[10, 12, 8], [10, 12, -2], [10, 12, 15]] : [[10, 10, 9], [14, 10, 14], [16, 16, 9]];
    const sectionCheck = probes.map(([x, y, z]) => k.classifyPoint(shape, { x, y, z }, 1e-6));
    bodies[name] = { measurement: await inspect(k, body.data), binary: bytes.toBase64() };
    return {
      id: body.id, invocation: result.provenance.id, digest: body.sha256, walls, sectionCheck,
      selections: [inputs[0].references, inputs[3].references],
      bindings: inputs.filter(s => s.id.endsWith("/binding")).map(s => s.sha256),
    };
  };
}

async function retained(ports) {
  return (await Promise.all(ports.map(async p => p.sha256 === await digest(p.data)))).every(Boolean);
}

function operation(call, name, id, start) {
  return async (other, mode) => {
    const ports = [...start, ...other];
    const result = await call(name, {}, ports, [id], mode);
    return result.ok ? { result, ports } : result;
  };
}

async function sweeps(pins, call, record) {
  const start = await face(pins, "section", 1);
  const first = await rail(pins, 10), longer = await rail(pins, 14), negative = await rail(pins, -10);
  const sweep = operation(call, "sweep-profile", "duct", start);
  const initial = await sweep(first);
  const up = await record("path-up", initial, 10);
  const reversed = await sweep([{ ...first[0], references: ["rail", "tip", "foot"] }, ...first.slice(1)]);
  const offPlane = await sweep([first[0], { ...first[1], transform: xz(3) }, first[2]]);
  const stale = await sweep([longer[0], first[1], longer[2]]);
  const stopped = await sweep(longer, "cancel");
  const edited = await record("path-edit", await sweep(longer), 14);
  const down = await record("path-down", await sweep(negative), -10);
  const preserved = await retained([...start, ...first, ...longer, ...negative, ...initial.result.outputs]);
  return { up, edited, down, reversed, offPlane, stale, stopped, preserved };
}

async function lofts(pins, call, record) {
  const start = await face(pins, "start", 1);
  const first = await face(pins, "end", 0.5), larger = await face(pins, "end", 0.75);
  const loft = operation(call, "loft-profiles", "blend", start);
  const initial = await loft(first);
  const small = await record("blend-small", initial, 0, 0.5);
  const reorder = references => loft([{ ...first[0], references }, ...first.slice(1)]);
  const shifted = await reorder([...outlet.slice(1), outlet[0]]);
  const reversed = await reorder([...outlet].reverse());
  const substituted = await loft(start.map((s, i) => ({ ...s, id: first[i].id })));
  const budget = await loft(larger, "limit");
  const edited = await record("blend-edit", await loft(larger), 0, 0.75);
  const replay = await record("blend-replay", await loft(larger), 0, 0.75);
  const preserved = await retained([...start, ...first, ...larger, ...initial.result.outputs]);
  return { small, edited, replay, shifted, reversed, substituted, budget, preserved };
}

export async function paths(pins, sketchPins) {
  const wasm = await (await fetch("/dist/occt-wasm.wasm")).arrayBuffer();
  using k = await OcctKernel.init({ wasm });
  const call = precisionCaller({ bindAdapter, brepFormat, factory: occtAdapter, pins });
  const bodies = {}, record = recorder(k, bodies);
  return { bodies, sweeps: await sweeps(sketchPins, call, record), lofts: await lofts(sketchPins, call, record) };
}
