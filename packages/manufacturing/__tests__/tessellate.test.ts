import { expect, test } from "bun:test";
import type { Recipe, Source } from "@prism3d/cad";
import { decodeMesh } from "@prism3d/cad/analysis";
import { meshFormat } from "@prism3d/cad/manifold";
import { brepFormat } from "@prism3d/cad/occt";
import { tessellateSolid, validateManufacturing, type TessellationKernel } from "@prism3d/cad/manufacturing";
import { expectedSolid, type Patch } from "../patches.ts";

const pins = { adapter: "a".repeat(64), engine: "b".repeat(64), extension: "c".repeat(64) };
const digest = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const input: Source = {
  id: "mount", bytes: 5, sha256: digest("solid"), representation: brepFormat, references: [],
  space: "local", units: "mm", transform: [1, 0, 0, 12, 0, 1, 0, 10, 0, 0, 1, 2],
};
const parameters = { outerMm: 5, innerMm: 3, heightMm: 4, floorMm: 0, deflectionMm: 0.8 };
const recipe: Recipe = {
  pins, protocol: 1, version: 1, operation: "solid.tessellate", inputs: [input], toleranceMm: 0.4,
  outputs: [{ id: "mount", representation: meshFormat }], parameters,
};
const grant = new AbortController().signal;
const source = new Blob(["solid"]);

// An octagonal sleeve. Each panel is two triangles with a diagonal. Groups
// deliberately share a hash and are NOT in the reader's face order.
function sleeve() {
  const positions: number[] = [];
  const top: number[] = [], bottom: number[] = [], outer: number[] = [], inner: number[] = [];
  for (let i = 0; i < 8; i++) {
    const x = Math.cos(i * Math.PI / 4), y = Math.sin(i * Math.PI / 4);
    positions.push(5 * x, 5 * y, 0, 5 * x, 5 * y, 4, 3 * x, 3 * y, 0, 3 * x, 3 * y, 4);
    const a = 4 * i, b = (a + 4) % 32;
    outer.push(a, b, b + 1, a, b + 1, a + 1);
    inner.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
    top.push(a + 1, b + 1, b + 3, a + 1, b + 3, a + 3);
    bottom.push(a, a + 2, b + 2, a, b + 2, b);
  }
  return {
    positions: new Float32Array(positions), indices: new Uint32Array([...outer, ...inner, ...top, ...bottom]),
    faceGroups: new Int32Array([0, 48, 7, 48, 48, 7, 96, 48, 7, 144, 48, 7]),
    faceGroupsIndexed: new Int32Array([2, 3, 0, 1]),
  };
}

function reader(patches: Patch[], volume: number, mesh: ReturnType<TessellationKernel["meshShape"]>): TessellationKernel {
  const axis = { x: 0, y: 0, z: 1 };
  const curves = new Map<number, ReturnType<TessellationKernel["curveData"]>>();
  const bounds = new Map(patches.map((p, i) => [i, p.bounds]));
  const faces = patches.map(({ bounds: b, lines, circles, arc }) => {
    const edges = Array<number>(lines).fill(-1);
    for (let j = 0; j < circles; j++) {
      const z = j ? b.zmax : b.zmin;
      const id = bounds.size;
      bounds.set(id, { ...b, zmin: z, zmax: z });
      curves.set(id, { kind: "circle", first: 0, last: arc?.quarter === null ? 2 * Math.PI : Math.PI / 2,
        axis, radius: arc?.radius ?? 1, center: { x: arc?.x ?? 0, y: arc?.y ?? 0, z } });
      edges.push(id);
    }
    return edges;
  });
  return {
    fromBREPBinary: () => 99, isSolid: () => true, isValid: () => true, hasTriangulation: () => false,
    getVolume: () => volume, meshShape: () => mesh,
    getBoundingBox: i => bounds.get(i)!, getSurfaceArea: i => patches[i]!.area,
    surfaceData: i => {
      const { arc, bounds: b } = patches[i]!;
      const normal = { x: Number(b.xmin === b.xmax), y: Number(b.ymin === b.ymax), z: Number(b.zmin === b.zmax) };
      return arc ? { kind: "cylinder", radius: arc.radius, axis,
        location: { x: arc.x, y: arc.y, z: 0 } } : { kind: "plane", normal };
    },
    getSubShapes: (i, kind) => kind === "face" ? patches.map((_, j) => j) : faces[i]!,
    curveData: n => curves.get(n) ?? { kind: "line", first: 0, last: 1 },
  };
}

function kernel(mesh = sleeve()) {
  return reader(expectedSolid(parameters)!.patches, Math.PI * 64, mesh);
}

function convert(k: TessellationKernel, patch: Partial<Recipe> = {}) {
  return tessellateSolid(k, pins, JSON.stringify({ ...recipe, ...patch }), source, grant);
}

test("measure full chords, bind complete named spans and pass only those placed bytes to validation", async () => {
  const good = await convert(kernel());
  if (!good.ok) throw Error(good.reason);
  const { result, evidence } = good;
  const json = JSON.stringify(recipe);
  expect(evidence).toMatchObject({
    id: result.provenance.id, bodyId: "mount", sourceSha256: input.sha256, recipeSha256: digest(json),
    outputSha256: result.outputs[0]!.sha256, space: "design", units: "mm", deflectionMm: 0.8,
  });
  expect(evidence.spans).toEqual(["outside", "inside", "top", "bottom"].map((name, i) =>
    ({ name, firstTriangle: 16 * i, triangles: 16 })));
  const sag = 5 * (1 - Math.cos(Math.PI / 8));
  expect(evidence.surfaceErrorMm).toBeGreaterThan(sag);
  expect(evidence.surfaceErrorMm).toBeLessThan(sag + 0.00001);
  const plan = {
    mode: "joined", parts: [{ id: "mount", recipeJson: json, sha256: evidence.outputSha256,
      surfaceErrorMm: evidence.surfaceErrorMm, pose: [[17, 10, 2], [17, 10, 6], [15, 10, 6]] }],
    surfaceToleranceMm: 0.4,
  } as const;
  expect((await validateManufacturing(plan, [result])).ok).toBe(true);
  expect(await validateManufacturing({ ...plan, surfaceToleranceMm: 0.3 }, [result])).toMatchObject({ reason: "surface" });
  const points = decodeMesh(new Uint8Array(await result.outputs[0]!.data.arrayBuffer()), 0).points;
  expect(points).toHaveLength(32);
  expect(points).toContainEqual([17, 10, 2]);
  expect(await convert(kernel(), { toleranceMm: sag })).toEqual({ ok: false, reason: "unsupported" });
  const retry = await convert(kernel(), { toleranceMm: 0.5 });
  if (!retry.ok) throw Error(retry.reason);
  expect(retry.evidence.outputSha256).toBe(evidence.outputSha256);
  expect(retry.evidence.recipeSha256).not.toBe(evidence.recipeSha256);
});

test("refuse a broken seam, changed winding, missing cap, duplicate role or excessive output without partial data", async () => {
  const bad: ((m: ReturnType<typeof sleeve>) => void)[] = [
    m => { m.indices[1] = 999; }, m => { m.indices.reverse(); }, m => { m.indices[2] = 4; },
    m => { m.positions[0] = NaN; }, m => { m.positions[2] = 0.01; },
    m => { m.positions[0] = 5.1; }, m => { m.indices[0] = 8; },
    m => { m.indices.set([0, 5, 4]); }, m => { m.indices.set([0, 4, 5], 3); },
    m => { m.indices.set([1, 7, 5], 96); }, m => { m.indices[96] = 0; },
    m => { m.faceGroups[0] = 3; }, m => { m.faceGroups[4] = 47; },
    m => { m.faceGroups[10] = 45; }, m => { m.faceGroupsIndexed[1] = 2; },
    m => { m.faceGroupsIndexed[0] = 5; }, m => { m.faceGroups = new Int32Array(); },
  ];
  for (const change of bad) {
    const m = sleeve();
    change(m);
    expect(await convert(kernel(m))).toEqual({ ok: false, reason: "invalid-mesh" });
  }
  const large = { ...sleeve(), indices: new Uint32Array(3 * 1025) };
  expect(await convert(kernel(large))).toEqual({ ok: false, reason: "limit" });
  expect((await convert(kernel())).ok).toBe(true);
});

test("refuse stale sources, revoked access, wrong frames and unsupported analytic evidence", async () => {
  const json = JSON.stringify(recipe);
  const k = kernel();
  expect(await tessellateSolid(k, pins, json, source, AbortSignal.abort())).toMatchObject({ reason: "withdrawn" });
  expect(await tessellateSolid(k, pins, json, new Blob(["Solid"]), grant)).toMatchObject({ reason: "source-mismatch" });
  expect(await tessellateSolid(k, { ...pins, engine: "" }, json, source, grant)).toMatchObject({ reason: "invalid-request" });
  for (const patch of [
    { inputs: [{ ...input, units: "in" }] }, { inputs: [{ ...input, id: "lost" }] },
    { parameters: { ...parameters, floorMm: 4 } }, { parameters: { ...parameters, deflectionMm: 0.001 } },
    { parameters: { ...parameters, extra: 1 } }, { parameters: { ...parameters, innerMm: 5 } },
  ] as Partial<Recipe>[]) expect(await convert(k, patch)).toMatchObject({ reason: "unsupported" });
  for (const patch of [
    { isValid: () => false }, { hasTriangulation: () => true }, { getVolume: () => 1 },
    { getSurfaceArea: () => 0 }, { curveData: () => ({ kind: "line", first: 0, last: 1 }) },
    { surfaceData: () => ({ kind: "plane" }) },
    { getSubShapes: () => [] }, { getBoundingBox: () => k.getBoundingBox(0) },
  ]) expect(await convert({ ...k, ...patch })).toMatchObject({ reason: "unsupported" });
});

test("quarter fillets include the trim endpoints and the flat runs in either direction", async () => {
  const dimensions = { lengthMm: 10, widthMm: 8, heightMm: 4, filletMm: 2, deflectionMm: 0.8 };
  const outline = [[2, 0], [8, 0], [10, 2], [10, 6], [8, 8], [2, 8], [0, 6], [0, 2]];
  const positions = new Float32Array(outline.flatMap(p => [...p, 0, ...p, 4]));
  const indices: number[] = [], groups: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    const a = i * 2, b = (a + 2) % 16;
    groups.push(indices.length, 6, 0);
    indices.push(a, b, b + 1, a, b + 1, a + 1);
  }
  groups.push(48, 18, 0, 66, 18, 0);
  for (let i = 2; i < 14; i += 2) indices.push(0, i + 2, i);
  for (let i = 3; i < 15; i += 2) indices.push(1, i, i + 2);
  const mesh = { positions, indices: new Uint32Array(indices), faceGroups: new Int32Array(groups),
    faceGroupsIndexed: new Int32Array([2, 9, 5, 6, 3, 7, 4, 8, 0, 1]) };
  const k = reader(expectedSolid(dimensions)!.patches, 4 * (80 - 4 * (4 - Math.PI)), mesh);
  const request = { parameters: dimensions, toleranceMm: 0.6 };
  const good = await convert(k, request);
  if (!good.ok) throw Error(good.reason);
  expect(good.evidence.chordMm).toBeCloseTo(2 - Math.SQRT2, 10);
  expect(good.evidence.spans.map(s => s.name)).toEqual(["front", "front-right", "right", "back-right",
    "back", "back-left", "left", "front-left", "bottom", "top"]);
  positions[0] = 2.01;
  expect(await convert(k, request)).toEqual({ ok: false, reason: "invalid-mesh" });
});
