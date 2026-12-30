import { Evaluator, type Evaluated } from "@prism3d/cad";
import { decodeMesh, inspectMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import { discover, Generator } from "@prism3d/cad/generator";
import { evaluateOrganizer, expandOrganizer, organizerDescription, organizerJson } from "@prism3d/cad/organizer";
import { reconstructHandle } from "@prism3d/cad/scan";

const pins = { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) };
const limits = { maxSteps: 1, maxInputBytes: 1, maxOutputBytes: 20000, maxRetainedBytes: 20000, timeoutMs: 2000 };

async function measured(output: Evaluated) {
  const bytes = new Uint8Array(await output.data.arrayBuffer());
  const mesh = decodeMesh(bytes, 0);
  const { volumeMm3 } = inspectMesh(mesh);
  if (!volumeMm3) throw Error("Invalid organizer shell");
  const size = [0, 1, 2].map(axis => {
    const coordinates = mesh.points.map(point => point[axis]!);
    return Math.max(...coordinates) - Math.min(...coordinates);
  });
  return { id: output.id, bytes, size, volumeMm3 };
}

function packTool({ points, indices }: Mesh) {
  const buffer = new ArrayBuffer(8 + 4 * (points.length * 3 + indices.length));
  const view = new DataView(buffer);
  view.setUint32(0, points.length, true);
  view.setUint32(4, indices.length / 3, true);
  points.flat().forEach((v, i) => view.setFloat32(8 + i * 4, v, true));
  indices.forEach((v, i) => view.setUint32(8 + points.length * 12 + i * 4, v, true));
  return new Uint8Array(buffer);
}

// Synthetic observed tool end. Seat the bottom 1.5 mm in the first cell's floor.
function tool() {
  const data = [0, 2, 4].flatMap(z => Array.from({ length: 8 }, (_, i): Point =>
    [5 * Math.cos(i * Math.PI / 4), 5 * Math.sin(i * Math.PI / 4), z]));
  const result = reconstructHandle({
    lengthMm: 4, calibrationMm: 5, rings: 3, sectors: 8, toleranceMm: 0.01,
    minimumRadiusMm: 2, maxSamples: 24, maxFaces: 48, fill: [], capEnds: true,
  }, [{ id: "grip", units: "mm", scale: 1, anchors: [[0, 0, 0], [0, 0, 4], [5, 0, 0]], data }]);
  if (!result.ok) throw Error(result.reason);
  return packTool({ ...result.mesh, points: result.mesh.points.map(([x, y, z]) => [x, y, z + 5.5]) });
}

async function fixture() {
  const found = await discover(organizerJson);
  if (!found.ok) throw Error(found.reason);
  const { command, version, parameters } = found.declaration;
  const pin = { command, version, declarationSha256: found.declarationSha256,
    packageSha256: "d".repeat(64), buildSha256: "e".repeat(64) };
  const provider = organizerDescription(pins);
  const generator = new Generator(() => ({ pin, provider }), limits, expandOrganizer);
  const defaults = Object.fromEntries(parameters.map(p => [p.id, p.default]));
  const client = new Evaluator(provider, limits, evaluateOrganizer);
  const preview = (values = {}) => generator.preview(organizerJson, { ...defaults, ...values });
  async function build(values = {}) {
    const result = await preview(values);
    if (!result.ok) throw Error(result.reason);
    const recipe = result.recipes.find(r => r.outputs.some(port => port.id === "bin"));
    if (!recipe) throw Error("Missing bin operation");
    const built = await client.rebuild("bin", JSON.stringify(recipe), []);
    if (!built.ok) throw Error(built.reason);
    const output = built.outputs.find(port => port.id === "bin");
    if (!output) throw Error("Missing named output");
    return { output, recipe, provenance: built.provenance };
  }
  return { client, preview, build };
}

export async function organize() {
  const { build, preview, client } = await fixture();
  const first = await build();
  const invalid = await preview({ columns: 1, dividers: true });
  const edits = { columns: 2, heightUnits: 5 };
  const second = await build(edits);
  const { recipe } = second;
  const version = await client.rebuild("bin", JSON.stringify({ ...recipe, version: 2 }), []);
  const parameters = { ...recipe.parameters, wallMm: 0 };
  const failed = await client.rebuild("bin", JSON.stringify({ ...recipe, parameters }), []);
  const retry = await build(edits);
  const original = await measured(first.output), edited = await measured(retry.output);
  const report = {
    invalid: !invalid.ok && invalid.reason, version: !version.ok && version.reason, failed: !failed.ok && failed.reason,
    recovered: retry.provenance.reusedFrom === second.provenance.id, changed: first.output.sha256 !== retry.output.sha256,
    original: original.size, edited: edited.size, output: edited.id,
  };
  return { report, stocks: [original, edited], tool: tool() };
}
