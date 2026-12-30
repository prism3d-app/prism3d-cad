import { expect, test } from "bun:test";
import { distanceToMesh, inspectMesh, sectionMesh, type Mesh, type Point } from "@prism3d/cad/analysis";
import { attach, hollow, splitKeyed, type Attachment, type Axis, type Key } from "@prism3d/cad/attachments";
import { createPrimitive } from "@prism3d/cad/polygon";
import { validateManufacturing, type ManufacturingPlan } from "@prism3d/cad/manufacturing";
import { encode, evaluate } from "../../manufacturing/__tests__/fixture.ts";

const axis: Axis = { name: "mount/centre", origin: [1, 0, 0], direction: [0, 0, 1] };
const settings: Attachment = {
  kind: "magnets", axis, diameterMm: 6, depthMm: 2, sides: 32,
  minWallMm: 1, clearanceMm: 0.1, maxFaces: 512,
};
const upper = createPrimitive({ kind: "box", sizeMm: [20, 16, 6] });
const lower: Mesh = { ...upper, points: upper.points.map(([x, y, z]) => [x, y, z - 6]) };
const stock = createPrimitive({ kind: "box", sizeMm: [300, 40, 20] });
const key: Key = {
  axis: { name: "split/x", origin: [20, 1, 9], direction: [1, 0, 0] },
  widthMm: 8, heightMm: 4, depthMm: 6, clearanceMm: 0.2, minWallMm: 2, maxFaces: 64,
};

function placed(mesh: Mesh) {
  return encode({ xyz: mesh.points.flat(), indices: [...mesh.indices] });
}

test("both magnet apertures follow one dimension and pass independent packed manufacturing checks", async () => {
  for (const diameterMm of [6, 8]) {
    const result = attach(lower, upper, { ...settings, diameterMm });
    expect(result.axis).toBe(axis.name);
    expect(result.clearanceLowerMm).toBeCloseTo(0.1, 6);
    const a = result.first.mesh, b = result.second.mesh;
    const radius = diameterMm / 2 + 0.1;
    for (const [mesh, sign] of [[a, -1], [b, 1]] as const) {
      // Area of a regular polygon of known apothem, not vertex radius.
      const area = 32 * radius ** 2 * Math.tan(Math.PI / 32);
      expect(inspectMesh(mesh).volumeMm3).toBeCloseTo(20 * 16 * 6 - area * 2, 4);
      expect(distanceToMesh([1, 0, 0], mesh).distanceMm).toBeCloseTo(2, 6);
      expect(mesh.points.every(p => sign * p[2] >= 0)).toBe(true);
    }
    const { result: receipt, part } = await evaluate({ base: placed(a), figure: placed(b) });
    const mate = (id: string, sign: number) => ({
      ...part(id, sign),
      pose: [[-10, -8, 0], [10, -8, 0], [10, 8, sign * 6]],
      opening: {
        name: `${id}/pocket`, inward: [0, 0, sign], mouth: axis.origin,
        diameterMm: diameterMm + 0.2, depthMm: 2, toleranceMm: 0.05,
      },
    } as const);
    const plan: ManufacturingPlan = {
      mode: "detachable", surfaceToleranceMm: 0.01, parts: [mate("figure", 1), mate("base", -1)],
    };
    const report = await validateManufacturing(plan, [receipt]);
    if (!report.ok) throw new Error(JSON.stringify(report));
    expect(report.parts.map(p => p.id)).toEqual(["figure", "base"]);
    for (const p of report.parts) expect(p.opening!.measuredDiameterMm).toBeCloseTo(diameterMm + 0.2, 5);
  }
});

test("integral pin, deeper socket, radial and axial clearance and remaining floor", () => {
  const pair = attach(lower, upper, { ...settings, kind: "pin", sides: 16 });
  const { first, second } = pair;
  expect(pair.clearanceLowerMm).toBeGreaterThanOrEqual(settings.clearanceMm);
  expect(second.wallLowerMm).toBeCloseTo(6 - 2 - 0.1, 6);
  expect(Math.max(...first.mesh.points.map(p => p[2]))).toBe(2);
  expect(distanceToMesh(axis.origin, second.mesh).distanceMm).toBeCloseTo(2.1, 6);
  expect(distanceToMesh([4, 0, 1], first.mesh).distanceMm).toBe(0);
  expect(distanceToMesh([4, 0, 1], second.mesh).distanceMm).toBeGreaterThanOrEqual(0.1);
  expect(inspectMesh(first.mesh).volumeMm3!).toBeGreaterThan(1920);
  expect(inspectMesh(second.mesh).volumeMm3!).toBeLessThan(1920);
  expect(upper.points).toHaveLength(8);
  expect(lower.indices).toHaveLength(36);
});

test("split plated stock at an offset X datum and measure both keyed pieces in place", () => {
  const { first, second, clearanceLowerMm } = splitKeyed(stock, key);
  expect(clearanceLowerMm).toBeCloseTo(0.2, 6);
  expect(inspectMesh(first.mesh).volumeMm3).toBeCloseTo(170 * 40 * 20 + 8 * 4 * 6, 5);
  expect(inspectMesh(second.mesh).volumeMm3).toBeCloseTo(130 * 40 * 20 - 8.4 * 4.4 * 6.2, 4);
  expect(first.wallLowerMm).toBeCloseTo(7, 6);
  expect(second.wallLowerMm).toBeCloseTo(6.8, 6);
  const cut = sectionMesh(first.mesh, { origin: [22, 0, 0], normal: [1, 0, 0] });
  expect(cut.complete).toBe(true);
  const ends = cut.segments.flatMap(s => [s.start, s.end]);
  expect(Math.max(...ends.map(p => p[1]))).toBe(5);
  expect(Math.min(...ends.map(p => p[2]))).toBe(7);
  expect(inspectMesh(stock).volumeMm3).toBe(240000);
});

test("refuse overlapping cutters, thin walls, missing seats and unsupported controls before retry", () => {
  const { first, second } = attach(lower, upper, settings);
  expect(() => attach(first.mesh, second.mesh, settings)).toThrow("uncut seat");
  for (const patch of [
    { minWallMm: 5 }, { depthMm: 5.8 }, { diameterMm: 20 }, { sides: 7 }, { depthMm: NaN }, { clearanceMm: -1 },
    { kind: "tool" }, { maxFaces: 40 }, { axis: { ...axis, origin: [0, 0, 1] } },
    { axis: { ...axis, direction: [0.5, 0.5, 0] } }, { axis: { ...axis, name: "" } },
  ]) expect(() => attach(lower, upper, { ...settings, ...patch } as Attachment)).toThrow(RangeError);
  expect(() => attach({ ...lower, errorMm: 0.01 }, upper, settings)).toThrow("exact");
  expect(() => attach(lower, { ...upper, indices: upper.indices.slice(3) }, settings)).toThrow("solid");
  expect(() => splitKeyed(stock, { ...key, widthMm: 50 })).toThrow(RangeError);
  expect(() => splitKeyed(stock, { ...key, depthMm: 131 })).toThrow(RangeError);
  expect(() => splitKeyed(stock, { ...key, axis: { ...key.axis, origin: [150, 0, 0] } })).toThrow("plane");
  expect(splitKeyed(stock, key).first.mesh).not.toBe(stock);
});

// A freeform dome with asymmetric radial relief and a flat removable base.
function dome(): Mesh {
  const points: Point[] = [[0, 0, 10], [0, 0, 0]], indices: number[] = [];
  const sides = 16;
  for (let j = 1; j <= 4; j++) {
    for (let i = 0; i < sides; i++) {
      const t = 2 * Math.PI * i / sides, phi = j * Math.PI / 8;
      const r = 10 + 0.2 * Math.sin(3 * t) * Math.sin(phi);
      const p = points.length, q = i === sides - 1 ? p - sides + 1 : p + 1;
      points.push([r * Math.cos(t) * Math.sin(phi), r * Math.sin(t) * Math.sin(phi), j === 4 ? 0 : r * Math.cos(phi)]);
      if (j === 1) indices.push(0, p, q);
      else indices.push(p - sides, p, q, p - sides, q, q - sides);
      if (j === 4) indices.push(1, q, p);
    }
  }
  return { ...upper, points, indices };
}

test("open a freeform dome, preserve its outer skin and bound thickness over all faces", () => {
  const original = dome();
  const request = {
    axis: { name: "drain", origin: [0, 0, 0], direction: [0, 0, -1] } as Axis,
    thicknessMm: 1, toleranceMm: 0.08, maxFaces: 256,
  };
  const result = hollow(original, request);
  expect(result.lowerMm).toBeGreaterThanOrEqual(0.92);
  expect(result.upperMm).toBeLessThanOrEqual(1.08);
  expect(result.mesh.points).toContainEqual([0, 0, 9]);
  expect(result.mesh.points).toContainEqual([0, 0, 10]);
  expect(inspectMesh(result.mesh).volumeMm3!).toBeLessThan(inspectMesh(original).volumeMm3!);
  expect(() => hollow(original, { ...request, thicknessMm: 11 })).toThrow("Collapsed");
  expect(() => hollow(original, { ...request, toleranceMm: 0.001 })).toThrow("thickness");
  expect(() => hollow(original, { ...request, toleranceMm: 1 })).toThrow("zero");
  expect(() => hollow(original, { ...request, maxFaces: 240 })).toThrow("budget");
  expect(() => hollow(original, { ...request, axis: { ...request.axis, origin: [20, 0, 0] } })).toThrow("outside");
});
