import { clearance, deviation, inspectMesh, sectionMesh, type Mesh } from "@prism3d/cad/analysis";
import { Evaluator, type Recipe } from "@prism3d/cad";
import { validateManufacturing, type ManufacturingPlan } from "@prism3d/cad/manufacturing";
import { meshFormat } from "@prism3d/cad/manifold";

const patch: Mesh = {
  space: "design", units: "mm", errorMm: 0,
  points: [[0, 0, 0], [2, 0, 0], [0, 2, 0]], indices: [0, 1, 2],
};

async function manufacturing() {
  const bytes = new ArrayBuffer(104);
  const view = new DataView(bytes);
  view.setUint32(0, 4, true);
  view.setUint32(4, 4, true);
  [0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4].forEach((x, i) => view.setFloat32(8 + 4 * i, x, true));
  [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3].forEach((i, j) => view.setUint32(56 + 4 * j, i, true));
  const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
  const port = { id: "mount", representation: meshFormat };
  const recipe: Recipe = {
    operation: "fixture.mount", version: 1, protocol: 1, pins, inputs: [], parameters: {},
    toleranceMm: 0.01, outputs: [port],
  };
  const operations = [{ operation: recipe.operation, version: 1, inputs: [], outputs: [meshFormat] }];
  const limits = { maxInputBytes: 1, maxOutputBytes: 104, timeoutMs: 1000 };
  const client = new Evaluator({ pins, operations }, limits, async ({ id, recipeSha256 }) =>
    ({ id, recipeSha256, ok: true, outputs: [{ ...port, data: new Blob([bytes]) }] }));
  const recipeJson = JSON.stringify(recipe);
  const result = await client.evaluate(recipeJson, []);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    x => x.toString(16).padStart(2, "0")).join("");
  const plan: ManufacturingPlan = {
    mode: "joined", surfaceToleranceMm: 0.01,
    parts: [{ id: "mount", recipeJson, sha256, pose: [[0, 0, 0], [2, 0, 0], [0, 3, 0]], surfaceErrorMm: 0 }],
  };
  const refused = await validateManufacturing({ ...plan, surfaceToleranceMm: 0.001 }, [result]);
  const report = await validateManufacturing(plan, [result]);
  return { refused: !refused.ok && refused.reason, volume: report.ok && report.parts[0]!.volumeMm3 };
}

self.onmessage = async () => {
  const reference: Mesh = { ...patch, points: [[0, 0, 1], [2, 0, 1], [0, 2, 1]] };
  const report = inspectMesh(patch);
  const cut = sectionMesh(patch, { origin: [1, 0, 0], normal: [1, 0, 0] });
  self.postMessage({
    volume: report.volumeMm3, defects: report.defects.map(d => d.kind),
    segments: cut.segments, distance: clearance(patch, reference).distanceMm,
    samples: deviation(patch, reference).samples.map(s => s.distanceMm),
    manufacturing: await manufacturing(),
  });
};
