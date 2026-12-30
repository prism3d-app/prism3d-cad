import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const artifacts = readFileSync(new URL("./artifacts.sha256", import.meta.url), "utf8").trim().split("\n");

export function checkedBytes(name, bytes) {
  const expected = artifacts.filter(line => line.endsWith(`  ${name}`));
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.deepEqual(expected, [`${digest}  ${name}`], `Unreviewed ${name}: ${digest}`);
  return bytes;
}

// Runs verbatim in Chromium and Node. There is no generated JavaScript glue.
export async function meshFromProbe(bytes) {
  const module = await WebAssembly.compile(bytes);
  if (WebAssembly.Module.imports(module).length) throw new Error("Unexpected probe imports");
  const { memory, _initialize, probe } = new WebAssembly.Instance(module).exports;
  _initialize();
  const offset = probe();
  if (!offset || memory.buffer.byteLength !== 32 * 1024 * 1024) throw new Error("Invalid probe result or memory");
  const [points, faces] = new Uint32Array(memory.buffer, offset, 2);
  const length = 8 + 12 * (points + faces);
  if (!points || !faces || length > 16384) throw new Error("Invalid mesh dimensions");
  return Array.from(new Uint8Array(memory.buffer, offset, length));
}
