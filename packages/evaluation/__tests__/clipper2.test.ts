import { expect, test } from "bun:test";
import { bindAdapter } from "@prism3d/cad/adapter";
import { clipper2Adapter, meshFormat, runClipper2, type BooleanRequest } from "@prism3d/cad/clipper2";
import type { Source } from "@prism3d/cad";

const pins = { engine: "1".repeat(64), adapter: "2".repeat(64), extension: "3".repeat(64) };
const stock: Source = {
  id: "stock", representation: meshFormat, references: [], sha256: "4".repeat(64), bytes: 104,
  space: "design", units: "mm",
};
const tool: Source = {
  ...stock, id: "cutter", space: "local", units: "cm", transform: [0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
};
const request: BooleanRequest = {
  id: "job", recipeSha256: "5".repeat(64), sources: [],
  recipe: {
    protocol: 1, pins, version: 1, operation: "mesh.difference", parameters: {}, toleranceMm: 0.001,
    inputs: [stock, tool], outputs: [{ id: "part", representation: meshFormat }],
  },
};

test("negotiate whole prism pairs, not tilted frames, arbitrary rotations or grid drift", async () => {
  const adapter = clipper2Adapter(pins, () => { throw new Error("unexpected worker"); });
  const limits = { maxInputBytes: 131072, maxOutputBytes: 262144, maxWorkingBytes: 33554432, timeoutMs: 5000 };
  const client = bindAdapter(adapter, limits, new AbortController().signal);
  expect(client.describe().operations.map(o => o.operation)).toEqual(["mesh.union", "mesh.difference", "mesh.intersection"]);
  expect(adapter.requirements(request.recipe)).toEqual({ errorMm: 0.001, workingBytes: 33554432, outputBytes: 262144 });
  const c = Math.SQRT1_2;
  for (const transform of [
    [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0],
    [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0],
    [1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0],
    [1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    [c, -c, 0, 0, c, c, 0, 0, 0, 0, 1, 0],
    [1, 0, 0, 0.01, 0, 1, 0, 0, 0, 0, 1, 0],
  ] as const) {
    const recipe = { ...request.recipe, inputs: [stock, { ...tool, transform }] };
    expect(adapter.requirements(recipe)).toBeNull();
    expect(await client.evaluate(JSON.stringify(recipe), [])).toEqual({ ok: false, reason: "unsupported" });
    expect(await runClipper2({ ...request, recipe }, new Blob())).toMatchObject({ ok: false, reason: "unsupported" });
  }
});

test("reject excessive, damaged, uncertain placement and unverified inputs before compilation", async () => {
  const tetra = new Blob([
    new Uint32Array([4, 4]), new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0, 4]),
    new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
  ]);
  const call = (cutter: Blob) => runClipper2({ ...request, sources: [tetra, cutter] }, new Blob());
  expect(await call(tetra)).toMatchObject({ ok: false, reason: "unavailable" });
  const over = new Blob([new Uint32Array([130, 4]), new Uint8Array(134 * 12)]);
  expect(await call(over)).toMatchObject({ ok: false, reason: "limit" });
  const broken = new Blob([new Uint32Array([4, 4]), new Uint8Array(96)]);
  expect(await call(broken)).toMatchObject({ ok: false, reason: "invalid-mesh" });
  const open = new Blob([tetra.slice(0, -12), tetra.slice(-24, -12)]);
  expect(await call(open)).toMatchObject({ ok: false, reason: "invalid-mesh" });
  const drift = new Blob([tetra.slice(0, 20), new Float32Array([20.01]), tetra.slice(24)]);
  expect(await call(drift)).toMatchObject({ ok: false, reason: "unsupported" });
});
