import { expect, test } from "bun:test";
import { Evaluator, type Recipe } from "@prism3d/cad";
import { decodeMesh, distanceToMesh, inspectMesh, sectionMesh, type Mesh } from "@prism3d/cad/analysis";
import { discover, Generator, type Values } from "@prism3d/cad/generator";
import { evaluateOrganizer, expandOrganizer, organizerDescription, organizerJson } from "@prism3d/cad/organizer";

const pins = { engine: "1".repeat(64), adapter: "2".repeat(64), extension: "3".repeat(64) };
const provider = organizerDescription(pins);
const limits = { maxSteps: 1, maxInputBytes: 1, maxOutputBytes: 20000, maxRetainedBytes: 20000, timeoutMs: 1000 };

async function fixture() {
  const info = await discover(organizerJson);
  if (!info.ok) throw Error(info.reason);
  const { command, version, parameters } = info.declaration;
  const defaults = Object.fromEntries(parameters.map(p => [p.id, p.default]));
  const pin = { command, version, declarationSha256: info.declarationSha256,
    packageSha256: "4".repeat(64), buildSha256: "5".repeat(64) };
  const generator = new Generator(() => ({ pin, provider }), limits, expandOrganizer);
  const client = new Evaluator(provider, limits, evaluateOrganizer);
  const preview = (edits: Values) => generator.preview(organizerJson, { ...defaults, ...edits });
  async function bin(edits: Values) {
    const result = await preview(edits);
    if (!result.ok) throw Error(result.reason);
    const recipe = result.recipes.find(r => r.outputs.some(output => output.id === "bin"));
    if (!recipe) throw Error("Missing recipe");
    const built = await client.rebuild("bin", JSON.stringify(recipe), []);
    if (!built.ok) throw Error(built.reason);
    const output = built.outputs.find(item => item.id === "bin");
    if (!output) throw Error("Missing bin");
    const mesh = decodeMesh(new Uint8Array(await output.data.arrayBuffer()), 0);
    return { recipe, output, mesh, provenance: built.provenance };
  }
  return { bin, preview, client };
}

// Across the first cell centre, intersect an actual horizontal section with a line.
function crossings(mesh: Mesh, z: number, axis: 0 | 1) {
  const section = sectionMesh(mesh, { origin: [0, 0, z], normal: [0, 0, 1] });
  expect(section.complete).toBe(true);
  const other = axis === 0 ? 1 : 0;
  const hits: number[] = [];
  for (const { start, end } of section.segments) {
    if ((start[other] > 0.125) === (end[other] > 0.125)) continue;
    const t = (0.125 - start[other]) / (end[other] - start[other]);
    hits.push(start[axis] + (end[axis] - start[axis]) * t);
  }
  return hits.sort((a, b) => a - b).map(x => Math.round(x * 1000) / 1000);
}

test("default 3 × 2 bin: independent pitch, ramps, neck, clearance, opening and height", async () => {
  const { bin } = await fixture();
  const { mesh } = await bin({});
  expect(inspectMesh(mesh).defects).toEqual([]);
  expect(crossings(mesh, 0.4, 0)).toEqual([-17.95, 17.95, 24.05, 59.95, 66.05, 101.95]);
  expect(crossings(mesh, 1, 1)).toEqual([-18.35, 18.35, 23.65, 60.35]);
  expect(crossings(mesh, 4, 0)).toEqual([-19.75, 19.75, 22.25, 61.75, 64.25, 103.75]);
  expect(crossings(mesh, 6, 0)).toEqual([-20.75, 104.75]);
  expect(crossings(mesh, 14, 0)).toEqual([-20.75, -17.75, 101.75, 104.75]);
  expect(crossings(mesh, 14, 1)).toEqual([-20.75, -17.75, 59.75, 62.75]);
  expect(Math.max(...mesh.points.map(p => p[2]))).toBe(28);
  expect(distanceToMesh([0, 0, 9], mesh).distanceMm).toBeCloseTo(2);
});

test("optional retaining lip, divider walls and blind sockets really change the surface", async () => {
  const { bin } = await fixture();
  const { mesh } = await bin({ dividers: true, lip: true, magnets: true, wallMm: 4 });
  expect(inspectMesh(mesh).defects).toEqual([]);
  expect(crossings(mesh, 16, 0)).toEqual([-20.75, -16.75, 19, 23, 61, 65, 100.75, 104.75]);
  expect(crossings(mesh, 28.5, 0)).toEqual([-20.75, -16.25, 18.5, 23.5, 60.5, 65.5, 100.25, 104.75]);
  for (const x of [-13, 97]) for (const y of [-13, 55]) {
    expect(distanceToMesh([x, y, 0], mesh).distanceMm).toBeCloseTo(2.3, 5);
    // The roof is closer to the axis than the sides, so probe close to the insert's edge.
    expect(distanceToMesh([x + 3, y, 1], mesh).distanceMm).toBeCloseTo(0.25 * Math.cos(Math.PI / 12), 5);
  }
  expect(distanceToMesh([13, 13, 0], mesh).distanceMm).toBe(0);
});

test("reject impossible edits and recover at the smallest grid", async () => {
  const { bin, preview } = await fixture();
  expect(await preview({ columns: 1, dividers: true })).toEqual({
    ok: false, reason: "invalid-combination", fields: ["columns", "dividers"],
  });
  for (const field of ["rows", "columns"]) {
    expect(await preview({ [field]: 1, lip: true, wallMm: 4 })).toEqual({
      ok: false, reason: "invalid-combination", fields: [field, "wallMm", "lip"],
    });
  }
  const { mesh } = await bin({ columns: 1, rows: 1, heightUnits: 2, wallMm: 2.5, lip: true, magnets: true });
  expect(inspectMesh(mesh).defects).toEqual([]);
  expect(crossings(mesh, 10, 1)).toEqual([-20.75, -18.25, 18.25, 20.75]);
});

test("a named recess operand follows a dimension edit, not a failed or missing-version rebuild", async () => {
  const { bin, client } = await fixture();
  const first = await bin({});
  const changed = await bin({ columns: 2, heightUnits: 5 });
  const operand = ({ output }: typeof first) => ({
    id: output.id, sha256: output.sha256, representation: output.representation, bytes: output.bytes,
    space: output.space, units: output.units, references: [],
  });
  const original = operand(first), replacement = operand(changed);
  expect(replacement.id).toBe(original.id);
  expect(replacement.sha256).not.toBe(original.sha256);
  expect(crossings(changed.mesh, 31, 0)).toEqual([-20.75, -17.75, 59.75, 62.75]);
  const { recipe } = changed;
  const retry = (edit: Partial<Recipe>) => client.rebuild("bin", JSON.stringify({ ...recipe, ...edit }), []);
  expect(await retry({ version: 2 })).toEqual({ ok: false, reason: "unsupported" });
  for (const edits of [{ columns: 20 }, { magnets: 2 }, { dividers: 1, columns: 1 }, { unexpected: 1 }]) {
    expect(await retry({ parameters: { ...recipe.parameters, ...edits } })).toEqual({ ok: false, reason: "unsupported" });
  }
  expect(await retry({ outputs: [{ ...recipe.outputs[0]!, id: "renamed" }] })).toEqual({ ok: false, reason: "unsupported" });
  const restored = await bin({ columns: 2, heightUnits: 5 });
  expect(restored.provenance.reusedFrom).toBe(changed.provenance.id);
  expect(operand(restored)).toEqual(replacement);
  expect(operand(first)).toEqual(original);
});
