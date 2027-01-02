import { Evaluator, type Evaluated } from "@prism3d/cad";
import { decodeMesh, inspectMesh } from "@prism3d/cad/analysis";
import { discover, Generator } from "@prism3d/cad/generator";
import { evaluateOrganizer, expandOrganizer, organizerDescription, organizerJson } from "@prism3d/cad/organizer";
import { inspectRecess, measuredTool } from "./organizer-recess.ts";

export { inspectRecess };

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
  return { report };
}

export async function recessInputs() {
  const { build } = await fixture();
  const stocks = [];
  // Resize only the named width. Lip, magnet and wall cases remain enabled.
  for (const columns of [3, 2]) {
    const { output, recipe } = await build({ columns, lip: true, magnets: true });
    stocks.push({ ...await measured(output), sha256: output.sha256, columns: recipe.parameters["columns"] });
  }
  return { stocks, ...measuredTool() };
}
