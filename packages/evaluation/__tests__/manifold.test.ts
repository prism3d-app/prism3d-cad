import { expect, test } from "bun:test";
import type { Recipe, Source } from "@prism3d/cad";
import { bindAdapter } from "@prism3d/cad/adapter";
import { manifoldAdapter, meshFormat, runManifold } from "@prism3d/cad/manifold";

const pins = { engine: "1".repeat(64), adapter: "2".repeat(64), extension: "3".repeat(64) };
const source: Source = {
  id: "stock", representation: meshFormat, references: [], sha256: "4".repeat(64), bytes: 104,
  space: "design", units: "mm",
};
const tool = { ...source, id: "tool" };
const recipe: Recipe = {
  protocol: 1, pins, operation: "mesh.difference", version: 1, parameters: {}, toleranceMm: 0.001,
  inputs: [source, tool], outputs: [{ id: "part", representation: meshFormat }],
};
const limits = { maxInputBytes: 131072, maxOutputBytes: 262144, maxWorkingBytes: 33554432, timeoutMs: 1000 };

test("negotiate whole mesh pairs only, before binary access or worker creation", async () => {
  let opens = 0;
  const adapter = manifoldAdapter(pins, () => { opens++; throw new Error("unexpected worker"); });
  const grant = new AbortController();
  const client = bindAdapter(adapter, limits, grant.signal);
  expect(client.describe().operations.map(op => op.operation)).toEqual(["mesh.union", "mesh.difference", "mesh.intersection"]);
  for (const change of [
    { version: 2 }, { operation: "mesh.split" }, { inputs: [source] }, { parameters: { scale: 2 } },
    { toleranceMm: 0.0005 }, { inputs: [source, { ...tool, references: ["face/1"] }] },
    { outputs: [{ id: "part", representation: "solid" }] },
  ]) {
    expect(await client.evaluate(JSON.stringify({ ...recipe, ...change }), [])).toEqual({ ok: false, reason: "unsupported" });
  }
  const over = { ...recipe, inputs: [source, { ...tool, bytes: 65537 }] };
  expect(await client.evaluate(JSON.stringify(over), [])).toEqual({ ok: false, reason: "limit" });
  for (const budget of [{ maxOutputBytes: 4096 }, { maxWorkingBytes: 16777216 }]) {
    const limited = bindAdapter(adapter, { ...limits, ...budget }, grant.signal);
    expect(await limited.evaluate(JSON.stringify(recipe), [])).toEqual({ ok: false, reason: "limit" });
  }
  expect(opens).toBe(0);
});

test("worker refuses truncated or overflowing counts, oversized buffers and mismatched engine bytes", async () => {
  const id = "test", recipeSha256 = "5".repeat(64);
  const module = new Blob(["not the pinned build"]);
  const malformed = new Blob([new Uint32Array([0xffffffff, 0xffffffff])]);
  const mesh = new Blob([new Uint32Array([4, 4]), new Uint8Array(96)]);
  const call = (a: Blob, b: Blob) => runManifold({ recipe, sources: [a, b], id, recipeSha256 }, module);
  for (const bad of [new Blob(), malformed, mesh.slice(0, -1)]) {
    expect(await call(mesh, bad)).toEqual({ ok: false, reason: "invalid-mesh", id, recipeSha256 });
  }
  expect(await call(new Blob([new Uint8Array(65537)]), mesh)).toEqual({ ok: false, reason: "limit", id, recipeSha256 });
  expect(await call(mesh, mesh)).toEqual({ ok: false, reason: "unavailable", id, recipeSha256 });
});
