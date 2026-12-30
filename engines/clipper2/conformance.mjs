import { expect, test } from "bun:test";
import { runClipper2, meshFormat } from "@prism3d/cad/clipper2";
import { checked, digest, references } from "./verify.mjs";
import { inspect } from "./compare.mjs";
import { box, prism } from "../manifold/cases.mjs";

const wasm = new Blob([checked("prisms.wasm")]);
const pins = { engine: digest("prisms.wasm"), adapter: "a".repeat(64), extension: "b".repeat(64) };

function run({ operation, part, tool, local }) {
  const sources = [new Blob([part]), new Blob([local?.bytes ?? tool])];
  const inputs = sources.map((data, index) => ({
    id: `body${index}`, space: "design", units: "mm", ...(index && local?.placement),
    representation: meshFormat, references: [], bytes: data.size,
  }));
  const recipe = {
    operation: `mesh.${operation}`, version: 1, protocol: 1, pins, inputs, parameters: {}, toleranceMm: 0.001,
    outputs: [{ id: "part", representation: meshFormat }],
  };
  return runClipper2({ id: "job", recipeSha256: "1".repeat(64), sources, recipe }, wasm);
}

test("the pinned bridge agrees with native shapes and refuses every negative case", async () => {
  for (const { test, native } of references()) {
    const reply = await run(test);
    if (test.reason) expect(reply.reason).toBe(test.reason);
    else {
      expect(reply.ok).toBe(true);
      const mesh = new Uint8Array(await reply.outputs[0].data.arrayBuffer());
      expect(inspect(mesh, test).boundary).toEqual(inspect(native, test).boundary);
    }
  }
});

test("refuse a valid tapered frustum rather than silently taking its bounding prism", async () => {
  const part = box(0, 0, 0, 4, 4, 4);
  part.writeFloatLE(1, 8 + 12 * 4);
  const result = await run({ part, tool: box(1, 1, -1, 2, 2, 6), operation: "difference" });
  expect(result.reason).toBe("unsupported");
});

test("a six-vertex triangular prism is the smallest supported shape", async () => {
  const part = prism([[0, 0], [4, 0], [0, 4]], 0, 2);
  const result = await run({ part, tool: box(-1, -1, -1, 6, 6, 4), operation: "intersection" });
  expect(result.ok).toBe(true);
});
