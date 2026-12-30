import { expect, test } from "bun:test";
import { checkedBytes } from "./verify.mjs";

test("refuse unreviewed and changed binaries before instantiation", () => {
  const emptyModule = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  expect(WebAssembly.validate(emptyModule)).toBe(true);
  expect(() => checkedBytes("probe.wasm", emptyModule)).toThrow("Unreviewed");
  expect(() => checkedBytes("other.wasm", emptyModule)).toThrow("Unreviewed");
  expect(() => checkedBytes("native.mesh", new Uint8Array(4904))).toThrow("Unreviewed");
});
