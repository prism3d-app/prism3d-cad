import { expect, test } from "bun:test";
import type { Point } from "@prism3d/cad/analysis";
import { pocketSource } from "./dense-pocket.ts";
import { clearPath, guardPocket, pocketCommand } from "./draw-pocket.ts";

test("pocket exclusion covers the gauge, radius, skipped segments and mirror-only crossings", () => {
  expect(clearPath([[0, 0, -0.375]], 0.05, "none")).toBe(false);
  expect(clearPath([[0, 0, 0.42]], 0.05, "none")).toBe(false);
  expect(clearPath([[0, 0, 0.43]], 0.05, "none")).toBe(true);
  const crossing: Point[] = [[-3.05, -4, 0], [-3.05, 4, 0]];
  for (const p of crossing) expect(clearPath([p], 0.05, "mirror-x")).toBe(true);
  expect(clearPath(crossing, 0.05, "none")).toBe(true);
  expect(clearPath(crossing, 0.05, "mirror-x")).toBe(false);
  expect(clearPath([[4, 0, 0], [-4, 0, 0]], 0.05, "none")).toBe(false);
  expect(clearPath([[NaN, 0, 9]], 0.05, "none")).toBe(false);
  expect(clearPath([], 0.05, "none")).toBe(false);
  expect(clearPath(Array(65).fill([0, 0, 9]), 0.05, "none")).toBe(false);
});

test("a full mask cannot authorize a selected protected face or a crossing path", async () => {
  const selected = await pocketSource(original => {
    const request = pocketCommand(original);
    return { ...request, faces: [original.retainedFaces[0]!] };
  });
  const mask = new Float32Array(selected.preview.mask.bytes.buffer);
  const offset = selected.request.faces[0]! * 3;
  for (const id of selected.original.ids.slice(offset, offset + 3)) expect(mask[id]).toBe(1);
  await expect(guardPocket(selected, selected.preview)).rejects.toThrow("Unsafe selection");

  const crossing = await pocketSource(original => {
    const request = pocketCommand(original);
    return { ...request, stroke: { ...request.stroke, centresMm: [[0.5, 0, 0]] } };
  });
  await expect(guardPocket(crossing, crossing.preview)).rejects.toThrow("Unsafe stroke");
});

test("stale pocket bindings, substituted gauge and lost lineage fail before a fresh retry", async () => {
  const host = await pocketSource(pocketCommand);
  const { preview, request, required } = host;
  const changed = { ...request, faces: request.faces.slice(1) };
  await expect(guardPocket(host, { ...preview, alternatives: [changed] })).rejects.toThrow("Stale pocket stroke");
  await expect(guardPocket(host, { ...preview, generation: 2 })).rejects.toThrow("Lost pocket lineage");
  await expect(guardPocket({ ...host, required: [] }, preview)).rejects.toThrow("Wrong pocket plan");
  await expect(guardPocket({ ...host, required: [...required, ...required] }, preview)).rejects.toThrow("Wrong pocket plan");
  const lost = structuredClone(host);
  lost.required[0]!.retainedFaces.pop();
  await expect(guardPocket(lost, preview)).rejects.toThrow("Lost pocket lineage");
  const stale = structuredClone(host);
  stale.pin.gauge.bytes[8] = 1;
  await expect(guardPocket(stale, preview)).rejects.toThrow("Changed gauge");
  await guardPocket(host, { ...preview, invocation: "fresh" });
});
