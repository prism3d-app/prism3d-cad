import { solveSection, sources } from "./profile.mjs";
import { digest } from "./precision.js";

const axis = ["spindle", "south", "north"];
const outline = ["front", "right", "back", "left"];
const stale = { ok: false, reason: "stale" };

function sketch(hole, turn) {
  const section = {
    points: [["a", 4, 4], ["b", 16, 4], ["c", 16, 12], ["d", 4, 12]],
    lines: [["right", "b", "c"], ["left", "d", "a"], ["front", "a", "b"], ["back", "c", "d"]],
    constraints: [
      ["x", "fixX", "a", "inset"], ["y", "fixY", "a", "inset"],
      ["span", "dx", "a", "b", "width"], ["base", "horizontal", "a", "b"],
      ["rise", "dy", "b", "c", "height"], ["side", "vertical", "b", "c"],
      ["top", "horizontal", "c", "d"], ["close", "vertical", "d", "a"],
    ],
  };
  if (hole) {
    section.points.push(["center", 10, 8]);
    section.rounds = [["hole", "center", 2]];
    section.constraints.push(["cx", "fixX", "center", "offset"], ["cy", "fixY", "center", "height"],
      ["bore", "radius", "hole", "radius"]);
  }
  if (turn) {
    section.points.push(["south", 1, 4], ["north", 1, 12]);
    section.lines.unshift(axis);
    section.constraints.push(["ax", "fixX", "south", "axisX"], ["ay", "fixY", "south", "inset"],
      ["direction", "vertical", "south", "north"], ["extent", "dy", "south", "north", "height"]);
  }
  return new Blob([JSON.stringify(section)]);
}

async function section(pins, input, { width = 12, hole = true, axisX } = {}) {
  const turn = axisX !== undefined;
  const data = sketch(hole, turn);
  const parameters = { inset: 4, height: 8, width };
  if (turn) parameters.axisX = axisX;
  if (hole) Object.assign(parameters, { offset: 10, radius: 2 });
  const solved = await solveSection(pins, data, parameters, hole ? "hole" : null);
  const selection = hole ? [...outline, "hole"] : outline;
  return sources(input, data, solved, selection, turn ? axis : []);
}

// Bind a whole revision, including the blank and the selected solve. The
// evaluator cannot determine whether an otherwise coherent edit is current.
function host(call) {
  let current;
  return {
    select(revision) { current = revision; },
    async evaluate(revision, params, mode) {
      if (revision !== current) return stale;
      const { stock, ports } = revision;
      const result = stock
        ? await call("cut-profile", params, [stock, ...ports], [stock.id], mode)
        : await call("revolve-profile", params, ports, ["hub"], mode);
      return revision === current ? result : stale;
    },
    run(revision, params, mode) {
      this.select(revision);
      return this.evaluate(revision, params, mode);
    },
  };
}

async function retained(items) {
  const checks = await Promise.all(items.map(async item => item.sha256 === await digest(item.data)));
  return checks.every(Boolean);
}

async function read(k, record, name, result, id, points) {
  if (!result.ok) throw new Error(`${name}: ${result.reason}`);
  const [body] = result.outputs;
  if (body.id !== id) throw new Error(`${name}: output identity`);
  await record(name, body.data);
  const shape = k.fromBREPBinary(new Uint8Array(await body.data.arrayBuffer()));
  const { inputs } = result.provenance.recipe;
  return {
    id, invocation: result.provenance.id, digest: body.sha256,
    inputs: inputs.map(({ id, sha256, references }) => ({ id, sha256, references })),
    section: points.map(([x, y, z]) => k.classifyPoint(shape, { x, y, z }, 1e-6)),
  };
}

async function cutCases(k, pins, call, input, record) {
  const session = host(call);
  const bottom = data => input("blank", data, ["stock/bottom"]);
  const blank = height => bottom(new Blob([k.toBREPBinary(k.makeBox(24, 16, height))]));
  const stock = await blank(8);
  const ports = await section(pins, input);
  const blind = { distanceMm: 3 }, through = { through: 1 };
  const start = { stock, ports };
  const first = await session.run(start, blind);
  const probes = [[5, 8, 1], [10, 8, 1], [5, 8, 4], [18, 8, 1]];
  const island = await read(k, record, "island", first, "blank", probes);
  const missing = await session.run({ stock: { ...stock, references: ["lost"] }, ports }, blind);
  const ambiguous = await session.run({ stock: await bottom(first.outputs[0].data), ports }, blind);
  const split = await session.run(start, through);
  const changed = await section(pins, input, { width: 16 });
  const edit = await session.run({ stock, ports: changed }, blind);
  const wider = await read(k, record, "island-edit", edit, "blank", probes);
  const plain = await section(pins, input, { hole: false });
  const thin = { stock, ports: plain };
  const window = await read(k, record, "window", await session.run(thin, through), "blank", [[5, 8, 7], [17, 8, 7]]);
  const thick = { stock: await blank(12), ports: plain };
  const mismatch = await session.run({ stock: { ...stock, data: thick.stock.data }, ports: plain }, through);
  const pending = session.run(thin, through);
  session.select(thick);
  const staleStock = await pending;
  const cancelled = await session.evaluate(thick, through, "cancel");
  const deeper = await read(k, record, "window-edit", await session.evaluate(thick, through), "blank", [[5, 8, 11], [17, 8, 11]]);
  return {
    island, wider, window, deeper, missing, ambiguous, split, mismatch, staleStock, cancelled,
    preserved: await retained([stock, thick.stock, ...ports, ...changed, ...plain, ...first.outputs]),
  };
}

async function turnCases(k, pins, call, input, record) {
  const session = host(call);
  const ports = await section(pins, input, { axisX: 1 });
  const start = { ports };
  const quarter = { angleDeg: 90 };
  const probes = [[5, 8, -3], [5, 8, 3], [6.4, 8, -7.2], [17, 8, -3]];
  const first = await session.run(start, quarter);
  const part = await read(k, record, "quarter", first, "hub", probes);
  const reversed = { ...ports[2], references: ["spindle", "north", "south"] };
  const backwards = await session.run({ ports: [...ports.slice(0, 2), reversed] }, quarter);
  const tangent = await session.run({ ports: await section(pins, input, { axisX: 4 }) }, quarter);
  const edited = { ports: await section(pins, input, { axisX: 1, width: 16 }) };
  const refused = await session.run(edited, quarter, "limit");
  const staleSolve = await session.evaluate(start, quarter);
  const wider = await read(k, record, "quarter-edit", await session.evaluate(edited, quarter), "hub", probes);
  const sweep = angleDeg => session.evaluate(edited, { angleDeg });
  const near = await read(k, record, "almost", await sweep(359.99), "hub", [[6, 8, 0.0004]]);
  const full = await read(k, record, "full", await sweep(360), "hub", [[6, 8, 0.0004]]);
  const replay = await read(k, record, "replay", await sweep(360), "hub", probes);
  return {
    part, wider, near, full, replay, backwards, tangent, refused, staleSolve,
    preserved: await retained([...ports, ...edited.ports, ...first.outputs]),
  };
}

export async function sectionCases(...args) {
  return { cuts: await cutCases(...args), turns: await turnCases(...args) };
}
