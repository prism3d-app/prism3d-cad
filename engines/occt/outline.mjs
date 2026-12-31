import { prismOutlineFormat } from "./occt.js";
import { digest } from "./precision.js";

// Original block O and asymmetric angle mark, not font or SVG payloads.
const glyph = [
  { id: "letter/O", points: [[0, 0], [10, 0], [10, 12], [0, 12]] },
  { id: "letter/counter", points: [[2, 2], [2, 10], [8, 10], [8, 2]] },
];
const art = [{ id: "mark/angle", points: [[0, 0], [8, 0], [8, 3], [3, 3], [3, 7], [0, 7]] }];

async function ports({ stock, ports, pick }, input, contours) {
  const { extrudeJson, recipeSha256, bodySha256, producer, sketchStep } = pick;
  const witness = new Blob([JSON.stringify({ extrudeJson, recipeSha256, bodySha256, producer, sketchStep, contours })]);
  return [
    await input(stock.id, stock.data, [`${producer}/end`]), ...ports,
    await input("feature/outline", witness, contours.map(c => c.id), prismOutlineFormat),
  ];
}

async function read(k, result, name, probes, record) {
  if (!result.ok) throw Error(`${name}: ${result.reason}`);
  const [target] = result.outputs;
  await record(name, target.data);
  const solid = k.fromBREPBinary(new Uint8Array(await target.data.arrayBuffer()));
  return {
    id: target.id, digest: target.sha256, recipe: result.provenance.recipeSha256,
    section: probes.map(([x, y, z]) => k.classifyPoint(solid, { x, y, z }, 1e-6)),
  };
}

export async function outlineCases(k, initial, call, input, record) {
  const letter = await ports(initial, input, glyph), mark = await ports(initial, input, art);
  const settings = { offsetXMm: 10, offsetYMm: 8, depthMm: 2, minWidthMm: 0.8 };
  const raise = (edit = {}, mode = "run") =>
    call("raise-outline", { ...settings, ...edit }, letter, [initial.stock.id], mode);
  const engrave = (inputs, depthMm) =>
    call("engrave-outline", { ...settings, depthMm }, inputs, [initial.stock.id]);
  const first = await raise();
  const raised = await read(k, first, "letter", [[11, 10, 9], [15, 13, 9], [9, 10, 9], [11, 10, 10.1]], record);
  const moved = await read(k, await raise({ offsetXMm: 22, depthMm: 1 }), "letter-edit",
    [[11, 10, 8.5], [23, 10, 8.5], [27, 13, 8.5], [23, 10, 9.1]], record);
  const recessed = await read(k, await engrave(letter, 1.5), "letter-recess",
    [[11, 10, 7], [15, 13, 7], [11, 10, 6.4], [11, 10, 6.6]], record);
  const angle = await read(k, await engrave(mark, 1), "angle-recess",
    [[17, 9, 7.5], [11, 14, 7.5], [16, 14, 7.5], [11, 14, 6.9]], record);
  const thin = await raise({ minWidthMm: 2 });
  const outside = await raise({ offsetXMm: 0 });
  const through = await engrave(mark, 8);
  const stale = await engrave([...mark.slice(0, 4), { ...mark[4], data: letter[4].data }], 1);
  const budget = await raise({}, "limit"), stopped = await raise({}, "cancel");
  const retry = await raise();
  const unchanged = await Promise.all([...letter, ...mark, ...first.outputs].map(async s => await digest(s.data) === s.sha256));
  return {
    raised, moved, recessed, angle, thin, outside, through, stale, budget, stopped,
    preserved: unchanged.every(Boolean),
    replay: retry.ok && retry.outputs[0].sha256 === raised.digest && retry.provenance.recipeSha256 === raised.recipe,
  };
}
