// Bundled in a temporary consumer directory with only the packed public entry points.
import { placePointMm, type Description, type Recipe } from "@prism3d/cad";
import { bindAdapter, type Adapter } from "@prism3d/cad/adapter";
import { discover, Generator, type Declaration } from "@prism3d/cad/generator";
import { centredOpeningMm } from "@prism3d/cad/qualification";

const point = "fixture.xyz-json";
const description: Description = {
  pins: { engine: "a".repeat(64), adapter: "b".repeat(64), extension: "c".repeat(64) },
  operations: [{ operation: "fixture.place", version: 1, inputs: [point], outputs: [point] }],
};

async function exercise() {
  const limits = { maxInputBytes: 128, maxOutputBytes: 128, maxWorkingBytes: 1024, maxRetainedBytes: 128, timeoutMs: 1000 };
  const grant = new AbortController();
  let calls = 0;
  let disposed = 0;
  const adapter: Adapter = {
    description,
    requirements: recipe => Object.keys(recipe.parameters).length === 0
      ? { errorMm: 0.001, workingBytes: 512, outputBytes: 128 } : null,
    open: () => ({
      async run({ id, recipeSha256, recipe, sources }) {
        calls++;
        const xyz = JSON.parse(await sources[0]!.text());
        const world = placePointMm(recipe.inputs[0]!, xyz);
        const data = new Blob([JSON.stringify(world)]);
        return { id, recipeSha256, ok: true, outputs: [{ ...recipe.outputs[0]!, data }] };
      },
      dispose() { disposed++; },
    }),
  };
  const client = bindAdapter(adapter, limits, grant.signal);
  const { pins, operations } = client.describe();
  const input = new Blob(["[1,2,3]"]);
  const recipe: Recipe = {
    protocol: 1, operation: "fixture.place", version: 1, pins, parameters: {}, toleranceMm: 0.01,
    inputs: [{
      id: "step-1/foot", representation: point, references: ["datum/axis"],
      bytes: input.size, sha256: "a615eeaee21de5179de080de8c3052c8da901138406ba71c38c032845f7d54f4",
      space: "local", units: "cm", transform: [0, -1, 0, 12, 1, 0, 0, 8, 0, 0, 1, 1],
    }],
    outputs: [{ id: "mount", representation: point }],
  };
  const refused = await client.evaluate(JSON.stringify({ ...recipe, version: 2 }), [input]);
  const text = JSON.stringify(recipe);
  const result = await client.rebuild("step-1", text, [input]);
  if (!result.ok) throw new Error(result.reason);
  const output = result.outputs.find(port => port.id === "mount");
  if (!output) throw new Error("Missing mount");
  const second = await client.rebuild("step-1", text, [input]);
  const reused = second.ok && second.provenance.reusedFrom === result.provenance.id;
  const retained = client.retainedBytes;
  grant.abort();
  const withdrawn = await client.rebuild("step-1", text, [input]);
  return {
    capability: operations[0]!.operation, refused: !refused.ok && refused.reason, calls, disposed,
    reused, retained, afterWithdrawal: client.retainedBytes,
    withdrawn: !withdrawn.ok && withdrawn.reason,
    id: output.id, xyz: await output.data.text(), digest: output.sha256, original: await input.text(),
  };
}

async function generate() {
  const command = "fixture.shelf";
  const version = 1;
  const operation = "fixture.board";
  const json = JSON.stringify({
    protocol: 1, command, version,
    parameters: [
      { id: "width", kind: "length", min: 1, max: 100, default: 40 },
      { id: "wall", kind: "length", min: 1, max: 10, default: 2 },
    ],
    dependencies: [{ operation, version, inputs: [], output: { id: "shelf", representation: "board" }, toleranceMm: 0.01 }],
    expansion: "executor",
  } satisfies Declaration);
  const found = await discover(json);
  if (!found.ok) throw Error(found.reason);
  const pin = { command, version, declarationSha256: found.declarationSha256,
    packageSha256: "d".repeat(64), buildSha256: "e".repeat(64) };
  const provider = { pins: description.pins, operations: [{ operation, version, inputs: [], outputs: ["board"] }] };
  const limits = { maxSteps: 1, maxOutputBytes: 1024, timeoutMs: 1000 };
  const client = new Generator(() => ({ pin, provider }), limits, async ({ id, requestSha256, values }) => {
    const spanMm = Number(values["width"]) - 2 * Number(values["wall"]);
    const result = spanMm > 0 ? [{ outputId: "shelf", parameters: { spanMm } }] : { invalidCombination: ["width", "wall"] };
    return { id, requestSha256, json: JSON.stringify(result) };
  });
  const refused = await client.preview(json, { width: 4, wall: 2 });
  const edit = await client.preview(json, { width: 52, wall: 2 });
  if (!edit.ok) throw Error(edit.reason);
  const shelf = edit.recipes.find(recipe => recipe.outputs.some(port => port.id === "shelf"));
  if (!shelf) throw Error("Missing shelf");
  const { spanMm } = shelf.parameters;
  return { refused, spanMm };
}

self.onmessage = async ({ data }: MessageEvent<number | "evaluate" | "generate">) => {
  try {
    if (data === "generate") return self.postMessage(await generate());
    self.postMessage(data === "evaluate" ? await exercise() : centredOpeningMm(6.2, data));
  } catch (error) {
    self.postMessage(error instanceof RangeError ? "invalid" : { error: String(error) });
  }
};
