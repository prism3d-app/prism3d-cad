// Invoked explicitly after build.sh. The ordinary unit suite needs no binaries.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bindAdapter } from "@prism3d/cad/adapter";
import { manifoldAdapter, meshFormat, runManifold } from "@prism3d/cad/manifold";
import { boundaryCases, cases } from "./cases.mjs";
import { checkedBytes, lockedDigest } from "./verify.mjs";

const wasm = new Blob([checkedBytes("boolean.wasm", readFileSync("target/manifold/boolean.wasm"))]);
const pins = { engine: lockedDigest("boolean.wasm"), adapter: "a".repeat(64), extension: "b".repeat(64) };
const limits = { maxInputBytes: 131072, maxOutputBytes: 262144, maxWorkingBytes: 33554432, timeoutMs: 5000 };
const digest = bytes => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

function fixture(test) {
  const bytes = [test.part, test.local?.bytes ?? test.tool];
  const inputs = bytes.map((data, index) => ({
    id: `source-${index}`, representation: meshFormat, bytes: data.length, sha256: digest(data), references: [],
    space: "design", units: "mm", ...(index && test.local?.placement),
  }));
  const recipe = {
    protocol: 1, pins, operation: `mesh.${test.operation}`, version: 1, toleranceMm: 0.001, parameters: {},
    inputs, outputs: [{ id: "single", representation: meshFormat }],
  };
  return { recipe, sources: bytes.map(data => new Blob([data])) };
}

// Exercise the same host/worker message boundary without Chromium for coverage.
// Actual worker termination and isolated resource evidence belong to boolean-run.
test("the SDK passes each native case to the verified module and releases the session", async () => {
  let disposed = 0;
  const adapter = manifoldAdapter(pins, () => ({
    async postMessage(request) {
      const data = await runManifold(structuredClone(request), wasm);
      this.onmessage({ data });
    },
    terminate() { disposed++; },
  }));
  const evaluator = bindAdapter(adapter, limits, new AbortController().signal);
  for (const example of [...cases, ...boundaryCases]) {
    const { recipe, sources } = fixture(example);
    const result = await evaluator.evaluate(JSON.stringify(recipe), sources);
    if (example.reason) expect(result).toEqual({ ok: false, reason: example.reason });
    else expect(result.ok).toBe(true);
  }
  expect(disposed).toBe(cases.length + boundaryCases.length);
});

test("bad indices, duplicate directed edges, collapsed faces and non-finite positions are refused", async () => {
  const { recipe, sources } = fixture(cases[0]);
  const original = Buffer.from(await sources[0].arrayBuffer());
  const face = 8 + original.readUInt32LE(0) * 12;
  for (const change of [
    b => b.writeUInt32LE(999999, face),
    b => b.copy(b, face + 12, face, face + 12),
    b => b.copy(b, 20, 8, 20),
    b => b.writeFloatLE(NaN, 8),
    b => b.writeFloatLE(257, 8),
  ]) {
    const bad = Buffer.from(original);
    change(bad);
    const result = await runManifold({ recipe, id: "bad", recipeSha256: digest(bad), sources: [new Blob([bad]), sources[1]] }, wasm);
    expect(result.reason).toBe("invalid-mesh");
  }
});

test("a cavity cannot re-enter the adapter as a single input shell", async () => {
  const { recipe, sources } = fixture(boundaryCases[0]);
  const [outside, inside] = await Promise.all(sources.map(async blob => Buffer.from(await blob.arrayBuffer())));
  const vertices = outside.readUInt32LE(0);
  const split = 8 + 12 * vertices;
  const nested = Buffer.concat([outside.subarray(0, split), inside.subarray(8, split), outside.subarray(split), inside.subarray(split)]);
  nested.writeUInt32LE(2 * vertices, 0);
  nested.writeUInt32LE(2 * outside.readUInt32LE(4), 4);
  for (let i = split; i < inside.length; i += 12) {
    const dest = nested.length - inside.length + i;
    for (let j = 0; j < 3; ++j) nested.writeUInt32LE(vertices + inside.readUInt32LE(i + 8 - 4 * j), dest + 4 * j);
  }
  const reply = await runManifold({ recipe, id: "nested", recipeSha256: digest(nested),
    sources: [new Blob([nested]), sources[1]] }, wasm);
  expect(reply).toMatchObject({ ok: false, reason: "invalid-mesh" });
});
