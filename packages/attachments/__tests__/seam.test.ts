import { expect, test } from "bun:test";
import { attach } from "@prism3d/cad/attachments";
import { createPrimitive } from "@prism3d/cad/polygon";
import { encodeMesh, type Mesh, type Point } from "../../analysis/geometry.ts";
import { readMesh } from "../../qualification/mesh.ts";
import { separateFoot, type Seam } from "../seam.ts";

const rim: Point[] = [[-4, -4, 4], [4, -4, 4], [4, 4, 4], [-4, 4, 4]];
const seam: Seam = { name: "sculpt/collar", origin: [0, 0, 4], direction: [0, 0, 1], ring: rim };
const pack = (m: Mesh) => encodeMesh(m.points, m.indices);

// A square foot under a tapered column. Each band is independently
// triangulated so the source may exceed the Boolean ABI by a wide margin.
function column(bands = 1, tip = 8) {
  const points: Point[] = rim.map(([x, y]) => [x, y, 0]);
  const indices = [0, 2, 1, 0, 3, 2];
  for (let k = 0; k <= bands; k++) {
    const t = k / bands, scale = 1 - t / 2;
    for (const [x, y] of rim) points.push([x * scale, y * scale, 4 + (tip - 4) * t]);
    for (let i = 0; i < 4; i++) {
      const a = k * 4 + i, b = k * 4 + (i + 1) % 4;
      indices.push(a, b, b + 4, a, b + 4, a + 4);
    }
  }
  const n = points.length - 4;
  indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
  return { points, indices, bytes: encodeMesh(points, indices) };
}

test("cap a small operand and restore every remote triangle of an oversized source", () => {
  const model = column(512);
  const before = model.bytes.slice();
  const first = separateFoot(model.bytes, seam);
  const local = pack(first.foot);
  expect(model.bytes.length).toBeGreaterThan(65536);
  expect(local.length).toBe(8 + 12 * (8 + 12));
  expect(first.volumeMm3).toBeCloseTo(256 + 4 * (64 + 32 + 16) / 3, 5);
  const result = first.restore(local);
  expect(result.volumeMm3).toBeCloseTo(first.volumeMm3, 8);
  const restored = readMesh(result.bytes, result.bytes.length);
  const corners = restored.indices.slice(0, -30).flatMap(i => restored.points[i]!);
  expect(corners).toEqual(model.indices.slice(30).flatMap(i => model.points[i]!));
  expect(model.bytes).toEqual(before);
}, 15000);

test("reusing the unchanged foot after a tip edit agrees with a cold rebuild", () => {
  const local = pack(separateFoot(column().bytes, seam).foot);
  const edited = separateFoot(column(2, 9).bytes, seam);
  expect(pack(edited.foot)).toEqual(local);
  const reused = edited.restore(local);
  expect(reused.volumeMm3).toBeCloseTo(256 + 5 * (64 + 32 + 16) / 3, 5);
  const cold = separateFoot(column(2, 9).bytes, seam);
  expect(reused.bytes).toEqual(cold.restore(pack(cold.foot)).bytes);
});

test("restore the remote surface after independently cutting a pocket or pin socket", () => {
  const { foot, restore, volumeMm3 } = separateFoot(column().bytes, seam);
  const base = createPrimitive({ kind: "box", sizeMm: [12, 12, 4] });
  const mount: Mesh = { ...base, points: base.points.map(([x, y, z]) => [x, y, z - 4]) };
  for (const kind of ["magnets", "pin"] as const) {
    const pair = attach(mount, foot, {
      kind, axis: { ...seam, origin: [0, 0, 0] }, diameterMm: 4, depthMm: 2,
      minWallMm: 1, clearanceMm: 0.125, sides: 16, maxFaces: 256,
    });
    const result = restore(pack(pair.second.mesh));
    const area = 16 * 2.125 ** 2 * Math.tan(Math.PI / 16);
    expect(result.volumeMm3).toBeCloseTo(volumeMm3 - area * (kind === "pin" ? 2.125 : 2), 4);
  }
});

test("reject stale, reversed, ambiguous, nonplanar and crossing selections", () => {
  const { bytes } = column();
  for (const ring of [[], [...rim].reverse(), [...rim, rim[0]!], rim.slice(1), [...rim, [0, -4, 4] as Point],
    [[-4, -4, 4.01] as Point, ...rim.slice(1)]]) {
    expect(() => separateFoot(bytes, { ...seam, ring })).toThrow(RangeError);
  }
  const moved = column();
  moved.points[4] = [-4, -4, 4.25];
  expect(() => separateFoot(encodeMesh(moved.points, moved.indices), seam)).toThrow("Missing seam vertex");
  expect(() => separateFoot(bytes.slice(1), seam)).toThrow(RangeError);
  const open = column();
  expect(() => separateFoot(encodeMesh(open.points, open.indices.slice(3)), seam)).toThrow("complete shell");
  expect(() => separateFoot(bytes, { ...seam, origin: [0, 0, 8], ring: open.points.slice(-4) }))
    .toThrow("closure");
});

test("no welding, no leftover cap, no unverified replacement detail, then retry", () => {
  const source = column();
  const selected = structuredClone(seam);
  const { foot, restore } = separateFoot(source.bytes, selected);
  const good = pack(foot);
  const changed = [...foot.points];
  changed[0] = [-4.000001, -4, 4];
  expect(() => restore(encodeMesh(changed, foot.indices))).toThrow("Unexpected seam vertex");
  expect(() => restore(source.bytes)).toThrow("Crossed seam");
  const indices = foot.indices.slice(0, -6);
  for (let i = 0; i < 4; i++) indices.push(i, (i + 1) % 4, 8);
  expect(() => restore(encodeMesh([...foot.points, [0, 0, 4]], indices))).toThrow("Unexpected seam vertex");
  // Split both incident triangles at the same point: still a valid shell,
  // but it no longer has the original oriented four-edge seam.
  const split: number[] = [];
  for (let i = 0; i < foot.indices.length; i += 3) {
    const f = foot.indices.slice(i, i + 3);
    if (f.includes(0) && f.includes(1)) {
      const j = f.findIndex(v => v !== 0 && v !== 1);
      split.push(f[j]!, f[(j + 1) % 3]!, 8, f[j]!, 8, f[(j + 2) % 3]!);
    } else split.push(...f);
  }
  expect(() => restore(encodeMesh([...foot.points, [0, -4, 4]], split))).toThrow("Unexpected seam vertex");
  (selected.ring as Point[]).reverse();
  expect(restore(good).volumeMm3).toBeCloseTo(256 + 4 * 112 / 3, 5);
});
