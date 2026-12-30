import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compare } from "./compare.mjs";

const reference = JSON.parse(readFileSync(new URL("./reference.json", import.meta.url), "utf8"));

test("match every vertex independent of traversal order", () => {
  const wasm = structuredClone(reference);
  wasm[0].through.vertices.reverse();
  wasm[1].blind.cylinders[0].z.reverse();
  compare(reference, wasm);
});

test("refuse the same misplaced bore even when the targets and volumes agree", () => {
  const wrong = structuredClone(reference);
  wrong[1].through.cylinders[0].center[0] -= 1;
  expect(() => compare(wrong, wrong)).toThrow("native 1:through center");
});

test("reject partial, inverted, changed-depth and damaged results", () => {
  for (const [change, diagnostic] of [
    [r => { r.stock.volume *= -1; }, "stock signed volume"],
    [r => { r.stock.vertices[0] = r.stock.vertices[1]; }, "stock missing vertex"],
    [r => { r.enclosure.vertices[8][0] += 1; }, "enclosure missing vertex"],
    [r => { r.enclosure.faces -= 1; }, "enclosure faces"],
    [r => { r.blind.shells += 2; }, "blind oriented shells"],
    [r => { r.blind.cylinders[0].z = [0, 4]; }, "blind trim depth"],
    [r => { r.through.cylinders[0].radius = NaN; }, "through radius"],
    [r => { r.through.cylinders[0].axis[0] = 1; }, "through axis"],
    [r => { r.through.cylinders = []; }, "through cylinders"],
    [r => { r.through.vertices.pop(); }, "through vertex count"],
  ]) {
    const wasm = structuredClone(reference);
    change(wasm[0]);
    expect(() => compare(reference, wasm)).toThrow(`wasm 0:${diagnostic}`);
  }
  expect(() => compare(reference, reference.slice(0, 1))).toThrow();
});

test("parity is required even inside the independent tolerance", () => {
  const native = structuredClone(reference);
  const wasm = structuredClone(reference);
  native[1].blind.volume += 0.0008;
  wasm[1].blind.volume -= 0.0008;
  expect(() => compare(native, wasm)).toThrow("parity 1:blind signed volume");
});
