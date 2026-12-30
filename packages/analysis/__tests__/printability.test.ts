import { expect, test } from "bun:test";
import { printability, type Mesh, type Point, type Process } from "@prism3d/cad/analysis";
import { createPrimitive } from "@prism3d/cad/polygon";

function fin(scale = 1, width = 0.25) {
  return createPrimitive({ kind: "box", sizeMm: [width * scale, 2 * scale, 8 * scale] });
}

function separated(gap: number): Mesh {
  const part = fin(1, 1);
  const other = part.points.map(([x, y, z]): Point => [x + 1 + gap, y, z]);
  return { ...part, points: [...part.points, ...other], indices: [...part.indices, ...part.indices.map(i => i + 8)] };
}

const profile: Process = { nozzleMm: 0.4, minimumGapMm: 0.3, maxOverhangDeg: 45, up: "+Z", envelopeMm: [10, 10, 10] };

test("estimates change with scale, nozzle and a corrected revision, without mutating the miniature", () => {
  const mesh = fin(), snapshot = structuredClone(mesh);
  const report = printability("v1", mesh, profile);
  expect(report.revision).toBe("v1");
  expect(report.unavailable).toEqual([]);
  const wall = report.findings.find(f => f.kind === "thin-wall")!;
  expect(wall).toMatchObject({ basis: "estimate", value: 0.25, unit: "mm", threshold: 0.4, severity: "warning", requires: ["nozzleMm"] });
  expect(wall.faces).toHaveLength(2);
  expect(report.findings.some(f => f.kind === "fragile")).toBe(true);
  const enlarged = printability("large", fin(4), profile);
  expect(enlarged.findings.map(f => f.kind)).toEqual(["build-volume"]);
  expect(enlarged.findings[0]).toMatchObject({ axis: "z", value: 32, threshold: 10, basis: "measurement" });
  expect(printability("v1", mesh, { ...profile, nozzleMm: 0.1 }).findings).toEqual([]);
  expect(printability("v2", fin(1, 1), profile).findings).toEqual([]);
  expect(mesh).toEqual(snapshot);
  expect(report.assumptions).not.toBe(profile);
});

test("geometry alone can locate disconnection, not infer a process profile", () => {
  const report = printability("wings", separated(0.125));
  expect(report.findings).toHaveLength(2);
  expect(report.findings.every(f => f.kind === "disconnected" && f.basis === "measurement" && f.faces.length === 12)).toBe(true);
  expect(report.unavailable).toHaveLength(5);
  expect(report.unavailable.find(f => f.kind === "overhang")).toEqual({
    kind: "overhang", reason: "missing-context", needs: ["up", "maxOverhangDeg"],
  });
  const gaps = printability("wings", separated(0.125), profile).findings.filter(f => f.kind === "small-gap");
  expect(gaps.length).toBeGreaterThan(0);
  expect(gaps.every(f => f.value === 0.125 && f.faces.some(i => i < 12) && f.faces.some(i => i >= 12))).toBe(true);
  expect(printability("wings", separated(0.5), profile).findings.some(f => f.kind === "small-gap")).toBe(false);
});

test("overhangs depend on orientation and exclude the bed", () => {
  const tip = createPrimitive({ kind: "octahedron", sizeMm: [8, 8, 2] });
  const overhangs = (up: NonNullable<Process["up"]>) =>
    printability("tip", tip, { up, maxOverhangDeg: 45 }).findings.flatMap(f => f.faces);
  expect(overhangs("+Z")).toEqual([4, 5, 6, 7]);
  expect(overhangs("-Z")).toEqual([0, 1, 2, 3]);
  expect(overhangs("+X")).toEqual([]);
  expect(printability("flat", fin(), { up: "-Y", maxOverhangDeg: 0 }).findings).toEqual([]);
});

test("open, inverted and intersecting surfaces suppress solid-dependent advice, not size checks", () => {
  const mesh = fin();
  for (const broken of [
    { ...mesh, indices: mesh.indices.slice(3) }, { ...mesh, indices: [...mesh.indices].reverse() }, separated(-0.5),
  ]) {
    const report = printability("broken", broken, { ...profile, envelopeMm: [10, 10, 4] });
    expect(report.defects.length).toBeGreaterThan(0);
    expect(report.unavailable).toHaveLength(4);
    expect(report.unavailable.every(f => f.reason === "invalid-surface")).toBe(true);
    expect(report.findings.some(f => f.kind === "build-volume")).toBe(true);
  }
});

test("invalid process assumptions and missing revision are rejected", () => {
  const mesh = fin();
  for (const invalid of [
    { nozzleMm: NaN }, { minimumGapMm: -1 }, { maxOverhangDeg: 91 }, { maxOverhangDeg: Infinity },
    { up: "front" }, { envelopeMm: [3, 4] }, { envelopeMm: [1, 0, 3] },
  ]) expect(() => printability("v", mesh, invalid as Process)).toThrow(RangeError);
  expect(() => printability("", mesh)).toThrow(RangeError);
});
