import { expect, test } from "bun:test";
import { restrictedImport, selectedImports } from "./abi.mjs";

test("OpenCascade sees an empty environment without calling the ambient import", () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
  const view = new DataView(memory.buffer);
  view.setUint32(8, 42, true);
  view.setUint32(12, 42, true);
  const ambient = () => { throw Error("Ambient environment"); };
  const sizes = restrictedImport("wasi_snapshot_preview1.environ_sizes_get:function", ambient, () => memory);
  const copy = restrictedImport("wasi_snapshot_preview1.environ_get:function", ambient, () => memory);
  expect(sizes(8, 12)).toBe(0);
  expect([view.getUint32(8, true), view.getUint32(12, true)]).toEqual([0, 0]);
  expect(copy(0, 0)).toBe(0);
});

test("only the Uint8Array name can reach the Embind global lookup", () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
  const bytes = new Uint8Array(memory.buffer);
  let calls = 0;
  const get = restrictedImport("env._emval_get_global:function", pointer => { calls++; return pointer; }, () => memory);
  const encoder = new TextEncoder();
  bytes.set(encoder.encode("Uint8Array\0"), 4);
  bytes.set(encoder.encode("self\0"), 32);
  bytes.set(encoder.encode("Uint8ArrayX\0"), 64);
  expect(get(4)).toBe(4);
  for (const name of [0, 32, 64, 65530]) expect(() => get(name)).toThrow();
  expect(calls).toBe(1);
});

test("an unexpected import does not enter the instantiator's capability set", () => {
  const module = new WebAssembly.Module(Uint8Array.of(
    0, 97, 115, 109, 1, 0, 0, 0, // Wasm v1
    1, 4, 1, 96, 0, 0, // type [] -> []
    2, 11, 1, 3, 101, 110, 118, 3, 114, 117, 110, 0, 0, // env.run
  ));
  const provided = { env: { run: () => "expected", unrelated: () => "must not escape" } };
  const never = () => { throw Error("No memory needed for this capability"); };
  const policy = { forwarded: ["env.run:function"], restricted: [], denied: [] };
  const granted = selectedImports(module, provided, policy, never);
  expect(Object.keys(granted.env)).toEqual(["run"]);
  expect(granted.env.run()).toBe("expected");
  expect(() => selectedImports(module, provided, { ...policy, forwarded: [] }, never)).toThrow("Unexpected OpenCascade ABI imports");
  const denied = selectedImports(module, provided, { ...policy, forwarded: [], denied: policy.forwarded }, never);
  expect(() => denied.env.run()).toThrow("Denied OpenCascade import");
});
