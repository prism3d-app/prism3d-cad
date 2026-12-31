import { prismReceiptFormat, prismSelectionFormat } from "./occt.js";
import { digest } from "./precision.js";

export async function prismInputs(input, { pick, ports, stock }, cap, draft = false) {
  const { extrudeJson, recipeSha256, bodySha256, producer, sketchStep } = pick;
  const receipt = { extrudeJson, recipeSha256, bodySha256, producer, sketchStep };
  const blob = new Blob([JSON.stringify(draft ? pick : receipt)]);
  const witness = draft ? await input("feature/selection", blob, [], prismSelectionFormat)
    : await input("feature/prism", blob, [], prismReceiptFormat);
  const references = [`${producer}/${cap}`];
  if (draft) references.unshift(`${producer}/side/${pick.item}`);
  return [await input(stock.id, stock.data, references), ...ports, witness];
}

async function inspect(k, result, name, record) {
  if (!result.ok) throw Error(`${name}: ${result.reason}`);
  const [part] = result.outputs;
  await record(name, part.data);
  const shape = k.fromBREPBinary(new Uint8Array(await part.data.arrayBuffer()));
  const vertices = k.getSubShapes(shape, "vertex").map(v => k.vertexPosition(v));
  const at = z => vertices.filter(p => Math.abs(p.z - z) < 1e-6);
  const front = z => Math.min(...at(z).map(p => p.y));
  return {
    id: part.id, sha256: part.sha256, recipe: result.provenance.recipeSha256,
    front: [front(0), front(8)],
    axis: [1, 4, 7].map(z => k.classifyPoint(shape, { x: 15, y: 14, z }, 1e-6)),
    vertices,
  };
}

// The outside cut corner lies on x+y=66. Measure perpendicular offsets
// from all five supports and distance to the opposite closed cap.
function wallDepths(vertices, cap) {
  const floor = vertices.filter(p => p.z > 1e-6 && p.z < 8 - 1e-6);
  if (floor.length !== 5) throw Error("Expected an interior pentagonal floor");
  const distances = floor.map(({ x, y, z }) => [
    x - 4, 44 - x, y - 4, 28 - y, (66 - x - y) / Math.SQRT2, cap === "start" ? 8 - z : z,
  ]);
  return distances[0].map((_, i) => Math.min(...distances.map(row => row[i])));
}

export async function wallCases(k, initial, call, input, record) {
  const id = initial.stock.id;
  const results = {};
  for (const cap of ["start", "end"]) {
    const opening = await prismInputs(input, initial, cap);
    const wall = await prismInputs(input, initial, cap, true);
    const shell = (wallMm, mode) => call("shell-profile", { wallMm }, opening, [id], mode);
    const draft = angleDeg => call("draft-profile", { angleDeg }, wall, [id]);
    const thickness = cap === "start" ? 1.5 : 2;
    const opened = await inspect(k, await shell(thickness), `open-${cap}`, record);
    const depths = wallDepths(opened.vertices, cap);
    const inside = await inspect(k, await draft(5), `in-${cap}`, record);
    const outside = await inspect(k, await draft(-5), `out-${cap}`, record);
    const budget = await shell(thickness, "limit"), stopped = await shell(thickness, "cancel");
    const retry = await shell(thickness);
    const collapsed = await shell(8);
    results[cap] = {
      opened, depths, inside, outside, budget, stopped, collapsed,
      replay: retry.ok && retry.outputs[0].sha256 === opened.sha256,
      preserved: await digest(initial.stock.data) === initial.stock.sha256,
    };
  }
  return results;
}
